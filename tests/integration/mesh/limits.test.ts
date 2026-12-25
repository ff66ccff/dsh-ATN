import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { SubagentError, type SubagentActivation, type SubagentRunEndInfo, type SubagentRunInfo } from '@deepseek-ai/dsh-subagent'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import { MeshRuntime, type MeshNative } from '../../../src/mesh/runtime.ts'
import { host, Script } from './kernel.ts'

function barrier() {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  return { wait, release }
}

async function tree(t: TestContext, loseSecondReceipt = false) {
  const { ctx, cwd } = await host(t, 2)
  await ctx.plugin(Spawn)
  const model = new Script()
  ctx.llm.registerAdapter(['fixture'], model)
  const { agent: root } = await ctx.agents.create({
    sessionId: SessionId('root'), meta: { cwd }, agentOptions: { provider: 'fixture', model: 'script' },
  })
  const stop = new AbortController()
  let drain: Promise<void> | undefined
  const resources = {
    root, runId: 't3', maxActiveChildren: 2, maxStarts: 3, stopSignal: stop.signal,
    rootOf: (caller: Agent) => ctx.subagents.rootOf(caller),
    capacityOf: (caller: Agent) => ctx.subagents.capacityOf(caller),
    isStartRefusal: (error: unknown) => error instanceof SubagentError &&
      (error.code === 'DEPTH_EXCEEDED' || error.code === 'ACTIVATION_LIMIT_REACHED'),
    drain: (owner: Agent) => {
      owner.cancel({ kind: 'user' }, { keepInbox: true })
      drain = ctx.subagents.drainDescendants([owner])
      return drain
    },
  }
  const depth = ctx.subagents.resolveMaxDepth()
  assert.equal(depth, 2)
  assert.ok(ctx.subagents.capacityOf(root).limit > resources.maxActiveChildren)

  const entered = barrier(), finish = barrier()
  model.respond = async () => {
    entered.release()
    await finish.wait
    return { text: ['Done.'] }
  }
  const children: SubagentActivation[] = []
  const starts: SubagentRunInfo[] = []
  const ends: SubagentRunEndInfo[] = []
  const prompts: string[] = []
  const delivered: string[] = []
  const settlements: [string, string | undefined][] = []
  const running = () => ctx.subagents.capacityOf(root).running
  let peak = 0, calls = 0, created = 0, events = 0, steps = 0
  // DSH counts reserved, resident and stopping slots together, excluding the root.
  ctx.on('session/created', () => { created++; peak = Math.max(peak, running()) })
  ctx.on('subagent/start', info => { starts.push(info); peak = Math.max(peak, running()) })
  ctx.on('subagent/end', info => { ends.push(info) })
  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    const { source } = message
    if (source.kind === 'agent-message') {
      prompts.push(message.id)
      delivered.push(JSON.stringify(message.content))
    }
    if (agent === root && source.kind === 'subagent-settled') {
      settlements.push([source.senderSessionId, source.stopReason])
    }
  })
  ctx.on('session/event', (_, event) => {
    events++
    if (event.type === 'step/start') steps++
  })
  const native: MeshNative<Agent> = {
    resolveName: (caller, name, signal) => ctx.subagents.resolveName(caller, name, signal),
    sendMessage: (caller, id, content, signal) =>
      ctx.subagents.sendMessage(caller, SessionId(id), [...content] as ContentBlock[], { signal }),
    async startActivation({ parent, label, prompt, maxDepth, signal }) {
      calls++
      const child = await ctx.subagents.startActivation({
        provider: 'spawn', parent, label, prompt: [...prompt] as ContentBlock[], maxDepth, signal, delivery: 'parent',
      })
      children.push(child)
      if (loseSecondReceipt && children.length === 2) throw new Error('receipt lost')
      return child
    },
  }
  // The host supplies the tree policy and stable operation identity outside the model prompt.
  const mesh = new MeshRuntime<Agent>(native, {
    resources,
    actorOf: caller => ({ id: caller.id, workspaceId: 'w1', grantEpoch: 1 }),
    isCurrent: actor => ctx.agents.get(SessionId(actor.id)) !== undefined,
    actorById: id => ({ id, workspaceId: 'w1', grantEpoch: 1 }),
    canRead: () => true, canShare: () => true, read: () => 'fixture',
  })
  const invite = (caller: Agent, key: string, text: string) =>
    mesh.invite(caller, [{ type: 'text', text }], depth, new AbortController().signal, key)
  const seed = () => invite(root, 'request-1/0', 'Inspect dependencies.')
  const name = await seed()
  await entered.wait
  const first = children[0]
  const peer = ctx.agents.get(first.childId)!
  assert.equal(name, first.name)
  assert.deepEqual(model.requests.map(request => request.sessionId), [first.childId])
  assert.equal(ctx.subagents.rootOf(peer), root)
  assert.equal(running(), 1)
  assert.equal(ends.length, 0)
  assert.deepEqual(prompts, [first.messageId])

  const effects = () => ({
    calls, created, starts: starts.length, prompts: prompts.length, steps, requests: model.requests.length,
  })
  async function settle() {
    finish.release()
    const [result] = await Promise.all(children.map(child => child.result))
    await drain
    await root.whenIdle()
    await ctx.sessionPersistence.flush()
    assert.equal(running(), 0)
    assert.deepEqual(ends.map(e => e.runId).sort(), starts.map(s => s.runId).sort())
    assert.deepEqual(ends.filter(e => e.id === first.childId).map(e => e.stopReason), [result.stopReason])
    assert.deepEqual(settlements.filter(([id]) => id === first.childId), [[first.childId, result.stopReason]])
    return result.stopReason
  }
  return { root, peer, mesh, stop, invite, seed, name, settle, effects, running, delivered,
    peak: () => peak, events: () => events }
}

test('T3 root and descendant compete for the last slot, then replay after release creates nothing', async t => {
  const k = await tree(t)
  const go = barrier()
  const attempts = [k.root, k.peer].map(async (caller, i) => {
    await go.wait
    return k.invite(caller, 'request-2/' + i, 'Inspect the loader.')
  })
  go.release()
  const race = await Promise.allSettled(attempts)
  const occupied = k.running()
  const peak = k.peak()
  const during = k.effects()
  assert.equal(await k.settle(), 'completed')
  const before = { ...k.effects(), events: k.events() }
  const replay = await k.seed()
  const [collision] = await Promise.allSettled([k.invite(k.root, 'request-1/0', 'Different input.')])
  await k.settle()
  assert.deepEqual({
    outcomes: race.map(r => r.status).sort(), occupied, peak, during,
    sameReceipt: replay === k.name, collision: collision.status, after: { ...k.effects(), events: k.events() },
  }, {
    outcomes: ['fulfilled', 'rejected'], occupied: 2, peak: 2,
    during: { calls: 2, created: 2, starts: 2, prompts: 2, steps: 2, requests: 2 },
    sameReceipt: true, collision: 'rejected', after: before,
  })
  // A released slot is reusable. Rejection and replay spent no starts.
  await k.invite(k.root, 'request-3/0', 'Last start.')
  await k.settle()
  assert.equal(k.effects().starts, 3)
})

test('T3 cumulative starts include descendants and concurrent retries share one activation', async t => {
  const k = await tree(t)
  const retry = () => k.invite(k.peer, 'request-2/0', 'Inspect the loader.')
  const [first, second] = await Promise.all([retry(), retry()])
  await k.settle()
  await k.invite(k.root, 'request-3/0', 'Last start.')
  await k.settle()
  const full = { ...k.effects(), events: k.events() }
  const [over] = await Promise.allSettled([k.invite(k.root, 'request-4/0', 'Over budget.')])
  await k.settle()
  assert.deepEqual({
    same: first === second, starts: full.starts, outcome: over.status, after: { ...k.effects(), events: k.events() },
  }, { same: true, starts: 3, outcome: 'rejected', after: full })
})

test('T3 tree stop rejects a fresh invite signal while the accepted child still settles once', async t => {
  const k = await tree(t)
  const before = k.effects()
  const fresh = new AbortController().signal
  const sending = k.mesh.send(k.peer, 'lead', 'Follow up.', undefined, fresh)
  k.stop.abort()
  const late = await Promise.allSettled([
    k.invite(k.root, 'request-3/0', 'Review the release.'),
    k.mesh.open(k.root, { id: 'peer', version: '1' }, fresh),
    sending,
  ])
  const reason = await k.settle()
  assert.equal(await k.mesh.drainResult, 'drained')
  await assert.rejects(k.seed(), { name: 'AbortError' })
  assert.deepEqual({ outcomes: late.map(r => r.status), reason, effects: k.effects() },
    { outcomes: ['rejected', 'rejected', 'rejected'], reason: 'aborted', effects: before })
})

for (const path of ['caller abort', 'native depth refusal'] as const) {
  test(`T3 ${path} before acceptance costs no slot or start`, async t => {
    const k = await tree(t)
    const before = { ...k.effects(), events: k.events() }
    const controller = new AbortController()
    const maxDepth = path === 'caller abort' ? 2 : 1
    const attempt = k.mesh.invite(k.peer, [{ type: 'text', text: 'Check.' }],
      maxDepth, controller.signal, 'request-2/0')
    if (path === 'caller abort') controller.abort()
    await assert.rejects(attempt, path === 'caller abort' ? { name: 'AbortError' } : { code: 'DEPTH_EXCEEDED' })
    const [collision] = await Promise.allSettled([
      k.mesh.invite(k.peer, [{ type: 'text', text: 'Changed after refusal.' }],
        maxDepth, new AbortController().signal, 'request-2/0'),
    ])
    const after = { ...k.effects(), events: k.events() }
    const [next] = await Promise.allSettled([k.invite(k.peer, 'request-3/0', 'Retry with permission.')])
    await k.settle()
    assert.equal(collision.status, 'rejected')
    // Only the original depth refusal entered DSH. A changed payload must never reach it.
    assert.deepEqual(after, { ...before, calls: before.calls + Number(path === 'native depth refusal') })
    assert.equal(next.status, 'fulfilled')
    await k.invite(k.root, 'request-4/0', 'Last start.')
    await k.settle()
    assert.equal(k.effects().starts, 3)
  })
}

test('T3 the stable key and the native inbox use the same invite snapshot', async t => {
  const k = await tree(t)
  const question = { type: 'text', text: 'Check original.' }
  const first = k.mesh.invite(k.root, [question], 2, new AbortController().signal, 'request-2/0')
  question.text = 'Changed after submission.'
  const name = await first
  await k.settle()
  assert.equal(await k.invite(k.root, 'request-2/0', 'Check original.'), name)
  assert.equal(k.delivered.length, 2)
  assert.match(k.delivered[1], /Check original\./)
  assert.doesNotMatch(k.delivered[1], /Changed after submission/)
})

test('T3 lost receipt after real inbox acceptance never causes a second activation', async t => {
  const k = await tree(t, true)
  const retry = () => k.invite(k.root, 'request-2/0', 'Check once.')
  await assert.rejects(retry(), /receipt lost/)
  await k.settle()
  const before = { ...k.effects(), events: k.events() }
  assert.equal(before.starts, 2)
  assert.equal(before.prompts, 2)
  await assert.rejects(retry())
  assert.deepEqual({ ...k.effects(), events: k.events() }, before)
})
