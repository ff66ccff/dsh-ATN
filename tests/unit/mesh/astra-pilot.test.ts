import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { generate, register, start } from '../../../experiments/mesh/corpus/index.ts'

const root = 'experiments/mesh/astra-pilot/'
const config = () => JSON.parse(readFileSync(root + 'pilot.json', 'utf8'))
const subject = () => import('../../../experiments/mesh/astra-pilot/protocol.ts')
const seeds = ['a', 'b', 'c', 'd'].map(s => s.repeat(64))
const route = 'ccs-pirte-copy/gpt-6.3-astra'

function cli(status: number, ...args: string[]) {
  const guard = 'globalThis.fetch = () => { throw Error("unexpected network") }'
  const result = spawnSync(process.execPath, [
    '--import', 'data:text/javascript,' + encodeURIComponent(guard), '--import', 'tsx/esm', root + 'cli.ts', ...args,
  ], { encoding: 'utf8' })
  assert.doesNotMatch(result.stdout + result.stderr, /never-echo/)
  assert.equal(result.status, status, result.stderr)
  const report = JSON.parse(status === 2 ? result.stderr : result.stdout)
  if (status !== 0) {
    assert.equal(report.issuedRequests, 0)
    assert.equal(report.executable, false)
  }
  return report
}

test('the public offline entry point blocks paid work and never produces a T6 decision', () => {
  const report = cli(1, '--dry-run')
  assert.equal(report.mode, 'offline-protocol')
  assert.equal(report.model, route)
  assert.equal(report.reasoning, 'max')
  assert.equal(report.concurrency, 8)
  assert.equal(report.runs, 24)
  assert.equal(report.maxRequests, 192)
  assert.equal(report.maxTokens, 1_572_864)
  assert.equal(report.maxCostMicroUsd, null)
  assert.equal(report.budgetStatus, 'unknown')
  assert.ok(report.blockers.includes('unknown-price'))
  assert.ok(report.blockers.includes('unknown-ledger'))
  assert.ok(report.blockers.includes('live-adapter-unverified'))
  assert.equal(report.retentionEligible, false)
  assert.equal('decision' in report, false)
  assert.equal(cli(0, '--schema').additionalProperties, false)
  cli(2, '--live', 'never-echo')
  cli(2, '--dry-run', '--holdout')
})

test('reject protocol drift, extra tools, other routes, retries, native labels and new inputs', async () => {
  const { preview } = await subject()
  const c = config()
  for (const patch of [
    { provider: 'other' }, { model: 'other' }, { reasoning: 'high' }, { concurrency: 9 },
    { phase: 'holdout' }, { tools: ['shell'] }, { arms: ['S', 'N', 'P', 'M'] },
    { arms: { ...c.arms, 'solo-one': 2 } }, { actionProtocol: 'native-team' },
    { seeds: [17, 31] }, { families: ['recovery'] }, { orderSeed: 1 },
    { injection: { ...c.injection, atMs: 59_999 } },
    { limits: { ...c.limits, maxRetries: 1 } }, { limits: { ...c.limits, requestMs: 0 } },
    { price: { ...c.price, model: 'other' } }, { budget: { ...c.budget, hardStopMicroUsd: 30_000_001 } },
    { credential: 'never-echo' },
  ]) assert.throws(() => preview({ ...c, ...patch }))
})

test('per-attempt rounding, cache ceiling, prior spend and reservations count toward inclusive stops', async () => {
  const { preview } = await subject()
  const c = config()
  const price = {
    model: route, costKnown: true, perRequestMicroUsd: 1,
    usdPerMillion: { input: '1', cacheRead: '0', cacheWrite: '2', output: '3.000001' },
  }
  const total = 192 * (20_481 + 1)
  const check = (exposure: number) => preview({
    ...c, price, budget: { ...c.budget, spentMicroUsd: exposure - total - 1, reservedMicroUsd: 1 },
  })
  assert.equal(check(23_999_999).maxCostMicroUsd, total)
  assert.equal(check(23_999_999).budgetStatus, 'ok')
  assert.equal(check(24_000_000).budgetStatus, 'warning')
  assert.equal(check(29_999_999).budgetStatus, 'warning')
  assert.equal(check(30_000_000).budgetStatus, 'hard-stop')
  assert.ok(check(30_000_000).blockers.includes('hard-stop'))
  assert.equal(check(1 + total).executable, false)
  assert.equal(preview({ ...c, price }).budgetStatus, 'unknown')
  assert.equal(preview({ ...c, price: { ...price, perRequestMicroUsd: null } }).maxCostMicroUsd, null)
  assert.throws(() => preview({ ...c, price, budget: {
    ...c.budget, spentMicroUsd: Number.MAX_SAFE_INTEGER, reservedMicroUsd: 1,
  } }))
})

test('three waves pair both solo arms on four identical fixtures from three source clusters', async () => {
  const { freezePilot } = await subject()
  const c = config()
  const frozen = freezePilot(c, seeds)
  assert.deepEqual(frozen, freezePilot(c, seeds))
  assert.notEqual(frozen.sha256, freezePilot(c, seeds.toReversed()).sha256)
  assert.notEqual(frozen.sha256, freezePilot({ ...c, budget: { ...c.budget, spentMicroUsd: 1 } }, seeds).sha256)
  assert.throws(() => freezePilot(c, seeds.slice(1)))
  assert.throws(() => freezePilot(c, seeds.with(1, seeds[0])))
  const { questions, waves, prompts } = frozen.manifest
  const families = ['serial', 'parallel', 'counterexample', 'counterexample'] as const
  assert.deepEqual(questions, families.map((family, i) => register(generate(family, seeds[i]))))
  assert.equal(new Set(questions.map(q => q.clusterId)).size, 3)
  assert.equal(waves.length, 3)
  for (const [i, wave] of waves.entries()) {
    assert.equal(wave.length, 8)
    const first = []
    for (const q of questions) {
      const pair = wave.filter(cell => cell.questionId === q.id)
      assert.deepEqual(pair.map(cell => cell.seed), [[17, 31, 47][i], [17, 31, 47][i]])
      assert.deepEqual(pair.map(cell => cell.arm).sort(), ['solo-batch', 'solo-one'])
      first.push(pair[0].arm)
    }
    assert.equal(first.filter(arm => arm === 'solo-one').length, 2)
  }
  assert.equal(prompts['solo-one'].replace('1', '6'), prompts['solo-batch'])
  const published = JSON.stringify(frozen)
  for (const secret of [...seeds, 'oracle', 'materials', 'renderCount', 'supersedes']) {
    assert.ok(!published.includes(secret))
  }
})

test('strict text actions preserve the read boundary and never accept an injected transcript', async () => {
  const { parseAction } = await subject()
  const f = generate('serial', seeds[0])
  assert.equal(f.family, 'serial')
  const trial = start(f, register(f).sha256)
  const read = (refs: unknown[]) => JSON.stringify({ action: 'read', refs })
  const batch = read(f.oracle.sources)
  assert.throws(() => parseAction('solo-one', batch))
  assert.equal(parseAction('solo-batch', batch).action, 'read')
  const ref = trial.brief.index[0]
  for (const bad of [
    'prefix' + read([ref]), read([]), read(Array(7).fill(ref)), read([{ ...ref, grant: true }]),
    '{"action":"submit","answer":{"x":1,"\\u0078":2}}',
    '{"action":"submit","answer":{},"history":[]}', '{"action":"invite"}',
    JSON.stringify({ action: 'submit', answer: { content: '文'.repeat(6000) } }),
  ]) assert.throws(() => parseAction('solo-batch', bad))
  for (const source of f.oracle.sources) {
    const action = parseAction('solo-one', read([source]))
    assert.equal(action.action, 'read')
    assert.ok(trial.read(action.refs[0]))
  }
  const result = parseAction('solo-one', JSON.stringify({ action: 'submit', answer: f.oracle }))
  assert.equal(result.action, 'submit')
  assert.equal(trial.submit(result.answer), undefined)
  assert.deepEqual(trial.finish(), { outcome: 'success' })
})

test('offline freeze uses a new directory, verifies external registration and redacts invalid input', t => {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-astra-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const out = join(dir, 'freeze')
  const report = cli(1, '--dry-run', '--out', out)
  const manifest = join(out, 'manifest.json')
  const before = readFileSync(manifest, 'utf8')
  const privateSeeds = JSON.parse(readFileSync(join(out, 'private-seeds.json'), 'utf8'))
  for (const seed of privateSeeds) assert.ok(!JSON.stringify(report).includes(seed) && !before.includes(seed))
  const verify = ['--dry-run', '--verify', out, '--sha256', report.sha256]
  assert.match(report.sha256, /^[0-9a-f]{64}$/)
  assert.equal(cli(1, ...verify).sha256, report.sha256)
  cli(2, '--dry-run', '--out', out)
  assert.equal(readFileSync(manifest, 'utf8'), before)
  cli(2, ...verify.with(-1, '0'.repeat(64)))
  cli(2, '--dry-run', '--verify', out)
  writeFileSync(manifest, before.replace('solo-one', 'never-echo'))
  cli(2, ...verify)
  const bad = join(dir, 'bad.json')
  writeFileSync(bad, JSON.stringify({ ...config(), credential: 'never-echo' }))
  cli(2, '--dry-run', '--config', bad)
})

test('explicit unpriced pilot removes only monetary gates and freezes equal limits', async t => {
  const { preview, freezePilot } = await subject()
  const c = config()
  const pricingMode = 'unlimited-unpriced'
  const input = { ...c, pricingMode }
  const report = preview(input)
  assert.equal(report.pricingMode, pricingMode)
  assert.equal(report.pricingAllowed, true)
  assert.equal(report.costClaimsAllowed, false)
  assert.equal(report.retentionEligible, false)
  assert.deepEqual(report.blockers, ['live-adapter-unverified'])
  assert.equal(report.maxCostMicroUsd, null)
  assert.equal(report.exposureMicroUsd, null)
  assert.equal(report.priceStatus, 'unknown')
  assert.equal(report.budgetStatus, 'unpriced')
  assert.equal(preview(c).pricingAllowed, false)
  assert.throws(() => preview({ ...input, pricingMode: 'other' }))
  for (const patch of [{ concurrency: 7 }, { reasoning: 'high' }, { model: 'other' },
    ...['requests', 'maxInputTokens', 'maxOutputTokens', 'requestMs', 'elapsedMs'].map(key => ({
      limits: { ...c.limits, [key]: c.limits[key] + 1 },
    }))]) assert.throws(() => preview({ ...input, ...patch }))
  const frozen = freezePilot(input, seeds)
  assert.notEqual(frozen.sha256, freezePilot(c, seeds).sha256)
  assert.deepEqual(frozen.manifest.config.limits, c.limits)
  const dir = mkdtempSync(join(tmpdir(), 'astra-unpriced-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const out = join(dir, 'registration')
  const args = ['--dry-run', '--pricing-mode', pricingMode]
  const reg = cli(0, ...args, '--out', out)
  assert.equal(reg.issuedRequests, 0)
  assert.equal(reg.executable, false)
  assert.equal(reg.pricingAllowed, true)
  assert.equal(JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')).config.pricingMode, pricingMode)
  cli(0, ...args, '--verify', out, '--sha256', reg.sha256)
  cli(2, '--dry-run', '--verify', out, '--sha256', reg.sha256)
  cli(2, '--dry-run', '--pricing-mode', 'typo')
})
