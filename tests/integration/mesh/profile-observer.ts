/** Test-only projection. A local in-process grant stands in for the missing host connection proof. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remote-access'
import type {} from '@deepseek-ai/dsh-session-store'
import { type SessionId } from '@deepseek-ai/dsh-session'
import { type PeerScope, Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

export default class ProfileObserver extends TypertRemoteService {
  static inject = ['remoteAccess', 'sessions']
  private readonly grants = new WeakMap<PeerScope, SessionId>()
  private readonly reads = new Map<SessionId, { by: SessionId, material: string, version: string }>()

  constructor(ctx: Context) {
    super(ctx, 'meshObserver')
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'tool/result' || event.data.message.isError) return
      const meta = event.data.meta as { kind?: string, alias?: string, version?: string } | undefined
      if (meta?.kind === 'opened' && meta.alias === 'fixture' && meta.version === '1') {
        this.reads.set(session.id, { by: session.id, material: meta.alias, version: meta.version })
      }
    })
  }

  bindReader(peer: PeerScope, sessionId: SessionId) {
    this.grants.set(peer, sessionId)
    return () => this.grants.delete(peer)
  }

  @Remote({ resources: { session: target => target.sessionId } })
  async snapshot(target: { sessionId: SessionId }) {
    const peer = this.ctx.invocation?.peer
    if (peer?.principal.kind !== 'owner' || this.grants.get(peer) !== target.sessionId ||
        !this.ctx.remoteAccess.allows({ kind: 'session', id: target.sessionId })) return null
    const read = this.reads.get(target.sessionId)
    return { contacts: [], reads: read ? [read] : [] }
  }
}
