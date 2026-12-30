/** Mission status is a pure projection of Contract acceptances. */
import { strict as assert } from 'node:assert'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { artifactHash, commandId, contractId, missionId, principalId,
  type CceCommand, type Principal } from '../../../src/cce/protocol.ts'
import { InMemoryJournal } from '../../../src/cce/journal.ts'

const host: Principal = { id: principalId('host'), kind: 'human', displayName: 'Host', epoch: 0 }
const worker: Principal = { id: principalId('worker'), kind: 'agent', displayName: 'Worker', epoch: 0 }
const labels = { confidentiality: 0, integrity: 100 } as const
const hash = artifactHash(createHash('sha256').update('artifact').digest('hex'))

const steps = {
  host: { type: 'principal.register' as const, id: commandId('command-host'), at: 0, principal: host },
  worker: { type: 'principal.register' as const, id: commandId('command-worker'), at: 0, principal: worker },
  mission: {
    type: 'mission.create' as const, id: commandId('command-mission'), at: 0, missionId: missionId('mission-1'),
    objective: 'Lifecycle', successCriteria: 'Derived status', constraints: 'None', budget: 10, deadlineAt: 10_000,
    contracts: [
      { id: contractId('contract-1'), description: 'First', budget: 5, deadlineAt: 9_000 },
      { id: contractId('contract-2'), description: 'Second', budget: 5, deadlineAt: 9_000, dependsOn: [contractId('contract-1')] },
    ],
  } satisfies CceCommand,
}

const claim = (contract: string, suffix: string): CceCommand => ({
  type: 'contract.claim', id: commandId(`command-claim-${suffix}`), at: 1,
  missionId: missionId('mission-1'), contractId: contractId(contract), leaseMs: 5_000,
})

const submit = (contract: string, suffix: string): CceCommand => ({
  type: 'contract.submit', id: commandId(`command-submit-${suffix}`), at: 2,
  missionId: missionId('mission-1'), contractId: contractId(contract), artifactHash: hash,
})

const attest = (contract: string, verdict: 'accepted' | 'rejected'): CceCommand => ({
  type: 'attestation.issue', id: commandId(`command-attest-${contract}-${verdict}`), at: 3,
  missionId: missionId('mission-1'), contractId: contractId(contract), artifactHash: hash,
  verdict, labels, expiresAt: 5_000,
}) 

const publish = (suffix: string): CceCommand => ({
  type: 'artifact.publish', id: commandId(`command-publish-${suffix}`), at: 2,
  missionId: missionId('mission-1'), contractId: contractId(contract('x')), artifactHash: hash, labels, inputs: [],
})

function contract(_name: string): string { return 'contract-1' }

async function seeded(): Promise<InMemoryJournal> {
  const journal = new InMemoryJournal()
  await journal.append(steps.host, host.id)
  await journal.append(steps.worker, host.id)
  await journal.append(steps.mission, host.id)
  return journal
}

test('mission status derives open -> executing -> verifying -> settled', async () => {
  const journal = await seeded()
  assert.equal(journal.view().missions['mission-1']!.status, 'open')

  await journal.append(claim('contract-1', 'a'), worker.id)
  assert.equal(journal.view().missions['mission-1']!.status, 'executing')

  await journal.append(publish('a'), worker.id)
  await journal.append(submit('contract-1', 'a'), worker.id)
  assert.equal(journal.view().missions['mission-1']!.status, 'executing', 'the still-open dependent contract keeps work outstanding')

  await journal.append(attest('contract-1', 'accepted'), host.id)
  assert.equal(journal.view().missions['mission-1']!.status, 'executing')

  await journal.append(claim('contract-2', 'b'), worker.id)
  await journal.append(publish('b'), worker.id)
  await journal.append(submit('contract-2', 'b'), worker.id)
  assert.equal(journal.view().missions['mission-1']!.status, 'verifying', 'every contract is submitted and awaits attestation')

  await journal.append(attest('contract-2', 'accepted'), host.id)
  assert.equal(journal.view().missions['mission-1']!.status, 'settled')
})

test('a rejected contract fails the mission and replay reaches the same status', async () => {
  const journal = await seeded()
  await journal.append(claim('contract-1', 'a'), worker.id)
  await journal.append(publish('a'), worker.id)
  await journal.append(submit('contract-1', 'a'), worker.id)
  await journal.append(attest('contract-1', 'rejected'), host.id)

  assert.equal(journal.view().missions['mission-1']!.status, 'failed')
  assert.deepEqual(new InMemoryJournal(journal.events()).view(), journal.view())
})

test('a retained view keeps the pre-attestation mission status', async () => {
  const journal = await seeded()
  await journal.append(claim('contract-1', 'a'), worker.id)
  await journal.append(publish('a'), worker.id)
  await journal.append(submit('contract-1', 'a'), worker.id)
  const before = journal.view()
  await journal.append(attest('contract-1', 'accepted'), host.id)
  assert.equal(before.missions['mission-1']!.status, 'executing')
  assert.equal(journal.view().missions['mission-1']!.status, 'executing')
})
