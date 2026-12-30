import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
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
