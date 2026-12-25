import { createHash } from 'node:crypto'
import { artifactHash, commandId, contractId, missionId, principalId } from '../../../src/cce/protocol.ts'
import { InMemoryJournal } from '../../../src/cce/journal.ts'
import { strict as assert } from 'node:assert'
import test from 'node:test'

import type { Principal } from '../../../src/cce/protocol.ts'

const host: Principal = { id: principalId('host'), kind: 'human', displayName: 'Host', epoch: 0 }
const worker: Principal = { id: principalId('worker'), kind: 'agent', displayName: 'Worker', epoch: 1 }
const labels = { confidentiality: 0, integrity: 100 } as const
let n = 0
const id = (p: string) => commandId(p + '-' + (++n))

const bytes = new TextEncoder().encode('artifact')
const hash = artifactHash(createHash('sha256').update(bytes).digest('hex'))

async function seeded() {
  const journal = new InMemoryJournal()
  await journal.append({ type: 'principal.register', id: id('h'), at: 0, principal: host }, host.id)
  await journal.append({ type: 'principal.register', id: id('w'), at: 0, principal: worker }, host.id)
  await journal.append({ type: 'capability.issue', id: id('cap'), at: 0, capability: { id: 'capability-1',
    issuer: host.id, principal: worker.id, action: 'artifact.publish', resource: hash, labels,
    expiresAt: 1_000_000, epoch: 1, caveats: ['read-only'] } }, host.id)
  await journal.append({ type: 'mission.create', id: id('m'), at: 0, missionId: missionId('mission-1'),
    objective: 'Isolation', successCriteria: 'n/a', constraints: 'n/a', budget: 10, deadlineAt: 9_000,
    contracts: [{ id: contractId('contract-1'), description: 'One', budget: 10, deadlineAt: 8_000 }] }, host.id)
  await journal.append({ type: 'contract.claim', id: id('c'), at: 1, missionId: missionId('mission-1'),
    contractId: contractId('contract-1'), leaseMs: 500 }, worker.id)
  await journal.append({ type: 'artifact.publish', id: id('p'), at: 2, missionId: missionId('mission-1'),
    contractId: contractId('contract-1'), artifactHash: hash, labels, inputs: [] }, worker.id)
  await journal.append({ type: 'budget.reserve', id: id('r'), at: 3, missionId: missionId('mission-1'), amount: 4 }, host.id)
  const reservation = Object.values(journal.snapshot().budget)[0]
  await journal.append({ type: 'budget.settle', id: id('s'), at: 4, reservationId: reservation.id,
    outcome: 'completed', usage: { amount: 2 } }, host.id)
  return journal
}

test('a snapshot copy isolates every nested part the journal stores', async () => {
  const journal = await seeded()
  const expected = journal.snapshot()
  const copy = journal.snapshot()

  // A snapshot is documented as caller-mutable, so mutate every nested level and
  // prove none of it reaches the journal.
  const mutable = copy as unknown as {
    principals: Record<string, { displayName: string }>
    missions: Record<string, { contractIds: unknown[]; status: string }>
    contracts: Record<string, { dependsOn: unknown[]; lease: { expiresAt: number } }>
    capabilities: Record<string, { labels: { integrity: number }; caveats: unknown[] }>
    artifacts: Record<string, { labels: { confidentiality: number } }>
    provenance: Record<string, { inputArtifactHashes: unknown[] }[]>
    budget: Record<string, { usage: { amount: number }; state: string }>
    revokedCapabilities: Record<string, number>
    eventCount: number
  }
  mutable.principals['host'].displayName = 'Mutated'
  mutable.missions['mission-1'].contractIds.length = 0
  mutable.missions['mission-1'].status = 'failed'
  mutable.contracts['contract-1'].dependsOn.push(contractId('injected'))
  mutable.contracts['contract-1'].lease.expiresAt = 0
  mutable.capabilities['capability-1'].labels.integrity = 0
  mutable.capabilities['capability-1'].caveats.push('injected')
  mutable.artifacts[hash].labels.confidentiality = 99
  mutable.provenance[hash][0].inputArtifactHashes.push(artifactHash('b'.repeat(64)))
  const reservation = Object.values(mutable.budget)[0]
  reservation.usage.amount = 0
  reservation.state = 'unknown'
  mutable.revokedCapabilities['capability-1'] = 99
  mutable.eventCount = 0

  const after = journal.snapshot()
  assert.deepEqual(after, expected, 'no nested mutation may reach the journal')
  assert.equal(after.missions['mission-1'].contractIds.length, 1)
  assert.equal(after.contracts['contract-1'].lease?.expiresAt, 501, 'the lease survived the copy mutation')
  assert.equal(after.capabilities['capability-1'].caveats.length, 1)
  assert.equal(after.provenance[hash][0].inputArtifactHashes.length, 0)
  assert.equal(Object.values(after.budget)[0]?.usage?.amount, 2)
  assert.deepEqual(Object.keys(after.revokedCapabilities), [])
  assert.equal(after.eventCount, 8)
})
