import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { makePlan } from '../../../experiments/mesh/plan.ts'
import { fixture } from './cases.ts'

const model = 'ccs-pirte-copy/gpt-6.3-astra'
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const lines = (rows: unknown[]) => rows.map(row => JSON.stringify(row)).join('\n') + '\n'
const price = {
  model, costKnown: true, perRequestMicroUsd: 1,
  usdPerMillion: { input: '2', output: '8', cacheRead: '0.25', cacheWrite: '3' },
}

function sample(settings = {}, changes = {}) {
  const base = fixture(1)
  const plan = {
    ...base, version: 2, phase: 'pilot', maxMicroUsdPerToken: 10,
    counterexampleInjection: { mode: 'external-time', atMs: 60_000 },
    questions: base.questions.map(q => ({ ...q, clusterId: q.id })),
    ...changes,
  }
  const { sha256: planSha256, blocks } = makePlan(plan)
  const manifest = JSON.stringify({
    version: 1, source: 'synthetic', planSha256, model, reasoning: 'max', maxConcurrency: 8, price, ...settings,
  })
  const manifestSha256 = digest(manifest)
  const rows = blocks.flatMap(b => b.order.map(arm => ({ questionId: b.questionId, seed: b.seed, arm })))
    .map((key, i) => {
      const startedAtMs = Math.floor(i / 8) * 60_000
      const endedAtMs = startedAtMs + 60_000
      return {
        ...key, planSha256, manifestSha256, startedAtMs, endedAtMs, readBytes: 4, spawns: 0,
        outcome: 'success', reason: null as string | null,
        attempts: [{
          requestSha256: digest(String(i)), kind: 'main', retryOf: null as string | null,
          model, reasoning: 'max', startedAtMs, endedAtMs, status: 'ok',
          usage: { input: 10, output: 3, cacheRead: 3, cacheWrite: 2, reasoning: 2 },
          // 5*2 + 3*0.25 + 2*3 + 3*8 = 40.75, round up once and add the fixed fee.
          costMicroUsd: 42 as number | null,
        }],
      }
    })
  const input = () => ({ plan, planSha256, manifest, manifestSha256, log: lines(rows) })
  return { input, rows }
}

test('offline v2 scoreboard reconstructs the schedule, eight-way peak, usage and costs from attempts', async () => {
  const { auditScores } = await import('../../../experiments/mesh/score-audit.ts')
  const { input, rows } = sample()
  rows.reverse() // completion order need not be plan order
  const board = auditScores(input())
  assert.equal(board.source, 'synthetic')
  assert.equal(board.logSha256, digest(input().log))
  assert.equal(board.peakConcurrency, 8)
  assert.equal(board.cells.length, 96)
  assert.equal(board.cells[0].line, 96)
  assert.equal(board.totals.requests, 96)
  assert.equal(board.totals.tokens, 96 * 13)
  assert.equal(board.totals.costMicroUsd, 96 * 42)
  assert.equal(board.report.apiVersion, 2)
  assert.equal(board.report.v2.resampling.draws, 100_000)
  assert.equal(board.report.byArm.M.successes, 12)
  assert.equal(board.report.byArm.M.costPerSuccess, 42)
  assert.equal(board.report.byFamily.serial.N.planned, 3)
  assert.equal(board.report.decision, 'insufficient')
  assert.equal(board.report.canClaimFivePoints, false)
  assert.ok(board.blockers.includes('synthetic'))
  assert.ok(board.blockers.includes('pilot'))
  assert.ok(board.blockers.includes('sample-size'))
})

test('two external registrations, v2 only, exact route and effort on every physical request', async () => {
  const { auditScores } = await import('../../../experiments/mesh/score-audit.ts')
  const { input, rows } = sample()
  const original = input()
  const wrong = digest('unregistered')
  for (const patch of [
    { planSha256: undefined }, { manifestSha256: undefined },
    { plan: { ...original.plan, orderSeed: 42 } }, { manifest: original.manifest + ' ' },
    { plan: fixture(1), planSha256: makePlan(fixture(1)).sha256 },
  ]) assert.throws(() => auditScores({ ...original, ...patch } as typeof original), /registration/)
  for (const settings of [
    { planSha256: wrong }, { model: 'gpt-6.3-astra' }, { reasoning: 'high' }, { maxConcurrency: 9 },
    { price: { ...price, model: 'gpt-6.3-astra' } }, { source: 'stub/simulation' },
  ]) assert.throws(() => auditScores(sample(settings).input()), /registration/)
  const row = rows[0]
  for (const patch of [{ planSha256: wrong }, { manifestSha256: wrong }, { seed: 1 }, { arm: 'M5' },
    { questionId: 'unregistered' }]) {
    assert.throws(() => auditScores({ ...original, log: lines([{ ...row, ...patch }]) }), /record/)
  }
  for (const patch of [{ model: 'gpt-6.3-astra' }, { model: model + ' ' }, { reasoning: 'MAX' },
    { reasoning: undefined }, { kind: 'title', reasoning: 'high' }, { kind: 'auxiliary', model: 'fallback' }]) {
    const attempts = [{ ...row.attempts[0], ...patch }]
    assert.throws(() => auditScores({ ...original, log: lines([{ ...row, attempts }]) }), /record/)
  }
})

test('global overlap, forged timings, duplicate cells, replayed requests and inconsistent billing fail closed', async () => {
  const { auditScores } = await import('../../../experiments/mesh/score-audit.ts')
  const { input, rows } = sample()
  const row = rows[0], attempt = row.attempts[0]
  const run = (...items: unknown[]) => auditScores({ ...input(), log: lines(items) })
  assert.throws(() => run({ ...row, outcome: 'failure', reason: 'incorrect' }, row), /duplicate-cell/)
  assert.throws(() => run(row, { ...rows[1], attempts: [attempt] }), /duplicate-request/)
  for (const patch of [
    { startedAtMs: -1 }, { endedAtMs: 0 }, { endedAtMs: row.endedAtMs + 1 }, { costMicroUsd: 41 },
    { retryOf: digest('unknown') }, { usage: { ...attempt.usage, cacheWrite: 8 } },
    { usage: { ...attempt.usage, reasoning: 4 } }, { usage: { ...attempt.usage, input: 1.2 } },
  ]) assert.throws(() => run({ ...row, attempts: [{ ...attempt, ...patch }] }), /record/)
  assert.throws(() => run({ ...row, attempts: [] }), /record/)
  assert.throws(() => run({ ...row, outcome: 'timeout', reason: 'deadline' }), /record/)
  assert.throws(() => run({ ...row, outcome: 'missing' }), /record/)
  rows[8].startedAtMs--
  rows[8].attempts[0].startedAtMs--
  assert.throws(() => auditScores(input()), /concurrency/)
  assert.throws(() => auditScores(sample({ maxConcurrency: 7 }).input()), /concurrency/)
})

test('failures, retries, charged timeouts, explicit missing and absent cells stay in the denominator', async () => {
  const { auditScores } = await import('../../../experiments/mesh/score-audit.ts')
  const { input, rows } = sample()
  const [failed, timeout, missing, absent] = rows.filter(row => row.arm === 'M')
  Object.assign(failed, { outcome: 'failure', reason: 'incorrect' })
  const first = failed.attempts[0]
  failed.attempts.push({ ...first, requestSha256: digest('retry'), retryOf: first.requestSha256,
    startedAtMs: first.startedAtMs + 100 })
  first.status = 'timeout'
  first.endedAtMs = first.startedAtMs + 100
  Object.assign(timeout, { outcome: 'timeout', reason: 'request-timeout' })
  timeout.attempts[0].status = 'timeout'
  Object.assign(missing, { outcome: 'missing', reason: 'ungraded' })
  rows.splice(rows.indexOf(absent), 1)
  const board = auditScores(input())
  const m = board.report.byArm.M
  assert.deepEqual([m.planned, m.successes, m.failures, m.missing], [12, 8, 2, 2])
  assert.equal(m.zeroFilledRate, 8 / 12)
  assert.equal(m.totalRequests, 12)
  assert.equal(m.costPerSuccess, null)
  assert.equal(board.totals.retries, 1)
  assert.equal(board.totals.timeoutRequests, 2)
  assert.equal(board.totals.knownCostMicroUsd, 96 * 42)
  assert.equal(board.totals.costMicroUsd, null)
  assert.deepEqual(board.cells.filter(cell => cell.arm === 'M').slice(0, 4).map(cell => cell.reason),
    ['incorrect', 'request-timeout', 'ungraded', 'no-record'])
  assert.ok(board.blockers.includes('missing-data'))
})

test('unreported usage or costs and an unfrozen price cannot make a free success or justify retention', async () => {
  const { auditScores } = await import('../../../experiments/mesh/score-audit.ts')
  const { input, rows } = sample({ source: 'recorded' }, { phase: 'holdout' })
  const [one, two] = rows.filter(r => r.arm === 'N')
  one.attempts[0].costMicroUsd = null
  Object.assign(two, { outcome: 'timeout', reason: 'request-timeout' })
  Object.assign(two.attempts[0], { usage: null, status: 'timeout' })
  const board = auditScores(input())
  assert.equal(board.totals.unknownUsageRequests, 1)
  assert.equal(board.totals.unknownCostRequests, 1)
  assert.equal(board.totals.knownCostMicroUsd, 95 * 42)
  assert.equal(board.totals.costMicroUsd, null)
  assert.equal(board.report.byArm.N.totalCostMicroUsd, null)
  assert.equal(board.report.byArm.N.failures, 1)
  assert.equal(board.report.v2.cost.N.estimateRatio, null)
  assert.equal(board.report.decision, 'insufficient')
  assert.ok(board.blockers.includes('missing-usage'))
  assert.ok(board.blockers.includes('missing-price'))
  const unpriced = auditScores(sample({ price: null }).input())
  assert.equal(unpriced.totals.knownCostMicroUsd, 96 * 42)
  assert.equal(unpriced.totals.costMicroUsd, null)
  assert.equal(unpriced.report.byArm.M.costPerSuccess, null)
  assert.equal(unpriced.report.v2.cost.S.estimateRatio, null)
  assert.ok(unpriced.blockers.includes('missing-price'))
})

test('hard limits reject even with incomplete evidence and unevaluated host gates', async () => {
  const { auditScores } = await import('../../../experiments/mesh/score-audit.ts')
  const { input, rows } = sample()
  rows[0].readBytes = 262_145
  rows.pop()
  const board = auditScores(input())
  assert.equal(board.report.decision, 'reject')
  assert.equal(board.report.reason, 'hard-limit')
})

test('public JSONL rejects free text, nested answers, duplicate keys and untrusted gate claims without echo', async () => {
  const { auditScores } = await import('../../../experiments/mesh/score-audit.ts')
  const { input, rows } = sample()
  const row = rows[0], attempt = row.attempts[0]
  const hidden = 'synthetic-private-answer'
  for (const patch of [
    { oracle: hidden }, { reason: hidden }, { checks: { safety: true } }, { questionId: hidden },
    { attempts: [{ ...attempt, requestSha256: hidden }] },
    { attempts: [{ ...attempt, usage: { ...attempt.usage, answer: hidden } }] },
  ]) assert.throws(() => auditScores({ ...input(), log: lines([{ ...row, ...patch }]) }),
    { message: 'invalid-record:1' })
  const log = lines([row]).replace('{', '{"outcome":"failure",')
  assert.throws(() => auditScores({ ...input(), log }), { message: 'invalid-record:1' })
})

test('read-only CLI accepts a registered log, redacts malformed input and requires both pins', () => {
  const dir = mkdtempSync(join(tmpdir(), 'astra-audit-'))
  try {
    const { plan, planSha256, manifest, manifestSha256, log } = sample().input()
    writeFileSync(join(dir, 'plan.json'), JSON.stringify(plan))
    writeFileSync(join(dir, 'manifest.json'), manifest)
    const file = join(dir, 'public.jsonl')
    writeFileSync(file, log)
    const run = (...extra: string[]) => spawnSync(process.execPath, ['experiments/mesh/score-audit.ts',
      '--plan', join(dir, 'plan.json'), '--plan-sha256', planSha256, '--manifest', join(dir, 'manifest.json'),
      '--log', file, ...extra], { encoding: 'utf8' })
    const pin = ['--manifest-sha256', manifestSha256]
    const success = run(...pin)
    assert.equal(success.status, 0, success.stderr)
    assert.equal(JSON.parse(success.stdout).report.decision, 'insufficient')
    assert.equal(run().status, 2)
    writeFileSync(file, log + 'synthetic-private-answer')
    const failure = run(...pin)
    assert.equal(failure.status, 2)
    assert.equal(failure.stdout, '')
    assert.doesNotMatch(failure.stderr, /synthetic-private-answer|public\.jsonl/)
    assert.equal(JSON.parse(failure.stderr).error, 'invalid-record:97')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('ambiguous registration bytes are rejected even when the digest matches, ordinary JSONL spacing is valid', async () => {
  const { auditScores } = await import('../../../experiments/mesh/score-audit.ts')
  const original = sample().input()
  const manifest = original.manifest.replace('{', '{"reasoning":"low",')
  assert.throws(() => auditScores({ ...original, manifest, manifestSha256: digest(manifest), log: '' }), /registration/)
  const spaced = original.log.replaceAll('":', '": ').replaceAll('\n', '\r\n')
  assert.equal(auditScores({ ...original, log: spaced }).sample.submitted, 96)
})

test('CLI rejects duplicate plan fields and ambiguous option overrides without exposing rejected bytes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'astra-registration-'))
  try {
    const { plan, planSha256, manifest, manifestSha256 } = sample().input()
    const path = join(dir, 'plan.json')
    writeFileSync(join(dir, 'manifest.json'), manifest)
    writeFileSync(join(dir, 'empty.jsonl'), '')
    const run = (...extra: string[]) => spawnSync(process.execPath, ['experiments/mesh/score-audit.ts',
      ...extra, '--plan', path, '--plan-sha256', planSha256, '--manifest', join(dir, 'manifest.json'),
      '--manifest-sha256', manifestSha256, '--log', join(dir, 'empty.jsonl')], { encoding: 'utf8' })
    writeFileSync(path, JSON.stringify(plan).replace('{', '{"phase":"synthetic-private-answer",'))
    const badPlan = run()
    assert.equal(badPlan.status, 2)
    assert.doesNotMatch(badPlan.stderr, /synthetic-private-answer/)
    writeFileSync(path, JSON.stringify(plan))
    assert.equal(run('--manifest-sha256', digest('replaced')).status, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('zero cost references are undefined even in the in-memory report, without inventing free usage', async () => {
  const { auditScores } = await import('../../../experiments/mesh/score-audit.ts')
  const { input, rows } = sample({ price: { ...price, perRequestMicroUsd: 0,
    usdPerMillion: { input: '0', output: '0', cacheRead: '0', cacheWrite: '0' } } })
  for (const row of rows) row.attempts[0].costMicroUsd = 0
  const board = auditScores(input())
  assert.equal(board.totals.costMicroUsd, 0)
  assert.equal(board.report.v2.cost.N.estimateRatio, null)
  assert.equal(board.report.v2.cost.S.upperRatio, null)
  assert.ok(board.blockers.includes('undefined-cost-ratio'))
  assert.equal(board.report.decision, 'insufficient')
})

test('arm counts distinguish omitted, ungraded, timeout and stopped cells under the registered denominator', async () => {
  const { auditScores } = await import('../../../experiments/mesh/score-audit.ts')
  const { input, rows } = sample()
  const [timeout, limit, ungraded, omitted] = rows.filter(row => row.arm === 'S')
  Object.assign(timeout, { outcome: 'timeout', reason: 'deadline', endedAtMs: timeout.startedAtMs + 600_000 })
  Object.assign(limit, { outcome: 'over-budget', reason: 'limit' })
  Object.assign(ungraded, { outcome: 'missing', reason: 'ungraded' })
  rows.splice(rows.indexOf(omitted), 1)
  const board = auditScores(input())
  assert.deepEqual(board.outcomes.S, {
    success: 8, failure: 0, timeout: 1, 'over-budget': 1, missing: 1, absent: 1,
  })
  assert.equal(board.sample.byFamily.serial.clusters, 1)
  assert.equal(board.sample.minPerFamily, 30)
  assert.equal(board.report.byArm.S.failures, 2)
  assert.equal(board.report.byArm.S.missing, 2)
})

const unlimited = { source: 'recorded', mode: 'unpriced-unlimited', price: null }

test('pinned unpriced-unlimited ignores the token ceiling only, with exact measured usage and no cost claims', async () => {
  const { auditScores } = await import('../../../experiments/mesh/score-audit.ts')
  const { input, rows } = sample(unlimited, { maxMicroUsdPerToken: null })
  for (const r of rows) {
    r.attempts[0].usage.input = 250_000
    r.attempts[0].costMicroUsd = null
  }
  const board = auditScores(input())
  assert.equal(board.mode, 'unpriced-unlimited')
  assert.equal(board.auditStatus, 'complete')
  assert.equal(board.costClaimsAllowed, false)
  assert.equal(board.planSha256, input().planSha256)
  assert.equal(board.report.sha256, board.planSha256)
  assert.equal(board.report.byArm.M.totalTokens, 12 * 250_003)
  assert.equal(board.report.byArm.M.totalRequests, 12)
  assert.equal(board.report.byArm.M.successes, 12)
  assert.equal(board.peakConcurrency, 8)
  assert.equal(board.totals.unknownCostRequests, 96)
  assert.equal(board.totals.costMicroUsd, null)
  assert.ok(!board.blockers.includes('missing-price') && !board.blockers.includes('undefined-cost-ratio'))
  assert.equal(board.report.decision, 'insufficient')
  assert.equal(board.report.canClaimFivePoints, false)
  assert.throws(() => auditScores({ ...input(), manifest: input().manifest.replace('unpriced-unlimited', 'other') }),
    /registration/)
  assert.throws(() => auditScores(sample({ ...unlimited, mode: 'other' }).input()), /registration/)
  const limited = sample({ source: 'recorded', price: null })
  limited.rows[0].attempts[0].usage.input = 250_000
  assert.equal(auditScores(limited.input()).report.reason, 'hard-limit')
})

test('unpriced runs never use incidental rates or amounts, including fully populated cost fields', async () => {
  const { auditScores } = await import('../../../experiments/mesh/score-audit.ts')
  for (const offered of [undefined, price]) {
    const { input, rows } = sample({ ...unlimited, price: offered })
    rows[0].attempts[0].costMicroUsd = 900
    const board = auditScores(input())
    assert.equal(board.auditStatus, 'complete')
    assert.equal(board.totals.costMicroUsd, null)
    assert.equal(board.report.byArm.S.costPerSuccess, null)
    assert.equal(board.report.byFamily.serial.M.totalCostMicroUsd, null)
    assert.equal(board.report.byFamily.serial.M.costPerSuccess, null)
    for (const interval of Object.values(board.report.v2.cost)) {
      assert.equal(interval.estimateRatio, null)
      assert.equal(interval.lowerRatio, null)
      assert.equal(interval.upperRatio, null)
    }
    assert.notEqual(board.report.decision, 'retain')
  }
})

test('unpriced mode keeps request and time limits, route, usage, concurrency, privacy and missing cells', async () => {
  const { auditScores } = await import('../../../experiments/mesh/score-audit.ts')
  const { input, rows } = sample(unlimited)
  const row = rows[0], a = row.attempts[0]
  for (const patch of [{ model: 'gpt-6.3-astra' }, { reasoning: 'high' }, { answer: 'hidden' },
    { usage: { ...a.usage, input: -1 } }, { endedAtMs: a.startedAtMs }]) {
    assert.throws(() => auditScores({ ...input(), log: lines([{ ...row, attempts: [{ ...a, ...patch }] }]) }), /record/)
  }
  assert.throws(() => auditScores({ ...input(), log: lines([row, row]) }), /duplicate-cell/)
  assert.throws(() => auditScores(sample({ ...unlimited, maxConcurrency: 9 }).input()), /registration/)
  const overlap = sample(unlimited)
  overlap.rows[8].startedAtMs--
  overlap.rows[8].attempts[0].startedAtMs--
  assert.throws(() => auditScores(overlap.input()), /concurrency/)
  const capped = sample(unlimited, { limits: { ...fixture(1).limits, requests: 1 } })
  const first = capped.rows[0].attempts[0]
  capped.rows[0].attempts.push({ ...first, requestSha256: digest('aux'), kind: 'auxiliary', startedAtMs: 30_000 })
  first.endedAtMs = 30_000
  assert.equal(auditScores(capped.input()).report.reason, 'hard-limit')
  row.endedAtMs = 600_001
  assert.equal(auditScores(input()).auditStatus, 'rejected')
  row.endedAtMs = 60_000
  rows.pop()
  Object.assign(a, { usage: null, status: 'timeout', costMicroUsd: null })
  Object.assign(row, { outcome: 'timeout', reason: 'request-timeout' })
  const partial = auditScores(input())
  assert.equal(partial.auditStatus, 'incomplete')
  assert.ok(partial.blockers.includes('missing-data') && partial.blockers.includes('missing-usage'))
  assert.equal(partial.totals.timeoutRequests, 1)
  assert.equal(partial.report.byArm[row.arm].failures, 1)
})
