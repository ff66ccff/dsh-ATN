/** Minimal Mesh adapter over the host's native subagent and message services. */

export const MESH_EVIDENCE_NOT_OWNED = 'evidence-not-owned'

export interface MeshRange {
  readonly start: number
  readonly end: number
}

export interface MeshRef {
  readonly id: string
  readonly version: string
  readonly range?: MeshRange
}

export interface MeshActor {
  readonly id: string
  readonly rootId: string
  readonly runId: string
  readonly generation: string
  readonly workspaceId: string
  readonly grantEpoch: string | number
}

export interface MeshNative<C> {
  resolveName(caller: C, name: string, signal: AbortSignal): Promise<string>
  sendMessage(caller: C, targetId: string, content: readonly unknown[], signal: AbortSignal): Promise<string>
  startActivation(input: {
    readonly parent: C
    readonly label: string
    readonly prompt: readonly unknown[]
    readonly maxDepth: number
    readonly signal: AbortSignal
  }): Promise<{ readonly name: string; readonly result?: Promise<unknown> }>
}

/** Trusted binding for one live root and run, shared by all its callers. */
export interface MeshResources<C> {
  readonly root: C
  readonly runId: string
  readonly maxActiveChildren: number
  readonly maxStarts: number
  readonly stopSignal: AbortSignal
  rootOf(caller: C): C
  capacityOf(caller: C): { readonly running: number; readonly limit: number }
  /** True only when the host can prove the child was never admitted. */
  isStartRefusal?(error: unknown): boolean
  drain(root: C): Promise<void>
}

export interface MeshPolicy<C> {
  readonly resources?: MeshResources<C>
  actorOf(caller: C): MeshActor
  currentActor(caller: C): MeshActor
  actorById(id: string): MeshActor | undefined
  currentActorById(id: string): MeshActor | undefined
  isCurrent(actor: MeshActor): boolean
  canRead(actor: MeshActor, ref: MeshRef): boolean
  canShare(sender: MeshActor, recipient: MeshActor, ref: MeshRef): boolean
  canShareText(sender: MeshActor, recipient: MeshActor, text: string): boolean
  canInvite(sender: MeshActor, prompt: readonly unknown[]): boolean
  read(ref: MeshRef): string | undefined
  canModelSee?(actor: MeshActor, messages: readonly unknown[]): boolean
}

export interface MeshReadResult {
  readonly text: string
  readonly meta: { readonly kind: 'opened'; readonly alias: string; readonly version: string }
}

type Delivery = {
  readonly fingerprint: string
  readonly promise: Promise<string>
}

/**
 * A small policy boundary that delegates collaboration transport to DSH.
 * Use one instance per root run. Receipts are local to that live instance.
 */
export class MeshRuntime<C> {
  private readonly opened = new Map<string, Set<string>>()
  private readonly deliveries = new Map<string, Delivery>()
  private readonly invites = new Map<string, { input: string; receipt: Promise<string> }>()
  private starts = 0
  private occupied = 0
  private resident = 0
  private draining?: Promise<'drained' | 'unknown'>

  constructor(
    private readonly native: MeshNative<C>,
    private readonly policy: MeshPolicy<C>,
  ) {
    const run = policy.resources
    if (!run) return
    if (!run.runId || run.rootOf(run.root) !== run.root ||
        !Number.isSafeInteger(run.maxActiveChildren) || run.maxActiveChildren < 0 ||
        !Number.isSafeInteger(run.maxStarts) || run.maxStarts < 0) throw new Error('unavailable')
    const stop = () => { this.draining = this.drain(run) }
    if (run.stopSignal.aborted) stop()
    else run.stopSignal.addEventListener('abort', stop, { once: true })
  }

  /** Descendant cleanup only. The host may still wake the root. */
  get drainResult() { return this.draining }

  private async drain(run: MeshResources<C>): Promise<'drained' | 'unknown'> {
    try {
      await run.drain(run.root)
      return 'drained'
    } catch {
      return 'unknown'
    }
  }

  private admittedSignal(caller: C, signal: AbortSignal): AbortSignal {
    signal.throwIfAborted()
    const run = this.policy.resources
    if (!run) return signal
    run.stopSignal.throwIfAborted()
    if (run.rootOf(caller) !== run.root) throw new Error('unavailable')
    return AbortSignal.any([signal, run.stopSignal])
  }

  async invite(
    caller: C, prompt: readonly unknown[], maxDepth: number, signal: AbortSignal, operationKey?: string,
  ): Promise<string> {
    signal = this.admittedSignal(caller, signal)
    const actor = this.assertCurrent(caller)
    const run = this.policy.resources
    const snapshot = run ? structuredClone(prompt) : prompt
    if (!this.policy.canInvite(actor, snapshot)) throw new Error(MESH_EVIDENCE_NOT_OWNED)
    signal.throwIfAborted()
    const request = { parent: caller, label: 'Peer', prompt: snapshot, maxDepth, signal }
    if (!run) {
      const child = await this.native.startActivation(request)
      signal.throwIfAborted()
      this.assertCurrent(caller, actor)
      return child.name
    }
    if (!operationKey) throw new Error('unavailable')
    // The host supplies the stable request identity and batch index, never the model call id.
    const key = JSON.stringify([actor.workspaceId, run.runId, actor.id, operationKey])
    const input = JSON.stringify([maxDepth, snapshot])
    const prior = this.invites.get(key)
    if (prior) {
      if (input !== prior.input) throw new Error('unavailable')
      return prior.receipt
    }

    const { running, limit } = run.capacityOf(caller)
    // DSH can count a starting child before its receipt arrives. Fail closed
    // while host occupancy cannot be attributed to confirmed children.
    if (running > this.resident || this.occupied >= Math.min(limit, run.maxActiveChildren) ||
        this.starts >= run.maxStarts) throw new Error('limit reached')

    this.starts++
    this.occupied++
    const receipt = Promise.resolve().then(async () => {
      let dispatched = false
      let child
      try {
        signal.throwIfAborted()
        this.assertCurrent(caller, actor)
        if (run.rootOf(caller) !== run.root) throw new Error('unavailable')
        dispatched = true
        child = await this.native.startActivation(request)
      } catch (error) {
        // Keep the key bound to its input even when both reservations are refundable.
        if (!dispatched || run.isStartRefusal?.(error)) {
          this.occupied--
          this.starts--
        }
        throw error
      }
      if (!child.result) throw new Error('unavailable')
      this.resident++
      const release = () => { this.resident--; this.occupied-- }
      void child.result.then(release, release)
      signal.throwIfAborted()
      this.assertCurrent(caller, actor)
      return child.name
    })
    this.invites.set(key, { input, receipt })
    return receipt
  }

  async open(caller: C, ref: MeshRef, signal: AbortSignal): Promise<MeshReadResult> {
    signal = this.admittedSignal(caller, signal)
    const actor = this.assertCurrent(caller)
    if (!this.validRef(ref) || !this.policy.canRead(actor, ref)) throw new Error('unavailable')
    const text = this.policy.read(ref)
    signal.throwIfAborted()
    this.assertCurrent(caller, actor)
    if (text === undefined) throw new Error('unavailable')
    const actorKey = this.actorKey(actor)
    let reads = this.opened.get(actorKey)
    if (reads === undefined) {
      reads = new Set()
      this.opened.set(actorKey, reads)
    }
    reads.add(this.key(ref))
    return { text, meta: { kind: 'opened', alias: ref.id, version: ref.version } }
  }

  async send(
    caller: C,
    target: string,
    text: string,
    refs: readonly MeshRef[] | undefined,
    signal: AbortSignal,
    idempotencyKey?: string,
  ): Promise<{ readonly messageId: string; readonly meta: { readonly kind: 'accepted'; readonly messageId: string } }> {
    signal = this.admittedSignal(caller, signal)
    const sender = this.assertCurrent(caller)
    const targetId = await this.native.resolveName(caller, target, signal)
    signal.throwIfAborted()
    const recipient = this.policy.actorById(targetId)
    if (recipient === undefined) throw new Error('unavailable')
    this.assertActor(recipient, this.policy.currentActorById(targetId))
    if (!this.policy.isCurrent(recipient)) throw new Error('unavailable')
    if (sender.rootId !== recipient.rootId || sender.workspaceId !== recipient.workspaceId) {
      throw new Error('unavailable')
    }
    if (!this.policy.canShareText(sender, recipient, text)) throw new Error(MESH_EVIDENCE_NOT_OWNED)
    for (const ref of refs ?? []) {
      if (!this.validRef(ref) || !this.hasRead(sender, ref) || !this.policy.canShare(sender, recipient, ref)) {
        throw new Error(MESH_EVIDENCE_NOT_OWNED)
      }
    }
    signal.throwIfAborted()
    this.assertCurrent(caller, sender)
    const content = { text, ...(refs === undefined ? {} : { refs }) }
    const fingerprint = JSON.stringify({ targetId, content })
    const operationKey = idempotencyKey === undefined
      ? undefined
      : `${sender.rootId}\u0000${sender.id}\u0000${targetId}\u0000${idempotencyKey}`
    if (operationKey !== undefined) {
      const previous = this.deliveries.get(operationKey)
      if (previous !== undefined) {
        if (previous.fingerprint !== fingerprint) throw new Error('idempotency-conflict')
        const messageId = await previous.promise
        return { messageId, meta: { kind: 'accepted', messageId } }
      }
    }
    const promise = this.native.sendMessage(
      caller, targetId, [{ type: 'text', text: JSON.stringify(content) }], signal,
    )
    if (operationKey !== undefined) this.deliveries.set(operationKey, { fingerprint, promise })
    try {
      const messageId = await promise
      return { messageId, meta: { kind: 'accepted', messageId } }
    } catch (error) {
      if (operationKey !== undefined && this.deliveries.get(operationKey)?.promise === promise) {
        this.deliveries.delete(operationKey)
      }
      throw error
    }
  }

  assertModelRequest(caller: C, messages: readonly unknown[], signal: AbortSignal): void {
    signal.throwIfAborted()
    const actor = this.assertCurrent(caller)
    if (this.policy.canModelSee !== undefined && !this.policy.canModelSee(actor, messages)) {
      throw new Error(MESH_EVIDENCE_NOT_OWNED)
    }
  }

  private hasRead(actor: MeshActor, ref: MeshRef): boolean {
    return this.opened.get(this.actorKey(actor))?.has(this.key(ref)) === true
  }

  private assertCurrent(caller: C, expected?: MeshActor): MeshActor {
    const actor = this.policy.actorOf(caller)
    if (expected) this.assertActor(expected, actor)
    this.assertActor(actor, this.policy.currentActor(caller))
    if (!this.policy.isCurrent(actor)) throw new Error('unavailable')
    return actor
  }

  private assertActor(actor: MeshActor, current: MeshActor | undefined): void {
    if (!this.validActor(actor) || current === undefined || !this.validActor(current)) throw new Error('unavailable')
    if (actor.id !== current.id || actor.rootId !== current.rootId || actor.runId !== current.runId
      || actor.generation !== current.generation || actor.workspaceId !== current.workspaceId
      || actor.grantEpoch !== current.grantEpoch) throw new Error('unavailable')
  }

  private validActor(actor: MeshActor): boolean {
    return typeof actor.id === 'string' && actor.id.length > 0
      && typeof actor.rootId === 'string' && actor.rootId.length > 0
      && typeof actor.runId === 'string' && actor.runId.length > 0
      && typeof actor.generation === 'string' && actor.generation.length > 0
      && typeof actor.workspaceId === 'string' && actor.workspaceId.length > 0
      && (typeof actor.grantEpoch === 'string' || typeof actor.grantEpoch === 'number')
      && String(actor.grantEpoch).length > 0
  }

  private validRef(ref: MeshRef): boolean {
    if (typeof ref.id !== 'string' || ref.id.length === 0 || typeof ref.version !== 'string' || ref.version.length === 0) {
      return false
    }
    if (ref.range === undefined) return true
    return Number.isSafeInteger(ref.range.start) && Number.isSafeInteger(ref.range.end)
      && ref.range.start >= 0 && ref.range.end >= ref.range.start
  }

  private actorKey(actor: MeshActor): string {
    return JSON.stringify([actor.rootId, actor.id, actor.runId, actor.generation, actor.workspaceId, actor.grantEpoch])
  }

  private key(ref: MeshRef): string {
    return JSON.stringify([ref.id, ref.version, ref.range?.start ?? null, ref.range?.end ?? null])
  }
}
