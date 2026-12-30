/** Optional read-only tab. Only the bound observer may supply collaboration facts. */
import { useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import { meshSnapshot } from '../../mesh/observer-schema.ts'
import type { TabDescriptor } from 'dsh-better-sidebar/client/service'
import { createMeshTab, meshTab, type MeshSource } from './MeshSidebar.tsx'
import { fromSnapshot, type MeshObserverLifecycle, type SnapshotObserver } from './snapshot.ts'

export type { MeshObserverLifecycle }

declare module '@deepseek-ai/cordis' {
  interface Context {
    meshObserver: MeshSource | SnapshotObserver
    meshObserverLifecycle: MeshObserverLifecycle
  }
}

export const inject: readonly string[] = []

export function apply(ctx: Context): void {
  // Never enable a pull-only connection without an invalidation channel.
  ctx.inject(['connection', 'meshObserverLifecycle'], inner => {
    if (inner.get('meshObserver')) return
    const connection = inner.get('connection') as ConnectionHandle
    const lifecycle = inner.meshObserverLifecycle
    if (typeof lifecycle?.subscribe !== 'function') return
    const observer: SnapshotObserver = {
      currentEpoch: lifecycle.currentEpoch?.bind(lifecycle),
      subscribe: listener => lifecycle.subscribe(listener),
      async snapshot(target, signal) {
        const reply = await connection.rpc.call('/api', 'meshObserver/snapshot', { args: { target } }, signal)
        signal.throwIfAborted()
        if (!reply.ok || reply.value === null) return null
        return meshSnapshot.parse(reply.value)
      },
    }
    inner.provide('meshObserver', observer)
  })
  ctx.inject(['betterSidebar', 'sessions'], inner => {
    const sessions = inner.sessions.list
    let generation = 0
    let active = new Map<string, number>()

    // Keep the tab registered across provider changes. A new component also resets
    // the previous provider's requests and revision, even if its epoch is reused.
    type Panel = ReturnType<typeof createMeshTab>['component']
    let panel: Panel | undefined
    const listeners = new Set<() => void>()
    const subscribe = (notify: () => void) => {
      listeners.add(notify)
      return () => listeners.delete(notify)
    }
    const notifyPanels = () => {
      for (const notify of listeners) notify()
    }
    inner.inject(['meshObserver'], bound => {
      const observer = bound.meshObserver
      if (typeof observer?.snapshot !== 'function' || typeof observer.subscribe !== 'function') return
      if ('getSnapshot' in observer && typeof observer.getSnapshot !== 'function') return
      const source = 'getSnapshot' in observer ? observer : fromSnapshot(bound, observer)
      bound.effect(() => {
        panel = createMeshTab(source).component
        notifyPanels()
        return () => {
          panel = undefined
          notifyPanels()
        }
      }, 'mesh: bind snapshot source')
    })

    function VisibleTab({ sessionId }: { sessionId: string }) {
      const membership = useSyncExternalStore(subscribe, () => active.get(sessionId))
      const Panel = useSyncExternalStore(subscribe, () => panel)
      if (membership === undefined) return null
      return Panel
        ? <Panel key={membership} scope={{ sessionId }} visible />
        : <p role="status">协作记录暂不可用。</p>
    }

    const tab: TabDescriptor = {
      ...meshTab,
      description: '只读协作事实',
      order: 52,
      available: (_host, scope) => active.has(scope.sessionId),
      component: ({ scope, visible }) => visible ? <VisibleTab sessionId={scope.sessionId} /> : null,
    }
    inner.effect(() => {
      let unregister: (() => void) | undefined
      const sync = () => {
        // Record every exit, even if React batches it with a re-entry under the same ID.
        const next = new Map<string, number>()
        for (const [id, summary] of Object.entries(sessions.getSnapshot().byId)) {
          if (summary.projectionValues?.agentPreset === 'autonomous-mesh') {
            next.set(id, active.get(id) ?? ++generation)
          }
        }
        active = next
        if (active.size) unregister ??= inner.betterSidebar.registerTab(tab)
        else if (unregister) {
          unregister()
          unregister = undefined
        }
        notifyPanels()
      }
      sync()
      const unsubscribe = sessions.subscribe?.(sync)
      return () => {
        unsubscribe?.()
        active.clear()
        notifyPanels()
        unregister?.()
      }
    }, 'mesh: observer sidebar')
  })
}
