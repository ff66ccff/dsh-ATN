import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import test, { type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore, { Session } from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import {
  dispatchReasoning, normalizeUsage, parseCandidate, readMeshRequest, type DriverOptions,
} from '../../../../src/mesh/v3/dsh.ts'

const finding = { type: 'finding', criterion: 'answer-only', fact: 'observed', evidence: ['e1'], scope: ['a'] }
const usage = { inputTokens: 10, cacheReadTokens: 6, cacheWriteTokens: 2, outputTokens: 4, reasoningTokens: 3, totalTokens: 22 }
const complete = { usageCoverage: 'complete', U: 10, H: 6, W: 2, O: 4, totalTokens: 22 }
const finish: StreamChunk = { type: 'finish', reason: { kind: 'stop' } }
function answer(text: string): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: 'untrusted partial' },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { ...usage, totalTokens: 999 } },
    { type: 'usage', usage }, finish,
  ]
}

class ScriptedAdapter extends LlmAdapter {
  trace: string[] = []
  calls: GenerateOptions[] = []
  frames = answer(JSON.stringify(finding))
  emitted = 0
  listed = 'one'
  contextWindow?: number
  override async resolveModel(provider: string, model: string) {
    return { provider, id: model, name: model,
      ...(this.contextWindow ? { context: { contextWindow: this.contextWindow } } : {}) }
  }
  override async listModels(provider: string) {
    this.trace.push('list')
    return [{ provider, id: this.listed, name: 'Fixture' }]
  }
  override async prepareCall(provider: string, model: string, signal?: AbortSignal) {
    this.trace.push('prepare')
    return super.prepareCall(provider, model, signal)
  }
  async *stream(request: GenerateOptions) {
    this.trace.push('stream')
    this.calls.push(request)
    for (const frame of this.frames) {
      this.emitted++
      yield frame
    }
  }
}

async function fixture(t: TestContext, durable = true) {
  const root = mkdtempSync(join(process.cwd(), '.d4-session-'))
  const ctx = new Context()
  ctx.baseUrl = import.meta.url
  ctx.logger.exporter({ export() {} })
  t.after(async () => {
    try { await ctx.fiber.dispose() } finally { rmSync(root, { recursive: true, force: true, maxRetries: 4 }) }
  })
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  if (durable) await ctx.plugin(Jsonl, { root, compression: 'none' })
  await ctx.plugin(PersistedSessionDataService)
  const model = new ScriptedAdapter()
  ctx.llm.registerAdapter(['fixture'], model)
  const data = await ctx.sessionData.create(SessionId('d4'))
  const session = Session.fromData(data, { mode: 'create' })
  const detach = ctx.sessions.enter(session)
  ctx.sessions.announce(session)
  const options: DriverOptions = {
    session,
    allowedRoutes: [{
      provider: 'fixture', model: 'one', family: 'deepseek', maxOutputTokens: 512,
      disclosurePolicy: 'same-family', hiddenRetries: false,
    }],
    request: {
      opId: 'op1', attemptId: 'try1', reservationId: 'hold1', provider: 'fixture', model: 'one',
      maxOutputTokens: 128,
      materials: [{ id: 'e1', version: 'v1', text: 'synthetic slice', visibility: 'private', family: 'deepseek' }],
    },
    recheckAuth: () => { model.trace.push('auth'); return true },
  }
  const call = (extra: Partial<DriverOptions> = {}) => dispatchReasoning(ctx, { ...options, ...extra })
  return { ctx, session, root, model, options, call, close: async () => { detach(); await data.close() } }
}

test('real DSH flushes before preparation and dispatch, cold JSONL replay reconstructs just the frozen input', async t => {
  const require = createRequire(import.meta.url)
  for (const pkg of ['llm', 'session', 'session-store', 'session-persistence-jsonl']) {
    assert.equal(require('@deepseek-ai/dsh-' + pkg + '/package.json').version, '0.4.1-alpha.1')
  }
  const f = await fixture(t)
  const { ctx, session, model, options } = f
  const flush = ctx.sessions.flush.bind(ctx.sessions)
  ctx.sessions.flush = async s => {
    assert.equal(s, session)
    assert.equal(readMeshRequest((await s.readEvents()).at(-1)!)?.opId, 'op1')
    const confirmed = await flush(s)
    await new Promise<void>(resolve => setImmediate(resolve))
    model.trace.push('flushed')
    return confirmed
  }
  const result = await f.call()
  assert.deepEqual(model.trace, ['list', 'flushed', 'auth', 'prepare', 'auth', 'stream'])
  assert.deepEqual(result.candidate, finding)
  assert.deepEqual(result.usage, complete)
  assert.equal(result.attemptId, 'try1')
  assert.equal(model.calls.length, 1)
  const sent = model.calls[0]
  assert.ok(Object.isFrozen(sent) && Object.isFrozen(sent.messages) && Object.isFrozen(sent.messages[0]))
  assert.deepEqual(sent.tools ?? [], [])
  assert.equal(sent.toolHistory, undefined)
  assert.equal(sent.sessionId, undefined)
  assert.equal(sent.maxTokens, 128)
  assert.equal(sent.messages.length, 1)
  assert.deepEqual(session.deriveMessages(), [])
  await f.close()
  const cold = new Context()
  cold.baseUrl = import.meta.url
  t.after(() => cold.fiber.dispose())
  await cold.plugin(Jsonl, { root: f.root, compression: 'none' })
  const reader = await cold.sessionPersistence.open(session.id, 'read')
  const { events } = await reader.read()
  await reader.close()
  const records = events.map(readMeshRequest).filter(r => r !== undefined)
  assert.equal(records.length, 1)
  const row = records[0]
  assert.equal(row.type, 'mesh-v3/request')
  assert.equal(row.version, 1)
  assert.equal(row.opId, options.request.opId)
  assert.equal(row.attemptId, 'try1')
  assert.deepEqual(row.route, { provider: 'fixture', model: 'one', family: 'deepseek' })
  assert.deepEqual(row.config, { provider: 'fixture', model: 'one', maxTokens: 128 })
  assert.deepEqual(row.materials, options.request.materials)
  assert.equal(row.system, sent.system)
  assert.deepEqual(row.messages, sent.messages)
  assert.deepEqual(events.map(e => e.type), ['turn/start', 'step/start', 'request/header', 'step/end', 'turn/end'])
  assert.doesNotMatch(JSON.stringify(events), /untrusted partial|answer-only/)
})

test('no backend, false flush acknowledgement, and failed durability barrier forbid preparation', async t => {
  const none = await fixture(t, false)
  none.ctx.on('session/flush', () => {})
  await assert.rejects(none.call(), /durab|backend/)
  assert.equal(none.model.calls.length, 0)
  for (const mode of ['unconfirmed', 'failed']) {
    const f = await fixture(t)
    f.ctx.sessions.flush = async () => {
      if (mode === 'failed') throw new Error('flush failed')
      return false
    }
    await assert.rejects(f.call(), /flush|durab/)
    assert.equal(f.model.trace.includes('prepare'), false)
    assert.equal(f.model.calls.length, 0)
  }
})

test('catalog, exact route, verified output bound, retry safety and private family policy intersect', async t => {
  const f = await fixture(t)
  const [route] = f.options.allowedRoutes
  for (const allowedRoutes of [
    [], [{ ...route, model: 'other' }], [{ ...route, maxOutputTokens: 0 }], [{ ...route, maxOutputTokens: 127 }],
    [{ ...route, family: 'other' }], [{ ...route, disclosurePolicy: 'public-only' as const }],
    [{ ...route, hiddenRetries: true }],
  ]) await assert.rejects(f.call({ allowedRoutes }), /route|cap|disclosure|retry/)
  f.model.listed = 'two'
  await assert.rejects(f.call(), /catalog|route/)
  assert.equal(f.model.trace.includes('prepare'), false)
  assert.equal((await f.session.readEvents()).length, 0)
})

test('the live callback can revoke before prepare or after prepare, including asynchronous denial', async t => {
  for (const denyAt of [1, 2]) {
    const f = await fixture(t)
    let n = 0
    await assert.rejects(f.call({ recheckAuth: async () => ++n !== denyAt }), /auth/)
    assert.equal(n, denyAt)
    assert.equal(f.model.trace.includes('prepare'), denyAt === 2)
    assert.equal(f.model.calls.length, 0)
  }
})

test('each tool signal aborts on its first frame without consuming more text', async t => {
  const id = ToolCallId('t1')
  const bad: StreamChunk[] = [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id, name: 'ptc', argumentsDelta: '' },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'shell', arguments: '{}' } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
  for (const frame of bad) {
    const f = await fixture(t)
    f.model.frames = [frame, ...answer(JSON.stringify(finding))]
    await assert.rejects(f.call(), /tool/)
    assert.equal(f.model.emitted, 1)
    assert.equal(f.model.calls[0].signal?.aborted, true)
  }
})

test('missing finish, truncation and invalid final JSON fail closed with no automatic retries', async t => {
  for (const frames of [
    answer(JSON.stringify(finding)).slice(0, -1),
    [...answer(JSON.stringify(finding)).slice(0, -1), { type: 'finish', reason: { kind: 'max-tokens' } } as const],
    answer('bad'), answer(JSON.stringify({ ...finding, command: 'forbidden' })),
    [finish, ...answer(JSON.stringify(finding))],
  ]) {
    const f = await fixture(t)
    f.model.frames = frames
    await assert.rejects(f.call(), /finish|candidate|stream/)
    assert.equal(f.model.calls.length, 1)
    assert.doesNotMatch(JSON.stringify(await f.session.readEvents()), /untrusted partial|forbidden/)
  }
})

test('a rejected candidate retains usage and retry needs fresh op, attempt and reservation', async t => {
  const f = await fixture(t)
  f.model.frames = answer('invalid')
  await assert.rejects(f.call(), (error: Error & { usage?: unknown }) => {
    assert.deepEqual(error.usage, complete)
    return true
  })
  const { request } = f.options
  const next = { ...request, opId: 'op2', attemptId: 'try2', reservationId: 'hold2' }
  for (const k of ['opId', 'attemptId', 'reservationId'] as const) {
    await assert.rejects(f.call({ request: { ...next, [k]: request[k] } }), /duplicate/)
  }
  f.model.frames = answer(JSON.stringify(finding))
  const attempts = await Promise.allSettled([f.call({ request: next }), f.call({ request: next })])
  assert.equal(attempts.filter(a => a.status === 'fulfilled').length, 1)
  assert.equal(f.model.calls.length, 2)
  assert.equal(f.model.trace.filter(item => item === 'prepare').length, 2)
})

test('only five bounded and mutually exclusive JSON shapes can enter the candidate plane', () => {
  const edit = { type: 'edit', target: 'a', baseObject: 'a'.repeat(40), start: 1, end: 3, text: 'b' }
  const valid = [
    finding,
    { type: 'plan', goals: ['inspect'], interfaces: ['api'], prerequisites: [], scope: ['a'] },
    edit,
    { type: 'objection', criterion: 'c1', evidence: ['e1'], check: 'verify1' },
    { type: 'insufficient', missing: 'evidence', criterion: 'c1' },
  ]
  for (const item of valid) {
    assert.deepEqual(parseCandidate(JSON.stringify(item)), item)
    assert.throws(() => parseCandidate(JSON.stringify({ ...item, extra: true })), /candidate/)
  }
  for (const item of [
    [], valid, {}, null, { ...finding, evidence: [] }, { ...finding, fact: 'random' },
    { ...edit, target: '../a' }, { ...edit, end: 0 }, { ...edit, baseObject: 'HEAD' },
    { ...edit, text: 'x'.repeat(65537) }, { ...edit, ...finding }, { type: 'shell' },
  ]) assert.throws(() => parseCandidate(JSON.stringify(item)), /candidate/)
  assert.throws(() => parseCandidate('prefix ' + JSON.stringify(finding)), /candidate/)
})

test('usage uses the final disjoint counters, validates totals and never estimates missing fields', () => {
  assert.deepEqual(normalizeUsage(usage), complete)
  assert.deepEqual(normalizeUsage({ ...usage, totalTokens: undefined }), complete)
  assert.deepEqual(normalizeUsage({ totalTokens: 22 }), { usageCoverage: 'total_only', totalTokens: 22 })
  assert.deepEqual(normalizeUsage({ inputTokens: 1 }), { usageCoverage: 'missing' })
  assert.deepEqual(normalizeUsage(undefined), { usageCoverage: 'missing' })
  for (const value of [
    { ...usage, totalTokens: 19 }, { ...usage, cacheWriteTokens: -1 }, { totalTokens: 1.5 },
    { totalTokens: 2, inputTokens: 3 }, { ...usage, reasoningTokens: 5 },
  ]) assert.throws(() => normalizeUsage(value), /usage/)
})

test('the backend barrier, not just a participating flush listener, must succeed', async t => {
  const f = await fixture(t)
  const original = f.ctx.sessionPersistence.flush.bind(f.ctx.sessionPersistence)
  f.ctx.sessionPersistence.flush = async () => { throw new Error('unconfirmed') }
  try {
    await assert.rejects(f.call(), /flush/)
    assert.equal(f.model.trace.includes('prepare'), false)
  } finally { f.ctx.sessionPersistence.flush = original }
})

test('a prepared route that would silently reduce the logged maxTokens cannot dispatch', async t => {
  const f = await fixture(t)
  f.model.contextWindow = 2200
  await assert.rejects(f.call({
    request: { ...f.options.request, maxOutputTokens: 2048 },
    allowedRoutes: [{ ...f.options.allowedRoutes[0], maxOutputTokens: 2048 }],
  }), /context|cap/)
  assert.equal(f.model.calls.length, 0)
})

test('a terminal max-tokens finish is chargeable even though its candidate is rejected', async t => {
  const f = await fixture(t)
  f.model.frames = [{ type: 'usage', usage }, { type: 'finish', reason: { kind: 'max-tokens' } }]
  await assert.rejects(f.call(), (error: Error & { usage?: unknown }) => {
    assert.match(error.message, /finish/)
    assert.deepEqual(error.usage, complete)
    return true
  })
})

test('duplicate JSON keys and foreign blocks cannot be hidden beside a valid candidate', async t => {
  const f = await fixture(t)
  assert.throws(() => parseCandidate('{"type":"edit",' + JSON.stringify(finding).slice(1)), /candidate/)
  f.model.frames.unshift({ type: 'block-start', index: 1, blockType: 'image' })
  await assert.rejects(f.call(), /stream|block/)
})

test('cancellation during the final gate still stops actual model dispatch', async t => {
  const f = await fixture(t)
  const cancel = new AbortController()
  await assert.rejects(f.call({ signal: cancel.signal, recheckAuth: (_, phase) => {
    if (phase === 'stream') cancel.abort()
    return true
  } }), { name: 'AbortError' })
  assert.equal(f.model.calls.length, 0)
})
