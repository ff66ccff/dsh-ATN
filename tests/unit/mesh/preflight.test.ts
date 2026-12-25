import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { arms, fixture } from './cases.ts'
import { cli, makePlan } from './subject.ts'

const model = 'ccs-pirte-copy/gpt-6.3-astra'
const price = {
  model, costKnown: true, perRequestMicroUsd: 1,
  usdPerMillion: { input: '2', output: '8', cacheRead: '0.25', cacheWrite: '3' },
}
const main = { requests: 2, maxRetries: 1, maxInputTokens: 1000, maxOutputTokens: 500 }
const calls = {
  main,
  title: { requests: 1, maxRetries: 1, maxInputTokens: 100, maxOutputTokens: 25 },
  auxiliary: { requests: 1, maxRetries: 0, maxInputTokens: 200, maxOutputTokens: 50 },
}
const power = { target: 0.8, requiredClustersPerFamily: 30, seed: 20261225 }
const config = {
  profile: 'isolated-pilot', dshVersion: '0.4.0-alpha.1', model,
  credentialEnv: ['MESH_TEST_KEY'], price, calls, power,
}
const input = fixture(1)
const plan = {
  ...input, version: 2, phase: 'pilot', maxMicroUsdPerToken: null,
  counterexampleInjection: { mode: 'external-time', atMs: 60_000 },
  questions: input.questions.map(q => ({ ...q, clusterId: q.id })),
}

// Use the public preview with a synthetic environment. The preload catches value reads
// even if the CLI would discard or redact the result.
const guard = `
  process.env = new Proxy(process.env, {
    get(target, key) {
      if (key === 'MESH_TEST_KEY') throw new Error('credential read')
      return Reflect.get(target, key)
    },
  })
  globalThis.fetch = () => { throw new Error('network attempted') }
`
function preview(patch: object, expected: number, manifest: unknown = plan, extra: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-preflight-'))
  try {
    const path = join(dir, 'plan.json'), sidecar = join(dir, 'preflight.json')
    writeFileSync(path, JSON.stringify(manifest))
    writeFileSync(sidecar, JSON.stringify({ ...config, ...patch }))
    const result = spawnSync(process.execPath, [
      '--import', 'data:text/javascript,' + encodeURIComponent(guard),
      cli, '--dry-run', '--plan', path, '--preflight', sidecar, ...extra,
    ], { encoding: 'utf8', env: { MESH_TEST_KEY: 'synthetic-value-never-echo' } })
    assert.doesNotMatch(result.stdout + result.stderr, /synthetic-value-never-echo|bad-input-never-echo/)
    assert.equal(result.status, expected, result.stderr)
    const report = JSON.parse(expected === 2 ? result.stderr : result.stdout)
    assert.equal(report.issuedRequests, 0)
    assert.equal(report.executable, expected === 0)
    return report
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('v2 preflight prices every arm, including retries of title calls, within the shared tree caps', () => {
  const report = preview({}, 0)
  assert.equal(report.sha256, makePlan(plan).sha256)
  assert.equal(report.model, model)
  assert.equal(report.profile, config.profile)
  assert.equal(report.dshVersion, config.dshVersion)
  assert.deepEqual(report.credentials, [{ name: 'MESH_TEST_KEY', present: true }])
  assert.deepEqual(report.sample.power, power)
  assert.equal(report.sample.questions, 4)
  assert.equal(report.sample.clusters, 4)
  assert.equal(report.sample.repeats, 3)
  assert.deepEqual(report.sample.byFamily.serial, { questions: 1, clusters: 1 })
  assert.equal(report.sample.meetsMinimum, false)
  assert.equal(report.priceStatus, 'paid')
  assert.equal(report.runs, 96)
  assert.equal(report.plannedRequests, 384)
  assert.equal(report.maxRequests, 672)
  assert.equal(report.maxTokens, 624000)
  // 4 × 7001 main + 2 × 501 title + 1 × 1001 auxiliary, including cache writes.
  assert.equal(report.maxCostMicroUsd, 30007 * 96)
  assert.deepEqual(report.retries, { requests: 288, maxCostMicroUsd: 14503 * 96 })
  assert.deepEqual(Object.keys(report.byArm), arms)
  for (const arm of arms) {
    const row = report.byArm[arm]
    assert.equal(row.runs, 12)
    assert.equal(row.maxRequests, 84)
    assert.equal(row.maxCostMicroUsd, 30007 * 12)
    assert.equal(row.byKind.title.maxCostMicroUsd, 1002 * 12)
    assert.equal(row.byKind.auxiliary.maxCostMicroUsd, 1001 * 12)
    assert.equal(row.retries.requests, 36)
  }
})

test('absent, partial and unknown zero prices never fall back to the legacy plan price or free', () => {
  const zero = { ...price, perRequestMicroUsd: 0, usdPerMillion: { input: '0', output: '0', cacheRead: '0', cacheWrite: '0' } }
  for (const row of [undefined, null, { ...zero, costKnown: false }, { ...zero, costKnown: undefined },
    { ...price, usdPerMillion: { ...price.usdPerMillion, output: null } },
    { ...price, usdPerMillion: { ...price.usdPerMillion, cacheWrite: undefined } }]) {
    const report = preview({ price: row }, 1, { ...plan, maxMicroUsdPerToken: 0 })
    assert.equal(report.priceStatus, 'unknown')
    assert.equal(report.maxCostMicroUsd, null)
    assert.equal(report.byArm.M.byKind.title.maxCostMicroUsd, null)
    assert.equal(report.retries.maxCostMicroUsd, null)
    assert.equal(report.maxRequests, 672)
    assert.ok(report.blockers.includes('unknown-price'))
  }
  const free = preview({ price: zero }, 0)
  assert.equal(free.priceStatus, 'free')
  assert.equal(free.maxCostMicroUsd, 0)
})

test('inclusive $24 warning and $30 stop use the whole plan and round up per attempt', () => {
  function at(rate: string, code: number) {
    return preview({
      price: { ...price, perRequestMicroUsd: 0, usdPerMillion: { input: rate, output: rate, cacheRead: '0', cacheWrite: '0' } },
      calls: { main: { requests: 1, maxRetries: 0, maxInputTokens: 10000, maxOutputTokens: 2500 }, title: null, auxiliary: null },
    }, code)
  }
  assert.equal(at('19.9999', 0).budgetStatus, 'ok')
  const warning = at('20', 0)
  assert.equal(warning.maxCostMicroUsd, 24_000_000)
  assert.equal(warning.budgetStatus, 'warning')
  assert.equal(at('24.9999', 0).budgetStatus, 'warning')
  const stop = at('25', 1)
  assert.equal(stop.maxCostMicroUsd, 30_000_000)
  assert.equal(stop.budgetStatus, 'hard-stop')
  assert.ok(stop.blockers.includes('hard-stop'))
  assert.equal(at('25.000001', 1).maxCostMicroUsd, 312501 * 96)
})

test('credential absence blocks a priced plan without hiding costs or counting repeats as independent clusters', () => {
  const questions = plan.questions.map(q => ({ ...q, clusterId: 'same-source' }))
  const report = preview({ credentialEnv: ['MESH_TEST_KEY', 'MESH_OTHER_KEY'] }, 1, { ...plan, questions })
  assert.equal(report.sample.clusters, 1)
  assert.equal(report.credentials[1].present, false)
  assert.deepEqual(report.blockers, ['missing-credential'])
  assert.equal(report.maxCostMicroUsd, 30007 * 96)
})

test('tree request and token overflow block execution, even when caused only by retries', () => {
  const report = preview({}, 1, { ...plan, limits: { ...plan.limits, requests: 6, tokens: 6499 } })
  assert.ok(report.blockers.includes('request-limit'))
  assert.ok(report.blockers.includes('token-limit'))
})

test('reject unsupported routes, invalid counts, unsafe totals, secret fields and live flags without echo', () => {
  for (const patch of [
    { model: 'other' }, { price: { ...price, model: 'other' } },
    { credentialEnv: [] }, { credentialEnv: ['X=bad-input-never-echo'] },
    { apiKey: 'bad-input-never-echo' }, { power: { ...power, target: 1.1 } },
    { price: { ...price, perRequestMicroUsd: -1 } },
    { calls: { ...calls, main: { ...main, requests: 1.5 } } },
    { calls: { ...calls, main: { ...main, maxRetries: Number.MAX_SAFE_INTEGER } } },
  ]) preview(patch, 2)
  preview({}, 2, { ...plan, orderSeed: 'bad-input-never-echo' })
  preview({}, 2, plan, ['--holdout'])
  preview({}, 2, plan, ['--sha256', '0'.repeat(64)])
})
