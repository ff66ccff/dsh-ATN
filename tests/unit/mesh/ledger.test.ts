import assert from 'node:assert/strict'
import test from 'node:test'
import {
  LedgerError,
  ResourceLedger,
  type LedgerLimits,
  type LedgerOperationKind,
  type LedgerReservationRequest,
  type ResourceUsage,
} from '../../../src/mesh/ledger/index.ts'

const limits: LedgerLimits = {
  tokens: 100,
  requests: 10,
  derivations: 4,
  childSlots: 3,
  externalCost: 50,
}

const usage = (patch: Partial<ResourceUsage> = {}): ResourceUsage => ({
  tokens: 0,
  requests: 0,
  derivations: 0,
  childSlots: 0,
  externalCost: 0,
  ...patch,
})

function request(
  operationId: string,
  kind: LedgerOperationKind = 'model.request',
  patch: Partial<LedgerReservationRequest> = {},
): LedgerReservationRequest {
  return {
    scope: { treeId: 'tree-1', runId: 'run-1', actorId: 'actor-1' },
    operationId,
    kind,
    payload: { operationId },
    upperBound: usage({ tokens: 10, requests: 1 }),
    ...patch,
  }
}

function assertWithinLimits(ledger: ResourceLedger, expectedLimits: LedgerLimits = limits): void {
  const snapshot = ledger.snapshot()
  for (const dimension of Object.keys(expectedLimits) as Array<keyof LedgerLimits>) {
    assert.ok(snapshot.spent[dimension] + snapshot.held[dimension] <= expectedLimits[dimension], dimension)
  }
}

test('manual reserve, settle, release, and rejected admission preserve paid cost', () => {
  const ledger = new ResourceLedger({
    limits: { ...limits, tokens: 100, requests: 3 },
    priceBook: { 'model.request': { tokens: 0.1, requests: 2 } },
  })
  const first = request('model-1', 'model.request', {
    payload: { prompt: 'first' },
    upperBound: usage({ tokens: 60, requests: 1, externalCost: 30 }),
  })
  const title = request('title-1', 'model.title', {
    payload: { title: true },
    upperBound: usage({ tokens: 20, requests: 1, externalCost: 10 }),
  })
  assert.equal(ledger.reserve(first).accepted, true)
  assert.equal(ledger.reserve(title).accepted, true)

  const rejected = ledger.reserve(request('model-2', 'model.request', {
    upperBound: usage({ tokens: 30, requests: 1, externalCost: 20 }),
  }))
  assert.equal(rejected.accepted, false)
  assert.equal(rejected.reason, 'limit-exceeded')

  const settled = ledger.settle(first, { outcome: 'success', usage: usage({ tokens: 40, requests: 1, externalCost: 20 }) })
  assert.equal(settled.record.state, 'settled')
  assert.equal(settled.record.report.cost, 26)
  assert.equal(ledger.release(title, 'cancelled').record.state, 'released')

  const snapshot = ledger.snapshot()
  assert.deepEqual(snapshot.spent, usage({ tokens: 40, requests: 1, externalCost: 20 }))
  assert.deepEqual(snapshot.held, usage())
  assert.equal(snapshot.available.tokens, 60)
})

test('a concurrent reserve barrier never admits a sum above the hard limit', async () => {
  const ledger = new ResourceLedger({ limits: { ...limits, tokens: 10, requests: 10 } })
  let open!: () => void
  const barrier = new Promise<void>((resolve) => { open = resolve })
  const attempts = Array.from({ length: 20 }, (_, index) => (async () => {
    await barrier
    return ledger.reserve(request(`parallel-${index}`, 'tool', {
      upperBound: usage({ tokens: 3, requests: 1 }),
    }))
  })())
  await Promise.resolve()
  open()
  const results = await Promise.all(attempts)
  assert.equal(results.filter((result) => result.accepted).length, 3)
  assert.deepEqual(ledger.snapshot().held, usage({ tokens: 9, requests: 3 }))
  assertWithinLimits(ledger)
})

test('failed and cancelled operations release all held reservation', () => {
  const ledger = new ResourceLedger({ limits })
  const failed = request('failed', 'tool', { upperBound: usage({ tokens: 20, requests: 1 }) })
  const cancelled = request('cancelled', 'model.retry', { upperBound: usage({ tokens: 20, requests: 1 }) })
  ledger.reserve(failed)
  ledger.reserve(cancelled)
  ledger.settle(failed, { outcome: 'failed' })
  ledger.release(cancelled, 'cancelled')
  assert.deepEqual(ledger.snapshot().spent, usage())
  assert.deepEqual(ledger.snapshot().held, usage())
})

test('child slot reservations consume concurrency capacity and release without charge', () => {
  const childLimits = { ...limits, childSlots: 1 }
  const ledger = new ResourceLedger({ limits: childLimits })
  const slot = request('child-slot', 'child.slot', { upperBound: usage({ childSlots: 1 }) })
  assert.equal(ledger.reserve(slot).accepted, true)
  assert.equal(ledger.snapshot().held.childSlots, 1)
  const blocked = ledger.reserve(request('second-child-slot', 'child.slot', { upperBound: usage({ childSlots: 1 }) }))
  assert.equal(blocked.accepted, false)
  assert.equal(ledger.release(slot, 'child-finished').record.state, 'released')
  assert.deepEqual(ledger.snapshot().spent, usage())
  assert.deepEqual(ledger.snapshot().held, usage())
})

test('duplicate settlement and restart replay are idempotent', () => {
  const ledger = new ResourceLedger({ limits })
  const operation = request('replay', 'model.request', { upperBound: usage({ tokens: 20, requests: 1 }) })
  ledger.reserve(operation)
  const first = ledger.settle(operation, { outcome: 'success', usage: usage({ tokens: 7, requests: 1 }) })
  const duplicate = ledger.settle(operation, { outcome: 'success', usage: usage({ tokens: 7, requests: 1 }) })
  assert.equal(first.idempotent, false)
  assert.equal(duplicate.idempotent, true)
  assert.deepEqual(duplicate.record, first.record)

  const restarted = ResourceLedger.fromSnapshot(ledger.toSnapshot())
  const replayedReserve = restarted.reserve(operation)
  const replayedSettle = restarted.settle(operation, { outcome: 'success', usage: usage({ tokens: 7, requests: 1 }) })
  assert.equal(replayedReserve.idempotent, true)
  assert.equal(replayedSettle.idempotent, true)
  assert.deepEqual(restarted.snapshot().spent, usage({ tokens: 7, requests: 1 }))
})

test('unknown usage is charged at the reservation upper bound', () => {
  const ledger = new ResourceLedger({ limits })
  const operation = request('unknown', 'model.request', {
    upperBound: usage({ tokens: 18, requests: 1, externalCost: 6 }),
  })
  ledger.reserve(operation)
  const result = ledger.settle(operation, { outcome: 'unknown' })
  assert.equal(result.record.state, 'unknown')
  assert.deepEqual(result.record.usage, operation.upperBound)
  assert.deepEqual(ledger.snapshot().spent, operation.upperBound)
  assert.deepEqual(ledger.snapshot().held, usage())
})

test('same operation key with different payload is rejected', () => {
  const ledger = new ResourceLedger({ limits })
  const original = request('same-key', 'model.request', { payload: { prompt: 'one' } })
  ledger.reserve(original)
  assert.throws(
    () => ledger.reserve({ ...original, payload: { prompt: 'two' } }),
    (error: unknown) => error instanceof LedgerError && error.code === 'operation-conflict',
  )
})

test('successful zero usage is unreachable and missing price reports usage only', () => {
  const ledger = new ResourceLedger({ limits })
  const zero = request('zero-success', 'model.request', { upperBound: usage({ tokens: 5, requests: 1 }) })
  ledger.reserve(zero)
  assert.throws(
    () => ledger.settle(zero, { outcome: 'success', usage: usage() }),
    (error: unknown) => error instanceof LedgerError && error.code === 'zero-success-cost',
  )
  ledger.release(zero, 'cancelled')

  const unpriced = request('unpriced', 'model.title', { upperBound: usage({ tokens: 5, requests: 1 }) })
  ledger.reserve(unpriced)
  const result = ledger.settle(unpriced, { outcome: 'success', usage: usage({ tokens: 2, requests: 1 }) })
  assert.deepEqual(result.record.report.usage, usage({ tokens: 2, requests: 1 }))
  assert.equal(result.record.report.cost, null)
})

test('tree, run, and actor totals agree for parent and child operations', () => {
  const ledger = new ResourceLedger({ limits })
  const parent = request('parent', 'model.request', {
    scope: { treeId: 'tree-1', runId: 'run-parent', actorId: 'actor-parent' },
    upperBound: usage({ tokens: 9, requests: 1 }),
  })
  const child = request('child', 'model.request', {
    scope: { treeId: 'tree-1', runId: 'run-child', actorId: 'actor-child' },
    upperBound: usage({ tokens: 6, requests: 1, derivations: 1 }),
  })
  ledger.reserve(parent)
  ledger.reserve(child)
  ledger.settle(parent, { outcome: 'success', usage: usage({ tokens: 4, requests: 1 }) })
  ledger.settle(child, { outcome: 'success', usage: usage({ tokens: 3, requests: 1, derivations: 1 }) })

  const tree = ledger.totalsAt({ treeId: 'tree-1' })
  const parentRun = ledger.totalsAt({ treeId: 'tree-1', runId: 'run-parent' })
  const childRun = ledger.totalsAt({ treeId: 'tree-1', runId: 'run-child' })
  const parentActor = ledger.totalsAt({ treeId: 'tree-1', runId: 'run-parent', actorId: 'actor-parent' })
  const childActor = ledger.totalsAt({ treeId: 'tree-1', runId: 'run-child', actorId: 'actor-child' })
  assert.deepEqual(tree.spent, addUsage(parentRun.spent, childRun.spent))
  assert.deepEqual(parentRun.spent, parentActor.spent)
  assert.deepEqual(childRun.spent, childActor.spent)
})

test('deterministic random operations preserve hard limits and aggregate totals', () => {
  const randomLedger = new ResourceLedger({
    limits: { tokens: 120, requests: 40, derivations: 12, childSlots: 8, externalCost: 60 },
  })
  const active = new Map<string, LedgerReservationRequest>()
  let seed = 0x12345678
  const next = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 0x1_0000_0000
  }

  for (let index = 0; index < 500; index += 1) {
    const activeValues = [...active.values()]
    if (activeValues.length === 0 || next() < 0.62) {
      const operation = request(`random-${index}`, next() < 0.5 ? 'model.request' : 'tool', {
        scope: { treeId: 'tree-1', runId: `run-${index % 3}`, actorId: `actor-${index % 5}` },
        upperBound: usage({ tokens: Math.floor(next() * 5), requests: 1 }),
      })
      const result = randomLedger.reserve(operation)
      if (result.accepted) active.set(operation.operationId, operation)
    } else {
      const operation = activeValues[Math.floor(next() * activeValues.length)]!
      if (next() < 0.5) {
        randomLedger.release(operation, 'cancelled')
      } else {
        randomLedger.settle(operation, {
          outcome: next() < 0.2 ? 'unknown' : 'failed',
        })
      }
      active.delete(operation.operationId)
    }
    assertWithinLimits(randomLedger, { tokens: 120, requests: 40, derivations: 12, childSlots: 8, externalCost: 60 })
    const tree = randomLedger.totalsAt({ treeId: 'tree-1' })
    const runs = ['run-0', 'run-1', 'run-2'].map((runId) => randomLedger.totalsAt({ treeId: 'tree-1', runId }))
    assert.deepEqual(tree.spent, runs.reduce((total, current) => addUsage(total, current.spent), usage()))
  }
})

function addUsage(left: ResourceUsage, right: ResourceUsage): ResourceUsage {
  return {
    tokens: left.tokens + right.tokens,
    requests: left.requests + right.requests,
    derivations: left.derivations + right.derivations,
    childSlots: left.childSlots + right.childSlots,
    externalCost: left.externalCost + right.externalCost,
  }
}
