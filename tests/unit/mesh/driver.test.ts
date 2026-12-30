import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { generate, register, type Fixture } from '../../../experiments/mesh/corpus/index.ts'
import { simulate, type ArmDriver, type ArmHost } from '../../../experiments/mesh/driver.ts'
import { scriptDrivers } from '../../../experiments/mesh/stubs.ts'
import { arms, fixture, gates } from './cases.ts'
import { analyze, makePlan } from './subject.ts'

function pilot(families: Fixture['family'][] = ['counterexample', 'serial', 'parallel']) {
  const fixtures = families.map((family, i) => generate(family, 'private-test-' + i))
  const manifest = {
    ...fixture(1), version: 2, phase: 'pilot', questions: fixtures.map(register),
    counterexampleInjection: { mode: 'external-time', atMs: 60_000 },
  }
  return { manifest, fixtures, registeredSha256: makePlan(manifest).sha256, drivers: scriptDrivers }
}

function frozen(value: unknown) {
  if (!value || typeof value !== 'object') return
  assert.ok(Object.isFrozen(value))
  for (const child of Object.values(value)) frozen(child)
}

test('pilot replays v2 order, blind grades and bootstrap with immutable, non-billable output', () => {
  const input = pilot()
  const result = simulate(input)
  const { rows, traces, report, plan } = result
  assert.equal(result.mode, 'stub/simulation')
  assert.match(result.notice, /模型性能/)
  assert.equal(result.issuedRequests, 0)
  assert.equal(result.actualCostMicroUsd, 0)
  assert.equal(rows.length, 72)
  assert.deepEqual(rows.slice(0, 8).map(r => r.arm), ['S', 'N', 'no-board', 'M', 'fixed', 'tree', 'P', 'text'])
  assert.deepEqual(rows.map(({ questionId, seed, arm }) => [questionId, seed, arm]),
    makePlan(input.manifest).blocks.flatMap(b => b.order.map(arm => [b.questionId, b.seed, arm])))
  assert.ok(rows.every(r => r.planSha256 === input.registeredSha256 && r.outcome === 'success'))
  assert.ok(rows.every(r => r.costMicroUsd === 5 * r.usage.tokens && r.usage.tokens > 0))
  assert.deepEqual(plan, makePlan(input.manifest))
  assert.deepEqual(report, analyze(input.manifest, input.registeredSha256, rows))
  assert.deepEqual(report.bootstrap, { unit: 'source-cluster', clusterCount: 3, draws: 100_000, confidence: 0.99 })
  assert.equal(report.v2?.cost.N.estimateRatio, null) // corpus v1 has no recovery tasks
  assert.equal(report.reason, 'unverified-gates')
  assert.equal(report.canClaimFivePoints, false)
  assert.equal(report.byArm.M.costPerSuccess, rows.filter(r => r.arm === 'M').reduce((n, r) => n + r.costMicroUsd!, 0) / 9)
  assert.ok(traces.slice(0, 24).every(t => t.grade.corrected && t.grade.discovered && t.grade.received))
  assert.ok(traces.slice(24).every(t => t.injection === null))
  frozen(result)
  assert.ok(!Object.isFrozen(input.fixtures[0]))
  assert.equal(JSON.stringify(simulate({ ...input, fixtures: input.fixtures.toReversed() })), JSON.stringify(result))
  const json = JSON.stringify(result)
  for (const fixture of input.fixtures) {
    assert.ok(!json.includes(fixture.brief.index[0].id))
    assert.ok(!json.includes(fixture.brief.task))
  }
})

test('all eight stubs exercise different deployment, routing and repeated read costs', () => {
  const { rows, traces } = simulate(pilot(['parallel']))
  function cell(arm: typeof arms[number]) {
    const i = rows.findIndex(r => r.arm === arm)
    return { ...rows[i].usage, ...traces[i] }
  }
  assert.equal(cell('S').spawns, 0)
  assert.equal(cell('S').concurrency, 1)
  assert.equal(cell('S').reads, 6)
  for (const arm of arms.slice(1)) assert.ok(cell(arm).spawns > 0 && cell(arm).concurrency > 1)
  assert.ok(cell('N').requests > cell('P').requests)
  assert.ok(cell('M').requests > cell('no-board').requests)
  assert.ok(cell('tree').requests > cell('no-board').requests)
  assert.ok(cell('text').repeatReads > cell('no-board').repeatReads)
  assert.ok(cell('text').readBytes > cell('no-board').readBytes)
  assert.notEqual(cell('fixed').spawns, cell('no-board').spawns)
  assert.deepEqual(cell('S').messages, [])
  assert.deepEqual(cell('no-board').readsByMember, [0, 3, 3])
  assert.deepEqual(cell('fixed').readsByMember, [0, 2, 2, 2])
  const paths = (arm: typeof arms[number]) => cell(arm).messages.map(m => [m.from, m.to, m.via])
  assert.deepEqual(paths('no-board'), [[1, 2, 'ref'], [2, 0, 'ref']])
  assert.deepEqual(paths('M'), paths('no-board'))
  assert.deepEqual(paths('tree'), [[1, 0, 'ref'], [0, 2, 'ref'], [2, 0, 'ref']])
  assert.deepEqual(paths('text'), [[1, 2, 'text'], [2, 0, 'text']])
  assert.deepEqual(paths('fixed'), [[1, 0, 'ref'], [2, 0, 'ref'], [3, 0, 'ref']])
  assert.deepEqual(paths('P'), [[1, 2, 'native'], [2, 0, 'native']])
  assert.deepEqual(paths('N'), paths('P'))
  assert.ok(cell('text').repeatReads > cell('P').repeatReads)
})

test('a retained host cannot charge a previous cell after its trial closes', () => {
  let previous: ArmHost | undefined
  let refused = 0
  const driver: ArmDriver = () => host => {
    if (previous) {
      try { previous.batch([8], 12) } catch { refused++ }
      try { previous.spawn(1) } catch { refused++ }
    }
    host.batch([1], 10)
    previous = host
  }
  const result = simulate({ ...pilot(['serial']), drivers: { ...scriptDrivers, S: driver } })
  assert.equal(refused, 4)
  for (const row of result.rows.filter(r => r.arm === 'S')) {
    assert.equal(row.usage.tokens, 1)
    assert.equal(row.costMicroUsd, 5)
    assert.equal(row.usage.spawns, 0)
  }
})

test('the first batch boundary after release interrupts the old turn before another blind request', () => {
  const driver: ArmDriver = () => (host, update) => {
    if (update) return host.batch([1], 3)
    host.batch([7], 60_001)
    host.batch([5], 600_000)
  }
  const result = simulate({ ...pilot(['counterexample']), drivers: { ...scriptDrivers, S: driver } })
  const index = result.rows.findIndex(r => r.arm === 'S')
  assert.equal(result.traces[index].injection?.visibleAtMs, 60_001)
  assert.equal(result.rows[index].usage.tokens, 8)
  assert.equal(result.rows[index].usage.elapsedMs, 60_004)
  assert.equal(result.rows[index].outcome, 'failure')
})

test('an idle early answer and a busy root both get one exogenous update, with no hidden input', () => {
  const input = pilot(['counterexample'])
  const fixture = input.fixtures[0]
  const injection = fixture.injection!
  const starts: unknown[] = [], updates: unknown[] = [], guesses: unknown[] = []
  const driver: ArmDriver = context => {
    starts.push(context)
    return (host, update) => {
      if (update) {
        updates.push(update)
        host.batch([2], 10)
      } else {
        guesses.push(host.read(injection.index[0]))
        host.submit(null)
        if (context.arm === 'P') host.batch([3], 60_007)
      }
    }
  }
  const result = simulate({ ...input, drivers: { ...scriptDrivers, S: driver, P: driver } })
  const custom = result.traces.filter(t => t.arm === 'S' || t.arm === 'P')
  assert.equal(custom.length, 6)
  assert.deepEqual(starts, custom.map(({ arm, seed }) => ({ arm, seed, brief: fixture.brief })))
  assert.deepEqual(guesses, custom.map(() => null))
  assert.deepEqual(updates, custom.map(() => ({ index: injection.index })))
  for (const t of custom) {
    const visibleAtMs = t.arm === 'S' ? 60_000 : 60_007
    assert.deepEqual(t.injection, { plannedAtMs: 60_000, openedAtMs: 60_000, rootAtMs: 60_000, visibleAtMs })
    const row = result.rows.find(r => r.seed === t.seed && r.arm === t.arm)!
    assert.equal(row.usage.elapsedMs, visibleAtMs + 10)
    assert.equal(row.usage.readBytes, 0)
    assert.equal(row.outcome, 'failure')
  }
})

test('admission is atomic across the entire tree, with exact limits, timeout and missing charged separately', () => {
  const input = pilot(['serial'])
  const bytes = Buffer.byteLength(JSON.stringify(input.fixtures[0].materials[0].body))
  input.manifest.limits = { tokens: 10, requests: 3, elapsedMs: 20, concurrency: 2, spawns: 2, readBytes: bytes }
  const drive: ArmDriver = ({ arm, brief }) => host => {
    host.spawn(1)
    host.batch([3], 10)
    host.read(brief.index[0])
    switch (arm) {
      case 'S': host.batch([4, 4], 2); break
      case 'N': host.batch([1, 1, 1], 1); break
      case 'P': host.spawn(2); break
      case 'M': host.read(brief.index[0]); break
      case 'tree': host.batch([2], 11); break
      case 'text': host.missing(); break
      case 'fixed': host.batch([2, 2], 3); host.batch([1], 1); break
      case 'no-board': host.spawn(1); host.batch([3, 4], 10); break
    }
    host.submit(null)
  }
  const drivers = Object.fromEntries(arms.map(arm => [arm, drive])) as Record<typeof arms[number], ArmDriver>
  const result = simulate({ ...input, drivers, registeredSha256: makePlan(input.manifest).sha256 })
  const byArm = (arm: typeof arms[number]) => result.rows.find(r => r.arm === arm)!
  for (const arm of ['S', 'N', 'P', 'M'] as const) {
    const row = byArm(arm)
    assert.equal(row.outcome, 'over-budget')
    assert.deepEqual(row.usage, { tokens: 3, requests: 1, elapsedMs: 10, concurrency: 1, spawns: 1, readBytes: bytes })
    assert.equal(row.costMicroUsd, 15)
  }
  assert.equal(byArm('fixed').outcome, 'over-budget')
  assert.equal(byArm('fixed').usage.requests, 3)
  assert.equal(byArm('no-board').outcome, 'failure')
  assert.deepEqual(byArm('no-board').usage, input.manifest.limits)
  assert.equal(byArm('tree').outcome, 'timeout')
  assert.equal(byArm('tree').usage.elapsedMs, 20)
  assert.equal(byArm('tree').costMicroUsd, 25)
  assert.equal(byArm('text').outcome, 'missing')
  assert.equal(byArm('text').costMicroUsd, 15)
  assert.equal(result.report.byArm.text.missing, 3)
  assert.equal(result.report.byArm.text.costPerSuccess, null)
  assert.equal(result.report.byArm.tree.failures, 3)
  assert.equal(result.report.byArm.tree.costPerSuccess, 'unreachable')
  assert.equal(result.report.reason, 'unverified-gates')
})

test('a deadline before release cannot expose a future update or fabricate a price', () => {
  const input = pilot(['counterexample'])
  input.manifest.limits.elapsedMs = 59_999
  input.manifest.maxMicroUsdPerToken = null
  const result = simulate({ ...input, registeredSha256: makePlan(input.manifest).sha256, checks: gates })
  assert.ok(result.rows.every(r => r.outcome === 'timeout' && r.costMicroUsd === null && r.usage.elapsedMs === 59_999))
  assert.ok(result.traces.every(t => t.injection?.openedAtMs === null && t.injection.visibleAtMs === null))
  assert.equal(result.report.decision, 'insufficient')
  assert.equal(result.report.reason, 'exploratory')
  assert.equal(result.report.byArm.S.totalCostMicroUsd, null)
})

test('independent hard gates override even perfect simulated grades', () => {
  const input = pilot(['serial'])
  for (const key of Object.keys(gates)) {
    const { report } = simulate({ ...input, checks: { ...gates, [key]: false } })
    assert.equal(report.byArm.M.rate, 1)
    assert.equal(report.decision, 'reject')
    assert.equal(report.reason, key)
  }
})

test('fail closed before dispatch on an unregistered plan, holdout, bad cluster, fixture or timing', () => {
  const input = pilot()
  let calls = 0
  const driver: ArmDriver = () => { calls++; return () => {} }
  const drivers = { ...scriptDrivers, S: driver }
  const run = (manifest: unknown, fixtures = input.fixtures, registeredSha256 = makePlan(manifest).sha256) =>
    simulate({ manifest, registeredSha256, fixtures, drivers })
  const { manifest, fixtures } = input
  assert.throws(() => run(manifest, fixtures, '0'.repeat(64)), /SHA-256/)
  assert.throws(() => run({ ...manifest, phase: 'holdout' }), /pilot/i)
  assert.throws(() => run(fixture(1)), /v2/i)
  assert.throws(() => run(manifest, fixtures.slice(0, 2)), /fixture/i)
  assert.throws(() => run(manifest, [...fixtures, fixtures[0]]), /fixture/i)
  assert.throws(() => run({ ...manifest, questions: manifest.questions.map(q => ({ ...q, clusterId: 'fake' })) }), /fixture/i)
  const changed = structuredClone(fixtures)
  changed[2].brief.task = 'tamper'
  assert.throws(() => run(manifest, changed), /fixture/i)
  assert.throws(() => run({ ...manifest, counterexampleInjection: { mode: 'external-time', atMs: 59_000 } }), /injection/i)
  assert.throws(() => run({ ...manifest, counterexampleInjection: { mode: 'equal-time-version', version: 'r3' } }), /injection/i)
  const broken = structuredClone(fixtures)
  broken[0].injection!.index = []
  assert.throws(() => run({ ...manifest, questions: broken.map(register) }, broken), /injection/i)
  const leaked = structuredClone(fixtures)
  leaked[0].brief.index.push(leaked[0].injection!.index[0])
  assert.throws(() => run({ ...manifest, questions: leaked.map(register) }, leaked), /injection/i)
  assert.equal(calls, 0)
})

test('dry-run writes a reproducible standalone result to a new directory only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-stub-'))
  const out = join(dir, 'run')
  const cli = (...args: string[]) => spawnSync(process.execPath,
    ['--import', 'tsx/esm', 'experiments/mesh/simulate.ts', '--out', out, ...args], { encoding: 'utf8' })
  try {
    assert.notEqual(cli().status, 0)
    const ran = cli('--dry-run')
    assert.equal(ran.status, 0, ran.stderr)
    const summary = JSON.parse(ran.stdout)
    const file = join(out, 'result.json')
    const saved = readFileSync(file, 'utf8')
    const result = JSON.parse(saved)
    assert.equal(summary.mode, 'stub/simulation')
    assert.equal(summary.sha256, result.plan.sha256)
    assert.equal(summary.issuedRequests, 0)
    assert.equal(result.rows.length, 72)
    assert.equal(result.mode, 'stub/simulation')
    assert.deepEqual(result.report, analyze(result.plan.manifest, summary.sha256, result.rows, result.checks))
    assert.notEqual(cli('--dry-run').status, 0)
    assert.equal(readFileSync(file, 'utf8'), saved)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('CLI accepts an independently registered v2 pilot with an exact corpus and no partial inputs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-custom-'))
  const out = join(dir, 'run'), plan = join(dir, 'plan.json'), corpus = join(dir, 'corpus.json')
  const { manifest, fixtures } = pilot(['counterexample'])
  const custom = { ...manifest, counterexampleInjection: { mode: 'equal-time-version', version: 'r2' } }
  const sha256 = makePlan(custom).sha256
  const cli = (...args: string[]) => spawnSync(process.execPath,
    ['--import', 'tsx/esm', 'experiments/mesh/simulate.ts', '--dry-run', '--out', out, '--plan', plan, ...args],
    { encoding: 'utf8' })
  try {
    writeFileSync(plan, JSON.stringify(custom))
    writeFileSync(corpus, JSON.stringify(fixtures))
    assert.notEqual(cli('--corpus', corpus).status, 0)
    assert.notEqual(cli('--corpus', corpus, '--sha256', '0'.repeat(64)).status, 0)
    const ran = cli('--corpus', corpus, '--sha256', sha256)
    assert.equal(ran.status, 0, ran.stderr)
    const result = JSON.parse(readFileSync(join(out, 'result.json'), 'utf8'))
    assert.equal(result.plan.sha256, sha256)
    assert.equal(result.rows.length, 24)
    assert.equal(result.traces[0].injection.openedAtMs, 60_000)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
