/**
 * Deterministic VAF event projection and derived outbox.
 *
 * Projection updates use copy-on-write: a view handed to a caller is never
 * mutated by a later append, while unchanged record maps remain shared.
 *
 * @module dsh-atn/vaf/projection
 */

import { createHash } from 'node:crypto'
import {
  artifactHash,
  artifactPublishLabels,
  emptySnapshot,
  eventId,
  eventSchema,
  joinLabels,
  VafError,
  usdToUnits,
  type ArtifactHash,
  type ArtifactMetadata,
  type Attestation,
  type BudgetReservation,
  type Capability,
  type CommandId,
  type Contract,
  type ContractId,
  type Mission,
  type Principal,
  type PrincipalId,
  type ProvenanceEdge,
  type VafCommand,
  type VafEvent,
  type VafSnapshot,
} from './protocol.ts'

type Mutable<T> = { -readonly [K in keyof T]: T[K] }
type MutableMission = Omit<Mutable<Mission>, 'contractIds'> & { contractIds: ContractId[] }

type MutableSnapshot = {
  principals: Record<string, Principal>
  missions: Record<string, MutableMission>
  contracts: Record<string, Mutable<Contract>>
  capabilities: Record<string, Capability>
  artifacts: Record<string, ArtifactMetadata>
  attestations: Record<string, Attestation>
  provenance: Record<string, ProvenanceEdge[]>
  budget: Record<string, Mutable<BudgetReservation>>
  revokedCapabilities: Record<string, number>
  lastHash: ArtifactHash | null
  eventCount: number
}


// Contract submission binds a contract to one artifact without widening the
// public wire snapshot. The map follows COW snapshot identity through replay.
const submittedArtifactsBySnapshot = new WeakMap<object, ReadonlyMap<string, ArtifactHash>>()

/** A delivery record derived from a committed journal event. */
export interface OutboxEntry {
  readonly cursor: number
  readonly eventId: VafEvent['id']
  readonly commandId: CommandId
  readonly type: VafCommand['type']
  readonly at: number
  readonly actor: PrincipalId
  readonly payload: VafCommand
}

export interface ReplayResult {
  readonly snapshot: VafSnapshot
  readonly events: readonly VafEvent[]
}

function own<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

function setOwn<T>(record: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(record, key, { value, writable: true, enumerable: true, configurable: true })
}

/** Freeze newly reachable state while skipping already-frozen COW branches. */
function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value
  const record = value as Record<string, unknown>
  for (const key of Object.keys(record)) deepFreeze(record[key])
  return Object.freeze(value)
}

/** Encode JSON with recursively sorted object keys and no non-finite numbers. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value) as string
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Non-finite number in canonical JSON')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => item === undefined ? 'null' : canonicalJson(item)).join(',')}]`
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
  }
  throw new TypeError('Unsupported value in canonical JSON')
}

/** Hash the canonical event envelope, excluding its hash field. */
export function hashEvent(event: Omit<VafEvent, 'hash'>): ArtifactHash {
  return artifactHash(createHash('sha256').update(canonicalJson({
    id: event.id,
    commandId: event.commandId,
    type: event.type,
    at: event.at,
    actor: event.actor,
    actorEpoch: event.actorEpoch,
    payload: event.payload,
    previousHash: event.previousHash,
  }), 'utf8').digest('hex'))
}

/** Canonical JSONL representation used by the durable journal. */
export function serializeEvent(event: VafEvent): string {
  return canonicalJson(event)
}

function corrupt(message: string, index?: number): never {
  throw new VafError('journal-corrupt', message, index === undefined ? undefined : { index })
}

/** Validate one event against its position and the preceding hash. */
export function validateEvent(
  event: unknown,
  index: number,
  previousHash: ArtifactHash | null,
  commandIds: ReadonlySet<string>,
): VafEvent {
  const parsed = eventSchema.safeParse(event)
  if (!parsed.success) corrupt('Invalid journal event schema', index)
  const value = parsed.data
  if (value.id !== eventId(`event-${index + 1}`)) corrupt('Unexpected journal event id', index)
  if (value.previousHash !== previousHash) corrupt('Broken journal hash chain', index)
  if (value.commandId !== value.payload.id || value.type !== value.payload.type || value.at !== value.payload.at) {
    corrupt('Journal event envelope does not match its payload', index)
  }
  if (commandIds.has(value.commandId)) corrupt('Duplicate commandId in journal', index)
  let expectedHash: ArtifactHash
  try {
    expectedHash = hashEvent(value)
  } catch {
    corrupt('Journal event is not canonical JSON', index)
  }
  if (value.hash !== expectedHash) corrupt('Journal event hash mismatch', index)
  return value
}

function requireMission(snapshot: MutableSnapshot, missionId: string): MutableMission {
  const mission = own(snapshot.missions, missionId)
  if (!mission) throw new VafError('unknown-resource', 'Unknown mission')
  return mission
}

function requireActiveMission(snapshot: MutableSnapshot, missionId: string): MutableMission {
  const mission = requireMission(snapshot, missionId)
  if (mission.status === 'paused' || mission.status === 'cancelled' || mission.status === 'failed' || mission.status === 'settled') {
    throw new VafError('invalid-transition', 'Mission is not active')
  }
  return mission
}

function requireContract(snapshot: MutableSnapshot, command: { readonly missionId: Contract['missionId']; readonly contractId: ContractId }): Mutable<Contract> {
  const contract = own(snapshot.contracts, command.contractId)
  if (!contract) throw new VafError('unknown-resource', 'Unknown contract')
  if (contract.missionId !== command.missionId) {
    throw new VafError('invalid-transition', 'Contract belongs to another mission')
  }
  return contract
}

function committedReservationAmount(reservation: BudgetReservation): number {
  if (reservation.state === 'released') return 0
  if (reservation.state === 'settled') return usdToUnits(reservation.settledUsd ?? reservation.usage?.amount ?? reservation.amount)
  return usdToUnits(reservation.amount)
}

/** Derive mission progress from its contracts without consulting wall-clock time. */
function refreshMissionStatus(snapshot: MutableSnapshot, missionId: string): void {
  const mission = own(snapshot.missions, missionId)
  if (mission === undefined) return
  if (mission.status === 'paused' || mission.status === 'cancelled' || mission.status === 'failed' || mission.status === 'settled') {
    return
  }
  const contracts = mission.contractIds
    .map((id) => own(snapshot.contracts, id))
    .filter((contract): contract is Mutable<Contract> => contract !== undefined)
  if (contracts.length === 0) return
  const every = (...statuses: readonly Contract['status'][]): boolean => contracts.every((contract) => statuses.includes(contract.status))
  mission.status = contracts.some((contract) => contract.status === 'rejected') ? 'failed'
    : every('accepted', 'settled') ? 'settled'
      : every('submitted', 'accepted', 'settled') ? 'verifying'
        : contracts.some((contract) => contract.status !== 'open') ? 'executing'
          : 'planning'
}

function sameArtifact(
  metadata: ArtifactMetadata,
  edge: ProvenanceEdge,
  nextMetadata: ArtifactMetadata,
  nextEdge: ProvenanceEdge,
): boolean {
  return metadata.hash === nextMetadata.hash
    && metadata.producer === nextMetadata.producer
    && metadata.labels.confidentiality === nextMetadata.labels.confidentiality
    && metadata.labels.integrity === nextMetadata.labels.integrity
    && edge.contractId === nextEdge.contractId
    && edge.producer === nextEdge.producer
    && JSON.stringify(edge.inputArtifactHashes) === JSON.stringify(nextEdge.inputArtifactHashes)
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function compareProvenanceEdges(left: ProvenanceEdge, right: ProvenanceEdge): number {
  return compareStrings(left.artifactHash, right.artifactHash)
    || compareStrings(left.inputArtifactHashes.join(','), right.inputArtifactHashes.join(','))
    || compareStrings(left.contractId, right.contractId)
    || compareStrings(left.producer, right.producer)
    || left.at - right.at
}

/**
 * Validate the complete provenance closure consumed by an artifact publication.
 * Inputs precede derivatives; every member must have provenance bound to this
 * Mission. Missing members, cycles, and mismatched edges fail closed.
 */
export function artifactPublishProvenance(
  snapshot: Pick<VafSnapshot, 'artifacts' | 'provenance' | 'contracts'>,
  command: Extract<VafCommand, { type: 'artifact.publish' }>,
): readonly ArtifactHash[] {
  const state = new Map<ArtifactHash, 'visiting' | 'done'>()
  const ordered: ArtifactHash[] = []
  const edges: ProvenanceEdge[] = []

  const visit = (hash: ArtifactHash): void => {
    const status = state.get(hash)
    if (status === 'visiting') throw new VafError('journal-corrupt', 'Cycle in artifact provenance')
    if (status === 'done') return
    state.set(hash, 'visiting')
    const artifact = own(snapshot.artifacts, hash)
    if (artifact === undefined) throw new VafError('artifact-missing', 'Provenance artifact is missing')
    if (artifact.hash !== hash) throw new VafError('journal-corrupt', 'Provenance artifact hash does not match its record key')
    const artifactEdges = [...(own(snapshot.provenance, hash) ?? [])].sort(compareProvenanceEdges)
    for (const edge of artifactEdges) {
      if (edge.artifactHash !== hash || edge.producer !== artifact.producer) {
        throw new VafError('journal-corrupt', 'Provenance edge does not match its artifact')
      }
      edges.push(edge)
      for (const input of [...edge.inputArtifactHashes].sort(compareStrings)) visit(input)
    }
    state.set(hash, 'done')
    ordered.push(hash)
  }

  for (const input of command.inputs ?? []) visit(input)
  const provenanceHashes = new Set(edges.map(edge => edge.artifactHash))
  if (ordered.some(hash => !provenanceHashes.has(hash))) {
    throw new VafError('invalid-transition', 'Artifact input provenance is incomplete')
  }
  for (const edge of edges) {
    const source = own(snapshot.contracts, edge.contractId)
    if (source === undefined || source.missionId !== command.missionId) {
      throw new VafError('invalid-transition', 'Artifact input provenance belongs to another mission')
    }
  }
  return ordered
}

function applyProjection(
  snapshot: MutableSnapshot,
  event: VafEvent,
  submittedArtifacts: ReadonlyMap<string, ArtifactHash>,
): void {
  const actor = own(snapshot.principals, event.actor)
  if (actor && actor.epoch !== event.actorEpoch) {
    throw new VafError('epoch-stale', 'Event actor epoch does not match the principal')
  }
  const command = event.payload
  switch (command.type) {
    case 'principal.register':
      setOwn(snapshot.principals, command.principal.id, command.principal)
      return
    case 'mission.create': {
      if (own(snapshot.missions, command.missionId)) {
        throw new VafError('invalid-transition', 'Mission already exists')
      }
      const allocatedUnits = command.contracts.reduce((total, contract) => total + usdToUnits(contract.budget), 0)
      if (allocatedUnits > usdToUnits(command.budget)) throw new VafError('budget-exceeded', 'Contract budgets exceed the Mission budget')
      const contractIds = command.contracts.map((contract) => contract.id)
      if (new Set(contractIds).size !== contractIds.length || contractIds.some((id) => own(snapshot.contracts, id))) {
        throw new VafError('invalid-transition', 'Contract already exists')
      }
      setOwn(snapshot.missions, command.missionId, {
        id: command.missionId,
        objective: command.objective,
        successCriteria: command.successCriteria,
        constraints: command.constraints,
        budget: command.budget,
        deadlineAt: command.deadlineAt,
        status: 'planning',
        contractIds,
        createdAt: command.at,
      })
      for (const contract of command.contracts) {
        setOwn(snapshot.contracts, contract.id, {
          id: contract.id,
          missionId: command.missionId,
          description: contract.description,
          dependsOn: contract.dependsOn ?? [],
          budget: contract.budget,
          deadlineAt: contract.deadlineAt,
          status: 'open',
        })
      }
      return
    }
    case 'mission.pause':
    case 'mission.cancel': {
      const mission = requireMission(snapshot, command.missionId)
      if (mission.status === 'settled' || mission.status === 'cancelled' || mission.status === 'failed') {
        throw new VafError('invalid-transition', 'Mission is terminal')
      }
      mission.status = command.type === 'mission.pause' ? 'paused' : 'cancelled'
      return
    }
    case 'mission.resume': {
      const mission = requireMission(snapshot, command.missionId)
      if (mission.status !== 'paused' && mission.status !== 'failed') {
        throw new VafError('invalid-transition', 'Mission is not resumable')
      }
      mission.status = 'executing'
      return
    }
    case 'contract.create': {
      const mission = requireActiveMission(snapshot, command.missionId)
      if (own(snapshot.contracts, command.contract.id)) {
        throw new VafError('invalid-transition', 'Contract already exists')
      }
      const allocatedUnits = mission.contractIds.reduce((total, id) => (
        total + usdToUnits(own(snapshot.contracts, id)?.budget ?? 0)
      ), usdToUnits(command.contract.budget))
      if (allocatedUnits > usdToUnits(mission.budget)) throw new VafError('budget-exceeded', 'Contract budgets exceed the Mission budget')
      setOwn(snapshot.contracts, command.contract.id, {
        id: command.contract.id,
        missionId: command.missionId,
        description: command.contract.description,
        dependsOn: command.contract.dependsOn ?? [],
        budget: command.contract.budget,
        deadlineAt: command.contract.deadlineAt,
        status: 'open',
      })
      mission.contractIds.push(command.contract.id)
      refreshMissionStatus(snapshot, command.missionId)
      return
    }
    case 'contract.claim': {
      requireActiveMission(snapshot, command.missionId)
      const contract = requireContract(snapshot, command)
      if (contract.status === 'running') {
        if (!contract.lease || contract.lease.expiresAt > command.at) {
          throw new VafError('already-claimed', 'Contract already leased')
        }
      } else if (contract.status !== 'open') {
        throw new VafError('invalid-transition', 'Contract is not open')
      }
      contract.status = 'running'
      contract.lease = { principal: event.actor, expiresAt: command.at + command.leaseMs }
      refreshMissionStatus(snapshot, command.missionId)
      return
    }
    case 'contract.submit': {
      requireActiveMission(snapshot, command.missionId)
      const contract = requireContract(snapshot, command)
      if (contract.status !== 'running' || contract.lease?.principal !== event.actor) {
        throw new VafError('invalid-transition', 'Actor is not the current lease holder')
      }
      if (contract.lease.expiresAt <= command.at) throw new VafError('lease-expired', 'Contract lease has expired')
      contract.status = 'submitted'
      delete contract.lease
      refreshMissionStatus(snapshot, command.missionId)
      return
    }
    case 'contract.fail': {
      requireActiveMission(snapshot, command.missionId)
      const contract = requireContract(snapshot, command)
      if (contract.status !== 'open' && contract.status !== 'assigned' && contract.status !== 'running') {
        throw new VafError('invalid-transition', 'Contract is not failurable')
      }
      contract.status = 'rejected'
      delete contract.lease
      refreshMissionStatus(snapshot, command.missionId)
      return
    }
    case 'contract.reopen': {
      const mission = requireMission(snapshot, command.missionId)
      if (mission.status === 'cancelled' || mission.status === 'settled') {
        throw new VafError('invalid-transition', 'Mission is terminal')
      }
      const contract = requireContract(snapshot, command)
      if (contract.status !== 'rejected') throw new VafError('invalid-transition', 'Contract is not reopenable')
      contract.status = 'open'
      delete contract.lease
      refreshMissionStatus(snapshot, command.missionId)
      return
    }
    case 'artifact.publish': {
      requireActiveMission(snapshot, command.missionId)
      const contract = requireContract(snapshot, command)
      if (contract.status !== 'running' || contract.lease?.principal !== event.actor) {
        throw new VafError('invalid-transition', 'Actor is not the current Contract lease holder')
      }
      if (contract.lease.expiresAt <= command.at) throw new VafError('lease-expired', 'Contract lease has expired')
      const labels = artifactPublishLabels(snapshot, command)
      artifactPublishProvenance(snapshot, command)
      const metadata: ArtifactMetadata = {
        hash: command.artifactHash,
        labels,
        producer: event.actor,
        status: 'admitted',
      }
      const edge: ProvenanceEdge = {
        artifactHash: command.artifactHash,
        inputArtifactHashes: command.inputs ?? [],
        contractId: command.contractId,
        producer: event.actor,
        at: command.at,
      }
      const existing = own(snapshot.artifacts, command.artifactHash)
      if (existing) {
        const prior = own(snapshot.provenance, command.artifactHash)?.[0]
        if (!prior || !sameArtifact(existing, prior, metadata, edge)) {
          throw new VafError('invalid-transition', 'Artifact hash conflicts with existing content')
        }
        return
      }
      setOwn(snapshot.artifacts, command.artifactHash, metadata)
      setOwn(snapshot.provenance, command.artifactHash, [edge])
      return
    }
    case 'attestation.issue': {
      requireActiveMission(snapshot, command.missionId)
      const contract = requireContract(snapshot, command)
      if (contract.status !== 'submitted') {
        throw new VafError('invalid-transition', 'Contract has not been submitted')
      }
      const artifact = own(snapshot.artifacts, command.artifactHash)
      if (!artifact) {
        throw new VafError('artifact-missing', 'Attestation artifact has not been published')
      }
      if (submittedArtifacts.get(command.contractId) !== command.artifactHash) {
        throw new VafError('invalid-transition', 'Attestation artifact does not match the contract submission')
      }
      const id = `attestation-${event.id}`
      setOwn(snapshot.attestations, id, {
        id,
        artifactHash: command.artifactHash,
        contractId: command.contractId,
        issuer: event.actor,
        verdict: command.verdict,
        labels: joinLabels(command.labels, artifact.labels),
        createdAt: command.at,
        expiresAt: command.expiresAt,
      })
      contract.status = command.verdict
      refreshMissionStatus(snapshot, command.missionId)
      return
    }
    case 'budget.reserve': {
      const id = `reservation-${event.id}`
      if (command.contractId !== undefined) {
        const contract = requireContract(snapshot, { missionId: command.missionId, contractId: command.contractId })
        const committed = Object.values(snapshot.budget).reduce((total, candidate) => (
          candidate.contractId === contract.id ? total + committedReservationAmount(candidate) : total
        ), 0)
        if (committed + usdToUnits(command.amount) > usdToUnits(contract.budget)) {
          throw new VafError('budget-exceeded', 'Reservation exceeds the Contract budget')
        }
      }
      setOwn(snapshot.budget, id, {
        id,
        missionId: command.missionId,
        ...(command.contractId === undefined ? {} : { contractId: command.contractId }),
        amount: command.amount,
        state: 'reserved',
        createdAt: command.at,
      })
      return
    }
    case 'budget.settle': {
      const reservation = own(snapshot.budget, command.reservationId)
      if (!reservation) throw new VafError('unknown-resource', 'Unknown budget reservation')
      const actualUsd = command.actualUsd ?? command.usage?.amount
      const unknown = command.outcome === 'unknown' || actualUsd === undefined
      if (reservation.state === 'settled' || reservation.state === 'unknown') {
        const sameState = unknown ? reservation.state === 'unknown' : reservation.state === 'settled'
        const sameAmount = unknown || (reservation.settledUsd !== undefined && usdToUnits(reservation.settledUsd) === usdToUnits(actualUsd!))
        const sameOutcome = reservation.outcome === undefined || reservation.outcome === command.outcome
        if (sameState && sameAmount && sameOutcome && canonicalJson(reservation.usage) === canonicalJson(command.usage)) return
        throw new VafError('idempotency-conflict', 'Budget reservation was already settled with a different result')
      }
      if (reservation.state !== 'reserved') throw new VafError('invalid-transition', 'Only a reserved budget can settle')
      if (reservation.contractId !== undefined) {
        const contract = own(snapshot.contracts, reservation.contractId)
        if (contract === undefined) throw new VafError('unknown-resource', 'Unknown budget Contract')
        if (contract.missionId !== reservation.missionId) throw new VafError('invalid-transition', 'Budget Contract belongs to another mission')
        const committed = Object.values(snapshot.budget).reduce((total, candidate) => (
          candidate.id === reservation.id || candidate.contractId !== reservation.contractId
            ? total
            : total + committedReservationAmount(candidate)
        ), 0)
        const nextAmount = unknown ? usdToUnits(reservation.amount) : usdToUnits(actualUsd!)
        if (committed + nextAmount > usdToUnits(contract.budget)) throw new VafError('budget-exceeded', 'Settlement exceeds the Contract budget')
      }
      reservation.state = unknown ? 'unknown' : 'settled'
      reservation.outcome = command.outcome
      reservation.settledAt = command.at
      if (command.usage !== undefined) reservation.usage = command.usage
      if (!unknown) reservation.settledUsd = actualUsd
      return
    }
    case 'capability.issue':
      setOwn(snapshot.capabilities, command.capability.id, command.capability)
      return
    case 'capability.revoke':
      setOwn(snapshot.revokedCapabilities, command.capabilityId, Math.max(
        own(snapshot.revokedCapabilities, command.capabilityId) ?? 0,
        command.epoch,
      ))
      return
    default:
      return
  }
}

/** Copy only top-level maps that the command can change. */
function copyStateFor(state: MutableSnapshot, type: VafCommand['type']): MutableSnapshot {
  const copy: MutableSnapshot = { ...state }
  switch (type) {
    case 'principal.register':
      copy.principals = { ...state.principals }
      return copy
    case 'mission.create':
      copy.missions = { ...state.missions }
      copy.contracts = { ...state.contracts }
      return copy
    case 'mission.pause':
    case 'mission.resume':
    case 'mission.cancel':
      copy.missions = { ...state.missions }
      return copy
    case 'contract.create':
      copy.contracts = { ...state.contracts }
      copy.missions = { ...state.missions }
      return copy
    case 'contract.claim':
    case 'contract.submit':
    case 'contract.fail':
    case 'contract.reopen':
      copy.contracts = { ...state.contracts }
      copy.missions = { ...state.missions }
      return copy
    case 'artifact.publish':
      copy.artifacts = { ...state.artifacts }
      copy.provenance = { ...state.provenance }
      return copy
    case 'attestation.issue':
      copy.attestations = { ...state.attestations }
      copy.contracts = { ...state.contracts }
      copy.missions = { ...state.missions }
      return copy
    case 'budget.reserve':
    case 'budget.settle':
      copy.budget = { ...state.budget }
      return copy
    case 'capability.issue':
      copy.capabilities = { ...state.capabilities }
      return copy
    case 'capability.revoke':
      copy.revokedCapabilities = { ...state.revokedCapabilities }
      return copy
    default:
      return copy
  }
}

/** Clone existing records that the projection mutates in place. */
function isolateMutatedRecords(state: MutableSnapshot, command: VafCommand): void {
  if (command.type === 'mission.pause' || command.type === 'mission.resume' || command.type === 'mission.cancel') {
    const mission = own(state.missions, command.missionId)
    if (mission !== undefined) setOwn(state.missions, command.missionId, { ...mission, contractIds: [...mission.contractIds] })
    return
  }
  if (command.type === 'contract.create') {
    const mission = own(state.missions, command.missionId)
    if (mission !== undefined) setOwn(state.missions, command.missionId, { ...mission, contractIds: [...mission.contractIds] })
    return
  }
  if (command.type === 'contract.claim' || command.type === 'contract.submit' || command.type === 'contract.fail' || command.type === 'contract.reopen' || command.type === 'attestation.issue') {
    const contract = own(state.contracts, command.contractId)
    if (contract !== undefined) setOwn(state.contracts, command.contractId, { ...contract })
    const mission = own(state.missions, command.missionId)
    if (mission !== undefined) setOwn(state.missions, command.missionId, { ...mission, contractIds: [...mission.contractIds] })
    return
  }
  if (command.type === 'budget.settle') {
    const reservation = own(state.budget, command.reservationId)
    if (reservation !== undefined) setOwn(state.budget, command.reservationId, { ...reservation })
  }
}

function applyValidatedEvent(state: MutableSnapshot, event: VafEvent): MutableSnapshot {
  const submittedArtifacts = submittedArtifactsBySnapshot.get(state) ?? new Map<string, ArtifactHash>()
  const next = copyStateFor(state, event.payload.type)
  isolateMutatedRecords(next, event.payload)
  applyProjection(next, event, submittedArtifacts)
  if (event.payload.type === 'contract.submit') {
    const submitted = new Map(submittedArtifacts)
    submitted.set(event.payload.contractId, event.payload.artifactHash)
    submittedArtifactsBySnapshot.set(next, submitted)
  } else if (event.payload.type === 'contract.reopen') {
    const submitted = new Map(submittedArtifacts)
    submitted.delete(event.payload.contractId)
    submittedArtifactsBySnapshot.set(next, submitted)
  } else if (submittedArtifacts.size > 0) {
    submittedArtifactsBySnapshot.set(next, submittedArtifacts)
  }
  next.lastHash = event.hash
  next.eventCount = state.eventCount + 1
  return deepFreeze(next)
}

/** Validate and apply one next-in-chain event without mutating the input view. */
export function applyEvent(snapshot: VafSnapshot, event: VafEvent): VafSnapshot {
  const validated = validateEvent(event, snapshot.eventCount, snapshot.lastHash, new Set())
  return applyValidatedEvent(snapshot as MutableSnapshot, validated)
}

/** Replay a complete event chain into a deterministic snapshot. */
export function replayEvents(events: readonly VafEvent[]): ReplayResult {
  let snapshot = deepFreeze(emptySnapshot() as MutableSnapshot)
  const parsedEvents: VafEvent[] = []
  const commandIds = new Set<string>()
  let previousHash: ArtifactHash | null = null
  for (let index = 0; index < events.length; index += 1) {
    const event = validateEvent(events[index], index, previousHash, commandIds)
    try {
      snapshot = applyValidatedEvent(snapshot, event)
    } catch (error) {
      if (error instanceof VafError) corrupt('Invalid journal projection', index)
      throw error
    }
    parsedEvents.push(event)
    commandIds.add(event.commandId)
    previousHash = event.hash
  }
  return { snapshot, events: parsedEvents }
}

function outboxEntry(event: VafEvent, cursor: number): OutboxEntry {
  return {
    cursor,
    eventId: event.id,
    commandId: event.commandId,
    type: event.type,
    at: event.at,
    actor: event.actor,
    payload: structuredClone(event.payload),
  }
}

/** Derive outbox delivery records from committed events only. */
export function deriveOutbox(events: readonly VafEvent[], cursor = 0): readonly OutboxEntry[] {
  if (!Number.isInteger(cursor) || cursor < 0) throw new VafError('invalid-request', 'Invalid outbox cursor')
  return events.slice(cursor).map((event, index) => outboxEntry(event, cursor + index))
}

/** Deep-copy a snapshot for callers that need mutable independent data. */
export function cloneSnapshot(state: VafSnapshot): VafSnapshot {
  const copyRecord = <T>(record: Record<string, T>, clone: (value: T) => T): Record<string, T> => {
    const copy: Record<string, T> = {}
    for (const key of Object.keys(record)) setOwn(copy, key, clone(record[key]!))
    return copy
  }
  const copy: VafSnapshot = {
    principals: copyRecord(state.principals, (principal) => ({ ...principal })),
    missions: copyRecord(state.missions, (mission) => ({ ...mission, contractIds: [...mission.contractIds] })),
    contracts: copyRecord(state.contracts, (contract) => (contract.lease === undefined
      ? { ...contract, dependsOn: [...contract.dependsOn] }
      : { ...contract, dependsOn: [...contract.dependsOn], lease: { ...contract.lease } })),
    capabilities: copyRecord(state.capabilities, (capability) => ({
      ...capability,
      labels: { ...capability.labels },
      caveats: [...capability.caveats],
    })),
    artifacts: copyRecord(state.artifacts, (artifact) => ({ ...artifact, labels: { ...artifact.labels } })),
    attestations: copyRecord(state.attestations, (attestation) => ({ ...attestation, labels: { ...attestation.labels } })),
    provenance: copyRecord(state.provenance, (edges) => edges.map((edge) => ({
      ...edge,
      inputArtifactHashes: [...edge.inputArtifactHashes],
    }))),
    budget: copyRecord(state.budget, (reservation) => (reservation.usage === undefined
      ? { ...reservation }
      : { ...reservation, usage: { ...reservation.usage } })),
    revokedCapabilities: copyRecord(state.revokedCapabilities, (epoch) => epoch),
    lastHash: state.lastHash,
    eventCount: state.eventCount,
  }
  const submittedArtifacts = submittedArtifactsBySnapshot.get(state)
  if (submittedArtifacts !== undefined) submittedArtifactsBySnapshot.set(copy, submittedArtifacts)
  return copy
}

/** Incremental copy-on-write projection with an atomically updated outbox. */
export class Projection {
  private state: MutableSnapshot
  private commandIds: Set<string>
  private outboxEntries: OutboxEntry[]

  constructor(seed: readonly VafEvent[] = []) {
    const replayed = replayEvents(seed)
    this.state = replayed.snapshot as MutableSnapshot
    this.commandIds = new Set(replayed.events.map((event) => event.commandId))
    this.outboxEntries = [...deriveOutbox(replayed.events)]
  }

  apply(event: VafEvent): VafSnapshot {
    return this.applyMany([event])
  }

  applyMany(events: readonly VafEvent[]): VafSnapshot {
    let next = this.state
    const commandIds = new Set(this.commandIds)
    const entries: OutboxEntry[] = []
    let previousHash = next.lastHash
    let index = next.eventCount
    for (const candidate of events) {
      const event = validateEvent(candidate, index, previousHash, commandIds)
      next = applyValidatedEvent(next, event)
      commandIds.add(event.commandId)
      entries.push(outboxEntry(event, index))
      previousHash = event.hash
      index += 1
    }
    this.state = next
    this.commandIds = commandIds
    for (const entry of entries) this.outboxEntries.push(entry)
    return this.state
  }

  view(): VafSnapshot {
    return this.state
  }

  snapshot(): VafSnapshot {
    return cloneSnapshot(this.state)
  }

  replay(events: readonly VafEvent[]): VafSnapshot {
    return replayEvents(events).snapshot
  }

  outbox(): readonly OutboxEntry[] {
    return this.outboxSince(0)
  }

  outboxSince(cursor: number): readonly OutboxEntry[] {
    if (!Number.isInteger(cursor) || cursor < 0) throw new VafError('invalid-request', 'Invalid outbox cursor')
    return this.outboxEntries.slice(cursor).map((entry) => ({ ...entry, payload: structuredClone(entry.payload) }))
  }

  get eventCount(): number {
    return this.state.eventCount
  }

  get lastHash(): ArtifactHash | null {
    return this.state.lastHash
  }
}
