import { assertSynchronousAdmission } from '../../information-boundary.ts'
import { canonicalMeshEventJson } from '../events.ts'
import { LedgerError, type ResourceLedger } from '../ledger/index.ts'
import type { ReceiptWal } from '../receipt-wal.ts'
import { copyReceiptPayload, operationKey, payloadFingerprint,
  type Operation, type Receipt, type ReceiptState } from '../receipts.ts'

export interface Handoff {
  actorId: string
  recipient: string
  operationId: string
  kind: 'assignment' | 'board'
  revision?: number
  pointer: string
}
type Outcome = 'delivered' | 'failed' | 'unknown'
export interface DispatchOptions {
  scope: Pick<Operation, 'workspaceId' | 'rootId' | 'runId'>
  wal: ReceiptWal
  ledger: ResourceLedger
  deliver: (message: Readonly<Handoff>) => Outcome | Promise<Outcome>
  canReceive?: (actor: string, key: string) => boolean
  now?: () => number
}
const stages = {
  pending: 'dispatched', accepted: 'delivered', opened: 'read', adopted: 'acknowledged',
  unknown: 'unknown', failed: 'failed',
} as const satisfies Record<ReceiptState, string>
const charge = { requests: 1, tokens: 0, childSlots: 0, derivations: 0, externalCost: 0 }

function view(row: Receipt) { return { key: row.key, state: stages[row.state] } }

export class ReceiptDispatch {
  readonly #rows = new Map<string, { receipt: Receipt, since: number, recipient?: string }>()
  readonly #now: () => number
  readonly ledger: ResourceLedger

  private constructor(private readonly options: DispatchOptions) {
    this.#now = options.now ?? Date.now
    this.ledger = options.ledger
  }
  /** One dedicated WAL per dispatcher. Charge recovered claims, including uncertain effects, once. */
  static async connect(options: DispatchOptions) {
    const dispatch = new ReceiptDispatch(options)
    for (const row of await options.wal.query(options.scope)) {
      dispatch.#charge(row)
      dispatch.#record(row)
    }
    return dispatch
  }

  #reserve(key: string, fingerprint: string) {
    const [, treeId, runId, actorId] = JSON.parse(key)
    try {
      const result = this.ledger.reserve({ scope: { treeId, runId, actorId }, operationId: key,
        payload: fingerprint, kind: 'external', upperBound: charge })
      if (!result.accepted) throw new Error('limit-exceeded')
      return result
    } catch (error) {
      if (error instanceof LedgerError) throw new Error(error.code)
      throw error
    }
  }
  #charge(row: Receipt) {
    const result = this.#reserve(row.key, row.fingerprint)
    if (result.record.state === 'reserved') this.ledger.settle(result.key, { outcome: 'success', usage: charge })
  }
  #record(receipt: Receipt) {
    const prior = this.#rows.get(receipt.key)
    const fact = receipt.effectId ? JSON.parse(receipt.effectId) : undefined
    const since = fact?.since ?? prior?.since ?? this.#now()
    this.#rows.set(receipt.key, { receipt, since, recipient: fact?.recipient })
    return view(receipt)
  }
  #operation(message: Handoff) {
    if (!message.recipient || !message.pointer || !['assignment', 'board'].includes(message.kind)) {
      throw new Error('invalid-handoff')
    }
    return { ...this.options.scope, actorId: message.actorId, requestId: message.operationId, batchIndex: 0 }
  }
  async send(input: Handoff, prepare?: () => void) {
    const message = Object.freeze(copyReceiptPayload(input) as Handoff)
    const operation = this.#operation(message)
    const key = operationKey(operation)
    const fingerprint = await payloadFingerprint(message)
    const reservation = this.#reserve(key, fingerprint)
    if (reservation.record.state === 'released') throw new Error('operation-closed')
    const claim = await this.options.wal.begin(operation, message).catch(error => {
      // No transport permit escaped. Never release a different writer's hold.
      if (!reservation.idempotent) this.ledger.release(reservation.key)
      throw error
    })
    const { receipt } = claim
    const current = this.#record(receipt)
    if (!claim.dispatch) {
      if (receipt.state === 'unknown') this.#charge(receipt)
      return current
    }
    // Re-read the reservation after the WAL fsync, before touching the task or transport.
    if (this.#reserve(key, fingerprint).record.state !== 'reserved') throw new Error('operation-closed')
    try {
      if (this.options.canReceive && this.options.canReceive(message.recipient, key) !== true) throw new Error('forbidden')
      assertSynchronousAdmission(prepare?.())
    } catch (error) {
      this.ledger.release(reservation.key)
      await this.#finish(receipt, message.recipient, 'failed')
      throw error
    }
    this.#charge(receipt)
    let result: Outcome
    try { result = await this.options.deliver(message) } catch { result = 'unknown' }
    return this.#finish(receipt, message.recipient, result)
  }
  async #finish(row: Receipt, recipient: string, outcome: Outcome) {
    const since = this.#rows.get(row.key)!.since
    const next = await this.options.wal.transition(row, outcome === 'delivered'
      ? { type: 'durable', effectId: canonicalMeshEventJson({ recipient, since }) }
      : outcome === 'failed' ? { type: 'not-applied' } : { type: 'lost' })
    return this.#record(next)
  }
  async #current(key: string) {
    const row = (await this.options.wal.query(this.options.scope)).find(row => row.key === key)
    if (!row) throw new Error('unavailable')
    return row
  }
  /** Only the trusted host can resolve ambiguity. This path never requests a new dispatch. */
  async reconcile(input: Handoff, outcome: Exclude<Outcome, 'unknown'>) {
    const message = copyReceiptPayload(input) as Handoff
    const row = await this.#current(operationKey(this.#operation(message)))
    if (row.fingerprint !== await payloadFingerprint(message)) throw new Error('operation-conflict')
    if (row.state !== 'unknown') throw new Error('invalid-transition')
    return this.#finish(row, message.recipient, outcome)
  }
  async mark(actor: string, key: string, state: 'read' | 'acknowledged') {
    const row = await this.#current(key)
    if (!actor || this.#rows.get(key)?.recipient !== actor || !['read', 'acknowledged'].includes(state) ||
      (this.options.canReceive && this.options.canReceive(actor, key) !== true)) throw new Error('forbidden')
    return this.#record(await this.options.wal.transition(row, { type: state === 'read' ? 'opened' : 'adopted' }))
  }
  pending() {
    return [...this.#rows.values()].filter(({ receipt }) => !['adopted', 'failed'].includes(receipt.state))
      .map(({ receipt, since }) => ({ key: receipt.key, since }))
  }
}
