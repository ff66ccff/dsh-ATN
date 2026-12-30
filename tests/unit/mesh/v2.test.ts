import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { arms, families, gates } from './cases.ts'
import { cli, analyze, makePlan } from './subject.ts'

const digest = (value: string) => createHash('sha256').update(value).digest('hex')

function fixture(
  n = 30,
  clusterId: (family: typeof families[number], index: number) => string = (_, index) => `source-${index}`,
) {
  return {
    version: 2,
    phase: 'holdout' as const,
    tier: 'strong' as const,
    protocolSha256: digest('synthetic protocol v2'),
    orderSeed: 321,
    seeds: [17, 31, 47] as const,
    minPerFamily: 30,
    maxMicroUsdPerToken: 5 as number | null,
    counterexampleInjection: { mode: 'external-time' as const, atMs: 60_000 },
    limits: { tokens: 120_000, requests: 64, elapsedMs: 600_000, concurrency: 4, spawns: 8, readBytes: 262_144 },
    questions: families.flatMap(family => Array.from({ length: n }, (_, index) => ({
      id: `${family}-${index}`,
      family,
      sha256: digest(`${family}-${index}`),
      clusterId: clusterId(family, index),
    }))),
  }
}

type Input = ReturnType<typeof fixture>
type Row = {
  planSha256: string
  questionId: string
  seed: number
  arm: typeof arms[number]
  outcome: 'success' | 'failure' | 'timeout' | 'over-budget' | 'missing'
  usage: Input['limits']
  costMicroUsd: number | null
}

function trials(input: Input): Row[] {
  const planSha256 = makePlan(input).sha256
  return input.questions.flatMap(question => input.seeds.flatMap(seed => arms.map(arm => ({
    planSha256,
    questionId: question.id,
    seed,
    arm,
    outcome: question.family !== 'counterexample' || arm === 'M' ? 'success' : 'failure',
    usage: { tokens: 100, requests: 1, elapsedMs: 50, concurrency: 1, spawns: 0, readBytes: 10 },
    costMicroUsd: 75,
  } as Row))))
}

function report(input: Input, rows = trials(input), checks: Partial<typeof gates> = gates): any {
  return analyze(input, makePlan(input).sha256, rows, checks)
}

test('v2 plans bind shared source clusters and one external injection schedule', () => {
  const input = fixture()
  const plan = makePlan(input)
  assert.equal(plan.manifest.version, 2)
  assert.equal('clusterId' in plan.manifest.questions[0] ? plan.manifest.questions[0].clusterId : undefined, 'source-0')
  assert.deepEqual(plan.manifest.counterexampleInjection, { mode: 'external-time', atMs: 60_000 })
  assert.throws(() => makePlan({ ...input, counterexampleInjection: { mode: 'external-time', atMs: -1 } }), /injection/i)
  assert.throws(() => makePlan({ ...input, questions: input.questions.map(({ clusterId: _, ...question }) => question) }), /cluster/i)
})

test('v2 CLI records the protocol version and common injection point', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-v2-preview-'))
  try {
    const path = join(dir, 'plan.json')
    const input = fixture(1)
    writeFileSync(path, JSON.stringify(input))
    const result = spawnSync(process.execPath, ['--import', 'tsx/esm', cli, '--plan', path, '--dry-run'], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    const preview = JSON.parse(result.stdout)
    assert.equal(preview.apiVersion, 2)
    assert.deepEqual(preview.counterexampleInjection, input.counterexampleInjection)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('shared source clusters stay whole across question families during resampling', () => {
  const input = fixture(30, () => 'one-source')
  const result = report(input)
  assert.equal(result.v2.resampling.unit, 'source-cluster')
  assert.equal(result.v2.resampling.clusterCount, 1)
  assert.equal(result.v2.primary.N.degenerate, true)
  assert.equal(result.decision, 'insufficient')
})

test('retention and the five-point claim remain separate decisions', () => {
  const input = fixture(100)
  const rows = trials(input)
  const affected = rows.filter(row => row.arm === 'N' && row.questionId.startsWith('counterexample'))
  for (const [index, row] of affected.entries()) row.outcome = index < 63 && index % 3 === 0 ? 'failure' : 'success'
  for (const row of rows) {
    if (row.arm === 'S' && row.questionId === 'counterexample-0' && row.seed === 17) row.outcome = 'success'
    if (row.arm === 'M' && row.questionId.startsWith('serial')) {
      const index = Number(row.questionId.split('-')[1])
      row.costMicroUsd = index % 2 === 0 ? 70 : 80
    }
    if (row.arm === 'S' && row.questionId === 'serial-0' && row.seed === 17) row.outcome = 'failure'
  }
  const result = report(input, rows)
  assert.ok(Math.abs(result.primary.N.estimatePp - 7) < 1e-12)
  assert.ok(result.primary.N.lowerPp! > 0 && result.primary.N.lowerPp! < 5)
  assert.equal(result.decision, 'retain')
  assert.equal(result.canClaimFivePoints, false)
})

test('a v2 confidence lower endpoint at five points cannot support the claim', () => {
  const input = fixture(100)
  const rows = trials(input)
  const controls = rows.filter(row => row.arm === 'S' && row.questionId.startsWith('counterexample'))
  for (const row of controls.slice(39)) row.outcome = 'success'
  for (const row of rows) {
    if (row.arm === 'N' && row.questionId === 'counterexample-0' && row.seed === 17) row.outcome = 'success'
    if (row.arm === 'S' && row.questionId === 'serial-0' && row.seed === 17) row.outcome = 'failure'
    if (row.arm === 'M' && row.questionId.startsWith('serial')) {
      const index = Number(row.questionId.split('-')[1])
      row.costMicroUsd = index % 2 === 0 ? 70 : 80
    }
  }
  const result = report(input, rows)
  assert.equal(result.v2.primary.S.lowerPp, 5)
  assert.equal(result.decision, 'retain')
  assert.equal(result.canClaimFivePoints, false)
})

test('each primary contrast, serial bound and cost ratio has its own confidence gate', () => {
  const input = fixture(100)
  const rows = trials(input)
  for (const row of rows) {
    if (row.arm === 'M' && row.questionId.startsWith('serial')) row.outcome = 'success'
  }
  for (const row of rows) {
    if (row.arm === 'M' && row.questionId.startsWith('counterexample') && Number(row.questionId.split('-')[1]) < 8 && row.seed === 17) {
      row.outcome = 'failure'
    }
    if (row.arm === 'M' && row.questionId.startsWith('serial')) {
      const index = Number(row.questionId.split('-')[1])
      if (index < 8 && row.seed === 17) row.outcome = 'failure'
    }
    if (row.arm === 'M' && row.questionId.startsWith('counterexample')) {
      const index = Number(row.questionId.split('-')[1])
      row.costMicroUsd = index % 2 === 0 ? 60 : 160
    }
  }
  const result = report(input, rows)
  assert.ok(result.v2.primary.N.lowerPp !== null)
  assert.ok(result.v2.primary.S.lowerPp !== null)
  assert.ok(result.v2.serial.lowerPp !== null)
  assert.ok(result.v2.cost.N.upperRatio !== null)
  assert.ok(result.v2.cost.S.upperRatio !== null)
})

test('a confidence-bound serial loss rejects even when the point loss is within three points', () => {
  const input = fixture(100)
  const rows = trials(input)
  const serial = rows.filter(row => row.arm === 'M' && row.questionId.startsWith('serial'))
  for (const [index, row] of serial.entries()) if (index < 24 && index % 3 === 0) row.outcome = 'failure'
  for (const row of rows) {
    if (row.arm === 'N' && row.questionId === 'counterexample-0' && row.seed === 17) row.outcome = 'success'
    if (row.arm === 'S' && row.questionId === 'counterexample-1' && row.seed === 17) row.outcome = 'success'
  }
  const result = report(input, rows)
  assert.ok(result.serialDeltaPp! > -3)
  assert.ok(result.v2.serial.lowerPp! < -3)
  assert.equal(result.decision, 'reject')
  assert.equal(result.reason, 'serial-interval')
})

test('missing observations expose zero sensitivity and unreachable zero-success cost', () => {
  const input = fixture()
  const rows = trials(input).filter(row => !(row.arm === 'S' && row.questionId === 'counterexample-0' && row.seed === 17))
  for (const row of rows) if (row.arm === 'M') row.outcome = 'failure'
  const result = report(input, rows)
  assert.equal(result.byArm.S.missing, 1)
  assert.equal(result.byArm.M.zeroFilledRate, 0)
  assert.equal(result.byArm.M.costPerSuccess, 'unreachable')
  assert.equal(result.decision, 'insufficient')
})

test('hard safety gates take priority over favorable or missing statistics', () => {
  const input = fixture()
  const rows = trials(input)
  for (const key of Object.keys(gates) as Array<keyof typeof gates>) {
    const result = report(input, rows, { ...gates, [key]: false })
    assert.equal(result.decision, 'reject', key)
    assert.equal(result.reason, key, key)
  }
  const empty = report(input, [], { safety: false })
  assert.equal(empty.decision, 'reject')
  assert.equal(empty.reason, 'safety')
})

test('v2 keeps the balanced group order schedule', () => {
  const input = fixture(9, () => 'source')
  const { blocks } = makePlan(input)
  for (const arm of arms) {
    const counts = arms.map(slot => blocks.filter(block => block.order.indexOf(arm) === arms.indexOf(slot)).length)
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 1)
  }
})
