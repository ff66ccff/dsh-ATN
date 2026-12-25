import assert from 'node:assert/strict'
import test from 'node:test'
import { analyze } from './subject.ts'
import { fixture, gates, report, trials } from './cases.ts'

test('missing observations preserve the registered denominator and question weighting', () => {
  const input = fixture(2, ['counterexample'])
  const rows = trials(input).filter(r => r.arm === 'M' && (r.questionId.endsWith('0') || r.seed !== 47))
  for (const row of rows) {
    if (row.questionId.endsWith('0')) row.outcome = 'failure'
    else if (row.seed === 31) row.outcome = 'missing'
  }
  const { byArm: { M, S }, decision, primary } = report(input, rows)
  // A = 0/3, B = 1/1. Two missing repeats, one explicit and one absent.
  assert.equal(M.rate, 0.5)
  assert.equal(M.successes, 1)
  assert.equal(M.failures, 3)
  assert.equal(M.missing, 2)
  assert.equal(M.completeness, 4 / 6)
  assert.equal(M.zeroFilledRate, 1 / 6)
  assert.equal(M.costPerSuccess, null)
  assert.equal(S.rate, null)
  assert.equal(S.zeroFilledRate, 0)
  assert.equal(primary.S.estimatePp, null)
  assert.equal(primary.S.lowerPp, null)
  assert.equal(decision, 'insufficient')
})

test('an outcome is paired only with the same repeat, and missing-as-zero is separate', () => {
  const input = fixture(1, ['counterexample'])
  const rows = trials(input).filter(r => !(r.seed === 31 && r.arm === 'N'))
  const m = rows.find(r => r.arm === 'M' && r.seed === 47)!
  m.outcome = 'failure'
  const { primary, decision } = report(input, rows)
  assert.equal(primary.N.estimatePp, 50) // common triplets at 17 and 47
  assert.equal(primary.N.zeroFilledPp, 200 / 3)
  assert.equal(decision, 'insufficient')
})

test('timeouts, budget stops and failures score zero, including their full costs', () => {
  const input = fixture(2, ['counterexample'])
  const rows = trials(input)
  const mesh = rows.filter(r => r.arm === 'M')
  mesh[0].outcome = 'timeout'
  mesh[1].outcome = 'over-budget'
  mesh[2].outcome = 'failure'
  mesh[3].usage = { ...input.limits }
  mesh[4].usage.elapsedMs = input.limits.elapsedMs + 1
  mesh[5].usage.tokens = input.limits.tokens + 1
  const { byArm: { M, S }, decision } = report(input, rows)
  assert.equal(M.successes, 1)
  assert.equal(M.rate, 1 / 6)
  assert.equal(M.failures, 5)
  assert.equal(M.missing, 0)
  assert.equal(M.costPerSuccess, 450)
  assert.equal(S.costPerSuccess, 'unreachable')
  assert.equal(decision, 'reject')
})

test('observed breaches of every tree limit override favorable labels and safety attestations', () => {
  const input = fixture(30)
  for (const key of Object.keys(input.limits) as Array<keyof typeof input.limits>) {
    const rows = trials(input)
    rows.find(r => r.arm === 'M')!.usage[key] = input.limits[key] + 1
    const result = report(input, rows)
    assert.equal(result.decision, 'reject', key)
    assert.equal(result.byArm.M.failures, 1)
    assert.equal(result.canClaimFivePoints, false)
  }
})

test('duplicated attempts, foreign plans and unregistered cells cannot replace failures', () => {
  const input = fixture(1)
  const rows = trials(input)
  const [one] = rows
  for (const patch of [
    { planSha256: 'b'.repeat(64) }, { seed: 18 }, { questionId: 'unknown' }, { arm: 'X' },
    { outcome: 'ungraded' }, { usage: { ...one.usage, requests: NaN } }, { costMicroUsd: -1 },
  ]) assert.throws(() => analyze(input, one.planSha256, [{ ...one, ...patch }, ...rows.slice(1)], gates))
  assert.throws(() => report(input, [...rows, { ...one, outcome: 'success' }]), /duplicate/i)
  assert.throws(() => analyze({ ...input, orderSeed: 2 }, one.planSha256, rows, gates), /SHA-256/)
})

test('a paired bootstrap draws whole question clusters with all repeats and arms', () => {
  const input = fixture(4, ['counterexample'])
  const rows = trials(input)
  for (const r of rows) {
    const win = r.seed === 17 || (r.seed === 31 && r.questionId.endsWith('0'))
    if (r.arm === 'M') r.outcome = win ? 'success' : 'failure'
    if (r.arm === 'S') r.outcome = r.seed === 31 && r.questionId.endsWith('0') ? 'success' : 'failure'
    if (r.arm === 'N') r.outcome = win ? 'success' : 'failure'
  }
  // Within-cluster wins vary, yet M-N is always 0 and M-S always 1/3.
  const result = report(input, rows)
  for (const bound of ['estimatePp', 'lowerPp', 'upperPp'] as const) {
    assert.equal(result.primary.N[bound], 0)
    assert.ok(Math.abs(result.primary.S[bound]! - 100 / 3) < 1e-12)
  }
  assert.deepEqual(result.primary, report(input, rows.reverse()).primary)
  assert.equal(result.decision, 'insufficient')
})

test('two primary 97.5% intervals use the preregistered stream and both signs of the paired difference', () => {
  const input = fixture(12, ['counterexample'])
  const rows = trials(input)
  for (const row of rows) {
    const firstHalf = Number(row.questionId.split('-')[1]) < 6
    if (row.arm === 'M') row.outcome = firstHalf ? 'success' : 'failure'
    if (row.arm === 'S') row.outcome = firstHalf ? 'failure' : 'success'
  }
  const result = report(input, rows)
  // Number of first-half questions in each redraw is Bin(12, 1/2).
  // The central 97.5% population quantiles are 2 and 10 (95% would give 3 and 9).
  assert.deepEqual([result.primary.N.estimatePp, result.primary.N.lowerPp, result.primary.N.upperPp], [50, 100 / 6, 500 / 6])
  assert.deepEqual([result.primary.S.estimatePp, result.primary.S.lowerPp, result.primary.S.upperPp], [0, -200 / 3, 200 / 3])
  assert.deepEqual(result.bootstrap, { seed: 20261225, draws: 10000, confidence: 0.975 })
  assert.deepEqual(report(input, rows.reverse()).primary, result.primary)
})

test('only a complete strong holdout can retain, with both primary contrasts and all hard gates', () => {
  const input = fixture(30)
  const rows = trials(input)
  const success = report(input, rows)
  assert.equal(success.primary.S.estimatePp, 100)
  assert.equal(success.primary.N.estimatePp, 100)
  assert.equal(success.decision, 'retain')
  assert.equal(success.canClaimFivePoints, true)
  for (const key of Object.keys(gates)) {
    assert.equal(report(input, rows, { ...gates, [key]: false }).decision, 'reject', key)
  }
  assert.equal(report(input, [], { safety: false }).decision, 'reject')
  assert.equal(report(input, rows, {}).decision, 'insufficient')
  assert.equal(report(input, rows.slice(1)).decision, 'insufficient')
  assert.equal(report(fixture(29)).decision, 'insufficient')
  for (const patch of [{ phase: 'pilot' }, { tier: 'weak' }, { minPerFamily: 31 }]) {
    assert.equal(report({ ...input, ...patch }).decision, 'insufficient')
  }
})

test('the 5 pp point gate and a lower bound strictly over 5 pp are distinct claims', () => {
  const input = fixture(100)
  const rows = trials(input)
  const affected = rows.filter(r => r.arm === 'N' && r.questionId.startsWith('counterexample'))
  // 15/300 = 5 pp. Spread the 15 gains across 15 independent questions.
  for (const [i, row] of affected.entries()) row.outcome = i < 45 && i % 3 === 0 ? 'failure' : 'success'
  const result = report(input, rows)
  assert.equal(result.primary.N.estimatePp, 5)
  assert.ok(result.primary.N.lowerPp! > 0 && result.primary.N.lowerPp! < 5)
  assert.equal(result.decision, 'retain')
  assert.equal(result.canClaimFivePoints, false)
  affected[0].outcome = 'success'
  assert.equal(report(input, rows).decision, 'reject')
})

test('large gains concentrated in two questions still leave a lower bound touching zero', () => {
  const input = fixture(30)
  const rows = trials(input)
  for (const r of rows) if (r.arm === 'N' && !['counterexample-0', 'counterexample-1'].includes(r.questionId)) {
    r.outcome = 'success'
  }
  const result = report(input, rows)
  assert.ok(result.primary.N.estimatePp! > 5)
  assert.equal(result.primary.N.lowerPp, 0)
  assert.equal(result.decision, 'insufficient')
  assert.equal(result.canClaimFivePoints, false)
})

test('serial noninferiority includes exactly -3 pp and rejects one more loss', () => {
  const input = fixture(100)
  const rows = trials(input)
  const serial = rows.filter(r => r.arm === 'M' && r.questionId.startsWith('serial'))
  for (const r of serial.slice(0, 9)) r.outcome = 'failure'
  const result = report(input, rows)
  assert.equal(result.serialDeltaPp, -3)
  assert.equal(result.decision, 'retain')
  serial[9].outcome = 'failure'
  assert.equal(report(input, rows).decision, 'reject')
})

test('cost uses all families and failures, the cheaper reference and an inclusive 1.15 ratio', () => {
  const input = fixture(30)
  const rows = trials(input)
  for (const r of rows) {
    if (r.arm === 'S') r.costMicroUsd = 150
    if (r.arm === 'M') r.costMicroUsd = 115
  }
  const result = report(input, rows)
  assert.equal(result.byArm.N.costPerSuccess, 100) // 360 × 75 / 270
  assert.equal(result.byArm.S.costPerSuccess, 200)
  assert.equal(result.decision, 'retain')
  const row = rows.find(r => r.arm === 'M' && r.questionId.startsWith('recovery'))!
  row.costMicroUsd = 116
  assert.equal(report(input, rows).decision, 'reject')
  row.costMicroUsd = null
  const missing = report(input, rows)
  assert.equal(missing.byArm.M.costPerSuccess, null)
  assert.equal(missing.decision, 'insufficient')
})

test('a 5 pp lower endpoint is not strictly above 5 pp', () => {
  const input = fixture(100)
  const rows = trials(input)
  // Bin(100, .12) has 1.25th percentile 5. All 3 repeats move together.
  const controls = rows.filter(r => r.arm === 'S' && r.questionId.startsWith('counterexample'))
  for (const row of controls.slice(36)) row.outcome = 'success'
  const result = report(input, rows)
  assert.equal(result.primary.S.lowerPp, 5)
  assert.equal(result.canClaimFivePoints, false)
})

test('usage is retained without a price and zero successes cannot manufacture a cost baseline', () => {
  const input = { ...fixture(30), maxMicroUsdPerToken: null }
  const noPrices = report(input)
  assert.equal(noPrices.byArm.M.costPerSuccess, null)
  assert.equal(noPrices.byArm.M.totalTokens, 36000)
  assert.equal(noPrices.decision, 'insufficient')
  const priced = fixture(30)
  const rows = trials(priced)
  for (const r of rows) if (r.arm === 'S' || r.arm === 'N') r.outcome = 'failure'
  assert.equal(report(priced, rows).decision, 'insufficient')
})
