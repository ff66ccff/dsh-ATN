import { realpathSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-remote-access'
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'
import { Remote, TypertRemoteService, type PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import type { ControlAction, Review } from '../kernel/index.ts'
import type { MeshSettings } from '../preset.ts'
import { createHostBridge } from './host-bridge.ts'
import { NativeRun, parseAlias, type RunOptions } from './native-run.ts'

export const projectionKey = 'dsh-atn:mesh-v2'
export const remoteResource = 'dsh-atn/mesh-v2'

// Structural boundary shared with Mission Control without importing the client.
export interface MeshMissionControlSnapshot extends ReturnType<NativeRun['snapshot']> {}
interface Epochs { grantEpoch: number, loginEpoch: number }
interface Binding extends Epochs {
  origin: 'local' | 'remote' | 'api'
  workspaceId: string
  rootId: string
  runId: string
  cwd: string
  sessions: ReadonlySet<string>
}
export interface MeshV2Authority {
  connectionOf(peer: PeerScope): Binding | undefined
  currentEpochs(peer: PeerScope): Epochs | undefined
}
declare module '@deepseek-ai/cordis' {
  interface Context { meshV2Authority: MeshV2Authority }
}
declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap { 'plugin:dsh-atn/mesh-update': { version: 1 } }
}
declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    'dsh-atn:mesh-v2': SessionProjectionSummaryExcluded<MeshMissionControlSnapshot> | null
  }
}

const id = z.string().trim().min(1).max(128)
const actionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.enum(['pause', 'resume', 'retire', 'wake']), actorId: id }),
  z.strictObject({ type: z.enum(['approveMerge', 'abortMerge']), workspaceId: id }),
  z.strictObject({ type: z.literal('switchModel'), actorId: id, model: id,
    effort: z.enum(['low', 'medium', 'high', 'max']), reason: z.string().trim().min(1) }),
  z.strictObject({ type: z.literal('overrideRoute'), mode: z.enum(['mesh', 'solo']) }),
  z.strictObject({ type: z.literal('stopAll') }),
  z.strictObject({ type: z.literal('postBoard'), channel: id, body: z.string().max(4096),
    mentions: z.array(id).max(8), evidenceIds: z.array(id).max(4) }),
])
export type MeshMissionControlAction = z.infer<typeof actionSchema>

interface Reviewed {
  run: NativeRun
  loginEpoch: number
  grantEpoch: number
  reviews: Map<string, Review>
}

function toControl(input: MeshMissionControlAction, reviewed?: Map<string, Review>): ControlAction {
  switch (input.type) {
    case 'stopAll': return { kind: 'stopAll' }
    case 'overrideRoute': return { kind: input.type, mode: input.mode }
    case 'switchModel': return { kind: input.type, id: input.actorId, route: { model: input.model, effort: input.effort } }
    case 'abortMerge': return { kind: input.type, id: input.workspaceId }
    case 'approveMerge': {
      const review = reviewed?.get(input.workspaceId)
      if (!review) throw new Error('review-required')
      reviewed!.delete(input.workspaceId)
      return { kind: input.type, id: input.workspaceId, review }
    }
    case 'postBoard': {
      const mentions = input.mentions.filter(name => !input.body.split(/\s+/).includes('@' + name))
      const text = [...mentions.map(name => '@' + name), input.body].join(' ')
      return { kind: input.type, post: { topic: input.channel, text, refs: input.evidenceIds.map(parseAlias) } }
    }
    default: return { kind: input.type, id: input.actorId }
  }
}

function notification() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { resolve, promise }
}

class Controls extends TypertRemoteService {
  static inject = ['meshV2', 'sessions', 'remoteAccess']
  private readonly reviewed = new WeakMap<PeerScope, Reviewed>()
  constructor(ctx: Context) { super(ctx, 'meshV2Controls', { namespace: 'dsh-atn' }) }

  private access(sessionId: string) {
    const call = this.ctx.invocation
    if (!call || call.service !== 'meshV2Controls' || call.signal.aborted || call.peer.signal.aborted ||
      call.peer.principal.kind !== 'owner') throw new Error('forbidden')
    const source = this.ctx.get('meshV2Authority') ?? this.ctx.get('meshObserverSource')
    const grant = source?.connectionOf(call.peer)
    const current = source?.currentEpochs(call.peer)
    const session = this.ctx.sessions.get(SessionId(sessionId))
    const run = this.ctx.meshV2.find(sessionId)
    if (!session || !run || run.root.session !== session || !run.live(run.root) ||
      !this.ctx.remoteAccess.allows({ kind: 'session', id: session.id }) ||
      !current || grant?.origin !== 'local' || !grant.sessions.has(sessionId) ||
      !Number.isSafeInteger(grant.grantEpoch) || !Number.isSafeInteger(grant.loginEpoch) ||
      grant.grantEpoch !== current.grantEpoch || grant.loginEpoch !== current.loginEpoch ||
      grant.workspaceId !== run.scope.workspaceId || grant.cwd !== run.cwd ||
      grant.rootId !== sessionId || grant.runId !== run.scope.runId) throw new Error('forbidden')
    const { loginEpoch, grantEpoch } = grant
    return { run, signal: call.signal, recheck: () => {
      const next = this.access(sessionId)
      if (next.run !== run || next.loginEpoch !== loginEpoch || next.grantEpoch !== grantEpoch) throw new Error('forbidden')
    }, loginEpoch, grantEpoch }
  }

  @Remote({ resources: { session: sessionId => SessionId(sessionId) } })
  getSnapshot(sessionId: string) {
    try {
      const { run, recheck, loginEpoch, grantEpoch } = this.access(sessionId)
      const reviews = new Map<string, Review>()
      const view = run.snapshot('lead', reviews)
      recheck()
      this.reviewed.set(this.ctx.invocation!.peer, { run, reviews, loginEpoch, grantEpoch })
      return view
    } catch { return null }
  }

  @Remote({ resources: { session: sessionId => SessionId(sessionId) } })
  async executeControl(sessionId: string, action: MeshMissionControlAction) {
    try {
      const { run, recheck, loginEpoch, grantEpoch } = this.access(sessionId)
      const seen = this.reviewed.get(this.ctx.invocation!.peer)
      const reviews = seen?.run === run && seen.loginEpoch === loginEpoch && seen.grantEpoch === grantEpoch
        ? seen.reviews : undefined
      const result = await run.control(toControl(actionSchema.parse(action), reviews), recheck)
      return { ok: true, ...result }
    } catch { return null }
  }

  // A Typert endpoint consists of exactly two segments. Keep the resource
  // callable as written and expose the three native methods on its namespace.
  @Remote({ name: 'mesh-v2', resources: { session: sessionId => SessionId(sessionId) } })
  resource(sessionId: string, method: string) {
    if (method !== 'getSnapshot') return null
    return this.getSnapshot(sessionId)
  }

  @Remote({ mode: 'stream', resources: { session: sessionId => SessionId(sessionId) } })
  async *subscribe(sessionId: string) {
    try {
      const { run, recheck, signal } = this.access(sessionId)
      let pending = notification()
      const changed = () => pending.resolve()
      const remove = this.ctx.meshV2.watch(sessionId, changed)
      signal.addEventListener('abort', changed)
      try {
        while (!signal.aborted) {
          recheck()
          const view = run.snapshot()
          recheck()
          yield view
          await pending.promise
          pending = notification()
        }
      } finally {
        signal.removeEventListener('abort', changed)
        remove()
      }
    } catch { return }
  }
}

export class NativeMesh {
  readonly bridge: ReturnType<typeof createHostBridge>
  private readonly runs = new Map<string, NativeRun>()
  private readonly starting = new Map<string, Promise<NativeRun>>()
  private readonly listeners = new Map<string, Set<() => void>>()
  controls = false

  constructor(readonly ctx: Context, readonly settings: MeshSettings) {
    this.bridge = createHostBridge(ctx)
  }
  directory(agent: Agent) {
    const service = this.ctx.get('workingDirectory')
    if (service?.host(agent.session)) throw new Error('remote-workspace')
    const cwd = service?.get(agent.session) ?? agent.session.header.cwd
    if (!cwd) throw new Error('missing-workspace')
    return realpathSync.native(cwd)
  }
  selected(agent: Agent) {
    const { agents, sessions, agentPresets } = this.ctx
    if (agents.get(agent.id) !== agent || sessions.get(agent.id) !== agent.session) return
    const preset = agentPresets.presetForSession(agent.session)
    if ((preset === 'mesh-v2' || preset === 'atn-mesh') && agentPresets.composedPreset(agent.ctx) === preset) return preset
  }
  find(session: string) {
    return this.runs.get(session) ?? [...this.runs.values()].find(run => run.members.has(session))
  }
  forAgent(agent: Agent) {
    const run = this.find(agent.id)
    return run?.live(agent) ? run : undefined
  }
  async open(agent: Agent, options: RunOptions = {}) {
    if (!this.selected(agent) || agent.session.header.origin === 'subagent') throw new Error('forbidden')
    const existing = this.find(agent.id)
    if (existing) {
      if (!existing.live(agent) || existing.root !== agent) throw new Error('forbidden')
      return existing
    }
    const starting = this.starting.get(agent.id)
    if (starting) return starting
    const request = NativeRun.create(this, agent, options).then(async run => {
      if (!run.live(agent) || this.ctx.fiber.isDisposed) {
        await run.close()
        throw new Error('forbidden')
      }
      this.runs.set(agent.id, run)
      this.publish(run)
      return run
    }).finally(() => this.starting.delete(agent.id))
    this.starting.set(agent.id, request)
    return request
  }
  watch(session: string, update: () => void) {
    if (!this.listeners.has(session)) this.listeners.set(session, new Set())
    const listeners = this.listeners.get(session)!
    listeners.add(update)
    return () => {
      listeners.delete(update)
      if (!listeners.size) this.listeners.delete(session)
    }
  }
  publish(run: NativeRun) {
    if (run.live(run.root)) appendPluginRecord(run.root.session, 'plugin:dsh-atn/mesh-update', { version: 1 })
  }
  private notify(id: string) {
    for (const change of this.listeners.get(id) ?? []) change()
  }

  async install() {
    const { ctx, bridge } = this
    await bridge.registerProjection({
      key: projectionKey, stateVersion: 1, stateSchema: z.strictObject({ session: z.string() }),
      init: header => ({ session: header.id }),
      apply: (state, event) => ['plugin:dsh-atn/mesh-update', 'agent-preset/selected', 'tool/result', 'step/start',
        'step/end', 'team/task', 'team/mode', 'workspace-root/change'].includes(event.type) ? { ...state } : state,
      wire: { summary: false, viewSchema: z.custom<MeshMissionControlSnapshot>().nullable(),
        view: state => {
          try {
            const run = this.runs.get(state.session)
            return run?.snapshot('projection') ?? null
          } catch { return null }
        } },
    })
    ctx.inject(['typert', 'remoteAccess'], async inner => {
      await createHostBridge(inner).mountControls(Controls)
      this.controls = true
      inner.effect(() => () => { this.controls = false })
    })
    ctx.on('session/event', (session, event) => {
      this.notify(session.id)
      const run = this.runs.get(session.id)
      if (run && event.type === 'agent-preset/selected' && event.data.agentPreset !== run.preset) {
        this.runs.delete(session.id)
        void run.close()
      }
    })
    ctx.on('agent/created', async ({ agent }) => {
      if (this.settings.estimate && agent.session.header.origin !== 'subagent' && this.selected(agent)) {
        await this.open(agent)
      }
    })
    ctx.on('agent/status', ({ agent, status }) => { if (status === 'idle') this.find(agent.id)?.idle(agent.id) })
    ctx.on('agent/disposed', ({ agent }) => {
      const run = this.runs.get(agent.id)
      if (run?.root === agent) {
        this.runs.delete(agent.id)
        this.notify(agent.id)
        void run.close()
      }
    })
    ctx.effect(() => async () => {
      for (const id of this.listeners.keys()) this.notify(id)
      await Promise.all([...this.runs.values()].map(run => run.close()))
      this.runs.clear()
    })

    bridge.onPreStep(async ({ agent, signal }, next) => {
      if (!this.selected(agent)) return this.find(agent.id) ? { kind: 'reject' } : next()
      try {
        const run = this.forAgent(agent) ?? await this.open(agent)
        const decision = await next()
        if (decision.kind === 'reject' || signal.aborted || !run.step(agent)) return { kind: 'reject' }
        return decision
      } catch { return { kind: 'reject' } }
    })
    ctx.on('agent/request', async ({ agent }, next) => {
      const request = await next()
      if (!this.forAgent(agent)) return request
      return { ...request, maxTokens: Math.min(this.settings.tokensPerStep, request.maxTokens ?? this.settings.tokensPerStep) }
    })
    const service = this
    bridge.onModelStream(async function* (request, next) {
      if (!request.sessionId) return yield* next()
      const agent = ctx.agents.get(SessionId(request.sessionId))
      const run = service.find(request.sessionId)
      if (!run && (!agent || !service.selected(agent))) return yield* next()
      if (!agent || !run) throw new Error('forbidden')
      yield* run.stream(agent, next, request.signal)
    })
    const bound = (agent?: Agent) => {
      if (!agent) return
      const run = this.find(agent.id)
      if (!run && this.selected(agent)) throw new Error('forbidden')
      return run
    }
    const reason = (e: unknown) => e instanceof Error && e.message === 'evidence-not-owned' ? e.message : 'mesh-denied'
    bridge.onPreTool(async (exec, next) => {
      try { bound(exec.agent)?.preTool(exec) } catch (error) {
        const run = exec.agent && this.find(exec.agent.id)
        const actor = exec.agent && run?.members.get(exec.agent.id)
        if (actor) run?.refusal(actor.id, 'preTool', reason(error))
        return { kind: 'deny', reason: reason(error) }
      }
      return next()
    })
    ctx.tools.guard(exec => {
      try { bound(exec.agent)?.checkTool(exec) } catch (error) { return reason(error) }
    })
    bridge.onPostTool(async (exec, result, next) => {
      const decision = await next()
      try {
        const run = bound(exec.agent)
        if (run) {
          const unchanged = decision.kind === 'accept' && decision.value === undefined && decision.content === undefined
          await run.postTool(exec, result, unchanged)
          this.publish(run)
        }
        return decision
      } catch (error) {
        return { kind: 'block', feedback: [{ type: 'text', text: reason(error) }] }
      }
    })
  }
}
