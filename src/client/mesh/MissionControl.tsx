import { useState } from 'react'
import type { MeshMissionControlSnapshot as Snapshot } from '../../mesh/mission-control-protocol.ts'
import type { Controls } from './MissionSession.tsx'
import { Overview } from './Overview.tsx'
import { Board } from './Board.tsx'
import { Audit, Confirm, Roster, Workspaces, usd } from './Operations.tsx'
import { styles } from './mission-styles.ts'

const tabs = ['总览', '成员', '看板', '工作区', '审计'] as const
type Page = typeof tabs[number]
type Props = { snapshot: Snapshot; controls?: Controls; error: string }

function Meter({ label, used, cap, cost }: {
  label: string; used: number | null; cap: number | null; cost?: boolean
}) {
  const display = (n: number | null) => n === null ? '未知' : cost ? usd(n / 1e6) : n.toLocaleString('en-US')
  const ratio = used !== null && cap ? used / cap : undefined
  return <div className="mc-meter">
    <div className="mc-row"><span>{label}</span><span>{display(used)} / {display(cap)}</span></div>
    {ratio === undefined ? <div className="mc-track" /> :
      <progress aria-label={label} max={cap!} value={used!} data-level={ratio >= 1 ? 'bad' : ratio >= .8 ? 'warn' : 'ok'} />}
  </div>
}

function Header({ snapshot: s, controls, navigate }: Omit<Props, 'error'> & { navigate(page: Page): void }) {
  const { route, monitor, budget, capabilities, custody } = s
  const mesh = route.mode === 'mesh'
  const next = mesh ? 'Solo' : 'Mesh'
  const health = monitor.health === 'healthy' ? 'ok' : monitor.health === 'degraded' || monitor.health === 'stalled' ? 'warn' : 'bad'
  return <>
    <header>
      <div className="mc-row">
        <h2><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
          <path d="M12 4 4 18h16Z" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <g fill="currentColor"><circle cx="12" cy="4" r="3"/><circle cx="4" cy="18" r="3"/><circle cx="20" cy="18" r="3"/></g>
        </svg> Mission Control</h2>
        <span className="mc-badge" data-level={health}><i />{monitor.health}</span>
      </div>
      <div className="mc-row mc-meta"><span>{s.sessionId}</span>
        <time dateTime={s.generatedAt} title={s.generatedAt}>{s.generatedAt.split('T').at(-1)?.slice(0, 8)}</time>
      </div>
    </header>
    <div className="mc-card mc-summary">
      <div className="mc-row">
        <div className="mc-line">
          <strong className="mc-badge">{mesh ? 'Mesh' : 'Solo'}</strong>
          {route.autoRouted ? '自动路由' : '手动路由'} · 度 {route.activeDegree}/{route.degreeCeiling}
        </div>
        {controls ? <button disabled={!!controls.pending} onClick={() => void controls.send({
          type: 'overrideRoute', mode: mesh ? 'solo' : 'mesh',
        })}>切换至 {next}</button> : <span className="mc-meta">只读</span>}
      </div>
      <p className="mc-meta">{route.reason}</p>
      <Meter label="Tokens" used={budget.tokensUsed} cap={budget.tokenCap} />
      <Meter label="步骤" used={budget.stepsUsed} cap={budget.stepCap} />
      <Meter label="费用" used={budget.costMicroUsd} cap={budget.costCapMicroUsd} cost />
      <div className="mc-row mc-limit">
        <details>
          <summary><span className="mc-badge" data-level={custody.activeGuards.length ? 'ok' : 'warn'}>
            Tier A · {custody.activeGuards.length ? custody.activeGuards.length + ' 项守卫' : '未启用守卫'}
          </span> <span title="不支持整轮原子回滚">Tier B 受限</span></summary>
          <p>{custody.activeGuards.join(' · ')}</p>
          <div className="mc-line">{Object.entries(capabilities.tierA).map(([name, active]) =>
            <span key={name} className="mc-meta">{active ? '✓' : '–'} {name}</span>)}</div>
          <p>宿主不支持整轮原子回滚</p>
          <p className="mc-meta">{capabilities.tierB.unsupported.join(' · ')}</p>
        </details>
        {budget.stopBarrierActive && <strong data-level="bad">停止屏障已启用</strong>}
        {controls && <Confirm label="紧急停止" confirm="确认停止全部" danger controls={controls}
          action={{ type: 'stopAll' }} description="请求停止本会话全部工作。已产生的变更不会回滚。" />}
      </div>
    </div>
    {monitor.alerts.map(alert => <div className="mc-alert" key={alert.id}
      data-level={alert.severity === 'critical' ? 'bad' : alert.severity}>
      <div className="mc-row"><strong title={alert.at}>{alert.message}</strong>
        <button onClick={() => navigate(alert.kind === 'unacked_handoff' ? '审计' :
          alert.kind === 'deadlock' ? '总览' : '成员')}>{alert.kind === 'unacked_handoff' ? '查看回执' :
            alert.kind === 'deadlock' ? '查看依赖' : '查看成员'}</button>
      </div>
      {alert.suggestedAction && <p>{alert.suggestedAction}</p>}
    </div>)}
  </>
}

export function MissionControl({ snapshot: s, controls, error }: Props) {
  const [page, navigate] = useState<Page>('总览')
  return <section aria-label="Mesh Mission Control" className="mesh-mc">
    <style>{styles}</style>
    <Header snapshot={s} controls={controls} navigate={navigate} />
    <div className="mc-dock">
      <nav aria-label="协作面板">{tabs.map(tab => <button key={tab} aria-pressed={tab === page}
        onClick={() => navigate(tab)}>{tab}</button>)}</nav>
      {controls?.pending && <p role="status">{controls.pending} · 处理中…</p>}
      {error && <p data-level="bad" role="alert">{error}</p>}
    </div>
    {page === '总览' && <Overview topology={s.topology} tasks={s.tasks} />}
    {page === '成员' && <Roster workers={s.roster} controls={controls} />}
    {page === '看板' && <Board posts={s.board} controls={controls} />}
    {page === '工作区' && <Workspaces workspaces={s.workspaces} controls={controls} />}
    {page === '审计' && <Audit custody={s.custody} />}
  </section>
}
