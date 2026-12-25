// Red control: drive the existing resource ledger through its public reserve,
// settle and snapshot API. The ledger owns the actual replay and state decisions.
import { ResourceLedger, type LedgerReservationRecord } from '../../../src/mesh/ledger/index.ts'

export interface Operation {
  workspaceId: string
  rootId: string
  runId: string
  actorId: string
  requestId: string
  batchIndex: number
}

export type ReceiptState = 'pending' | 'unknown' | 'accepted' | 'opened' | 'adopted' | 'failed'
export type ReceiptEvent =
  | { type: 'lost', effectId?: string } | { type: 'durable', effectId: string }
  | { type: 'not-applied' } | { type: 'opened' } | { type: 'adopted' }
type Receipt = { key: string, state: ReceiptState, fingerprint: string, effectId?: string }
type Policy = (operation: Operation) => boolean

const unit = { tokens: 0, requests: 1, derivations: 0, childSlots: 0, externalCost: 0 }
function row(record: LedgerReservationRecord): Receipt {
  const state = record.state === 'reserved' ? 'pending' : record.state === 'settled' ? 'accepted' : record.state
  return { key: record.key, state: state as ReceiptState, fingerprint: record.identity }
}

export class ReceiptJournal {
  private ledger = new ResourceLedger({ limits: { ...unit, requests: 10000 } })
  private allow: Policy

  constructor(allow: Policy) { this.allow = allow }

  async begin(op: Operation, payload: unknown) {
    if (!this.allow(op)) throw new Error('unavailable')
    const { workspaceId, rootId, runId, actorId, requestId, batchIndex } = op
    const result = this.ledger.reserve({
      scope: { treeId: JSON.stringify([workspaceId, rootId]), runId, actorId },
      operationId: JSON.stringify([requestId, batchIndex]), payload, kind: 'tool', upperBound: unit,
    })
    if (!result.accepted) throw new Error(result.reason)
    return { dispatch: !result.idempotent, receipt: row(result.record) }
  }

  transition(receipt: Receipt, event: ReceiptEvent) {
    const outcome = event.type === 'lost' ? 'unknown' : event.type === 'not-applied' ? 'failed' : 'success'
    return row(this.ledger.settle(receipt.key, { outcome, usage: outcome === 'success' ? unit : undefined }).record)
  }

  query(filter: Partial<Operation>) {
    return this.ledger.snapshot().reservations.filter(({ scope, operationId }) => {
      const [workspaceId, rootId] = JSON.parse(scope.treeId)
      const [requestId, batchIndex] = JSON.parse(operationId)
      const op = { workspaceId, rootId, runId: scope.runId, actorId: scope.actorId, requestId, batchIndex }
      return Object.entries(filter).every(([k, v]) => op[k as keyof Operation] === v) && this.allow(op)
    }).map(row)
  }

  async snapshot() { return JSON.stringify(this.ledger.snapshot()) }

  static async restore(data: string, allow: Policy) {
    const journal = new ReceiptJournal(allow)
    journal.ledger = ResourceLedger.fromSnapshot(JSON.parse(data))
    return journal
  }
}
