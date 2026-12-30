import { assertSynchronousAdmission } from '../../information-boundary.ts'
import type { Claim } from '../custody/guard.ts'

export type Owns = (actor: string, ref: Claim) => boolean
export function requireEvidence(owns: Owns, actor: string, refs: readonly Claim[]) {
  try {
    if (!Array.isArray(refs) || !refs.length || refs.length > 4) throw new Error()
    for (const ref of refs) {
      const { id, version, start, end } = ref
      if (typeof id !== 'string' || !id.trim() || typeof version !== 'string' || !version.trim() ||
        Object.keys(ref).some(key => !['id', 'version', 'start', 'end'].includes(key))) throw new Error()
      if ((start !== undefined || end !== undefined) && !(Number.isSafeInteger(start) && Number.isSafeInteger(end)
        && start! >= 0 && end! > start!)) throw new Error()
      const allowed = owns(actor, Object.freeze({ ...ref }))
      assertSynchronousAdmission(allowed)
      if (allowed !== true) throw new Error()
    }
  } catch { throw new Error('evidence-not-owned') }
}

export interface TeamTask {
  id: string
  revision: number
  state: 'pending' | 'claimed' | 'in_progress' | 'verifying' | 'done' | 'rejected'
  blockedBy: readonly string[]
  owner: string | null
  leaseUntil: number | null
  evidence: readonly Claim[]
  verifier: string | null
}
export interface Task extends TeamTask {
  blocks: string[]
  ready: boolean
}
export interface TeamSnapshot {
  revision: number
  tasks: readonly TeamTask[]
}
/** Native implementations bind the complete graph revision to a single Team transaction. */
export interface TeamTaskBridgePort {
  read(): TeamSnapshot
  compareAndSwap(expected: number, next: TeamSnapshot): boolean
}
export interface TaskPolicy {
  owns: Owns
  verify: (reviewer: string, candidate: Readonly<Task>) => boolean
  now?: () => number
  ttlMs?: number
  bridge?: TeamTaskBridgePort
  onReady?: (id: string) => void
}

function project(rows: readonly TeamTask[]) {
  const tasks = new Map<string, Task>()
  for (const row of rows) {
    if (!row.id || tasks.has(row.id) || new Set(row.blockedBy).size !== row.blockedBy.length ||
      !Number.isSafeInteger(row.revision) || row.revision < 0) throw new Error('invalid-task')
    const active = row.state === 'claimed' || row.state === 'in_progress'
    const reviewed = row.state === 'done' || row.state === 'rejected'
    if ((!active && !reviewed && !['pending', 'verifying'].includes(row.state)) ||
      (row.state === 'pending' ? row.owner !== null : !row.owner) ||
      (active ? !Number.isSafeInteger(row.leaseUntil) : row.leaseUntil !== null) ||
      (reviewed ? !row.verifier || row.verifier === row.owner : row.verifier !== null) ||
      (!reviewed && row.state !== 'verifying' && row.evidence.length)) throw new Error('invalid-task')
    tasks.set(row.id, { ...row, blocks: [], ready: false })
  }
  const pending = new Map<string, number>()
  const queue: Task[] = []
  for (const task of tasks.values()) {
    for (const id of task.blockedBy) {
      const parent = tasks.get(id)
      if (!parent) throw new Error('missing-dependency')
      parent.blocks.push(task.id)
    }
    pending.set(task.id, task.blockedBy.length)
    if (!task.blockedBy.length) queue.push(task)
  }
  for (const task of queue) {
    const clear = task.blockedBy.every(id => tasks.get(id)!.state === 'done')
    if (!clear && task.state !== 'pending') throw new Error('blocked')
    task.ready = clear && (task.state === 'pending' || task.state === 'rejected')
    for (const child of task.blocks) {
      const left = pending.get(child)! - 1
      pending.set(child, left)
      if (!left) queue.push(tasks.get(child)!)
    }
  }
  if (queue.length !== tasks.size) throw new Error('cycle')
  return tasks
}

export class TaskDag {
  #rows = new Map<string, TeamTask>()
  #tasks = new Map<string, Task>()
  #revision = 0
  readonly #now: () => number
  readonly #ttl: number

  constructor(private readonly policy: TaskPolicy) {
    this.#now = policy.now ?? Date.now
    this.#ttl = policy.ttlMs ?? 60000
    if (!Number.isSafeInteger(this.#ttl) || this.#ttl <= 0) throw new Error('invalid-ttl')
    if (policy.bridge) this.reconcile()
  }

  get(id: string): Task {
    const task = this.#tasks.get(id)
    if (!task) throw new Error('missing-task')
    return structuredClone(task)
  }
  list() { return structuredClone([...this.#tasks.values()]) }

  reconcile() {
    if (!this.policy.bridge) throw new Error('missing-bridge')
    const { tasks, revision } = structuredClone(this.policy.bridge.read())
    if (!Number.isSafeInteger(revision) || revision < this.#revision) throw new Error('stale-revision')
    const next = project(tasks)
    for (const task of tasks) {
      if (task.state === 'done' || task.state === 'verifying') {
        if (!task.owner) throw new Error('missing-owner')
        requireEvidence(this.policy.owns, task.owner, task.evidence)
        if (task.state === 'done' && (!task.verifier || task.owner === task.verifier ||
          this.policy.verify(task.verifier, structuredClone(next.get(task.id)!)) !== true)) throw new Error('invalid-proof')
      }
    }
    this.#install(tasks, next, revision)
  }

  #install(rows: readonly TeamTask[], next: Map<string, Task>, revision: number) {
    const prior = this.#tasks
    this.#rows = new Map(rows.map(row => [row.id, row]))
    this.#tasks = next
    this.#revision = revision
    for (const task of next.values()) {
      if (task.ready && prior.get(task.id)?.ready === false && task.state === 'pending') this.policy.onReady?.(task.id)
    }
  }

  #commit(row: TeamTask): Task {
    // A synchronous host predicate can reenter the graph. Fence stale candidates here too.
    if ((this.#rows.get(row.id)?.revision ?? -1) + 1 !== row.revision) throw new Error('stale-revision')
    const rows = [...new Map(this.#rows).set(row.id, row).values()]
    const next = project(rows)
    const revision = this.#revision + 1
    if (this.policy.bridge && this.policy.bridge.compareAndSwap(this.#revision,
      { revision, tasks: structuredClone(rows) }) !== true) throw new Error('stale-revision')
    this.#install(rows, next, revision)
    return this.get(row.id)
  }
  #edit(id: string, expected: number) {
    const row = this.#rows.get(id)
    if (!row || row.revision !== expected) throw new Error('stale-revision')
    return { ...row, revision: expected + 1 }
  }
  create(id: string, blockedBy: readonly string[] = []) {
    if (this.#rows.has(id)) throw new Error('duplicate-task')
    return this.#commit({ id, blockedBy: [...blockedBy], state: 'pending', revision: 0, owner: null,
      leaseUntil: null, evidence: [], verifier: null })
  }
  edit(id: string, expected: number, blockedBy: readonly string[]) {
    const task = this.#edit(id, expected)
    if (task.state !== 'pending') throw new Error('invalid-state')
    return this.#commit({ ...task, blockedBy: [...blockedBy] })
  }
  claim(id: string, actor: string, expected: number) {
    const task = this.#edit(id, expected)
    const now = this.#now()
    const expired = (task.state === 'claimed' || task.state === 'in_progress') &&
      task.leaseUntil !== null && task.leaseUntil <= now
    if (!actor || !(this.#tasks.get(id)!.ready || expired)) {
      throw new Error('blocked-or-claimed')
    }
    return this.#commit({ ...task, owner: actor, state: 'claimed', leaseUntil: now + this.#ttl,
      verifier: null, evidence: [] })
  }
  #leased(id: string, actor: string, expected: number) {
    const task = this.#edit(id, expected)
    if (task.owner !== actor || task.leaseUntil === null || !['claimed', 'in_progress'].includes(task.state)) throw new Error('not-owner')
    if (task.leaseUntil <= this.#now()) throw new Error('lease-expired')
    return task
  }
  heartbeat(id: string, actor: string, expected: number) {
    const task = this.#leased(id, actor, expected)
    return this.#commit({ ...task, leaseUntil: this.#now() + this.#ttl })
  }
  start(id: string, actor: string, expected: number) {
    const task = this.#leased(id, actor, expected)
    if (task.state !== 'claimed') throw new Error('invalid-state')
    return this.#commit({ ...task, state: 'in_progress' })
  }
  submit(id: string, actor: string, expected: number, refs: readonly Claim[]) {
    const task = this.#leased(id, actor, expected)
    if (task.state !== 'in_progress') throw new Error('invalid-state')
    const evidence = structuredClone(refs)
    requireEvidence(this.policy.owns, actor, evidence)
    return this.#commit({ ...task, state: 'verifying', leaseUntil: null, evidence })
  }
  verify(id: string, reviewer: string, expected: number) {
    const task = this.#edit(id, expected)
    if (task.state !== 'verifying' || !task.owner) throw new Error('invalid-state')
    if (!reviewer || task.owner === reviewer) throw new Error('independent-review-required')
    requireEvidence(this.policy.owns, task.owner, task.evidence)
    const passed = this.policy.verify(reviewer, this.get(id))
    assertSynchronousAdmission(passed)
    return this.#commit({ ...task, state: passed === true ? 'done' : 'rejected', verifier: reviewer })
  }
}
