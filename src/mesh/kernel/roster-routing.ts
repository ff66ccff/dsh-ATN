export type WorkerState = 'spawning' | 'working' | 'waiting' | 'paused' | 'retired' | 'failed'
export interface ModelRoute {
  model: string
  effort: 'low' | 'medium' | 'high' | 'max'
}
export type SwitchReason = 'quota' | 'capacity' | 'budget' | 'operator'
export interface Worker {
  id: string
  conversationId: string
  state: WorkerState
  task: string | null
  route: ModelRoute
  epoch: number
  lastProgressMs: number
  heartbeatMs: number
}
interface RouteChange {
  id: string
  from: ModelRoute
  to: ModelRoute
  reason: SwitchReason
  epoch: number
  at: number
}
export interface RosterOptions {
  now?: () => number
  allowRoute: (id: string, route: Readonly<ModelRoute>) => boolean
  onInactive?: (id: string) => void
}

export class Roster {
  readonly #workers = new Map<string, Worker>()
  readonly #audit: RouteChange[] = []
  readonly #paused = new Map<string, WorkerState>()
  readonly #now: () => number
  constructor(private readonly options: RosterOptions) { this.#now = options.now ?? Date.now }

  get(id: string) {
    const worker = this.#workers.get(id)
    if (!worker) throw new Error('missing-worker')
    return structuredClone(worker)
  }
  list() { return structuredClone([...this.#workers.values()]) }
  runnable() { return this.list().filter(worker => worker.state === 'working') }
  audit() { return structuredClone(this.#audit) }

  #live(id: string) {
    const worker = this.get(id)
    if (worker.state === 'retired' || worker.state === 'failed') throw new Error('terminal-worker')
    return worker
  }
  #allowed(id: string, route: ModelRoute) {
    return !!route.model.trim() && ['low', 'medium', 'high', 'max'].includes(route.effort) &&
      this.options.allowRoute(id, Object.freeze({ ...route })) === true
  }
  #check(id: string, route: ModelRoute) {
    if (!this.#allowed(id, route)) throw new Error('route-denied')
  }
  #save(worker: Worker) {
    this.#workers.set(worker.id, worker)
    return structuredClone(worker)
  }
  spawn(id: string, conversationId: string, route: ModelRoute) {
    if (!id || !conversationId || this.#workers.has(id) ||
      this.list().some(worker => worker.conversationId === conversationId)) throw new Error('invalid-worker')
    this.#check(id, route)
    const now = this.#now()
    return this.#save({ id, conversationId, state: 'spawning', task: null, route: { ...route },
      epoch: 0, lastProgressMs: now, heartbeatMs: now })
  }
  fork(parent: string, id: string, conversationId: string) {
    return this.spawn(id, conversationId, this.#live(parent).route)
  }
  #move(id: string, state: WorkerState, from?: WorkerState) {
    const worker = this.#live(id)
    if (from && worker.state !== from) throw new Error('invalid-transition')
    if (state === 'working') this.#check(id, worker.route)
    if (state === 'paused') {
      if (worker.state === 'paused') throw new Error('invalid-transition')
      this.#paused.set(id, worker.state)
    } else this.#paused.delete(id)
    if (state !== 'working') this.options.onInactive?.(id)
    const now = this.#now()
    return this.#save({ ...worker, state, heartbeatMs: now, lastProgressMs: now })
  }
  start(id: string) { return this.#move(id, 'working', 'spawning') }
  sleep(id: string) { return this.#move(id, 'waiting', 'working') }
  wake(id: string) { return this.#move(id, 'working', 'waiting') }
  pause(id: string) { return this.#move(id, 'paused') }
  resume(id: string) { return this.#move(id, this.#paused.get(id) ?? 'working', 'paused') }
  retire(id: string) { return this.#move(id, 'retired') }
  fail(id: string) { return this.#move(id, 'failed') }
  assign(id: string, task: string | null) {
    const worker = this.#live(id)
    return this.#save({ ...worker, task, lastProgressMs: this.#now() })
  }
  heartbeat(id: string, progress = false) {
    const worker = this.#live(id)
    if (worker.state !== 'working') throw new Error('inactive')
    worker.heartbeatMs = this.#now()
    if (progress) worker.lastProgressMs = worker.heartbeatMs
    return this.#save(worker)
  }
  /** Host supplies eligible alternatives in cost/capacity preference order. */
  reroute(id: string, alternatives: readonly ModelRoute[], reason: Exclude<SwitchReason, 'operator'>) {
    const { route } = this.#live(id)
    const next = alternatives.find(r => (r.model !== route.model || r.effort !== route.effort) && this.#allowed(id, r))
    if (!next) throw new Error('route-denied')
    return this.switchModel(id, next, reason)
  }
  switchModel(id: string, route: ModelRoute, reason: SwitchReason) {
    const worker = this.#live(id)
    this.#check(id, route)
    if (!['quota', 'capacity', 'budget', 'operator'].includes(reason)) throw new Error('invalid-reason')
    const epoch = worker.epoch + 1
    this.#audit.push({ id, from: worker.route, to: { ...route }, reason, epoch, at: this.#now() })
    return this.#save({ ...worker, route: { ...route }, epoch })
  }
}
