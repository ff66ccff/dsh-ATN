import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { runLive } from '../../../experiments/mesh/live-runner.ts'
import { fixture } from './cases.ts'
import { makePlan } from './subject.ts'
import {
  FLASH_ROUTE, runFlashCompare, type FlashCompareClient, type FlashCompareOptions,
} from '../../../experiments/mesh/flash-compare-runner.ts'

const text = 'private-flash-content'
const call = { id: 'root', kind: 'main' as const, prompt: text }
const bounds = { maxInputTokens: 7, maxOutputTokens: 5 }
const dshUsage = {
  input_tokens: 3,
  cached_input_tokens: 1,
  cache_write_input_tokens: 1,
  output_tokens: 2,
  reasoning_output_tokens: 1,
}

function setup(t: TestContext, limits = {}): FlashCompareOptions {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-flash-compare-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const base = fixture(1, ['serial'])
  const manifest = {
    ...base, phase: 'pilot', version: 2, maxMicroUsdPerToken: null,
    counterexampleInjection: { mode: 'external-time', atMs: 60_000 },
    questions: base.questions.map(q => ({ ...q, clusterId: q.id })),
    limits: { ...base.limits, ...limits },
  }
  const client: FlashCompareClient = {
    routeId: FLASH_ROUTE.id,
    quote: () => bounds,
    send: async () => ({ status: 'ok', text, usage: dshUsage }),
  }
  return {
    manifest, registeredSha256: makePlan(manifest).sha256,
    journalPath: join(dir, 'attempts.jsonl'), mode: 'create',
    client, waiver: 'unpriced-unlimited', concurrency: 1,
    runCell: async host => (await host.request(call)) === text ? 'success' : 'failure',
  }
}

test('uses the explicit DeepSeek Flash route and rejects a route-mismatched client', async t => {
  const input = setup(t)
  const requests: string[] = []
  const result = await runFlashCompare({
    ...input, client: {
      ...input.client, send: async request => {
        requests.push(request.model)
        return { status: 'ok', text, usage: dshUsage }
      },
    },
  })
  assert.equal(result.reason, 'complete')
  assert.ok(requests.length > 0 && requests.every(route => route === FLASH_ROUTE.id))
  await assert.rejects(runFlashCompare({
    ...input, journalPath: input.journalPath + '-mismatch',
    client: { ...input.client, routeId: 'ccs-pirte-copy/gpt-6.3-astra' },
  }), /route/)
})

test('maps DSH provider usage fields and rejects missing, negative or overflowing usage', async t => {
  const input = setup(t)
  const result = await runFlashCompare(input)
  assert.ok(result.rows.every(row => row.outcome === 'success' && row.usage.tokens === 5 &&
    row.costMicroUsd === null))
  const journal = readFileSync(input.journalPath, 'utf8')
  assert.match(journal, /"cacheReadTokens":1/)
  for (const usage of [
    undefined,
    { ...dshUsage, input_tokens: -1 },
    { ...dshUsage, output_tokens: Number.MAX_SAFE_INTEGER + 1 },
    { ...dshUsage, cached_input_tokens: 4, cache_write_input_tokens: 2 },
    { ...dshUsage, reasoning_output_tokens: 3 },
  ]) {
    const bad = setup(t)
    let sent = 0
    const result = await runFlashCompare({
      ...bad, client: { ...bad.client, send: async () => {
        sent++
        return { status: 'ok', text, usage }
      } },
    })
    assert.equal(sent, 1)
    assert.ok(result.rows.every(row => row.outcome === 'missing' && row.costMicroUsd === null))
    assert.equal(result.reason, 'unknown-usage')
  }
})

test('keeps the shared physical peak at eight and computes cost only from injected pricing', async t => {
  const input = setup(t)
  let active = 0, peak = 0
  const result = await runFlashCompare({
    ...input, concurrency: 8,
    price: usage => usage.inputTokens * 2 + usage.outputTokens * 3,
    client: {
      ...input.client, async send() {
        peak = Math.max(peak, ++active)
        await delay(3)
        active--
        return { status: 'ok', text, usage: dshUsage }
      },
    },
  })
  assert.equal(peak, 8)
  assert.ok(result.rows.every(row => row.outcome === 'success' && row.costMicroUsd === null))
  assert.equal(result.spentMicroUsd, null)
})

test('cancels and times out without late success, then resumes without resending a durable attempt', async t => {
  const input = setup(t, { elapsedMs: 60 })
  let sent = 0
  const timed = await runFlashCompare({
    ...input,
    client: {
      ...input.client, async send({ signal }) {
        sent++
        await delay(150)
        signal.throwIfAborted()
        return { status: 'ok', text, usage: dshUsage }
      },
    },
  })
  assert.equal(timed.rows[0].outcome, 'timeout')
  assert.equal(sent, 1)

  const restored = await runFlashCompare({ ...input, mode: 'resume', client: {
    ...input.client, send: async () => { sent++; throw new Error('duplicate send') },
  } })
  assert.equal(restored.reason, 'unknown-usage')
  assert.equal(restored.rows[0].outcome, 'missing')
  assert.equal(sent, 1)

  const controller = new AbortController()
  const cancelled = await runFlashCompare({
    ...setup(t), signal: controller.signal,
    runCell: async host => {
      const result = host.request(call)
      controller.abort()
      await result.catch(() => undefined)
      return 'success'
    },
  })
  assert.equal(cancelled.reason, 'cancelled')
})

test('preserves Astra v1 journal fields and zero-usage failed replies', async t => {
  const input = setup(t)
  const options = {
    ...input, price: undefined, client: { quote: () => bounds, send: async () => ({
      status: 'failed' as const, text: '', usage: { inputTokens: 0, outputTokens: 0 },
    }) },
  }
  const result = await runLive(options)
  assert.equal(result.reason, 'complete')
  const frames = readFileSync(input.journalPath, 'utf8').trim().split('\n').map(line => JSON.parse(line).data)
  assert.deepEqual(frames[0], {
    version: 1, planSha256: input.registeredSha256, model: 'ccs-pirte-copy/gpt-6.3-astra', reasoning: 'max',
    waiver: 'unpriced-unlimited', priorCostMicroUsd: null, maxCellCostMicroUsd: null, concurrency: 1,
  })
  assert.deepEqual(Object.keys(frames.find(e => e.type === 'settle')),
    ['type', 'index', 'key', 'status', 'inputTokens', 'outputTokens', 'costMicroUsd'])
  assert.deepEqual((await runLive({ ...options, mode: 'resume' })).rows, result.rows)
  await assert.rejects(runFlashCompare({ ...input, mode: 'resume' }), /journal/)
})

test('priced Flash applies external fees once, preserving metering on a pricing failure', async t => {
  const input = setup(t)
  const manifest = { ...(input.manifest as object), maxMicroUsdPerToken: 5 }
  let prices = 0, sends = 0
  const paid = {
    ...input, manifest, registeredSha256: makePlan(manifest).sha256, waiver: undefined,
    maxCellCostMicroUsd: 30,
    client: { ...input.client, quote: () => ({ ...bounds, maxCostMicroUsd: 25 }),
      send: async () => {
        sends++
        return { status: 'ok' as const, text, usage: dshUsage, costMicroUsd: 1 }
      } },
    price: (usage, request) => {
      assert.equal(request.model, FLASH_ROUTE.id)
      assert.equal(usage.cacheReadTokens, 1)
      prices++
      return usage.inputTokens * 2 + usage.outputTokens * 3
    },
  } satisfies FlashCompareOptions
  const result = await runFlashCompare(paid)
  assert.equal(result.spentMicroUsd, 24 * 12)
  assert.ok(result.rows.every(r => r.costMicroUsd === 12 && r.outcome === 'success'))
  const resumed = await runFlashCompare({ ...paid, mode: 'resume' })
  assert.deepEqual(resumed.rows, result.rows)
  assert.equal(prices, 24)
  assert.equal(sends, 24)
  const invalid = await runFlashCompare({ ...paid, journalPath: input.journalPath + '-broken',
    price() { throw new Error('private-price') } })
  assert.equal(invalid.reason, 'unknown-usage')
  assert.equal(invalid.heldMicroUsd, 25)
  assert.equal(invalid.rows[0].usage.tokens, 5)
  assert.equal(invalid.rows[0].costMicroUsd, null)
  assert.equal(sends, 25)
})

test('rejects inconsistent snake_case totals, mixed forms and contradictory breakdowns', async t => {
  for (const usage of [
    { ...dshUsage, total_tokens: 6 },
    { ...dshUsage, inputTokens: 2, outputTokens: 3 },
    { ...dshUsage, input_tokens_details: { cached_tokens: 2 } },
    { ...dshUsage, output_tokens_details: { reasoning_tokens: 2 } },
  ]) {
    const input = setup(t)
    const result = await runFlashCompare({ ...input, client: { ...input.client,
      send: async () => ({ status: 'ok', text, usage }) } })
    assert.equal(result.reason, 'unknown-usage')
    assert.equal(result.rows[0].outcome, 'missing')
  }
})
