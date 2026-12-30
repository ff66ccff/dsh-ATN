import { useId, useState } from 'react'
import type { MeshMissionControlSnapshot as Snapshot } from '../../mesh/mission-control-protocol.ts'

type Task = Snapshot['tasks'][number]
type Topology = Snapshot['topology']
type Point = { x: number; y: number }

function inspect(label: string, show: () => void) {
  return {
    role: 'button', 'aria-label': label, tabIndex: 0,
    onClick: show,
    onKeyDown(event: React.KeyboardEvent<SVGGElement>) {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        show()
      }
    },
  }
}

// Reserve two narrow glyphs for full-width characters and the ellipsis.
function short(value: string, width: number) {
  let used = 0
  let prefix = ''
  for (const char of value) {
    used += /[a-z0-9._-]/.test(char) ? 1 : 2
    if (used > width) return prefix + '…'
    if (used <= width - 2) prefix += char
  }
  return value
}

function level(state: string) {
  if (['working', 'done', 'passed'].includes(state)) return 'ok'
  if (['failed', 'rejected', 'blocked'].includes(state)) return 'bad'
  if (['waiting', 'paused', 'verifying'].includes(state)) return 'warn'
  return 'neutral'
}

function Network({ nodes, edges }: Topology) {
  const [selected, select] = useState<string>()
  const node = nodes.find(n => n.id === selected)
  if (!nodes.length) return <p>暂无节点</p>
  // Keep labels on the outside and reserve the center for weighted links.
  const height = Math.max(116, Math.ceil(nodes.length / 2) * 48 + 12)
  const positions = new Map(nodes.map((n, index) => {
    const right = index % 2 === 1
    const rows = right ? Math.floor(nodes.length / 2) : Math.ceil(nodes.length / 2)
    return [n.id, { x: right ? 204 : 92, y: height * (Math.floor(index / 2) + .5) / rows }]
  }))
  return <>
    <svg className="mc-map" viewBox={'0 0 296 ' + height} aria-label="协作拓扑">
      {edges.map(({ from, to, weight, active }, i) => {
        const a = positions.get(from)
        const b = positions.get(to)
        if (!a || !b) return null
        const bend = a.x === b.x ? (a.x < 148 ? 35 : -35) : 0
        return <path data-edge="" key={i} className={active ? 'mc-link is-active' : 'mc-link'}
          strokeWidth={1 + Math.min(2, Math.abs(weight) * 2)}
          d={`M${a.x},${a.y} Q${(a.x + b.x) / 2 + bend},${(a.y + b.y) / 2} ${b.x},${b.y}`} />
      })}
      {nodes.map(n => {
        const { x, y } = positions.get(n.id)!
        const left = x < 148
        return <g key={n.id} transform={`translate(${x} ${y})`} {...inspect('查看节点 ' + n.id, () => select(n.id))}
          data-level={level(n.state)} aria-pressed={node === n}>
          <title>{n.label} · {n.id} · {n.state}</title>
          <rect x={left ? -88 : -14} y="-19" width="102" height="38" rx="8" />
          <circle r="7" fill="currentColor" />
          <g textAnchor={left ? 'end' : 'start'} transform={`translate(${left ? -13 : 13} 0)`}>
            <text y="-2">{short(n.label, 10)}</text>
            <text y="11" className="mc-sub">{short(n.id, 7)} · {n.degree}</text>
          </g>
        </g>
      })}
    </svg>
    {node && <aside className="mc-review">
      <div className="mc-row"><strong>{node.label} · {node.id}</strong><button onClick={() => select(undefined)}>关闭</button></div>
      <p>{node.state} · 度 {node.degree}</p>
      {edges.filter(e => e.from === node.id || e.to === node.id).map((e, i) =>
        <p key={i}>{e.from} → {e.to} · 权重 {e.weight} · {e.active ? '活跃' : '空闲'}</p>)}
    </aside>}
  </>
}

/** Layer dependencies without following absent (filtered) predecessors or looping on cycles. */
function layout(tasks: Task[]) {
  const ids = new Set(tasks.map(t => t.id))
  const children = new Map<string, Task[]>()
  const waiting = new Map<string, number>()
  for (const task of tasks) {
    const parents = task.blockedBy.filter(id => ids.has(id))
    waiting.set(task.id, parents.length)
    for (const parent of parents) {
      if (!children.has(parent)) children.set(parent, [])
      children.get(parent)!.push(task)
    }
  }
  let layer = tasks.filter(t => waiting.get(t.id) === 0)
  const positions = new Map<string, Point>()
  let y = 6
  function place(group: Task[]) {
    group.forEach(({ id }, index) => {
      const odd = index === group.length - 1 && index % 2 === 0
      positions.set(id, { x: odd ? 82 : 8 + index % 2 * 148, y: y + Math.floor(index / 2) * 76 })
    })
    y += Math.ceil(group.length / 2) * 76
  }
  while (layer.length) {
    place(layer)
    const next: Task[] = []
    for (const parent of layer) {
      for (const child of children.get(parent.id) ?? []) {
        const count = waiting.get(child.id)! - 1
        waiting.set(child.id, count)
        if (!count) next.push(child)
      }
      children.delete(parent.id)
    }
    layer = next
  }
  place(tasks.filter(t => !positions.has(t.id)))
  return { positions, height: y - 12 }
}

function Dependencies({ tasks }: { tasks: Task[] }) {
  const [selected, select] = useState<string>()
  const arrow = useId().replaceAll(':', '')
  if (!tasks.length) return <p>暂无任务</p>
  const { positions, height } = layout(tasks)
  const task = tasks.find(t => t.id === selected)
  return <>
    <svg className="mc-map" viewBox={'0 0 296 ' + height} aria-label="任务依赖">
      <defs><marker id={arrow} markerWidth="5" markerHeight="5" refX="4" refY="2.5" orient="auto">
        <path d="M0 0 5 2.5 0 5Z" fill="var(--accent)" />
      </marker></defs>
      {tasks.map(t => t.blockedBy.map(parent => {
        const a = positions.get(parent)
        if (!a) return null
        const b = positions.get(t.id)!
        const path = b.y - a.y > 76
          ? `M${a.x + 66} ${a.y + 52}v10H${b.x < 82 ? 3 : 293}V${b.y - 12}H${b.x + 66}v10`
          : `M${a.x + 66} ${a.y + 52}v10H${b.x + 66}V${b.y - 2}`
        return <path key={parent} data-edge="" d={path} className="mc-link is-active" markerEnd={'url(#' + arrow + ')'} />
      }))}
      {tasks.map(t => {
        const { x, y } = positions.get(t.id)!
        return <g key={t.id} transform={`translate(${x} ${y})`} {...inspect('查看任务 ' + t.id, () => select(t.id))}
          aria-pressed={task === t} data-level={level(t.status)}>
          <title>{t.id} · {t.title} · {t.status}</title>
          <rect width="132" height="52" rx="7" />
          <text x="8" y="15">{short(t.title, 16)}</text>
          <text x="8" y="30" className="mc-state">{t.status}</text>
          <text x="8" y="44" className="mc-sub">{short(t.id, 8)}</text>
          {t.verifierStatus && <text x="124" y="44" textAnchor="end" className="mc-state" data-level={level(t.verifierStatus)}>
            {t.verifierStatus === 'passed' ? '✓ ' : t.verifierStatus === 'failed' ? '× ' : '◷ '}{t.verifierStatus}
          </text>}
        </g>
      })}
    </svg>
    {task && <aside className="mc-review">
      <div className="mc-row"><strong>{task.id} · r{task.revision}</strong><button onClick={() => select(undefined)}>关闭</button></div>
      <p>{task.title} · {task.status} · {task.assigneeId ?? '未指派'}</p>
      <p>依赖 {task.blockedBy.join(' · ') || '无'}</p>
      <p>验证 {task.verifierStatus ?? '未知'} · 凭证 {task.evidenceIds.join(' · ') || '无'}</p>
      {task.leaseExpiresAt && <p>租约到期 <time>{task.leaseExpiresAt}</time></p>}
    </aside>}
  </>
}

export function Overview({ topology, tasks }: Pick<Snapshot, 'topology' | 'tasks'>) {
  return <>
    <h3>协作拓扑 <small>{topology.nodes.length} 节点 · {topology.edges.filter(e => e.active).length} 活跃连接</small></h3>
    <Network {...topology} />
    <h3>任务依赖 <small>{tasks.filter(t => t.status === 'done').length}/{tasks.length} 完成</small></h3>
    <Dependencies tasks={tasks} />
  </>
}
