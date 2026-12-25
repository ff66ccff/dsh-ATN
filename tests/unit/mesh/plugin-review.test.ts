import assert from 'node:assert/strict'
import test from 'node:test'
import { measureTrace, meterContext, type Trace } from '../../../src/index.ts'
import { createCustodyGuard } from '../../../src/mesh/custody/guard.ts'
import { LedgerError, ResourceLedger, type LedgerReservationRequest } from '../../../src/mesh/ledger/index.ts'
import { ReceiptJournal } from '../../../src/mesh/receipts.ts'

const scope = { treeId: 'tree', runId: 'run', actorId: 'reader' }
const usage = (externalCost: number, tokens = 0) => ({ tokens, requests: 0, childSlots: 0, derivations: 0, externalCost })
function reservation(operationId: string, cost: number, tokens = 0): LedgerReservationRequest {
  return { scope, operationId, kind: tokens ? 'model.request' : 'external', payload: { operationId }, upperBound: usage(cost, tokens) }
}

for (const [first, second] of [[0.25, 0.5], [0.1, 0.2]]) {
  test('ledger restores its own checkpoint after releasing ' + first + ' and retaining ' + second, () => {
    const ledger = new ResourceLedger({ limits: usage(1) })
    const a = reservation('first', first)
    const b = reservation('second', second)
    assert.ok(ledger.reserve(a).accepted)
    assert.ok(ledger.reserve(b).accepted)
    ledger.release(a)
    const saved = ledger.toSnapshot()
    assert.equal(ledger.totalsAt(scope).held.externalCost, second)
    const restored = ResourceLedger.fromSnapshot(JSON.parse(JSON.stringify(saved)))
    assert.deepEqual(restored.snapshot(), saved)
    const settlement = { outcome: 'success', usage: usage(second) } as const
    assert.equal(restored.settle(b, settlement).record.report.cost, second)
    assert.equal(restored.settle(b, settlement).idempotent, true)
    assert.deepEqual(restored.snapshot().spent, usage(second))
  })
}

test('ledger never admits an extra unit at a full integer limit', () => {
  let ledger: ResourceLedger
  try {
    ledger = new ResourceLedger({ limits: usage(0, 2 ** 53) })
  } catch (error) {
    // Rejecting a limit outside the exact integer domain is also valid.
    assert.ok(error instanceof LedgerError && error.code === 'invalid-input')
    return
  }
  assert.ok(ledger.reserve(reservation('bulk', 0, Number.MAX_SAFE_INTEGER)).accepted)
  assert.ok(ledger.reserve(reservation('last', 0, 1)).accepted)
  assert.equal(ledger.snapshot().available.tokens, 0)
  assert.equal(ledger.reserve(reservation('extra', 0, 1)).accepted, false)
})

const guard = createCustodyGuard({ maxBytes: 4096, current: () => true, owns: () => true })

for (const shared of [false, true]) {
  test('ordinary aggregate provider errors retain their identity, shared cause = ' + shared, async () => {
    const cause = new Error('offline')
    const failure = new AggregateError([shared ? cause : new Error('offline')], 'provider unavailable', { cause })
    async function* source() {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      throw failure
    }
    let writes = 0
    const result = await guard.stream(source(), () => { writes++ }).catch((error: unknown) => error)
    assert.equal(writes, 0)
    assert.equal(result, failure)
  })
}

test('root meter exports count UTF-8 payloads once per sequence across a JSON round trip', () => {
  const first = { seq: 1, actor: 'A', op: 'read', kind: 'read', ref: 'note@1', text: '蓝🙂', granted: true } as const
  const input: Trace = { run: 'run', count: 2, events: [{ ...first, seq: 2 }, first, { ...first }] }
  const report = measureTrace(JSON.parse(JSON.stringify(input)))
  assert.deepEqual(report, meterContext(input))
  assert.deepEqual(report.readSeqs, [1, 2])
  assert.equal(report.total.readBytes, 14)
  assert.equal(report.byActorOp.A.read.repeatReadBytes, 7)
})

test('two distinct reader and reference pairs are first reads, including compound labels', () => {
  const read = { op: 'read', kind: 'read', text: '蓝', granted: true }
  const report = meterContext({ run: 'run', count: 2, events: [
    { ...read, seq: 1, actor: 'A', ref: 'B\u0000C' },
    { ...read, seq: 2, actor: 'A\u0000B', ref: 'C' },
  ] })
  assert.equal(report.total.reads, 2)
  assert.equal(report.total.repeatReads, 0)
  assert.equal(report.byActor['A\u0000B'].repeatReadBytes, 0)
})

test('accepted wait totals remain finite and numeric in JSON', () => {
  const events = [1, 2].map(seq => ({ seq, actor: 'A', op: 'pause', kind: 'wait', ms: Number.MAX_VALUE }))
  let report
  try {
    report = meterContext({ run: 'run', count: events.length, events })
  } catch (error) {
    assert.ok(error instanceof Error && error.message === 'invalid trace')
    return
  }
  const decoded = JSON.parse(JSON.stringify(report))
  assert.ok(Number.isFinite(report.total.waitMs), 'waitMs ' + report.total.waitMs + ' serialized as ' + decoded.total.waitMs)
  assert.equal(decoded.total.waitMs, report.total.waitMs)
})

const allow = () => true
const op = { workspaceId: '项目🙂', rootId: 'tree', runId: 'run', actorId: 'reader', requestId: 'send', batchIndex: 0 }
const payload = { text: '进度', to: 'peer' }

test('receipt checkpoints taken on either side of confirmation preserve their own prefix', async () => {
  const journal = new ReceiptJournal(allow)
  const { receipt, dispatch } = await journal.begin(op, payload)
  assert.equal(dispatch, true)
  const pending = journal.snapshot()
  const accepted = journal.transition(receipt, { type: 'durable', effectId: 'delivery' })
  const confirmed = journal.snapshot()
  const earlier = await ReceiptJournal.restore(await pending, allow)
  const later = await ReceiptJournal.restore(await confirmed, allow)
  assert.deepEqual(await earlier.begin(op, payload), { dispatch: false, receipt: { ...receipt, state: 'unknown' } })
  assert.deepEqual(await later.begin(op, payload), { dispatch: false, receipt: accepted })
  const recovered = await earlier.snapshot()
  const again = await ReceiptJournal.restore(recovered, allow)
  assert.equal(await again.snapshot(), recovered)
  assert.equal((await again.begin(op, payload)).dispatch, false)
  const bytes = Buffer.from(await confirmed)
  const emoji = bytes.indexOf('🙂')
  assert.ok(emoji > 0)
  await assert.rejects(ReceiptJournal.restore(bytes.subarray(0, emoji + 2).toString('utf8'), allow), /invalid-snapshot/)
})

test('concurrent receipt submissions with distinct revisions retain the winning payload after restore', async () => {
  const journal = new ReceiptJournal(allow)
  const versions = [payload, { ...payload, text: '更新' }]
  const outcomes = await Promise.allSettled(versions.map(value => journal.begin(op, value)))
  const winners = outcomes.flatMap((result, index) => result.status === 'fulfilled' && result.value.dispatch ? [index] : [])
  assert.equal(winners.length, 1)
  const loser = outcomes[1 - winners[0]]
  assert.ok(loser.status === 'rejected')
  assert.equal(loser.reason.message, 'operation-conflict')
  const restored = await ReceiptJournal.restore(await journal.snapshot(), allow)
  assert.equal((await restored.begin(op, versions[winners[0]])).dispatch, false)
  await assert.rejects(restored.begin(op, versions[1 - winners[0]]), /operation-conflict/)
})
