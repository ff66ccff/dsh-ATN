/**
 * VAF budget ledger tests: hard cap, warning line, conservative unknown
 * occupancy, incremental mission aggregates, and priced provider settlement.
 *
 * @module dsh-atn/tests/unit/vaf/budget
 */

import { strict as assert } from 'node:assert'
import test from 'node:test'
import {
  BudgetStore,
  HARD_CAP_USD,
  WARNING_USD,
  budgetKey,
} from '../../../src/vaf/budget.ts'
import {
  StaticPriceBook,
  resolveUsageCost,
} from '../../../src/vaf/price-book.ts'
import {
  VafError,
  commandId,
  emptySnapshot,
  eventId,
  missionId,
  principalId,
  type BudgetReservation,
  type MissionId,
  type VafCommand,
} from '../../../src/vaf/protocol.ts'
import { InMemoryJournal } from '../../../src/vaf/journal.ts'
import { hashEvent } from '../../../src/vaf/projection.ts'

const missionA = missionId('mission-a')
const missionB = missionId('mission-b')
const keyFor = (mission: MissionId, reservation: string): string => budgetKey(mission, reservation)

function hasCode(code: string): (error: unknown) => boolean {
  return (error: unknown) => error instanceof VafError && error.code === code
}

test('snapshot starts with the full $30 budget and no alert', () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 30 } })

  assert.equal(HARD_CAP_USD, 30)
  assert.equal(WARNING_USD, 24)
  assert.deepEqual(store.snapshot(missionA), {
    missionId: missionA,
    total: 30,
    reserved: 0,
    settled: 0,
    unknown: 0,
    available: 30,
  })
  assert.equal(store.warning, false)
  assert.equal(store.hardStopped, false)
})

test('reserve is idempotent, increments only reserved, and rejects excess without mutation', async () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 30 } })
  const key = keyFor(missionA, 'reserve-1')

  assert.equal(await store.reserve(key, 12), true)
  assert.equal(await store.reserve(key, 12), true)
  assert.deepEqual(store.snapshot(missionA), {
    missionId: missionA,
    total: 30,
    reserved: 12,
    settled: 0,
    unknown: 0,
    available: 18,
  })

  assert.equal(await store.reserve(keyFor(missionA, 'too-large'), 18.01), false)
  assert.equal(store.snapshot(missionA).reserved, 12)
  assert.equal(store.snapshot(missionA).available, 18)

  await assert.rejects(store.reserve(key, 13), hasCode('idempotency-conflict'))
  assert.equal(store.snapshot(missionA).reserved, 12)
})

test('settle moves the estimate to known actual cost and releases unused reserve', async () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 30 } })
  const key = keyFor(missionA, 'settle-1')
  await store.reserve(key, 10)

  await store.settle(key, 3.5, { amount: 3.5, inputTokens: 100 })
  assert.deepEqual(store.snapshot(missionA), {
    missionId: missionA,
    total: 30,
    reserved: 0,
    settled: 3.5,
    unknown: 0,
    available: 26.5,
  })

  await store.settle(key, 3.5, { amount: 3.5, inputTokens: 100 })
  assert.equal(store.snapshot(missionA).settled, 3.5)
  await assert.rejects(store.settle(key, 4, { amount: 4 }), hasCode('idempotency-conflict'))
})

test('provider amount can supply the actual cost when actualUsd is omitted', async () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 30 } })
  const key = keyFor(missionA, 'amount-usage')
  await store.reserve(key, 5)

  await store.settle(key, undefined, { amount: 2 })
  assert.equal(store.snapshot(missionA).settled, 2)
  assert.equal(store.snapshot(missionA).reserved, 0)
  assert.equal(store.snapshot(missionA).available, 28)
})

test('a known zero settlement is zero, not unknown', async () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 30 } })
  const key = keyFor(missionA, 'free-call')
  await store.reserve(key, 4)

  await store.settle(key, 0, { amount: 0 })
  assert.deepEqual(store.snapshot(missionA), {
    missionId: missionA,
    total: 30,
    reserved: 0,
    settled: 0,
    unknown: 0,
    available: 30,
  })
})

test('missing actual cost becomes unknown and conservatively holds the whole estimate', async () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 30 } })
  const key = keyFor(missionA, 'unknown-1')
  await store.reserve(key, 7)

  await store.settle(key, undefined, { inputTokens: 1_000 })
  assert.deepEqual(store.snapshot(missionA), {
    missionId: missionA,
    total: 30,
    reserved: 0,
    settled: 0,
    unknown: 7,
    available: 23,
  })

  await assert.rejects(store.release(key), hasCode('invalid-transition'))
  assert.equal(store.snapshot(missionA).unknown, 7)
  assert.equal(store.snapshot(missionA).available, 23)
})

test('release frees only a live reservation', async () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 30 } })
  const key = keyFor(missionA, 'release-1')
  await store.reserve(key, 9)

  await store.release(key)
  await store.release(key)
  assert.deepEqual(store.snapshot(missionA), {
    missionId: missionA,
    total: 30,
    reserved: 0,
    settled: 0,
    unknown: 0,
    available: 30,
  })
  await assert.rejects(store.settle(key, 1, { amount: 1 }), hasCode('invalid-transition'))
})

test('$24 warns and reaching $30 latches the hard stop for new calls', async () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 30 } })
  const warningKey = keyFor(missionA, 'warning')
  const capKey = keyFor(missionA, 'cap')

  assert.equal(await store.reserve(warningKey, 24), true)
  assert.equal(store.warning, true)
  assert.equal(store.hardStopped, false)

  assert.equal(await store.reserve(capKey, 6), true)
  assert.equal(store.hardStopped, true)
  assert.equal(await store.reserve(keyFor(missionA, 'after-cap'), 0), false)

  await store.settle(capKey, 5, { amount: 5 })
  assert.equal(store.snapshot(missionA).available, 1)
  assert.equal(store.hardStopped, true, 'hard stop remains latched after later settlement')
})

test('the hard cap is global while mission totals remain independent', async () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 12, [missionB]: 20 } })
  const a = keyFor(missionA, 'a')
  const b = keyFor(missionB, 'b')

  assert.equal(await store.reserve(a, 10), true)
  assert.equal(await store.reserve(b, 14), true)
  assert.equal(store.warning, true)
  assert.equal(await store.reserve(keyFor(missionB, 'b-2'), 6), true)
  assert.equal(store.hardStopped, true)

  assert.deepEqual(store.snapshot(missionA), {
    missionId: missionA,
    total: 12,
    reserved: 10,
    settled: 0,
    unknown: 0,
    available: 2,
  })
  assert.deepEqual(store.snapshot(missionB), {
    missionId: missionB,
    total: 20,
    reserved: 20,
    settled: 0,
    unknown: 0,
    available: 0,
  })
})

test('a lower mission budget fails closed before the global cap', async () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 10 } })

  assert.equal(await store.reserve(keyFor(missionA, 'all'), 10), true)
  assert.equal(await store.reserve(keyFor(missionA, 'extra'), 0.01), false)
  assert.equal(store.hardStopped, false)
  assert.equal(store.snapshot(missionA).available, 0)
})

test('incremental aggregates stay correct across repeated mixed transitions', async () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 30, [missionB]: 30 } })

  for (let index = 0; index < 1_000; index += 1) {
    const mission = index % 2 === 0 ? missionA : missionB
    const key = keyFor(mission, `call-${index}`)
    assert.equal(await store.reserve(key, 1), true)
    if (index % 2 === 0) await store.settle(key, 0, { amount: 0 })
    else await store.release(key)
  }

  const unknownKey = keyFor(missionA, 'unknown-final')
  const settledKey = keyFor(missionB, 'settled-final')
  assert.equal(await store.reserve(unknownKey, 7), true)
  assert.equal(await store.reserve(settledKey, 4), true)
  await store.settle(unknownKey, undefined, {})
  await store.settle(settledKey, 3, { amount: 3 })

  assert.deepEqual(store.snapshot(missionA), {
    missionId: missionA,
    total: 30,
    reserved: 0,
    settled: 0,
    unknown: 7,
    available: 23,
  })
  assert.deepEqual(store.snapshot(missionB), {
    missionId: missionB,
    total: 30,
    reserved: 0,
    settled: 3,
    unknown: 0,
    available: 27,
  })
})

test('invalid input and transitions leave accounting unchanged', async () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 30 } })
  const before = store.snapshot(missionA)

  await assert.rejects(store.reserve(keyFor(missionA, 'negative'), -1), hasCode('invalid-request'))
  await assert.rejects(store.reserve(keyFor(missionA, 'nan'), Number.NaN), hasCode('invalid-request'))
  await assert.rejects(store.settle(keyFor(missionA, 'missing'), 1, { amount: 1 }), hasCode('unknown-resource'))
  await assert.rejects(store.release(keyFor(missionA, 'missing')), hasCode('unknown-resource'))
  assert.deepEqual(store.snapshot(missionA), before)

  const key = keyFor(missionA, 'transition')
  await store.reserve(key, 2)
  await store.release(key)
  await assert.rejects(store.reserve(key, 2), hasCode('invalid-transition'))
  await assert.rejects(store.settle(key, 1, { amount: 1 }), hasCode('invalid-transition'))
  assert.equal(store.snapshot(missionA).available, 30)
})

test('snapshot returns a detached view', () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 30 } })
  const view = store.snapshot(missionA) as unknown as { available: number }
  view.available = -999

  assert.equal(store.snapshot(missionA).available, 30)
})

test('verified provider usage settles by price while a missing price stays unknown', async () => {
  const usage = {
    inputTokens: 1_000_000,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  }
  const priceBook = new StaticPriceBook([{
    provider: 'provider',
    model: 'model',
    inputUsdPerMillionTokens: 2,
    outputUsdPerMillionTokens: 4,
    cacheReadUsdPerMillionTokens: 0.5,
    cacheWriteUsdPerMillionTokens: 1,
  }])
  const priced = await resolveUsageCost(priceBook, 'provider', 'model', usage)
  assert.equal(priced, 2)

  const store = new BudgetStore({ missionBudgets: { [missionA]: 30 } })
  const knownKey = keyFor(missionA, 'priced')
  await store.reserve(knownKey, 3)
  await store.settle(knownKey, priced, usage)
  assert.equal(store.snapshot(missionA).settled, 2)

  const missingPrice = await resolveUsageCost(new StaticPriceBook(), 'provider', 'model', usage)
  assert.equal(missingPrice, undefined)
  const unknownKey = keyFor(missionA, 'missing-price')
  await store.reserve(unknownKey, 3)
  await store.settle(unknownKey, missingPrice, usage)
  assert.equal(store.snapshot(missionA).unknown, 3)
  assert.equal(store.snapshot(missionA).settled, 2)
  assert.equal(store.snapshot(missionA).available, 25)
})

test('settlement above the hard cap fails closed without changing aggregates', async () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 30 } })
  const key = keyFor(missionA, 'over-cap')
  await store.reserve(key, 1)
  const before = store.snapshot(missionA)

  await assert.rejects(store.settle(key, 31, { amount: 31 }), hasCode('budget-hard-stop'))
  assert.deepEqual(store.snapshot(missionA), before)
  assert.equal(store.hardStopped, true)
})

test('unsafe settlement amounts fail closed without changing aggregates', async () => {
  for (const actual of [Number.MAX_VALUE, Number.POSITIVE_INFINITY, Number.NaN]) {
    const store = new BudgetStore({ missionBudgets: { [missionA]: 30 } })
    const key = keyFor(missionA, 'unsafe')
    await store.reserve(key, 1)
    const before = store.snapshot(missionA)

    await assert.rejects(store.settle(key, actual, { amount: actual }), hasCode('budget-hard-stop'))
    assert.deepEqual(store.snapshot(missionA), before)
    assert.equal(store.hardStopped, true)
  }
})

test('concurrent reservations cannot exceed the global hard cap', async () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 30 } })
  const results = await Promise.all(Array.from({ length: 31 }, (_, index) => (
    store.reserve(keyFor(missionA, `concurrent-${index}`), 1)
  )))

  assert.equal(results.filter(Boolean).length, 30)
  assert.equal(store.snapshot(missionA).reserved, 30)
  assert.equal(store.hardStopped, true)
})

test('concurrent over-cap settlements leave the ledger unchanged', async () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 30 } })
  const first = keyFor(missionA, 'concurrent-settle-a')
  const second = keyFor(missionA, 'concurrent-settle-b')
  await store.reserve(first, 1)
  await store.reserve(second, 1)
  const before = store.snapshot(missionA)

  const results = await Promise.allSettled([
    store.settle(first, 31, { amount: 31 }),
    store.settle(second, 31, { amount: 31 }),
  ])
  assert.equal(results.every((result) => result.status === 'rejected'), true)
  assert.deepEqual(store.snapshot(missionA), before)
  assert.equal(store.hardStopped, true)
})

test('serialize and hydrate restore reservations, aggregates, and hard stop', async () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 30, [missionB]: 20 } })
  await store.reserve(keyFor(missionA, 'persist-a'), 24)
  await store.reserve(keyFor(missionA, 'persist-b'), 6)
  await store.settle(keyFor(missionA, 'persist-b'), 5, { amount: 5 })

  const restored = BudgetStore.hydrate(store.serialize())
  assert.deepEqual(restored.snapshot(missionA), store.snapshot(missionA))
  assert.deepEqual(restored.snapshot(missionB), store.snapshot(missionB))
  assert.equal(restored.warning, store.warning)
  assert.equal(restored.hardStopped, true)
  assert.equal(await restored.reserve(keyFor(missionA, 'after-restore'), 0), false)
})

test('hydrate ORs the recovery hardStopped input with the persisted latch', async () => {
  const open = new BudgetStore({ missionBudgets: { [missionA]: 30 } })
  await open.reserve(keyFor(missionA, 'open'), 1)
  const recovered = BudgetStore.hydrate(open.serialize(), { hardStopped: true })
  assert.equal(recovered.hardStopped, true)
  assert.equal(await recovered.reserve(keyFor(missionA, 'blocked'), 1), false)

  const stopped = new BudgetStore({ missionBudgets: { [missionA]: 30 } })
  assert.equal(await stopped.reserve(keyFor(missionA, 'full'), 30), true)
  const restored = BudgetStore.hydrate(stopped.serialize(), { hardStopped: false })
  assert.equal(restored.hardStopped, true)
  assert.equal(await restored.reserve(keyFor(missionA, 'still-blocked'), 0), false)
})

test('serialize and hydrate preserve unknown occupancy and known actuals', async () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 30 } })
  await store.reserve(keyFor(missionA, 'persist-known'), 5)
  await store.settle(keyFor(missionA, 'persist-known'), 2, { amount: 2 })
  await store.reserve(keyFor(missionA, 'persist-unknown'), 7)
  await store.settle(keyFor(missionA, 'persist-unknown'), undefined, { inputTokens: 10 })

  const restored = BudgetStore.hydrate(store.serialize())
  assert.deepEqual(restored.snapshot(missionA), store.snapshot(missionA))
  assert.equal(restored.snapshot(missionA).settled, 2)
  assert.equal(restored.snapshot(missionA).unknown, 7)
})

test('replay rebuilds budget state from journal events with fail-closed settlement semantics', async () => {
  const journal = new InMemoryJournal()
  const actor = principalId('host')
  const append = async (command: VafCommand) => journal.append(command, actor)

  await append({
    type: 'principal.register',
    id: commandId('principal'),
    at: 1,
    principal: { id: actor, kind: 'service', displayName: 'Host', epoch: 0 },
  })
  await append({
    type: 'mission.create',
    id: commandId('mission'),
    at: 2,
    missionId: missionA,
    objective: 'Replay budget',
    successCriteria: 'Exact aggregates',
    constraints: 'No paid calls',
    budget: 30,
    deadlineAt: 1_000,
    contracts: [],
  })

  const knownReserve = await append({
    type: 'budget.reserve',
    id: commandId('reserve-known'),
    at: 3,
    missionId: missionA,
    amount: 5,
  })
  await append({
    type: 'budget.settle',
    id: commandId('settle-known'),
    at: 4,
    reservationId: `reservation-${knownReserve.id}`,
    outcome: 'completed',
    usage: { amount: 3 },
  })

  const unknownReserve = await append({
    type: 'budget.reserve',
    id: commandId('reserve-unknown'),
    at: 5,
    missionId: missionA,
    amount: 7,
  })
  await append({
    type: 'budget.settle',
    id: commandId('settle-unknown-outcome'),
    at: 6,
    reservationId: `reservation-${unknownReserve.id}`,
    outcome: 'unknown',
    usage: { amount: 2 },
  })

  const missingAmountReserve = await append({
    type: 'budget.reserve',
    id: commandId('reserve-missing-amount'),
    at: 7,
    missionId: missionA,
    amount: 4,
  })
  await append({
    type: 'budget.settle',
    id: commandId('settle-missing-amount'),
    at: 8,
    reservationId: `reservation-${missingAmountReserve.id}`,
    outcome: 'failed',
    usage: { inputTokens: 100 },
  })

  const store = new BudgetStore()
  store.replay(journal.events())
  assert.deepEqual(store.snapshot(missionA), {
    missionId: missionA,
    total: 30,
    reserved: 0,
    settled: 3,
    unknown: 11,
    available: 16,
  })
})

test('hydrate rejects malformed persisted state', () => {
  assert.throws(() => BudgetStore.hydrate('{not-json'), hasCode('invalid-request'))
  assert.throws(() => BudgetStore.hydrate(JSON.stringify({ version: 1 })), hasCode('invalid-request'))
})

test('reserveEstimated uses verified route prices and fails closed on missing prices', async () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 30 } })
  const priceBook = new StaticPriceBook([{
    provider: 'provider',
    model: 'model',
    inputUsdPerMillionTokens: 1,
    outputUsdPerMillionTokens: 2,
    cacheReadUsdPerMillionTokens: 0.5,
    cacheWriteUsdPerMillionTokens: 0.25,
  }])
  const estimate = {
    inputTokens: 1_000_000,
    cacheReadTokens: 2_000_000,
    cacheWriteTokens: 4_000_000,
    maxOutputTokens: 500_000,
  }

  assert.equal(await store.reserveEstimated(keyFor(missionA, 'estimated'), priceBook, 'provider', 'model', estimate), true)
  assert.equal(store.snapshot(missionA).reserved, 4)

  await assert.rejects(
    store.reserveEstimated(keyFor(missionA, 'missing-price'), new StaticPriceBook(), 'provider', 'model', estimate),
    hasCode('usage-unknown'),
  )
  assert.equal(store.snapshot(missionA).reserved, 4)
})

test('replay restores a latched hard stop after settlement lowers current spend', async () => {
  const journal = new InMemoryJournal()
  const actor = principalId('host')
  const append = async (command: VafCommand) => journal.append(command, actor)
  await append({
    type: 'principal.register',
    id: commandId('principal'),
    at: 1,
    principal: { id: actor, kind: 'service', displayName: 'Host', epoch: 0 },
  })
  await append({
    type: 'mission.create',
    id: commandId('mission'),
    at: 2,
    missionId: missionA,
    objective: 'Replay hard stop',
    successCriteria: 'Closed remains closed',
    constraints: 'No paid calls',
    budget: 30,
    deadlineAt: 1_000,
    contracts: [],
  })
  const reservation = await append({
    type: 'budget.reserve',
    id: commandId('reserve-cap'),
    at: 3,
    missionId: missionA,
    amount: 30,
  })
  await append({
    type: 'budget.settle',
    id: commandId('settle-cap'),
    at: 4,
    reservationId: `reservation-${reservation.id}`,
    outcome: 'completed',
    usage: { amount: 5 },
  })

  const store = new BudgetStore()
  store.replay(journal.events())
  assert.equal(store.snapshot(missionA).settled, 5)
  assert.equal(store.hardStopped, true)
  assert.equal(await store.reserve(keyFor(missionA, 'after-replay'), 1), false)
})

test('fromSnapshot maps settledUsd before usage.amount and preserves the latch option', () => {
  const reservation = {
    id: 'projected',
    missionId: missionA,
    amount: 5,
    state: 'settled',
    usage: { amount: 3 },
    settledUsd: 2,
    createdAt: 1,
    settledAt: 2,
  } satisfies BudgetReservation
  const snapshot = {
    ...emptySnapshot(),
    missions: {
      [missionA]: {
        id: missionA,
        objective: 'Projection recovery',
        successCriteria: 'Exact actual',
        constraints: 'No paid calls',
        budget: 30,
        deadlineAt: 1_000,
        status: 'executing' as const,
        contractIds: [],
        createdAt: 1,
      },
    },
    budget: { projected: reservation },
  }

  const store = BudgetStore.fromSnapshot(snapshot, { hardStopped: true })
  assert.equal(store.snapshot(missionA).settled, 2)
  assert.equal(store.hardStopped, true)
})

test('fromSnapshot treats a settled projection without actual amount as unknown', () => {
  const reservation: BudgetReservation = {
    id: 'missing-actual',
    missionId: missionA,
    amount: 4,
    state: 'settled',
    usage: { inputTokens: 100 },
    createdAt: 1,
    settledAt: 2,
  }
  const snapshot = {
    ...emptySnapshot(),
    missions: {
      [missionA]: {
        id: missionA,
        objective: 'Projection recovery',
        successCriteria: 'Unknown stays occupied',
        constraints: 'No paid calls',
        budget: 30,
        deadlineAt: 1_000,
        status: 'executing' as const,
        contractIds: [],
        createdAt: 1,
      },
    },
    budget: { missing: reservation },
  }

  const store = BudgetStore.fromSnapshot(snapshot)
  assert.equal(store.snapshot(missionA).settled, 0)
  assert.equal(store.snapshot(missionA).unknown, 4)
  assert.equal(store.snapshot(missionA).available, 26)
})

test('reservation ids are globally unique and the ledger remains hydratable', async () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 30, [missionB]: 30 } })
  assert.equal(await store.reserve(keyFor(missionA, 'shared-id'), 1), true)

  await assert.rejects(
    store.reserve(keyFor(missionB, 'shared-id'), 1),
    hasCode('idempotency-conflict'),
  )
  assert.equal(store.snapshot(missionB).reserved, 0)
  const restored = BudgetStore.hydrate(store.serialize())
  assert.equal(restored.snapshot(missionA).reserved, 1)
  assert.equal(restored.snapshot(missionB).reserved, 0)
})

test('a failed settlement latch survives hydrate and replay recovery input', async () => {
  const journal = new InMemoryJournal()
  const actor = principalId('host')
  await journal.append({
    type: 'principal.register',
    id: commandId('principal'),
    at: 1,
    principal: { id: actor, kind: 'service', displayName: 'Host', epoch: 0 },
  }, actor)
  await journal.append({
    type: 'mission.create',
    id: commandId('mission'),
    at: 2,
    missionId: missionA,
    objective: 'Recover failed settlement latch',
    successCriteria: 'Closed remains closed',
    constraints: 'No paid calls',
    budget: 30,
    deadlineAt: 1_000,
    contracts: [],
  }, actor)
  const reservation = await journal.append({
    type: 'budget.reserve',
    id: commandId('reserve'),
    at: 3,
    missionId: missionA,
    amount: 1,
  }, actor)
  const key = keyFor(missionA, `reservation-${reservation.id}`)

  const live = new BudgetStore()
  live.replay(journal.events())
  await assert.rejects(live.settle(key, 31, { amount: 31 }), hasCode('budget-hard-stop'))
  assert.equal(live.hardStopped, true)

  const hydrated = BudgetStore.hydrate(live.serialize())
  assert.equal(hydrated.hardStopped, true)
  assert.equal(await hydrated.reserve(keyFor(missionA, 'after-hydrate'), 1), false)

  const replayed = new BudgetStore()
  replayed.replay(journal.events(), { hardStopped: live.hardStopped })
  assert.equal(replayed.hardStopped, true)
  assert.equal(await replayed.reserve(keyFor(missionA, 'after-replay'), 1), false)
})

test('normalized sub-micro settlement retries remain idempotent', async () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 30 } })
  const key = keyFor(missionA, 'micro-retry')
  assert.equal(await store.reserve(key, 0.0000004), true)
  await store.settle(key, 0.0000004, { amount: 0.0000004, inputTokens: 1 })
  const before = store.serialize()
  await store.settle(key, 0.0000004, { amount: 0.0000004, inputTokens: 1 })
  assert.equal(store.serialize(), before)
  assert.equal(store.snapshot(missionA).settled, 0.000001)
})

test('same-cost settlements with different usage conflict without replacing usage or settledAt', async () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 30 } })
  const known = keyFor(missionA, 'same-cost-known')
  const unknown = keyFor(missionA, 'same-cost-unknown')
  assert.equal(await store.reserve(known, 1), true)
  assert.equal(await store.reserve(unknown, 1), true)
  await store.settle(known, 0.25, { amount: 0.25, inputTokens: 10 })
  await store.settle(unknown, undefined, { inputTokens: 10 })
  const before = store.serialize()
  const settledRecords = (JSON.parse(before) as { reservations: { key: string; settledAt?: number }[] }).reservations
  const knownSettledAt = settledRecords.find(item => item.key === known)
  const unknownSettledAt = settledRecords.find(item => item.key === unknown)
  const snapshotBefore = store.snapshot(missionA)

  await assert.rejects(store.settle(known, 0.25, { amount: 0.25, inputTokens: 11 }), hasCode('idempotency-conflict'))
  await assert.rejects(store.settle(unknown, undefined, { inputTokens: 11 }), hasCode('idempotency-conflict'))
  await store.settle(known, 0.25, { amount: 0.25, inputTokens: 10 })
  await store.settle(unknown, undefined, { inputTokens: 10 })
  assert.equal(store.serialize(), before)
  assert.deepEqual(store.snapshot(missionA), snapshotBefore)
  const restored = BudgetStore.hydrate(store.serialize())
  const restoredRecords = (JSON.parse(restored.serialize()) as { reservations: { key: string; settledAt?: number }[] }).reservations
  assert.equal(restoredRecords.find(item => item.key === known)?.settledAt, knownSettledAt?.settledAt)
  assert.equal(restoredRecords.find(item => item.key === unknown)?.settledAt, unknownSettledAt?.settledAt)
})

test('same-cost same-usage settlements with different outcomes conflict without mutation', async () => {
  const store = new BudgetStore({ missionBudgets: { [missionA]: 30 } })
  const known = keyFor(missionA, 'same-result-known')
  const missing = keyFor(missionA, 'same-result-missing')
  assert.equal(await store.reserve(known, 1), true)
  assert.equal(await store.reserve(missing, 1), true)
  await store.settle(known, 0.25, { amount: 0.25, inputTokens: 10 }, 'completed')
  await store.settle(missing, undefined, { inputTokens: 10 }, 'failed')
  const before = store.serialize()
  const snapshotBefore = store.snapshot(missionA)
  const records = (JSON.parse(before) as { reservations: { key: string; outcome?: string; settledAt?: number }[] }).reservations
  assert.equal(records.find(item => item.key === known)?.outcome, 'completed')
  assert.equal(records.find(item => item.key === missing)?.outcome, 'failed')

  await assert.rejects(store.settle(known, 0.25, { amount: 0.25, inputTokens: 10 }, 'failed'), hasCode('idempotency-conflict'))
  await assert.rejects(store.settle(missing, undefined, { inputTokens: 10 }, 'unknown'), hasCode('idempotency-conflict'))
  await store.settle(known, 0.25, { amount: 0.25, inputTokens: 10 }, 'completed')
  await store.settle(missing, undefined, { inputTokens: 10 }, 'failed')
  assert.equal(store.serialize(), before)
  assert.deepEqual(store.snapshot(missionA), snapshotBefore)

  const restored = BudgetStore.hydrate(before)
  await assert.rejects(restored.settle(known, 0.25, { amount: 0.25, inputTokens: 10 }, 'failed'), hasCode('idempotency-conflict'))
  await assert.rejects(restored.settle(missing, undefined, { inputTokens: 10 }, 'unknown'), hasCode('idempotency-conflict'))
  await restored.settle(missing, undefined, { inputTokens: 10 })
  assert.equal(restored.serialize(), before)
})

test('replay preserves settlement outcome identity and rejects conflicting history atomically', async () => {
  const journal = new InMemoryJournal()
  await journal.append({
    type: 'mission.create', id: commandId('mission-replay-outcome'), at: 1, missionId: missionA,
    objective: 'Replay', successCriteria: 'Exact outcome', constraints: 'None', budget: 2, deadlineAt: 1_000,
    contracts: [],
  }, principalId('host'))
  await journal.append({
    type: 'budget.reserve', id: commandId('reserve-replay-outcome'), at: 2,
    missionId: missionA, amount: 1,
  }, principalId('host'))
  await journal.append({
    type: 'budget.settle', id: commandId('settle-replay-outcome'), at: 3,
    reservationId: 'reservation-event-2', outcome: 'completed', actualUsd: 0.25,
    usage: { amount: 0.25, inputTokens: 10 },
  }, principalId('host'))
  const events = journal.events()
  const prior = events.at(-1)!
  const draft = {
    id: eventId('event-replay-outcome-conflict'),
    commandId: commandId('settle-replay-outcome-conflict'),
    type: 'budget.settle' as const,
    at: 4,
    actor: prior.actor,
    actorEpoch: prior.actorEpoch,
    previousHash: prior.hash,
    payload: {
      type: 'budget.settle' as const,
      id: commandId('settle-replay-outcome-conflict'),
      at: 4,
      reservationId: 'reservation-event-2',
      outcome: 'failed' as const,
      actualUsd: 0.25,
      usage: { amount: 0.25, inputTokens: 10 },
    },
  }
  const conflict = { ...draft, hash: hashEvent(draft) }
  const store = new BudgetStore()
  store.replay(events)
  const before = store.serialize()

  assert.throws(() => store.replay([...events, conflict]), hasCode('idempotency-conflict'))
  assert.equal(store.serialize(), before)
})

test('hydrate round-trips normalized micro-USD boundary amounts', async () => {
  for (const actual of [0.00012299999999999998, 0.000123, 0.000246, 0.000253]) {
    const store = new BudgetStore({ missionBudgets: { [missionA]: 30 } })
    const key = keyFor(missionA, 'micro-boundary')
    await store.reserve(key, 1)
    await store.settle(key, actual, { amount: actual })

    const restored = BudgetStore.hydrate(store.serialize())
    assert.equal(restored.snapshot(missionA).settled, store.snapshot(missionA).settled)
  }
})
