import { strict as assert } from 'node:assert'
import test from 'node:test'
import { commandId, contractId, missionId, principalId, type CceCommand, type Principal } from '../../../src/cce/protocol.ts'
import { InMemoryJournal } from '../../../src/cce/journal.ts'

const host: Principal = { id: principalId('host'), kind: 'human', displayName: 'Host', epoch: 0 }
const worker: Principal = { id: principalId('worker'), kind: 'agent', displayName: 'Worker', epoch: 1 }

const mission: CceCommand = {
  type: 'mission.create', id: commandId('command-mission'), at: 0, missionId: missionId('mission-1'),
  objective: 'Cursor reads', successCriteria: 'Bounded copies', constraints: 'None', budget: 4, deadlineAt: 9_000,
  contracts: [
    { id: contractId('contract-1'), description: 'One', budget: 2, deadlineAt: 9_000 },
    { id: contractId('contract-2'), description: 'Two', budget: 2, deadlineAt: 9_000 },
  ],
}

async function seeded(): Promise<InMemoryJournal> {
  const journal = new InMemoryJournal()
  await journal.append({ type: 'principal.register', id: commandId('command-host'), at: 0, principal: host }, host.id)
  await journal.append({ type: 'principal.register', id: commandId('command-worker'), at: 0, principal: worker }, host.id)
  await journal.append(mission, host.id)
  await journal.append({ type: 'contract.claim', id: commandId('command-claim'), at: 1, missionId: missionId('mission-1'), contractId: contractId('contract-1'), leaseMs: 1_000 }, worker.id)
  return journal
}

test('eventsSince returns the tail after a cursor and never the full clone', async () => {
  const journal = await seeded()
  const all = journal.events()
  assert.equal(journal.eventsSince(0).length, all.length)
  assert.deepEqual(journal.eventsSince(2), all.slice(2))
  assert.equal(journal.eventsSince(all.length).length, 0)
  assert.equal(journal.eventsSince(all.length + 5).length, 0)
  assert.throws(() => journal.eventsSince(-1), /Invalid event cursor/)
  assert.throws(() => journal.eventsSince(1.5), /Invalid event cursor/)
})

test('a returned cursor array is a shallow copy the caller cannot use to truncate the log', async () => {
  const journal = await seeded()
  const tail = journal.eventsSince(1) as unknown as unknown[]
  tail.length = 0
  assert.equal(journal.eventsSince(1).length, 3)
  assert.equal(journal.snapshot().eventCount, 4)
})
