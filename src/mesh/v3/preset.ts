import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-remote-access'
import type {} from '@deepseek-ai/dsh-working-directory'
import { SessionId } from '@deepseek-ai/dsh-session'
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'
import { Remote, TypertRemoteService, type PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import {
  MESH_V3_REMOTE_NAMESPACE, MeshV3ControlResult, MeshV3WireCommand, MeshV3WireFrame, MeshV3WireSnapshot,
  type Operation,
} from './contracts.ts'
import { MeshV3Controller, type MeshV3Options } from './controller.ts'
import { AuthorityStore } from './store.ts'

export const meshV3ProjectionKey = 'dsh-atn:mesh-v3'
const availability = z.strictObject({ available: z.boolean() })
const settings = z.strictObject({ database: z.string().min(1).refine(isAbsolute).optional() })
export type MeshV3Settings = z.infer<typeof settings>
interface Epochs { grantEpoch: number, loginEpoch: number }
export interface MeshV3Authority {
  connectionOf(peer: PeerScope): (Epochs & { subjectId: string, sessions: ReadonlySet<string>,
    origin: string, workspaceId: string, cwd: string }) | undefined
  currentEpochs(peer: PeerScope): Epochs | undefined
  watch(peer: PeerScope, changed: () => void): () => void
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    meshV3: NativeMeshV3
    meshV3Surface: { generation: string }
    meshV3Authority: MeshV3Authority
  }
}
declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap { 'plugin:dsh-atn/mesh-v3-open': { version: 1 } }
}
declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    [meshV3ProjectionKey]: SessionProjectionSummaryExcluded<{ available: boolean }>
  }
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

interface Viewer {
  run: MeshV3Controller
  binding: string
  scopeId: string
  cursorEpoch: number
  cursors: Map<number, string>
  read?: { id: string, rev: number, expectedRev: number, epoch: number }
}

class MeshV3Controls extends TypertRemoteService {
  static inject = ['meshV3', 'sessions', 'remoteAccess']
  private readonly viewers = new WeakMap<PeerScope, Map<string, Viewer>>()
  constructor(ctx: Context) { super(ctx, 'meshV3Controls', { namespace: MESH_V3_REMOTE_NAMESPACE }) }

  private access(sessionId: string) {
    const call = this.ctx.invocation
    if (!call || call.service !== 'meshV3Controls' || call.signal.aborted || call.peer.signal.aborted ||
      call.peer.principal.kind !== 'owner') throw new Error('forbidden')
    const { peer, signal } = call
    const source = this.ctx.get('meshV3Authority')
    const grant = source?.connectionOf(peer)
    const current = source?.currentEpochs(peer)
    const run = this.ctx.meshV3.find(sessionId)
    const session = this.ctx.sessions.get(SessionId(sessionId))
    const map = this.viewers.get(peer) ?? new Map<string, Viewer>()
    this.viewers.set(peer, map)
    if (!run || !run.canRead() || !source || !session || run.root.session !== session || !grant?.subjectId || !current ||
      !this.ctx.remoteAccess.allows({ kind: 'session', id: session.id }) ||
      grant.origin !== 'local' || !grant.sessions.has(sessionId) || grant.workspaceId !== run.workspaceId ||
      grant.cwd !== run.cwd || ![grant.loginEpoch, grant.grantEpoch].every(x => Number.isSafeInteger(x) && x >= 0) ||
      grant.loginEpoch !== current.loginEpoch || grant.grantEpoch !== current.grantEpoch) {
      map.delete(sessionId)
      throw new Error('forbidden')
    }
    const binding = JSON.stringify([grant.subjectId, grant.loginEpoch, grant.grantEpoch])
    let viewer = map.get(sessionId)
    if (viewer?.run !== run || viewer.binding !== binding) {
      viewer = { run, binding, scopeId: randomUUID(), cursorEpoch: run.epoch, cursors: new Map() }
      map.set(sessionId, viewer)
    }
    const recheck = () => {
      try { return this.access(sessionId).viewer === viewer }
      catch { return false }
    }
    return { run, viewer, recheck, signal, peer, source }
  }

  private project(viewer: Viewer) {
    const { run, scopeId, cursors } = viewer
    const { rev, epoch } = run
    if (viewer.cursorEpoch !== epoch) {
      viewer.cursorEpoch = epoch
      viewer.read = undefined
      cursors.clear()
    }
    const cursor = cursors.get(rev) ?? randomUUID()
    cursors.set(rev, cursor)
    return MeshV3WireSnapshot.parse({ scopeId, cursor, rev, epoch, ...run.view() })
  }

  @Remote({ resources: { session: sessionId => SessionId(sessionId) } })
  snapshot(sessionId: string) {
    try {
      const { viewer, recheck } = this.access(sessionId)
      const view = this.project(viewer)
      if (!recheck()) return null
      const review = view.summary.review
      viewer.read = review && view.summary.actions.includes('approve') ?
        { id: review.id, rev: review.rev, expectedRev: view.rev, epoch: view.epoch } : undefined
      return view
    } catch { return null }
  }

  @Remote({ resources: { session: sessionId => SessionId(sessionId) } })
  async control(sessionId: string, runId: string, expectedRev: number, epoch: number, opId: string,
    type: Operation, args: MeshV3WireCommand['args']) {
    try {
      const { run, viewer, recheck } = this.access(sessionId)
      const command = MeshV3WireCommand.safeParse({ sessionId, runId, expectedRev, epoch, opId, type, args })
      if (!command.success) return MeshV3ControlResult.parse({ ok: false, sessionId, opId,
        runId: runId || null, rev: run.rev, epoch: run.epoch, code: 'invalid' })
      const result = await run.control(command.data, recheck, viewer.scopeId, viewer.read)
      return recheck() ? result : null
    } catch { return null }
  }

  @Remote({ mode: 'stream', resources: { session: sessionId => SessionId(sessionId) } })
  async *subscribe(sessionId: string, cursor: string) {
    try {
      const { run, viewer, recheck, signal, peer, source } = this.access(sessionId)
      const start = [...viewer.cursors].find(([, value]) => value === cursor)
      if (!start || viewer.cursorEpoch !== run.epoch) return
      let [last] = start
      let pending = deferred()
      const wake = () => pending.resolve()
      const remove = run.watch(wake)
      const revoke = source.watch(peer, wake)
      signal.addEventListener('abort', wake)
      peer.signal.addEventListener('abort', wake)
      try {
        while (recheck()) {
          if (run.rev !== last) {
            const view = this.project(viewer)
            const frame = MeshV3WireFrame.parse({ ...view, prevCursor: cursor })
            if (!recheck()) return
            last = view.rev
            cursor = view.cursor
            yield frame
            continue
          }
          await pending.promise
          pending = deferred()
        }
      } finally {
        signal.removeEventListener('abort', wake)
        peer.signal.removeEventListener('abort', wake)
        remove()
        revoke()
      }
    } catch { return }
  }
}

export class NativeMeshV3 {
  private readonly runs = new Map<string, { run: MeshV3Controller, generation: string }>()
  private readonly store?: AuthorityStore

  constructor(readonly ctx: Context, options: MeshV3Settings) {
    if (options.database) {
      this.store = new AuthorityStore(options.database, {
        authorize: ({ runId, action }) => {
          const entry = [...this.runs.values()].find(v => v.run.id === runId)
          return !!entry && (['control', 'drain', 'recover', 'settle', 'release'].includes(action) ||
            this.find(entry.run.root.id) === entry.run)
        },
      })
    }
  }

  private cwd(agent: Agent) {
    const wd = this.ctx.get('workingDirectory')
    const path = wd?.get(agent.session) ?? agent.session.header.cwd
    if (!path || wd?.host(agent.session)) throw new Error('local-workspace-required')
    return realpathSync.native(path)
  }

  private generation(agent: Agent) {
    const { agents, sessions, agentPresets } = this.ctx
    if (agent.session.header.origin === 'subagent' || agents.get(agent.id) !== agent ||
      sessions.get(agent.id) !== agent.session || agentPresets.presetForSession(agent.session) !== 'mesh-v3' ||
      agentPresets.composedPreset(agent.ctx) !== 'mesh-v3') return
    return agentPresets.serviceFor(agent, 'meshV3Surface')?.generation
  }

  find(id: string) {
    const entry = this.runs.get(id)
    if (entry?.run.live && this.generation(entry.run.root) === entry.generation &&
      this.cwd(entry.run.root) === entry.run.cwd) return entry.run
  }

  open(agent: Agent, options: MeshV3Options) {
    const generation = this.generation(agent)
    if (!generation || this.runs.has(agent.id) || !this.store) throw new Error('mesh-v3-unavailable')
    const run = new MeshV3Controller(this.ctx, agent, this.cwd(agent), this.store, options)
    this.runs.set(agent.id, { run, generation })
    appendPluginRecord(agent.session, 'plugin:dsh-atn/mesh-v3-open', { version: 1 })
    return run
  }

  private close(id: string) {
    const entry = this.runs.get(id)
    if (!entry) return
    entry.run.close()
    this.runs.delete(id)
  }

  async install() {
    const { ctx } = this
    await ctx.sessionProjections.register({
      key: meshV3ProjectionKey, stateVersion: 1, stateSchema: z.strictObject({ session: z.string() }),
      init: header => ({ session: header.id }),
      apply: (state, event) => ['plugin:dsh-atn/mesh-v3-open', 'agent-preset/selected'].includes(event.type) ? { ...state } : state,
      wire: { summary: false, viewSchema: availability, view: state => {
        try { return { available: !!this.find(state.session) } }
        catch { return { available: false } }
      } },
    })
    ctx.inject(['typert', 'remoteAccess'], async inner => { await inner.plugin(MeshV3Controls) })
    ctx.on('session/event', (session, event) => {
      if (event.type === 'agent-preset/selected' && event.data.agentPreset !== 'mesh-v3') this.close(session.id)
    })
    ctx.on('agent/disposed', ({ agent }) => { if (this.runs.get(agent.id)?.run.root === agent) this.close(agent.id) })
    ctx.effect(() => () => {
      for (const id of this.runs.keys()) this.close(id)
      this.store?.close()
    })
    const dispose = await ctx.agentPresets.register({
      id: 'mesh-v3', name: 'Mesh v3', order: 9, description: 'Experimental reviewed workspace edits.',
      plugins: [{ id: 'mesh-v3-surface', name: import.meta.url, isolate: { meshV3Surface: true } }],
    })
    ctx.effect(() => dispose)
  }
}

export async function installMeshV3(ctx: Context, config: MeshV3Settings = {}) {
  const service = new NativeMeshV3(ctx, settings.parse(config))
  ctx.provide('meshV3', service)
  await service.install()
}

export default function meshV3Preset(ctx: Context) {
  ctx.provide('meshV3Surface', { generation: randomUUID() })
}
