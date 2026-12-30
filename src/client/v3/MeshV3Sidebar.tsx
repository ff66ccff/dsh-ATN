import { useId, useLayoutEffect, useState } from 'react'
import type { Controls } from './MeshV3Session.tsx'
import { Cache, Delivery, Efficiency, Reliability, Routing } from './panels.tsx'
import { styles } from './styles.ts'
import type { Snapshot } from './types.ts'

const tabs = ['交付', '效率', '路由', '上下文', '可靠性']
const states: Record<string, string> = {
  idle: '未启动', running: '运行中', paused: '已暂停', waiting: '等待中',
  stopping: '正在停止', stopped: '已停止', unresolved: '待核实', completed: '已完成',
}
function Stop({ controls }: { controls: Controls }) {
  const [confirm, setConfirm] = useState(false)
  return confirm ? <div className="v3-note" data-tone="bad"
    onKeyDown={e => { if (e.key === 'Escape') setConfirm(false) }}>
    <p>停止新派发并取消在途请求？待核实的回执仍需处理。</p>
    <button disabled={controls.stopping} onClick={() => {
      setConfirm(false)
      controls.send({ type: 'stop', args: {} })
    }}>确认停止</button>
    <button onClick={() => setConfirm(false)}>取消</button>
  </div> : <button data-tone="bad" disabled={controls.stopping} onClick={() => setConfirm(true)}>紧急停止</button>
}

export function MeshV3Sidebar({ view, controls, notice }: {
  view: Snapshot; controls: Controls; notice: string
}) {
  const [index, select] = useState(0)
  const id = useId()
  const s = view.summary
  const visible = controls.inScope()
  useLayoutEffect(() => { if (!visible) controls.current() }, [visible, controls])
  if (!visible) return null
  return <section className="mesh-v3" aria-label="Mesh v3 Mission Control"
    onClickCapture={event => {
      if (!controls.current()) {
        event.preventDefault()
        event.stopPropagation()
      }
    }}>
    <style>{styles}</style>
    <header>
      <div className="v3-line">
        <h2><svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
          <circle cx="8" cy="8" r="6.5" /><path d="m4.5 8 2.3 2.3 4.7-4.8" />
        </svg> Mesh v3</h2>
        <span className="v3-tag">{states[s.state] ?? s.state}</span>
        {s.runId && s.actions.includes('stop') && <Stop key={view.rev} controls={controls} />}
      </div>
      <small>{s.runId || '新运行'} · E{view.epoch} / r{view.rev}</small>
      <div role="tablist" aria-label="运行视图" onKeyDown={event => {
        const keys: Record<string, number> = {
          ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length,
          Home: 0, End: tabs.length - 1,
        }
        if (!Object.hasOwn(keys, event.key)) return
        event.preventDefault()
        const next = keys[event.key]
        select(next)
        event.currentTarget.querySelectorAll('button')[next].focus()
      }}>
        {tabs.map((label, i) => <button key={label} role="tab" id={id + i} aria-controls={id + '-panel'}
          aria-selected={i === index} tabIndex={i === index ? 0 : -1} onClick={() => select(i)}>{label}</button>)}
      </div>
    </header>
    {s.partial && <p className="v3-note" data-tone="warn">局部视图 · 仅显示授权范围内的结果。</p>}
    {notice && <p className="v3-note" role="status">{notice}</p>}
    <div role="tabpanel" id={id + '-panel'} tabIndex={0} aria-labelledby={id + index}>
      {index === 0 && <Delivery view={view} />}
      {index === 1 && <Efficiency s={s} />}
      {index === 2 && <Routing s={s} />}
      {index === 3 && <Cache s={s} />}
      {index === 4 && <Reliability view={view} controls={controls} />}
    </div>
  </section>
}
