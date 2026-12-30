import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  canRunPaired, catalog, chooseRoute, ledger, onePost, probe, scoreCell, scratchProfile, type Runtime,
} from '../../../experiments/mesh/live-v3-flash-experiment.ts'

const provider = 'dsh-opencode-go'
const model = 'deepseek-v4.1-flash'
const route = { provider, model }
const usage = { inputTokens: 50, cacheReadTokens: 40, cacheWriteTokens: 10, outputTokens: 4, totalTokens: 104 }

test('catalog projects only public fields, no preparation, exact Go before free and HY before DeepSeek', async () => {
  const llm = {
    listProviders: () => [{ id: provider }, { id: 'unrelated' }],
    listModels: async (id: string) => {
      assert.equal(id, provider)
      return [{ provider, id: model, name: 'Flash', extra: 'omit' }]
    },
    resolveModelInfo: async () => ({ context: { contextWindow: 8192 }, defaultMaxTokens: 1000 }),
  } as unknown as Runtime
  const rows = await catalog(llm)
  assert.deepEqual(rows, [{ providerId: provider, modelId: model, displayName: 'Flash',
    limits: { contextWindow: 8192, defaultMaxTokens: 1000 } }])
  const free = { ...rows[0], providerId: 'dsh-opencode-free', modelId: model + '-free' }
  const hy = { ...rows[0], modelId: 'hy-4.1-flash' }
  assert.deepEqual(chooseRoute([free, ...rows]), route)
  assert.deepEqual(chooseRoute([...rows, hy]), { provider, model: hy.modelId })
  const alias = { ...free, modelId: 'hy4-flash-free', displayName: 'Hy4.1 flash Free' }
  assert.deepEqual(chooseRoute([free, alias]), { provider: alias.providerId, model: alias.modelId })
  assert.equal(chooseRoute([{ ...alias, displayName: 'Hy4 flash Free' }]), null)
  assert.equal(chooseRoute([{ ...hy, modelId: 'hy-4.1-flash-lite' }]), null)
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

test('one-shot guard counts only one outbound POST, captures status and blocks automatic replay', async () => {
  let sent = 0
  const gate = onePost(async () => { sent++; return new Response(null, { status: 429 }) })
  await gate.fetch('https://fixture.invalid/', { method: 'POST' })
  await assert.rejects(gate.fetch('https://fixture.invalid/', { method: 'POST' }))
  assert.equal(sent, 1)
  assert.equal(gate.status, 429)
})

test('a Free worker outside dispatch may fetch metadata but cannot POST', async () => {
  let calls = 0
  const gate = onePost(async () => { calls++; return new Response(null) }, null)
  await gate.fetch('https://fixture.invalid/')
  await assert.rejects(gate.fetch('https://fixture.invalid/', { method: 'POST' }))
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

test('separate Free workers share one dispatch allowance and publish only HTTP status', async t => {
  mkdirSync('.artifacts/mesh', { recursive: true })
  const dir = mkdtempSync('.artifacts/mesh/gate-')
  t.after(() => rmSync(dir, { recursive: true }))
  const marker = join(dir, 'probe')
  const send = async () => new Response(null, { status: 200 })
  await onePost(send, marker).fetch('https://fixture.invalid/', { method: 'POST' })
  await assert.rejects(onePost(send, marker).fetch('https://fixture.invalid/', { method: 'POST' }))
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
