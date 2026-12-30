import { useLayoutEffect, useRef, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-gateway/client'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import { MeshV3Sidebar } from './MeshV3Sidebar.tsx'
import {
  controlFields, frameHeader, snapshot, type Command, type Operation, type Review, type Snapshot,
} from './types.ts'

type Reply = { ok: true; value: unknown } | { ok: false; error: unknown }
interface Stream extends AsyncIterable<unknown> { dispose(): void }
export interface MeshV3Remote {
  snapshot(sessionId: string): Promise<Reply>
  subscribe(sessionId: string, cursor: string): Stream
  control(...args: [string, string, number, number, string, Operation, Command['args']]): Promise<Reply>
}

// The Gateway's direct-method adapter maps positional arguments to the named JSON fields.
const parameters = {
  snapshot: { sessionId: controlFields.sessionId },
  subscribe: { sessionId: controlFields.sessionId, cursor: z.string() },
  control: controlFields,
}
const contribution: TypertRemoteContribution = {
  package: 'dsh-atn',
  descriptors: Object.entries(parameters).map(([method, fields]) => ({
    id: 'dsh-atn#meshv3/' + method, namespace: 'meshv3', service: 'meshV3Controls', method,
    invocation: { kind: 'direct' }, ...(method === 'subscribe' && { mode: 'stream' as const }),
    parameters: Object.entries(fields).map(([name, schema]) => ({
      name, wire: name, source: 'json', codec: { mode: 'strict', typeSymbol: name, create: () => schema },
    })),
    result: { mode: 'src-json' },
  })),
}

export function bindRemote(ctx: Context, changed: (remote?: MeshV3Remote) => void) {
  ctx.inject(['remote:meshv3'], bound => {
    const service = bound.get('remote:meshv3') as MeshV3Remote
    if (!service?.snapshot || !service.subscribe || !service.control) return
    bound.effect(() => {
      changed(service)
      return () => changed()
    }, 'mesh-v3: remote lifetime')
  })
  ctx.inject(['remote'], async bound => {
    if (!bound.get('remote:meshv3')) await bound.remote.$mount(contribution)
  })
}

function parseView(value: unknown, sessionId: string) {
  const parsed = snapshot.safeParse(value)
  if (!parsed.success || (parsed.data.sessionId !== undefined && parsed.data.sessionId !== sessionId)) return
  return parsed.data
}

interface Reading {
  view: Snapshot
  current(): boolean
  lock(): void
  refresh(message: string, observed?: Snapshot): void
}
interface Props {
  sessionId: string
  remote: MeshV3Remote
  inScope(): boolean
}

export function MeshV3Session({ sessionId, remote, inScope }: Props) {
  const [reading, setReading] = useState<Reading>()
  const [status, setStatus] = useState('正在读取交付快照…')
  const [notice, setNotice] = useState('')
  const [attempt, retry] = useState(0)
  const floor = useRef<{ epoch: number; rev: number }>()
  // The parent remounts for every new membership or provider generation.
  useLayoutEffect(() => {
    let live = true
    let stream: Stream | undefined
    let latest: Snapshot | undefined
    function dispose() {
      live = false
      latest = undefined
      stream?.dispose()
      stream = undefined
    }
    function close(message: string) {
      if (!live) return
      dispose()
      setReading(undefined)
      setStatus(message)
    }
    const lock = () => close('会话或权限已变化，控制已锁定。')
    function valid() {
      if (!live) return false
      if (inScope()) return true
      lock()
      return false
    }
    function refresh(message: string, observed?: Pick<Snapshot, 'epoch' | 'rev'>) {
      if (!valid()) return
      const min = floor.current
      if (observed && (!min || observed.epoch > min.epoch ||
        (observed.epoch === min.epoch && observed.rev > min.rev))) {
        floor.current = { epoch: observed.epoch, rev: observed.rev }
      }
      close('正在重新同步…')
      setNotice(message)
      retry(n => n + 1)
    }
    function publish(view: Snapshot) {
      latest = view
      floor.current = { epoch: view.epoch, rev: view.rev }
      setReading({ view, current: () => valid() && latest === view, lock, refresh })
    }
    async function read() {
      if (!valid()) return
      try {
        const reply = await remote.snapshot(sessionId)
        if (!valid()) return
        const first = reply.ok && parseView(reply.value, sessionId)
        const min = floor.current
        if (!first || (min && (first.epoch < min.epoch ||
          (first.epoch === min.epoch && first.rev < min.rev)))) return lock()
        if (!valid()) return
        stream = remote.subscribe(sessionId, first.cursor)
        publish(first)
        for await (const raw of stream) {
          if (!valid()) return
          const parsed = frameHeader.safeParse(raw)
          if (!parsed.success) return lock()
          const frame = parsed.data
          if (frame.sessionId !== undefined && frame.sessionId !== sessionId) return lock()
          const previous = latest!
          if (frame.epoch < previous.epoch) continue
          if (frame.epoch > previous.epoch) {
            return refresh('授权代次已更新。', frame)
          }
          if (frame.scopeId !== undefined && frame.scopeId !== previous.scopeId) return lock()
          if (frame.rev <= previous.rev || frame.cursor === previous.cursor) continue
          if (frame.prevCursor !== previous.cursor) {
            return refresh('订阅断档，已请求完整快照。', frame)
          }
          // Frames replace the authorized view. Never carry a missing private row forward.
          const { prevCursor, ...replacement } = frame
          const next = parseView({ ...replacement, scopeId: previous.scopeId }, sessionId)
          if (!next) return lock()
          publish(next)
        }
        lock()
      } catch {
        close('实时连接不可用，控制已锁定。')
      }
    }
    void read()
    return dispose
  }, [sessionId, remote, attempt])

  if (!inScope()) return <p role="status">会话已切换，控制已锁定。</p>
  if (!reading) return <p role="status">{status}
    {status.includes('锁定') && <button onClick={() => retry(n => n + 1)}>重新读取</button>}
  </p>
  return <Authorized inScope={inScope} reading={reading} sessionId={sessionId} remote={remote} notice={notice} />
}

function conflict(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const { status, code, details, error: nested } = error as Record<string, unknown>
  return status === 409 || code === 409 || code === '409' || code === 'conflict' ||
    (details != null && conflict(details)) || (nested != null && conflict(nested))
}

export interface Controls {
  inScope(): boolean
  current(): boolean
  pending: boolean
  stopping: boolean
  readReview(): Promise<Review | undefined>
  send(command: Command): void
}

function Authorized({ reading, sessionId, remote, notice, inScope }: Props & {
  reading: Reading; notice: string
}) {
  const { view, current, lock, refresh } = reading
  const { summary, epoch, rev } = view
  const reviewed = useRef<Snapshot>()
  const active = useRef(new Set<Operation>())
  const [pending, setPending] = useState<Operation[]>([])
  const [message, setMessage] = useState({ view, text: notice })
  // Acknowledgement can arrive before the new revision. Keep this revision single-use.
  const acknowledged = useRef<{ view: Snapshot; type: Operation }>()
  const submitted = () => acknowledged.current?.view === view ? acknowledged.current.type : undefined
  const stopping = () => active.current.has('stop') || submitted() === 'stop'
  function begin(type: Operation) {
    if (!current() || !summary.actions.includes(type)) return false
    const busy = active.current
    if (stopping() || ((busy.size || submitted()) && type !== 'stop')) return false
    busy.add(type)
    setPending([...busy])
    setMessage({ view, text: '' })
    return true
  }
  function finish(type: Operation) {
    active.current.delete(type)
    setPending([...active.current])
  }
  function failure(error: unknown) {
    if (conflict(error)) refresh('版本冲突，已请求新快照。请重新审查。')
    else lock()
  }
  async function readReview() {
    if (!summary.review || !begin('approve')) return
    reviewed.current = undefined
    try {
      const reply = await remote.snapshot(sessionId)
      if (!current()) return
      if (!reply.ok) { failure(reply.error); return }
      const result = parseView(reply.value, sessionId)
      if (!result || !result.summary.actions.includes('approve')) { lock(); return }
      const review = result.summary.review
      if (result.epoch !== epoch || result.rev !== rev || result.scopeId !== view.scopeId ||
        result.summary.runId !== summary.runId || !review || review.id !== summary.review.id ||
        review.rev !== summary.review.rev) {
        refresh('审查版本已变化，请重新读取。', result)
        return
      }
      if (stopping()) return
      reviewed.current = view
      return review
    } catch (error) {
      if (current()) failure(error)
    } finally {
      finish('approve')
    }
  }
  async function send(command: Command) {
    const { type, args } = command
    const { runId, review, allowedRoutes } = summary
    if (type === 'start' ? runId !== '' || rev !== 0 : !runId) return
    if (command.type === 'approve' && (reviewed.current !== view || !review ||
      command.args.reviewId !== review.id || command.args.reviewRev !== review.rev)) return
    if (command.type === 'restrictRoute') {
      const routes = command.args.allowedRoutes
      if (!routes.length || routes.length >= allowedRoutes.length || routes.some(r => !allowedRoutes.includes(r))) return
    }
    if (!begin(type)) return
    reviewed.current = undefined
    try {
      const opId = crypto.randomUUID()
      if (!current()) return
      const reply = await remote.control(sessionId, runId, rev, epoch, opId, type, args)
      if (!reply.ok) return failure(reply.error)
      const result = reply.value
      if (!result || (typeof result === 'object' && 'ok' in result && result.ok === false) || conflict(result)) {
        return failure(result)
      }
      if (current() && (type === 'stop' || !stopping())) {
        acknowledged.current = { view, type }
        setMessage({ view, text: '操作已提交，等待宿主更新。' })
      }
    } catch (error) {
      failure(error)
    } finally {
      finish(type)
    }
  }
  return <MeshV3Sidebar view={view} notice={message.view === view ? message.text : ''} controls={{
    inScope, current, pending: pending.length > 0 || !!submitted(), stopping: stopping(), readReview, send,
  }} />
}
