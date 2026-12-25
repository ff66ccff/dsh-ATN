import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

/** Display facts already authorized by the server. Never accept a raw session or message. */
export type MeshRow = {
  readonly at: string
  readonly actor: string
  readonly material?: { readonly alias: string; readonly version: string }
} & (
  | { readonly kind: 'received'; readonly peer: string; readonly persistence: 'confirmed' | 'unknown' }
  | { readonly kind: 'opened' }
  | { readonly kind: 'adopted'; readonly source: 'member' }
  | { readonly kind: 'unknown' }
)

export interface MeshPage {
  readonly sessionId: string
  readonly epoch: string
  readonly revision: number
  readonly sessionName: string
  readonly active: number | null
  readonly remainingRequests: number | null
  readonly stop: 'open' | 'cancel-requested' | 'cancelled' | 'requested' | 'settled' | 'unknown'
  readonly solo?: boolean
  readonly teamEnabled?: boolean
  readonly rows: readonly MeshRow[]
}

/** A stable snapshot. Rotate epoch on connection, login, workspace, run or grant changes. */
export type MeshBinding = 'offline' | 'unknown' | 'denied' | { readonly epoch: string }

export interface MeshSource {
  getSnapshot(): MeshBinding
  /** Notify on either a binding change or a change to the visible facts. */
  subscribe(listener: () => void): () => void
  snapshot(target: { sessionId: string }, signal: AbortSignal): Promise<MeshPage | 'denied'>
}

interface TabProps {
  readonly scope: { readonly sessionId: string }
  readonly visible: boolean
}

const unavailable = {
  unknown: '尚未收到宿主状态',
  offline: '已离线，重连后将重新加载。',
  denied: '无权限查看协作记录。',
}

const stopStatus = {
  open: '未请求停止',
  'cancel-requested': '已请求取消本轮',
  cancelled: '本轮已取消',
  requested: '正在停止协作',
  settled: '协作已停止',
  unknown: '停止状态未知',
}

/** A replaceable Better Sidebar descriptor. Registration and the read adapter belong to the host. */
export function createMeshTab(source: MeshSource) {
  const subscribe = (listener: () => void) => source.subscribe(listener)
  const getBinding = () => source.getSnapshot()

  function Panel({ sessionId }: { sessionId: string }) {
    const binding = useSyncExternalStore(subscribe, getBinding)
    return <section className="mesh-sidebar" aria-label="协作">
      <style>{styles}</style>
      {typeof binding === 'string' || !binding.epoch || !sessionId
        ? <p aria-live="polite">{unavailable[typeof binding === 'string' ? binding : 'unknown']}</p>
        : <Feed key={JSON.stringify([sessionId, binding.epoch])} source={source} sessionId={sessionId} binding={binding} />}
      <footer>关闭面板不会停止任务。请使用宿主的停止控件取消执行。</footer>
    </section>
  }

  return {
    id: 'dsh-atn:mesh',
    title: '协作',
    single: true,
    component: ({ scope, visible }: TabProps) => visible ? <Panel sessionId={scope.sessionId} /> : null,
  }
}

function Feed({ source, sessionId, binding }: {
  source: MeshSource
  sessionId: string
  binding: { readonly epoch: string }
}) {
  const [request, refresh] = useState(0)
  const [loading, setLoading] = useState(true)
  const [page, setPage] = useState<MeshPage>()
  const [error, setError] = useState('')
  // The watermark survives a cleared page, but never a session or epoch change.
  const revision = useRef(-1)

  useEffect(() => {
    const controller = new AbortController()
    const current = () => !controller.signal.aborted && source.getSnapshot() === binding
    const invalidate = () => {
      if (current()) refresh(n => n + 1)
    }
    const unsubscribe = source.subscribe(invalidate)
    let timer: ReturnType<typeof setTimeout> | undefined
    async function read() {
      setLoading(true)
      setError('')
      try {
        const result = await source.snapshot({ sessionId }, controller.signal)
        if (!current()) return
        if (result === 'denied' || result.sessionId !== sessionId || result.epoch !== binding.epoch) {
          setPage(undefined)
          setError(unavailable.denied)
        } else if (!Number.isSafeInteger(result.revision) || result.revision < 0 || result.revision < revision.current) {
          setError('记录版本过旧，请稍后刷新。')
        } else {
          revision.current = result.revision
          setPage(result)
          timer = setTimeout(invalidate, 30_000)
        }
      } catch {
        if (!current()) return
        setPage(undefined)
        setError('加载失败，请刷新重试。')
      }
      setLoading(false)
    }
    void read()
    return () => {
      controller.abort()
      clearTimeout(timer)
      unsubscribe()
    }
  }, [source, sessionId, binding, request])

  return <>
    <header>
      <h2>{page?.sessionName ?? '协作'}</h2>
      <button type="button" onClick={() => refresh(n => n + 1)}>刷新</button>
    </header>
    <div aria-live="polite">{error}</div>
    {loading && <p>{page ? '待刷新' : '加载中…'}</p>}
    {page && <div aria-busy={loading}>
      <p>活跃人数{page.active ?? '未知'} · 剩余请求{page.remainingRequests ?? '未知'}</p>
      <p>{stopStatus[page.stop]}</p>
      {page.solo && <p>当前独自工作</p>}
      {page.teamEnabled === false && <p>团队任务板未开启</p>}
      <h3>最近联系</h3>
      <Contacts rows={page.rows} />
    </div>}
  </>
}

function Contacts({ rows }: { rows: readonly MeshRow[] }) {
  if (!rows.length) return <p>暂无可见记录</p>
  // Prepending another contact must not remount a focused disclosure. Only count identical facts.
  const counts = new Map<string, number>()
  return <>
    <ol>{rows.map(row => {
      const fact = JSON.stringify([row.at, row.actor, row.kind, row.kind === 'received' && row.peer,
        row.material?.alias, row.material?.version])
      const occurrence = counts.get(fact) ?? 0
      counts.set(fact, occurrence + 1)
      return <li key={fact + occurrence}>
        <time>{row.at}</time> <strong>{row.actor}</strong>
        {row.kind === 'received' && <> → <strong>{row.peer}</strong> · 宿主已接收
          {row.persistence === 'unknown' && '（保存未确认）'}</>}
        {row.kind === 'opened' && ' · 已查阅（宿主已提供片段）'}
        {row.kind === 'adopted' && row.source === 'member' && ' · 成员自述已采纳'}
        {row.kind === 'unknown' && ' · 结果待确认'}
        {row.material && <details>
          <summary>材料与版本</summary>
          <div>{row.material.alias} · {row.material.version}</div>
        </details>}
      </li>
    })}</ol>
    {!rows.some(row => row.material) && <p>本页无可见材料</p>}
  </>
}

const styles = `
.mesh-sidebar{box-sizing:border-box;width:100%;min-width:0;min-height:0;max-height:100%;overflow:auto;overflow-wrap:anywhere;padding:12px;font:inherit;font-size:13px;line-height:1.6;color:var(--dsw-alias-label-primary)}
.mesh-sidebar header{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:space-between}
.mesh-sidebar h2{font-size:16px;margin:0;min-width:0;flex:1}
.mesh-sidebar h3{margin:16px 0 4px;font-size:13px}
.mesh-sidebar p{margin:4px 0}
.mesh-sidebar ol{list-style:none;margin:0;padding:0}
.mesh-sidebar li,.mesh-sidebar footer{border-top:1px solid var(--dsw-alias-border-l1,#8885);padding:10px 0}
.mesh-sidebar time,.mesh-sidebar footer{font-size:12px;color:var(--dsw-alias-label-secondary)}
.mesh-sidebar footer{margin-top:12px}
.mesh-sidebar button,.mesh-sidebar summary{cursor:pointer;font:inherit;color:var(--dsw-alias-state-business-primary,inherit)}
.mesh-sidebar button{background:transparent;border:1px solid var(--dsw-alias-border-l1,#8885);border-radius:5px;padding:4px 10px}
.mesh-sidebar summary{margin-top:4px}
.mesh-sidebar button:hover,.mesh-sidebar summary:hover{background:var(--dsw-alias-bg-layer-2)}
.mesh-sidebar :focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,currentColor);outline-offset:2px}
`
