import { degree, routeTask, type Preference, type TaskEstimate } from './auto-router.ts'
import { MeshMonitor, type MonitorEvent, type MonitorOptions } from './monitor.ts'
import type { ResourceLedger } from '../ledger/index.ts'
import type { ReceiptDispatch } from './receipt-dispatch.ts'
import { Roster, type ModelRoute, type RosterOptions } from './roster-routing.ts'
import { SharedBoard, WakeQueue, type PostInput } from './shared-board.ts'
import { TaskDag, type TaskPolicy } from './task-dag.ts'
import { WorkspaceLeases, type Review, type WorkspaceOptions } from './workspace-leases.ts'

export * from './auto-router.ts'
export * from './monitor.ts'
export * from './receipt-dispatch.ts'
export * from './roster-routing.ts'
export * from './shared-board.ts'
export * from './task-dag.ts'
export * from './workspace-leases.ts'

const alias = { type: 'string', minLength: 1, maxLength: 128 }
const revision = { type: 'integer', minimum: 0 }
const refs = { type: 'array', items: alias, maxItems: 4 }
function tool(name: string, description: string, properties: Record<string, unknown>, required: string[]) {
  return { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } }
}
export const MESH_V2_TOOL_DEFINITIONS = [
  tool('mesh_look', 'List authorized rows.', { view: { enum: ['peers', 'materials', 'tasks', 'topic', 'receipt'] },
    key: alias, cursor: alias }, ['view']),
  tool('mesh_invite', 'Invite a worker by brief.', { brief: alias, mode: { enum: ['inherit', 'share', 'branch'] } }, ['brief']),
  tool('mesh_send', 'Send to a peer or topic.', { to: alias, text: { type: 'string', maxLength: 4096 },
    parent: alias, refs }, ['to', 'text']),
  tool('mesh_open', 'Read an authorized fragment.', { ref: alias, cursor: alias }, ['ref']),
  tool('mesh_task', 'Act on a task at its current revision.', {
    action: { enum: ['claim', 'start', 'renew', 'submit', 'verify'] }, id: alias, revision, refs,
  }, ['action', 'id', 'revision']),
  tool('mesh_patch', 'Propose a patch artifact.', { id: alias, revision, patch: alias }, ['id', 'revision', 'patch']),
] as const

export function toolSurface(mode: 'solo' | 'mesh', team: boolean, write: boolean) {
  if (mode === 'solo') return { tools: [], guidance: '' }
  return {
    tools: structuredClone(MESH_V2_TOOL_DEFINITIONS.slice(0, team ? write ? 6 : 5 : 4)),
    guidance: 'Use visible aliases only. Cite owned evidence for claims. Submit work for independent verification. Delivery is not acceptance.',
  }
}

export interface ActorScope {
  actorId: string
  preset: string
  sessionId?: string
  epoch?: string
}
export type ControlAction =
  | { kind: 'pause' | 'resume' | 'wake' | 'retire' | 'abortMerge', id: string }
  | { kind: 'switchModel', id: string, route: ModelRoute }
  | { kind: 'approveMerge', id: string, review: Review }
  | { kind: 'postBoard', post: PostInput }
  | { kind: 'stopAll' }
  | { kind: 'overrideRoute', mode: Preference }

type Permission = ControlAction['kind'] | 'snapshot' | 'member' | 'task' | 'topic' | 'budget' | 'evidence' | 'workspace'
export interface KernelOptions extends Omit<TaskPolicy, 'onReady'> {
  authorize: (scope: Readonly<ActorScope>, permission: Permission, target?: string) => boolean
  allowRoute: RosterOptions['allowRoute']
  canRead?: (actor: string, topic: string) => boolean
  canWake?: (actor: string, pointer: string) => boolean
  ceiling?: number
  workspace?: WorkspaceOptions
  dispatch?: ReceiptDispatch
  ledger?: ResourceLedger
  monitor?: MonitorOptions
}

export class SotaMeshKernel {
  readonly roster: Roster
  readonly board: SharedBoard
  readonly tasks: TaskDag
  readonly monitor: MeshMonitor
  readonly workspaces?: WorkspaceLeases
  readonly #ledger?: ResourceLedger
  readonly #wakes = new WakeQueue()
  readonly #watchers = new Map<string, Set<string>>()
  readonly #score = new Map<string, number>()
  #preference: Preference = 'auto'
  #stopped = false

  constructor(private readonly options: KernelOptions) {
    if (options.ledger && options.dispatch && options.dispatch.ledger !== options.ledger) throw new Error('ledger-mismatch')
    this.#ledger = options.dispatch?.ledger ?? options.ledger
    if (options.workspace) this.workspaces = new WorkspaceLeases({ now: options.now, ...options.workspace })
    this.roster = new Roster({ ...options, onInactive: id => this.workspaces?.release(id) })
    this.tasks = new TaskDag({ ...options, onReady: id => {
      const watchers = this.#watchers.get(id) ?? []
      this.#wakes.enqueue([...watchers].map(actorId => ({ actorId, kind: 'task', pointer: id,
        allowed: () => this.tasks.get(id).ready })))
    } })
    this.board = new SharedBoard({ owns: options.owns, wakes: this.#wakes, fanout: options.ceiling,
      canRead: options.canRead })
    this.monitor = new MeshMonitor(options.monitor)
  }

  route(input: TaskEstimate) {
    return routeTask({ ...input, ceiling: Math.min(input.ceiling ?? 8, this.options.ceiling ?? 8) }, this.#preference)
  }
  feedback(actor: string, score: number) {
    if (!Number.isFinite(score)) throw new Error('invalid-score')
    this.roster.get(actor)
    this.#score.set(actor, score)
  }
  watchTask(actor: string, id: string) {
    this.roster.get(actor)
    this.tasks.get(id)
    if (!this.#watchers.has(id)) this.#watchers.set(id, new Set())
    this.#watchers.get(id)!.add(actor)
  }
  processWakes() {
    if (this.#stopped) return []
    const sleeping = new Set(this.roster.list().filter(w => w.state === 'waiting').map(w => w.id))
    const activated: string[] = []
    const signals = this.#wakes.take(({ actorId, pointer }) => sleeping.has(actorId) &&
      (!this.options.canWake || this.options.canWake(actorId, pointer) === true))
    for (const { actorId } of signals) {
      this.roster.wake(actorId)
      activated.push(actorId)
    }
    return activated
  }

  #dispatch() {
    if (this.#stopped || !this.options.dispatch) throw new Error('dispatch-disabled')
    return this.options.dispatch
  }
  async assign(actorId: string, recipient: string, pointer: string, revision: number, operationId: string) {
    return this.#dispatch().send({ actorId, recipient, pointer, operationId, revision, kind: 'assignment' }, () => {
      if (this.#stopped || !['working', 'waiting'].includes(this.roster.get(recipient).state)) throw new Error('inactive')
      this.tasks.claim(pointer, recipient, revision)
      this.roster.assign(recipient, pointer)
    })
  }
  async handoff(actorId: string, recipient: string, pointer: string, operationId: string) {
    const check = () => {
      if (this.#stopped || !this.board.visible(actorId, pointer) || !this.board.visible(recipient, pointer)) {
        throw new Error('forbidden')
      }
    }
    check()
    return this.#dispatch().send({ actorId, recipient, pointer, operationId, kind: 'board' }, check)
  }
  inspect(change: Pick<MonitorEvent, 'failure' | 'waits'> = {}) {
    const dispatch = this.options.dispatch
    return this.monitor.observe({ ...change, now: (this.options.now ?? Date.now)(), tasks: this.tasks.list(),
      workers: this.roster.list(), ledger: this.#ledger, pending: dispatch?.pending() })
  }

  #allowed(scope: ActorScope, permission: Permission, id?: string) {
    return !!scope.actorId && scope.preset === 'sota-mesh-v2' &&
      this.options.authorize(Object.freeze({ ...scope }), permission, id) === true
  }
  getMissionControlSnapshot(viewerScope: ActorScope) {
    const scope = { ...viewerScope }
    if (!this.#allowed(scope, 'snapshot')) throw new Error('forbidden')
    const roster = this.roster.list().filter(w => this.#allowed(scope, 'member', w.id))
      .map(({ id, state, route, epoch }) => ({ id, state, route, epoch }))
    const members = new Set(roster.map(worker => worker.id))
    const visible = this.tasks.list().filter(row => this.#allowed(scope, 'task', row.id))
    const ids = new Set(visible.map(task => task.id))
    const tasks = visible.map(({ id, state, revision, owner, blockedBy, blocks }) => ({
      id, state, revision, owner: owner && members.has(owner) ? owner : null,
      blockedBy: blockedBy.filter(key => ids.has(key)), blocks: blocks.filter(key => ids.has(key)),
    }))
    const seen = new Set<string>()
    const board = this.board.replay(scope.actorId).filter(p => {
      if ((p.parent && !seen.has(p.parent)) || !this.#allowed(scope, 'topic', p.topic) ||
        !this.#allowed(scope, 'member', p.author) || p.refs.some(r => !this.#allowed(scope, 'evidence', r.id))) return false
      seen.add(p.id)
      return true
    })
    const workspaces = (this.workspaces?.list() ?? []).filter(row =>
      this.#allowed(scope, 'workspace', row.id) && this.#allowed(scope, 'member', row.id))
    const peers = roster.filter(w => w.id !== scope.actorId && (w.state === 'working' || w.state === 'waiting'))
      .map(w => w.id).sort((a, b) => (this.#score.get(b) ?? 0) - (this.#score.get(a) ?? 0) ||
        (a < b ? -1 : a > b ? 1 : 0)).slice(0, degree([...members], this.options.ceiling))
    const budget = this.#allowed(scope, 'budget') ? this.#ledger?.snapshot() : undefined
    return { v: 2, stopped: this.#stopped, preference: this.#preference, roster, tasks, peers, board, workspaces,
      ...(budget && { budget: { limits: budget.limits, spent: budget.spent, held: budget.held } }) }
  }

  executeControlAction(actorScope: ActorScope, input: ControlAction) {
    const scope = { ...actorScope }
    const action = structuredClone(input)
    const target = action.kind === 'postBoard' ? action.post.topic : 'id' in action ? action.id : undefined
    if (!this.#allowed(scope, action.kind, target) || this.#stopped) throw new Error('forbidden')
    switch (action.kind) {
      case 'pause': case 'resume': case 'wake': case 'retire':
        this.roster[action.kind](action.id)
        break
      case 'switchModel':
        this.roster.switchModel(action.id, action.route, 'operator')
        break
      case 'postBoard':
        this.board.post(scope.actorId, action.post)
        break
      case 'approveMerge': case 'abortMerge':
        if (!this.workspaces) throw new Error('workspace-disabled')
        if (action.kind === 'approveMerge') this.workspaces.mergeReviewed(action.id, action.review)
        else this.workspaces.abortMerge(action.id)
        break
      case 'overrideRoute':
        if (!['auto', 'solo', 'mesh'].includes(action.mode)) throw new Error('invalid-route')
        this.#preference = action.mode
        break
      case 'stopAll':
        this.#stopped = true
        this.workspaces?.stop()
        for (const worker of this.roster.list()) {
          if (!['failed', 'retired'].includes(worker.state)) this.roster.retire(worker.id)
        }
        break
      default: throw new Error('forbidden')
    }
    return { accepted: true }
  }
}
