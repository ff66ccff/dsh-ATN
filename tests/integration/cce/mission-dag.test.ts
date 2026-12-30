/**
 * End-to-end CCE mission DAG: the model works through real cce_* tools, the host
 * attests, and a dependent Contract stays unclaimable until its inputs are
 * accepted. No provider call: the model decision is scripted.
 */
import { strict as assert } from 'node:assert'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bootKernel, createHostAgent, drive } from '../../fixtures/kernel.ts'

const sha256 = (text: string) => createHash('sha256').update(new TextEncoder().encode(text)).digest('hex')

test('a dependent Contract waits for host acceptance and the Mission settles', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-cce-dag-'))
  const kernel = await bootKernel(scratch, { presets: true })
  try {
    const agent = await createHostAgent(kernel, 'cce-dag', 'cce')
    const deadlineAt = Date.now() + 120_000
    kernel.model.enqueue(agent.id, [
      {
        tool: 'cce_create_mission',
        args: {
          missionId: 'mission-dag', objective: 'Assemble two shards.', successCriteria: 'Both shards accepted and merged.',
          constraints: 'Scripted model only.', budget: 200, deadlineAt,
          contracts: [
            { id: 'contract-a', description: 'Shard A', budget: 3, deadlineAt },
            { id: 'contract-b', description: 'Shard B', budget: 3, deadlineAt },
            { id: 'contract-merge', description: 'Merge A and B', dependsOn: ['contract-a', 'contract-b'], budget: 4, deadlineAt },
          ],
        },
      },
      { tool: 'cce_claim', args: { missionId: 'mission-dag', contractId: 'contract-a', leaseMs: 60_000 } },
      { tool: 'cce_publish', args: { missionId: 'mission-dag', contractId: 'contract-a', content: 'A' } },
      { tool: 'cce_submit', args: { missionId: 'mission-dag', contractId: 'contract-a', artifactHash: sha256('A') } },
      { tool: 'cce_claim', args: { missionId: 'mission-dag', contractId: 'contract-merge', leaseMs: 60_000 } },
      { tool: 'cce_claim', args: { missionId: 'mission-dag', contractId: 'contract-b', leaseMs: 60_000 } },
      { tool: 'cce_publish', args: { missionId: 'mission-dag', contractId: 'contract-b', content: 'B' } },
      { tool: 'cce_submit', args: { missionId: 'mission-dag', contractId: 'contract-b', artifactHash: sha256('B') } },
    ])
    await drive(agent, 'Work both shards.')

    let snapshot = kernel.ctx.cce.snapshot(agent.session)
    assert.equal(snapshot.contracts['contract-a']?.status, 'submitted')
    assert.equal(snapshot.contracts['contract-b']?.status, 'submitted')
    assert.equal(snapshot.contracts['contract-merge']?.status, 'open', 'an unaccepted dependency must not be claimable')
    assert.equal(snapshot.contracts['contract-merge']?.lease, undefined, 'the refused claim took no lease')
    assert.equal(snapshot.missions['mission-dag']?.status, 'executing', 'the open merge Contract keeps work outstanding')

    const runtime = kernel.ctx.cce.runtime(agent.session)
    for (const contractId of ['contract-a', 'contract-b'] as const) {
      await runtime.attest({
        type: 'attestation.issue', id: ('command-attest-' + contractId) as never, at: 0,
        missionId: 'mission-dag' as never, contractId: contractId as never,
        artifactHash: sha256(contractId === 'contract-a' ? 'A' : 'B') as never,
        verdict: 'accepted', labels: { confidentiality: 0, integrity: 0 }, expiresAt: Date.now() + 60_000,
      }, 'host' as never)
    }
    snapshot = kernel.ctx.cce.snapshot(agent.session)
    assert.equal(snapshot.contracts['contract-merge']?.status, 'open')
    assert.equal(snapshot.missions['mission-dag']?.status, 'executing')

    kernel.model.enqueue(agent.id, [
      { tool: 'cce_claim', args: { missionId: 'mission-dag', contractId: 'contract-merge', leaseMs: 60_000 } },
      {
        tool: 'cce_publish',
        args: { missionId: 'mission-dag', contractId: 'contract-merge', content: 'A+B', inputs: [sha256('A'), sha256('B')] },
      },
      { tool: 'cce_submit', args: { missionId: 'mission-dag', contractId: 'contract-merge', artifactHash: sha256('A+B') } },
    ])
    await drive(agent, 'Merge the accepted shards.')

    snapshot = kernel.ctx.cce.snapshot(agent.session)
    assert.equal(snapshot.contracts['contract-merge']?.status, 'submitted')
    assert.deepEqual(Object.keys(snapshot.artifacts).sort(), [sha256('A'), sha256('B'), sha256('A+B')].sort())

    await runtime.attest({
      type: 'attestation.issue', id: 'command-attest-merge' as never, at: 0,
      missionId: 'mission-dag' as never, contractId: 'contract-merge' as never,
      artifactHash: sha256('A+B') as never, verdict: 'accepted',
      labels: { confidentiality: 0, integrity: 0 }, expiresAt: Date.now() + 60_000,
    }, 'host' as never)

    snapshot = kernel.ctx.cce.snapshot(agent.session)
    assert.equal(snapshot.contracts['contract-merge']?.status, 'accepted')
    assert.equal(snapshot.missions['mission-dag']?.status, 'settled', 'all Contracts accepted settles the Mission')
  } finally {
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  }
})
