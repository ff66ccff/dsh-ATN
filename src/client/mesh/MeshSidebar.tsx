import { MESH_SIDEBAR_TAB_ID } from '../../mesh/mission-control-protocol.ts'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { meshPageSchema, type MeshPage, type MeshRow } from './page.ts'

export type { MeshPage, MeshRow }

/** A stable snapshot. Rotate epoch on connection, login, workspace, run or grant changes. */
export type MeshBinding = 'offline' | 'unknown' | 'denied' | { readonly epoch: string }

export interface MeshSource {
  /** T5 snapshots must drop displayed rows while refreshing authority. */
  readonly clearOnRead?: boolean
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

export const meshTab = { id: MESH_SIDEBAR_TAB_ID, title: '协作', single: true } as const

/** A replaceable Better Sidebar descriptor for a single observer provider. */
export function createMeshTab(source: MeshSource) {
  const getBinding = () => source.getSnapshot()
  const subscribe = (notify: () => void) => source.subscribe(notify)

  function Panel({ sessionId }: { sessionId: string }) {
    const binding = useSyncExternalStore(subscribe, getBinding)
    return <section className="mesh-sidebar" aria-label="协作">
      <style>{styles}</style>
      {typeof binding === 'string' || !binding.epoch?.trim() || !sessionId.trim()
        ? <p aria-live="polite">{unavailable[typeof binding === 'string' ? binding : 'unknown']}</p>
        : <Feed key={JSON.stringify([sessionId, binding.epoch])} source={source} sessionId={sessionId} binding={binding} />}
      <footer>关闭面板不会停止任务。请使用宿主的停止控件取消执行。</footer>
    </section>
  }

  return {
    ...meshTab,
    component: ({ scope, visible }: TabProps) => visible ? <Panel sessionId={scope.sessionId} /> : null,
  }
}

function Feed({ source, sessionId, binding }: {
  source: MeshSource
  sessionId: string
  binding: { readonly epoch: string }
}) {
  const refresh = useRef<() => void>()
  const [loading, setLoading] = useState(true)
  const [page, setPage] = useState<MeshPage>()
  const [error, setError] = useState('')
  // The watermark survives a cleared page, but never a session or epoch change.
  const revision = useRef(-1)

  useEffect(() => {
    let controller: AbortController | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let readingChanges = false
    let queued = false
    async function read(fromNotice = false) {
      if (source.getSnapshot() !== binding) return
      clearTimeout(timer)
      controller?.abort()
      controller = new AbortController()
      const { signal } = controller
      const current = () => !signal.aborted && source.getSnapshot() === binding
      readingChanges = fromNotice
      queued = false
      if (source.clearOnRead) setPage(undefined)
      setLoading(true)
      setError('')
      try {
        const value = await source.snapshot({ sessionId }, signal)
        if (!current()) return
        // Reject the whole response before caching any facts or updating the watermark.
        const result = value === 'denied' ? value : meshPageSchema.parse(value)
        if (result === 'denied' || result.sessionId !== sessionId || result.epoch !== binding.epoch) {
          setPage(undefined)
          setError(unavailable.denied)
          setLoading(false)
          readingChanges = false
          return
        }
        if (result.revision < revision.current) {
          setError('记录版本过旧，请稍后刷新。')
        } else {
          revision.current = result.revision
          setPage(result)
        }
      } catch {
        if (!current()) return
        setPage(undefined)
        setError('加载失败，请刷新重试。')
      }
      readingChanges = false
      if (queued) return void read(true)
      setLoading(false)
      timer = setTimeout(() => void read(), 30_000)
    }
    // Supersede the old request synchronously. Further notices under this same
    // grant schedule one trailing read, so a busy host cannot starve the view.
    const unsubscribe = source.subscribe(() => {
      if (source.getSnapshot() !== binding) return
      if (readingChanges) queued = true
      else void read(true)
    })
    refresh.current = () => void read()
    refresh.current()
    return () => {
      refresh.current = undefined
      controller?.abort()
      clearTimeout(timer)
      unsubscribe()
    }
  }, [source, sessionId, binding])

  return <>
    <header>
      <h2>{page?.sessionName ?? '协作'}</h2>
      <button type="button" onClick={() => refresh.current?.()}>刷新</button>
    </header>
    <div role="status" aria-live="polite">
      {error}
      {loading && <p>{page ? '待刷新' : '加载中…'}</p>}
      {!loading && !error && page?.rows.length === 0 && <p>暂无可见记录</p>}
    </div>
    {page && <div aria-busy={loading}>
      <p>活跃人数{page.active ?? '未知'} · 剩余请求{page.remainingRequests ?? '未知'}</p>
      <p>{stopStatus[page.stop]}</p>
      {page.solo && <p>当前独自工作</p>}
      {page.teamEnabled === false && <p>团队任务板未开启</p>}
      {page.rows.length > 0 && <>
        <h3>最近联系</h3>
        <Contacts rows={page.rows} />
      </>}
    </div>}
  </>
}

function Contacts({ rows }: { rows: readonly MeshRow[] }) {
  // Prepending another contact must not remount a focused disclosure. Only count identical facts.
  const counts = new Map<string, number>()
  return <>
    <ol>{rows.map(row => {
      const fact = JSON.stringify([row.at, row.actor, row.kind, row.kind === 'received' && row.peer,
        row.material?.alias, row.material?.version])
      const occurrence = counts.get(fact) ?? 0
      counts.set(fact, occurrence + 1)
      return <li key={fact + occurrence}>
        {row.at && <time>{row.at} </time>}<strong>{row.actor}</strong>
        {row.kind === 'received' && <> → <strong>{row.peer}</strong> · 宿主已接收
          {row.persistence === 'unknown' && '（仅确认受理，保存未确认）'}</>}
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
