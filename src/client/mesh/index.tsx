/** Native Mesh tab. Keep the legacy observer isolated from v2 controls. */
import { useRef, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { MESH_V2_PROJECTION_KEY, MESH_V2_REMOTE_RESOURCE } from '../../mesh/mission-control-protocol.ts'
import { MissionSession, authorizedSnapshot, type MeshRemote } from './MissionSession.tsx'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import { meshSnapshot } from '../../mesh/observer-schema.ts'
import type { TabComponentProps, TabDescriptor } from 'dsh-better-sidebar/client/service'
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

type SessionScope = TabComponentProps['scope']
type SessionId = SessionListState['ids'][number]
const preset = 'autonomous-mesh'
const serviceKey = `remote:${MESH_V2_REMOTE_RESOURCE}`

function matches(list: SessionListState, id: string) {
  return !!id.trim() && list.byId[id as SessionId]?.projectionValues?.agentPreset === preset
}

// Absence permits the old observer. An explicitly unavailable view must fail closed.
function projection(list: SessionListState, id: string): unknown {
  const view = list.projectionsBySession?.[id as SessionId]
  const key = MESH_V2_PROJECTION_KEY
  const summary = list.byId[id as SessionId]?.projectionValues
  const values = view?.values && Object.hasOwn(view.values, key) ? view.values : summary
  if (!values || !Object.hasOwn(values, key)) return undefined
  if (view?.state && view.state !== 'ready') return null
  const raw: unknown = Reflect.get(values, key)
  // A host may revoke a grant in place. Convert that to an observable change in identity.
  if (!raw || typeof raw !== 'object' || !('authorized' in raw) || raw.authorized !== true ||
    !('sessionId' in raw) || raw.sessionId !== id || !('presetId' in raw) || raw.presetId !== preset) return null
  return raw
}

function registerFallback(ctx: Context) {
  ctx.inject(['slots', 'sessions'], inner => {
    const sessions = inner.sessions.list
    const slots = inner.slots
    let hasSidebar = false
    let remove: (() => void) | undefined
    function Banner({ sessionId }: PropsRuntime<'conversation.session.header.actions'>) {
      const visible = useSyncExternalStore(listener => sessions.subscribe(listener),
        () => !hasSidebar && matches(sessions.getSnapshot(), sessionId))
      return visible ? <span role="status" title="启用 Better Sidebar 0.37.0 后可打开协作面板。">
        Mesh · Better Sidebar 未启用
      </span> : null
    }
    function sync() {
      const list = sessions.getSnapshot()
      if (!hasSidebar && Object.keys(list.byId).some(id => matches(list, id))) {
        remove ??= slots.inject('conversation.session.header.actions', () => slots.register({
          name: 'conversation.session.header.actions', id: 'dsh-atn:mesh-fallback', order: 13,
        }, Banner))
      } else {
        remove?.()
        remove = undefined
      }
    }
    inner.inject(['betterSidebar'], bound => {
      bound.effect(() => {
        hasSidebar = true
        sync()
        return () => { hasSidebar = false; if (inner.fiber.isLive) sync() }
      }, 'mesh: suppress fallback')
    })
    inner.effect(() => {
      sync()
      const unsubscribe = sessions.subscribe?.(sync)
      return () => { unsubscribe?.(); remove?.() }
    }, 'mesh: header fallback')
  })
}

export function apply(ctx: Context): void {
  registerFallback(ctx)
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

    let remote: MeshRemote | undefined
    let providerEpoch = 0
    inner.inject([serviceKey], bound => {
      const service = bound.get(serviceKey) as MeshRemote | undefined
      if (!service || typeof service.getSnapshot !== 'function') return
      bound.effect(() => {
        remote = service; providerEpoch++
        notifyPanels()
        return () => { remote = undefined; providerEpoch++; notifyPanels() }
      }, 'mesh: bind native remote')
    })

    function VisibleTab({ sessionId }: SessionScope) {
      const membership = useSyncExternalStore(subscribe, () =>
        matches(sessions.getSnapshot(), sessionId) ? active.get(sessionId) : undefined)
      const seenV2 = useRef(false)
      const Panel = useSyncExternalStore(subscribe, () => panel)
      const provider = useSyncExternalStore(subscribe, () => remote)
      const raw = useSyncExternalStore(subscribe, () => projection(sessions.getSnapshot(), sessionId))
      const v2 = provider || raw !== undefined
      if (v2) seenV2.current = true
      if (membership === undefined) {
        return seenV2.current ? <p role="status">会话已切换，控制已锁定。</p> : null
      }
      if (v2) {
        const view = raw === undefined ? undefined : authorizedSnapshot(raw, sessionId)
        if (view === null) return <p role="status">无权限或快照不可用，控制已锁定。</p>
        function current() {
          const list = sessions.getSnapshot()
          if (active.get(sessionId) !== membership || !matches(list, sessionId) || provider !== remote) return false
          const latest = projection(list, sessionId)
          if (latest !== raw) return false
          if (latest === undefined) return true
          const checked = authorizedSnapshot(latest, sessionId)
          return !!checked?.capabilities.tierA.remoteControls && !checked.budget.stopBarrierActive
        }
        const key = [membership, providerEpoch, raw !== undefined].join('/')
        return <MissionSession key={key} sessionId={sessionId} remote={provider}
          projection={raw} view={view} current={current} />
      }
      return Panel
        ? <Panel key={membership} scope={{ sessionId }} visible />
        : <p role="status">协作记录暂不可用。</p>
    }

    const tab: TabDescriptor = {
      ...meshTab,
      description: 'Mesh Mission Control · 协作与审计',
      order: 52,
      available: (_host, scope) => active.has(scope.sessionId) && matches(sessions.getSnapshot(), scope.sessionId),
      component: ({ scope, visible }: TabComponentProps) => visible ? <VisibleTab key={scope.sessionId} {...scope} /> : null,
    }
    inner.effect(() => {
      let unregister: (() => void) | undefined
      const sync = () => {
        // Record every exit, even if React batches it with a re-entry under the same ID.
        const next = new Map<string, number>()
        const list = sessions.getSnapshot()
        for (const id of Object.keys(list.byId)) {
          if (matches(list, id)) {
            // A denial between two renders must invalidate drafts even if the ID is reused.
            const previous = projection(list, id) === null ? undefined : active.get(id)
            next.set(id, previous ?? ++generation)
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
    }, 'mesh: native sidebar')
  })
}
