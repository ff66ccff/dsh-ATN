import { meshSnapshotSchema, type MeshSnapshot } from '../../mesh/observer-protocol.ts'
import type { MeshBinding, MeshSource } from './MeshSidebar.tsx'

export interface SnapshotObserver {
  subscribe(listener: (notice: 'revoked' | 'disconnected' | 'reconnected') => void): () => void
  snapshot(target: { sessionId: string }): Promise<MeshSnapshot | null>
}

/** T5 supplies already authorized facts, without a server revision or read timestamps. */
export function fromSnapshot(observer: SnapshotObserver): MeshSource {
  let generation = 0
  let binding: MeshBinding = { epoch: String(generation) }
  return {
    getSnapshot: () => binding,
    subscribe: notify => observer.subscribe(notice => {
      if (notice === 'reconnected') binding = { epoch: String(++generation) }
      else binding = notice === 'revoked' ? 'denied' : 'offline'
      notify()
    }),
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
