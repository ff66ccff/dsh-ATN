import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { join } from 'node:path'
import {
  canRunPaired, catalog, chooseRoute, ledger, onePost, probe, scoreCell, scratchProfile, type Runtime,
} from '../../../experiments/mesh/live-v3-flash-experiment.ts'

const provider = 'dsh-opencode-go'
const model = 'hy-4.1-flash'
const route = { provider, model }
const usage = { inputTokens: 50, cacheReadTokens: 40, cacheWriteTokens: 10, outputTokens: 4, totalTokens: 104 }

test('paid catalog ignores Free before even listing models and projects only public fields', async () => {
  const llm = {
    listProviders: () => [{ id: 'dsh-opencode-free' }, { id: provider }, { id: 'unrelated' }],
    listModels: async (id: string) => {
      assert.equal(id, provider)
      return [{ provider, id: model, name: 'Flash', extra: 'omit' },
        { provider, id: 'hy4-flash-free', name: 'Hy4.1 flash Free' }]
    },
    resolveModelInfo: async () => ({ context: { contextWindow: 8192 }, defaultMaxTokens: 1000 }),
  } as unknown as Runtime
  const rows = await catalog(llm)
  assert.deepEqual(rows, [{ providerId: provider, modelId: model, displayName: 'Flash',
    limits: { contextWindow: 8192, defaultMaxTokens: 1000 } }])
})

test('only unambiguous paid HY 4.1 is admissible, even if only Free or paid DeepSeek registers', () => {
  const hy = { providerId: provider, modelId: model, displayName: 'HY 4.1 Flash', limits: {} }
  const alias = { ...hy, modelId: 'hy4-flash', displayName: 'Hy4.1 flash' }
  const denied = [
    { ...hy, providerId: 'dsh-opencode-free' },
    { ...hy, modelId: model + '-free' },
    { ...alias, modelId: 'hy4-flash-free', displayName: 'Hy4.1 flash Free' },
    { ...hy, displayName: 'HY 4.1 Flash Free' },
    { ...hy, modelId: 'deepseek-v4.1-flash' },
    { ...alias, displayName: 'Hy4 flash' },
    { ...hy, modelId: 'hy-4.1-flash-lite' },
  ]
  for (const row of denied) assert.equal(chooseRoute([row]), null)
  assert.deepEqual(chooseRoute([...denied, hy]), route)
  assert.deepEqual(chooseRoute([alias]), { provider, model: alias.modelId })
  assert.equal(chooseRoute([hy, alias]), null)
})

test('direct smoke and paired admission reject forbidden routes before prepareCall', async () => {
  let prepared = 0
  const llm = { async prepareCall() { prepared++; throw Error() } } as unknown as Runtime
  for (const bad of [{ provider: 'dsh-opencode-free', model }, { provider, model: model + '-free' },
    { provider, model: 'deepseek-v4.1-flash' }]) {
    await assert.rejects(probe(llm, bad), /paid-hy-required/)
    assert.equal(canRunPaired({ ...bad, status: 200, posts: 1, blocked: 0, code: null,
      finish: 'stop', sane: true, usage: ledger(usage) } as Awaited<ReturnType<typeof probe>>), false)
  }
  assert.equal(prepared, 0)
})

test('0.4.1 TokenUsage uses disjoint counters, including when cache hits exceed uncached input', () => {
  assert.deepEqual(ledger(usage), { U: 50, H: 40, W: 10, O: 4, totalTokens: 104 })
  assert.deepEqual(ledger({ ...usage, inputTokens: 4, cacheReadTokens: 86 }),
    { U: 4, H: 86, W: 10, O: 4, totalTokens: 104 })
  assert.equal(ledger({ ...usage, inputTokens: 100 }), null)
  assert.equal(ledger(undefined), null)
  assert.equal(ledger({ ...usage, totalTokens: 99 }), null)
  assert.equal(ledger({ ...usage, cacheReadTokens: 99 }), null)
  assert.deepEqual(ledger({ inputTokens: 10, outputTokens: 2, totalTokens: 12 }),
    { U: 10, H: null, W: null, O: 2, totalTokens: 12 })
  assert.equal(ledger({ inputTokens: 10, outputTokens: 2 }), null)
})

const paidEndpoint = 'https://opencode.ai/inference/go/openai/v1/chat/completions'
test('transport refuses Free, redirects and unrelated endpoints before consuming allowance', async () => {
  let sent = 0
  const gate = onePost(async (_, init) => { sent++; assert.equal(init?.redirect, 'error'); return new Response() })
  for (const url of ['https://opencode.ai/inference/openai/v1/chat/completions',
    'https://opencode.ai/inference/go/v1/chat/completions', 'https://fixture.invalid/']) {
    await assert.rejects(gate.fetch(url, { method: 'POST' }))
  }
  assert.equal(sent, 0)
  await gate.fetch(paidEndpoint, { method: 'POST' })
  assert.equal(sent, 1)
})

test('one-shot guard counts only one outbound POST, captures status and blocks automatic replay', async () => {
  let sent = 0
  const gate = onePost(async () => { sent++; return new Response(null, { status: 429 }) })
  await gate.fetch(paidEndpoint, { method: 'POST' })
  await assert.rejects(gate.fetch(paidEndpoint, { method: 'POST' }))
  assert.equal(sent, 1)
  assert.equal(gate.status, 429)
})

test('outside dispatch only paid model metadata is allowed', async () => {
  let calls = 0
  const gate = onePost(async () => { calls++; return new Response(null) }, null)
  await gate.fetch('https://opencode.ai/inference/go/v1/models')
  await assert.rejects(gate.fetch('https://opencode.ai/inference/v1/models'))
  await assert.rejects(gate.fetch(paidEndpoint, { method: 'POST' }))
  assert.equal(calls, 1)
})

test('a late preparation cannot start a stream after the 45 second deadline', async t => {
  const controller = new AbortController()
  let timeout = 0, streams = 0
  t.mock.method(AbortSignal, 'timeout', (ms: number) => { timeout = ms; return controller.signal })
  const llm = { async prepareCall(config: unknown) {
    controller.abort()
    return { config, async *stream() { streams++; yield { type: 'finish', reason: { kind: 'stop' } } } }
  } } as unknown as Runtime
  const result = await probe(llm, route)
  assert.equal(timeout, 45000)
  assert.equal(streams, 0)
  assert.equal(result.code, 'TIMEOUT')
})

test('separate dispatch gates share one allowance and publish only HTTP status', async t => {
  mkdirSync('.artifacts/mesh', { recursive: true })
  const dir = mkdtempSync('.artifacts/mesh/gate-')
  t.after(() => rmSync(dir, { recursive: true }))
  const marker = join(dir, 'probe')
  const send = async () => new Response(null, { status: 200 })
  await onePost(send, marker).fetch(paidEndpoint, { method: 'POST' })
  await assert.rejects(onePost(send, marker).fetch(paidEndpoint, { method: 'POST' }))
  assert.equal(readFileSync(marker, 'utf8'), '200')
})

test('bounded smoke runs once, drops raw failure text and does not retry or change route', async () => {
  let prepared = 0, streams = 0
  const llm = { async prepareCall(config: unknown, signal: AbortSignal) {
    prepared++
    assert.deepEqual(config, { ...route, maxTokens: 64 })
    assert.ok(signal instanceof AbortSignal)
    return { config, async *stream(options: { tools: unknown[] }) {
      streams++
      assert.deepEqual(options.tools, [])
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'FREE_QUOTA', status: 429, message: 'omit' } } }
    } }
  } } as unknown as Runtime
  const result = await probe(llm, route)
  assert.equal(prepared, 1)
  assert.equal(streams, 1)
  assert.equal(result.status, 429)
  assert.equal(result.code, 'FREE_QUOTA')
  assert.equal(result.usage, null)
  assert.equal(result.sane, false)
  assert.equal(canRunPaired(result), false)
  assert.ok(!JSON.stringify(result).includes('omit'))
})

test('a successful stream still needs a verified 200 and exact OK before admission', async () => {
  const llm = { async prepareCall(config: unknown) {
    return { config, async *stream() {
      yield { type: 'text-delta', text: 'OK' }
      yield { type: 'usage', usage }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } }
  } } as unknown as Runtime
  const ok = await probe(llm, route)
  assert.equal(ok.status, null)
  assert.equal(canRunPaired(ok), false)
  assert.deepEqual(ok.usage, ledger(usage))
  const confirmed = { ...ok, status: 200, posts: 1 }
  assert.equal(canRunPaired(confirmed), true)
  assert.equal(canRunPaired({ ...confirmed, usage: null }), false)
  assert.equal(canRunPaired({ ...confirmed, sane: false }), false)
  assert.equal(canRunPaired({ ...confirmed, code: 'FREE_QUOTA' }), false)
  assert.equal(canRunPaired({ ...confirmed, finish: 'error' }), false)
  const capped = { ...confirmed, finish: 'max-tokens',
    usage: ledger({ inputTokens: 26, outputTokens: 64, totalTokens: 90 }) }
  assert.equal(canRunPaired(capped), true)
  assert.equal(canRunPaired({ ...capped, characters: 3 }), false)
  assert.equal(canRunPaired({ ...capped, usage: ledger(usage) }), false)
  assert.equal(canRunPaired({ ...capped, status: null }), false)
})

test('frozen host checks alone score a submitted artifact, and missing usage never lowers the denominator', () => {
  // A two-state parity machine. Each row gives the next state on a zero or a one.
  const checks = ['000', '1101', '11'].map(bits => (table: number[][]) =>
    [...bits].reduce((state, bit) => table[state][Number(bit)], 0) === (bits.split('1').length - 1) % 2)
  const calls = [ledger(usage), ledger({ ...usage, inputTokens: 150, totalTokens: 204 })]
  const score = scoreCell([[0, 1], [1, 0]], checks, calls)!
  assert.equal(score.Y, 3)
  assert.equal(score.totalTokens, 308)
  assert.equal(score.yPerMillion, 3e6 / 308)
  assert.equal(score.hitShare, 80 / 300)
  assert.equal(scoreCell([[0, 0], [0, 0]], checks, calls)?.Y, 2)
  assert.equal(scoreCell([], checks, calls)?.Y, 0)
  assert.equal(scoreCell([], checks, []), null)
  const partial = scoreCell([[0, 1], [1, 0]], checks, [...calls, null])!
  assert.equal(partial.totalTokens, null)
  assert.equal(partial.hitShare, null)
  assert.equal(partial.yPerMillion, null)
})

test('internal Desktop launch refuses an absent home or an arbitrary directory before boot', () => {
  assert.throws(() => scratchProfile(undefined))
  assert.throws(() => scratchProfile(process.cwd()))
})

function temp(t: import('node:test').TestContext) {
  mkdirSync('.artifacts/mesh', { recursive: true })
  const dir = mkdtempSync(resolve('.artifacts/mesh/unit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }))
  return dir
}

test('frozen corpus checks real TypeScript including dependent imports and rejects unsafe or broken outputs', async t => {
  const { tasks, checkFile } = await import('../../../experiments/mesh/live-v3-flash-corpus.ts')
  const dir = temp(t)
  assert.deepEqual(tasks.map(x => x.length), [1, 4, 3, 1])
  const [unit, length] = tasks[2]
  writeFileSync(join(dir, unit.id + '.ts'), 'export function span(s:string){return s.split(":").map(Number)}')
  writeFileSync(join(dir, length.id + '.ts'),
    'import {span} from "./span.ts";export function width(s:string){const [a,b]=span(s);return b-a}')
  assert.deepEqual(checkFile(dir, length), [])
  writeFileSync(join(dir, unit.id + '.ts'), 'export function span(){return [0,0]}')
  assert.ok(checkFile(dir, length).length > 0)
  writeFileSync(join(dir, length.id + '.ts'), 'import process from "node:process"; process.exit(0)')
  assert.ok(checkFile(dir, length).length > 0)
  writeFileSync(join(dir, length.id + '.ts'), 'export const width = (')
  assert.ok(checkFile(dir, length).length > 0)
})

test('offline paired rehearsal enforces history, worker handoff, D4 slices, one targeted repair and real host scores',
  { timeout: 180000 }, async t => {
    const { runPaired } = await import('../../../experiments/mesh/live-v3-flash-paired.ts')
    const dir = temp(t)
    const calls: GenerateOptions[] = []
    const llm = {
      listModels: async () => [{ provider, id: model, name: 'HY 4.1 Flash' }],
      resolveModelInfo: async () => ({}),
      prepareCall: async (config: unknown) => ({ config, async *stream(options: GenerateOptions) {
        calls.push(options)
        const input = options.messages.at(-1)!.content[0]
        if (input.type !== 'text') throw Error('expected text')
        const prompt = JSON.parse(input.text)
        const task = Array.isArray(prompt) ? JSON.parse(prompt[0].text) : prompt
        const text = task.edit.target === 'span'
          ? 'export function span(s:string){return s.split(":").map(Number)}'
          : 'export function bad(){return 0}'
        yield { type: 'block-end', block: { type: 'text', text: JSON.stringify({ ...task.edit, text }) } }
        yield { type: 'usage', usage }
        yield { type: 'finish', reason: { kind: 'stop' } }
      } }),
    } as unknown as Runtime
    const smoke = await probe({ ...llm, prepareCall: async (config: unknown) => ({ config, async *stream() {
      yield { type: 'text-delta', text: 'OK' }
      yield { type: 'usage', usage }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } }) } as unknown as Runtime, route)
    const pass = { ...smoke, status: 200, posts: 1 }
    await assert.rejects(runPaired(llm, smoke, dir), /smoke-required/)
    await assert.rejects(runPaired(llm, { ...pass, model: 'hy4-flash-free' }, dir), /smoke-required/)
    assert.equal(calls.length, 0)
    const result = await runPaired(llm, pass, dir, () => {}, async (ms, run) => {
      assert.equal(ms, 60000)
      return { result: await run(AbortSignal.timeout(ms)), status: 200, posts: 1, blocked: 0, code: null, ms: 1 }
    })
    assert.equal(result.cells.length, 12)
    assert.equal(result.complete, true)
    assert.equal(calls.length, 30)
    assert.ok(calls.every(c => c.maxTokens === 1024 && c.provider === provider && c.model === model))
    const solo = calls.filter(c => !c.system && !c.tools?.length)
    assert.deepEqual(solo.slice(1, 5).map(c => c.messages.length), [1, 3, 5, 7])
    const team = calls.filter(c => c.tools?.length)
    assert.equal(team.length, 10)
    assert.ok(JSON.stringify(team[4].messages).includes('export function bad'))
    const v3 = calls.filter(c => c.system && !c.tools?.length)
    assert.equal(v3.length, 10)
    assert.ok(v3.every(c => c.messages.length === 1))
    assert.ok(!JSON.stringify(v3.slice(1, 5)).includes('export function bad'))
    assert.ok(JSON.stringify(v3[7].messages).includes('export function span'))
    assert.ok(!JSON.stringify(v3[7].messages).includes('export function bad'))
    assert.ok(JSON.stringify(v3[9].messages).includes('failed'))
    for (const row of result.totals) {
      assert.equal(row.Y, 1)
      assert.equal(row.totalTokens, 1040)
      assert.equal(row.calls, 10)
      assert.equal(row.repairs, 1)
      assert.equal(row.failed, 8)
      assert.equal(row.hitShare, 0.4)
    }
  })
