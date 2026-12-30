/** The CCE preset's model-facing fixed cost, pinned so it cannot bloat silently. */
import { strict as assert } from 'node:assert'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bootKernel, createHostAgent } from '../../fixtures/kernel.ts'

test('the CCE preset advertises five tools within a bounded schema budget', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-cce-context-budget-'))
  const kernel = await bootKernel(scratch, { presets: true })
  try {
    const cce = await createHostAgent(kernel, 'cce-context-budget', 'cce')
    const atn = await createHostAgent(kernel, 'atn-context-budget', 'atn')
    const cceTools = (kernel.ctx.tools.getAll(cce) as readonly { name: string }[]).filter(row => row.name.startsWith('cce_'))
    const atnTools = (kernel.ctx.tools.getAll(atn) as readonly { name: string }[]).filter(row => row.name.startsWith('atn_'))

    assert.deepEqual(cceTools.map(row => row.name).sort(), [
      'cce_claim', 'cce_create_mission', 'cce_publish', 'cce_status', 'cce_submit',
    ])
    assert.equal(atnTools.length, 8, 'the ATN preset keeps its eight-tool surface')

    const cceBytes = Buffer.byteLength(JSON.stringify(cceTools))
    const atnBytes = Buffer.byteLength(JSON.stringify(atnTools))
    assert.ok(cceBytes > 1_500, 'the measurement must include real schemas')
    assert.ok(cceBytes <= 3_600, `CCE schema bytes grew to ${cceBytes}; justify or tighten the budget`)
    assert.ok(cceBytes < atnBytes, 'CCE advertises fewer tools and must cost less fixed context than ATN')

    const overlap = cceTools.filter(row => row.name.startsWith('atn_'))
      .concat(atnTools.filter(row => row.name.startsWith('cce_')))
    assert.deepEqual(overlap, [], 'presets must not leak each other\'s tools')
  } finally {
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  }
})
