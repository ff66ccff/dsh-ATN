/** Minimal read-only mesh observer tab. Authorization and projection stay on the host. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type {} from 'dsh-better-sidebar'
import { meshSnapshot, type MeshSnapshot } from '../../mesh/observer-schema.ts'

type MeshNotice = 'revoked' | 'disconnected' | 'reconnected'
/** The trusted client bridge reports grant, login, workspace and connection changes. */
export interface MeshObserverLifecycle {
  /** Versioned bridges read this from the live authority independently of the RPC response. */
  currentEpoch?(sessionId: string): string | undefined
  /** Report an existing revocation or disconnect synchronously on subscription. */
  subscribe(listener: (notice: MeshNotice) => void): () => void
}
interface MeshObserver extends MeshObserverLifecycle {
  snapshot(target: { sessionId: string }, signal: AbortSignal): Promise<MeshSnapshot | null>
}
interface Source<T> { getSnapshot(): T; subscribe(listener: () => void): () => void }

declare module '@deepseek-ai/cordis' {
  interface Context {
    meshObserver: MeshObserver
    meshObserverLifecycle: MeshObserverLifecycle
  }
}

const tabId = 'dsh-atn:mesh'

export const inject: readonly string[] = []

export function apply(ctx: Context): void {
  // Never enable a pull-only connection without an invalidation channel.
  ctx.inject(['connection', 'meshObserverLifecycle'], inner => {
    if (inner.get('meshObserver')) return
    const connection = inner.get('connection') as ConnectionHandle
    const lifecycle = inner.meshObserverLifecycle
    const observer: MeshObserver = {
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
  ctx.inject(['betterSidebar', 'sessions', 'meshObserver'], inner => {
    const sessions = inner.sessions.list as Source<SessionListState>
    const observer = inner.meshObserver
    // A binding outlives individual panels. A hidden or remounted tab must
    // remember an invalidation even when React has no visible subscriber.
    let generation = 0
    const connected = () => ({ generation: ++generation, lifetime: new AbortController() })
    let binding: ReturnType<typeof connected> | 'revoked' | 'disconnected' | 'disposed' = connected()
    const listeners = new Set<() => void>()
    const subscribe = (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }
    const current = () => binding
    const update = (notice: MeshNotice | 'disposed') => {
      if (binding === 'disposed') return
      const previous = binding
      binding = notice === 'reconnected' ? connected() : notice
      if (typeof previous !== 'string') previous.lifetime.abort()
      for (const listener of listeners) listener()
    }
    inner.effect(() => {
      const unsubscribe = observer.subscribe(update)
      return () => {
        update('disposed')
        unsubscribe()
      }
    }, 'mesh: observer binding')
    inner.effect(() => inner.betterSidebar.registerTab({
      id: tabId,
      title: '协作',
      description: '只读协作事实',
      order: 52,
      single: true,
      available: (_host, scope) => Object.entries(sessions.getSnapshot().byId).some(([id, summary]) =>
        id === scope.sessionId && summary.projectionValues?.agentPreset === 'autonomous-mesh'),
      component: function MeshTab({ scope, visible }) {
        const state = useSyncExternalStore(subscribe, current)
        if (!visible || state === 'disposed') return null
        if (state === 'revoked') return <p role="alert">无权限查看协作记录。</p>
        if (state === 'disconnected') return <p role="alert">已断开，重连后将重新加载。</p>
        return <MeshPanel key={`${state.generation}:${scope.sessionId}`} observer={observer}
          sessionId={scope.sessionId} lifetime={state.lifetime.signal} />
      },
    }), 'mesh: observer sidebar')
  })
}

function MeshPanel({ observer, sessionId, lifetime }: {
  observer: MeshObserver; sessionId: string; lifetime: AbortSignal
}) {
  const [loading, setLoading] = useState(true)
  const [snapshot, setSnapshot] = useState<MeshSnapshot | null>(null)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const revision = useRef(-1)

  useEffect(() => {
    if (lifetime.aborted) return
    const request = new AbortController()
    const signal = AbortSignal.any([lifetime, request.signal])
    setSnapshot(null)
    setLoading(true)
    setError('')
    async function read() {
      try {
        const epoch = observer.currentEpoch?.(sessionId)
        if (observer.currentEpoch && !epoch) {
          setError('无权限查看协作记录。')
          return
        }
        const value = await observer.snapshot({ sessionId }, signal)
        if (signal.aborted) return
        const view = value?.view
        if (!value || view?.epoch !== epoch || observer.currentEpoch?.(sessionId) !== epoch
          || (view && view.sessionId !== sessionId)) {
          setError('无权限查看协作记录。')
          return
        }
        if (view) {
          if (!Number.isSafeInteger(view.revision) || view.revision < 0 || view.revision < revision.current) {
            setError('记录版本过旧，请稍后刷新。')
            return
          }
          revision.current = view.revision
        }
        setSnapshot(value)
      } catch {
        if (!signal.aborted) setError('加载失败，请刷新重试。')
      } finally {
        if (!signal.aborted) setLoading(false)
      }
    }
    void read()
    return () => request.abort()
  }, [observer, sessionId, lifetime, refresh])

  return <section aria-label="协作">
    <header>
      <h2>协作</h2>
      <button type="button" onClick={() => setRefresh(value => value + 1)}>刷新</button>
    </header>
    {loading && <p role="status">加载中…</p>}
    {error && <p role="alert">{error}</p>}
    {snapshot && <>
      <section aria-label="受理">
        <h3>受理</h3>
        {snapshot.contacts.length === 0 ? <p>暂无可见记录</p> : <ul>
          {snapshot.contacts.map(contact => <li key={`${contact.from}:${contact.to}:${contact.acceptedAt}`}>
            {contact.from} → {contact.to} · 受理 · {formatTime(contact.acceptedAt)}
          </li>)}
        </ul>}
      </section>
      <section aria-label="查阅">
        <h3>查阅</h3>
        {snapshot.reads.length === 0 ? <p>暂无可见记录</p> : <ul>
          {snapshot.reads.map(read => <li key={`${read.by}:${read.material}:${read.version}`}>
            {read.by} · 查阅 · {read.material} · {read.version}
          </li>)}
        </ul>}
      </section>
    </>}
  </section>
}

function formatTime(at: number): string {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return String(at)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}
