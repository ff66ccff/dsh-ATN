import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-remote-access'
import type {} from '@deepseek-ai/dsh-working-directory'
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { MeshV3Controller, MeshV3Controls, type MeshV3Options } from './controller.ts'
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

export class NativeMeshV3 {
  private readonly runs = new Map<string, { run: MeshV3Controller, generation: string }>()
  private readonly store?: AuthorityStore

  constructor(readonly ctx: Context, options: MeshV3Settings) {
    if (options.database) {
      let recovering = true
      this.store = new AuthorityStore(options.database, {
        authorize: ({ runId, action }) => {
          if (recovering) return action === 'recover'
          const entry = [...this.runs.values()].find(v => v.run.id === runId)
          return !!entry && (['control', 'drain', 'recover', 'settle', 'release'].includes(action) ||
            this.find(entry.run.root.id) === entry.run)
        },
      })
      try { this.store.recoverMeshV3Dispatches() }
      catch (error) { this.store.close(); throw error }
      finally { recovering = false }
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
