import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { runLive, type LiveOptions, type ModelClient } from '../../../experiments/mesh/live-runner.ts'
import { fixture } from './cases.ts'
import { analyze, makePlan } from './subject.ts'

const sentinel = 'private-content-never-log'
const call = { id: 'root', kind: 'main', prompt: sentinel } as const
const bound = { maxInputTokens: 7, maxOutputTokens: 5, maxCostMicroUsd: 25 }
const reply = {
  status: 'ok', text: sentinel, usage: { inputTokens: 3, outputTokens: 2 }, costMicroUsd: 11,
} as const
const fake: ModelClient = { quote: () => bound, send: async () => reply }

function setup(t: TestContext, limits = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-fake-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const base = fixture(1, ['serial'])
  const manifest = {
    ...base, phase: 'pilot', version: 2,
    counterexampleInjection: { mode: 'external-time', atMs: 60_000 },
    questions: base.questions.map(q => ({ ...q, clusterId: q.id })),
    limits: { ...base.limits, ...limits },
  }
  return {
    manifest, registeredSha256: makePlan(manifest).sha256,
    mode: 'create' as const, journalPath: join(dir, 'attempts.jsonl'),
    client: fake, maxCellCostMicroUsd: 1_000_000, concurrency: 1,
    runCell: async host => (await host.request(call)) === sentinel ? 'success' : 'failure',
  } satisfies LiveOptions
}

function log(path: string) {
  return readFileSync(path, 'utf8')
}

test('physical permits cover parallel trees and queued siblings, with ordered v2 rows', async t => {
  const input = setup(t, { concurrency: 2 })
  let active = 0, peak = 0, sent = 0
  const result = await runLive({
    ...input, concurrency: 8,
    client: { ...fake, async send() {
      sent++
      peak = Math.max(peak, ++active)
      await delay(3)
      active--
      return reply
    } },
    async runCell(host) {
      host.spawn(2)
      host.read(41)
      await Promise.all((['main', 'title', 'auxiliary'] as const).map(kind =>
        host.request({ ...call, kind, id: kind })))
      return 'success'
    },
  })
  const plan = makePlan(input.manifest)
  assert.equal(peak, 8)
  assert.equal(active, 0)
  assert.equal(sent, 72)
  assert.deepEqual(result.rows.map(r => [r.questionId, r.seed, r.arm]),
    plan.blocks.flatMap(b => b.order.map(a => [b.questionId, b.seed, a])))
  for (const row of result.rows) {
    assert.equal(row.outcome, 'success')
    assert.ok(row.usage.concurrency > 0 && row.usage.concurrency <= 2)
    assert.deepEqual(row.usage, { ...row.usage, requests: 3, tokens: 15, readBytes: 41, spawns: 2 })
    assert.equal(row.costMicroUsd, 33)
  }
  assert.equal(result.spentMicroUsd, 792)
  assert.equal(result.heldMicroUsd, 0)
  const report = analyze(input.manifest, plan.sha256, result.rows)
  assert.equal(report.byArm.M.totalCostMicroUsd, 99)
  assert.equal(report.reason, 'unverified-gates')
  await assert.rejects(runLive({ ...setup(t), concurrency: 9 }), /invalid/)
})

test('one metered retry shares an idempotency key, concurrent duplicates coalesce and results commit once', async t => {
  const input = setup(t, { tokens: 17, requests: 2 })
  const sent: Parameters<ModelClient['send']>[0][] = []
  const options: LiveOptions = {
    ...input, maxCellCostMicroUsd: 36,
    client: { ...fake, async send(request) {
      sent.push(request)
      if (request.attempt === 1) return { ...reply, status: 'retryable' }
      return reply
    } },
    async runCell(host) {
      const pair = await Promise.all([host.request(call), host.request({ ...call })])
      return pair.every(value => value === sentinel) ? 'success' : 'failure'
    },
  }
  const first = await runLive(options)
  assert.ok(first.rows.every(row => row.outcome === 'success' && row.usage.requests === 2 &&
    row.usage.tokens === 10 && row.costMicroUsd === 22))
  assert.equal(sent.length, 48)
  assert.equal(new Set(sent.map(req => req.idempotencyKey)).size, 24)
  for (let i = 0; i < sent.length; i += 2) {
    assert.equal(sent[i].idempotencyKey, sent[i + 1].idempotencyKey)
    assert.deepEqual(sent.slice(i, i + 2).map(req => req.attempt), [1, 2])
    assert.equal(sent[i].model, 'ccs-pirte-copy/gpt-6.3-astra')
    assert.equal(sent[i].reasoning, 'max')
    assert.equal(sent[i].maxOutputTokens, 5)
  }
  const before = log(input.journalPath)
  assert.ok(!before.includes(sentinel) && !JSON.stringify(first).includes(sentinel))
  const again = await runLive({ ...options, mode: 'resume' })
  assert.equal(sent.length, 48)
  assert.deepEqual(again.rows, first.rows)
  assert.equal(log(input.journalPath), before)
  assert.equal(again.spentMicroUsd, 528)
})

test('retry exhaustion and a changed logical request cannot be scored successful', async t => {
  const retries = await runLive({
    ...setup(t), client: { ...fake, send: async () => ({ ...reply, status: 'retryable' }) },
  })
  assert.ok(retries.rows.every(r => r.outcome === 'failure' && r.usage.requests === 2 && r.costMicroUsd === 22))
  const conflict = await runLive({
    ...setup(t), async runCell(host) {
      await host.request(call)
      await host.request({ ...call, prompt: 'different' }).catch(() => {})
      return 'success'
    },
  })
  assert.ok(conflict.rows.every(r => r.outcome === 'failure' && r.usage.requests === 1))
})

test('each physical dispatch reserves against remaining requests, tokens and money before retry', async t => {
  for (const [requests, tokens, money] of [[1, 17, 36], [2, 16, 36], [2, 17, 35]]) {
    const result = await runLive({
      ...setup(t, { requests, tokens }), maxCellCostMicroUsd: money,
      client: { ...fake, send: async () => ({ ...reply, status: 'retryable' }) },
    })
    assert.ok(result.rows.every(r => r.outcome === 'over-budget' &&
      r.usage.requests === 1 && r.usage.tokens === 5 && r.costMicroUsd === 11))
  }
})

test('warning includes held cost, fires once, and confirmed savings become available', async t => {
  const warnings: number[] = []
  const result = await runLive({
    ...setup(t), priorCostMicroUsd: 23_999_975, onWarning: n => warnings.push(n),
    client: { ...fake, send: async () => ({ ...reply, costMicroUsd: 1 }) },
  })
  assert.deepEqual(warnings, [24_000_000])
  assert.equal(result.spentMicroUsd, 23_999_999)
  assert.equal(result.heldMicroUsd, 0)
  assert.equal(result.reason, 'complete')
})

test('strict $30 barrier includes all outstanding reservations, even across concurrent trees', async t => {
  let sent = 0
  const result = await runLive({
    ...setup(t), concurrency: 8, priorCostMicroUsd: 29_999_950,
    client: { ...fake, async send() { sent++; await delay(5); return reply } },
  })
  assert.equal(sent, 1)
  assert.equal(result.reason, 'hard-stop')
  assert.ok(result.spentMicroUsd + result.heldMicroUsd < 30_000_000)
  assert.ok(result.rows.some(r => r.outcome === 'missing'))
  const stopped = await runLive({ ...setup(t), priorCostMicroUsd: 30_000_000 })
  assert.equal(stopped.reason, 'hard-stop')
  assert.ok(stopped.rows.every(r => r.usage.requests === 0))
})

test('missing, unsafe or unconfirmed price blocks before transport', async t => {
  for (const price of [null, NaN, -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    let sent = 0
    const result = await runLive({
      ...setup(t), client: {
        quote: () => ({ ...bound, maxCostMicroUsd: price }),
        async send() { sent++; return reply },
      },
    })
    assert.equal(result.reason, 'unknown-price')
    assert.equal(sent, 0)
    assert.ok(result.rows.every(r => r.outcome === 'missing'))
  }
})

test('ambiguous charges retain their bound, redact errors, stop dispatch and survive resume', async t => {
  for (const send of [
    async () => ({ ...reply, usage: undefined }),
    async () => ({ ...reply, costMicroUsd: null }),
    async () => ({ ...reply, costMicroUsd: 0.1 }),
    async () => ({ ...reply, usage: { inputTokens: -1, outputTokens: 2 } }),
    async () => { throw new Error(sentinel) },
  ]) {
    let sent = 0
    const input = setup(t)
    const client = { ...fake, async send() { sent++; return send() } }
    const result = await runLive({ ...input, client })
    assert.equal(result.reason, 'unknown-usage')
    assert.equal(result.heldMicroUsd, 25)
    assert.equal(result.rows[0].costMicroUsd, null)
    assert.equal(result.rows[0].usage.requests, 1)
    assert.ok(result.rows.every(r => r.outcome === 'missing'))
    assert.ok(!JSON.stringify(result).includes(sentinel) && !log(input.journalPath).includes(sentinel))
    const restored = await runLive({ ...input, client, mode: 'resume' })
    assert.equal(restored.heldMicroUsd, 25)
    assert.equal(sent, 1)
  }
})

test('provider bound breach preserves measured cost and tokens and halts future cells', async t => {
  const result = await runLive({
    ...setup(t), client: { ...fake, send: async () => ({
      ...reply, usage: { inputTokens: 8, outputTokens: 6 }, costMicroUsd: 26,
    }) },
  })
  assert.equal(result.reason, 'bound-exceeded')
  assert.equal(result.rows[0].outcome, 'over-budget')
  assert.equal(result.rows[0].usage.tokens, 14)
  assert.equal(result.spentMicroUsd, 26)
  assert.equal(result.rows[0].costMicroUsd, 26)
  assert.ok(result.rows.slice(1).every(r => r.outcome === 'missing'))
})

test('a shared deadline aborts the active client, removes waiting calls and rejects late success', async t => {
  let sent = 0, cancelled = 0
  const input = setup(t, { elapsedMs: 60, concurrency: 1 })
  const result = await runLive({
    ...input,
    client: { ...fake, async send({ signal }) {
      sent++
      signal.addEventListener('abort', () => cancelled++, { once: true })
      await delay(180)
      return reply
    } },
    async runCell(host) {
      await Promise.all([host.request(call), host.request({ ...call, id: 'sibling' })])
      return 'success'
    },
  })
  assert.equal(sent, 1)
  assert.equal(cancelled, 1)
  assert.equal(result.rows[0].outcome, 'timeout')
  assert.equal(result.rows[0].usage.elapsedMs, 60)
  assert.equal(result.heldMicroUsd, 25)
  const before = log(input.journalPath)
  await delay(200)
  assert.equal(log(input.journalPath), before)
})

test('external cancellation stops queued cells and an uncooperative driver cannot keep a tree alive', async t => {
  const abort = new AbortController()
  const input = setup(t)
  let started = 0
  const result = await runLive({
    ...input, signal: abort.signal,
    async runCell(host) {
      started++
      await host.request(call)
      abort.abort(sentinel)
      return new Promise(() => {})
    },
  })
  assert.equal(started, 1)
  assert.equal(result.reason, 'cancelled')
  assert.ok(result.rows.every(r => r.outcome === 'missing'))
  assert.equal(result.rows[0].costMicroUsd, 11)
  assert.equal(result.spentMicroUsd, 11)
  assert.ok(!log(input.journalPath).includes(sentinel))
  const resumed = await runLive({ ...input, mode: 'resume' })
  assert.equal(resumed.rows[0].outcome, 'missing')
  assert.ok(resumed.rows.slice(1).every(r => r.outcome === 'success'))
  assert.equal(resumed.spentMicroUsd, 264)
})

test('a process lost after durable reserve cannot replay an ambiguous dispatch', async t => {
  const input = setup(t)
  let prefix = ''
  await runLive({ ...input, client: { ...fake, async send() {
    if (!prefix) prefix = log(input.journalPath)
    return reply
  } } })
  const crash = setup(t)
  writeFileSync(crash.journalPath, prefix)
  let sent = 0
  const restored = await runLive({
    ...crash, mode: 'resume',
    client: { ...fake, async send() { sent++; return reply } },
  })
  assert.equal(sent, 0)
  assert.equal(restored.reason, 'unknown-usage')
  assert.equal(restored.heldMicroUsd, 25)
  assert.equal(restored.rows[0].outcome, 'missing')
  assert.equal(restored.rows[0].costMicroUsd, null)
  assert.ok(log(crash.journalPath).startsWith(prefix))
})

test('settled but ungraded cells stay missing, with no repeated charges or duplicate rows', async t => {
  const input = setup(t)
  let prefix = ''
  await runLive({
    ...input, async runCell(host) {
      await host.request(call)
      if (!prefix) prefix = log(input.journalPath)
      return 'success'
    },
  })
  const crash = setup(t)
  writeFileSync(crash.journalPath, prefix)
  let sent = 0
  const result = await runLive({
    ...crash, mode: 'resume',
    client: { ...fake, async send() { sent++; return reply } },
  })
  assert.equal(sent, 23)
  assert.equal(result.rows.length, 24)
  assert.equal(result.rows[0].outcome, 'missing')
  assert.equal(result.rows[0].costMicroUsd, 11)
  assert.equal(result.spentMicroUsd, 264)
  assert.ok(log(crash.journalPath).startsWith(prefix))
  const stats = analyze(input.manifest, input.registeredSha256, result.rows)
  assert.equal(stats.byArm[result.rows[0].arm].missing, 1)
})

test('reject concurrent writers, changed budget, corrupt or torn recovery without leaking raw lines', async t => {
  const input = setup(t)
  let second: Promise<unknown> | undefined
  await runLive({ ...input, client: { ...fake, async send() {
    second ??= assert.rejects(runLive({ ...input, mode: 'resume' }), /journal/)
    return reply
  } } })
  await second
  const resume = { ...input, mode: 'resume' as const }
  await assert.rejects(runLive(input), /journal/)
  await assert.rejects(runLive({ ...resume, priorCostMicroUsd: 1 }), /journal/)
  const original = log(input.journalPath)
  const lines = original.split('\n')
  for (const bytes of [original + sentinel, original + sentinel + '\n', lines.toSpliced(2, 1).join('\n')]) {
    const bad = setup(t)
    writeFileSync(bad.journalPath, bytes)
    await assert.rejects(runLive({ ...resume, journalPath: bad.journalPath }),
      error => /journal/.test(String(error)) && !String(error).includes(sentinel))
    assert.equal(log(bad.journalPath), bytes)
  }
})

test('a warning-time cancellation releases the unsent hold without claiming physical usage', async t => {
  const abort = new AbortController()
  let sent = 0
  const input = setup(t)
  const result = await runLive({
    ...input, signal: abort.signal, priorCostMicroUsd: 23_999_975,
    onWarning() { abort.abort() },
    client: { ...fake, async send() { sent++; return reply } },
  })
  assert.equal(sent, 0)
  assert.equal(result.heldMicroUsd, 0)
  assert.equal(result.spentMicroUsd, 23_999_975)
  assert.equal(result.rows[0].usage.requests, 0)
  assert.equal(result.rows[0].usage.concurrency, 0)
})

test('unpriced plans and unknown prior spend cannot be treated as paid-up', async t => {
  const input = setup(t)
  const manifest = { ...input.manifest, maxMicroUsdPerToken: null }
  let sent = 0
  const client = { ...fake, async send() { sent++; return reply } }
  const result = await runLive({ ...input, manifest, registeredSha256: makePlan(manifest).sha256, client })
  assert.equal(result.reason, 'unknown-price')
  await assert.rejects(runLive({ ...setup(t), client, priorCostMicroUsd: null as unknown as number }), /invalid/)
  assert.equal(sent, 0)
})

test('a missing price does not erase observed tokens, and empty success meters are not evidence', async t => {
  const unpriced = await runLive({
    ...setup(t), client: { ...fake, send: async () => ({ ...reply, costMicroUsd: null }) },
  })
  assert.equal(unpriced.rows[0].usage.tokens, 5)
  assert.equal(unpriced.rows[0].costMicroUsd, null)
  assert.equal(unpriced.heldMicroUsd, 25)
  const empty = await runLive({
    ...setup(t), client: { ...fake, send: async () => ({
      ...reply, costMicroUsd: 0, usage: { inputTokens: 0, outputTokens: 0 },
    }) },
  })
  assert.equal(empty.reason, 'unknown-usage')
  assert.equal(empty.heldMicroUsd, 25)
})

test('a malformed reply cannot strand an unaccounted hold while later trees keep running', async t => {
  const input = setup(t)
  let sent = 0
  const result = await runLive({
    ...input, client: { ...fake, async send() {
      sent++
      return { ...reply, get status(): never { throw new Error(sentinel) } }
    } },
  })
  assert.equal(sent, 1)
  assert.equal(result.reason, 'unknown-usage')
  assert.ok(!log(input.journalPath).includes(sentinel))
})

test('an overrun stops the run without charging a compliant sibling with a breach', async t => {
  let sent = 0
  const result = await runLive({
    ...setup(t), concurrency: 2,
    client: { ...fake, async send({ signal }) {
      if (++sent === 1) return { ...reply, costMicroUsd: 26 }
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
      return reply
    } },
  })
  assert.equal(sent, 2)
  assert.equal(result.reason, 'bound-exceeded')
  assert.equal(result.rows[0].outcome, 'over-budget')
  assert.equal(result.rows[1].outcome, 'missing')
  assert.equal(result.rows[1].costMicroUsd, 11)
  assert.equal(result.spentMicroUsd, 37)
})

test('two independent schedules still share eight physical permits', async t => {
  let peak = 0, active = 0
  const client: ModelClient = { ...fake, async send() {
    peak = Math.max(peak, ++active)
    await delay(5)
    active--
    return reply
  } }
  const both = await Promise.all([setup(t), setup(t)].map(input => runLive({ ...input, concurrency: 8, client })))
  assert.equal(peak, 8)
  assert.equal(active, 0)
  assert.ok(both.every(result => result.rows.every(r => r.outcome === 'success')))
})

test('local byte and spawn caps are shared by all callers and cannot be bypassed by catching the error', async t => {
  for (const action of ['read', 'spawn'] as const) {
    const result = await runLive({
      ...setup(t, { spawns: 1, readBytes: 1 }), async runCell(host) {
        host[action](1)
        try { host[action](1) } catch {}
        await host.request(call).catch(() => {})
        return 'success'
      },
    })
    assert.ok(result.rows.every(r => r.outcome === 'over-budget' && r.usage.requests === 0 &&
      r.usage[action === 'spawn' ? 'spawns' : 'readBytes'] === 1))
  }
})

test('OS releases the writer lock when a fake client process dies inside send', async t => {
  const input = setup(t)
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { runLive } from './experiments/mesh/live-runner.ts'
    await runLive({
      ...JSON.parse(process.argv[1]),
      client: { quote: () => (${JSON.stringify(bound)}), send: () => process.exit(42) },
      runCell: host => host.request(${JSON.stringify(call)}),
    })
  `, JSON.stringify(input)], { timeout: 10_000 })
  assert.equal(child.status, 42)
  const restored = await runLive({ ...input, mode: 'resume' })
  assert.equal(restored.reason, 'unknown-usage')
  assert.equal(restored.heldMicroUsd, 25)
  assert.equal(restored.rows[0].costMicroUsd, null)
  assert.ok(restored.rows.every(r => r.outcome === 'missing'))
})

const waiver = 'unpriced-unlimited' as const

test('explicit waiver accepts token-only quotes, including retries, and journals no monetary estimates', async t => {
  const { maxCellCostMicroUsd, ...input } = setup(t, { requests: 2, tokens: 17 })
  const manifest = { ...input.manifest, maxMicroUsdPerToken: null }
  let active = 0, peak = 0
  const keys: string[] = []
  const client: ModelClient = {
    quote: () => ({ maxInputTokens: 7, maxOutputTokens: 5 }),
    async send(req) {
      keys.push(req.idempotencyKey)
      peak = Math.max(peak, ++active)
      await delay(3)
      active--
      return { ...reply, status: req.attempt === 1 ? 'retryable' : 'ok', costMicroUsd: null }
    },
  }
  const options = {
    ...input, client, waiver, manifest, registeredSha256: makePlan(manifest).sha256, concurrency: 8,
  }
  const result = await runLive(options)
  assert.equal(result.reason, 'complete')
  assert.equal(peak, 8)
  assert.equal(keys.length, 48)
  assert.equal(new Set(keys).size, 24)
  assert.equal(result.spentMicroUsd, null)
  assert.equal(result.heldMicroUsd, null)
  assert.ok(result.rows.every(r => r.costMicroUsd === null && r.outcome === 'success' &&
    r.usage.tokens === 10 && r.usage.requests === 2))
  const before = log(input.journalPath)
  const events = before.trim().split('\n').map(line => JSON.parse(line).data)
  assert.equal(events[0].waiver, waiver)
  assert.ok(events.filter(e => e.type === 'reserve').every(e => e.maxCostMicroUsd === null))
  assert.ok(events.filter(e => e.type === 'settle').every(e => e.costMicroUsd === null))
  const resumed = await runLive({ ...options, mode: 'resume' })
  assert.deepEqual(resumed.rows, result.rows)
  assert.equal(keys.length, 48)
  assert.equal(log(input.journalPath), before)
  await assert.rejects(runLive({ ...options, waiver: undefined, maxCellCostMicroUsd, mode: 'resume' }), /journal/)
  const stats = analyze(manifest, options.registeredSha256, result.rows)
  assert.equal(stats.byArm.M.totalCostMicroUsd, null)
  assert.equal(stats.byArm.M.costPerSuccess, null)
  assert.ok('v2' in stats)
  assert.equal(stats.v2?.cost.N.estimateRatio, null)
  assert.equal(stats.v2?.cost.S.estimateRatio, null)
  assert.notEqual(stats.decision, 'retain')
})

test('waiver is exact and ignores even supplied prices and dollar stops without reporting free runs', async t => {
  const input = setup(t)
  await assert.rejects(runLive({ ...input, waiver: true as unknown as typeof waiver }), /invalid/)
  const result = await runLive({ ...input, waiver, maxCellCostMicroUsd: 0, priorCostMicroUsd: 30_000_000 })
  assert.equal(result.reason, 'complete')
  assert.equal(result.warned, false)
  assert.ok(result.rows.every(r => r.costMicroUsd === null && r.outcome === 'success'))
  const stats = analyze(input.manifest, input.registeredSha256, result.rows)
  assert.ok('v2' in stats)
  assert.equal(stats.byArm.S.costPerSuccess, null)
  assert.equal(stats.v2?.cost.S.estimateRatio, null)
  const paid = setup(t)
  await runLive(paid)
  await assert.rejects(runLive({ ...paid, mode: 'resume', waiver }), /journal/)
})

test('waiver retains per-tree caps, timeout and durable unknown-usage stops', async t => {
  const quote = () => ({ ...bound, maxCostMicroUsd: null })
  for (const limits of [{ requests: 1 }, { tokens: 16 }]) {
    const result = await runLive({
      ...setup(t, limits), waiver, client: { quote, send: async () => ({ ...reply, status: 'retryable' }) },
    })
    assert.ok(result.rows.every(r => r.outcome === 'over-budget' && r.usage.requests === 1 &&
      r.usage.tokens === 5 && r.costMicroUsd === null))
  }
  const input = setup(t)
  let sent = 0
  const client = { quote, async send() { sent++; return { ...reply, usage: undefined } } }
  const result = await runLive({ ...input, client, waiver })
  assert.equal(result.reason, 'unknown-usage')
  assert.ok(result.rows.every(r => r.outcome === 'missing' && r.costMicroUsd === null))
  const resumed = await runLive({ ...input, client, waiver, mode: 'resume' })
  assert.equal(resumed.reason, 'unknown-usage')
  assert.equal(sent, 1)
  const timeout = await runLive({
    ...setup(t, { elapsedMs: 80 }), waiver,
    client: { quote, async send() { await delay(150); return reply } },
  })
  assert.equal(timeout.rows[0].outcome, 'timeout')
  assert.equal(timeout.rows[0].costMicroUsd, null)
  await assert.rejects(runLive({ ...setup(t), waiver, concurrency: 9 }), /invalid/)
})
