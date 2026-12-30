import type { ResourceLedger, ResourceUsage } from '../ledger/index.ts'

export interface Intervention {
  kind: 'nudge' | 'reassign' | 'switch-model' | 'escalate' | 'stop-barrier'
  subject: string
  cause: 'stalled' | 'expired' | 'orphan' | 'deadlock' | 'unacknowledged' | 'storm' | 'burn' | 'limit'
}
interface Wait { from: string, to: string, external?: boolean }
export interface MonitorEvent {
  now: number
  workers?: readonly { id: string, state: string, lastProgressMs: number, heartbeatMs?: number }[]
  tasks?: readonly { id: string, state: string, blockedBy: readonly string[], leaseUntil?: number | null }[]
  waits?: readonly Wait[]
  failure?: string
  pending?: readonly { key: string, since: number }[]
  ledger?: ResourceLedger
}
export interface MonitorOptions {
  cooldownMs?: number
  ackMs?: number
  stallMs?: number
  windowMs?: number
  failureLimit?: number
  maxTokensPerSecond?: number
}

// A component is stuck only if every outgoing wait remains inside it.
function deadlocks(waits: readonly Wait[]) {
  const edges = new Map<string, Wait[]>()
  for (const edge of waits) {
    if (!edges.has(edge.from)) edges.set(edge.from, [])
    edges.get(edge.from)!.push(edge)
  }
  const seen = new Map<string, number>()
  const low = new Map<string, number>()
  const stack: string[] = []
  const active = new Set<string>()
  const stuck: string[] = []
  function visit(id: string) {
    seen.set(id, seen.size)
    low.set(id, seen.get(id)!)
    stack.push(id)
    active.add(id)
    for (const { to, external } of edges.get(id) ?? []) {
      if (external) continue
      if (!seen.has(to)) {
        visit(to)
        low.set(id, Math.min(low.get(id)!, low.get(to)!))
      } else if (active.has(to)) low.set(id, Math.min(low.get(id)!, seen.get(to)!))
    }
    if (low.get(id) !== seen.get(id)) return
    const group = new Set<string>()
    let member: string
    do {
      member = stack.pop()!
      active.delete(member)
      group.add(member)
    } while (member !== id)
    if ([...group].every(node => edges.has(node) &&
      edges.get(node)!.every(edge => !edge.external && group.has(edge.to)))) stuck.push([...group].sort()[0])
  }
  for (const id of edges.keys()) if (!seen.has(id)) visit(id)
  return stuck.sort()
}

export class MeshMonitor {
  readonly #last = new Map<string, number>()
  readonly #failures = new Map<string, number[]>()
  #sample?: { at: number, tokens: number }
  constructor(private readonly options: MonitorOptions = {}) {}

  /** Called by the host on committed changes or a deadline. Never schedules a model call. */
  observe(event: MonitorEvent) {
    const { now, ledger, workers = [], tasks = [], pending = [], failure } = event
    const out: Intervention[] = []
    const { cooldownMs = 30000, stallMs = 60000, ackMs = 60000, windowMs = 60000,
      failureLimit = 3, maxTokensPerSecond = Infinity } = this.options
    for (const [key, at] of this.#last) if (now - at >= cooldownMs) this.#last.delete(key)
    const alert = (kind: Intervention['kind'], subject: string, cause: Intervention['cause']) => {
      const key = JSON.stringify([subject, cause])
      if (this.#last.has(key)) return
      this.#last.set(key, now)
      out.push({ kind, subject, cause })
    }
    if (ledger) {
      const { available, limits, spent } = ledger.snapshot()
      if ((Object.keys(available) as (keyof ResourceUsage)[]).some(key => limits[key] > 0 && available[key] <= 0)) {
        alert('stop-barrier', 'root', 'limit')
        return out
      }
      if (this.#sample && now > this.#sample.at &&
        (spent.tokens - this.#sample.tokens) * 1000 > maxTokensPerSecond * (now - this.#sample.at)) {
        alert('switch-model', 'root', 'burn')
      }
      if (!this.#sample || now > this.#sample.at) this.#sample = { at: now, tokens: spent.tokens }
    }
    if (failure) {
      const recent = (this.#failures.get(failure) ?? []).filter(at => now - at < windowMs)
      recent.push(now)
      this.#failures.set(failure, recent.slice(-failureLimit))
      if (recent.length >= failureLimit) alert('switch-model', failure, 'storm')
    }
    for (const worker of workers) {
      const last = Math.min(worker.lastProgressMs, worker.heartbeatMs ?? Infinity)
      if (worker.state === 'working' && now - last >= stallMs) alert('nudge', worker.id, 'stalled')
    }
    const states = new Map(tasks.map(row => [row.id, row.state]))
    const waits = [...event.waits ?? []]
    for (const task of tasks) {
      if (task.leaseUntil != null && task.leaseUntil <= now) alert('reassign', task.id, 'expired')
      if (task.state !== 'pending') continue
      for (const id of task.blockedBy) {
        const state = states.get(id)
        if (!state || state === 'rejected') alert('reassign', task.id, 'orphan')
        else if (state !== 'done') waits.push({ from: task.id, to: id })
      }
    }
    for (const id of deadlocks(waits)) alert('escalate', id, 'deadlock')
    for (const row of pending) if (now - row.since >= ackMs) alert('nudge', row.key, 'unacknowledged')
    return out
  }
}
