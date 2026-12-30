import type { Context } from '@deepseek-ai/cordis'
import { meshSnapshot, type MeshSnapshot } from '../../mesh/observer-schema.ts'
import type { MeshSource } from './MeshSidebar.tsx'

type MeshNotice = 'revoked' | 'disconnected' | 'reconnected'
/** The trusted client bridge reports grant, login, workspace and connection changes. */
export interface MeshObserverLifecycle {
  /** Versioned bridges read this from the live authority independently of the RPC response. */
  currentEpoch?(sessionId: string): string | undefined
  /** Report an existing revocation or disconnect synchronously on subscription. */
  subscribe(listener: (notice: MeshNotice) => void): () => void
}
export interface SnapshotObserver extends MeshObserverLifecycle {
  snapshot(target: { sessionId: string }, signal: AbortSignal): Promise<MeshSnapshot | null>
}

/** Keep the connection lifetime independent of panel visibility. */
export function fromSnapshot(ctx: Context, observer: SnapshotObserver): MeshSource {
  let generation = 0
  const connected = () => ({ epoch: String(++generation), lifetime: new AbortController() })
  let binding: ReturnType<typeof connected> | 'denied' | 'offline' = connected()
  const listeners = new Set<() => void>()
  const update = (notice: MeshNotice) => {
    const previous = binding
    binding = notice === 'reconnected' ? connected() : notice === 'revoked' ? 'denied' : 'offline'
    if (typeof previous !== 'string') previous.lifetime.abort()
    for (const notify of listeners) notify()
  }
  ctx.effect(() => {
    const unsubscribe = observer.subscribe(update)
    return () => {
      unsubscribe()
      update('revoked')
    }
  }, 'mesh: observer binding')
  return {
    clearOnRead: true,
    getSnapshot: () => binding,
    subscribe(notify) {
      listeners.add(notify)
      return () => listeners.delete(notify)
    },
    async snapshot(target, request) {
      const current = binding
      if (typeof current === 'string') return 'denied'
      const epoch = observer.currentEpoch?.(target.sessionId)
      if (observer.currentEpoch && !epoch?.trim()) return 'denied'
      const signal = AbortSignal.any([current.lifetime.signal, request])
      const value = await observer.snapshot(target, signal)
      signal.throwIfAborted()
      if (value === null || current !== binding) return 'denied'
      const { view, contacts, reads } = meshSnapshot.parse(value)
      if (view?.epoch !== epoch || observer.currentEpoch?.(target.sessionId) !== epoch
        || (view && view.sessionId !== target.sessionId)) return 'denied'
      // Only a verified view supplies a revision. Reconnects reset the panel even if an epoch is reused.
      return {
        sessionId: target.sessionId, epoch: current.epoch, revision: view?.revision ?? 0, sessionName: '协作',
        active: null, remainingRequests: null, stop: 'unknown',
        rows: [
          ...contacts.map(({ from, to, acceptedAt }) => ({
            kind: 'received' as const, actor: from, peer: to, at: formatTime(acceptedAt), persistence: 'unknown' as const,
          })),
          ...reads.map(({ by, material, version }) => ({
            kind: 'opened' as const, actor: by, at: '', material: { alias: material, version },
          })),
        ],
      }
    },
  }
}

function formatTime(at: number): string {
  const date = new Date(at)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}
