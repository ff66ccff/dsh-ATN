/**
 * Zero-cost paired comparison of the `single` and `cce` arms on a free model.
 *
 * Both arms get the same task, model, token cap and tool budget. The runner records
 * per-run pass/fail and then reports the discordant pairs with an exact sign test,
 * because only discordant pairs carry information about a difference.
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
import { signTestPValue } from './sequential-plan.ts'

function option(name: string, fallback: string): string {
  const index = process.argv.indexOf('--' + name)
  return index >= 0 && process.argv[index + 1] !== undefined ? process.argv[index + 1]! : fallback
}

if (!process.env.OPENCODE_API_KEY) throw new Error('OPENCODE_API_KEY is required for the live paired comparison')
const model = option('model', 'subq-savant-1.4-free')
const seeds = option('seeds', '17,29,41').split(',').map((value) => Number(value.trim())).filter(Number.isFinite)
const timeoutMs = Number(option('timeout-ms', '300000'))
type Arm = 'single' | 'cce'
const arms: Arm[] = ['single', 'cce']

interface RunResult {
  seed: number
  arm: Arm
  passed: boolean
  score: number
  toolCalls: string[]
  toolErrors: number
  documentsRead: number
  answerMatchesOracle: boolean
  durationMs: number
  timedOut: boolean
  note?: string
}

async function runArm(seed: number, arm: Arm): Promise<RunResult> {
  const started = Date.now()
  const task = getEqualBudgetTask(seed, 1, { ordersPerShard: 10, compactAnswer: true })
  const oracle = JSON.stringify(constructEqualBudgetSubmission(task))
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-pair-'))
  const kernel = await bootKernel(scratch, { presets: true })
  const output = { schema: { type: 'json' } as const,
    render: (_args: unknown, value: JsonValue) => [{ type: 'text' as const, text: JSON.stringify(value) }] }
  const reads: string[] = []
  let submitted: string | undefined
  kernel.ctx.tools.register(defineTool({
    name: 'read_document', description: 'Read an accessible task document.',
    parameters: { id: { type: 'string', required: true, description: 'Document id.' } }, output,
    async execute(args: { id: string }) {
      const document = task.documents.find((item) => item.id === args.id)
      if (!document) throw new Error('Unknown task document')
      reads.push(document.id)
      return { id: document.id, text: document.text }
    },
  }))
  if (arm === 'single') {
    kernel.ctx.tools.register(defineTool({
      name: 'submit_answer', description: 'Submit the final answer JSON string.',
      parameters: { answer: { type: 'string', required: true, description: 'Answer JSON string.' } }, output,
      async execute(args: { answer: string }) { submitted = args.answer; return { accepted: true } },
    }))
  }
  let timedOut = false
  let note: string | undefined
  const timer = new Promise<void>((resolve) => { setTimeout(() => { timedOut = true; resolve() }, timeoutMs) })
  try {
    await kernel.ctx.plugin(OpenCodeGo, { apiKeyEnv: 'OPENCODE_API_KEY', usageDisplay: 'off', streamIdleTimeoutMs: 180_000 })
    const deadlineAt = Date.now() + 15 * 60_000
    const preset = arm === 'cce' ? 'cce' : 'standard'
    const handle = await kernel.ctx.agents.create({
      sessionId: SessionId(`pair-${arm}-${seed}`),
      agentOptions: { provider: OpenCodeGo.PROVIDER_ID, model, maxTokens: 4_096 },
      meta: { cwd: scratch, agentPreset: preset },
      setup: async (agentCtx: unknown) => {
        const presets = kernel.ctx.get('agentPresets')
        if (presets === undefined) throw new Error('the kernel booted without a preset registry')
        await presets.mount(agentCtx as Parameters<typeof presets.mount>[0], preset)
      },
    })
    const instructions = arm === 'cce'
      ? [
        'Work in CCE mode. Follow this order exactly:',
        '1) cce_create_mission: missionId="mission-live", budget=60, deadlineAt=' + deadlineAt + ', one contract {id:"contract-live", description:"solve the ledger", budget:60, deadlineAt:' + deadlineAt + '}.',
        '2) cce_claim contract-live, leaseMs=900000.',
        '3) read every document id below with read_document, one call each.',
        '4) compute the answer exactly as the task text requires.',
        '5) cce_publish contractId="contract-live", content = the answer JSON string.',
        '6) cce_submit contractId="contract-live" with the artifactHash cce_publish returned.',
        'Do not stop before step 6.',
      ].join('\n')
      : [
        'Read every document id below with read_document, one call each, then compute the answer exactly as the task text requires.',
        'Finish by calling submit_answer with answer = the answer JSON string. Do not stop before you submit.',
      ].join('\n')
    const prompt = [instructions, '', renderEqualBudgetPrompt(task), '',
      'Document ids: ' + task.documents.map((document) => document.id).join(', ')].join('\n')
    const drive = (async () => {
      handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: prompt }], source: { kind: 'user' } }))
      await handle.agent.whenIdle()
    })()
    await Promise.race([drive, timer])
    const events = handle.agent.session.snapshotEvents() as readonly { type: string; data?: Record<string, unknown> }[]
    const toolCalls = events.filter((event) => event.type === 'tool/call').map((event) => String((event.data as { name?: string }).name))
    const toolErrors = events.filter((event) => event.type === 'tool/result' && (event.data as { isError?: boolean }).isError).length
    let answer = submitted
    if (arm === 'cce') {
      const publishArgs = events.filter((event) => event.type === 'tool/call' && (event.data as { name?: string }).name === 'cce_publish')
        .map((event) => (event.data as { arguments?: string }).arguments)
        .filter((value): value is string => typeof value === 'string').at(-1)
      if (publishArgs !== undefined) {
        try {
          const parsed = JSON.parse(publishArgs) as { content?: unknown }
          if (typeof parsed.content === 'string') answer = parsed.content
        } catch { note = 'publish-arguments-unparseable' }
      }
    }
    const evaluation = answer === undefined ? null : evaluateEqualBudgetTask(task, answer)
    await handle.dispose()
    return { seed, arm, passed: evaluation?.passed === true, score: evaluation?.score ?? 0, toolCalls, toolErrors,
      documentsRead: reads.length, answerMatchesOracle: answer === oracle, durationMs: Date.now() - started, timedOut, note }
  } finally {
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  }
}

const results: RunResult[] = []
for (const seed of seeds) {
  const settled = await Promise.allSettled(arms.map((arm) => runArm(seed, arm)))
  settled.forEach((outcome, index) => {
    const arm = arms[index]!
    if (outcome.status === 'fulfilled') results.push(outcome.value)
    else results.push({ seed, arm, passed: false, score: 0, toolCalls: [], toolErrors: 0, documentsRead: 0,
      answerMatchesOracle: false, durationMs: 0, timedOut: false, note: 'run-error: ' + String(outcome.reason).slice(0, 200) })
  })
  const row = results.filter((result) => result.seed === seed).map((result) => `${result.arm}=${result.passed ? 'pass' : 'fail'}`).join(' ')
  console.log(`seed ${seed}: ${row}`)
}

const paired = seeds.map((seed) => ({
  seed,
  single: results.find((result) => result.seed === seed && result.arm === 'single')?.passed === true,
  cce: results.find((result) => result.seed === seed && result.arm === 'cce')?.passed === true,
}))
const cceOnly = paired.filter((row) => row.cce && !row.single).length
const singleOnly = paired.filter((row) => row.single && !row.cce).length
const discordant = cceOnly + singleOnly
const pValue = discordant === 0 ? 1 : signTestPValue(cceOnly, singleOnly)
const summary = {
  schema: 'dsh-atn-live-paired-free/v1', model, seeds, arms,
  passes: { single: paired.filter((row) => row.single).length, cce: paired.filter((row) => row.cce).length },
  discordant: { cceOnly, singleOnly }, signTestPValue: Number(pValue.toFixed(6)),
  results,
  limitation: 'One zero-priced model, one shard per seed: a difference here is a property of this model and fixture, not of paid models. Non-inferiority still requires the pre-registered three-arm paid design.',
}
await mkdir('.artifacts/experiments', { recursive: true })
const path = join('.artifacts/experiments', `live-paired-free-${model}-${Date.now()}.json`)
await writeFile(path, JSON.stringify(summary, null, 2) + '\n', 'utf8')
console.log(JSON.stringify({ path, ...summary }, null, 2))
