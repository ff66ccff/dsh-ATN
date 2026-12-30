import { useEffect, useRef, useState } from 'react'
import {
  meshMissionControlSnapshotSchema, validateControlAction,
  type MeshMissionControlAction as Action, type MeshMissionControlSnapshot as Snapshot,
} from '../../mesh/mission-control-protocol.ts'
import { MissionControl } from './MissionControl.tsx'

type Reply<T> = { ok: true; value: T } | { ok: false; error: unknown }
interface Subscription extends AsyncIterable<Snapshot | null> { dispose(): void }

/** The generated Typert namespace is optional and has a fiber-owned lifetime. */
export interface MeshRemote {
  getSnapshot(sessionId: string): Promise<Reply<Snapshot | null> | Snapshot | null>
  executeControl(sessionId: string, action: Action): Promise<Reply<unknown> | void>
  subscribe(sessionId: string): Subscription
}

export function authorizedSnapshot(value: unknown, sessionId: string): Snapshot | null {
  const result = meshMissionControlSnapshotSchema.safeParse(value)
  if (!result.success) return null
  const view = result.data
  return view.authorized && view.sessionId === sessionId && view.presetId === 'autonomous-mesh' ? view : null
}

export interface Controls {
  pending?: Action['type']
  send(action: Action): Promise<boolean>
}

interface Props {
  sessionId: string
  remote?: MeshRemote
  projection: unknown
  view?: Snapshot
  current(): boolean
}

type Reading = Snapshot | 'failed' | 'locked'

export function MissionSession({ sessionId, remote, projection, view, current }: Props) {
  const [attempt, retry] = useState(0)
  const [update, setUpdate] = useState<{ base: unknown; reading: Reading }>()
  const [pending, setPending] = useState<Action['type']>()
  const [error, setError] = useState('')
  const busy = useRef(false)
  const live = useRef(false)
  const blocked = useRef(false)
  const projected = view !== undefined
  const base = useRef(projection)
  base.current = projection
  const reading = update && update.base === projection ? update.reading : view

  useEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])

  useEffect(() => {
    if (!remote) return
    let disposed = false
    let stream: Subscription | undefined
    let streamed = false
    function publish(value: Reading) {
      if (disposed) return
      blocked.current = typeof value === 'string' || !value.capabilities.tierA.remoteControls || value.budget.stopBarrierActive
      setUpdate({ base: base.current, reading: value })
    }
    async function read() {
      try {
        const reply = await remote!.getSnapshot(sessionId)
        if (disposed || streamed) return
        if (reply && 'ok' in reply && !reply.ok) return publish('failed')
        const snapshot = reply && 'ok' in reply ? reply.value : reply
        publish(authorizedSnapshot(snapshot, sessionId) ?? 'locked')
      } catch {
        if (!streamed) publish('failed')
      }
    }
    async function listen() {
      try {
        stream = remote!.subscribe(sessionId)
        for await (const item of stream) {
          if (disposed) return
          streamed = true
          publish(authorizedSnapshot(item, sessionId) ?? 'locked')
        }
      } catch {
        // The transport can include private host details. Only show a local failure state.
      }
      streamed = true
      publish('failed')
    }
    if (typeof remote.subscribe === 'function') void listen()
    if (!projected) void read()
    return () => {
      disposed = true
      stream?.dispose()
    }
  }, [remote, sessionId, projected, attempt])

  if (!reading) return <p role="status">正在加载 Mesh 快照…</p>
  if (reading === 'locked') return <p role="status">无权限或会话已切换，控制已锁定。</p>
  if (reading === 'failed') return <p role="alert">加载失败，实时连接不可用。
    <button onClick={() => { setUpdate(undefined); retry(n => n + 1) }}>重试</button>
  </p>

  async function send(action: Action) {
    if (!remote || !live.current || busy.current) return false
    if (!current() || blocked.current) {
      setUpdate({ base: base.current, reading: 'locked' })
      return false
    }
    if (!validateControlAction(action)) {
      setError('请检查必填字段。')
      return false
    }
    busy.current = true
    setPending(action.type)
    setError('')
    try {
      const reply = await remote.executeControl(sessionId, action)
      if (!live.current) return false
      if (reply && (!reply.ok || (typeof reply.value === 'object' && reply.value !== null
        && 'ok' in reply.value && reply.value.ok === false))) {
        setError('操作失败，请检查权限和当前状态。')
        return false
      }
      return true
    } catch {
      if (live.current) setError('操作失败，请检查连接后重试。')
      return false
    } finally {
      busy.current = false
      if (live.current) setPending(undefined)
    }
  }

  const enabled = typeof remote?.executeControl === 'function' &&
    reading.capabilities.tierA.remoteControls && !reading.budget.stopBarrierActive
  return <MissionControl snapshot={reading} controls={enabled ? { pending, send } : undefined} error={error} />
}
