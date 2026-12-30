import assert from 'node:assert/strict'
import test from 'node:test'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import { host, hostProbe, Script } from './kernel.ts'

test('T3 host stop — a late wake cannot turn an in-flight settlement into new root work', hostProbe, async t => {
  const { ctx, cwd } = await host(t)
  await ctx.plugin(Spawn)
  const model = new Script()
  ctx.llm.registerAdapter(['fixture'], model)
  const { agent: root } = await ctx.agents.create({
    sessionId: SessionId('root'), meta: { cwd }, agentOptions: { provider: 'fixture', model: 'script' },
  })
  let entered!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  const finish = new Promise<void>(resolve => { release = resolve })
  model.respond = async () => {
    entered()
    await finish
    return { text: ['Done.'] }
  }
  const child = await ctx.subagents.startActivation({
    provider: 'spawn', parent: root, label: 'Peer', delivery: 'parent',
    signal: new AbortController().signal, maxDepth: ctx.subagents.resolveMaxDepth(),
    prompt: [{ type: 'text', text: 'Check the version.' }],
  })
  await started
  const occupied = ctx.subagents.capacityOf(root).running
  root.cancel({ kind: 'user' }, { keepInbox: true })
  const drain = ctx.subagents.drainDescendants([root])
  release()
  await drain
  const result = await child.result
  assert.equal(occupied, 1)
  assert.equal(result.stopReason, 'aborted')
  assert.equal(ctx.subagents.capacityOf(root).running, 0)
  assert.deepEqual(model.requests.map(r => r.sessionId), [child.childId])
  assert.equal(root.inbox.nextTurn.length, 0)
  assert.equal(root.inbox.nextStep.length, 1)
  const [notice] = root.inbox.nextStep
  assert.equal(notice.source.kind, 'subagent-settled')
  assert.equal(notice.source.senderSessionId, child.childId)
  assert.equal(notice.source.stopReason, result.stopReason)

  // No new input or run. Only the host's own settlement is pending.
  const before = root.session.seq
  root.wake()
  await root.whenIdle()
  await ctx.sessionPersistence.flush()
  assert.deepEqual({
    requests: model.requests.slice(1).map(r => r.sessionId),
    events: (await root.session.readEvents(before)).map(e => e.type),
  }, { requests: [], events: [] })
})
