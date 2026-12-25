/** Minimal Mesh adapter over the host's native subagent and message services. */

export const MESH_EVIDENCE_NOT_OWNED = 'evidence-not-owned'

export interface MeshRef {
  readonly id: string
  readonly version: string
}

export interface MeshActor {
  readonly id: string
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
  actorById(id: string): MeshActor | undefined
  isCurrent(actor: MeshActor): boolean
  canRead(actor: MeshActor, ref: MeshRef): boolean
  canShare(sender: MeshActor, recipient: MeshActor, ref: MeshRef): boolean
  read(ref: MeshRef): string | undefined
}

export interface MeshReadResult {
  readonly text: string
  readonly meta: { readonly kind: 'opened'; readonly alias: string; readonly version: string }
}

/**
 * A small policy boundary that delegates collaboration transport to DSH.
 * Use one instance per root run. Receipts are local to that live instance.
 */
export class MeshRuntime<C> {
  private readonly opened = new Map<string, Set<string>>()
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
    const actor = this.policy.actorOf(caller)
    this.assertCurrent(actor)
    const request = { parent: caller, label: 'Peer', prompt, maxDepth, signal }
    const run = this.policy.resources
    if (!run) return (await this.native.startActivation(request)).name
    if (!operationKey) throw new Error('unavailable')
    // The host supplies the stable request identity and batch index, never the model call id.
    const key = JSON.stringify([actor.workspaceId, run.runId, actor.id, operationKey])
    const snapshot = structuredClone(prompt)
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
        this.assertCurrent(actor)
        if (run.rootOf(caller) !== run.root) throw new Error('unavailable')
        dispatched = true
        child = await this.native.startActivation({ ...request, prompt: snapshot })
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
      return child.name
    })
    this.invites.set(key, { input, receipt })
    return receipt
  }

  async open(caller: C, ref: MeshRef, signal: AbortSignal): Promise<MeshReadResult> {
    signal = this.admittedSignal(caller, signal)
    const actor = this.policy.actorOf(caller)
    this.assertCurrent(actor)
    if (!this.policy.canRead(actor, ref)) throw new Error('unavailable')
    const text = this.policy.read(ref)
    signal.throwIfAborted()
    this.assertCurrent(actor)
    if (text === undefined) throw new Error('unavailable')
    let reads = this.opened.get(actor.id)
    if (reads === undefined) {
      reads = new Set()
      this.opened.set(actor.id, reads)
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
  ): Promise<{ readonly messageId: string; readonly meta: { readonly kind: 'accepted'; readonly messageId: string } }> {
    signal = this.admittedSignal(caller, signal)
    const sender = this.policy.actorOf(caller)
    this.assertCurrent(sender)
    const targetId = await this.native.resolveName(caller, target, signal)
    const recipient = this.policy.actorById(targetId)
    if (recipient === undefined) throw new Error('unavailable')
    if (!this.policy.isCurrent(recipient)) throw new Error('unavailable')
    for (const ref of refs ?? []) {
      if (!this.hasRead(sender, ref) || !this.policy.canShare(sender, recipient, ref)) {
        throw new Error(MESH_EVIDENCE_NOT_OWNED)
      }
    }
    signal.throwIfAborted()
    this.assertCurrent(sender)
    const messageId = await this.native.sendMessage(
      caller, targetId, [{ type: 'text', text: JSON.stringify({ text, ...(refs === undefined ? {} : { refs }) }) }], signal,
    )
    return { messageId, meta: { kind: 'accepted', messageId } }
  }

  private hasRead(actor: MeshActor, ref: MeshRef): boolean {
    return this.opened.get(actor.id)?.has(this.key(ref)) === true
  }

  private assertCurrent(actor: MeshActor): void {
    if (!this.policy.isCurrent(actor)) throw new Error('unavailable')
  }

  private key(ref: MeshRef): string {
    return `${ref.id}@${ref.version}`
  }
}
