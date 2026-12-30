/** Browser-safe, immutable projection of authorized CCE journal events. */
import {
  CceError,
  eventId,
  eventSchema,
  type ArtifactMetadata,
  type Attestation,
  type BudgetReservation,
  type Capability,
  type CceEvent,
  type CceSnapshot,
  type Principal,
  type ProvenanceEdge,
} from '../../cce/protocol.ts'

type Mutable<T> = { -readonly [K in keyof T]: T[K] }
type MutableSnapshot = {
  principals: Record<string, Principal>
  missions: Record<string, Mutable<CceSnapshot['missions'][string]>>
  contracts: Record<string, Mutable<CceSnapshot['contracts'][string]>>
  capabilities: Record<string, Capability>
  artifacts: Record<string, ArtifactMetadata>
  attestations: Record<string, Attestation>
  provenance: Record<string, ProvenanceEdge[]>
  budget: Record<string, Mutable<BudgetReservation>>
  revokedCapabilities: Record<string, number>
  lastHash: CceSnapshot['lastHash']
  eventCount: number
}

type ContractCommand = Extract<CceEvent['payload'], { type: 'contract.claim' | 'contract.submit' | 'attestation.issue' }>

function own<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

function setOwn<T>(record: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(record, key, { value, writable: true, enumerable: true, configurable: true })
}

function corrupt(message: string): never {
  throw new CceError('journal-corrupt', message)
}

function requireContract(snapshot: MutableSnapshot, command: ContractCommand): Mutable<CceSnapshot['contracts'][string]> {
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
 * Derive one Mission's status from its Contracts, mirroring the host journal.
 *
 * Mission status is never set by a command; keeping this rule byte-identical to
 * the host projection is what lets the browser view match a real replay.
 */
function refreshMissionStatus(snapshot: MutableSnapshot, missionId: string): void {
  const mission = own(snapshot.missions, missionId)
  if (mission === undefined) return
  const contracts = mission.contractIds
    .map((id) => own(snapshot.contracts, id))
    .filter((contract): contract is Mutable<CceSnapshot['contracts'][string]> => contract !== undefined)
  if (contracts.length === 0) return
  const every = (...statuses: readonly string[]): boolean => contracts.every((contract) => statuses.includes(contract.status))
  mission.status = contracts.some((contract) => contract.status === 'rejected') ? 'failed'
    : every('accepted', 'settled') ? 'settled'
    : every('submitted', 'accepted', 'settled') ? 'verifying'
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

/**
 * Apply one next-in-chain event without retaining mutable aliases to the input.
 * Hash computation stays host-owned; the browser verifies ordering and linkage so
 * a gap or divergent response is rejected and reconciled from a fresh snapshot.
 */
export function applyCceEvent(snapshot: CceSnapshot, event: CceEvent): CceSnapshot {
  let parsed: CceEvent
  try {
    parsed = eventSchema.parse(event)
  } catch {
    return corrupt('Invalid CCE event schema')
  }
  if (parsed.id !== eventId(`event-${snapshot.eventCount + 1}`)) corrupt('Unexpected CCE event id')
  if (parsed.previousHash !== snapshot.lastHash) corrupt('Broken CCE event hash chain')
  if (parsed.commandId !== parsed.payload.id || parsed.type !== parsed.payload.type || parsed.at !== parsed.payload.at) {
    corrupt('CCE event envelope does not match its payload')
  }
  const next = structuredClone(snapshot) as MutableSnapshot
  applyProjection(next, parsed)
  next.lastHash = parsed.hash
  next.eventCount = snapshot.eventCount + 1
  return next
}
