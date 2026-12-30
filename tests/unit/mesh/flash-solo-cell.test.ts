import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { frozenSoloFixture } from '../../fixtures/flash-compare.ts'
import { loadFlashCompareManifest, loadFlashFixtures } from '../../../experiments/mesh/flash-compare/protocol.ts'
import { runFlashSoloOne } from '../../../experiments/mesh/flash-compare/solo-one.ts'
import { createDesktopFlashClient, resolveDesktopFlashRoute } from '../../../experiments/mesh/desktop-flash-client.ts'
import { FLASH_ROUTE, type FlashCompareClient } from '../../../experiments/mesh/flash-compare-runner.ts'
import { runPilotAttempt } from '../../../experiments/mesh/live-runner.ts'

const root = mkdtempSync(join(tmpdir(), 'solo-cell-'))
after(() => rmSync(root, { recursive: true, force: true }))
const job = frozenSoloFixture(root)
const manifest = loadFlashCompareManifest(job.manifestFile, job.manifestSha256)
const [serial, parallel, counter] = loadFlashFixtures(manifest, job.bank)
assert.equal(serial.family, 'serial')
assert.equal(parallel.family, 'parallel')
assert.equal(counter.family, 'counterexample')
const limits = { maxInputTokens: 4096, maxOutputTokens: 4096 }
const runtime = resolveDesktopFlashRoute([{ id: 'dsh-opencode-go' }])
const usage = { inputTokens: 7, outputTokens: 3, cacheReadTokens: 2, cacheWriteTokens: 1, reasoningTokens: 1 }
const ok = (text: string) => ({ status: 'ok' as const, text, usage })
const read = (ref: unknown) => ok(JSON.stringify({ action: 'read', refs: [ref] }))
const submit = (answer: unknown) => ok(JSON.stringify({ action: 'submit', answer }))
const bytes = (body: unknown) => Buffer.byteLength(JSON.stringify(body))
type Request = Parameters<FlashCompareClient['send']>[0]
type Reply = Awaited<ReturnType<FlashCompareClient['send']>>
const state = (request: Request) => JSON.parse(request.prompt.split('\n').at(-1)!)

function fakeClock() {
  let now = 700
  const timers = new Set<{ at: number, fire(): void }>()
  return {
    now: () => now,
    setTimer(ms: number, fire: () => void) {
      const timer = { at: now + ms, fire }
      timers.add(timer)
      return () => timers.delete(timer)
    },
    advance(ms: number, stalled = false) {
      const target = now + ms
      for (;;) {
        const next = [...timers].sort((a, b) => a.at - b.at)[0]
        if (!next || next.at > target) break
        timers.delete(next)
        now = stalled ? target : next.at
        next.fire()
      }
      now = target
    },
    pending: () => timers.size,
  }
}

function harness(replies: Reply[], family: typeof manifest.cells[number]['family'] = 'serial') {
  const clock = fakeClock()
  const calls: Request[] = []
  const client: FlashCompareClient & { runtime: typeof runtime } = {
    runtime, routeId: FLASH_ROUTE.id, quote: () => limits,
    async send(request) {
      calls.push(request)
      return replies.shift()!
    },
  }
  const cellIndex = manifest.cells.findIndex(c => c.arm === 'solo-one' && c.family === family)
  const input = { ...job, cellIndex, client, clock, mode: 'cell' as const }
  return { calls, clock, client, input, run: () => runFlashSoloOne(input) }
}

test('serial unlocks one link per read, hides denied refs and grades only evidence held at submit', async () => {
  const [a, b, c] = serial.materials.map(m => m.ref)
  const h = harness([read(b), read(a), read(b), read(c), submit(serial.oracle)])
  const result = await h.run()
  assert.equal(h.calls.length, 5)
  assert.equal(result.status, 'success')
  assert.deepEqual(result.grade, { outcome: 'success' })
  assert.equal(result.requests, 5)
  assert.equal(result.submissions, 1)
  assert.equal(result.readBytes, serial.materials.reduce((sum, m) => sum + bytes(m.body), 0))
  assert.equal(result.costMicroUsd, null)
  assert.equal(result.costClaimsAllowed, false)
  assert.deepEqual(result.usage, { inputTokens: 35, outputTokens: 15, cacheReadTokens: 10, cacheWriteTokens: 5, reasoningTokens: 5 })
  assert.equal(new Set(h.calls.map(r => r.idempotencyKey)).size, 5)
  for (const [i, request] of h.calls.entries()) {
    assert.equal(request.kind, 'main')
    assert.equal(request.model, FLASH_ROUTE.id)
    assert.equal(request.attempt, 1)
    assert.equal(request.maxInputTokens, 4096)
    assert.equal(request.maxOutputTokens, 4096)
    assert.equal(request.maxCostMicroUsd, null)
    assert.doesNotMatch(request.prompt, /只执行首个动作|oracle|grade|questionSha256/)
    assert.deepEqual(state(request), {
      task: serial.brief.task, index: [a, b, c].slice(0, Math.max(1, i)),
      reads: serial.materials.slice(0, Math.max(0, i - 1)),
      last: [null, 'denied', 'read', 'read', 'read'][i],
      results: [[], [null], [a], [b], [c]][i],
    })
  }
  assert.ok(!h.calls[1].prompt.includes(b.id))
  assert.ok(!JSON.stringify(result).includes(a.id))
  assert.equal(h.clock.pending(), 0)
  const unbacked = await harness([submit(serial.oracle)]).run()
  assert.equal(unbacked.status, 'failure')
  assert.deepEqual(unbacked.grade, { outcome: 'failure' })
})

test('parallel admits exactly eight calls, bills repeated bodies and keeps one copy in context', async () => {
  const h = harness([read(parallel.brief.index[0]), ...parallel.brief.index.map(read), submit(parallel.oracle)], 'parallel')
  const result = await h.run()
  assert.equal(result.status, 'success')
  assert.equal(result.requests, 8)
  assert.deepEqual(state(h.calls[7]).reads, parallel.materials)
  assert.equal(result.readBytes, [parallel.materials[0], ...parallel.materials].reduce((n, m) => n + bytes(m.body), 0))
  const exhausted = harness([...Array(8).fill(read(serial.brief.index[0])), submit(serial.oracle)])
  assert.equal((await exhausted.run()).status, 'over-budget')
  assert.equal(exhausted.calls.length, 8)
})

test('early submission waits without polling, then r2 permits rereading and replaces the answer', async () => {
  const prior = counter.brief.index[0]
  const h = harness([read(prior), submit({ secret: 'old-answer' }), read(prior), read(counter.oracle.source),
    submit(counter.oracle)], 'counterexample')
  const pending = h.run()
  await setImmediate()
  h.clock.advance(59_999)
  await setImmediate()
  assert.equal(h.calls.length, 2)
  assert.ok(!JSON.stringify(h.calls).includes(counter.oracle.source.id))
  h.clock.advance(1)
  const result = await pending
  assert.equal(result.status, 'success')
  assert.deepEqual(result.grade, { outcome: 'success', received: true, discovered: true, corrected: true })
  assert.equal(result.submissions, 2)
  assert.equal(result.elapsedMs, 60_000)
  assert.equal(state(h.calls[2]).last, 'update')
  assert.deepEqual(state(h.calls[2]).index, [prior, ...counter.injection.index])
  assert.doesNotMatch(h.calls[2].prompt, /old-answer|corrected|discovered|grade/)
  assert.equal(h.clock.pending(), 0)
})

test('in-flight r2 enters the inbox at 60s but cannot authorize a guess or end a stale turn', async () => {
  for (const stale of [read(counter.oracle.source), submit(counter.oracle)]) {
    const h = harness([read(counter.brief.index[0]), stale, read(counter.oracle.source), submit(counter.oracle)], 'counterexample')
    const send = h.client.send
    h.client.send = async request => {
      if (h.calls.length === 1) h.clock.advance(80_000)
      return send(request)
    }
    const result = await h.run()
    assert.equal(result.status, 'success')
    assert.deepEqual(result.injection, { plannedAtMs: 60_000, rootAtMs: 60_000, visibleAtMs: 80_000 })
    assert.ok(!h.calls[1].prompt.includes(counter.oracle.source.id))
    assert.deepEqual(state(h.calls[2]).reads, [counter.materials[0]])
    assert.equal(state(h.calls[2]).last, 'update')
    assert.equal(result.readBytes, bytes(counter.materials[0].body) + bytes(counter.materials[1].body))
  }
})

test('a stalled inbox beyond the registered tolerance yields missing and no further calls', async () => {
  const h = harness([submit({})], 'counterexample')
  const pending = h.run()
  await setImmediate()
  h.clock.advance(61_001, true)
  assert.equal((await pending).status, 'missing')
  assert.equal(h.calls.length, 1)
  assert.equal(h.clock.pending(), 0)
})

test('strict actions, UTF-8 byte ceiling, receipt validation and provider failures stop the cell', async () => {
  const first = read(serial.brief.index[0])
  const valid = submit({ private: '私' })
  const exact = valid.text + ' '.repeat(16_384 - Buffer.byteLength(valid.text))
  const cases: [Reply, string][] = [
    [ok(exact), 'failure'],
    [ok(exact + ' '), 'over-budget'],
    [ok('{"action":"submit","answer":{"key":1,"\\u006bey":2}}'), 'invalid-action'],
    [ok('{"action":"next"}'), 'invalid-action'],
    [ok(JSON.stringify({ action: 'read', refs: serial.materials.map(m => m.ref) })), 'invalid-action'],
    [{ ...valid, usage: undefined }, 'unknown-usage'],
    [{ ...valid, usage: { ...usage, totalTokens: 11 } }, 'unknown-usage'],
    [{ ...valid, usage: { ...usage, input_tokens: 7 } }, 'unknown-usage'],
    [{ ...valid, usage: { ...usage, outputTokens: 4097 } }, 'over-budget'],
    [{ ...valid, usage: { ...usage, inputTokens: 4097 } }, 'over-budget'],
    [{ ...valid, status: 'retryable' }, 'provider-failed'],
    [{ ...valid, status: 'failed' }, 'provider-failed'],
  ]
  for (const [reply, expected] of cases) {
    const h = harness([first, reply, first])
    const result = await h.run()
    assert.equal(result.status, expected)
    assert.equal(result.requests, 2)
    assert.equal(result.usage === null, expected === 'unknown-usage')
    assert.equal(result.readBytes, bytes(serial.materials[0].body))
    assert.equal(result.costMicroUsd, null)
    assert.doesNotMatch(JSON.stringify(result), /私/)
  }
  const h = harness([])
  h.client.send = async () => { throw new Error('FREE_QUOTA private-content') }
  const failed = await h.run()
  assert.equal(failed.status, 'provider-failed')
  assert.equal(failed.usage, null)
  assert.equal(failed.requests, 1)
  assert.doesNotMatch(JSON.stringify(failed), /private-content/)
})

test('duplicate Desktop usage events cannot turn into a metered submission', async () => {
  const h = harness([])
  const client = createDesktopFlashClient({
    ...limits, createUserMessage: value => value,
    llm: {
      listProviders: () => [{ id: runtime.actualProvider }],
      async prepareCall(config) {
        return { config, async *stream() {
          yield { type: 'text-delta', text: submit(serial.oracle).text }
          yield { type: 'usage', usage }
          yield { type: 'usage', usage }
          yield { type: 'finish', reason: { kind: 'stop' } }
        } }
      },
    },
  })
  const result = await runFlashSoloOne({ ...h.input, client })
  assert.equal(result.status, 'provider-failed')
  assert.equal(result.usage, null)
  assert.equal(result.submissions, 0)
  assert.equal(result.requests, 1)
})

test('cumulative body admission stops before the first byte beyond 256 KiB', async t => {
  // The frozen generator has only small bodies. Simulate a large charge at the corpus byte meter.
  const body = JSON.stringify(serial.materials[0].body)
  const byteLength = Buffer.byteLength
  t.mock.method(Buffer, 'byteLength', (value: string, encoding?: BufferEncoding) =>
    value === body ? 131_072 : byteLength(value, encoding))
  const h = harness(Array(4).fill(read(serial.brief.index[0])))
  const result = await h.run()
  assert.equal(result.status, 'over-budget')
  assert.equal(result.requests, 3)
  assert.equal(result.readBytes, 262_144)
})

test('request and cell deadlines interrupt transports and discard late actions', async () => {
  const h = harness([])
  let release!: (value: Reply) => void
  const transport = new Promise<Reply>(resolve => { release = resolve })
  h.client.send = async request => {
    h.calls.push(request)
    return transport
  }
  const pending = h.run()
  await setImmediate()
  h.clock.advance(120_000)
  try {
    assert.equal(h.calls[0].signal.aborted, true)
    const result = await pending
    assert.equal(result.status, 'timeout')
    assert.equal(result.usage, null)
    assert.equal(h.clock.pending(), 0)
  } finally {
    release(submit({}))
  }

  const cell = harness(Array(8).fill(read(serial.brief.index[0])))
  const send = cell.client.send
  cell.client.send = async request => {
    cell.clock.advance(100_000)
    return send(request)
  }
  const expired = await cell.run()
  assert.equal(expired.status, 'timeout')
  assert.equal(expired.elapsedMs, 600_000)
  assert.equal(expired.requests, 6)
  assert.equal(expired.usage?.inputTokens, 42)
  assert.equal(expired.readBytes, 5 * bytes(serial.materials[0].body))
})

test('expiry or cancellation while decoding a metered answer prevents the final submission', async () => {
  for (const status of ['timeout', 'cancelled'] as const) {
    const controller = new AbortController()
    const h = harness(serial.materials.map(m => read(m.ref)))
    const send = h.client.send
    h.client.send = async request => {
      if (h.calls.length < 3) return send(request)
      h.clock.advance(119_999)
      const answer = submit(serial.oracle)
      // Make the boundary deterministic without sleeping or changing the pinned limits.
      let first = true
      return {
        ...answer,
        get text() {
          if (first) {
            first = false
            if (status === 'timeout') h.clock.advance(1)
            else controller.abort()
          }
          return answer.text
        },
      }
    }
    const result = await runFlashSoloOne({ ...h.input, signal: controller.signal })
    assert.equal(result.status, status)
    assert.equal(result.submissions, 0)
    assert.equal(result.grade.outcome, 'failure')
    assert.equal(result.requests, 4)
    assert.equal(result.usage?.inputTokens, 28)
    assert.equal(h.clock.pending(), 0)
  }
})

test('a cancelled transport retains the eighth shared slot until its physical send settles', async () => {
  const signal = new AbortController().signal
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const other = Array.from({ length: 7 }, () => runPilotAttempt(signal, () => held))
  const controller = new AbortController()
  const busy = harness([])
  busy.client.send = async request => {
    busy.calls.push(request)
    await held
    return submit({})
  }
  try {
    const pending = runFlashSoloOne({ ...busy.input, signal: controller.signal })
    await setImmediate()
    assert.equal(busy.calls.length, 1)
    controller.abort()
    assert.equal((await pending).status, 'cancelled')
    const waiting = harness([submit({})])
    let finished = false
    const queued = waiting.run().finally(() => { finished = true })
    await setImmediate()
    assert.equal(waiting.calls.length, 0)
    waiting.clock.advance(120_000)
    await setImmediate()
    assert.equal(finished, true)
    assert.equal(waiting.clock.pending(), 0)
    const result = await queued
    assert.equal(result.status, 'timeout')
    assert.equal(result.requests, 0)
  } finally {
    release()
    await Promise.all(other)
  }
})

test('cancellation at settlement or during the r2 wait keeps known usage and blocks all follow-ups', async () => {
  for (const idle of [false, true]) {
    const h = harness([idle ? submit({}) : read(counter.brief.index[0])], 'counterexample')
    const controller = new AbortController()
    const send = h.client.send
    h.client.send = async request => {
      const reply = await send(request)
      if (!idle) controller.abort()
      return reply
    }
    const pending = runFlashSoloOne({ ...h.input, signal: controller.signal })
    await setImmediate()
    controller.abort()
    const result = await pending
    assert.equal(result.status, 'cancelled')
    assert.equal(result.requests, 1)
    assert.equal(result.usage?.inputTokens, 7)
    assert.equal(result.readBytes, 0)
    assert.equal(h.clock.pending(), 0)
  }
})

test('reserved arms, aliases, wrong pins and mid-cell route or quote drift cannot dispatch', async () => {
  const h = harness([submit({})])
  for (const arm of ['N', 'M/C3']) {
    const cellIndex = manifest.cells.findIndex(cell => cell.arm === arm)
    await assert.rejects(runFlashSoloOne({ ...h.input, cellIndex }), /invalid-flash-solo-cell/)
  }
  const alias = resolveDesktopFlashRoute([{ id: 'dsh-opencode-free' }])
  await assert.rejects(runFlashSoloOne({ ...h.input, client: { ...h.client, runtime: alias } }), /route-mismatch/)
  await assert.rejects(runFlashSoloOne({ ...h.input, manifestSha256: '0'.repeat(64) }), /digest mismatch/)
  assert.equal(h.calls.length, 0)
  for (const change of ['route', 'quote']) {
    const drift = harness([read(serial.brief.index[0]), submit(serial.oracle)])
    const send = drift.client.send
    drift.client.send = async request => {
      if (change === 'route') drift.client.runtime = alias
      else drift.client.quote = () => null
      return send(request)
    }
    assert.equal((await drift.run()).status, 'provider-failed')
    assert.equal(drift.calls.length, 1)
  }
})
