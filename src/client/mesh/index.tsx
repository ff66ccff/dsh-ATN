/** Optional read-only tab. Only the bound observer may supply collaboration facts. */
import { useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { TabDescriptor } from 'dsh-better-sidebar'
import { createMeshTab, meshTab, type MeshSource } from './MeshSidebar.tsx'
import { fromSnapshot, type SnapshotObserver } from './snapshot.ts'

declare module '@deepseek-ai/cordis' {
  interface Context { meshObserver: MeshSource | SnapshotObserver }
}

export const inject: readonly string[] = []

export function apply(ctx: Context): void {
  ctx.inject(['betterSidebar', 'sessions'], inner => {
    const sessions = inner.sessions.list
    const isMesh = (sessionId?: string) => Object.entries(sessions.getSnapshot().byId).some(([id, summary]) =>
      (sessionId === undefined || id === sessionId) && summary.projectionValues?.agentPreset === 'autonomous-mesh')
    const subscribeSessions = (notify: () => void) => sessions.subscribe(notify)

    // Keep the tab registered across provider changes. A new component also resets
    // the previous provider's requests and revision, even if its epoch is reused.
    type Panel = ReturnType<typeof createMeshTab>['component']
    let panel: Panel | undefined
    const listeners = new Set<() => void>()
    const subscribe = (notify: () => void) => {
      listeners.add(notify)
      return () => listeners.delete(notify)
    }
    const setPanel = (value: Panel | undefined) => {
      panel = value
      for (const notify of listeners) notify()
    }
    inner.inject(['meshObserver'], bound => {
      const observer = bound.meshObserver
      if (typeof observer?.snapshot !== 'function' || typeof observer.subscribe !== 'function') return
      if ('getSnapshot' in observer && typeof observer.getSnapshot !== 'function') return
      const source = 'getSnapshot' in observer ? observer : fromSnapshot(bound, observer)
      bound.effect(() => {
        setPanel(createMeshTab(source).component)
        return () => setPanel(undefined)
      }, 'mesh: bind snapshot source')
    })

    function VisibleTab({ sessionId }: { sessionId: string }) {
      const active = useSyncExternalStore(subscribeSessions, () => isMesh(sessionId))
      const Panel = useSyncExternalStore(subscribe, () => panel)
      if (!active) return null
      return Panel
        ? <Panel scope={{ sessionId }} visible />
        : <p role="status">协作记录暂不可用。</p>
    }

    const tab: TabDescriptor = {
      ...meshTab,
      description: '只读协作事实',
      order: 52,
      available: (_host, scope) => isMesh(scope.sessionId),
      component: ({ scope, visible }) => visible ? <VisibleTab sessionId={scope.sessionId} /> : null,
    }
    inner.effect(() => {
      let unregister: (() => void) | undefined
      const sync = () => {
        if (isMesh()) unregister ??= inner.betterSidebar.registerTab(tab)
        else if (unregister) {
          unregister()
          unregister = undefined
        }
      }
      sync()
      const unsubscribe = subscribeSessions(sync)
      return () => {
        unsubscribe()
        unregister?.()
      }
    }, 'mesh: observer sidebar')
  })
}
