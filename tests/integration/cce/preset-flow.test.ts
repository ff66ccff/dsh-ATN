/** Real CCE preset composition: model tool admission plus the step budget gate. */
import { strict as assert } from 'node:assert'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bootKernel, createHostAgent, drive } from '../../fixtures/kernel.ts'

test('CCE preset creates a Mission through the model tool and budgets the following step', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-cce-preset-flow-'))
  const kernel = await bootKernel(scratch, { presets: true })
  try {
    const agent = await createHostAgent(kernel, 'cce-flow', 'cce')
    const deadlineAt = Date.now() + 60_000
    kernel.model.enqueue(agent.id, [{
      tool: 'cce_create_mission',
      args: {
        missionId: 'mission-preset-flow',
        objective: 'Prove the CCE model entry.',
        successCriteria: 'Mission and budget reservation are durable.',
        constraints: 'Scripted model only.',
        budget: 10,
        deadlineAt,
        contracts: [{
          id: 'contract-preset-flow',
          description: 'Exercise the real preset tool path.',
          budget: 10,
          deadlineAt,
        }],
      },
    }])
    await drive(agent, 'Create the Mission.')
    const snapshot = kernel.ctx.cce.snapshot(agent.session)
    assert.equal(snapshot.missions['mission-preset-flow']?.status, 'open')
    assert.equal(snapshot.contracts['contract-preset-flow']?.status, 'open')
    let reservations = Object.values(snapshot.budget)
    for (let attempt = 0; attempt < 50 && reservations[0]?.state === 'reserved'; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 10))
      reservations = Object.values(kernel.ctx.cce.snapshot(agent.session).budget)
    }
    assert.equal(reservations.length, 1)
    assert.equal(reservations[0]?.state, 'settled')
    assert.equal(reservations[0]?.usage?.amount, 1)
  } finally {
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  }
})
