import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-gateway/client'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import {
  MESH_V2_REMOTE_NAMESPACE, MESH_V2_REMOTE_RESOURCE, meshMissionControlActionSchema,
  meshMissionControlSnapshotSchema, validateControlAction, type MeshMissionControlInput,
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

export function isMeshPreset(value: unknown): value is 'mesh-v2' | 'atn-mesh' | 'autonomous-mesh' {
  return value === 'mesh-v2' || value === 'atn-mesh' || value === 'autonomous-mesh'
}

const namespaceKey = `remote:${MESH_V2_REMOTE_NAMESPACE}`
const resourceKey = `remote:${MESH_V2_REMOTE_RESOURCE}`

// Source @Remote methods are discoverable on the Host. The Client Gateway
// separately needs their named arguments and stream mode to build its service.
const contribution: TypertRemoteContribution = {
  package: 'dsh-atn',
  descriptors: ['getSnapshot', 'executeControl', 'subscribe'].map(method => ({
    id: `dsh-atn#${MESH_V2_REMOTE_NAMESPACE}/${method}`, namespace: MESH_V2_REMOTE_NAMESPACE,
    service: 'meshV2Controls', method, invocation: { kind: 'direct' },
    ...(method === 'subscribe' && { mode: 'stream' as const }),
    parameters: (method === 'executeControl' ? ['sessionId', 'action'] : ['sessionId']).map(name => ({
      name, wire: name, source: 'json', codec: { mode: 'strict', typeSymbol: name,
        create: () => name === 'action' ? meshMissionControlActionSchema : z.string() },
    })),
    result: { mode: 'src-json' },
  })),
}

export function bindMeshRemote(ctx: Context, changed: (service: MeshRemote | undefined, nativeOnly: boolean) => void) {
  const providers = new Map<string, MeshRemote>()
  let mountedHere = false
  function sync() {
    const namespace = providers.get(namespaceKey)
    const fallback = providers.get(resourceKey)
    changed(mountedHere && fallback ? fallback : namespace ?? fallback, mountedHere && !fallback)
  }
  for (const key of [namespaceKey, resourceKey]) {
    ctx.inject([key], bound => {
      const service = bound.get(key) as MeshRemote | undefined
      if (typeof service?.getSnapshot !== 'function') return
      bound.effect(() => {
        providers.set(key, service)
        sync()
        return () => { providers.delete(key); sync() }
      }, 'mesh: bind native remote')
    })
  }
  ctx.inject(['remote'], async bound => {
    if (bound.get(namespaceKey) || bound.get(resourceKey)) return
    // The source Host only serves native presets. Installing its descriptors
    // must not suppress the read-only legacy observer in a mixed session list.
    bound.effect(() => {
      mountedHere = true
      return () => { mountedHere = false }
    })
    await bound.remote.$mount(contribution)
  })
}

export function authorizedSnapshot(value: unknown, sessionId: string, preset: string): Snapshot | null {
  const result = meshMissionControlSnapshotSchema.safeParse(value)
  if (!result.success) return null
  const view = result.data
  return view.authorized && view.sessionId === sessionId && view.presetId === preset && isMeshPreset(preset) ? view : null
}

export interface Controls {
  pending?: Action['type']
  reviewMerge?(workspaceId: string): Promise<boolean>
  send(action: MeshMissionControlInput): Promise<boolean>
}

interface Props {
  sessionId: string
  preset: string
  remote?: MeshRemote
  projection: unknown
  view?: Snapshot
  inScope(): boolean
}

type Reading = Snapshot | 'failed' | 'locked'
type Update = { base: unknown; reading: Reading }

export function MissionSession({ sessionId, preset, remote, projection, view, inScope }: Props) {
  const [attempt, retry] = useState(0)
  const [update, setUpdate] = useState<Update>()
  const latest = useRef<Update>()
  const grant = useRef(0)
  const projected = view !== undefined
  const base = useRef(projection)
  useLayoutEffect(() => { base.current = projection }, [projection])
  // Native projections omit private rows. A public refresh must not replace
  // the peer's live view. The parent invalidates the grant on any denial.
  const native = preset !== 'autonomous-mesh'
  const reading = update && (native || update.base === projection) ? update.reading : view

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
        publish(authorizedSnapshot(snapshot, sessionId, preset) ?? 'locked')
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
          publish(authorizedSnapshot(item, sessionId, preset) ?? 'locked')
        }
        streamed = true
        publish('locked')
      } catch {
        // The transport can include private host details. Only show a local failure state.
        streamed = true
        publish('failed')
      }
    }
    if (typeof provider.subscribe === 'function') void listen()
    // Only getSnapshot establishes the peer's reviewed Git fence.
    if (native || !projected) void read()
    return () => {
      disposed = true
      stream?.dispose()
    }
  }, [remote, sessionId, preset, native, projected, attempt])

  if (!inScope()) return <p role="status">会话已切换，控制已锁定。</p>
  if (!reading) return <p role="status">正在加载 Mesh 快照…</p>
  if (reading === 'locked') return <p role="status">无权限或会话已切换，控制已锁定。</p>
  if (reading === 'failed') return <p role="alert">加载失败，实时连接不可用。
    <button onClick={() => { latest.current = undefined; setUpdate(undefined); retry(n => n + 1) }}>重试</button>
  </p>

  const epoch = grant.current
  function recheck() {
    const checked = projection === undefined ? undefined : authorizedSnapshot(projection, sessionId, preset)
    if (!inScope() || checked === null || (checked &&
      (!checked.capabilities.tierA.remoteControls || checked.budget.stopBarrierActive))) {
      setUpdate({ base: base.current, reading: 'locked' })
      return false
    }
    // A stream may already have revoked or replaced the view before React commits it.
    return epoch === grant.current && latest.current === update
  }
  const readOnly = view && (!view.capabilities.tierA.remoteControls || view.budget.stopBarrierActive)
  return <AuthorizedView key={epoch} snapshot={reading} remote={readOnly ? undefined : remote} recheck={recheck} />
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

  async function send(action: MeshMissionControlInput, review = false) {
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
      if (review && action.type === 'approveMerge') {
        // Acquire the peer's review at the first click. Never refresh the
        // fence on confirmation: a subsequent change must fail at the Host.
        const reply = await remote.getSnapshot(snapshot.sessionId)
        if (!live.current || !recheck()) return false
        const value = reply && 'ok' in reply ? reply.ok && reply.value : reply
        const current = authorizedSnapshot(value, snapshot.sessionId, snapshot.presetId)
        const workspace = current?.workspaces.find(w => w.workspaceId === action.workspaceId)
        if (current?.capabilities.tierA.remoteControls && !current.budget.stopBarrierActive &&
          workspace?.mode === 'branch' && workspace.mergeState === 'pending_review' && !workspace.conflictFiles.length) return true
        setError('无法确认当前审查版本，请检查工作区状态。')
        return false
      }
      const reply = await remote.executeControl(snapshot.sessionId, action)
      if (!live.current) return false
      if (reply && (!reply.ok || reply.value === null || (typeof reply.value === 'object'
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

  const reviewMerge = snapshot.presetId === 'autonomous-mesh' ? undefined
    : (workspaceId: string) => send({ type: 'approveMerge', workspaceId }, true)
  return <MissionControl snapshot={snapshot} controls={enabled ? { pending, send, reviewMerge } : undefined} error={error} />
}
