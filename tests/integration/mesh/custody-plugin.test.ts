import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { MemoryNetworkStore } from '../../../src/domain.ts'
import type { CustodyPolicy } from '../../../src/mesh/custody/guard.ts'
import { createHostAgent, bootKernel, drive } from '../../fixtures/kernel.ts'
import { makeChain } from '../../fixtures/network.ts'

const secret = '[source:secret@1]'
const denied = 'evidence-not-owned'
const policy: CustodyPolicy = { maxBytes: 100_000, current: () => true, owns: () => false }

async function setup(t: TestContext, indexed = true) {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-mesh-custody-'))
  const kernel = await bootKernel(scratch, {
    store: new MemoryNetworkStore([
      makeChain(['entry'], { id: 'mesh-net' }),
      makeChain(['other'], { id: 'other-net', entrySessionId: 'session-other' }),
    ]),
  })
  t.after(async () => {
    try { await kernel.ctx.fiber.dispose() } finally { await rm(scratch, { recursive: true, force: true }) }
  })
  const agent = await createHostAgent(kernel, 'session-entry')
  if (indexed) await kernel.atn.findBySessionId(agent.id)
  const frames: string[] = []
  const errors: unknown[] = []
  const downstream: string[] = []
  kernel.ctx.on('agent/assistant-stream', ({ frame }) => { frames.push(frame.type) })
  kernel.ctx.on('agent/error', ({ error }) => { errors.push(error) })
  kernel.ctx.on('llm/stream', (request, next) => {
    downstream.push(String(request.sessionId))
    return next()
  })
  return { ...kernel, agent, frames, errors, downstream }
}

function assertRefused(k: Awaited<ReturnType<typeof setup>>) {
  assert.deepEqual(k.frames, ['start', 'end'])
  assert.equal(k.errors.length, 1)
  const [error] = k.errors
  assert.ok(error instanceof Error)
  assert.equal(error.message, denied)
  assert.equal(error.cause, undefined)
  const events = k.agent.session.snapshotEvents()
  assert.ok(events.some(event => event.type === 'assistant/attempt'))
  assert.ok(events.some(event => event.type === 'turn/end'))
  assert.ok(!events.some(event => event.type === 'assistant/message' || event.type === 'tool/call'))
}

test('installed Mesh custody blocks a real Agent request before provider dispatch', async t => {
  const k = await setup(t)
  const checks: string[] = []
  k.atn.installMeshCustody('mesh-net', {
    ...policy, maxBytes: 16_384,
    owns: (_, channel) => { checks.push(channel); return false },
  })
  await drive(k.agent, secret)
  assert.deepEqual(checks, ['history'])
  assert.deepEqual(k.downstream, [])
  assert.equal(k.model.requests.length, 0)
  assertRefused(k)
})

test('installed Mesh custody blocks an unowned provider payload before adapter dispatch', async t => {
  const k = await setup(t)
  k.ctx.tools.register({
    name: 'mesh_custody_secret', description: secret,
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'string' as const }, render: (_value, value) => [{ type: 'text', text: String(value) }] },
    async execute() { return 'ok' },
  })
  const checks: string[] = []
  k.atn.installMeshCustody('mesh-net', {
    ...policy, owns: (_, channel) => { checks.push(channel); return false },
  })
  await drive(k.agent, 'public')
  assert.deepEqual(checks, ['provider'])
  assert.deepEqual(k.downstream, [])
  assert.equal(k.model.requests.length, 0)
  assertRefused(k)
})

test('installed Mesh custody buffers the real provider stream before Agent publication', async t => {
  const k = await setup(t)
  let dispatched = 0
  k.model.stream = async function* () {
    dispatched++
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'prefix [source:sec' }
    yield { type: 'text-delta', index: 0, text: 'ret@1]' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'prefix ' + secret } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  k.atn.installMeshCustody('mesh-net', { ...policy, maxBytes: 16_384 })
  await drive(k.agent, 'public')
  assert.equal(dispatched, 1)
  assertRefused(k)
  assert.ok(!JSON.stringify(k.agent.session.snapshotEvents()).includes(secret))
  assert.equal((await k.atn.network('mesh-net')).stepsUsed, 1)
  assert.ok(await k.ctx.sessions.flush(k.agent.session))
  await k.ctx.sessionPersistence.flush()
  const files = await readdir(join(k.scratch, 'sessions'), { recursive: true, withFileTypes: true })
  const logs = files.filter(file => file.name.endsWith('.jsonl'))
  assert.equal(logs.length, 1)
  const log = await readFile(join(logs[0].parentPath, logs[0].name), 'utf8')
  assert.match(log, /"assistant\/attempt"/)
  assert.match(log, /"turn\/end"/)
  assert.ok(!log.includes('prefix [source:sec') && !log.includes(secret))
})

test('owned history passes in order and revoked history cannot be reinjected on the next turn', async t => {
  const k = await setup(t)
  let valid = true
  const checks = new Set<string>()
  k.atn.installMeshCustody('mesh-net', {
    ...policy,
    current: channel => { checks.add(channel); return valid },
    owns: claim => claim.id === 'secret' && claim.version === '1',
  })
  await drive(k.agent, secret)
  assert.deepEqual([...checks], ['history', 'provider', 'stream'])
  assert.deepEqual(k.frames, ['start', 'chunk', 'chunk', 'chunk', 'chunk', 'end'])
  assert.ok(k.agent.session.snapshotEvents().some(event => event.type === 'assistant/message'))
  valid = false
  await drive(k.agent, 'public')
  assert.deepEqual(k.downstream, [k.agent.id])
  assert.equal(k.model.requests.length, 1)
  assert.deepEqual(k.errors.map(error => String(error)), ['Error: ' + denied])
})

test('cold network membership is protected while another network and uninstalled calls pass through', async t => {
  const k = await setup(t, false)
  const remove = k.atn.installMeshCustody('mesh-net', policy)
  assert.throws(() => k.atn.installMeshCustody('mesh-net', policy), /already installed/)
  assert.equal(k.atn.networkForSession(k.agent.id), undefined)
  await drive(k.agent, secret)
  assertRefused(k)
  const other = await createHostAgent(k, 'session-other')
  await drive(other, secret)
  remove()
  await drive(k.agent, secret)
  assert.deepEqual(k.model.requests.map(r => r.sessionId), [other.id, k.agent.id])
})

test('without an installation the original synchronous waterfall is untouched', async t => {
  const k = await setup(t)
  const request = { provider: 'atn-script', model: 'deterministic', messages: [], sessionId: k.agent.id }
  k.ctx.llm.stream(request)
  assert.deepEqual(k.downstream, [k.agent.id])
  k.atn.installMeshCustody('mesh-net', policy)()
  k.ctx.llm.stream(request)
  assert.deepEqual(k.downstream, [k.agent.id, k.agent.id])
})

test('an auxiliary request checks historical declarations before calling any downstream listener', async t => {
  const k = await setup(t)
  const checks: string[] = []
  k.atn.installMeshCustody('mesh-net', {
    ...policy, owns: (_, channel) => { checks.push(channel); return false },
  })
  const tool = Object.freeze({ name: 'old', description: secret, parameters: Object.freeze({}) })
  const request = {
    provider: 'atn-script', model: 'deterministic', messages: [], sessionId: k.agent.id,
    toolHistory: Object.freeze({ tools: Object.freeze([tool]), updates: Object.freeze([]) }),
  }
  Object.freeze(request.messages)
  const chunks = k.ctx.llm.stream(Object.freeze(request))
  await assert.rejects(chunks[Symbol.asyncIterator]().next(), { message: denied })
  assert.deepEqual(checks, ['provider'])
  assert.deepEqual(k.downstream, [])
  assert.equal(k.model.requests.length, 0)
})

test('the host dispatches the original options, so guarded auxiliary data must be immutable', async t => {
  const k = await setup(t)
  k.atn.installMeshCustody('mesh-net', policy)
  const request = { provider: 'atn-script', model: 'deterministic', messages: [], sessionId: k.agent.id }
  const first = () => k.ctx.llm.stream(request)[Symbol.asyncIterator]().next()
  await assert.rejects(first(), { message: denied })
  Object.freeze(request)
  await assert.rejects(first(), { message: denied })
  assert.deepEqual(k.downstream, [])
  Object.freeze(request.messages)
  assert.equal((await first()).value.type, 'block-start')
  assert.deepEqual(k.downstream, [k.agent.id])
})

test('shutdown keeps the binding closed while active work drains', async t => {
  const k = await setup(t)
  k.atn.installMeshCustody('mesh-net', policy)
  const request = { provider: 'atn-script', model: 'deterministic', messages: [], sessionId: k.agent.id }
  Object.freeze(request.messages)
  const closing = k.atn.shutdown()
  const chunks = k.ctx.llm.stream(Object.freeze(request))
  await assert.rejects(chunks[Symbol.asyncIterator]().next(), { message: denied })
  await closing
  assert.deepEqual(k.downstream, [])
})

test('withdrawal during buffered playback stops the next chunk', async t => {
  const k = await setup(t)
  const remove = k.atn.installMeshCustody('mesh-net', policy)
  const request = { provider: 'atn-script', model: 'deterministic', messages: [], sessionId: k.agent.id }
  Object.freeze(request.messages)
  const stream = k.ctx.llm.stream(Object.freeze(request))[Symbol.asyncIterator]()
  assert.equal((await stream.next()).value.type, 'block-start')
  remove()
  await assert.rejects(stream.next(), { message: denied })
})

test('the provider check rejects accessors without invoking them or serializing the request', async t => {
  const k = await setup(t)
  k.atn.installMeshCustody('mesh-net', policy)
  let reads = 0
  const chunks = k.ctx.llm.stream(Object.freeze({
    provider: 'atn-script', model: 'deterministic', messages: [], sessionId: k.agent.id,
    get system() { reads++; return 'public' },
  }))
  await assert.rejects(chunks[Symbol.asyncIterator]().next(), { message: denied })
  assert.equal(reads, 0)
  assert.deepEqual(k.downstream, [])
})

test('removing and reinstalling the same policy cannot release an in-flight batch or reuse an old disposer', async t => {
  const k = await setup(t)
  const remove = k.atn.installMeshCustody('mesh-net', policy)
  k.ctx.on('llm/stream', async function* (_, next) {
    yield* next()
    remove()
    k.atn.installMeshCustody('mesh-net', policy)
    remove()
  })
  await drive(k.agent, 'public')
  assertRefused(k)
  await drive(k.agent, secret)
  assert.equal(k.model.requests.length, 1)
  assert.equal(k.errors.length, 2)
})

test('synchronous downstream failures never expose unowned error causes to Agent or history', async t => {
  const k = await setup(t)
  k.atn.installMeshCustody('mesh-net', policy)
  k.ctx.on('llm/stream', () => { throw new Error('failed', { cause: new Error(secret) }) })
  await drive(k.agent, 'public')
  assertRefused(k)
  assert.ok(!JSON.stringify(k.agent.session.snapshotEvents()).includes(secret))
})

test('ordinary middleware failures retain their checked message without forwarding arbitrary metadata', async t => {
  const k = await setup(t)
  const checks = new Set<string>()
  k.atn.installMeshCustody('mesh-net', {
    ...policy, current: channel => { checks.add(channel); return true },
  })
  k.ctx.on('llm/stream', async function* (_, next) {
    yield* next()
    throw Object.assign(new Error('provider unavailable'), { metadata: secret })
  })
  await drive(k.agent, 'public')
  assert.deepEqual(k.frames, ['start', 'end'])
  assert.deepEqual([...checks], ['history', 'provider', 'stream', 'diagnostic', 'error'])
  const [error] = k.errors
  assert.ok(error instanceof Error)
  assert.equal(error.message, 'provider unavailable')
  assert.ok(!('metadata' in error))
})

test('a clean adapter failure reaches the host error handler and a retry is checked again', async t => {
  const k = await setup(t)
  let valid = true
  const failures: string[] = []
  k.atn.installMeshCustody('mesh-net', { ...policy, current: () => valid })
  k.model.stream = async function* () { throw new Error('provider unavailable') }
  k.ctx.on('agent/request-finish', async ({ reason }, next) => {
    if (reason.kind !== 'error') return next()
    failures.push(reason.failure.message)
    if (!valid) return next()
    valid = false
    return { kind: 'retry' }
  })
  await drive(k.agent, 'public')
  assert.deepEqual(failures, ['provider unavailable'])
  assert.deepEqual(k.downstream, [k.agent.id])
  assert.deepEqual(k.frames, ['start', 'chunk', 'end', 'start', 'end'])
  assert.deepEqual(k.errors.map(String), ['Error: ' + denied])
})

test('a terminal failure containing an unowned claim cannot reach the retry handler', async t => {
  const k = await setup(t)
  // A stream grant alone does not authorize the failure or diagnostic sinks.
  k.atn.installMeshCustody('mesh-net', { ...policy, owns: (_, channel) => channel === 'stream' })
  k.model.stream = async function* () { throw new Error(secret) }
  let failures = 0
  k.ctx.on('agent/request-finish', ({ reason }, next) => {
    if (reason.kind === 'error' || reason.kind === 'aborted') failures++
    return next()
  })
  await drive(k.agent, 'public')
  assertRefused(k)
  assert.equal(failures, 0)
  assert.ok(!JSON.stringify(k.agent.session.snapshotEvents()).includes(secret))
})
