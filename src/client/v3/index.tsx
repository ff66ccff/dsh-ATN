import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { fiberIsLive } from '../../cordis-lifecycle.ts'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { TabComponentProps, TabDescriptor } from 'dsh-better-sidebar/client/service'
import { bindRemote, MeshV3Session, type MeshV3Remote } from './MeshV3Session.tsx'

const tabId = 'dsh-atn:mesh-v3'

function eligible(list: SessionListState, sessionId: string) {
  const id = sessionId as SessionListState['ids'][number]
  if (!id.trim() || list.phase === 'pending') return false
  const summary = list.byId[id]?.projectionValues
  if (summary?.agentPreset !== 'mesh-v3') return false
  const view = list.projectionsBySession?.[id]
  if (view?.state === 'error' || view?.state === 'migration-required') return false
  if (view && Object.hasOwn(view.values, 'agentPreset') && Reflect.get(view.values, 'agentPreset') !== 'mesh-v3') return false
  // Optional public availability can veto visibility. It never supplies private rows or capabilities.
  const values = view && Object.hasOwn(view.values, tabId) ? view.values : summary
  if (!Object.hasOwn(values, tabId)) return true
  const hint: unknown = Reflect.get(values, tabId)
  return hint === true || (!!hint && typeof hint === 'object' && 'available' in hint && hint.available === true &&
    (!('sessionId' in hint) || hint.sessionId === id) && (!('presetId' in hint) || hint.presetId === 'mesh-v3') &&
    (!('authorized' in hint) || hint.authorized === true))
}

export function registerMeshV3Sidebar(ctx: Context): void {
  ctx.inject(['sessions'], host => {
    const sessions = host.sessions.list
    function allowed(id: string) {
      const list = sessions.getSnapshot()
      return (!list.ids || list.ids.includes(id as SessionListState['ids'][number])) && eligible(list, id)
    }
    let generation = 0
    let members = new Map<string, number>()
    let remote: MeshV3Remote | undefined
    let sidebar: Context['betterSidebar'] | undefined
    let unregister: (() => void) | undefined
    let slots: Context['slots'] | undefined
    let removeBanner: (() => void) | undefined
    const listeners = new Set<() => void>()
    function subscribe(notify: () => void) {
      listeners.add(notify)
      return () => { listeners.delete(notify) }
    }
    function Banner({ sessionId }: PropsRuntime<'conversation.session.header.actions'>) {
      const show = useSyncExternalStore(subscribe, () => !sidebar && members.has(sessionId) && allowed(sessionId))
      return show ? <span role="status">Mesh v3 · 启用 Better Sidebar 0.37.0 后可查看交付与控制。</span> : null
    }

    function Visible({ scope }: Pick<TabComponentProps, 'scope'>) {
      const id = scope.sessionId
      const current = useRef(scope)
      useLayoutEffect(() => { current.current = scope }, [scope])
      const membership = useSyncExternalStore(subscribe, () => sidebar && allowed(id) ? members.get(id) : undefined)
      const service = remote
      if (!membership) return <p role="status">会话已切换，控制已锁定。</p>
      if (!service) return <p role="status">Mesh v3 服务不可用，请检查当前 Profile。</p>
      return <MeshV3Session key={membership} sessionId={id} remote={service}
        inScope={() => current.current.sessionId === id && members.get(id) === membership &&
          !!sidebar && remote === service && allowed(id)} />
    }
    const descriptor: TabDescriptor = {
      id: tabId, title: 'Mesh v3', order: 53, single: true,
      description: '查看交付、用量、路由与审查，控制当前运行',
      available: (_, scope) => members.has(scope.sessionId) && allowed(scope.sessionId),
      component: ({ scope, visible }) => visible ? <Visible key={scope.sessionId} scope={scope} /> : null,
    }

    function sync() {
      const list = sessions.getSnapshot()
      const next = new Map<string, number>()
      if (fiberIsLive(host.fiber)) {
        for (const id of list.ids ?? Object.keys(list.byId)) {
          if (eligible(list, id)) next.set(id, members.get(id) ?? ++generation)
        }
      }
      // Record exits synchronously, even if React batches removal and re-entry.
      members = next
      if (sidebar && members.size) unregister ??= sidebar.registerTab(descriptor)
      else { unregister?.(); unregister = undefined }
      if (!sidebar && slots && members.size) {
        const service = slots
        removeBanner ??= service.inject('conversation.session.header.actions', () => service.register({
          name: 'conversation.session.header.actions', id: 'dsh-atn:mesh-v3-fallback', order: 14,
        }, Banner))
      } else { removeBanner?.(); removeBanner = undefined }
      for (const listener of listeners) listener()
    }

    host.inject(['betterSidebar'], bound => {
      bound.effect(() => {
        sidebar = bound.betterSidebar
        sync()
        return () => { sidebar = undefined; members.clear(); sync() }
      }, 'mesh-v3: native sidebar')
    })
    host.inject(['slots'], bound => {
      bound.effect(() => {
        slots = bound.slots
        sync()
        return () => { slots = undefined; sync() }
      }, 'mesh-v3: header guidance')
    })
    bindRemote(host, service => {
      remote = service
      members.clear()
      sync()
    })
    host.effect(() => {
      sync()
      const unsubscribe = sessions.subscribe(sync)
      return () => {
        unsubscribe()
        members.clear()
        unregister?.()
        unregister = undefined
        removeBanner?.()
        removeBanner = undefined
        for (const listener of listeners) listener()
      }
    }, 'mesh-v3: session membership')
  })
}
