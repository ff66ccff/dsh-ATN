import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, isAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import * as NativeTools from '@deepseek-ai/dsh-tool-agent-team'
import { meshTeamTools } from '../../../src/mesh/dsh/team.ts'
import { MeshRuntime } from '../../../src/mesh/runtime.ts'
import { fixtureActors, host, Script, type Reply } from './kernel.ts'
import { body, peerResources, PointReads, ref, registerPeerControls } from './peer-kernel.ts'

type Host = Awaited<ReturnType<typeof host>>['ctx']
export const done = { text: ['Done.'] }
export const item = { subject: 'T4 public title', description: 'T4-BOARD-BODY' }
export const call = (name: string, args: object): Reply => ({ call: { name, args } })

async function install(ctx: Host, native: boolean, authorize: (caller: Agent) => boolean) {
  // The fixture permits only this synthetic record and checks the calling agent separately.
  if (!native) return ctx.tools.include(meshTeamTools(ctx, (caller, record) =>
    authorize(caller) && record.subject === item.subject && record.description === item.description))
  const plugin = await ctx.plugin(NativeTools)
  return () => plugin.dispose()
}

export async function team(t: TestContext, native = false, authorize: (caller: Agent) => boolean = () => true) {
  const { ctx, cwd, logs } = await host(t, 2)
  await ctx.plugin(PointReads)
  await ctx.plugin(Spawn)
  const model = new Script()
  ctx.llm.registerAdapter(['fixture'], model)
  // The provider can receive a new object after DSH projects tool history.
  const loops: string[] = []
  ctx.on('llm/stream', async function* (request, next) {
    if (isAgentLoopRequest(request) && request.sessionId) loops.push(request.sessionId)
    yield* next()
  })
  const errors: string[] = []
  const notices: string[] = []
  const changes: string[] = []
  ctx.on('agent/error', ({ error }) => { errors.push(String(error)) })
  ctx.on('subagent/start', () => { notices.push('start') })
  ctx.on('agent/inbox/inserted', ({ message }) => { notices.push(message.source.kind) })
  ctx.on('agent/inbox/claimed', ({ message }) => { notices.push('claim-' + message.source.kind) })
  ctx.on('session/event', (_, event) => {
    if (event.type === 'team/task') changes.push(event.data.task.id)
    if (event.type === 'tool/result' && event.data.meta) notices.push(JSON.stringify(event.data.meta))
  })

  const agentOptions = { provider: 'fixture', model: 'script' }
  const id = SessionId('t4-root')
  let handle = await ctx.agents.create({ sessionId: id, meta: { cwd }, agentOptions })
  const resources = peerResources(ctx, handle.agent, 't4')
  const mesh = new MeshRuntime<Agent>({
    resolveName: (a, name, signal) => ctx.subagents.resolveName(a, name, signal),
    sendMessage: (a, id, content, signal) =>
      ctx.subagents.sendMessage(a, SessionId(id), content as never, { signal }),
    startActivation: async ({ parent, label, prompt, maxDepth, signal }) => {
      const child = await ctx.subagents.startActivation({
        provider: 'spawn', parent, label, prompt: prompt as never, maxDepth, signal, delivery: 'caller',
      })
      child.result.catch(e => errors.push(String(e)))
      return child
    },
  }, {
    resources,
    ...fixtureActors(ctx, resources.runId, 'fixture'),
    canInvite: (_, prompt) => !JSON.stringify(prompt).includes(body),
    canShareText: (_, __, text) => !text.includes(body),
    isCurrent: a => !!ctx.agents.get(SessionId(a.id)),
    canRead: () => true, canShare: () => false,
    read: r => r.id === ref.id && r.version === ref.version ? body : undefined,
  })
  registerPeerControls(ctx, mesh, false, errors, { resolve() {} })
  let remove = await install(ctx, native, authorize)
  async function resume() {
    await handle.dispose()
    handle = await ctx.agents.resume({ resumeSessionId: id, agentOptions })
    resources.root = handle.agent
  }
  async function remount() {
    await remove()
    remove = await install(ctx, native, authorize)
  }
  async function run(...replies: Reply[]) {
    const before = model.requests.length
    const { agent } = handle
    if (!model.respond) model.queue.push(...(replies.length ? replies : [done]))
    agent.send(createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text: 'Inspect.' }],
    }), 'next-turn', true)
    await agent.whenIdle()
    while (await ctx.subagents.waitForTreeWork(agent)) await agent.whenIdle()
    assert.deepEqual(errors, [], logs.join('\n'))
    assert.deepEqual(model.queue, [])
    const requests = model.requests.slice(before)
    assert.ok(requests.length)
    assert.deepEqual(requests.map(r => r.sessionId), loops.slice(before))
    return requests
  }
  return {
    ctx, model, changes, notices, run, resume, remount,
    get root() { return handle.agent },
    get usage() { return resources.ledger.totalsAt({ treeId: id, runId: resources.runId }) },
    enable: (value: boolean) => ctx.agentTeams.setEnabled(handle.agent, value),
    projection: () => ctx.sessionProjections.getProjections(handle.agent.session).values.agentTeam!,
  }
}
