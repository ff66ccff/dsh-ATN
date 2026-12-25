import assert from 'node:assert/strict'
import test from 'node:test'
import {
  HARD_BUDGET_USD,
  WARNING_BUDGET_USD,
  emptyBudget,
  evaluateBudget,
  reserveBudget,
  type BudgetSnapshot,
} from '../../../bench/vaf/swebench-budget.ts'

function budget(settledUsd: number, reservedUsd = 0, unknownUsd = 0, closed = false): BudgetSnapshot {
  return { settledUsd, reservedUsd, unknownUsd, closed }
}

test('budget gate warns at $24 but remains open below $30', () => {
  assert.equal(HARD_BUDGET_USD, 30)
  assert.equal(WARNING_BUDGET_USD, 24)
  assert.deepEqual(evaluateBudget(emptyBudget()), { allowed: true, warning: false, committedUsd: 0, remainingUsd: 30 })
  assert.equal(evaluateBudget(budget(23.99)).warning, false)
  assert.equal(evaluateBudget(budget(24)).warning, true)
  assert.equal(evaluateBudget(budget(29.99)).allowed, true)
})

test('budget gate fails closed at or above $30 and counts unknown usage', () => {
  assert.equal(evaluateBudget(budget(30)).allowed, false)
  assert.equal(evaluateBudget(budget(30.01)).allowed, false)
  assert.equal(evaluateBudget(budget(10, 5, 15)).allowed, false)
  assert.equal(evaluateBudget(budget(0, 0, 0, true)).allowed, false)
})

test('reservation is atomic and cannot cross the hard limit', () => {
  const initial = budget(29.5)
  const denied = reserveBudget(initial, 0.51)
  assert.equal(denied.decision.allowed, false)
  assert.deepEqual(denied.snapshot, initial)
  const allowed = reserveBudget(initial, 0.5)
  assert.equal(allowed.decision.allowed, true)
  assert.equal(allowed.snapshot.reservedUsd, 0.5)
  assert.equal(evaluateBudget(allowed.snapshot).allowed, false)
})

test('invalid budget values fail closed', () => {
  assert.equal(evaluateBudget(budget(Number.NaN)).allowed, false)
  assert.equal(evaluateBudget(budget(-1)).allowed, false)
})
