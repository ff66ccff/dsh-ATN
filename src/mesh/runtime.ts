/** Minimal Mesh adapter over the host's native subagent and message services. */

import { createHash } from 'node:crypto'
import { LedgerError, type ResourceLedger } from './ledger/index.ts'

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
  /** One ledger for all callers. Requests count plugin operations, derivations count starts. */
  readonly ledger: ResourceLedger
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
  readonly resources: MeshResources<C>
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
  private readonly receipts = new Map<string, Promise<unknown>>()
  private readonly treeId: string
  private resident = 0
  private draining?: Promise<'drained' | 'unknown'>

  constructor(
    private readonly native: MeshNative<C>,
    private readonly policy: MeshPolicy<C>,
  ) {
    const run = policy.resources
    if (!run?.ledger || !run.runId || run.rootOf(run.root) !== run.root) throw new Error('unavailable')
    this.treeId = policy.actorOf(run.root).id
    const { requests, derivations, childSlots } = run.ledger.snapshot().limits
    if (!this.treeId || ![requests, derivations, childSlots].every(Number.isSafeInteger)) throw new Error('unavailable')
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
    run.stopSignal.throwIfAborted()
    if (run.rootOf(caller) !== run.root) throw new Error('unavailable')
    return AbortSignal.any([signal, run.stopSignal])
  }

  // All tool kinds share one operation namespace. The trusted host assigns request id + batch index.
  private operate<T>(
    caller: C, actor: MeshActor, signal: AbortSignal, operationId: string,
    op: 'invite' | 'send' | 'open', input: readonly unknown[],
    perform: (dispatch: () => void, releaseSlot: () => void) => Promise<T>,
  ): Promise<T> {
    if (!operationId) throw new Error('unavailable')
    const run = this.policy.resources
    const { ledger, runId } = run
    const scope = { treeId: this.treeId, runId, actorId: actor.id }
    // Keep message text and material addresses out of ledger snapshots.
    const digest = createHash('sha256').update(JSON.stringify(input)).digest('hex')
    const payload = { op, workspaceId: actor.workspaceId, grantEpoch: actor.grantEpoch, digest }
    const usage = { tokens: 0, requests: 1, derivations: Number(op === 'invite'), childSlots: 0, externalCost: 0 }
    let ticket
    try {
      ticket = ledger.reserve({ scope, operationId, kind: 'tool', payload, upperBound: usage })
    } catch (error) {
      if (error instanceof LedgerError && error.code === 'operation-conflict') throw new Error('unavailable')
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
        this.assertCurrent(actor)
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
          if (running > this.resident || ledger.totalsAt({ treeId: this.treeId }).total.childSlots > limit) {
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
    caller: C, prompt: readonly unknown[], maxDepth: number, signal: AbortSignal, operationId: string,
  ): Promise<string> {
    signal = this.admittedSignal(caller, signal)
    const actor = this.policy.actorOf(caller)
    this.assertCurrent(actor)
    const snapshot = structuredClone(prompt)
    return this.operate(caller, actor, signal, operationId, 'invite', [maxDepth, snapshot], async (dispatch, releaseSlot) => {
      dispatch()
      const child = await this.native.startActivation({ parent: caller, label: 'Peer', prompt: snapshot, maxDepth, signal })
      if (!child.result) throw new Error('unavailable')
      this.resident++
      const release = () => { this.resident--; releaseSlot() }
      void child.result.then(release, release)
      return child.name
    })
  }

  async open(caller: C, ref: MeshRef, signal: AbortSignal, operationId: string): Promise<MeshReadResult> {
    signal = this.admittedSignal(caller, signal)
    const actor = this.policy.actorOf(caller)
    this.assertCurrent(actor)
    ref = structuredClone(ref)
    if (!this.policy.canRead(actor, ref)) throw new Error('unavailable')
    return this.operate<MeshReadResult>(caller, actor, signal, operationId, 'open', [ref], async () => {
      const text = this.policy.read(ref)
      signal.throwIfAborted()
      this.assertCurrent(actor)
      if (text === undefined || !this.policy.canRead(actor, ref)) throw new Error('unavailable')
      let reads = this.opened.get(actor.id)
      if (reads === undefined) {
        reads = new Set()
        this.opened.set(actor.id, reads)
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
    operationId: string,
  ): Promise<{ readonly messageId: string; readonly meta: { readonly kind: 'accepted'; readonly messageId: string } }> {
    signal = this.admittedSignal(caller, signal)
    const sender = this.policy.actorOf(caller)
    this.assertCurrent(sender)
    const snapshot = structuredClone(refs)
    const body = JSON.stringify({ text, refs: snapshot })
    return this.operate(caller, sender, signal, operationId, 'send', [target, body], async dispatch => {
      const targetId = await this.native.resolveName(caller, target, signal)
      const recipient = this.policy.actorById(targetId)
      if (!recipient || !this.policy.isCurrent(recipient)) throw new Error('unavailable')
      for (const ref of snapshot ?? []) {
        if (!this.hasRead(sender, ref) || !this.policy.canShare(sender, recipient, ref)) {
          throw new Error(MESH_EVIDENCE_NOT_OWNED)
        }
      }
      dispatch()
      const messageId = await this.native.sendMessage(caller, targetId, [{ type: 'text', text: body }], signal)
      if (!messageId) throw new Error('unavailable')
      return { messageId, meta: { kind: 'accepted' as const, messageId } }
    })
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
