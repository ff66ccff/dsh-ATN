/** Minimal read-only mesh observer tab. Authorization and projection stay on the host. */
import { useEffect, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type {} from 'dsh-better-sidebar'
import { meshSnapshot, type MeshSnapshot } from '../../mesh/observer-schema.ts'

type MeshNotice = 'revoked' | 'disconnected' | 'reconnected'
/** The trusted client bridge reports grant, login, workspace and connection changes. */
export interface MeshObserverLifecycle {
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
    inner.effect(() => inner.betterSidebar.registerTab({
      id: tabId,
      title: '协作',
      description: '只读协作事实',
      order: 52,
      single: true,
      available: (_host, scope) => Object.entries(sessions.getSnapshot().byId).some(([id, summary]) =>
        id === scope.sessionId && summary.projectionValues?.agentPreset === 'autonomous-mesh'),
      component: ({ scope, visible }) => visible
        ? <MeshPanel key={scope.sessionId} observer={inner.meshObserver} sessionId={scope.sessionId} />
        : null,
    }), 'mesh: observer sidebar')
  })
}

function MeshPanel({ observer, sessionId }: { observer: MeshObserver; sessionId: string }) {
  const [loading, setLoading] = useState(true)
  const [snapshot, setSnapshot] = useState<MeshSnapshot | null>(null)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    let active = true
    let generation = 0
    let pending: AbortController | undefined

    const clear = (message: string) => {
      generation++
      pending?.abort()
      setSnapshot(null)
      setLoading(false)
      setError(message)
    }
    const beginRead = () => {
      const current = ++generation
      pending?.abort()
      pending = new AbortController()
      setSnapshot(null)
      setLoading(true)
      setError('')
      void observer.snapshot({ sessionId }, pending.signal).then(value => {
        if (!active || current !== generation) return
        if (value === null) {
          setSnapshot(null)
          setError('无权限查看协作记录。')
        } else {
          setSnapshot(value)
        }
        setLoading(false)
      }, () => {
        if (!active || current !== generation) return
        setSnapshot(null)
        setError('加载失败，请刷新重试。')
        setLoading(false)
      })
    }
    const unsubscribe = observer.subscribe(notice => {
      if (!active) return
      if (notice === 'reconnected') beginRead()
      else if (notice === 'revoked') clear('无权限查看协作记录。')
      else clear('已断开，重连后将重新加载。')
    })
    beginRead()
    return () => {
      active = false
      generation++
      pending?.abort()
      unsubscribe()
    }
  }, [observer, sessionId, refresh])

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
