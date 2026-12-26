/** Minimal Mesh adapter over the host's native subagent and message services. */

import { createHash } from 'node:crypto'
import { LedgerError, ResourceLedger } from './ledger/index.ts'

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
  /** One ledger per tree. Each plugin operation costs a request, each start a derivation. */
  readonly ledger?: ResourceLedger
  /** Legacy invitation-only limits for hosts without a shared ledger. */
  readonly maxActiveChildren?: number
  readonly maxStarts?: number
  readonly stopSignal: AbortSignal
  rootOf(caller: C): C
  capacityOf(caller: C): { readonly running: number; readonly limit: number }
  /** True only when the host can prove the child was never admitted. */
  isStartRefusal?(error: unknown): boolean
  /** True only when the host can prove no inbox accepted the message. */
  isSendRefusal?(error: unknown): boolean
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
  private readonly receipts = new Map<string, Promise<unknown>>()
  private readonly accounting?: { ledger: ResourceLedger; treeId: string }
  private resident = 0
  private draining?: Promise<'drained' | 'unknown'>

  constructor(
    private readonly native: MeshNative<C>,
    private readonly policy: MeshPolicy<C>,
  ) {
    const run = policy.resources
    if (!run) return
    if (!run.runId || run.rootOf(run.root) !== run.root) throw new Error('unavailable')
    const treeId = policy.actorOf(run.root).id
    const { maxActiveChildren, maxStarts } = run
    const limits = run.ledger?.snapshot().limits ?? {
      tokens: 0, requests: Number.MAX_SAFE_INTEGER, derivations: maxStarts, childSlots: maxActiveChildren, externalCost: 0,
    }
    const { requests, derivations, childSlots } = limits
    if (!treeId || derivations === undefined || childSlots === undefined ||
        ![requests, derivations, childSlots].every(n => Number.isSafeInteger(n) && n >= 0) ||
        (maxStarts !== undefined && derivations !== maxStarts) ||
        (maxActiveChildren !== undefined && childSlots !== maxActiveChildren)) throw new Error('unavailable')
    this.accounting = { treeId, ledger: run.ledger ?? new ResourceLedger({ limits: { ...limits, derivations, childSlots } }) }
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

  // All tool kinds share one operation namespace. The trusted host assigns request id + batch index.
  private operate<T>(
    caller: C, actor: MeshActor, signal: AbortSignal, operationId: string | undefined,
    op: 'invite' | 'send' | 'open', input: readonly unknown[],
    perform: (dispatch: () => void, releaseSlot: () => void) => Promise<T>,
  ): Promise<T> {
    const run = this.policy.resources
    if (!run || !this.accounting || (!run.ledger && op !== 'invite')) {
      return perform(() => {}, () => {})
    }
    if (!operationId) throw new Error('unavailable')
    const { ledger, treeId } = this.accounting
    const scope = { treeId, runId: run.runId, actorId: actor.id }
    // Keep message text and material addresses out of ledger snapshots.
    const digest = createHash('sha256').update(JSON.stringify(input)).digest('hex')
    const payload = { op, actor: this.actorKey(actor), digest }
    const usage = { tokens: 0, requests: 1, derivations: Number(op === 'invite'), childSlots: 0, externalCost: 0 }
    let ticket
    try {
      ticket = ledger.reserve({ scope, operationId, kind: 'tool', payload, upperBound: usage })
    } catch (error) {
      if (error instanceof LedgerError && error.code === 'operation-conflict') {
        throw new Error(op === 'send' ? 'idempotency-conflict' : 'unavailable')
      }
      throw error
    }
    if (!ticket.accepted) throw new Error('limit reached')
    const { key } = ticket
    if (ticket.idempotent) {
      // A restored ledger entry without a live receipt is never permission to redispatch.
      const prior = this.receipts.get(key)
      if (!prior) throw new Error('unavailable')
      return prior as Promise<T>
    }

    const receipt = (async () => {
      let slot: string | undefined
      let dispatched = false
      const releaseSlot = () => { if (slot) ledger.release(slot) }
      const check = () => {
        signal.throwIfAborted()
        this.assertCurrent(caller, actor)
        if (run.rootOf(caller) !== run.root) throw new Error('unavailable')
      }
      try {
        if (op === 'invite') {
          // Both reservations precede the first await. Refund the request if the slot cannot be held.
          const child = ledger.reserve({
            scope, operationId, kind: 'child.slot', payload,
            upperBound: { ...usage, requests: 0, derivations: 0, childSlots: 1 },
          })
          if (!child.accepted || child.idempotent) throw new Error('limit reached')
          slot = child.key
          const { running, limit } = run.capacityOf(caller)
          // DSH can count a starting child before its receipt arrives.
          if (running > this.resident || ledger.totalsAt({ treeId }).total.childSlots > limit) {
            throw new Error('limit reached')
          }
        }
        await Promise.resolve()
        check()
        const result = await perform(() => { check(); dispatched = true }, releaseSlot)
        ledger.settle(key, { outcome: 'success', usage })
        return result
      } catch (error) {
        const refused = !dispatched || (op === 'invite' ? run.isStartRefusal?.(error) : run.isSendRefusal?.(error))
        if (refused) {
          releaseSlot()
          ledger.settle(key, { outcome: signal.aborted ? 'cancelled' : 'failed' })
        } else {
          // A lost receipt costs the full upper bound. An unconfirmed child still holds its slot.
          ledger.settle(key, { outcome: 'unknown' })
        }
        throw error
      }
    })()
    this.receipts.set(key, receipt)
    return receipt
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
    return this.operate(caller, actor, signal, operationKey, 'invite', [maxDepth, snapshot], async (dispatch, releaseSlot) => {
      if (!this.policy.canInvite(actor, snapshot)) throw new Error(MESH_EVIDENCE_NOT_OWNED)
      dispatch()
      const child = await this.native.startActivation(request)
      if (!child.result) throw new Error('unavailable')
      this.resident++
      const release = () => { this.resident--; releaseSlot() }
      void child.result.then(release, release)
      signal.throwIfAborted()
      this.assertCurrent(caller, actor)
      return child.name
    })
  }

  async open(caller: C, ref: MeshRef, signal: AbortSignal, operationId?: string): Promise<MeshReadResult> {
    signal = this.admittedSignal(caller, signal)
    const actor = this.assertCurrent(caller)
    ref = structuredClone(ref)
    if (!this.validRef(ref) || !this.policy.canRead(actor, ref)) throw new Error('unavailable')
    return this.operate<MeshReadResult>(caller, actor, signal, operationId, 'open', [ref], async () => {
      if (!this.policy.canRead(actor, ref)) throw new Error('unavailable')
      const text = this.policy.read(ref)
      signal.throwIfAborted()
      this.assertCurrent(caller, actor)
      if (text === undefined || !this.policy.canRead(actor, ref)) throw new Error('unavailable')
      const actorKey = this.actorKey(actor)
      let reads = this.opened.get(actorKey)
      if (reads === undefined) {
        reads = new Set()
        this.opened.set(actorKey, reads)
      }
      reads.add(this.key(ref))
      return { text, meta: { kind: 'opened', alias: ref.id, version: ref.version } }
    })
  }

  async send(
    caller: C,
    target: string,
    text: string,
    refs: readonly MeshRef[] | undefined,
    signal: AbortSignal,
    operationId?: string,
    idempotencyKey = this.policy.resources?.ledger ? undefined : operationId,
  ): Promise<{ readonly messageId: string; readonly meta: { readonly kind: 'accepted'; readonly messageId: string } }> {
    signal = this.admittedSignal(caller, signal)
    const sender = this.assertCurrent(caller)
    const snapshot = structuredClone(refs)
    const messageId = await this.operate(caller, sender, signal, operationId, 'send',
      [target, text, snapshot, idempotencyKey], dispatch =>
        this.deliver(caller, sender, target, text, snapshot, signal, idempotencyKey, dispatch))
    return { messageId, meta: { kind: 'accepted', messageId } }
  }

  private async deliver(
    caller: C, sender: MeshActor, target: string, text: string, refs: readonly MeshRef[] | undefined,
    signal: AbortSignal, idempotencyKey: string | undefined, dispatch: () => void,
  ): Promise<string> {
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
        return previous.promise
      }
    }
    dispatch()
    const promise = this.native.sendMessage(
      caller, targetId, [{ type: 'text', text: JSON.stringify(content) }], signal,
    )
    if (operationKey !== undefined) this.deliveries.set(operationKey, { fingerprint, promise })
    try {
      const messageId = await promise
      if (!messageId) throw new Error('unavailable')
      return messageId
    } catch (error) {
      const run = this.policy.resources
      if (operationKey !== undefined && (!run?.ledger || run.isSendRefusal?.(error)) &&
          this.deliveries.get(operationKey)?.promise === promise) {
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
