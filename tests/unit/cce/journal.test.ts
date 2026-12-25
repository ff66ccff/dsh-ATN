/**
 * CCE journal tests: canonical hash chain, idempotency, projections, replay,
 * corruption detection, and atomic rejection.
 *
 * @module dsh-atn/tests/unit/cce/journal
 */
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import test from 'node:test'
import {
  artifactHash,
  commandId,
  contractId,
  eventId,
  missionId,
  principalId,
  CceError,
  type CceCommand,
  type CceErrorCode,
  type CceEvent,
} from '../../../src/cce/protocol.ts'
import { InMemoryJournal } from '../../../src/cce/journal.ts'

const host = principalId('host')
const worker = principalId('worker')
const other = principalId('other')
const labels = { confidentiality: 1, integrity: 2 } as const

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value)
  }
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), 'canonical JSON rejects non-finite numbers')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(',')}}`
  }
  throw new TypeError('unsupported canonical JSON value')
}

function expectedHash(event: Omit<CceEvent, 'hash'>): string {
  return createHash('sha256')
    .update(canonicalJson({
      id: event.id,
      commandId: event.commandId,
      type: event.type,
      at: event.at,
      actor: event.actor,
      actorEpoch: event.actorEpoch,
      payload: event.payload,
      previousHash: event.previousHash,
    }), 'utf8')
    .digest('hex')
}

function reseal(event: CceEvent): CceEvent {
  const { hash: _hash, ...unsigned } = event
  return { ...unsigned, hash: artifactHash(expectedHash(unsigned)) }
}

function hasErrorCode(code: CceErrorCode): (error: unknown) => boolean {
  return (error) => {
    assert.ok(error instanceof CceError)
    assert.equal(error.code, code)
    return true
  }
}

const registerHost: CceCommand = {
  type: 'principal.register',
  id: commandId('command-host'),
  at: 10,
  principal: { id: host, kind: 'service', displayName: 'Host', epoch: 0 },
}

const registerWorker: CceCommand = {
  type: 'principal.register',
  id: commandId('command-worker'),
  at: 11,
  principal: { id: worker, kind: 'agent', displayName: 'Worker', epoch: 1 },
}

const createMission: CceCommand = {
  type: 'mission.create',
  id: commandId('command-mission'),
  at: 20,
  missionId: missionId('mission-1'),
  objective: 'Ship the vertical slice',
  successCriteria: 'All journal tests pass',
  constraints: 'No paid model calls',
  budget: 100,
  deadlineAt: 1_000,
  contracts: [
    {
      id: contractId('contract-1'),
      description: 'Implement the journal',
      dependsOn: [],
      budget: 25,
      deadlineAt: 900,
    },
    {
      id: contractId('contract-2'),
      description: 'Review the journal',
      dependsOn: [contractId('contract-1')],
      budget: 10,
      deadlineAt: 950,
    },
  ],
}

const claimContract: CceCommand = {
  type: 'contract.claim',
  id: commandId('command-claim'),
  at: 30,
  missionId: missionId('mission-1'),
  contractId: contractId('contract-1'),
  leaseMs: 100,
}

const submitContract: CceCommand = {
  type: 'contract.submit',
  id: commandId('command-submit'),
  at: 40,
  missionId: missionId('mission-1'),
  contractId: contractId('contract-1'),
  artifactHash: artifactHash('a'.repeat(64)),
}

const publishArtifact: CceCommand = {
  type: 'artifact.publish',
  id: commandId('command-publish'),
  at: 50,
  missionId: missionId('mission-1'),
  contractId: contractId('contract-1'),
  artifactHash: artifactHash('a'.repeat(64)),
  labels,
  inputs: [artifactHash('c'.repeat(64))],
}

const issueAttestation: CceCommand = {
  type: 'attestation.issue',
  id: commandId('command-attestation'),
  at: 60,
  missionId: missionId('mission-1'),
  contractId: contractId('contract-1'),
  artifactHash: artifactHash('a'.repeat(64)),
  verdict: 'accepted',
  labels,
  expiresAt: 100,
}

const reserveBudget: CceCommand = {
  type: 'budget.reserve',
  id: commandId('command-reserve'),
  at: 70,
  missionId: missionId('mission-1'),
  contractId: contractId('contract-1'),
  amount: 25,
}

const settleBudget: CceCommand = {
  type: 'budget.settle',
  id: commandId('command-settle'),
  at: 80,
  reservationId: 'reservation-event-8',
  outcome: 'completed',
  usage: { inputTokens: 10, outputTokens: 20, amount: 0.5 },
}

const issueCapability: CceCommand = {
  type: 'capability.issue',
  id: commandId('command-capability'),
  at: 90,
  capability: {
    id: 'capability-1',
    issuer: host,
    principal: worker,
    action: 'artifact.read',
    resource: 'artifact:artifact-1',
    labels,
    expiresAt: 500,
    epoch: 4,
    caveats: ['mission-1'],
  },
}

const revokeCapability: CceCommand = {
  type: 'capability.revoke',
  id: commandId('command-revoke'),
  at: 100,
  capabilityId: 'capability-1',
  epoch: 5,
}

test('append derives sequential ids and a canonical SHA-256 hash chain', async () => {
  const journal = new InMemoryJournal()
  const first = await journal.append(registerHost, host)
  const second = await journal.append(createMission, host)

  assert.equal(first.id, eventId('event-1'))
  assert.equal(first.previousHash, null)
  assert.equal(first.hash, artifactHash(expectedHash({
    id: first.id,
    commandId: first.commandId,
    type: first.type,
    at: first.at,
    actor: first.actor,
    actorEpoch: first.actorEpoch,
    payload: first.payload,
    previousHash: first.previousHash,
  })))
  assert.equal(second.id, eventId('event-2'))
  assert.equal(second.previousHash, first.hash)
  assert.equal(second.hash, artifactHash(expectedHash({
    id: second.id,
    commandId: second.commandId,
    type: second.type,
    at: second.at,
    actor: second.actor,
    actorEpoch: second.actorEpoch,
    payload: second.payload,
    previousHash: second.previousHash,
  })))

  const snapshot = journal.snapshot()
  assert.equal(snapshot.eventCount, 2)
  assert.equal(snapshot.lastHash, second.hash)
  assert.deepEqual(snapshot.principals[host], {
    id: host,
    kind: 'service',
    displayName: 'Host',
    epoch: 0,
  })
  assert.deepEqual(snapshot.missions['mission-1'], {
    id: missionId('mission-1'),
    objective: 'Ship the vertical slice',
    successCriteria: 'All journal tests pass',
    constraints: 'No paid model calls',
    budget: 100,
    deadlineAt: 1_000,
    status: 'open',
    contractIds: [contractId('contract-1'), contractId('contract-2')],
    createdAt: 20,
  })
  assert.deepEqual(snapshot.contracts['contract-1'], {
    id: contractId('contract-1'),
    missionId: missionId('mission-1'),
    description: 'Implement the journal',
    dependsOn: [],
    budget: 25,
    deadlineAt: 900,
    status: 'open',
  })
  assert.deepEqual(snapshot.contracts['contract-2'], {
    id: contractId('contract-2'),
    missionId: missionId('mission-1'),
    description: 'Review the journal',
    dependsOn: [contractId('contract-1')],
    budget: 10,
    deadlineAt: 950,
    status: 'open',
  })
})

test('commandId idempotency returns the first event and rejects conflicts atomically', async () => {
  const journal = new InMemoryJournal()
  const first = await journal.append(registerHost, host)
  const second = await journal.append(createMission, host)

  const reordered: CceCommand = {
    principal: { epoch: 0, displayName: 'Host', kind: 'service', id: host },
    at: 10,
    type: 'principal.register',
    id: commandId('command-host'),
  }
  assert.deepEqual(await journal.append(reordered, host), first)
  assert.deepEqual(journal.lookup(registerHost.id), first)
  assert.equal(journal.lookup(commandId('missing')), undefined)
  const lookedUp = journal.lookup(registerHost.id) as { hash: CceEvent['hash'] }
  lookedUp.hash = artifactHash('f'.repeat(64))
  assert.deepEqual(journal.lookup(registerHost.id), first)
  assert.equal(journal.events().length, 2)
  assert.equal(journal.snapshot().lastHash, second.hash)

  const beforeSnapshot = journal.snapshot()
  const beforeEvents = journal.events()
  const changedPayload: CceCommand = {
    ...registerHost,
    principal: { id: host, kind: 'service', displayName: 'Changed', epoch: 0 },
  }
  await assert.rejects(journal.append(changedPayload, host), hasErrorCode('idempotency-conflict'))
  await assert.rejects(journal.append(registerHost, other), hasErrorCode('idempotency-conflict'))
  assert.deepEqual(journal.snapshot(), beforeSnapshot)
  assert.deepEqual(journal.events(), beforeEvents)
})

test('hash chain matches an independent canonical UTF-8 known-answer vector', async () => {
  const journal = new InMemoryJournal()
  const actor = principalId('p')
  const command: CceCommand = {
    type: 'principal.register',
    id: commandId('command-vector'),
    at: 1,
    principal: { id: actor, kind: 'agent', displayName: 'Worker 🌍', epoch: 0 },
  }
  const canonical = '{"actor":"p","actorEpoch":0,"at":1,"commandId":"command-vector","id":"event-1","payload":{"at":1,"id":"command-vector","principal":{"displayName":"Worker 🌍","epoch":0,"id":"p","kind":"agent"},"type":"principal.register"},"previousHash":null,"type":"principal.register"}'
  const event = await journal.append(command, actor)
  assert.equal(event.hash, artifactHash(createHash('sha256').update(canonical, 'utf8').digest('hex')))
})

test('returned events and read models are defensively isolated', async () => {
  const journal = new InMemoryJournal()
  const event = await journal.append(registerHost, host)
  const expectedSnapshot = journal.snapshot()
  const expectedEvents = journal.events()

  const mutableEvent = event as { hash: CceEvent['hash'] }
  mutableEvent.hash = artifactHash('f'.repeat(64))
  const payload = event.payload as unknown as { principal: { displayName: string } }
  payload.principal.displayName = 'Mutated return value'

  const snapshot = journal.snapshot()
  const snapshotPrincipal = snapshot.principals[host] as { displayName: string }
  snapshotPrincipal.displayName = 'Mutated snapshot'
  const events = journal.events() as CceEvent[]
  const eventPayload = events[0]!.payload as unknown as { principal: { displayName: string } }
  eventPayload.principal.displayName = 'Mutated event list'

  assert.deepEqual(journal.snapshot(), expectedSnapshot)
  assert.deepEqual(journal.events(), expectedEvents)
  assert.doesNotThrow(() => new InMemoryJournal(journal.events()))

  const retry = await journal.append(registerHost, host)
  const mutableRetry = retry as { hash: CceEvent['hash'] }
  mutableRetry.hash = artifactHash('e'.repeat(64))
  assert.deepEqual(journal.events(), expectedEvents)
})

test('all projection rules replay deterministically into a byte-identical snapshot', async () => {
  const journal = new InMemoryJournal()
  await journal.append(registerHost, host)
  await journal.append(registerWorker, host)
  await journal.append(createMission, host)
  const claim = await journal.append(claimContract, worker)
  const submit = await journal.append(submitContract, worker)
  const publish = await journal.append(publishArtifact, worker)
  const attest = await journal.append(issueAttestation, host)
  const reserve = await journal.append(reserveBudget, host)
  const settle = await journal.append(settleBudget, host)
  const capability = await journal.append(issueCapability, host)
  const revoke = await journal.append(revokeCapability, host)
  await journal.append({ ...revokeCapability, id: commandId('command-revoke-lower'), at: 101, epoch: 3 }, host)

  const rejectAttestation: CceCommand = {
    type: 'attestation.issue',
    id: commandId('command-attestation-reject'),
    at: 61,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-2'),
    artifactHash: artifactHash('a'.repeat(64)),
    verdict: 'rejected',
    labels,
    expiresAt: 100,
  }
  const reject = await journal.append(rejectAttestation, host)

  const unknownReserve: CceCommand = {
    type: 'budget.reserve',
    id: commandId('command-reserve-unknown'),
    at: 110,
    missionId: missionId('mission-1'),
    amount: 5,
  }
  const unknownReservation = await journal.append(unknownReserve, host)
  await journal.append({
    type: 'budget.settle',
    id: commandId('command-settle-unknown'),
    at: 120,
    reservationId: `reservation-${unknownReservation.id}`,
    outcome: 'unknown',
  }, host)

  const snapshot = journal.snapshot()
  assert.equal(snapshot.eventCount, 15)
  assert.equal(snapshot.lastHash, journal.events().at(-1)!.hash)
  assert.deepEqual(snapshot.contracts['contract-1'], {
    id: contractId('contract-1'),
    missionId: missionId('mission-1'),
    description: 'Implement the journal',
    dependsOn: [],
    budget: 25,
    deadlineAt: 900,
    status: 'accepted',
    submittedArtifactHash: artifactHash('a'.repeat(64)),
  })
  assert.equal(snapshot.contracts['contract-2']!.status, 'rejected')
  assert.deepEqual(snapshot.artifacts['a'.repeat(64)], {
    hash: artifactHash('a'.repeat(64)),
    labels,
    producer: worker,
  })
  assert.deepEqual(snapshot.provenance['a'.repeat(64)], [{
    artifactHash: artifactHash('a'.repeat(64)),
    inputArtifactHashes: [artifactHash('c'.repeat(64))],
    contractId: contractId('contract-1'),
    producer: worker,
    at: 50,
  }])
  assert.deepEqual(snapshot.attestations[`attestation-${attest.id}`], {
    id: `attestation-${attest.id}`,
    artifactHash: artifactHash('a'.repeat(64)),
    contractId: contractId('contract-1'),
    issuer: host,
    verdict: 'accepted',
    labels,
    createdAt: 60,
    expiresAt: 100,
  })
  assert.equal(snapshot.attestations[`attestation-${reject.id}`]!.verdict, 'rejected')
  assert.deepEqual(snapshot.budget[`reservation-${reserve.id}`], {
    id: `reservation-${reserve.id}`,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    amount: 25,
    state: 'settled',
    usage: { inputTokens: 10, outputTokens: 20, amount: 0.5 },
    createdAt: 70,
    settledAt: 80,
  })
  assert.deepEqual(snapshot.budget[`reservation-${unknownReservation.id}`], {
    id: `reservation-${unknownReservation.id}`,
    missionId: missionId('mission-1'),
    amount: 5,
    state: 'unknown',
    createdAt: 110,
    settledAt: 120,
  })
  assert.deepEqual(snapshot.capabilities['capability-1'], issueCapability.type === 'capability.issue'
    ? issueCapability.capability
    : undefined)
  assert.deepEqual(snapshot.revokedCapabilities, { 'capability-1': 5 })

  assert.equal(claim.previousHash, journal.events()[2]!.hash)
  assert.equal(submit.previousHash, claim.hash)
  assert.equal(publish.previousHash, submit.hash)
  assert.equal(capability.previousHash, settle.hash)
  assert.equal(revoke.previousHash, capability.hash)

  const replayed = journal.replay(journal.events())
  const seeded = new InMemoryJournal(journal.events())
  assert.deepEqual(replayed, snapshot)
  assert.equal(JSON.stringify(replayed), JSON.stringify(snapshot))
  assert.deepEqual(seeded.snapshot(), snapshot)
  assert.deepEqual(seeded.events(), journal.events())
  assert.equal(JSON.stringify(seeded.events()), JSON.stringify(journal.events()))
  assert.deepEqual(await seeded.append(registerHost, host), journal.events()[0])
  assert.equal(seeded.events().length, journal.events().length)
})

test('schema and projection rejections leave events and snapshot unchanged', async () => {
  const journal = new InMemoryJournal()
  await journal.append(createMission, host)

  const invalid: CceCommand = {
    type: 'budget.reserve',
    id: commandId('command-invalid'),
    at: 25,
    missionId: missionId('mission-1'),
    amount: -1,
  }
  await assert.rejects(journal.append(invalid, host), hasErrorCode('invalid-request'))
  assert.equal(journal.events().length, 1)

  await assert.rejects(journal.append({
    ...claimContract,
    id: commandId('command-missing'),
    contractId: contractId('missing'),
  }, worker), hasErrorCode('unknown-resource'))
  assert.equal(journal.events().length, 1)

  await journal.append(claimContract, worker)
  const leasedSnapshot = journal.snapshot()
  const leasedEvents = journal.events()
  await assert.rejects(journal.append({
    ...claimContract,
    id: commandId('command-claim-again'),
    at: 31,
  }, other), hasErrorCode('already-claimed'))
  await assert.rejects(journal.append({
    ...submitContract,
    id: commandId('command-submit-other'),
    at: 41,
  }, other), hasErrorCode('invalid-transition'))
  assert.deepEqual(journal.snapshot(), leasedSnapshot)
  assert.deepEqual(journal.events(), leasedEvents)

  const firstPublish: CceCommand = {
    ...publishArtifact,
    artifactHash: artifactHash('b'.repeat(64)),
  }
  await journal.append(firstPublish, worker)
  const publishedSnapshot = journal.snapshot()
  await journal.append({
    ...firstPublish,
    id: commandId('command-publish-same'),
    at: 51,
  }, worker)
  assert.deepEqual(journal.snapshot().artifacts, publishedSnapshot.artifacts)
  assert.deepEqual(journal.snapshot().provenance, publishedSnapshot.provenance)

  const beforeConflict = journal.snapshot()
  const beforeConflictEvents = journal.events()
  await assert.rejects(journal.append({
    ...firstPublish,
    id: commandId('command-publish-conflict'),
    at: 52,
    labels: { confidentiality: 9, integrity: 9 },
  }, worker), hasErrorCode('invalid-transition'))
  await assert.rejects(journal.append({
    ...firstPublish,
    id: commandId('command-publish-input-conflict'),
    at: 53,
    inputs: [artifactHash('d'.repeat(64))],
  }, worker), hasErrorCode('invalid-transition'))
  assert.deepEqual(journal.snapshot(), beforeConflict)
  assert.deepEqual(journal.events(), beforeConflictEvents)
})

test('constructor and replay reject corrupt schemas, sequences, hashes, and command ids', async () => {
  const source = new InMemoryJournal()
  await source.append(registerHost, host)
  await source.append(createMission, host)
  const valid = source.events()
  const sourceSnapshot = source.snapshot()

  const expectCorrupt = (events: readonly CceEvent[]): void => {
    assert.throws(() => new InMemoryJournal(events), hasErrorCode('journal-corrupt'))
    assert.throws(() => source.replay(events), hasErrorCode('journal-corrupt'))
    assert.deepEqual(source.snapshot(), sourceSnapshot)
  }

  const orphanClaim = reseal({
    id: eventId('event-1'),
    commandId: commandId('command-orphan'),
    type: 'contract.claim',
    at: 1,
    actor: worker,
    actorEpoch: 0,
    payload: { ...claimContract, id: commandId('command-orphan'), at: 1 },
    previousHash: null,
    hash: artifactHash('0'.repeat(64)),
  })
  expectCorrupt([orphanClaim])

  const invalidSchema = structuredClone(valid) as CceEvent[]
  invalidSchema[0] = { ...invalidSchema[0]!, actor: 42 as unknown as CceEvent['actor'] }
  expectCorrupt(invalidSchema)

  const nonFinite = structuredClone(valid) as CceEvent[]
  nonFinite[0] = { ...nonFinite[0]!, at: Number.NaN }
  expectCorrupt(nonFinite)

  const wrongSequence = structuredClone(valid) as CceEvent[]
  wrongSequence[1] = reseal({ ...wrongSequence[1]!, id: eventId('event-9') })
  expectCorrupt(wrongSequence)

  const wrongPrevious = structuredClone(valid) as CceEvent[]
  wrongPrevious[1] = reseal({ ...wrongPrevious[1]!, previousHash: artifactHash('0'.repeat(64)) })
  expectCorrupt(wrongPrevious)

  const wrongHash = structuredClone(valid) as CceEvent[]
  wrongHash[1] = { ...wrongHash[1]!, hash: artifactHash('f'.repeat(64)) }
  expectCorrupt(wrongHash)

  const duplicateCommand = structuredClone(valid) as CceEvent[]
  duplicateCommand[1] = reseal({
    ...duplicateCommand[1]!,
    commandId: duplicateCommand[0]!.commandId,
    payload: { ...duplicateCommand[1]!.payload, id: duplicateCommand[0]!.commandId },
  })
  expectCorrupt(duplicateCommand)

  const mismatchedEnvelope = structuredClone(valid) as CceEvent[]
  mismatchedEnvelope[1] = reseal({ ...mismatchedEnvelope[1]!, type: 'principal.register' })
  expectCorrupt(mismatchedEnvelope)
})

test('protocol string ids that collide with Object.prototype remain data keys', async () => {
  const journal = new InMemoryJournal()
  const reservedPrincipal = principalId('__proto__')
  await journal.append({
    type: 'principal.register',
    id: commandId('command-reserved-principal'),
    at: 1,
    principal: { id: reservedPrincipal, kind: 'agent', displayName: 'Reserved', epoch: 0 },
  }, host)
  assert.equal(Object.hasOwn(journal.snapshot().principals, '__proto__'), true)

  await journal.append({
    type: 'mission.create',
    id: commandId('command-reserved-mission'),
    at: 2,
    missionId: missionId('constructor'),
    objective: 'Reserved keys',
    successCriteria: 'Remain own properties',
    constraints: 'None',
    budget: 1,
    deadlineAt: 100,
    contracts: [{
      id: contractId('__proto__'),
      description: 'Reserved contract',
      dependsOn: [],
      budget: 1,
      deadlineAt: 100,
    }],
  }, host)
  const snapshot = journal.snapshot()
  assert.equal(Object.hasOwn(snapshot.missions, 'constructor'), true)
  assert.equal(Object.hasOwn(snapshot.contracts, '__proto__'), true)

  await journal.append({
    type: 'capability.issue',
    id: commandId('command-reserved-capability'),
    at: 3,
    capability: {
      id: '__proto__', issuer: host, principal: worker, action: 'artifact.read',
      resource: 'artifact:reserved', labels, expiresAt: 100, epoch: 0, caveats: [],
    },
  }, host)
  assert.equal(Object.hasOwn(journal.snapshot().capabilities, '__proto__'), true)

  await journal.append({
    ...publishArtifact,
    id: commandId('command-reserved-artifact'),
    at: 4,
    artifactHash: artifactHash('__proto__'),
  }, worker)
  assert.equal(Object.hasOwn(journal.snapshot().artifacts, '__proto__'), true)
  assert.equal(Object.hasOwn(journal.snapshot().provenance, '__proto__'), true)

  await journal.append({
    ...revokeCapability,
    id: commandId('command-reserved-revoke'),
    at: 5,
    capabilityId: '__proto__',
  }, host)
  assert.equal(journal.snapshot().revokedCapabilities['__proto__'], 5)

  await assert.rejects(journal.append({
    type: 'budget.settle',
    id: commandId('command-reserved-settle'),
    at: 6,
    reservationId: '__proto__',
    outcome: 'completed',
  }, host), hasErrorCode('unknown-resource'))
  assert.equal(({} as { state?: string }).state, undefined)
})

test('expired leases can be taken over and expired submissions are rejected', async () => {
  const journal = new InMemoryJournal()
  await journal.append(registerWorker, host)
  await journal.append(createMission, host)
  await journal.append(claimContract, worker)
  const before = journal.snapshot()

  await assert.rejects(journal.append({
    ...submitContract,
    id: commandId('command-submit-expired'),
    at: 130,
  }, worker), hasErrorCode('lease-expired'))
  assert.deepEqual(journal.snapshot(), before)

  const takeover = await journal.append({
    ...claimContract,
    id: commandId('command-takeover'),
    at: 130,
  }, other)
  assert.equal(takeover.actor, other)
  assert.deepEqual(journal.snapshot().contracts['contract-1']!.lease, {
    principal: other,
    expiresAt: 230,
  })

  await journal.append({
    ...submitContract,
    id: commandId('command-submit-takeover'),
    at: 131,
  }, other)
  assert.equal(journal.snapshot().contracts['contract-1']!.status, 'submitted')
})

test('restore rebuilds an empty journal and continues event ids and hashes', async () => {
  const source = new InMemoryJournal()
  await source.append(registerHost, host)
  await source.append(registerWorker, host)
  await source.append(createMission, host)
  const events = source.events()

  const restored = new InMemoryJournal()
  restored.restore(events)
  assert.deepEqual(restored.events(), events)
  assert.deepEqual(restored.snapshot(), source.snapshot())

  const next = await restored.append(claimContract, worker)
  assert.equal(next.id, eventId(`event-${events.length + 1}`))
  assert.equal(next.previousHash, events.at(-1)!.hash)
  assert.deepEqual(restored.snapshot(), new InMemoryJournal([...events, next]).snapshot())
})

test('restore rejects corrupt logs and never replaces a non-empty journal', async () => {
  const source = new InMemoryJournal()
  await source.append(registerHost, host)
  await source.append(createMission, host)
  const events = source.events()
  const corrupt = structuredClone(events) as CceEvent[]
  corrupt[1] = { ...corrupt[1]!, hash: artifactHash('f'.repeat(64)) }

  const empty = new InMemoryJournal()
  const emptySnapshot = empty.snapshot()
  assert.throws(() => empty.restore(corrupt), hasErrorCode('journal-corrupt'))
  assert.deepEqual(empty.events(), [])
  assert.deepEqual(empty.snapshot(), emptySnapshot)

  const populated = new InMemoryJournal(events)
  const beforeEvents = populated.events()
  const beforeSnapshot = populated.snapshot()
  assert.throws(() => populated.restore([]), hasErrorCode('invalid-transition'))
  assert.deepEqual(populated.events(), beforeEvents)
  assert.deepEqual(populated.snapshot(), beforeSnapshot)
})

