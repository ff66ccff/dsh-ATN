/**
 * CCE budget ledger tests: conservative unknown occupancy, reservation limits,
 * settlement admission, and journal idempotency boundaries.
 *
 * @module dsh-atn/tests/unit/cce/budget
 */
import { strict as assert } from 'node:assert'
import test from 'node:test'
import {
  commandId,
  emptySnapshot,
  missionId,
  principalId,
  CceError,
  type BudgetReservation,
  type CceCommand,
  type CceSnapshot,
  type Mission,
  type MissionStatus,
} from '../../../src/cce/protocol.ts'
import { BudgetLedger } from '../../../src/cce/budget.ts'
import { InMemoryJournal } from '../../../src/cce/journal.ts'

const mission = missionId('mission-budget')
const human = principalId('human-budget')
const service = principalId('service-budget')
const agent = principalId('agent-budget')
const missing = principalId('missing-budget')

type ReserveCommand = Extract<CceCommand, { type: 'budget.reserve' }>
type SettleCommand = Extract<CceCommand, { type: 'budget.settle' }>

function makeMission(status: MissionStatus = 'open', budget = 100): Mission {
  return {
    id: mission,
    objective: 'Exercise the budget ledger',
    successCriteria: 'No paid model calls',
    constraints: 'Unknown usage remains reserved',
    budget,
    deadlineAt: 1_000,
    status,
    contractIds: [],
    createdAt: 1,
  }
}

function makeReservation(overrides: Partial<BudgetReservation> = {}): BudgetReservation {
  return {
    id: 'reservation-fixture',
    missionId: mission,
    amount: 20,
    state: 'reserved',
    createdAt: 2,
    ...overrides,
  }
}

function makeSnapshot(options: {
  mission?: Mission
  budget?: Record<string, BudgetReservation>
} = {}): CceSnapshot {
  return {
    ...emptySnapshot(),
    principals: {
      [human]: { id: human, kind: 'human', displayName: 'Human', epoch: 0 },
      [service]: { id: service, kind: 'service', displayName: 'Service', epoch: 0 },
      [agent]: { id: agent, kind: 'agent', displayName: 'Agent', epoch: 0 },
    },
    missions: { [mission]: options.mission ?? makeMission() },
    budget: options.budget ?? {},
  }
}

function reserve(overrides: Partial<ReserveCommand> = {}): ReserveCommand {
  return {
    type: 'budget.reserve',
    id: commandId('command-reserve'),
    at: 10,
    missionId: mission,
    amount: 20,
    ...overrides,
  }
}

function settle(overrides: Partial<SettleCommand> = {}): SettleCommand {
  return {
    type: 'budget.settle',
    id: commandId('command-settle'),
    at: 20,
    reservationId: 'reservation-fixture',
    outcome: 'completed',
    usage: { amount: 7 },
    ...overrides,
  }
}

function expectedView(overrides: Partial<{
  total: number
  reserved: number
  settled: number
  unknown: number
  available: number
}> = {}) {
  return {
    missionId: mission,
    total: 100,
    reserved: 0,
    settled: 0,
    unknown: 0,
    available: 100,
    ...overrides,
  }
}

test('view starts with the full mission budget available', () => {
  const snapshot = makeSnapshot()
  const before = structuredClone(snapshot)
  assert.deepEqual(new BudgetLedger(snapshot).view(mission), expectedView())
  assert.deepEqual(snapshot, before, 'view must not mutate its snapshot')
})

test('view counts reserved and unknown amounts conservatively and settled usage only', () => {
  const snapshot = makeSnapshot({
    budget: {
      reserved: makeReservation({ id: 'reserved', amount: 20 }),
      unknown: makeReservation({
        id: 'unknown', amount: 30, state: 'unknown',
        usage: { inputTokens: 10, outputTokens: 5 },
      }),
      'unknown-with-amount': makeReservation({
        id: 'unknown-with-amount', amount: 8, state: 'unknown', usage: { amount: 2 },
      }),
      completed: makeReservation({
        id: 'completed', amount: 40, state: 'settled', usage: { inputTokens: 100, amount: 7 },
      }),
      failed: makeReservation({
        id: 'failed', amount: 50, state: 'settled', usage: { amount: 3 }, settledAt: 30,
      }),
      released: makeReservation({ id: 'released', amount: 90, state: 'released' }),
      otherMission: makeReservation({ id: 'otherMission', missionId: missionId('other'), amount: 60 }),
    },
  })
  const before = structuredClone(snapshot)
  assert.deepEqual(new BudgetLedger(snapshot).view(mission), expectedView({
    reserved: 20,
    unknown: 38,
    settled: 10,
    available: 32,
  }))
  assert.deepEqual(snapshot, before, 'view must not mutate its snapshot')
})

test('view fails closed when a settled snapshot has no usage amount', () => {
  for (const usage of [undefined, { inputTokens: 10 }]) {
    const snapshot = makeSnapshot({
      budget: {
        'reservation-fixture': makeReservation({ amount: 100, state: 'settled', usage }),
      },
    })
    assert.throws(
      () => new BudgetLedger(snapshot).view(mission),
      (error: unknown) => error instanceof CceError && error.code === 'usage-unknown',
    )
  }
})

test('reserve is allowed only for open, executing, and verifying missions', () => {
  for (const status of ['draft', 'open', 'executing', 'verifying', 'settled', 'failed', 'cancelled'] as const) {
    const decision = new BudgetLedger(makeSnapshot({ mission: makeMission(status) })).decideReserve(reserve(), human)
    const allowed = status === 'open' || status === 'executing' || status === 'verifying'
    assert.equal(decision.allowed, allowed, status)
    assert.equal(decision.reasonCode, allowed ? null : 'invalid-transition', status)
    assert.deepEqual(decision.view, expectedView(), status)
  }
})

test('reserve allows exactly the available amount and rejects one unit more', () => {
  const snapshot = makeSnapshot({
    budget: {
      reserved: makeReservation({ amount: 20 }),
      unknown: makeReservation({ id: 'unknown', amount: 30, state: 'unknown' }),
      settled: makeReservation({ id: 'settled', amount: 5, state: 'settled', usage: { amount: 5 } }),
    },
  })
  const ledger = new BudgetLedger(snapshot)
  assert.deepEqual(ledger.decideReserve(reserve({ amount: 45 }), human), {
    allowed: true,
    reasonCode: null,
    view: expectedView({ reserved: 20, unknown: 30, settled: 5, available: 45 }),
  })
  assert.deepEqual(ledger.decideReserve(reserve({ id: commandId('too-large'), amount: 46 }), human), {
    allowed: false,
    reasonCode: 'budget-exceeded',
    view: expectedView({ reserved: 20, unknown: 30, settled: 5, available: 45 }),
  })
})

test('settle allows live human and service principals but not agents or missing principals', () => {
  for (const actor of [human, service, agent, missing]) {
    const snapshot = makeSnapshot({ budget: { 'reservation-fixture': makeReservation() } })
    const decision = new BudgetLedger(snapshot).decideSettle(settle(), actor)
    const allowed = actor === human || actor === service
    assert.equal(decision.allowed, allowed, actor)
    assert.equal(decision.reasonCode, allowed ? null : actor === missing ? 'not-live-principal' : 'invalid-request', actor)
  }
})

test('completed and failed require usage.amount while unknown does not', () => {
  const ledger = new BudgetLedger(makeSnapshot({ budget: { 'reservation-fixture': makeReservation() } }))
  for (const outcome of ['completed', 'failed'] as const) {
    for (const usage of [undefined, { inputTokens: 10 }, { amount: undefined }]) {
      const decision = ledger.decideSettle(settle({ outcome, usage }), human)
      assert.equal(decision.allowed, false, outcome + ' ' + JSON.stringify(usage))
      assert.equal(decision.reasonCode, 'usage-unknown')
    }
    assert.equal(ledger.decideSettle(settle({ outcome, usage: { amount: 0 } }), human).allowed, true)
  }
  assert.equal(ledger.decideSettle(settle({ outcome: 'unknown', usage: undefined }), human).allowed, true)
  assert.equal(ledger.decideSettle(settle({ outcome: 'unknown', usage: { inputTokens: 10 } }), human).allowed, true)
})

test('settle rejects terminal reservations rather than changing their accounting', () => {
  for (const state of ['settled', 'released', 'unknown'] as const) {
    const reservation = makeReservation({ state, usage: state === 'settled' ? { amount: 7 } : undefined })
    const decision = new BudgetLedger(makeSnapshot({ budget: { [reservation.id]: reservation } }))
      .decideSettle(settle({ id: commandId('new-settle-' + state) }), human)
    assert.equal(decision.allowed, false, state)
    assert.equal(decision.reasonCode, 'invalid-transition', state)
  }
})

test('unknown settlement occupies the full reservation instead of zero or partial usage', async () => {
  const journal = new InMemoryJournal()
  await journal.append({
    type: 'principal.register', id: commandId('register-human'), at: 1,
    principal: { id: human, kind: 'human', displayName: 'Human', epoch: 0 },
  }, human)
  await journal.append({
    type: 'mission.create', id: commandId('create-mission'), at: 2,
    missionId: mission, objective: 'Crash during model call', successCriteria: 'Preserve unknown',
    constraints: 'No paid model calls', budget: 100, deadlineAt: 1_000, contracts: [],
  }, human)
  const reservationCommand = reserve({ amount: 30 })
  assert.equal(new BudgetLedger(journal.snapshot()).decideReserve(reservationCommand, human).allowed, true)
  await journal.append(reservationCommand, human)

  const unknownCommand = settle({
    reservationId: 'reservation-event-3', outcome: 'unknown', usage: { inputTokens: 12, outputTokens: 4 },
  })
  const decision = new BudgetLedger(journal.snapshot()).decideSettle(unknownCommand, human)
  assert.equal(decision.allowed, true)
  await journal.append(unknownCommand, human)

  const ledger = new BudgetLedger(journal.snapshot())
  assert.deepEqual(ledger.view(mission), expectedView({ unknown: 30, available: 70 }))
  assert.equal(ledger.decideReserve(reserve({ id: commandId('after-unknown'), amount: 71 }), human).allowed, false)
  assert.equal(ledger.decideReserve(reserve({ id: commandId('fits-after-unknown'), amount: 70 }), human).allowed, true)
})

test('journal owns same-command idempotency while ledger rejects a different settlement', async () => {
  const journal = new InMemoryJournal()
  await journal.append({
    type: 'principal.register', id: commandId('register-service'), at: 1,
    principal: { id: service, kind: 'service', displayName: 'Service', epoch: 0 },
  }, service)
  await journal.append({
    type: 'mission.create', id: commandId('create-mission'), at: 2,
    missionId: mission, objective: 'Settle once', successCriteria: 'Idempotent replay',
    constraints: 'No paid model calls', budget: 100, deadlineAt: 1_000, contracts: [],
  }, service)
  const reservationCommand = reserve()
  assert.equal(new BudgetLedger(journal.snapshot()).decideReserve(reservationCommand, service).allowed, true)
  const firstReservation = await journal.append(reservationCommand, service)
  assert.deepEqual(await journal.append(reservationCommand, service), firstReservation)
  assert.equal(journal.events().length, 3)

  const settlement = settle({ reservationId: 'reservation-event-3', usage: { amount: 7 } })
  assert.equal(new BudgetLedger(journal.snapshot()).decideSettle(settlement, service).allowed, true)
  const firstSettlement = await journal.append(settlement, service)
  assert.deepEqual(await journal.append(settlement, service), firstSettlement)
  assert.equal(journal.events().length, 4)
  assert.deepEqual(new BudgetLedger(journal.snapshot()).view(mission), expectedView({ settled: 7, available: 93 }))

  const differentSettlement = new BudgetLedger(journal.snapshot()).decideSettle(settle({
    id: commandId('different-settlement'), reservationId: 'reservation-event-3', usage: { amount: 8 },
  }), service)
  assert.equal(differentSettlement.allowed, false)
  assert.equal(differentSettlement.reasonCode, 'invalid-transition')
})
