/** Optional, pull-only Mesh observation over the existing DSH Gateway. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-api-remote-access'
import { SessionId } from '@deepseek-ai/dsh-session'
import { Remote, TypertRemoteService, type PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-typert-registry'
import { meshSnapshot, meshTarget, type MeshSnapshot } from './observer-schema.ts'

interface Scope {
  readonly workspaceId: string
  readonly cwd: string
  readonly rootId: string
  readonly runId: string
  /** Opaque, public binding ID rotated on connection, scope, login or grant changes. */
  readonly viewEpoch?: string
}

interface Epochs {
  readonly loginEpoch: number
  readonly grantEpoch: number
}

export interface MeshObserverBinding extends Scope, Epochs {
  readonly origin: 'local' | 'remote' | 'api'
  /** IDs scoped to this workspace, root and run. */
  readonly sessions: ReadonlySet<string>
  readonly materials: ReadonlyMap<string, ReadonlySet<string>>
}

export interface MeshObserverHistory extends Scope {
  readonly sessionId: string
  /** Monotonic within the visible session view. Hidden rows must not advance it. */
  readonly revision?: number
  readonly contacts: readonly MeshSnapshot['contacts'][number][]
  readonly reads: readonly MeshSnapshot['reads'][number][]
}

/** Trusted host adapter. Never derive a binding from request data or owner status alone. */
export interface MeshObserverSource {
  connectionOf(peer: PeerScope): MeshObserverBinding | undefined
  /** Independent live authority, including when a connection still holds an old binding. */
  currentEpochs(peer: PeerScope): Epochs | undefined
  load(sessionId: string, scope: Scope, signal: AbortSignal): Promise<MeshObserverHistory | undefined>
}

declare module '@deepseek-ai/cordis' {
  interface Context { meshObserverSource: MeshObserverSource }
}

function sameScope(a: Scope, b: Scope): boolean {
  return a.workspaceId === b.workspaceId && a.cwd === b.cwd && a.rootId === b.rootId && a.runId === b.runId
    && a.viewEpoch === b.viewEpoch
}

const result = meshSnapshot.nullable()

export class MeshObserver extends TypertRemoteService {
  private readonly lifetime = new AbortController()

  constructor(ctx: Context) {
    super(ctx, 'meshObserver')
    ctx.effect(() => () => this.lifetime.abort(), 'mesh observer lifetime')
    ctx.typert.register({
      package: 'dsh-atn-mesh-observer', face: 'host', schemas: [],
      model: { services: [], events: [], objects: [] },
      invocations: [{
        id: 'dsh-atn#meshObserver/snapshot', service: 'meshObserver', namespace: 'meshObserver',
        method: 'snapshot', invocation: { kind: 'direct' },
        parameters: [{
          name: 'target', wire: 'target', source: 'json',
          codec: { mode: 'strict', typeSymbol: 'dsh-atn#MeshTarget', create: () => meshTarget },
        }],
        result: { mode: 'strict', typeSymbol: 'dsh-atn#MeshSnapshot', create: () => result },
      }],
    })
  }

  @Remote({ resources: { session: target => SessionId(target.sessionId) } })
  async snapshot({ sessionId }: { sessionId: string }): Promise<MeshSnapshot | null> {
    const call = this.ctx.invocation
    if (!call || call.service !== 'meshObserver' || call.request.method !== 'snapshot'
      || call.peer.principal.kind !== 'owner') return null
    const { peer } = call
    const signal = AbortSignal.any([call.signal, peer.signal, this.lifetime.signal])
    const source = this.ctx.meshObserverSource
    const access = this.ctx.remoteAccess
    const allowed = (grant: MeshObserverBinding, id: string) =>
      grant.sessions.has(id) && access.allows({ kind: 'session', id: SessionId(id) })
    const authorize = () => {
      if (signal.aborted) return
      const grant = source.connectionOf(peer)
      if (grant?.origin !== 'local' || grant.viewEpoch === '') return
      const epochs = source.currentEpochs(peer)
      if (!epochs || !Number.isSafeInteger(grant.loginEpoch) || !Number.isSafeInteger(grant.grantEpoch)
        || grant.loginEpoch !== epochs.loginEpoch || grant.grantEpoch !== epochs.grantEpoch
        || !grant.workspaceId || !grant.cwd || !grant.rootId || !grant.runId
        || !allowed(grant, grant.rootId) || !allowed(grant, sessionId)) return
      // The creation header and the client's menu can both outlive a live preset switch.
      const session = this.ctx.sessions.get(SessionId(sessionId))
      if (!session || this.ctx.agentPresets.presetForSession(session) !== 'autonomous-mesh') return
      return { grant, session }
    }

    try {
      const initial = authorize()
      if (!initial) return null
      // Capture scalars. A live binding can rotate in place while storage is pending.
      const { workspaceId, cwd, rootId, runId, loginEpoch, grantEpoch, viewEpoch } = initial.grant
      const scope = Object.freeze({ workspaceId, cwd, rootId, runId, viewEpoch })
      const record = await source.load(sessionId, scope, signal)
      const current = authorize()
      if (!current || current.session !== initial.session) return null
      const { grant } = current
      if (grant.loginEpoch !== loginEpoch || grant.grantEpoch !== grantEpoch
        || !sameScope(grant, scope) || !record || record.sessionId !== sessionId || !sameScope(record, scope)) return null
      if ((viewEpoch === undefined) !== (record.revision === undefined)) return null

      return meshSnapshot.parse({
        ...(viewEpoch === undefined ? {} : { view: { sessionId, epoch: viewEpoch, revision: record.revision } }),
        contacts: record.contacts
          .filter(row => allowed(grant, row.from) && allowed(grant, row.to))
          .map(({ from, to, acceptedAt }) => ({ from, to, acceptedAt })),
        reads: record.reads
          .filter(row => allowed(grant, row.by) && grant.materials.get(row.material)?.has(row.version))
          .map(({ by, material, version }) => ({ by, material, version })),
      })
    } catch {
      // Unavailable authority, invalid history and lookup failures share the denial envelope.
      return null
    }
  }
}
