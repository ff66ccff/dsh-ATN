import assert from 'node:assert/strict'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { SubagentError, type SubagentActivation, type SubagentRunEndInfo, type SubagentRunInfo } from '@deepseek-ai/dsh-subagent'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import { ResourceLedger } from '../../../src/mesh/ledger/index.ts'
import { MeshRuntime, type MeshNative } from '../../../src/mesh/runtime.ts'
import { fixtureActors, host, Script, type FixtureScope } from './kernel.ts'

export function barrier() {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  return { wait, release }
}

export async function tree(t: FixtureScope, { requests = 12, loseSecondReceipt = false, loseSendReceipt = false } = {}) {
  const { ctx, cwd } = await host(t, 2)
  await ctx.plugin(Spawn)
  const model = new Script()
  ctx.llm.registerAdapter(['fixture'], model)
  const { agent: root } = await ctx.agents.create({
    sessionId: SessionId('root'), meta: { cwd }, agentOptions: { provider: 'fixture', model: 'script' },
  })
  const stop = new AbortController()
  let drain: Promise<void> | undefined
  const ledger = new ResourceLedger({
    limits: { tokens: 0, requests, derivations: 3, childSlots: 2, externalCost: 0 },
  })
  const totals = (actor?: Agent) => ledger.totalsAt({
    treeId: root.id, runId: 't3', actorId: actor?.id,
  })
  const entries: [string, number, number][] = []
  function entering(op: string) {
    const { held } = totals()
    entries.push([op, held.requests, held.childSlots])
  }
  const resources = {
    root, runId: 't3', ledger, stopSignal: stop.signal,
    rootOf: (caller: Agent) => ctx.subagents.rootOf(caller),
    capacityOf: (caller: Agent) => ctx.subagents.capacityOf(caller),
    isStartRefusal: (error: unknown) => error instanceof SubagentError &&
      (error.code === 'DEPTH_EXCEEDED' || error.code === 'ACTIVATION_LIMIT_REACHED'),
    isSendRefusal: (error: unknown) => error instanceof SubagentError && error.code === 'UNAUTHORIZED',
    drain: (owner: Agent) => {
      owner.cancel({ kind: 'user' }, { keepInbox: true })
      drain = ctx.subagents.drainDescendants([owner])
      return drain
    },
  }
  const depth = ctx.subagents.resolveMaxDepth()
  assert.equal(depth, 2)
  assert.ok(ctx.subagents.capacityOf(root).limit > ledger.snapshot().limits.childSlots)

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
    resolveName(caller, name, signal) {
      entering('resolve')
      return ctx.subagents.resolveName(caller, name, signal)
    },
    async sendMessage(caller, id, content, signal) {
      entering('send')
      const receipt = await ctx.subagents.sendMessage(caller, SessionId(id), [...content] as ContentBlock[], { signal })
      if (loseSendReceipt) throw new Error('send receipt lost')
      return receipt
    },
    async startActivation({ parent, label, prompt, maxDepth, signal }) {
      entering('invite')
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
    ...fixtureActors(ctx, resources.runId, 'w1'),
    isCurrent: actor => ctx.agents.get(SessionId(actor.id)) !== undefined,
    canInvite: () => true, canShareText: () => true,
    canRead: () => true, canShare: () => true,
    read(ref) {
      entering('read')
      return ref.id === 'peer' ? 'fixture' : undefined
    },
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
  return { ctx, model, root, peer, mesh, stop, invite, seed, name, settle, effects, running, delivered, ledger, entries, totals,
    completed: () => ends.filter(e => e.stopReason === 'completed').length,
    peak: () => peak, events: () => events }
}
