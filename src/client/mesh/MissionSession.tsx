import { useEffect, useLayoutEffect, useRef, useState } from 'react'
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
  inScope(): boolean
}

type Reading = Snapshot | 'failed' | 'locked'
type Update = { base: unknown; reading: Reading }

export function MissionSession({ sessionId, remote, projection, view, inScope }: Props) {
  const [attempt, retry] = useState(0)
  const [update, setUpdate] = useState<Update>()
  const latest = useRef<Update>()
  const grant = useRef(0)
  const projected = view !== undefined
  const base = useRef(projection)
  useLayoutEffect(() => { base.current = projection }, [projection])
  const reading = update && update.base === projection ? update.reading : view

  useEffect(() => {
    if (!remote) return
    const provider = remote
    let disposed = false
    let stream: Subscription | undefined
    let streamed = false
    function publish(reading: Reading) {
      if (disposed) return
      if (typeof reading === 'string') grant.current++
      latest.current = { base: base.current, reading }
      setUpdate(latest.current)
    }
    async function read() {
      try {
        const reply = await provider.getSnapshot(sessionId)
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
        stream = provider.subscribe(sessionId)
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
    if (typeof provider.subscribe === 'function') void listen()
    if (!projected) void read()
    return () => {
      disposed = true
      stream?.dispose()
    }
  }, [remote, sessionId, projected, attempt])

  if (!inScope()) return <p role="status">会话已切换，控制已锁定。</p>
  if (!reading) return <p role="status">正在加载 Mesh 快照…</p>
  if (reading === 'locked') return <p role="status">无权限或会话已切换，控制已锁定。</p>
  if (reading === 'failed') return <p role="alert">加载失败，实时连接不可用。
    <button onClick={() => { latest.current = undefined; setUpdate(undefined); retry(n => n + 1) }}>重试</button>
  </p>

  const epoch = grant.current
  function recheck() {
    const checked = projection === undefined ? undefined : authorizedSnapshot(projection, sessionId)
    if (!inScope() || checked === null || (checked &&
      (!checked.capabilities.tierA.remoteControls || checked.budget.stopBarrierActive))) {
      setUpdate({ base: base.current, reading: 'locked' })
      return false
    }
    // A stream may already have revoked or replaced the view before React commits it.
    return epoch === grant.current && latest.current === update
  }
  return <AuthorizedView key={epoch} snapshot={reading} remote={remote} recheck={recheck} />
}

function AuthorizedView({ snapshot, remote, recheck }: {
  snapshot: Snapshot; remote?: MeshRemote; recheck(): boolean
}) {
  const [pending, setPending] = useState<Action['type']>()
  const [error, setError] = useState('')
  const active = useRef(new Set<Action['type']>())
  const live = useRef(false)
  useLayoutEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])

  const enabled = typeof remote?.executeControl === 'function' &&
    snapshot.capabilities.tierA.remoteControls && !snapshot.budget.stopBarrierActive

  async function send(action: Action) {
    if (!enabled || !remote || !live.current) return false
    const commands = active.current
    // Never queue emergency stop behind a delayed worker, model, or board request.
    if (commands.size && (action.type !== 'stopAll' || commands.has('stopAll'))) return false
    if (!recheck()) return false
    if (!validateControlAction(action)) {
      setError('请检查必填字段。')
      return false
    }
    commands.add(action.type)
    setPending(action.type)
    setError('')
    try {
      const reply = await remote.executeControl(snapshot.sessionId, action)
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
      commands.delete(action.type)
      if (live.current) setPending(commands.values().next().value)
    }
  }

  return <MissionControl snapshot={snapshot} controls={enabled ? { pending, send } : undefined} error={error} />
}
