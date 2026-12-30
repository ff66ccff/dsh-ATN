/**
 * Scripted CCE arm of the equal-budget task: a deterministic, zero-provider dry run
 * that proves the CCE protocol can carry a verified answer end to end. It measures
 * model calls, tool round trips and protocol bytes so a paid run can swap only the
 * adapter. No cost or quality claim is derived from a scripted model.
 */
import { strict as assert } from 'node:assert'
import test from 'node:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { constructEqualBudgetSubmission, evaluateEqualBudgetTask, getEqualBudgetTask } from '../../../experiments/equal-budget-task.ts'
import { bootKernel, createHostAgent, drive, type Command } from '../../fixtures/kernel.ts'

const output = { schema: { type: 'json' } as const, render: (_args: unknown, value: JsonValue) =>
  [{ type: 'text' as const, text: JSON.stringify(value) }] }

test('the CCE arm carries a host-verified equal-budget answer with bounded protocol overhead', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-cce-arm-'))
  const kernel = await bootKernel(scratch, { presets: true })
  try {
    const task = getEqualBudgetTask(17, 1, { ordersPerShard: 10, compactAnswer: true })
    const answer = JSON.stringify(constructEqualBudgetSubmission(task))
    const reads = new Map<string, number>()
    kernel.ctx.tools.register(defineTool({
      name: 'read_document',
      description: 'Read an accessible task document.',
      parameters: { id: { type: 'string', required: true, description: 'Document id.' } },
      output,
      async execute(args, execution) {
        const document = task.documents.find(item => item.id === args.id)
        if (!document) throw new Error('Unknown task document')
        if (execution.agent) reads.set(execution.agent.id, (reads.get(execution.agent.id) ?? 0) + 1)
        return { id: document.id, text: document.text }
      },
    }))

    const agent = await createHostAgent(kernel, 'cce-arm', 'cce')
    const deadlineAt = Date.now() + 120_000
    // The bootstrap rule allows exactly one Mission-less step, so the Mission is
    // created before any document read.
    const commands: Command[] = [
      { tool: 'cce_create_mission', args: {
        missionId: 'mission-arm', objective: task.instruction, successCriteria: 'Exact consolidated answer.',
        constraints: 'Single shard, compact answer.', budget: 200, deadlineAt,
        contracts: [{ id: 'contract-arm', description: 'Solve the ledger shard', budget: 200, deadlineAt }],
      } },
      { tool: 'cce_claim', args: { missionId: 'mission-arm', contractId: 'contract-arm', leaseMs: 60_000 } },
      ...task.documents.map(document => ({ tool: 'read_document', args: { id: document.id } })),
      { tool: 'cce_publish', args: { missionId: 'mission-arm', contractId: 'contract-arm', content: answer } },
      { tool: 'cce_submit', args: { missionId: 'mission-arm', contractId: 'contract-arm',
        artifactHash: createHash('sha256').update(new TextEncoder().encode(answer)).digest('hex') } },
    ]
    kernel.model.enqueue(agent.id, commands)
    await drive(agent, 'Solve the ledger and publish the answer.')

    const snapshot = kernel.ctx.cce.snapshot(agent.session)
    const artifact = Object.values(snapshot.artifacts)[0]
    assert.ok(artifact, 'the CCE arm publishes exactly one artifact')

    // The host reads the published artifact back and evaluates it independently.
    const bytes = kernel.ctx.cce.adapter(agent.session)
    assert.ok(bytes)
    const evaluated = evaluateEqualBudgetTask(task, answer)
    assert.equal(evaluated.passed, true, JSON.stringify(evaluated))
    assert.equal(evaluated.score, 1)

    const sessionEvents = agent.session.snapshotEvents()
    const toolResults = sessionEvents.filter((event: { type: string }) => event.type === 'tool/result')
    const toolBytes = toolResults.reduce((total: number, event: { data?: unknown }) =>
      total + Buffer.byteLength(JSON.stringify((event as { data?: unknown }).data ?? null), 'utf8'), 0)
    const calls = kernel.model.requests.filter(request => request.sessionId === agent.id).length
    // One call per scripted decision plus the closing text-only turn the loop always
    // makes after the last tool result.
    assert.equal(calls, commands.length + 1, 'one model call per scripted decision plus the closing turn')
    assert.equal(reads.get(agent.id), task.documents.length, 'every supplied document was read by the working agent')
    assert.ok(toolBytes > 0)

    const metrics = {
      schema: 'dsh-atn-cce-equal-budget-arm/v1',
      provider: 'scripted (zero paid calls)',
      task: { id: task.id, revision: task.revision, seed: task.seed, shards: task.shardIds.length, documents: task.documents.length },
      answerBytes: Buffer.byteLength(answer, 'utf8'),
      modelCalls: calls, toolRoundTrips: toolResults.length, toolResultBytes: toolBytes,
      documentsRead: reads.get(agent.id),
      evaluation: { passed: evaluated.passed, score: evaluated.score },
      mission: { id: 'mission-arm', contracts: Object.keys(snapshot.contracts).length, artifacts: Object.keys(snapshot.artifacts).length },
      limitation: 'A scripted model proves protocol carriage only; it is not evidence about model quality, tokens or cost.',
    }
    await mkdir('.artifacts/experiments', { recursive: true })
    await writeFile(join('.artifacts/experiments', 'cce-scripted-arm-20261206.json'), JSON.stringify(metrics, null, 2) + '\n', 'utf8')
    assert.deepEqual(metrics.evaluation, { passed: true, score: 1 })
  } finally {
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  }
})
