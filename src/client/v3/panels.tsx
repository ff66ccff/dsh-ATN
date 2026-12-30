import { useState, type ReactNode } from 'react'
import type { Controls } from './MeshV3Session.tsx'
import type { Command, Review, Snapshot, Summary } from './types.ts'

const number = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 7 })
function fmt(value?: number | null) {
  return value != null && Number.isFinite(value) ? number.format(value) : 'N/A'
}
function share(value?: number | null) {
  return value == null ? 'N/A' : fmt(value * 100) + '%'
}
function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return <dl>{rows.map(([key, value]) =>
    <div key={key}><dt>{key}</dt><dd>{value ?? 'N/A'}</dd></div>)}</dl>
}
function Tiles({ rows }: { rows: [string, number | null | undefined][] }) {
  return <div className="v3-tiles">{rows.map(([name, value]) =>
    <div key={name}><small>{name}</small><b>{fmt(value)}</b></div>)}</div>
}

const outcomes: Record<string, string> = {
  accepted: '已验收', reverted: '已回退', blocked: '阻塞', failed: '失败', pending: '待验收',
}
export function Delivery({ view }: { view: Snapshot }) {
  const s = view.summary
  return <>
    <div className="v3-yield">
      <span>已验收 Y</span><strong>{fmt(s.acceptedWeight)}</strong>
      <span>可验收 {fmt(s.eligibleWeight)}</span>
      {s.eligibleWeight > 0 && <progress aria-label="验收权重进度" value={s.acceptedWeight} max={s.eligibleWeight} />}
    </div>
    <Tiles rows={[['已回退', s.revertedWeight], ['失败', s.failedCount], ['阻塞', s.blockedCount]]} />
    <h3>验收清单 J <small>{view.items.length} 项可见</small></h3>
    {!view.items.length && <p>当前范围内没有验收项。</p>}
    <ol>{view.items.map(item => <li key={item.id}>
      <div className="v3-line"><b>{item.id}</b><span data-tone={item.dependenciesValid && item.status === 'accepted'
        ? 'good' : 'warn'}>{outcomes[item.status] ?? item.status}</span></div>
      <small>权重 {fmt(item.weight)} · {item.dependenciesValid ? '依赖有效' : '依赖失效'} · {
        { open: '回退观察中', closed: '观察窗结束', none: '无观察窗' }[item.revertWindow]
      }</small>
    </li>)}</ol>
  </>
}

function ledger(s: Summary) {
  const { uncached: u, read: h, write: w, output: o } = s
  const detail = u != null && h != null && w != null && o != null ? u + h + w + o : null
  const mismatch = detail != null && s.total != null && detail !== s.total
  const total = mismatch ? null : s.total ?? detail
  const complete = s.usageCoverage === 1 && !mismatch
  const priced = complete && detail != null && !!s.priceVersion
  const input = u != null && h != null && w != null ? u + h + w : 0
  return {
    total, mismatch, complete, priced,
    hitShare: complete && detail != null && input > 0 && h != null ? h / input : null,
  }
}

export function Efficiency({ s }: { s: Summary }) {
  const { total, complete, priced, mismatch } = ledger(s)
  const range = s.totalRange
  const costCoverage = s.costCoverage === undefined ? s.usageCoverage : s.costCoverage
  const comparable = complete && !s.partial && total != null && total > 0
  function rate(denominator?: number | null, scale = 1) {
    return comparable && denominator != null && denominator > 0
      ? fmt(scale * s.acceptedWeight / denominator) : 'N/A'
  }
  return <>
    <h3>原始用量 T <small>覆盖率 {share(s.usageCoverage)}</small></h3>
    {!complete && <p className="v3-note" data-tone="warn">{mismatch ? '总数与明细不符' : '用量未覆盖全部尝试'} · {
      !mismatch && range && range[0] <= range[1] ? '范围 ' + fmt(range[0]) + '–' + fmt(range[1]) : '范围 N/A'
    }</p>}
    {complete && total === 0 && <p className="v3-note">确定性完成量 {fmt(s.acceptedWeight)} · 比率 N/A</p>}
    <Rows rows={[
      ['U 未缓存', fmt(s.uncached)], ['H 缓存读', fmt(s.read)], ['W 缓存写', fmt(s.write)], ['O 输出', fmt(s.output)],
      [complete ? '总量 T' : '已观测 T', fmt(total)], ['冻结预留（另列）', fmt(s.held)],
    ]} />
    <h3>三本账 · 产出率</h3>
    <small>费用覆盖率 {share(costCoverage)}</small>
    <Rows rows={[
      ['10⁶ Y/T', rate(total, 1e6)], ['等价用量 Tₑq', fmt(priced ? s.equivalentTokens : null)],
      ['Y/Tₑq', rate(priced && costCoverage === 1 ? s.equivalentTokens : null)], ['实测 C · USD', fmt(priced ? s.observedCost : null)],
      ['Y/C', rate(priced && costCoverage === 1 ? s.observedCost : null)], ['计价版本', s.priceVersion], ['p95 · ms', fmt(s.p95Ms)],
    ]} />
    {!comparable && <small>只对同范围、完整且非零的用量计算产出率。</small>}
  </>
}

const tiers = ['Tier 0 · 确定性宿主', 'Tier 1 · DeepSeek Flash', 'Tier 2 · DeepSeek Pro', 'Tier 3 · Optional Cross-Family']
export function Routing({ s }: { s: Summary }) {
  return <>
    <h3>实际路由</h3>
    <b className="v3-tag">{s.tier == null ? 'N/A' : tiers[s.tier]}</b>
    <Rows rows={[['模型版本', s.modelVersion], ['阶段', s.stage], ['策略版本', s.policyVersion]]} />
    <h3>Dinkelbach 决策</h3>
    <p className="v3-note">{s.reason ?? '尚无决策说明'}</p>
    <Rows rows={[['影子价格 ρ*', fmt(s.rho)], ['保守下界 LCB', fmt(s.scoreLCB)]]} />
    <table aria-label="决策增量对照">
      <thead><tr><th>增量</th><th>预测</th><th>实测</th></tr></thead>
      <tbody>
        <tr><th scope="row">ΔY</th><td>{fmt(s.predictedDeltaY)}</td><td>{fmt(s.observedDeltaY)}</td></tr>
        <tr><th scope="row">ΔT</th><td>{fmt(s.predictedDeltaT)}</td><td>{fmt(s.observedDeltaT)}</td></tr>
      </tbody>
    </table>
  </>
}

export function Cache({ s }: { s: Summary }) {
  const { hitShare } = ledger(s)
  return <>
    <h3>KV 缓存</h3>
    <Rows rows={[['前缀类别', s.prefixClass], ['命中率 H/(U+H+W)', share(hitShare)]]} />
    {hitShare != null && <progress aria-label="缓存命中率" max={1} value={hitShare} />}
    <h3>上下文归因 <small>{s.attribution === 'exclusive' ? '互斥拆账' : '估算'}</small></h3>
    <Rows rows={[['初始化', fmt(s.initTokens)], ['重放', fmt(s.replayTokens)],
      ['引用', fmt(s.refTokens)], ['取回', fmt(s.fetchTokens)], ['消费者数', fmt(s.consumerCount)]]} />
    <small>阶段归因不再加入 T。估算可能重叠。</small>
  </>
}

function Start({ controls }: { controls: Controls }) {
  const [count, setCount] = useState(1)
  const [error, setError] = useState('')
  return <form onSubmit={event => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const weights = data.getAll('weight')
    const criteria = data.getAll('id').map((id, index) => ({ id: String(id).trim(), weight: Number(weights[index]) }))
    if (criteria.some(c => !c.id || c.weight <= 0 || !Number.isFinite(c.weight)) ||
      new Set(criteria.map(c => c.id)).size !== criteria.length) {
      setError('请填写不重复的验收项 ID 和正权重。')
      return
    }
    setError('')
    controls.send({ type: 'start', args: { criteria } })
  }}>
    <p>填写宿主已登记的验收项。启动后冻结清单和权重。</p>
    {Array.from({ length: count }, (_, index) => <div key={index} className="v3-pair">
      <label>验收项 ID<input name="id" aria-label="验收项 ID" /></label>
      <label>权重<input name="weight" aria-label="权重" type="number" min="0" step="any" defaultValue="1" /></label>
    </div>)}
    {error && <p role="alert" data-tone="bad">{error}</p>}
    <div className="v3-line">
      <button type="button" onClick={() => setCount(count + 1)}>添加一项</button>
      {count > 1 && <button type="button" onClick={() => setCount(count - 1)}>移除末项</button>}
      <button className="v3-primary" disabled={controls.pending}>启动</button>
    </div>
  </form>
}

type Proposal = { type: 'abort' } | { type: 'restrictRoute'; routes: string[] } | { type: 'approve'; review: Review }

function Operator({ view, controls }: { view: Snapshot; controls: Controls }) {
  const { actions, runId, allowedRoutes, review } = view.summary
  const [proposal, propose] = useState<Proposal>()
  const [routes, select] = useState(allowedRoutes)
  if (!runId) return actions.includes('start') && view.rev === 0 ? <Start controls={controls} /> : <p>等待启动授权。</p>
  function send(command: Command) {
    propose(undefined)
    controls.send(command)
  }
  const disabled = controls.pending
  return <div onKeyDown={e => { if (e.key === 'Escape') propose(undefined) }}>
    <div className="v3-line">
      {actions.includes('pause') && <button disabled={disabled} onClick={() => send({ type: 'pause', args: {} })}>暂停</button>}
      {actions.includes('resume') && <button disabled={disabled} onClick={() => send({ type: 'resume', args: {} })}>恢复</button>}
      {actions.includes('abort') && <button disabled={disabled} data-tone="bad"
        onClick={() => propose({ type: 'abort' })}>中止</button>}
    </div>
    {actions.includes('restrictRoute') && allowedRoutes.length > 1 && <fieldset disabled={disabled}>
      <legend>仅保留所选路由</legend>
      {allowedRoutes.map(route => <label key={route}>
        <input type="checkbox" aria-label={'保留 ' + route} checked={routes.includes(route)} onChange={e => {
          propose(undefined)
          select(e.target.checked ? [...routes, route] : routes.filter(r => r !== route))
        }} />{route}
      </label>)}
      <button disabled={!routes.length || routes.length === allowedRoutes.length}
        onClick={() => propose({ type: 'restrictRoute', routes })}>限制路由</button>
    </fieldset>}
    {actions.includes('approve') && review && <button className="v3-primary" disabled={disabled}
      onClick={async () => {
        propose(undefined)
        const current = await controls.readReview()
        if (current) propose({ type: 'approve', review: current })
      }}>读取审查</button>}
    {proposal && !controls.stopping && <div className="v3-note">
      {proposal.type === 'approve' && <>
        <b>{proposal.review.id} · r{proposal.review.rev}</b>
        <p>{proposal.review.changeSummary}</p>
        <p>判据版本 {proposal.review.checksVersion}</p>
        <button disabled={disabled} onClick={() => send({ type: 'approve', args: {
          reviewId: proposal.review.id, reviewRev: proposal.review.rev,
        } })}>确认批准</button>
      </>}
      {proposal.type === 'abort' && <>
        <p>中止当前运行并放弃未完成的交付？</p>
        <button data-tone="bad" disabled={disabled} onClick={() => send({ type: 'abort', args: {} })}>确认中止</button>
      </>}
      {proposal.type === 'restrictRoute' && <>
        <p>仅保留 {proposal.routes.join('、')}，移除其他路由？</p>
        <button disabled={disabled} onClick={() => send({
          type: 'restrictRoute', args: { allowedRoutes: proposal.routes },
        })}>确认限制</button>
      </>}
      <button onClick={() => propose(undefined)}>取消</button>
    </div>}
  </div>
}

export function Reliability({ view, controls }: { view: Snapshot; controls: Controls }) {
  const s = view.summary
  return <>
    <h3>回执与等待</h3>
    <p className="v3-note" role={s.unknownCount ? 'alert' : undefined} data-tone={s.unknownCount ? 'warn' : undefined}>
      待核实 {s.unknownCount} · 状态不明时不自动重试
    </p>
    <p data-tone={s.sleepCalls == null ? 'warn' : s.sleepCalls ? 'bad' : 'good'}>
      等待期间{s.sleepCalls == null ? '未核实' : s.sleepCalls ? '异常' : '已核实'} · {fmt(s.sleepCalls)} 次 LLM 调用
    </p>
    <Rows rows={[['尝试', s.attempts], ['就绪', s.readyCount], ['活跃', s.activeCount],
      ['租约冲突', s.leaseConflicts], ['过期拒绝', s.staleRejects], ['审查结果', s.reviewOutcome]]} />
    <h3>操作 <small>修订 r{view.rev}</small></h3>
    <Operator key={view.rev} view={view} controls={controls} />
  </>
}
