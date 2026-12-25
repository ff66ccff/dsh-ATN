/** Copy-on-write append invariants: stable views and unchanged defensive copies. */
import { strict as assert } from 'node:assert'
import test from 'node:test'
import { artifactHash, commandId, contractId, eventId, missionId, principalId,
  type CceCommand, type CceEvent, type Principal } from '../../../src/cce/protocol.ts'
import { InMemoryJournal } from '../../../src/cce/journal.ts'

const host: Principal = { id: principalId('host'), kind: 'human', displayName: 'Host', epoch: 0 }
const worker: Principal = { id: principalId('worker'), kind: 'agent', displayName: 'Worker', epoch: 0 }
const labels = { confidentiality: 0, integrity: 100 } as const

const register = (principal: Principal, id: string): CceCommand => ({ type: 'principal.register', id: commandId(id), at: 0, principal })

const mission: CceCommand = {
  type: 'mission.create', id: commandId('command-mission'), at: 0, missionId: missionId('mission-1'),
  objective: 'Prove copy-on-write', successCriteria: 'Views stay stable', constraints: 'None',
  budget: 10, deadlineAt: 10_000,
  contracts: [
    { id: contractId('contract-1'), description: 'First', budget: 5, deadlineAt: 9_000 },
    { id: contractId('contract-2'), description: 'Second', budget: 5, deadlineAt: 9_000 },
  ],
}

const claim: CceCommand = {
  type: 'contract.claim', id: commandId('command-claim'), at: 1,
  missionId: missionId('mission-1'), contractId: contractId('contract-1'), leaseMs: 1_000,
}

test('a view handed out before an append keeps its exact state', async () => {
  const journal = new InMemoryJournal()
  await journal.append(register(host, 'command-host'), host.id)
  await journal.append(register(worker, 'command-worker'), host.id)
  await journal.append(mission, host.id)

  const before = journal.view()
  const snapshotBefore = journal.snapshot()
  const contractBefore = before.contracts['contract-1']!

  const event = await journal.append(claim, worker.id)

  assert.equal(before.contracts['contract-1']!.status, 'open', 'the retained view must not observe the later claim')
  assert.equal(before.contracts['contract-1']!.lease, undefined)
  assert.equal(contractBefore.status, 'open')
  assert.deepEqual(before, snapshotBefore, 'the retained view still equals its own snapshot')
  assert.equal(journal.view().contracts['contract-1']!.status, 'leased')
  assert.equal(journal.view().lastHash, event.hash)
  assert.equal(journal.snapshot().contracts['contract-1']!.status, 'leased')
  assert.equal(journal.events().at(-1)!.hash, event.hash)
})

test('copy-on-write append keeps the canonical hash chain identical to a fresh replay', async () => {
  const journal = new InMemoryJournal()
  await journal.append(register(host, 'command-host'), host.id)
  await journal.append(register(worker, 'command-worker'), host.id)
  await journal.append(mission, host.id)
  await journal.append(claim, worker.id)

  const events = journal.events()
  const replayed = new InMemoryJournal(events)
  assert.deepEqual(replayed.snapshot(), journal.snapshot())
  assert.deepEqual(replayed.view(), journal.view())
  assert.deepEqual(replayed.events(), events)
  assert.deepEqual(events.map(event => event.id), events.map((_event, index) => eventId(`event-${index + 1}`)))
  assert.equal(events.at(-1)!.previousHash, events.at(-2)!.hash)
  assert.equal(journal.view().eventCount, events.length)
})

test('retained views never expose a mutated nested record or reservation', async () => {
  const journal = new InMemoryJournal()
  await journal.append(register(host, 'command-host'), host.id)
  await journal.append(mission, host.id)
  await journal.append({
    type: 'budget.reserve', id: commandId('command-reserve'), at: 2,
    missionId: missionId('mission-1'), amount: 1,
  }, host.id)
  const reserved = journal.view()
  const reservation = Object.values(reserved.budget)[0]!
  assert.equal(reservation.state, 'reserved')

  await journal.append({
    type: 'budget.settle', id: commandId('command-settle'), at: 3,
    reservationId: reservation.id, outcome: 'unknown',
  }, host.id)

  assert.equal(Object.values(reserved.budget)[0]!.state, 'reserved', 'the retained view keeps the pre-settlement state')
  assert.equal(Object.values(journal.view().budget)[0]!.state, 'unknown')
  assert.equal(artifactHash('a'.repeat(64)).length, 64)
})
