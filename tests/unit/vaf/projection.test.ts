/**
 * Pure VAF projection tests: incremental/replay equivalence, COW stability,
 * atomic refusal, deterministic outbox derivation, and snapshot isolation.
 *
 * @module dsh-atn/tests/unit/vaf/projection
 */

import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { InMemoryJournal } from '../../../src/vaf/journal.ts'
import {
  Projection,
  applyEvent,
  cloneSnapshot,
  deriveOutbox,
  hashEvent,
  replayEvents,
} from '../../../src/vaf/projection.ts'
import {
  artifactHash,
  commandId,
  eventId,
  contractId,
  missionId,
  principalId,
  type VafCommand,
  type VafEvent,
  type VafSnapshot,
} from '../../../src/vaf/protocol.ts'

const actor = principalId('principal-1')

type DeepMutable<T> = T extends object ? { -readonly [K in keyof T]: DeepMutable<T[K]> } : T
const artifact = artifactHash('a'.repeat(64))

async function sampleEvents(): Promise<readonly VafEvent[]> {
  const journal = new InMemoryJournal()
  const commands: readonly VafCommand[] = [
    {
      type: 'principal.register',
      id: commandId('command-1'),
      at: 1,
      principal: { id: actor, kind: 'agent', displayName: 'Worker', epoch: 2 },
    },
    {
      type: 'mission.create',
      id: commandId('command-2'),
      at: 2,
      missionId: missionId('mission-1'),
      objective: 'Ship the vertical slice',
      successCriteria: 'All acceptance tests pass',
      constraints: 'No paid model calls',
      budget: 100,
      deadlineAt: 1_000,
      contracts: [{
        id: contractId('contract-1'),
        description: 'Implement the journal',
        dependsOn: [contractId('contract-0')],
        budget: 25,
        deadlineAt: 900,
      }],
    },
    {
      type: 'contract.claim',
      id: commandId('command-3'),
      at: 3,
      missionId: missionId('mission-1'),
      contractId: contractId('contract-1'),
      leaseMs: 100,
    },
    {
      type: 'artifact.publish',
      id: commandId('command-4'),
      at: 4,
      missionId: missionId('mission-1'),
      contractId: contractId('contract-1'),
      artifactHash: artifact,
      labels: { confidentiality: 1, integrity: 2 },
      inputs: [],
    },
    {
      type: 'contract.submit',
      id: commandId('command-5'),
      at: 5,
      missionId: missionId('mission-1'),
      contractId: contractId('contract-1'),
      artifactHash: artifact,
    },
    {
      type: 'attestation.issue',
      id: commandId('command-6'),
      at: 6,
      missionId: missionId('mission-1'),
      contractId: contractId('contract-1'),
      artifactHash: artifact,
      verdict: 'accepted',
      labels: { confidentiality: 1, integrity: 2 },
      expiresAt: 100,
    },
    {
      type: 'budget.reserve',
      id: commandId('command-7'),
      at: 7,
      missionId: missionId('mission-1'),
      contractId: contractId('contract-1'),
      amount: 25,
    },
    {
      type: 'budget.settle',
      id: commandId('command-8'),
      at: 8,
      reservationId: 'reservation-event-7',
      outcome: 'unknown',
      usage: { inputTokens: 10 },
    },
    {
      type: 'capability.issue',
      id: commandId('command-9'),
      at: 9,
      capability: {
        id: 'capability-1',
        issuer: principalId('host'),
        principal: actor,
        action: 'artifact.read',
        resource: 'artifact:artifact-1',
        labels: { confidentiality: 1, integrity: 2 },
        expiresAt: 100,
        epoch: 2,
        caveats: ['mission-1'],
        status: 'active',
      },
    },
    {
      type: 'capability.revoke',
      id: commandId('command-10'),
      at: 10,
      capabilityId: 'capability-1',
      epoch: 3,
    },
  ]
  for (const command of commands) await journal.append(command, actor)
  return journal.events()
}

function eventAfter(prefix: readonly VafEvent[], payload: VafCommand): VafEvent {
  const envelope = {
    id: eventId(`event-${prefix.length + 1}`),
    commandId: payload.id,
    type: payload.type,
    at: payload.at,
    actor,
    actorEpoch: 2,
    payload,
    previousHash: prefix.at(-1)?.hash ?? null,
  }
  return { ...envelope, hash: hashEvent(envelope) }
}

test('projection has no upward dependency on policy', () => {
  const source = readFileSync(new URL('../../../src/vaf/projection.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /['"]\.\/policy\.ts['"]/)
})

test('incremental projection and full replay produce byte-identical snapshots', async () => {
  const events = await sampleEvents()
  const incremental = new Projection()
  for (const event of events) incremental.apply(event)
  const replayed = replayEvents(events).snapshot

  assert.equal(JSON.stringify(incremental.view()), JSON.stringify(replayed))
  assert.equal(incremental.view().eventCount, events.length)
  assert.equal(incremental.view().lastHash, events.at(-1)?.hash ?? null)
  assert.equal(incremental.view().missions['mission-1']?.status, 'settled')
  assert.equal(incremental.view().contracts['contract-1']?.status, 'accepted')
  assert.equal(incremental.view().artifacts[artifact]?.status, 'admitted')
  assert.equal(incremental.view().budget['reservation-event-7']?.state, 'unknown')
  assert.equal(incremental.view().revokedCapabilities['capability-1'], 3)
})

test('COW projection shares unchanged maps and never mutates an older view', async () => {
  const events = await sampleEvents()
  const projection = new Projection(events.slice(0, 2))
  const before = projection.view()
  const principals = before.principals
  const contracts = before.contracts
  const missionBefore = before.missions['mission-1']!

  projection.apply(events[2]!)
  const after = projection.view()
  assert.equal(after.principals, principals)
  assert.notEqual(after.contracts, contracts)
  assert.notEqual(after.missions, before.missions)
  assert.equal(before.eventCount, 2)
  assert.equal(missionBefore.status, 'planning')
  assert.equal(before.contracts['contract-1']?.status, 'open')
  assert.equal(after.contracts['contract-1']?.status, 'running')
  assert.equal(after.missions['mission-1']?.status, 'executing')
})



test('projection views are deeply read-only', async () => {
  const events = await sampleEvents()
  const projection = new Projection(events.slice(0, 2))
  const view = projection.view() as unknown as DeepMutable<VafSnapshot>

  assert.throws(() => { view.eventCount = 99 }, TypeError)
  assert.throws(() => { view.missions['mission-1']!.contractIds.length = 0 }, TypeError)
  assert.equal(projection.view().eventCount, 2)
  assert.deepEqual(projection.view().missions['mission-1']?.contractIds, [contractId('contract-1')])
})

test('adding a contract recomputes a verifying mission back to executing', async () => {
  const events = await sampleEvents()
  const journal = new InMemoryJournal(events.slice(0, 5))
  assert.equal(journal.view().missions['mission-1']?.status, 'verifying')

  await journal.append({
    type: 'contract.create',
    id: commandId('command-11'),
    at: 11,
    missionId: missionId('mission-1'),
    contract: {
      id: contractId('contract-2'),
      description: 'Handle the follow-up work',
      dependsOn: [contractId('contract-1')],
      budget: 5,
      deadlineAt: 1_000,
    },
  }, actor)

  assert.equal(journal.view().missions['mission-1']?.status, 'executing')
  assert.deepEqual(journal.view().missions['mission-1']?.contractIds, [
    contractId('contract-1'),
    contractId('contract-2'),
  ])
})

test('invalid incremental events and failed batches leave projection and outbox unchanged', async () => {
  const events = await sampleEvents()
  const projection = new Projection(events.slice(0, 2))
  const before = projection.view()
  const outboxBefore = projection.outbox()

  assert.throws(() => projection.apply({ ...events[2]!, previousHash: null }), { code: 'journal-corrupt' })
  assert.throws(() => projection.apply({ ...events[2]!, hash: artifactHash('0'.repeat(64)) }), {
    code: 'journal-corrupt',
  })
  assert.throws(() => projection.applyMany([
    events[2]!,
    { ...events[3]!, previousHash: null },
  ]), { code: 'journal-corrupt' })

  assert.equal(projection.view(), before)
  assert.deepEqual(projection.outbox(), outboxBefore)
})

test('replay validates ordering, hashes, duplicate commands, and business transitions', async () => {
  const events = await sampleEvents()
  assert.throws(() => replayEvents([events[1]!]), { code: 'journal-corrupt' })
  const duplicatePayload = { ...events[1]!.payload, id: events[0]!.commandId }
  const duplicateUnsigned = { ...events[1]!, commandId: events[0]!.commandId, payload: duplicatePayload }
  const duplicate = { ...duplicateUnsigned, hash: hashEvent(duplicateUnsigned) }
  assert.throws(() => replayEvents([events[0]!, duplicate]), { code: 'journal-corrupt' })
  assert.throws(() => replayEvents([events[0]!, { ...events[1]!, hash: artifactHash('f'.repeat(64)) }]), {
    code: 'journal-corrupt',
  })
  const invalidPayload = { ...events[2]!.payload, contractId: contractId('contract-missing') }
  const invalidUnsigned = { ...events[2]!, payload: invalidPayload }
  const invalidTransition = { ...invalidUnsigned, hash: hashEvent(invalidUnsigned) }
  assert.throws(() => replayEvents([events[0]!, events[1]!, invalidTransition]), { code: 'journal-corrupt' })
})


test('cancelled missions reject new contract claims without side effects', async () => {
  const events = await sampleEvents()
  const journal = new InMemoryJournal(events.slice(0, 2))
  await journal.append({
    type: 'mission.cancel',
    id: commandId('command-cancel'),
    at: 11,
    missionId: missionId('mission-1'),
  }, actor)
  const before = journal.view()

  await assert.rejects(journal.append({
    type: 'contract.claim',
    id: commandId('command-claim-cancelled'),
    at: 12,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    leaseMs: 100,
  }, actor), { code: 'invalid-transition' })
  assert.equal(journal.view(), before)
  assert.equal(journal.view().contracts['contract-1']?.status, 'open')
})


test('terminal missions reject new contracts without mutating the view', async () => {
  const events = await sampleEvents()
  const journal = new InMemoryJournal(events.slice(0, 2))
  await journal.append({
    type: 'mission.cancel',
    id: commandId('cancel-before-create'),
    at: 11,
    missionId: missionId('mission-1'),
  }, actor)
  const before = journal.view()

  await assert.rejects(journal.append({
    type: 'contract.create',
    id: commandId('create-after-cancel'),
    at: 12,
    missionId: missionId('mission-1'),
    contract: {
      id: contractId('contract-2'),
      description: 'Must not be created',
      budget: 1,
      deadlineAt: 100,
    },
  }, actor), { code: 'invalid-transition' })
  assert.equal(journal.view(), before)
  assert.deepEqual(journal.view().missions['mission-1']?.contractIds, [contractId('contract-1')])
})

test('attestations require a submitted contract and a published artifact', async () => {
  const events = await sampleEvents()
  const openJournal = new InMemoryJournal(events.slice(0, 2))
  const openAttestation: VafCommand = {
    type: 'attestation.issue',
    id: commandId('attest-open'),
    at: 11,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    artifactHash: artifact,
    verdict: 'accepted',
    labels: { confidentiality: 1, integrity: 2 },
    expiresAt: 100,
  }
  await assert.rejects(openJournal.append(openAttestation, actor), { code: 'invalid-transition' })

  const submittedJournal = new InMemoryJournal(events.slice(0, 3))
  await submittedJournal.append({
    type: 'contract.submit',
    id: commandId('submit-without-artifact'),
    at: 11,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    artifactHash: artifact,
  }, actor)
  await assert.rejects(submittedJournal.append({ ...openAttestation, id: commandId('attest-missing') }, actor), {
    code: 'artifact-missing',
  })
})


test('artifact publication projection requires an active mission and current nonexpired lease', async () => {
  const events = await sampleEvents()
  const publish = (id: string, at: number): VafCommand => ({
    type: 'artifact.publish', id: commandId(id), at,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: artifact,
    labels: { confidentiality: 1, integrity: 2 },
  })

  const unclaimed = new InMemoryJournal(events.slice(0, 2))
  await assert.rejects(unclaimed.append(publish('publish-unclaimed', 4), actor), { code: 'invalid-transition' })

  const expired = new InMemoryJournal(events.slice(0, 3))
  await assert.rejects(expired.append(publish('publish-expired', 103), actor), { code: 'lease-expired' })

  const paused = new InMemoryJournal(events.slice(0, 3))
  await paused.append({ type: 'mission.pause', id: commandId('pause-before-publish'), at: 4, missionId: missionId('mission-1') }, actor)
  const before = paused.view()
  await assert.rejects(paused.append(publish('publish-paused', 5), actor), { code: 'invalid-transition' })
  assert.equal(paused.view(), before)
})

test('projection replay rejects legacy cross-mission transitive provenance', async () => {
  const journal = new InMemoryJournal()
  await journal.append({
    type: 'principal.register', id: commandId('register-provenance'), at: 1,
    principal: { id: actor, kind: 'agent', displayName: 'Worker', epoch: 2 },
  }, actor)
  for (const [mission, contract, at] of [['mission-a', 'contract-a', 2], ['mission-b', 'contract-b', 4]] as const) {
    await journal.append({
      type: 'mission.create', id: commandId('create-' + mission), at,
      missionId: missionId(mission), objective: 'Provenance', successCriteria: 'Closed', constraints: 'None', budget: 1, deadlineAt: 1_000,
      contracts: [{ id: contractId(contract), description: 'Evidence', budget: 1, deadlineAt: 1_000 }],
    }, actor)
    await journal.append({
      type: 'contract.claim', id: commandId('claim-' + mission), at: at + 1,
      missionId: missionId(mission), contractId: contractId(contract), leaseMs: 100,
    }, actor)
  }
  const baseHash = artifactHash('b'.repeat(64))
  await journal.append({
    type: 'artifact.publish', id: commandId('publish-provenance-base'), at: 6,
    missionId: missionId('mission-b'), contractId: contractId('contract-b'), artifactHash: baseHash,
    labels: { confidentiality: 0, integrity: 100 }, inputs: [],
  }, actor)
  const prefix = journal.events()
  const invalid = eventAfter(prefix, {
    type: 'artifact.publish', id: commandId('publish-provenance-cross-mission'), at: 7,
    missionId: missionId('mission-a'), contractId: contractId('contract-a'), artifactHash: artifactHash('d'.repeat(64)),
    labels: { confidentiality: 0, integrity: 100 }, inputs: [baseHash],
  })
  const projection = new Projection(prefix)
  const before = projection.view()
  assert.throws(() => projection.apply(invalid), { code: 'invalid-transition' })
  assert.equal(projection.view(), before)
  assert.throws(() => applyEvent(before, invalid), { code: 'invalid-transition' })
  assert.throws(() => replayEvents([...prefix, invalid]), { code: 'journal-corrupt' })
  assert.throws(() => new InMemoryJournal([...prefix, invalid]), { code: 'journal-corrupt' })
})

test('projection rejects incomplete transitive closure provenance', async () => {
  const journal = new InMemoryJournal((await sampleEvents()).slice(0, 3))
  const baseHash = artifactHash('c'.repeat(64))
  const derivedHash = artifactHash('d'.repeat(64))
  await journal.append({
    type: 'artifact.publish', id: commandId('publish-closure-base'), at: 4,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: baseHash,
    labels: { confidentiality: 2, integrity: 3 }, inputs: [],
  }, actor)
  await journal.append({
    type: 'artifact.publish', id: commandId('publish-closure-derived'), at: 5,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: derivedHash,
    labels: { confidentiality: 0, integrity: 0 }, inputs: [baseHash],
  }, actor)
  const events = journal.events()
  const snapshot = journal.snapshot()
  const provenance = { ...snapshot.provenance }
  delete provenance[baseHash]
  const legacy = { ...snapshot, provenance }
  const invalid = eventAfter(events, {
    type: 'artifact.publish', id: commandId('publish-closure-incomplete'), at: 6,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: artifactHash('e'.repeat(64)),
    labels: { confidentiality: 0, integrity: 0 }, inputs: [derivedHash],
  })
  assert.throws(() => applyEvent(legacy, invalid), { code: 'invalid-transition' })
})

test('artifact projection persists the provenance-joined labels instead of declared labels', async () => {
  const events = await sampleEvents()
  const journal = new InMemoryJournal(events.slice(0, 3))
  const baseHash = artifactHash('c'.repeat(64))
  const derivedHash = artifactHash('d'.repeat(64))
  await journal.append({
    type: 'artifact.publish', id: commandId('publish-label-base'), at: 4,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: baseHash,
    labels: { confidentiality: 2, integrity: 3 }, inputs: [],
  }, actor)
  await journal.append({
    type: 'artifact.publish', id: commandId('publish-label-derived'), at: 5,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: derivedHash,
    labels: { confidentiality: 0, integrity: 0 }, inputs: [baseHash],
  }, actor)
  const finalHash = artifactHash('e'.repeat(64))
  await journal.append({
    type: 'artifact.publish', id: commandId('publish-label-final'), at: 6,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: finalHash,
    labels: { confidentiality: 0, integrity: 0 }, inputs: [derivedHash],
  }, actor)
  assert.deepEqual(journal.view().artifacts[baseHash]?.labels, { confidentiality: 2, integrity: 3 })
  assert.deepEqual(journal.view().artifacts[derivedHash]?.labels, { confidentiality: 2, integrity: 0 })
  assert.deepEqual(journal.view().artifacts[finalHash]?.labels, { confidentiality: 2, integrity: 0 })
})

test('attestation metadata persists admission-effective joined labels', async () => {
  const journal = new InMemoryJournal((await sampleEvents()).slice(0, 3))
  await journal.append({
    type: 'artifact.publish', id: commandId('publish-attestation-labels'), at: 4,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: artifact,
    labels: { confidentiality: 2, integrity: 3 }, inputs: [],
  }, actor)
  await journal.append({
    type: 'contract.submit', id: commandId('submit-attestation-labels'), at: 5,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: artifact,
  }, actor)
  const command: VafCommand = {
    type: 'attestation.issue', id: commandId('attestation-joined-labels'), at: 6,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: artifact,
    verdict: 'accepted', labels: { confidentiality: 1, integrity: 4 }, expiresAt: 100,
  }
  await journal.append(command, actor)

  assert.deepEqual(Object.values(journal.view().attestations)[0]?.labels, { confidentiality: 2, integrity: 3 })
  assert.deepEqual(journal.view().artifacts[artifact]?.labels, { confidentiality: 2, integrity: 3 })
  assert.deepEqual(command.labels, { confidentiality: 1, integrity: 4 })
})

test('budget settlement projection cannot exceed the contract allocation', async () => {
  const journal = new InMemoryJournal()
  await journal.append({
    type: 'mission.create', id: commandId('mission-contract-budget'), at: 1,
    missionId: missionId('mission-contract-budget'), objective: 'Budget', successCriteria: 'Bounded', constraints: 'None', budget: 2, deadlineAt: 1_000,
    contracts: [{ id: contractId('contract-budget'), description: 'Bounded work', budget: 1, deadlineAt: 1_000 }],


  }, actor)
  await journal.append({
    type: 'budget.reserve', id: commandId('reserve-contract-a'), at: 2,
    missionId: missionId('mission-contract-budget'), contractId: contractId('contract-budget'), amount: 0.6,
  }, actor)
  await journal.append({
    type: 'budget.reserve', id: commandId('reserve-contract-b'), at: 3,
    missionId: missionId('mission-contract-budget'), contractId: contractId('contract-budget'), amount: 0.4,
  }, actor)
  const before = journal.view()

  await assert.rejects(journal.append({
    type: 'budget.settle', id: commandId('settle-contract-over'), at: 4,
    reservationId: 'reservation-event-2', outcome: 'completed', actualUsd: 0.7, usage: { amount: 0.7 },
  }, actor), { code: 'budget-exceeded' })
  assert.equal(journal.view(), before)

  await journal.append({
    type: 'budget.settle', id: commandId('settle-contract-within'), at: 5,
    reservationId: 'reservation-event-2', outcome: 'completed', actualUsd: 0.5, usage: { amount: 0.5 },
  }, actor)
  assert.equal(journal.view().budget['reservation-event-2']?.settledUsd, 0.5)
  assert.equal(journal.view().budget['reservation-event-3']?.state, 'reserved')
})

test('micro-USD rounding cannot bypass contract allocations in projection', async () => {
  const journal = new InMemoryJournal()
  const mission = missionId('mission-micro')
  const contract = contractId('contract-micro')
  await assert.rejects(journal.append({
    type: 'mission.create', id: commandId('mission-micro-over'), at: 1, missionId: mission,
    objective: 'Budget', successCriteria: 'Bounded', constraints: 'None', budget: 0.000001, deadlineAt: 1_000,
    contracts: [
      { id: contract, description: 'One micro', budget: 0.0000004, deadlineAt: 1_000 },
      { id: contractId('contract-micro-2'), description: 'Another micro', budget: 0.0000004, deadlineAt: 1_000 },
    ],
  }, actor), { code: 'budget-exceeded' })
  assert.equal(journal.view().eventCount, 0)
  await journal.append({
    type: 'mission.create', id: commandId('mission-micro'), at: 1, missionId: mission,
    objective: 'Budget', successCriteria: 'Bounded', constraints: 'None', budget: 0.000002, deadlineAt: 1_000,
    contracts: [{ id: contract, description: 'Two micros', budget: 0.000001, deadlineAt: 1_000 }],
  }, actor)
  await journal.append({
    type: 'budget.reserve', id: commandId('reserve-micro-a'), at: 2, missionId: mission,
    contractId: contract, amount: 0.0000004,
  }, actor)
  const before = journal.view()
  await assert.rejects(journal.append({
    type: 'budget.reserve', id: commandId('reserve-micro-b'), at: 3, missionId: mission,
    contractId: contract, amount: 0.0000004,
  }, actor), { code: 'budget-exceeded' })
  assert.equal(journal.view(), before)

  const settlement = new InMemoryJournal()
  await settlement.append({
    type: 'mission.create', id: commandId('mission-settle-micro'), at: 1, missionId: mission,
    objective: 'Budget', successCriteria: 'Bounded', constraints: 'None', budget: 2, deadlineAt: 1_000,
    contracts: [{ id: contract, description: 'Two micros', budget: 0.000001, deadlineAt: 1_000 }],
  }, actor)
  // Exercise the projection guard against an externally restored ledger whose
  // sub-micro amounts individually round to one micro-USD.
  const base = cloneSnapshot(settlement.view())
  const settleBefore: VafSnapshot = {
    ...base,
    budget: {
      ...base.budget,
      'restored-a': {
        id: 'restored-a', missionId: mission, contractId: contract, amount: 0.0000004,
        state: 'reserved', createdAt: 2,
      },
      'restored-b': {
        id: 'restored-b', missionId: mission, contractId: contract, amount: 0.0000004,
        state: 'reserved', createdAt: 2,
      },
    },
  }
  const draft = {
    id: eventId('event-2'), commandId: commandId('settle-micro'), type: 'budget.settle' as const,
    at: 4, actor, actorEpoch: 0, previousHash: settleBefore.lastHash,
    payload: {
      type: 'budget.settle' as const, id: commandId('settle-micro'), at: 4,
      reservationId: 'restored-a', outcome: 'completed' as const, actualUsd: 0.0000004,
    },
  }
  assert.throws(() => applyEvent(settleBefore, { ...draft, hash: hashEvent(draft) }), { code: 'budget-exceeded' })
  assert.equal(settleBefore.budget['restored-a']?.state, 'reserved')
})

test('same-cost conflicting settlements preserve projection usage and settledAt', async () => {
  const journal = new InMemoryJournal()
  const outcomes = ['completed', 'unknown'] as const
  const mission = missionId('mission-settle-conflict')
  await journal.append({
    type: 'mission.create', id: commandId('mission-settle-conflict'), at: 1, missionId: mission,
    objective: 'Budget', successCriteria: 'Bounded', constraints: 'None', budget: 2, deadlineAt: 1_000,
    contracts: [{ id: contractId('contract-settle-conflict'), description: 'Settle once', budget: 2, deadlineAt: 1_000 }],
  }, actor)
  for (const [index, outcome] of outcomes.entries()) {
    await journal.append({
      type: 'budget.reserve', id: commandId('reserve-conflict-' + index), at: index * 4 + 2,
      missionId: mission, contractId: contractId('contract-settle-conflict'), amount: 1,
    }, actor)
    await journal.append({
      type: 'budget.settle', id: commandId('settle-conflict-' + index), at: index * 4 + 3,
      reservationId: 'reservation-event-' + (index * 2 + 2), outcome,
      ...(outcome === 'completed' ? { actualUsd: 0.25 } : {}), usage: { inputTokens: 10 },
    }, actor)
  }
  const before = journal.view()
  for (const [index, outcome] of outcomes.entries()) {
    await journal.append({
      type: 'budget.settle', id: commandId('settle-conflict-retry-' + index), at: 20,
      reservationId: 'reservation-event-' + (index * 2 + 2), outcome,
      ...(outcome === 'completed' ? { actualUsd: 0.25 } : {}), usage: { inputTokens: 10 },
    }, actor)
    assert.deepEqual(journal.view().budget, before.budget)
    await assert.rejects(journal.append({
      type: 'budget.settle', id: commandId('settle-conflict-changed-' + index), at: 20,
      reservationId: 'reservation-event-' + (index * 2 + 2), outcome,
      ...(outcome === 'completed' ? { actualUsd: 0.25 } : {}), usage: { inputTokens: 11 },
    }, actor), { code: 'idempotency-conflict' })
    assert.deepEqual(journal.view().budget, before.budget)
  }
  assert.equal(before.budget['reservation-event-2']?.usage?.inputTokens, 10)
  assert.equal(before.budget['reservation-event-2']?.settledAt, 3)
  assert.equal(before.budget['reservation-event-4']?.usage?.inputTokens, 10)
  assert.equal(before.budget['reservation-event-4']?.settledAt, 7)
})

test('same-cost same-usage settlements with different outcomes conflict without mutation', async () => {
  const journal = new InMemoryJournal()
  const mission = missionId('mission-outcome-conflict')
  await journal.append({
    type: 'mission.create', id: commandId('mission-outcome-conflict'), at: 1, missionId: mission,
    objective: 'Budget', successCriteria: 'Bounded', constraints: 'None', budget: 2, deadlineAt: 1_000,
    contracts: [],
  }, actor)
  await journal.append({
    type: 'budget.reserve', id: commandId('reserve-outcome-conflict'), at: 2,
    missionId: mission, amount: 1,
  }, actor)
  const settlement: VafCommand = {
    type: 'budget.settle', id: commandId('settle-outcome-completed'), at: 3,
    reservationId: 'reservation-event-2', outcome: 'completed', actualUsd: 0.25,
    usage: { amount: 0.25, inputTokens: 10 },
  }
  await journal.append(settlement, actor)
  const before = journal.view()

  await assert.rejects(journal.append({
    ...settlement, id: commandId('settle-outcome-failed'), at: 4, outcome: 'failed',
  }, actor), { code: 'idempotency-conflict' })
  assert.equal(journal.view(), before)
  assert.equal(before.budget['reservation-event-2']?.settledAt, 3)
  assert.deepEqual(before.budget['reservation-event-2']?.usage, { amount: 0.25, inputTokens: 10 })

  await journal.append({ ...settlement, id: commandId('settle-outcome-retry'), at: 5 }, actor)
  assert.deepEqual(journal.view().budget, before.budget)
})

test('attestations must match the artifact submitted for the contract', async () => {
  const events = await sampleEvents()
  const otherArtifact = artifactHash('c'.repeat(64))
  const journal = new InMemoryJournal(events.slice(0, 4))
  await journal.append({
    type: 'artifact.publish',
    id: commandId('publish-other'),
    at: 5,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    artifactHash: otherArtifact,
    labels: { confidentiality: 1, integrity: 2 },
  }, actor)
  await journal.append({
    type: 'contract.submit',
    id: commandId('submit-original-artifact'),
    at: 6,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    artifactHash: artifact,
  }, actor)

  await assert.rejects(journal.append({
    type: 'attestation.issue',
    id: commandId('attest-wrong-artifact'),
    at: 7,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    artifactHash: otherArtifact,
    verdict: 'accepted',
    labels: { confidentiality: 1, integrity: 2 },
    expiresAt: 100,
  }, actor), { code: 'invalid-transition' })

  await journal.append({
    type: 'attestation.issue',
    id: commandId('attest-right-artifact'),
    at: 13,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    artifactHash: artifact,
    verdict: 'accepted',
    labels: { confidentiality: 1, integrity: 2 },
    expiresAt: 100,
  }, actor)
  assert.equal(journal.view().contracts['contract-1']?.status, 'accepted')
})


test('snapshot clones retain contract submission binding', async () => {
  const events = await sampleEvents()
  const source = new InMemoryJournal(events.slice(0, 5))
  const attestation = await source.append({
    type: 'attestation.issue',
    id: commandId('attest-cloned-snapshot'),
    at: 6,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    artifactHash: artifact,
    verdict: 'accepted',
    labels: { confidentiality: 1, integrity: 2 },
    expiresAt: 100,
  }, actor)

  const target = new InMemoryJournal(events.slice(0, 5))
  const projected = applyEvent(target.snapshot(), attestation)
  assert.equal(projected.contracts['contract-1']?.status, 'accepted')
})

test('outbox entries are deterministic derived records, including incremental applies', async () => {
  const events = await sampleEvents()
  const projection = new Projection(events.slice(0, 3))
  projection.applyMany(events.slice(3))

  assert.deepEqual(projection.outbox(), deriveOutbox(events))
  assert.deepEqual(projection.outboxSince(2).map((entry) => entry.eventId), events.slice(2).map((event) => event.id))
  assert.equal(projection.outboxSince(events.length).length, 0)
  assert.throws(() => projection.outboxSince(-1), { code: 'invalid-request' })
})


test('large incremental batches commit state and outbox without spread argument limits', { timeout: 120_000 }, () => {
  const events: VafEvent[] = []
  let previousHash: VafEvent['previousHash'] = null
  for (let index = 0; index < 150_000; index += 1) {
    const payload: VafCommand = {
      type: 'artifact.read',
      id: commandId(`large-command-${index}`),
      at: index,
      missionId: missionId('large-mission'),
      artifactHash: artifact,
    }
    const unsigned = {
      id: eventId(`event-${index + 1}`),
      commandId: payload.id,
      type: payload.type,
      at: payload.at,
      actor,
      actorEpoch: 0,
      payload,
      previousHash,
    }
    const event: VafEvent = { ...unsigned, hash: hashEvent(unsigned) }
    events.push(event)
    previousHash = event.hash
  }

  const projection = new Projection()
  projection.applyMany(events)
  assert.equal(projection.view().eventCount, events.length)
  assert.equal(projection.outbox().length, events.length)
})

test('cloneSnapshot deeply isolates every mutable nested record', async () => {
  const events = await sampleEvents()
  const projection = new Projection(events)
  const original = projection.view()
  const copy = cloneSnapshot(original) as unknown as DeepMutable<VafSnapshot>

  copy.missions['mission-1']!.contractIds.length = 0
  copy.contracts['contract-1']!.dependsOn.length = 0
  copy.capabilities['capability-1']!.caveats.length = 0
  copy.capabilities['capability-1']!.labels.confidentiality = 99
  copy.artifacts[artifact]!.labels.integrity = 99
  copy.attestations['attestation-event-6']!.labels.confidentiality = 99
  assert.notEqual(copy.provenance[artifact], original.provenance[artifact])
  assert.notEqual(copy.provenance[artifact]![0]!.inputArtifactHashes, original.provenance[artifact]![0]!.inputArtifactHashes)
  copy.provenance[artifact]![0]!.inputArtifactHashes.length = 0
  copy.budget['reservation-event-7']!.usage!.inputTokens = 999

  assert.deepEqual(original.missions['mission-1']?.contractIds, [contractId('contract-1')])
  assert.deepEqual(original.contracts['contract-1']?.dependsOn, [contractId('contract-0')])
  assert.deepEqual(original.capabilities['capability-1']?.caveats, ['mission-1'])
  assert.equal(original.capabilities['capability-1']?.labels.confidentiality, 1)
  assert.equal(original.artifacts[artifact]?.labels.integrity, 2)
  assert.equal(original.attestations['attestation-event-6']?.labels.confidentiality, 1)
  assert.deepEqual(original.provenance[artifact]?.[0]?.inputArtifactHashes, [])
  assert.equal(original.budget['reservation-event-7']?.usage?.inputTokens, 10)
})

test('budget settlement projection distinguishes known actuals from unknown usage', async () => {
  const journal = new InMemoryJournal()
  const reservations = [
    { id: 'known', outcome: 'completed' as const, actualUsd: 0.25 },
    { id: 'missing', outcome: 'completed' as const, usage: { inputTokens: 10 } },
    { id: 'unknown', outcome: 'unknown' as const, actualUsd: 0.5 },
  ]
  for (const [index, item] of reservations.entries()) {
    await journal.append({
      type: 'budget.reserve',
      id: commandId(`reserve-${item.id}`),
      at: index * 2 + 1,
      missionId: missionId('mission-budget'),
      amount: 1,
    }, actor)
    await journal.append({
      type: 'budget.settle',
      id: commandId(`settle-${item.id}`),
      at: index * 2 + 2,
      reservationId: `reservation-event-${index * 2 + 1}`,
      outcome: item.outcome,
      ...('actualUsd' in item ? { actualUsd: item.actualUsd } : {}),
      ...('usage' in item ? { usage: item.usage } : {}),
    }, actor)
  }
  const budget = journal.view().budget
  assert.equal(budget['reservation-event-1']?.state, 'settled')
  assert.equal(budget['reservation-event-1']?.settledUsd, 0.25)
  assert.equal(budget['reservation-event-3']?.state, 'unknown')
  assert.equal(budget['reservation-event-3']?.settledUsd, undefined)
  assert.equal(budget['reservation-event-5']?.state, 'unknown')
  assert.equal(budget['reservation-event-5']?.settledUsd, undefined)
})

test('contract failure is durable and terminalizes the mission', async () => {
  const events = await sampleEvents()
  const journal = new InMemoryJournal(events.slice(0, 3))
  await journal.append({
    type: 'contract.fail',
    id: commandId('command-fail'),
    at: 11,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    reason: 'retry-exhausted',
  }, actor)
  const view = journal.view()
  assert.equal(view.contracts['contract-1']?.status, 'rejected')
  assert.equal(view.contracts['contract-1']?.lease, undefined)
  assert.equal(view.missions['mission-1']?.status, 'failed')
  assert.deepEqual(new InMemoryJournal(journal.events()).view(), view)
})

test('mission resume restores paused and failed missions', async () => {
  const events = await sampleEvents()
  for (const status of ['paused', 'failed'] as const) {
    const journal = new InMemoryJournal(events.slice(0, 2))
    if (status === 'paused') {
      await journal.append({ type: 'mission.pause', id: commandId('pause-before-resume'), at: 3, missionId: missionId('mission-1') }, actor)
    } else {
      await journal.append({ type: 'contract.fail', id: commandId('fail-before-resume'), at: 3, missionId: missionId('mission-1'), contractId: contractId('contract-1'), reason: 'test' }, actor)
    }
    await journal.append({ type: 'mission.resume', id: commandId('resume-' + status), at: 4, missionId: missionId('mission-1') }, actor)
    assert.equal(journal.view().missions['mission-1']?.status, 'executing')
  }
})

test('contract reopen restores rejected work before mission resume', async () => {
  const events = await sampleEvents()
  const journal = new InMemoryJournal(events.slice(0, 3))
  await journal.append({ type: 'contract.fail', id: commandId('fail-before-reopen'), at: 4, missionId: missionId('mission-1'), contractId: contractId('contract-1'), reason: 'test' }, actor)
  await journal.append({ type: 'contract.reopen', id: commandId('reopen-contract'), at: 5, missionId: missionId('mission-1'), contractId: contractId('contract-1') }, actor)
  assert.equal(journal.view().contracts['contract-1']?.status, 'open')
  await journal.append({ type: 'mission.resume', id: commandId('resume-after-reopen'), at: 6, missionId: missionId('mission-1') }, actor)
  assert.equal(journal.view().missions['mission-1']?.status, 'executing')
})
