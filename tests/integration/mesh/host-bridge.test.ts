import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import { SessionId, type SessionEventInput } from '@deepseek-ai/dsh-session'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { createHostBridge, type HostCapabilityReport } from '../../../src/mesh/dsh/host-bridge.ts'
import { boot } from './kernel.ts'
import { observerHost, target } from './observer-host.ts'

test('native hooks and handles do not imply atomic admission', async t => {
  const { ctx } = await boot(t)
  const bridge = createHostBridge(ctx)
  const report: HostCapabilityReport = bridge.capabilities
  assert.equal(report.tierB.wholeTurnAtomicRollback, false)
  assert.deepEqual(report.tierB.unsupported, ['H01', 'H02', 'H03', 'H04', 'H05', 'H06', 'H07', 'H08', 'H09'])
  assert.ok(Object.isFrozen(report.tierB.unsupported))
  assert.equal(report.tierA.validatedSessionBatch, true)
  assert.equal(bridge.subagents?.rootOf(ctx.agents.list()[0]).id, 'root')
  assert.equal(bridge.agentTeams?.isEnabled(ctx.agents.list()[0]), false)
})

test('pre-step rejects before step/start and model dispatch, leaving turn/start visible', async t => {
  const { ctx, enqueue, run, events, model } = await boot(t)
  const bridge = createHostBridge(ctx)
  const remove = bridge.onPreStep(async () => ({ kind: 'reject' }))
  enqueue()
  await run()
  assert.ok(events.some(event => event.type === 'turn/start'))
  assert.ok(!events.some(event => event.type === 'step/start'))
  assert.equal(model.requests.length, 0)
  remove()
  const seen: string[] = []
  bridge.onModelStream(async function* (_, next) {
    for await (const chunk of next()) {
      seen.push(chunk.type)
      yield chunk
    }
  })
  enqueue()
  await run({ text: ['ok'] })
  assert.ok(seen.includes('text-delta'))
  assert.equal(model.requests.length, 1)
})

const delivery = { call: { name: 'fixture_deliver', args: { text: 'test', refs: [] } } }
for (const kind of ['deny', 'ask'] as const) {
  test('pre-tool ' + kind + ' without approval prevents body dispatch but records tool/call', async t => {
    const { ctx, enqueue, run, dispatches, events } = await boot(t)
    createHostBridge(ctx).onPreTool(async () => ({ kind, reason: 'approval required' }))
    enqueue()
    await run(delivery, { text: ['done'] })
    assert.equal(dispatches.length, 0)
    assert.ok(events.some(event => event.type === 'tool/call'))
    assert.ok(events.some(event => event.type === 'tool/result' && event.data.message.isError))
  })
}

for (const block of [false, true]) {
  test('post-tool ' + (block ? 'block' : 'replace') + ' changes the result after body execution', async t => {
    const { ctx, enqueue, run, dispatches, events } = await boot(t)
    createHostBridge(ctx).onPostTool(async () => block
      ? { kind: 'block', feedback: [{ type: 'text', text: 'blocked' }] }
      : { kind: 'accept', value: 'replacement' })
    enqueue()
    await run(delivery)
    assert.equal(dispatches.length, 1)
    const result = events.find(event => event.type === 'tool/result')
    assert.ok(result && result.type === 'tool/result')
    assert.equal(!!result.data.message.isError, block)
    assert.match(JSON.stringify(result.data.message.content), block ? /blocked/ : /replacement/)
  })
}

test('native append validates the entire batch before projection publication', async t => {
  const { ctx, agent } = await observerHost(t)
  const bridge = createHostBridge(ctx)
  const handle = await bridge.registerProjection({
    key: 'bridgeSelections', stateVersion: 1, stateSchema: z.number(),
    init: () => 0, apply: (n, e) => n + Number(e.type === 'agent-preset/selected'),
  })
  const session = agent.session
  const before = handle.stateOf(session)
  const row: SessionEventInput = ['agent-preset/selected', { agentPreset: 'autonomous-mesh' }]
  const invalid = [row, row]
  delete invalid[1]
  assert.throws(() => bridge.appendBatch(session, invalid))
  assert.equal(handle.stateOf(session), before)
  const committed = bridge.appendBatch(session, [row, row])
  assert.equal(committed.length, 2)
  assert.equal(handle.stateOf(session), before + 2)
})

test('Typert controls use @Remote resource admission, namespace and fiber disposal', async t => {
  const { ctx, owner, denied, rpc } = await observerHost(t)
  class Controls extends TypertRemoteService {
    static inject = ['sessions', 'agentPresets']
    constructor(ctx: Context) { super(ctx, 'bridgeProbe') }
    @Remote({ resources: { session: request => SessionId(request.sessionId) } })
    selected(request: { sessionId: string }) {
      const session = this.ctx.sessions.get(SessionId(request.sessionId))
      return session && this.ctx.agentPresets.presetForSession(session)
    }
  }
  const fiber = await createHostBridge(ctx).mountControls(Controls)
  const call = async (peer: typeof owner) => JSON.parse(await rpc(peer, { request: target }, 'bridgeProbe/selected')).result
  assert.deepEqual(await call(owner), { ok: true, value: 'autonomous-mesh' })
  assert.equal((await call(denied)).error.code, 'remote-access/denied')
  await fiber.dispose()
  await assert.rejects(ctx.typertGateway.invoke({
    peer: owner, namespace: 'bridgeProbe', method: 'selected', args: { request: target },
  }), { code: 'gateway/invocation-unavailable' })
})
