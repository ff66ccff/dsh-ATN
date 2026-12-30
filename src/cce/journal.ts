/**
 * In-memory append-only CCE journal with canonical SHA-256 chaining and
 * deterministic snapshot replay.
 *
 * @module dsh-atn/cce/journal
 */
import { createHash } from 'node:crypto'
import {
  artifactHash, commandSchema, emptySnapshot, eventId, eventSchema, CceError,
  type ArtifactHash, type ArtifactMetadata, type Attestation, type BudgetReservation,
  type Capability, type CceCommand, type CceEvent, type CceSnapshot, type CommandId, type Contract,
  type Mission, type Principal, type PrincipalId, type ProvenanceEdge,
} from './protocol.ts'
export interface Journal {
  append(command: CceCommand, actor: PrincipalId): Promise<CceEvent>
  lookup(commandId: CommandId): CceEvent | undefined
  runExclusive<T>(operation: () => Promise<T>): Promise<T>
  snapshot(): CceSnapshot
  /**
   * Read the current state without copying it.
   *
   * The returned view is stable: an append never mutates any object reachable
   * from a view handed out earlier, so a caller may hold it across awaits. Treat
   * it as read-only; use {@link Journal.snapshot} when the caller may mutate.
   */
  view(): CceSnapshot
  replay(events: readonly CceEvent[]): CceSnapshot
  restore(events: readonly CceEvent[]): void
  events(): readonly CceEvent[]
  /**
   * Read the events after a zero-based cursor without copying the ones before it.
   *
   * The returned array is a fresh shallow copy; its events are immutable and must
   * be treated as read-only. Use {@link Journal.events} when the caller may
   * mutate the result.
   */
  eventsSince(cursor: number): readonly CceEvent[]
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] }
type MutableSnapshot = {
  principals: Record<string, Principal>
  missions: Record<string, Mutable<Mission>>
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
type IndexedCommand = { event: CceEvent; actor: PrincipalId; payload: string }
type ContractCommand = Extract<CceCommand, { type: 'contract.claim' | 'contract.submit' | 'attestation.issue' }>

function own<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

function setOwn<T>(record: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(record, key, { value, writable: true, enumerable: true, configurable: true })
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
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

/**
 * Hash one envelope from an already-canonical payload.
 *
 * Key order matches {@link canonicalJson} exactly; `validateEvent` re-derives
 * every stored hash with the general encoder, so any divergence fails closed.
 */
function hashEventWithPayload(event: Omit<CceEvent, 'hash'>, payloadJson: string): ArtifactHash {
  const previous = event.previousHash === null ? 'null' : JSON.stringify(event.previousHash)
  return artifactHash(createHash('sha256').update(
    `{"actor":${JSON.stringify(event.actor)},"actorEpoch":${JSON.stringify(event.actorEpoch)},`
    + `"at":${JSON.stringify(event.at)},"commandId":${JSON.stringify(event.commandId)},`
    + `"id":${JSON.stringify(event.id)},"payload":${payloadJson},"previousHash":${previous},`
    + `"type":${JSON.stringify(event.type)}}`,
    'utf8',
  ).digest('hex'))
}

function hashEvent(event: Omit<CceEvent, 'hash'>): ArtifactHash {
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

function corrupt(message: string, index: number): never {
  throw new CceError('journal-corrupt', message, { index })
}

function validateEvent(
  event: unknown,
  index: number,
  previousHash: ArtifactHash | null,
  commandIds: ReadonlySet<string>,
): CceEvent {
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

function requireContract(snapshot: MutableSnapshot, command: ContractCommand): Mutable<Contract> {
  const contract = own(snapshot.contracts, command.contractId)
  if (!contract) throw new CceError('unknown-resource', 'Unknown contract')
  if (contract.missionId !== command.missionId) {
    throw new CceError('invalid-transition', 'Contract belongs to another mission')
  }
  return contract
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

/**
 * Derive one Mission's status from its Contracts.
 *
 * Mission status is never set by a command: it is a pure projection of Contract
 * acceptances, so replay and live append agree by construction.
 */
function refreshMissionStatus(snapshot: MutableSnapshot, missionId: string): void {
  const mission = own(snapshot.missions, missionId)
  if (mission === undefined) return
  const contracts = mission.contractIds
    .map((id) => own(snapshot.contracts, id))
    .filter((contract): contract is Mutable<Contract> => contract !== undefined)
  if (contracts.length === 0) return
  const every = (...statuses: readonly string[]): boolean => contracts.every((contract) => statuses.includes(contract.status))
  mission.status = contracts.some((contract) => contract.status === 'rejected') ? 'failed'
    : every('accepted', 'settled') ? 'settled'
    : every('submitted', 'accepted', 'settled') ? 'verifying'
    // Any contract that left `open` means work started; remaining open contracts
    // keep the mission executing rather than settled or verifying.
    : contracts.some((contract) => contract.status !== 'open') ? 'executing'
    : 'open'
}

function applyProjection(snapshot: MutableSnapshot, event: CceEvent): void {
  const actor = own(snapshot.principals, event.actor)
  if (actor && actor.epoch !== event.actorEpoch) throw new CceError('epoch-stale', 'Event actor epoch does not match the principal')
  const command = event.payload
  switch (command.type) {
    case 'principal.register':
      setOwn(snapshot.principals, command.principal.id, command.principal)
      return
    case 'mission.create': {
      if (own(snapshot.missions, command.missionId)) throw new CceError('invalid-transition', 'Mission already exists')
      const contractIds = command.contracts.map((contract) => contract.id)
      if (new Set(contractIds).size !== contractIds.length || contractIds.some((id) => own(snapshot.contracts, id))) {
        throw new CceError('invalid-transition', 'Contract already exists')
      }
      setOwn(snapshot.missions, command.missionId, {
        id: command.missionId, objective: command.objective, successCriteria: command.successCriteria,
        constraints: command.constraints, budget: command.budget, deadlineAt: command.deadlineAt,
        status: 'open', contractIds, createdAt: command.at,
      })
      for (const contract of command.contracts) {
        setOwn(snapshot.contracts, contract.id, {
          id: contract.id, missionId: command.missionId, description: contract.description,
          dependsOn: contract.dependsOn ?? [], budget: contract.budget,
          deadlineAt: contract.deadlineAt, status: 'open',
        })
      }
      return
    }
    case 'contract.claim': {
      const contract = requireContract(snapshot, command)
      if (contract.status === 'leased') {
        if (!contract.lease || contract.lease.expiresAt > command.at) {
          throw new CceError('already-claimed', 'Contract already leased')
        }
      } else if (contract.status !== 'open') {
        throw new CceError('invalid-transition', 'Contract is not open')
      }
      contract.status = 'leased'
      contract.lease = { principal: event.actor, expiresAt: command.at + command.leaseMs }
      refreshMissionStatus(snapshot, command.missionId)
      return
    }
    case 'contract.submit': {
      const contract = requireContract(snapshot, command)
      if (contract.status !== 'leased' || contract.lease?.principal !== event.actor) {
        throw new CceError('invalid-transition', 'Actor is not the current lease holder')
      }
      if (contract.lease.expiresAt <= command.at) throw new CceError('lease-expired', 'Contract lease has expired')
      contract.status = 'submitted'
      contract.submittedArtifactHash = command.artifactHash
      delete contract.lease
      refreshMissionStatus(snapshot, command.missionId)
      return
    }
    case 'artifact.publish': {
      const metadata: ArtifactMetadata = { hash: command.artifactHash, labels: command.labels, producer: event.actor }
      const edge: ProvenanceEdge = {
        artifactHash: command.artifactHash, inputArtifactHashes: command.inputs ?? [],
        contractId: command.contractId, producer: event.actor, at: command.at,
      }
      const existing = own(snapshot.artifacts, command.artifactHash)
      if (existing) {
        const prior = own(snapshot.provenance, command.artifactHash)?.[0]
        if (!prior || !sameArtifact(existing, prior, metadata, edge)) {
          throw new CceError('invalid-transition', 'Artifact hash conflicts with existing content')
        }
        return
      }
      setOwn(snapshot.artifacts, command.artifactHash, metadata)
      setOwn(snapshot.provenance, command.artifactHash, [edge])
      return
    }
    case 'attestation.issue': {
      const contract = requireContract(snapshot, command)
      const id = `attestation-${event.id}`
      setOwn(snapshot.attestations, id, {
        id, artifactHash: command.artifactHash, contractId: command.contractId, issuer: event.actor,
        verdict: command.verdict, labels: command.labels, createdAt: command.at, expiresAt: command.expiresAt,
      })
      contract.status = command.verdict
      refreshMissionStatus(snapshot, command.missionId)
      return
    }
    case 'budget.reserve': {
      const id = `reservation-${event.id}`
      setOwn(snapshot.budget, id, {
        id, missionId: command.missionId,
        ...(command.contractId === undefined ? {} : { contractId: command.contractId }),
        amount: command.amount, state: 'reserved', createdAt: command.at,
      })
      return
    }
    case 'budget.settle': {
      const reservation = own(snapshot.budget, command.reservationId)
      if (!reservation) throw new CceError('unknown-resource', 'Unknown budget reservation')
      reservation.state = command.outcome === 'unknown' ? 'unknown' : 'settled'
      reservation.settledAt = command.at
      if (command.usage !== undefined) reservation.usage = command.usage
      return
    }
    case 'capability.issue':
      setOwn(snapshot.capabilities, command.capability.id, command.capability)
      return
    case 'capability.revoke':
      setOwn(snapshot.revokedCapabilities, command.capabilityId, Math.max(
        own(snapshot.revokedCapabilities, command.capabilityId) ?? 0, command.epoch,
      ))
      return
  }
}

function replayState(events: readonly CceEvent[]): { snapshot: MutableSnapshot; events: CceEvent[] } {
  const snapshot = emptySnapshot() as MutableSnapshot
  const parsedEvents: CceEvent[] = []
  const commandIds = new Set<string>()
  let previousHash: ArtifactHash | null = null
  for (let index = 0; index < events.length; index += 1) {
    const event = validateEvent(events[index], index, previousHash, commandIds)
    try {
      applyProjection(snapshot, event)
    } catch (error) {
      if (error instanceof CceError) corrupt('Invalid journal projection', index)
      throw error
    }
    parsedEvents.push(event)
    commandIds.add(event.commandId)
    previousHash = event.hash
    snapshot.lastHash = event.hash
    snapshot.eventCount += 1
  }
  return { snapshot, events: parsedEvents }
}

/**
 * Copy only the top-level record maps one command can change, so an append never
 * clones a whole snapshot. Records the projection mutates in place are copied by
 * {@link isolateMutatedRecords} first, which keeps every previously returned view
 * unchanged.
 */
function copyStateFor(state: MutableSnapshot, type: CceCommand['type']): MutableSnapshot {
  const copy: MutableSnapshot = { ...state }
  switch (type) {
    case 'principal.register':
      copy.principals = { ...state.principals }
      return copy
    case 'mission.create':
      copy.missions = { ...state.missions }
      copy.contracts = { ...state.contracts }
      return copy
    case 'contract.claim':
    case 'contract.submit':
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
  }
}

function isolateMutatedRecords(state: MutableSnapshot, command: CceCommand): void {
  if (command.type === 'contract.claim' || command.type === 'contract.submit' || command.type === 'attestation.issue') {
    const contract = own(state.contracts, command.contractId)
    if (contract !== undefined) {
      setOwn(state.contracts, command.contractId, contract.lease === undefined
        ? { ...contract }
        : { ...contract, lease: { ...contract.lease } })
    }
    const mission = own(state.missions, command.missionId)
    if (mission !== undefined) setOwn(state.missions, command.missionId, { ...mission, contractIds: [...mission.contractIds] })
    return
  }
  if (command.type === 'budget.settle') {
    const reservation = own(state.budget, command.reservationId)
    if (reservation !== undefined) setOwn(state.budget, command.reservationId, { ...reservation })
  }
}

/**
 * Copy a projection into an independent, caller-mutable snapshot.
 *
 * Every record shape the journal stores is known, so this copies the exact nested
 * parts (lease, labels, provenance edges, usage, dependency and contract-id
 * arrays) instead of running a generic structured clone over the whole state.
 */
export function cloneSnapshot(state: CceSnapshot): CceSnapshot {
  const copyRecord = <T>(record: Record<string, T>, clone: (value: T) => T): Record<string, T> => {
    const copy: Record<string, T> = {}
    for (const key of Object.keys(record)) setOwn(copy, key, clone(record[key]!))
    return copy
  }
  return {
    principals: copyRecord(state.principals, (principal) => ({ ...principal })),
    missions: copyRecord(state.missions, (mission) => ({ ...mission, contractIds: [...mission.contractIds] })),
    contracts: copyRecord(state.contracts, (contract) => (contract.lease === undefined
      ? { ...contract, dependsOn: [...contract.dependsOn] }
      : { ...contract, dependsOn: [...contract.dependsOn], lease: { ...contract.lease } })),
    capabilities: copyRecord(state.capabilities, (capability) => ({ ...capability,
      labels: { ...capability.labels }, caveats: [...capability.caveats] })),
    artifacts: copyRecord(state.artifacts, (artifact) => ({ ...artifact, labels: { ...artifact.labels } })),
    attestations: copyRecord(state.attestations, (attestation) => ({ ...attestation, labels: { ...attestation.labels } })),
    provenance: copyRecord(state.provenance, (edges) => edges.map((edge) => ({ ...edge,
      inputArtifactHashes: [...edge.inputArtifactHashes] }))),
    budget: copyRecord(state.budget, (reservation) => (reservation.usage === undefined
      ? { ...reservation }
      : { ...reservation, usage: { ...reservation.usage } })),
    revokedCapabilities: copyRecord(state.revokedCapabilities, (epoch) => epoch),
    lastHash: state.lastHash,
    eventCount: state.eventCount,
  }
}

export class InMemoryJournal implements Journal {
  private eventLog: CceEvent[]
  private state: MutableSnapshot
  private commandIndex: Map<string, IndexedCommand>
  private exclusiveTail: Promise<void> = Promise.resolve()

  constructor(seed: readonly CceEvent[] = []) {
    const replayed = replayState(seed)
    this.eventLog = replayed.events
    this.state = replayed.snapshot
    this.commandIndex = new Map(this.eventLog.map((event) => [event.commandId, {
      event, actor: event.actor, payload: canonicalJson(event.payload),
    }]))
  }

  async append(command: CceCommand, actor: PrincipalId): Promise<CceEvent> {
    const parsed = commandSchema.safeParse(command)
    if (!parsed.success || typeof actor !== 'string') throw new CceError('invalid-request', 'Invalid CCE command')
    const payload = parsed.data
    const payloadKey = canonicalJson(payload)
    const existing = this.commandIndex.get(payload.id)
    if (existing) {
      if (existing.actor === actor && existing.payload === payloadKey) return structuredClone(existing.event)
      throw new CceError('idempotency-conflict', 'CommandId was already used with different content')
    }
    const unsigned = {
      id: eventId(`event-${this.eventLog.length + 1}`), commandId: payload.id, type: payload.type,
      at: payload.at, actor, actorEpoch: own(this.state.principals, actor)?.epoch ?? 0,
      payload, previousHash: this.state.lastHash,
    }
    const event: CceEvent = { ...unsigned, hash: hashEventWithPayload(unsigned, payloadKey) }
    const nextState = copyStateFor(this.state, payload.type)
    isolateMutatedRecords(nextState, payload)
    applyProjection(nextState, event)
    nextState.lastHash = event.hash
    nextState.eventCount += 1
    this.eventLog.push(event)
    this.state = nextState
    this.commandIndex.set(payload.id, { event, actor, payload: payloadKey })
    return structuredClone(event)
  }

  lookup(commandId: CommandId): CceEvent | undefined {
    const entry = this.commandIndex.get(commandId)
    return entry === undefined ? undefined : structuredClone(entry.event)
  }

  runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.exclusiveTail.then(operation, operation)
    this.exclusiveTail = run.then(() => undefined, () => undefined)
    return run
  }

  snapshot(): CceSnapshot {
    return cloneSnapshot(this.state)
  }

  /** Read the projection without copying it; see {@link Journal.view}. */
  view(): CceSnapshot {
    return this.state
  }

  replay(events: readonly CceEvent[]): CceSnapshot {
    return replayState(events).snapshot
  }

  restore(events: readonly CceEvent[]): void {
    if (this.eventLog.length > 0) {
      throw new CceError('invalid-transition', 'Cannot restore a non-empty journal')
    }
    const replayed = replayState(events)
    this.eventLog = replayed.events
    this.state = replayed.snapshot
    this.commandIndex = new Map(this.eventLog.map((event) => [event.commandId, {
      event, actor: event.actor, payload: canonicalJson(event.payload),
    }]))
  }

  events(): readonly CceEvent[] {
    return structuredClone(this.eventLog)
  }

  eventsSince(cursor: number): readonly CceEvent[] {
    if (!Number.isInteger(cursor) || cursor < 0) throw new CceError('invalid-request', 'Invalid event cursor')
    return this.eventLog.slice(cursor)
  }
}
