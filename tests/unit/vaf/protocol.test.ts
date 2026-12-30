/**
 * VAF wire-contract tests: branded identifiers, durable records, commands,
 * events, snapshots, label flow, and stable errors.
 *
 * @module dsh-atn/tests/unit/vaf/protocol
 */

import { strict as assert } from 'node:assert'
import test from 'node:test'
import * as protocol from '../../../src/vaf/protocol.ts'
import {
  artifactHash,
  artifactHashSchema,
  artifactMetadataSchema,
  artifactSchema,
  attestationSchema,
  budgetReservationSchema,
  canFlow,
  capabilitySchema,
  commandId,
  commandSchema,
  contractId,
  contractSchema,
  emptySnapshot,
  eventId,
  eventSchema,
  joinLabels,
  labelSetSchema,
  missionId,
  missionSchema,
  principalId,
  principalSchema,
  provenanceEdgeSchema,
  snapshotSchema,
  VafError,
  usdToUnits,
  unitsToUsd,
  type VafCommand,
  type VafErrorCode,
  type VafEvent,
  type VafSnapshot,
} from '../../../src/vaf/protocol.ts'

const labels = { confidentiality: 1, integrity: 2 } as const
const principal = {
  id: principalId('principal-1'),
  kind: 'agent',
  displayName: 'Worker',
  epoch: 3,
} as const
const mission = {
  id: missionId('mission-1'),
  objective: 'Ship the vertical slice',
  successCriteria: 'All acceptance tests pass',
  constraints: 'No paid model calls',
  budget: 100,
  deadlineAt: 1_000,
  status: 'planning',
  contractIds: [contractId('contract-1')],
  createdAt: 10,
} as const
const capability = {
  id: 'capability-1',
  issuer: principalId('host'),
  principal: principal.id,
  action: 'artifact.read',
  resource: 'artifact:artifact-1',
  labels,
  expiresAt: 500,
  epoch: 3,
  caveats: ['mission-1'],
  status: 'active',
} as const
const contract = {
  id: contractId('contract-1'),
  missionId: mission.id,
  description: 'Implement the protocol',
  dependsOn: [],
  budget: 25,
  deadlineAt: 900,
  status: 'assigned',
} as const
const artifactMetadata = {
  hash: artifactHash('a'.repeat(64)),
  labels,
  producer: principal.id,
  status: 'admitted',
} as const
const attestation = {
  id: 'attestation-1',
  artifactHash: artifactMetadata.hash,
  contractId: contract.id,
  issuer: principal.id,
  verdict: 'accepted',
  labels,
  createdAt: 20,
  expiresAt: 100,
} as const
const reservation = {
  id: 'reservation-1',
  missionId: mission.id,
  contractId: contract.id,
  amount: 25,
  state: 'reserved',
  createdAt: 30,
} as const

const commands: readonly VafCommand[] = [
  {
    type: 'principal.register',
    id: commandId('command-0'),
    at: 9,
    principal,
  },
  {
    type: 'mission.create',
    id: commandId('command-1'),
    at: 10,
    missionId: mission.id,
    objective: mission.objective,
    successCriteria: mission.successCriteria,
    constraints: mission.constraints,
    budget: mission.budget,
    deadlineAt: mission.deadlineAt,
    contracts: [{
      id: contract.id,
      description: contract.description,
      dependsOn: [],
      budget: contract.budget,
      deadlineAt: contract.deadlineAt,
    }],
  },
  {
    type: 'mission.pause',
    id: commandId('command-2'),
    at: 11,
    missionId: mission.id,
  },
  {
    type: 'mission.resume',
    id: commandId('command-resume'),
    at: 11,
    missionId: mission.id,
  },
  {
    type: 'mission.cancel',
    id: commandId('command-3'),
    at: 12,
    missionId: mission.id,
  },
  {
    type: 'contract.create',
    id: commandId('command-4'),
    at: 13,
    missionId: mission.id,
    contract: {
      id: contract.id,
      description: contract.description,
      dependsOn: [],
      budget: contract.budget,
      deadlineAt: contract.deadlineAt,
    },
  },
  {
    type: 'contract.claim',
    id: commandId('command-5'),
    at: 14,
    missionId: mission.id,
    contractId: contract.id,
    leaseMs: 100,
  },
  {
    type: 'contract.submit',
    id: commandId('command-6'),
    at: 15,
    missionId: mission.id,
    contractId: contract.id,
    artifactHash: artifactMetadata.hash,
  },
  {
    type: 'contract.fail',
    id: commandId('command-fail'),
    at: 15,
    missionId: mission.id,
    contractId: contract.id,
    reason: 'retry-exhausted',
  },
  {
    type: 'contract.reopen',
    id: commandId('command-reopen'),
    at: 16,
    missionId: mission.id,
    contractId: contract.id,
  },
  {
    type: 'artifact.publish',
    id: commandId('command-7'),
    at: 16,
    missionId: mission.id,
    contractId: contract.id,
    artifactHash: artifactMetadata.hash,
    labels,
  },
  {
    type: 'artifact.read',
    id: commandId('command-8'),
    at: 17,
    missionId: mission.id,
    artifactHash: artifactMetadata.hash,
  },
  {
    type: 'artifact.search',
    id: commandId('command-9'),
    at: 18,
    missionId: mission.id,
    query: 'protocol',
    limit: 10,
  },
  {
    type: 'attestation.issue',
    id: commandId('command-10'),
    at: 19,
    missionId: mission.id,
    contractId: contract.id,
    artifactHash: artifactMetadata.hash,
    verdict: 'accepted',
    labels,
    expiresAt: 100,
  },
  {
    type: 'budget.reserve',
    id: commandId('command-11'),
    at: 20,
    missionId: mission.id,
    contractId: contract.id,
    amount: 25,
  },
  {
    type: 'budget.settle',
    id: commandId('command-12'),
    at: 21,
    reservationId: reservation.id,
    outcome: 'unknown',
  },
  {
    type: 'capability.issue',
    id: commandId('command-13'),
    at: 22,
    capability,
  },
  {
    type: 'capability.revoke',
    id: commandId('command-14'),
    at: 23,
    capabilityId: capability.id,
    epoch: 4,
  },
  {
    type: 'agent.spawn',
    id: commandId('command-15'),
    at: 24,
    missionId: mission.id,
    payload: { contractId: contract.id, profile: 'worker' },
  },
  {
    type: 'agent.wake',
    id: commandId('command-16'),
    at: 25,
    missionId: mission.id,
    payload: { agentId: 'agent-1' },
  },
  {
    type: 'workflow.propose',
    id: commandId('command-17'),
    at: 26,
    missionId: mission.id,
    payload: { contractIds: [contract.id] },
  },
  {
    type: 'workflow.approve',
    id: commandId('command-18'),
    at: 27,
    missionId: mission.id,
    payload: { proposalId: commandId('command-17') },
  },
]

test('brand constructors preserve identifier values', () => {
  assert.equal(principalId('p-1'), 'p-1')
  assert.equal(missionId('m-1'), 'm-1')
  assert.equal(contractId('c-1'), 'c-1')
  assert.equal(artifactHash('hash-1'), 'hash-1')
  assert.equal(commandId('command-1'), 'command-1')
  assert.equal(eventId('event-1'), 'event-1')
})

test('record schemas accept the protocol primitives', () => {
  assert.deepEqual(labelSetSchema.parse(labels), labels)
  assert.deepEqual(principalSchema.parse(principal), principal)
  assert.deepEqual(missionSchema.parse(mission), mission)
  assert.deepEqual(capabilitySchema.parse(capability), capability)
  assert.deepEqual(contractSchema.parse(contract), contract)
  assert.deepEqual(artifactMetadataSchema.parse(artifactMetadata), artifactMetadata)
  assert.deepEqual(artifactSchema.parse({ ...artifactMetadata, bytes: new Uint8Array([1, 2]) }), {
    ...artifactMetadata,
    bytes: new Uint8Array([1, 2]),
  })
  assert.deepEqual(attestationSchema.parse(attestation), attestation)
  assert.deepEqual(budgetReservationSchema.parse(reservation), reservation)
  assert.deepEqual(provenanceEdgeSchema.parse({
    artifactHash: artifactMetadata.hash,
    inputArtifactHashes: [],
    contractId: contract.id,
    producer: principal.id,
    at: 20,
  }), {
    artifactHash: artifactMetadata.hash,
    inputArtifactHashes: [],
    contractId: contract.id,
    producer: principal.id,
    at: 20,
  })
})

test('record schemas reject malformed fields and unknown statuses', () => {
  assert.equal(labelSetSchema.safeParse({ confidentiality: 'high', integrity: 2 }).success, false)
  assert.equal(principalSchema.safeParse({ ...principal, kind: 'robot' }).success, false)
  assert.equal(missionSchema.safeParse({ ...mission, status: 'complete' }).success, false)
  assert.equal(capabilitySchema.safeParse({ ...capability, action: 'anything' }).success, false)
  assert.equal(capabilitySchema.safeParse({ ...capability, status: 'pending' }).success, false)
  assert.equal(contractSchema.safeParse({ ...contract, status: 'complete' }).success, false)
  assert.equal(artifactMetadataSchema.safeParse({ ...artifactMetadata, hash: 42 }).success, false)
  assert.equal(artifactHashSchema.safeParse('').success, false)
  assert.equal(artifactHashSchema.safeParse('../../escape').success, false)
  assert.equal(artifactHashSchema.safeParse('A'.repeat(64)).success, false)
  assert.equal(artifactHashSchema.safeParse('a'.repeat(64)).success, true)
  assert.equal(artifactMetadataSchema.safeParse({ ...artifactMetadata, status: 'pending' }).success, false)
  assert.equal(attestationSchema.safeParse({ ...attestation, verdict: 'maybe' }).success, false)
  assert.equal(budgetReservationSchema.safeParse({ ...reservation, state: 'pending' }).success, false)
})

test('all declared mission, contract, capability, and evidence statuses are accepted', () => {
  for (const status of ['draft', 'planning', 'executing', 'verifying', 'settled', 'paused', 'cancelled', 'failed'] as const) {
    assert.equal(missionSchema.safeParse({ ...mission, status }).success, true, status)
  }
  for (const status of ['open', 'assigned', 'running', 'submitted', 'accepted', 'rejected', 'settled'] as const) {
    assert.equal(contractSchema.safeParse({ ...contract, status }).success, true, status)
  }
  for (const status of ['issued', 'active', 'expired', 'revoked'] as const) {
    assert.equal(capabilitySchema.safeParse({ ...capability, status }).success, true, status)
  }
  for (const status of ['proposed', 'admitted', 'verified', 'rejected', 'superseded', 'quarantined'] as const) {
    assert.equal(artifactMetadataSchema.safeParse({ ...artifactMetadata, status }).success, true, status)
  }
})

test('command schema accepts every declared command variant', () => {
  for (const command of commands) {
    const parsed = commandSchema.parse(command)
    assert.deepEqual(parsed, command, command.type)
    assert.equal(parsed.type, command.type)
  }
})

test('command schema rejects unknown commands and malformed nested values', () => {
  assert.equal(commandSchema.safeParse({ type: 'unknown', id: 'command-1', at: 1 }).success, false)
  assert.equal(commandSchema.safeParse({ ...commands[1], contracts: 'none' }).success, false)
  assert.equal(commandSchema.safeParse({
    ...commands[13],
    capability: { ...capability, expiresAt: 'later' },
  }).success, false)
  assert.equal(commandSchema.safeParse({
    ...commands[12],
    usage: { inputTokens: -1 },
  }).success, false)
  assert.equal(commandSchema.safeParse({
    type: 'agent.spawn',
    id: commandId('command-agent'),
    at: 1,
    missionId: mission.id,
    payload: 'not-an-object',
  }).success, false)
  const cyclicPayload: Record<string, unknown> = {}
  cyclicPayload.self = cyclicPayload
  const invalidPayloads: readonly unknown[] = [
    cyclicPayload,
    { value: 1n },
    { value: () => undefined },
    { value: undefined },
    { value: Symbol('value') },
    { value: new Date(0) },
    { value: new Map([['key', 'value']]) },
    { value: Number.NaN },
    { value: Number.POSITIVE_INFINITY },
  ]
  for (const payload of invalidPayloads) {
    assert.equal(commandSchema.safeParse({
      type: 'agent.spawn',
      id: commandId('command-agent'),
      at: 1,
      missionId: mission.id,
      payload,
    }).success, false)
  }
})

test('event schema accepts a hash-linked command event envelope', () => {
  const command = commands[0]!
  const event: VafEvent = {
    id: eventId('event-1'),
    commandId: command.id,
    type: command.type,
    at: command.at,
    actor: principal.id,
    actorEpoch: principal.epoch,
    payload: command,
    previousHash: artifactHash('b'.repeat(64)),
    hash: artifactHash('c'.repeat(64)),
  }
  assert.deepEqual(eventSchema.parse(event), event)
  assert.deepEqual(eventSchema.parse({ ...event, previousHash: null }).previousHash, null)
})

test('event schema rejects invalid envelopes and payloads', () => {
  const command = commands[0]!
  const event: VafEvent = {
    id: eventId('event-1'),
    commandId: command.id,
    type: command.type,
    at: command.at,
    actor: principal.id,
    actorEpoch: principal.epoch,
    payload: command,
    previousHash: null,
    hash: artifactHash('c'.repeat(64)),
  }
  assert.equal(eventSchema.safeParse({ ...event, hash: undefined }).success, false)
  assert.equal(eventSchema.safeParse({ ...event, payload: { type: 'unknown' } }).success, false)
  assert.equal(eventSchema.safeParse({ ...event, actor: 42 }).success, false)
})

test('event schema rejects envelope and payload disagreement', () => {
  const command = commands[0]!
  const event: VafEvent = {
    id: eventId('event-1'),
    commandId: command.id,
    type: command.type,
    at: command.at,
    actor: principal.id,
    actorEpoch: principal.epoch,
    payload: command,
    previousHash: null,
    hash: artifactHash('c'.repeat(64)),
  }
  assert.equal(eventSchema.safeParse({ ...event, type: 'mission.create' }).success, false)
  assert.equal(eventSchema.safeParse({ ...event, commandId: commandId('other-command') }).success, false)
  assert.equal(eventSchema.safeParse({ ...event, at: event.at + 1 }).success, false)
})

test('snapshot schema accepts durable metadata without artifact bytes', () => {
  const snapshot: VafSnapshot = {
    principals: { [principal.id]: principal },
    missions: { [mission.id]: mission },
    contracts: { [contract.id]: contract },
    capabilities: { [capability.id]: capability },
    artifacts: { [artifactMetadata.hash]: artifactMetadata },
    attestations: { [attestation.id]: attestation },
    provenance: {},
    budget: { [reservation.id]: reservation },
    revokedCapabilities: {},
    lastHash: artifactHash('c'.repeat(64)),
    eventCount: 1,
  }
  assert.deepEqual(snapshotSchema.parse(snapshot), snapshot)
  assert.equal(snapshotSchema.safeParse({
    ...snapshot,
    artifacts: { [artifactMetadata.hash]: { ...artifactMetadata, bytes: new Uint8Array([1]) } },
  }).success, false)
})

test('label join is the component-wise least upper bound', () => {
  const left = { confidentiality: 1, integrity: 4 }
  const right = { confidentiality: 3, integrity: 2 }
  assert.deepEqual(joinLabels(left, right), { confidentiality: 3, integrity: 2 })
  assert.deepEqual(joinLabels(right, left), joinLabels(left, right))
  assert.deepEqual(joinLabels(left, left), left)
})

test('protocol owns provenance label closure for artifact publication', () => {
  const input = artifactHash('b'.repeat(64))
  const source: Pick<VafSnapshot, 'artifacts'> = {
    artifacts: {
      [input]: { hash: input, producer: principal.id, labels: { confidentiality: 3, integrity: 2 } },
    },
  }
  const command: Extract<VafCommand, { type: 'artifact.publish' }> = {
    type: 'artifact.publish',
    id: commandId('command-provenance-join'),
    at: 10,
    missionId: mission.id,
    contractId: contract.id,
    artifactHash: artifactMetadata.hash,
    labels: { confidentiality: 1, integrity: 4 },
    inputs: [input],
  }

  const joined = protocol.artifactPublishLabels(source, command)
  assert.deepEqual(joined, { confidentiality: 3, integrity: 2 })
  assert.deepEqual(command.labels, { confidentiality: 1, integrity: 4 })
  assert.deepEqual(source.artifacts[input]?.labels, { confidentiality: 3, integrity: 2 })
  assert.throws(() => protocol.artifactPublishLabels({ artifacts: {} }, command), { code: 'label-denied' })
})

test('labels flow only when the destination dominates both dimensions', () => {
  const source = { confidentiality: 1, integrity: 2 }
  assert.equal(canFlow(source, source), true)
  assert.equal(canFlow(source, { confidentiality: 2, integrity: 3 }), false)
  assert.equal(canFlow(source, { confidentiality: 0, integrity: 1 }), false)
  assert.equal(canFlow(source, { confidentiality: 2, integrity: 1 }), true)
})

test('emptySnapshot returns a valid snapshot with independent record maps', () => {
  const first = emptySnapshot()
  const second = emptySnapshot()
  assert.deepEqual(first, {
    principals: {},
    missions: {},
    contracts: {},
    capabilities: {},
    artifacts: {},
    attestations: {},
    provenance: {},
    budget: {},
    revokedCapabilities: {},
    lastHash: null,
    eventCount: 0,
  })
  assert.equal(snapshotSchema.safeParse(first).success, true)
  assert.notEqual(first.principals, second.principals)
  assert.notEqual(first.missions, second.missions)
  assert.notEqual(first.contracts, second.contracts)
  assert.notEqual(first.capabilities, second.capabilities)
  assert.notEqual(first.artifacts, second.artifacts)
  assert.notEqual(first.attestations, second.attestations)
  assert.notEqual(first.provenance, second.provenance)
  assert.notEqual(first.budget, second.budget)
  assert.notEqual(first.revokedCapabilities, second.revokedCapabilities)
})

test('VafError preserves stable codes and optional details', () => {
  const codes: readonly VafErrorCode[] = [
    'invalid-request',
    'not-live-principal',
    'capability-missing',
    'capability-expired',
    'capability-revoked',
    'label-denied',
    'epoch-stale',
    'budget-exceeded',
    'invalid-transition',
    'lease-expired',
    'already-claimed',
    'unknown-resource',
    'idempotency-conflict',
    'journal-corrupt',
    'usage-unknown',
    'committed-unknown',
    'artifact-missing',
    'host-unavailable',
    'benchmark-blocked',
    'budget-hard-stop',
    'evidence-not-owned',
  ]
  for (const code of codes) {
    const error = new VafError(code, 'rejected')
    assert.equal(error instanceof Error, true)
    assert.equal(error.name, 'VafError')
    assert.equal(error.code, code)
    assert.equal(error.message, 'rejected')
  }
  const details = { resource: 'private-resource' }
  assert.equal(new VafError('unknown-resource', 'missing', details).details, details)
})

test('USD accounting rounds positive sub-micro amounts up before allocation checks', () => {
  assert.equal(usdToUnits(0), 0)
  assert.equal(usdToUnits(0.0000004), 1)
  assert.equal(usdToUnits(0.000001), 1)
  assert.equal(unitsToUsd(1), 0.000001)
  assert.throws(() => usdToUnits(-0.0000001), { code: 'invalid-request' })
  assert.throws(() => usdToUnits(Number.NaN), { code: 'invalid-request' })
  assert.throws(() => usdToUnits(Number.MAX_SAFE_INTEGER), { code: 'invalid-request' })
  assert.throws(() => usdToUnits(Number.MAX_SAFE_INTEGER, 'budget-hard-stop'), { code: 'budget-hard-stop' })
})

test('budget settlement carries explicit actual and settled amounts', () => {
  const command: VafCommand = {
    type: 'budget.settle',
    id: commandId('command-settled'),
    at: 40,
    reservationId: reservation.id,
    outcome: 'completed',
    actualUsd: 0.25,
  }
  assert.deepEqual(commandSchema.parse(command), command)
  const settled = { ...reservation, state: 'settled' as const, settledUsd: 0.25, settledAt: 40, outcome: 'completed' as const }
  assert.deepEqual(budgetReservationSchema.parse(settled), settled)
  assert.equal(commandSchema.safeParse({ ...command, actualUsd: -1 }).success, false)
  assert.equal(budgetReservationSchema.safeParse({ ...settled, settledUsd: Number.POSITIVE_INFINITY }).success, false)
  assert.equal(budgetReservationSchema.safeParse({ ...settled, outcome: 'maybe' }).success, false)
})
