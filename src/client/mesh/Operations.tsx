import { useState } from 'react'
import type { MeshMissionControlSnapshot as Snapshot, MeshMissionControlAction as Action } from '../../mesh/mission-control-protocol.ts'
import type { Controls } from './MissionSession.tsx'

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 })
export const usd = (value?: number | null) => value == null ? '费用未知' : dollars.format(value)

type ConfirmProps = {
  label: string; target?: string; description: string; confirm: string
  controls: Controls; action: Action; danger?: boolean
}

export function Confirm({ label, target, description, confirm, controls, action, danger }: ConfirmProps) {
  const [open, setOpen] = useState(false)
  const disabled = action.type === 'stopAll' ? controls.pending === 'stopAll' : !!controls.pending
  if (!open) return <button type="button" className={danger ? 'mc-danger' : undefined}
    aria-label={target ? label + ' ' + target : label} disabled={disabled} onClick={async () => {
      if (action.type === 'approveMerge' && controls.reviewMerge && !await controls.reviewMerge(action.workspaceId)) return
      setOpen(true)
    }}>{label}</button>
  return <div className="mc-review" role="group" aria-label={label}>
    <p>{description}</p>
    <div className="mc-line">
      <button className={danger ? 'mc-danger' : 'mc-primary'} disabled={disabled}
        onClick={async () => { if (await controls.send(action)) setOpen(false) }}>{confirm}</button>
      <button disabled={disabled} onClick={() => setOpen(false)}>取消</button>
    </div>
  </div>
}

type Worker = Snapshot['roster'][number]

function WorkerControls({ worker, controls }: { worker: Worker; controls: Controls }) {
  const { actorId, state } = worker
  const [switching, setSwitching] = useState(false)
  if (state === 'retired' || state === 'failed' || state === 'spawning') return null
  const type = state === 'paused' ? 'resume' : state === 'waiting' ? 'wake' : 'pause'
  const label = { resume: '继续', wake: '唤醒', pause: '暂停' }[type]
  return <>
    <div className="mc-line mc-actions">
      <button aria-label={label + ' ' + actorId} disabled={!!controls.pending}
        onClick={() => void controls.send({ type, actorId })}>{label}</button>
      <button aria-label={'切换模型 ' + actorId} disabled={!!controls.pending}
        aria-expanded={switching} onClick={() => setSwitching(!switching)}>切换模型</button>
      <Confirm label="退役" target={actorId} confirm="确认退役" description={'停止并退役 ' + actorId + '？'}
        controls={controls} action={{ type: 'retire', actorId }} danger />
    </div>
    {switching && <form onSubmit={async event => {
      event.preventDefault()
      const fields = new window.FormData(event.currentTarget)
      const field = (key: string) => String(fields.get(key) ?? '').trim()
      if (await controls.send({ type: 'switchModel', actorId,
        model: field('model'), effort: field('effort'), reason: field('reason') })) setSwitching(false)
    }}>
      <label>模型<input name="model" aria-label="模型" required defaultValue={worker.model} /></label>
      <label>推理强度<input name="effort" aria-label="推理强度" required defaultValue={worker.effort} /></label>
      <label>原因<input name="reason" aria-label="原因" required /></label>
      <button className="mc-primary" disabled={!!controls.pending}>应用模型</button>
    </form>}
  </>
}

export function Roster({ workers, controls }: { workers: Worker[]; controls?: Controls }) {
  return <>
    <h3>成员 <small>{workers.length}</small></h3>
    {!workers.length && <p>暂无成员</p>}
    {workers.map(w => <article key={w.actorId} className="mc-card">
      <div className="mc-row"><strong>{w.actorId} · {w.role}</strong>
        <span className="mc-badge" data-level={w.state === 'working' ? 'ok' : w.state === 'failed' ? 'bad' : 'neutral'}>
          {w.state}{w.state === 'waiting' && ' · 0 token 休眠'}
        </span>
      </div>
      <p>{w.model} · {w.effort} · {w.workspaceMode}</p>
      {w.worktreePath && <code>{w.worktreePath}</code>}
      <div className="mc-row mc-meta"><span>{w.tokensUsed} tokens · {usd(w.costUsd)}</span>
        <span>{w.activeTaskId ?? '无当前任务'}</span></div>
      <time className="mc-meta">{w.lastActiveAt}</time>
      {controls && <WorkerControls worker={w} controls={controls} />}
    </article>)}
  </>
}

export function Workspaces({ workspaces, controls }: { workspaces: Snapshot['workspaces']; controls?: Controls }) {
  return <>
    <h3>工作区 <small>{workspaces.length}</small></h3>
    {!workspaces.length && <p>暂无工作区</p>}
    {workspaces.map(w => {
      const { workspaceId, mergeState } = w
      const conflict = mergeState === 'conflict' || w.conflictFiles.length > 0
      const review = w.mode === 'branch' && (mergeState === 'pending_review' || mergeState === 'conflict')
      const target = (w.branch ?? workspaceId) + ' · ' + w.path
      return <article key={workspaceId} className="mc-card">
        <div className="mc-row"><strong>{workspaceId} · {w.actorId}</strong>
          <span className="mc-badge" data-level={conflict ? 'bad' : 'neutral'}>{mergeState}</span></div>
        <p>{w.mode} · {w.dirtyFiles} 个改动</p>
        <code>{target}</code>
        <p className="mc-meta">独占写租约</p>
        <div className="mc-line">{w.writeLeases.map(glob => <code key={glob}>{glob}</code>)}{!w.writeLeases.length && '无'}</div>
        {conflict && <p data-level="bad">冲突 · {w.conflictFiles.join(' · ')}</p>}
        {controls && review && <div className="mc-line mc-actions">
          {!conflict && <Confirm label="批准合并" target={workspaceId} confirm="确认合并"
            description={'已审查 ' + target + ' 的 ' + w.dirtyFiles + ' 个改动，批准合并？'}
            controls={controls} action={{ type: 'approveMerge', workspaceId }} />}
          <Confirm label="中止合并" target={workspaceId} confirm="确认中止" description={'中止 ' + target + ' 的合并？'}
            controls={controls} action={{ type: 'abortMerge', workspaceId }} danger />
        </div>}
      </article>
    })}
  </>
}

export function Audit({ custody }: { custody: Snapshot['custody'] }) {
  return <>
    <h3>保管与回执</h3>
    <div className="mc-card">
      <div className="mc-line">{custody.activeGuards.map(name =>
        <span className="mc-badge" data-level="ok" key={name}>{name}</span>)}</div>
      <div className="mc-row"><span>待确认 {custody.pendingReceipts}</span><span>已确认 {custody.ackedReceipts}</span>
        <span>拒绝 {custody.totalRefusals}</span></div>
    </div>
    <h3>最近拒绝</h3>
    {!custody.recentRefusals.length && <p>暂无拒绝记录</p>}
    {custody.recentRefusals.map((r, i) => <article key={i} className="mc-card">
      <strong data-level="bad">{r.code}</strong>
      <p>{r.actorId} · {r.channel}</p><p>{r.detail}</p><time className="mc-meta">{r.at}</time>
    </article>)}
  </>
}
