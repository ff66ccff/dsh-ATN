import type { Context } from '@deepseek-ai/cordis'
import { meshSnapshotSchema, type MeshSnapshot } from '../../mesh/observer-protocol.ts'
import type { MeshBinding, MeshSource } from './MeshSidebar.tsx'

export interface SnapshotObserver {
  subscribe(listener: (notice: 'revoked' | 'disconnected' | 'reconnected') => void): () => void
  snapshot(target: { sessionId: string }): Promise<MeshSnapshot | null>
}

/** T5 supplies already authorized facts, without a server revision or read timestamps. */
export function fromSnapshot(ctx: Context, observer: SnapshotObserver): MeshSource {
  let generation = 0
  let binding: MeshBinding = { epoch: String(generation) }
  const listeners = new Set<() => void>()
  // T5 notices cannot be replayed. Keep just the binding current while hidden,
  // leaving page reads, timers and UI subscribers scoped to the visible tab.
  ctx.effect(() => observer.subscribe(notice => {
    if (notice === 'reconnected') binding = { epoch: String(++generation) }
    else binding = notice === 'revoked' ? 'denied' : 'offline'
    for (const notify of listeners) notify()
  }), 'mesh: T5 connection and revocation notices')
  return {
    getSnapshot: () => binding,
    subscribe(notify) {
      listeners.add(notify)
      return () => listeners.delete(notify)
    },
    async snapshot(target, signal) {
      const current = binding
      if (typeof current === 'string') return 'denied'
      const value = await observer.snapshot(target)
      signal.throwIfAborted()
      if (value === null || current !== binding) return 'denied'
      const { contacts, reads } = meshSnapshotSchema.parse(value)
      return {
        sessionId: target.sessionId, epoch: current.epoch, revision: 0, sessionName: '协作',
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
