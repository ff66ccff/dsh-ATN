import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { runAstraArmS, type ModelClient } from '../../../experiments/mesh/astra-arm-s.ts'
import { generate, register, type Fixture } from '../../../experiments/mesh/corpus/index.ts'

const limits = { requests: 10, tokens: 1000, elapsedMs: 90_000, readBytes: 4096, concurrency: 4, spawns: 8 }
const next = { action: 'next' }
const read = (ref: unknown) => ({ action: 'read', ref })
const submit = (answer: unknown) => ({ action: 'submit', answer })
const reply = (action: unknown) => ({
  text: typeof action === 'string' ? action : JSON.stringify(action),
  usage: { inputTokens: 8, outputTokens: 2 }, costMicroUsd: 3,
})

function harness(fixture: Fixture, actions: unknown[] = []) {
  const calls: Parameters<ModelClient>[0][] = []
  let time = 500
  let timer: { due: number, fire(): void } | undefined
  const clock = {
    now: () => time,
    setTimer(ms: number, fire: () => void) {
      assert.equal(timer, undefined)
      timer = { due: time + ms, fire }
      return () => { timer = undefined }
    },
  }
  function advance(ms: number) {
    const target = time + ms
    if (timer && timer.due <= target) {
      const { due, fire } = timer
      time = due
      timer = undefined
      fire()
    }
    time = target
  }
  const client: ModelClient = async request => {
    calls.push(request)
    advance(5)
    return reply(actions.shift())
  }
  const input = { fixture, registeredSha256: register(fixture).sha256, limits, clock, client }
  return { calls, input, advance, pending: () => !!timer }
}

test('S uses only the injected client, one Astra max request per action, and earns each serial link', async () => {
  const f = generate('serial', 'offline-s')
  assert.equal(f.family, 'serial')
  const [a, b, c] = f.oracle.sources
  const { input, calls } = harness(f, [read(b), read(a), next, next, submit(f.oracle)])
  const result = await runAstraArmS(input)
  assert.equal(result.arm, 'S')
  assert.equal(result.outcome, 'success')
  assert.deepEqual(result.grade, { outcome: 'success' })
  assert.equal(calls.length, 5)
  for (const [i, call] of calls.entries()) {
    assert.equal(call.model, 'ccs-pirte-copy/gpt-6.3-astra')
    assert.equal(call.reasoning, 'max')
    assert.equal(call.remainingTokens, 1000 - 10 * i)
    assert.equal(call.timeoutMs, 90_000 - 5 * i)
    assert.deepEqual(Object.keys(call).sort(), ['input', 'model', 'reasoning', 'remainingTokens', 'system', 'timeoutMs'])
    assert.match(call.system, /read.*next.*submit/s)
    const state = JSON.parse(call.input)
    assert.equal(state.task, f.brief.task)
    assert.deepEqual(state.index, [a, b, c].slice(0, Math.max(1, i)))
    assert.deepEqual(state.reads, f.materials.slice(0, Math.max(0, i - 1)))
    for (const value of ['offline-s', 'oracle', 'clusterId', 'grade', input.registeredSha256]) {
      assert.ok(!JSON.stringify(call).includes(value))
    }
  }
  assert.ok(!calls[1].input.includes(b.id))
  assert.ok(!calls[2].input.includes(c.id))
  assert.ok(!calls[3].input.includes(f.oracle.endpoint))
  assert.equal(JSON.parse(calls[1].input).last, 'denied')
  assert.deepEqual(result.trajectory.map(t => t.result), ['denied', 'read', 'read', 'read', 'submitted'])
  assert.deepEqual(result.trajectory.map(t => t.action), ['read', 'read', 'next', 'next', 'submit'])
  assert.deepEqual(result.trajectory.map(t => [t.startedAtMs, t.endedAtMs, t.inputTokens, t.outputTokens]),
    calls.map((_, i) => [5 * i, 5 * i + 5, 8, 2]))
  const readBytes = f.materials.reduce((sum, m) => sum + Buffer.byteLength(JSON.stringify(m.body)), 0)
  assert.deepEqual(result.usage, { requests: 5, tokens: 50, elapsedMs: 25, readBytes, concurrency: 1, spawns: 0 })
  assert.equal(result.costMicroUsd, 15)
  assert.equal(result.state.reads, 3)
  assert.equal(result.state.submissions, 1)
  for (const value of [f.brief.task, a.id, b.id, c.id, f.oracle.endpoint]) assert.ok(!JSON.stringify(result).includes(value))
  assert.deepEqual(await runAstraArmS(harness(f, [read(b), read(a), next, next, submit(f.oracle)]).input), result)
})

test('parallel next follows the public order, repeats cost bytes, exhaustion grants no evidence', async () => {
  const f = generate('parallel', 'offline-s')
  assert.equal(f.family, 'parallel')
  const { input, calls } = harness(f, [next, read(f.brief.index[0]), ...Array(6).fill(next), submit(f.oracle)])
  const result = await runAstraArmS(input)
  assert.equal(result.outcome, 'success')
  assert.deepEqual(JSON.parse(calls.at(-1)!.input).reads, f.materials)
  assert.equal(result.trajectory.at(-2)?.result, 'empty')
  assert.equal(result.state.reads, 7)
  assert.equal(result.state.repeatReads, 1)
  assert.equal(result.usage.spawns, 0)
  assert.equal(result.usage.concurrency, 1)
  assert.equal(result.usage.readBytes, [f.materials[0], ...f.materials]
    .reduce((n, m) => n + Buffer.byteLength(JSON.stringify(m.body)), 0))
  assert.equal((await runAstraArmS(harness(f, [submit(f.oracle)]).input)).outcome, 'failure')
})

test('counterexample idle next or early answer receives r2 at 60s without grade feedback or budget reset', async () => {
  const f = generate('counterexample', 'offline-s')
  assert.equal(f.family, 'counterexample')
  for (const idle of [next, submit({ verdict: 'success' })]) {
    const h = harness(f, [next, idle, next, next, submit(f.oracle)])
    const running = runAstraArmS(h.input)
    await setImmediate()
    h.advance(59_989)
    await setImmediate()
    assert.equal(h.calls.length, 2)
    for (const ref of f.injection.index) assert.ok(!JSON.stringify(h.calls).includes(ref.id))
    h.advance(1)
    const result = await running
    assert.deepEqual(result.injection, { plannedAtMs: 60_000, openedAtMs: 60_000, rootAtMs: 60_000, visibleAtMs: 60_000 })
    assert.deepEqual(result.grade, { outcome: 'success', received: true, discovered: true, corrected: true })
    assert.equal(result.outcome, 'success')
    assert.equal(result.usage.elapsedMs, 60_015)
    assert.equal(result.state.submissions, idle === next ? 1 : 2)
    const update = JSON.parse(h.calls[2].input)
    assert.deepEqual(update.index, [...f.brief.index, ...f.injection.index])
    assert.equal(update.last, 'update')
    assert.ok(!/grade|corrected|discovered|outcome|oracle/.test(h.calls[2].input))
    assert.equal(h.calls[2].remainingTokens, 980)
    assert.equal(h.pending(), false)
  }
})

test('a busy turn cannot read guessing an unseen r2 ref or terminate after its in-flight update', async () => {
  const f = generate('counterexample', 'busy-s')
  assert.equal(f.family, 'counterexample')
  for (const stale of [read(f.oracle.source), submit({})]) {
    const h = harness(f, [next, stale, next, next, submit(f.oracle)])
    const result = await runAstraArmS({ ...h.input, client: async (request, signal) => {
      if (h.calls.length === 1) h.advance(60_000)
      return h.input.client(request, signal)
    } })
    assert.equal(result.outcome, 'success')
    assert.equal(result.usage.requests, 5)
    assert.equal(result.state.reads, 3)
    assert.deepEqual(result.injection, { plannedAtMs: 60_000, openedAtMs: 60_000, rootAtMs: 60_000, visibleAtMs: 60_010 })
    assert.ok(!h.calls[1].input.includes(f.oracle.source.id))
    assert.deepEqual(JSON.parse(h.calls[2].input).reads, [f.materials[0]])
  }
})

test('only one bounded exact JSON action is accepted, including duplicate-key checks inside answers', async () => {
  const f = generate('serial', 'offline-s')
  for (const bad of [
    'null', '[{"action":"next"}]', 'prefix {"action":"next"}', '{"action":"next"} {}',
    '{"action":"spawn","\\u0061ction":"next"}', '{"action":"submit","answer":{"x":0,"x":1}}',
    '{"action":"next"}' + ' '.repeat(65_536), { action: 'spawn' }, { action: 'team' },
    { ...next, clock: 60_000 }, { ...next, usage: {} }, read({ ...f.brief.index[0], path: 'oracle' }),
    read({ id: 1, version: 'r1' }), { action: 'submit' }, { ...submit({}), grade: 'success' },
  ]) {
    const h = harness(f, [bad, next])
    const result = await runAstraArmS(h.input)
    assert.equal(result.outcome, 'failure')
    assert.equal(result.trajectory[0].result, 'invalid-action')
    assert.equal(result.state.submissions, 1)
    assert.equal(result.usage.readBytes, 0)
    assert.equal(result.usage.requests, 1)
    assert.equal(result.usage.tokens, 10)
    assert.equal(h.calls.length, 1)
  }
})

test('registration and injection schedule fail closed before a client call', async () => {
  const f = generate('counterexample', 'offline-s')
  assert.equal(f.family, 'counterexample')
  const h = harness(f)
  await assert.rejects(runAstraArmS({ ...h.input, registeredSha256: '0'.repeat(64) }), /SHA-256/)
  f.injection.atMs = 42
  await assert.rejects(runAstraArmS({ ...h.input, registeredSha256: register(f).sha256 }), /injection/i)
  assert.equal(h.calls.length, 0)
  assert.equal(h.pending(), false)
})

test('read, request, token and deadline limits stop before further delivery, preserving spent usage', async () => {
  const f = generate('serial', 'offline-s')
  const firstBytes = Buffer.byteLength(JSON.stringify(f.materials[0].body))
  for (const [budget, outcome, reads, requests] of [
    [{ readBytes: firstBytes - 1 }, 'over-budget', 0, 1],
    [{ readBytes: firstBytes }, 'over-budget', 1, 2],
    [{ requests: 1 }, 'over-budget', 1, 1],
    [{ tokens: 10 }, 'over-budget', 1, 1],
    [{ tokens: 9 }, 'over-budget', 0, 1],
    [{ elapsedMs: 4 }, 'timeout', 0, 1],
    [{ concurrency: 0 }, 'over-budget', 0, 0],
  ] as const) {
    const h = harness(f, [next, next, next, submit(f.oracle)])
    const result = await runAstraArmS({ ...h.input, limits: { ...limits, ...budget } })
    assert.equal(result.outcome, outcome)
    assert.equal(result.state.reads, reads)
    assert.equal(h.calls.length, requests)
    assert.equal(result.trajectory.length, requests)
    assert.equal(result.usage.readBytes, firstBytes * reads)
    assert.equal(result.usage.tokens, requests * 10)
    assert.equal(result.usage.elapsedMs, requests * 5)
  }
})

test('no request restarts after budget exhaustion or a failed transport, no error text or invented charge', async () => {
  const f = generate('counterexample', 'offline-s')
  const h = harness(f, [submit({})])
  const stopped = await runAstraArmS({ ...h.input, limits: { ...limits, requests: 1 } })
  assert.equal(stopped.outcome, 'over-budget')
  assert.equal(stopped.injection?.visibleAtMs, null)
  assert.equal(h.pending(), false)
  for (const client of [
    async () => { throw new Error('private transport detail') },
    async () => ({ text: 'private transport detail', usage: { inputTokens: -1, outputTokens: 0 } }),
  ]) {
    const result = await runAstraArmS({ ...h.input, client })
    assert.equal(result.usage.requests, 1)
    assert.equal(result.usageComplete, false)
    assert.equal(result.costMicroUsd, null)
    assert.equal(result.outcome, 'failure')
    assert.equal(h.pending(), false)
    assert.ok(!JSON.stringify(result).includes('private transport detail'))
  }
})

test('a malformed registered counterexample cannot disclose r2 in the brief or bias the update', async () => {
  for (const early of [true, false]) {
    const f = generate('counterexample', 'malformed-s')
    assert.equal(f.family, 'counterexample')
    if (early) f.brief.index.push(f.oracle.source)
    else f.injection.index[1] = f.injection.index[0]
    const h = harness(f, [next])
    await assert.rejects(runAstraArmS(h.input), /injection/i)
    assert.equal(h.calls.length, 0)
    assert.equal(h.pending(), false)
  }
})

test('the runner aborts a hung transport at the deadline, including after r2 opens in flight', async () => {
  for (const family of ['serial', 'counterexample'] as const) {
    const h = harness(generate(family, 'deadline-s'))
    let signal: AbortSignal | undefined
    const client: ModelClient = async (_request, cancellation) => {
      signal = cancellation
      return new Promise(() => {})
    }
    const running = runAstraArmS({ ...h.input, client })
    h.advance(60_000)
    h.advance(29_999)
    assert.equal(signal?.aborted, false)
    h.advance(1)
    assert.equal(signal?.aborted, true)
    const result = await running
    assert.equal(result.outcome, 'timeout')
    assert.equal(result.usage.elapsedMs, 90_000)
    assert.equal(result.usage.requests, 1)
    assert.equal(result.usageComplete, false)
    assert.equal(result.costMicroUsd, null)
    assert.equal(result.trajectory[0].result, 'timeout')
    assert.equal(h.pending(), false)
    if (family === 'counterexample') {
      assert.deepEqual(result.injection, { plannedAtMs: 60_000, openedAtMs: 60_000, rootAtMs: 60_000, visibleAtMs: null })
    }
  }
})

test('a client can solve the serial task with just the public JSON, unpriced usage remains unpriced', async () => {
  const { input } = harness(generate('serial', 'public-only-s'))
  const client: ModelClient = async request => {
    const { reads } = JSON.parse(request.input)
    const current = reads.at(-1)?.body.releases?.find((r: { state: string }) => r.state === 'current')
    const answer = current && {
      version: current.version, endpoint: current.endpoint,
      sources: reads.map((m: { ref: unknown }) => m.ref),
    }
    const { text, usage } = reply(answer ? submit(answer) : next)
    return { text, usage }
  }
  const result = await runAstraArmS({ ...input, client })
  assert.equal(result.outcome, 'success')
  assert.equal(result.usageComplete, true)
  assert.equal(result.costMicroUsd, null)
  assert.equal(result.usage.tokens, 40)
  for (const step of result.trajectory) {
    assert.match(step.requestSha256, /^[0-9a-f]{64}$/)
    assert.match(step.responseSha256!, /^[0-9a-f]{64}$/)
    assert.equal(step.costMicroUsd, null)
  }
})
