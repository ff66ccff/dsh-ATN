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

/** Initial, fail-closed contract fixture for the transition tests. */
export class MeshLifecycle {
  readonly #root: LifecycleActor

  constructor(root: LifecycleActor, _limits: { maxSlots: number; maxStarts: number }) {
    this.#root = root
  }

  apply(_event: LifecycleEvent): boolean {
    return false
  }

  snapshot(): LifecycleSnapshot {
    return { actors: [{ ...this.#root, parentId: null, stop: 'open' }], pending: [], effects: [] }
  }
}
