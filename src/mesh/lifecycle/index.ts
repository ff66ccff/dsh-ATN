export interface LifecycleActor {
  readonly workspaceId: string
  readonly runId: string
  readonly rootId: string
  readonly sessionId: string
  readonly generation: string
}

export type LifecycleEvent = { readonly actor: LifecycleActor } & (
  | { readonly type: 'reserve'; readonly key: string; readonly child?: LifecycleActor }
  | { readonly type: 'spawn'; readonly key: string; readonly child: LifecycleActor }
  | { readonly type: 'admit' | 'start' | 'settle' | 'release' | 'wake'; readonly key: string }
  | { readonly type: 'cancel' | 'seal' }
)

interface Member extends LifecycleActor {
  readonly parentId: string | null
  stop: 'open' | 'requested' | 'settled'
}

interface Ticket {
  readonly key: string
  readonly owner: string
  readonly child?: LifecycleActor
  phase: 'reserved' | 'admitted' | 'started'
}

export interface LifecycleSnapshot {
  readonly actors: readonly Readonly<Member>[]
  readonly pending: readonly Readonly<Ticket>[]
  readonly effects: readonly string[]
}

function binding({ workspaceId, runId, rootId, sessionId, generation }: LifecycleActor): LifecycleActor {
  return { workspaceId, runId, rootId, sessionId, generation }
}

function valid(actor: LifecycleActor): boolean {
  return Object.values(actor).every(value => typeof value === 'string' && value.length > 0)
}

function sameRun(a: LifecycleActor, b: LifecycleActor): boolean {
  return a.workspaceId === b.workspaceId && a.rootId === b.rootId && a.runId === b.runId
}

function sameBinding(a: LifecycleActor, b: LifecycleActor): boolean {
  return sameRun(a, b) && a.sessionId === b.sessionId && a.generation === b.generation
}

/** One synchronous authority per root run. Only true authorizes the indicated transition. */
export class MeshLifecycle {
  readonly #actors = new Map<string, Member>()
  readonly #pending = new Map<string, Ticket>()
  readonly #cancelledChildren = new Set<string>()
  readonly #used = new Set<string>()
  readonly #effects: string[] = []
  readonly #maxSlots: number
  readonly #maxStarts: number

  constructor(root: LifecycleActor, { maxSlots, maxStarts }: { maxSlots: number; maxStarts: number }) {
    const actor = binding(root)
    if (!valid(actor) || actor.sessionId !== actor.rootId ||
        !Number.isSafeInteger(maxSlots) || maxSlots < 0 ||
        !Number.isSafeInteger(maxStarts) || maxStarts < 0) throw new RangeError('invalid lifecycle root or limits')
    this.#maxSlots = maxSlots
    this.#maxStarts = maxStarts
    this.#actors.set(actor.sessionId, { ...actor, parentId: null, stop: 'open' })
  }

  apply(event: LifecycleEvent): boolean {
    // Copy caller-owned data before checking the live state. No callbacks or awaits inside the barrier.
    const { type } = event
    const actor = binding(event.actor)
    const key = 'key' in event ? event.key : ''
    const target = type === 'reserve' || type === 'spawn' ? event.child : undefined
    const child = target === undefined ? undefined : binding(target)
    const member = this.#actors.get(actor.sessionId)
    if (!member || !sameRun(member, actor) || actor.generation !== member.generation) {
      if (type === 'cancel' && !member) return this.#cancelPendingChild(actor)
      return false
    }
    if (type === 'cancel' || type === 'seal') return this.#stop(member, type)
    if (typeof key !== 'string' || !key) return false

    const ticket = this.#pending.get(key)
    const owned = ticket?.owner === member.sessionId
    if (type === 'settle') return owned && ticket.phase === 'started' && this.#pending.delete(key)
    if (member.stop !== 'open') return false

    switch (type) {
      case 'reserve':
      case 'spawn':
      case 'wake': {
        if (type === 'spawn' && !child) return false
        if (child && (!valid(child) || !sameRun(member, child) ||
            this.#actors.has(child.sessionId) || this.#cancelledChildren.has(child.sessionId))) return false
        if (this.#used.has(key) || this.#pending.size >= this.#maxSlots) return false
        // A started ticket already appears in effects. Count it only once against maxStarts.
        let starts = this.#effects.length
        for (const held of this.#pending.values()) {
          if (held.phase !== 'started') starts++
          if (child && held.child?.sessionId === child.sessionId) return false
        }
        if (starts >= this.#maxStarts) return false
        const next: Ticket = { key, owner: member.sessionId, phase: 'reserved', ...(child && { child }) }
        this.#used.add(key)
        this.#pending.set(key, next)
        // Immediate spawn and wake have no asynchronous preparation.
        if (type !== 'reserve') this.#start(next)
        return true
      }
      case 'release':
        return owned && ticket.phase !== 'started' && this.#pending.delete(key)
      case 'admit':
        if (!owned || ticket.phase !== 'reserved') return false
        ticket.phase = 'admitted'
        return true
      case 'start':
        if (!owned || ticket.phase !== 'admitted') return false
        this.#start(ticket)
        return true
      default:
        return false
    }
  }

  #start(ticket: Ticket): void {
    ticket.phase = 'started'
    this.#effects.push(ticket.key)
    if (ticket.child) {
      this.#actors.set(ticket.child.sessionId, { ...ticket.child, parentId: ticket.owner, stop: 'open' })
    }
  }

  #cancelPendingChild(actor: LifecycleActor): boolean {
    for (const ticket of this.#pending.values()) {
      if (ticket.child && sameBinding(ticket.child, actor) && ticket.phase !== 'started') {
        this.#pending.delete(ticket.key)
        this.#cancelledChildren.add(actor.sessionId)
        return true
      }
    }
    return false
  }

  #stop(member: Member, type: 'cancel' | 'seal'): boolean {
    if (member.stop !== (type === 'cancel' ? 'open' : 'requested')) return false
    // Registration is parent-first and bindings never move or disappear within a run.
    const branch = new Set([member.sessionId])
    for (const actor of this.#actors.values()) {
      if (actor.parentId !== null && branch.has(actor.parentId)) branch.add(actor.sessionId)
    }
    for (const ticket of this.#pending.values()) {
      // The activation of the subtree root is owned by its parent, outside the branch.
      if (!branch.has(ticket.owner) && !(ticket.child && branch.has(ticket.child.sessionId))) continue
      if (type === 'seal') return false
      if (ticket.phase !== 'started') {
        this.#pending.delete(ticket.key)
        if (ticket.child) this.#cancelledChildren.add(ticket.child.sessionId)
      }
    }
    for (const id of branch) {
      const actor = this.#actors.get(id)!
      if (actor.stop !== 'settled') actor.stop = type === 'cancel' ? 'requested' : 'settled'
    }
    return true
  }

  snapshot(): LifecycleSnapshot {
    return structuredClone({
      actors: [...this.#actors.values()],
      pending: [...this.#pending.values()],
      effects: this.#effects,
    })
  }
}
