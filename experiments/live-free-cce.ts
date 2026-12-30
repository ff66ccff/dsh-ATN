/**
 * Zero-cost live-model check of the CCE equal-budget arm on a free OpenCode model.
 *
 * It drives the real CCE preset and tools with a real provider, then evaluates the
 * published Artifact with the same oracle the paid gate uses. A free model proves
 * the pipeline works end to end; it is NOT evidence about paid-model cost or about
 * non-inferiority, which need the paired design in spec.md §6.
 *
 * Usage: OPENCODE_API_KEY=... node --import tsx/esm experiments/live-free-cce.ts [--model id] [--seed n] [--shards n]
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import * as OpenCodeGo from 'dsh-opencode-go'
import { bootKernel } from '../tests/fixtures/kernel.ts'
import {
  constructEqualBudgetSubmission, evaluateEqualBudgetTask, getEqualBudgetTask, renderEqualBudgetPrompt,
} from './equal-budget-task.ts'

function option(name: string, fallback: string): string {
  const index = process.argv.indexOf('--' + name)
  return index >= 0 && process.argv[index + 1] !== undefined ? process.argv[index + 1]! : fallback
}

if (!process.env.OPENCODE_API_KEY) {
  throw new Error('OPENCODE_API_KEY is required: this check calls a real provider (zero-priced model, not a paid one)')
}

const model = option('model', 'subq-savant-1.4-free')
const seed = Number(option('seed', '17'))
const shards = Number(option('shards', '1'))
const task = getEqualBudgetTask(seed, shards, { ordersPerShard: 10, compactAnswer: true })
const oracle = JSON.stringify(constructEqualBudgetSubmission(task))
const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-live-cce-'))
const kernel = await bootKernel(scratch, { presets: true })
const output = { schema: { type: 'json' } as const,
  render: (_args: unknown, value: JsonValue) => [{ type: 'text' as const, text: JSON.stringify(value) }] }
const reads: string[] = []
kernel.ctx.tools.register(defineTool({
  name: 'read_document',
  description: 'Read an accessible task document.',
  parameters: { id: { type: 'string', required: true, description: 'Document id.' } },
  output,
  async execute(args: { id: string }) {
    const document = task.documents.find((item) => item.id === args.id)
    if (!document) throw new Error('Unknown task document')
    reads.push(document.id)
    return { id: document.id, text: document.text }
  },
}))
try {
  await kernel.ctx.plugin(OpenCodeGo, { apiKeyEnv: 'OPENCODE_API_KEY', usageDisplay: 'off', streamIdleTimeoutMs: 180_000 })
  const deadlineAt = Date.now() + 20 * 60_000
  const handle = await kernel.ctx.agents.create({
    sessionId: SessionId(`live-cce-${seed}-${shards}`),
    agentOptions: { provider: OpenCodeGo.PROVIDER_ID, model, maxTokens: 8_192 },
    meta: { cwd: scratch, agentPreset: 'cce' },
    setup: async (agentCtx: unknown) => {
      const presets = kernel.ctx.get('agentPresets')
      if (presets === undefined) throw new Error('the kernel booted without a preset registry')
      await presets.mount(agentCtx as Parameters<typeof presets.mount>[0], 'cce')
    },
  })
  const instructions = [
    'Work in CCE mode. Follow this order exactly:',
    '1) call cce_create_mission with missionId="mission-live", budget=60, deadlineAt=' + deadlineAt + ', and one contract {id:"contract-live", description:"solve the ledger", budget:60, deadlineAt:' + deadlineAt + '}; objective/successCriteria/constraints are short strings of your choice.',
    '2) call cce_claim for contract-live with leaseMs=900000.',
    '3) read every document id listed below with read_document, one call each.',
    '4) compute the answer exactly as the task text requires.',
    '5) call cce_publish with contractId="contract-live" and content = the answer JSON string.',
    '6) call cce_submit with contractId="contract-live" and the artifactHash that cce_publish returned.',
    'Do not stop before step 6.',
    '',
    renderEqualBudgetPrompt(task),
    '',
    'Document ids: ' + task.documents.map((document) => document.id).join(', '),
  ].join('\n')
  handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: instructions }], source: { kind: 'user' } }))
  await handle.agent.whenIdle()

  const snapshot = kernel.ctx.cce.snapshot(handle.agent.session)
  const events = handle.agent.session.snapshotEvents() as readonly { type: string; data?: Record<string, unknown> }[]
  const toolCalls = events.filter((event) => event.type === 'tool/call')
    .map((event) => String((event.data as { name?: string }).name))
  const toolErrors = events.filter((event) => event.type === 'tool/result' && (event.data as { isError?: boolean }).isError).length
  const publishArgs = events.filter((event) => event.type === 'tool/call' && (event.data as { name?: string }).name === 'cce_publish')
    .map((event) => (event.data as { arguments?: string }).arguments)
    .filter((value): value is string => typeof value === 'string').at(-1)
  let answer: string | undefined
  if (publishArgs !== undefined) {
    const parsed = JSON.parse(publishArgs) as { content?: unknown }
    if (typeof parsed.content === 'string') answer = parsed.content
  }
  const evaluation = answer === undefined ? null : evaluateEqualBudgetTask(task, answer)
  const result = {
    schema: 'dsh-atn-live-free-cce/v1',
    provider: OpenCodeGo.PROVIDER_ID, model, task: { id: task.id, seed, shards },
    toolCalls, toolErrors, documentsRead: reads.length,
    artifacts: Object.keys(snapshot.artifacts).length,
    missionStatus: snapshot.missions['mission-live']?.status ?? null,
    contractStatus: snapshot.contracts['contract-live']?.status ?? null,
    answerMatchesOracle: answer === oracle,
    evaluation,
    limitation: 'A zero-priced model run proves the pipeline and prompt work end to end; it is not evidence about paid-model cost or non-inferiority.',
  }
  await mkdir('.artifacts/experiments', { recursive: true })
  const path = join('.artifacts/experiments', `live-free-cce-${model}-seed${seed}-shards${shards}.json`)
  await writeFile(path, JSON.stringify(result, null, 2) + '\n', 'utf8')
  console.log(JSON.stringify({ path, ...result }, null, 2))
  await handle.dispose()
  if (evaluation?.passed !== true) process.exitCode = 1
} finally {
  await kernel.ctx.fiber.dispose()
  await rm(scratch, { recursive: true, force: true })
}
