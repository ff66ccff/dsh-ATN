import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { generate, register } from '../../../experiments/mesh/corpus/index.ts'
import { simulate, type ArmDriver } from '../../../experiments/mesh/driver.ts'
import { makePlan, type Arm } from '../../../experiments/mesh/plan.ts'
import { preflight } from '../../../experiments/mesh/preflight.ts'
import { scriptDrivers } from '../../../experiments/mesh/stubs.ts'
import { arms, fixture } from './cases.ts'

const model = 'ccs-pirte-copy/gpt-6.3-astra'
const main = { requests: 10, maxRetries: 0, maxInputTokens: 1000, maxOutputTokens: 500 }
const price = {
  model, costKnown: true, perRequestMicroUsd: 1,
  usdPerMillion: { input: '2', output: '8', cacheRead: '0.25', cacheWrite: '3' },
}
const config = {
  model, profile: 'isolated-stub', dshVersion: '0.4.0-alpha.1', credentialEnv: ['PATH'],
  calls: { main, title: null, auxiliary: null }, price,
  power: { target: 0.8, requiredClustersPerFamily: 30, seed: 20261225 },
}
const fixtures = [generate('serial', 'gate-test')]
const manifest = {
  ...fixture(1), version: 2, phase: 'pilot', questions: fixtures.map(register),
  counterexampleInjection: { mode: 'external-time', atMs: 60_000 },
}
const plan = makePlan(manifest)
const input = { manifest, registeredSha256: plan.sha256, fixtures, drivers: scriptDrivers }
const atFee = (perRequestMicroUsd: number) => ({ ...config, price: { ...price, perRequestMicroUsd } })

test('priced and warning pilots use the registered plan, preserve scripted scores and freeze the check', () => {
  const plain = simulate(input)
  assert.ok(!Object.hasOwn(plain, 'preflight'))
  for (const sidecar of [config, atFee(93_000)]) {
    const result = simulate({ ...input, preflight: sidecar })
    assert.deepEqual(result.preflight, preflight(plan, sidecar))
    assert.equal(result.preflight?.budgetStatus, sidecar === config ? 'ok' : 'warning')
    assert.equal(result.preflight?.maxCostMicroUsd, sidecar === config ? 24 * 10 * 7001 : 24_000_000)
    assert.ok(Object.isFrozen(result.preflight?.credentials[0]))
    assert.deepEqual(result.rows, plain.rows)
    assert.deepEqual(result.report, plain.report)
    assert.equal(result.issuedRequests, 0)
    assert.equal(result.actualCostMicroUsd, 0)
  }
})

test('no driver starts on missing prices, credentials, unknown cost, hard stop or tree overflow', () => {
  let starts = 0
  const driver: ArmDriver = () => { starts++; return () => {} }
  const drivers = Object.fromEntries(arms.map(arm => [arm, driver])) as Record<Arm, ArmDriver>
  const cases = [
    [{ ...config, price: undefined }, 'unknown-price'],
    [{ ...config, price: { ...price, costKnown: false } }, 'unknown-price'],
    [{ ...config, price: { ...price, usdPerMillion: { ...price.usdPerMillion, cacheRead: null } } }, 'unknown-price'],
    [{ ...config, credentialEnv: ['MESH_GATE_TEST_UNSET_47'] }, 'missing-credential'],
    [atFee(118_000), 'hard-stop'], [atFee(118_001), 'hard-stop'],
    [{ ...config, calls: { ...config.calls, main: { ...main, maxRetries: 6 } } }, 'request-limit'],
    [{ ...config, calls: { ...config.calls, main: { ...main, maxInputTokens: 12000 } } }, 'token-limit'],
  ] as const
  for (const [sidecar, blocker] of cases) {
    assert.throws(() => simulate({ ...input, drivers, preflight: sidecar }), (error: unknown) => {
      assert.ok(error instanceof Error && 'report' in error)
      assert.deepEqual(error.report, preflight(plan, sidecar))
      assert.equal(error.report.executable, false)
      assert.ok(error.report.blockers.includes(blocker))
      assert.equal(error.report.issuedRequests, 0)
      return true
    })
  }
  for (const bad of [null, undefined, { ...config, model: 'unsupported' }, { ...config, apiKey: 'never-print' }]) {
    assert.throws(() => simulate({ ...input, drivers, preflight: bad }), /^Error: invalid-preflight$/)
  }
  assert.equal(starts, 0)
})

// Run the actual CLI in a synthetic environment. A successful pass requires a
// presence test even for an empty variable. Reading its value fails the test.
const guard = `
  process.env = new Proxy(process.env, {
    get(target, key) {
      if (key === 'MESH_STUB_KEY') throw new Error('credential read')
      return Reflect.get(target, key)
    },
  })
  globalThis.fetch = () => { throw new Error('network attempted') }
`

function run(sidecar?: object | string, credential = true, extra: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-pilot-check-'))
  const out = join(dir, 'pilot'), path = join(dir, 'check.json')
  const args = ['--import', 'data:text/javascript,' + encodeURIComponent(guard),
    'experiments/mesh/simulate.ts', '--dry-run', '--out', out, ...extra]
  try {
    if (sidecar !== undefined) {
      writeFileSync(path, typeof sidecar === 'string' ? sidecar :
        JSON.stringify({ ...sidecar, credentialEnv: ['MESH_STUB_KEY'] }))
      args.push('--preflight', path)
    }
    const result = spawnSync(process.execPath, args, {
      encoding: 'utf8', env: credential ? { MESH_STUB_KEY: '' } : {},
    })
    const saved = existsSync(out) ? readFileSync(join(out, 'result.json'), 'utf8') : null
    assert.doesNotMatch(result.stdout + result.stderr + saved, /never-print|credential read|network attempted/)
    return { ...result, saved }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('CLI preserves unguarded demo bytes, checks credential presence only and repeats warning runs exactly', () => {
  const plain = run()
  assert.equal(plain.status, 0, plain.stderr)
  assert.equal(createHash('sha256').update(plain.saved!).digest('hex'),
    'f0ca1143e05e8ccb263dba037f30b5f2dd9182350d49645caa53ce5fea0c01d2')
  for (const sidecar of [config, atFee(26_334)]) {
    const result = run(sidecar)
    assert.equal(result.status, 0, result.stderr)
    const summary = JSON.parse(result.stdout)
    const saved = JSON.parse(result.saved!)
    assert.equal(summary.preflight.budgetStatus, sidecar === config ? 'ok' : 'warning')
    assert.equal(summary.preflight.maxCostMicroUsd, saved.preflight.maxCostMicroUsd)
    assert.equal(saved.preflight.sha256, summary.sha256)
    assert.deepEqual(saved.preflight.credentials, [{ name: 'MESH_STUB_KEY', present: true }])
    assert.equal(summary.issuedRequests, 0)
    assert.equal(saved.rows.length, 72)
    if (sidecar !== config) assert.equal(run(sidecar).saved, result.saved)
  }
})

test('CLI blocks before output creation and never falls back to an unchecked run on invalid input', () => {
  for (const [result, blocker] of [
    [run(atFee(34_667)), 'hard-stop'], [run({ ...config, price: null }), 'unknown-price'],
    [run(config, false), 'missing-credential'],
  ] as const) {
    assert.equal(result.status, 1, result.stderr)
    assert.equal(result.saved, null)
    const report = JSON.parse(result.stdout)
    assert.equal(report.executable, false)
    assert.ok(report.blockers.includes(blocker))
    assert.equal(report.simulatedRequests, 0)
    assert.equal(report.issuedRequests, 0)
  }
  for (const result of [run('{"never-print":'), run({ ...config, apiKey: 'never-print' })]) {
    assert.equal(result.status, 2)
    assert.equal(result.saved, null)
    assert.equal(result.stdout, '')
    assert.deepEqual(JSON.parse(result.stderr), {
      error: 'invalid-preflight', executable: false, issuedRequests: 0, simulatedRequests: 0,
    })
  }
})

test('CLI rejects a missing or repeated --preflight instead of silently choosing a passing file', () => {
  for (const result of [
    run(undefined, true, ['--preflight']),
    run(undefined, true, ['--preflight=']),
    run(config, true, ['--preflight', 'experiments/mesh/preflight.example.json']),
  ]) {
    assert.equal(result.status, 2, result.stderr)
    assert.equal(result.saved, null)
    assert.equal(result.stdout, '')
    const error = JSON.parse(result.stderr)
    assert.equal(error.executable, false)
    assert.equal(error.issuedRequests, 0)
    assert.equal(error.simulatedRequests, 0)
  }
})
