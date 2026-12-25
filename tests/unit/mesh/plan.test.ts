import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { arms, fixture } from './cases.ts'
import { cli, makePlan } from './subject.ts'

test('the same fixture seed replays every question × repeat, different seeds change orders', () => {
  const input = fixture(9, ['serial'])
  const { blocks } = makePlan(input)
  assert.deepEqual(blocks, makePlan(structuredClone(input)).blocks)
  assert.notDeepEqual(blocks, makePlan({ ...input, orderSeed: 0 }).blocks)
  assert.equal(blocks.length, 27)
  for (const { id } of input.questions) {
    const group = blocks.filter((b: { questionId: string }) => b.questionId === id)
    assert.deepEqual(group.map((b: { seed: number }) => b.seed).sort(), [17, 31, 47])
    for (const { order } of group) assert.deepEqual([...order].sort(), [...arms].sort())
    for (const arm of arms) {
      assert.equal(new Set(group.map((b: { order: readonly string[] }) => b.order.indexOf(arm))).size, 3)
    }
  }
})

test('both position counts and pairwise precedence balance for full and partial cycles', () => {
  for (const n of [1, 2, 7, 8, 9, 30]) {
    const { blocks } = makePlan(fixture(n, ['counterexample']))
    for (const a of arms) {
      const counts = arms.map(() => 0)
      for (const { order } of blocks) counts[order.indexOf(a)]++
      assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, a + ' slot imbalance at n=' + n)
      for (const b of arms) {
        if (a === b) continue
        let delta = 0
        for (const { order } of blocks) delta += order.indexOf(a) < order.indexOf(b) ? 1 : -1
        assert.ok(Math.abs(delta) <= 1, a + ' vs ' + b + ' at n=' + n)
      }
    }
  }
})

test('a trusted digest binds the settings, question order and evidence independent of JSON key order', () => {
  const input = fixture(1)
  const plan = makePlan(input)
  assert.match(plan.sha256, /^[a-f0-9]{64}$/)
  assert.equal(makePlan(Object.fromEntries(Object.entries(input).reverse())).sha256, plan.sha256)
  for (const changed of [
    { ...input, orderSeed: 0 }, { ...input, limits: { ...input.limits, requests: 1 } },
    { ...input, protocolSha256: 'a'.repeat(64) }, { ...input, questions: [...input.questions].reverse() },
    { ...input, maxMicroUsdPerToken: null }, { ...input, tier: 'weak' },
  ]) assert.throws(() => makePlan(changed, plan.sha256), /SHA-256/)
  input.questions[0].id = 'replaced'
  assert.equal(plan.manifest.questions[0].id, 'counterexample-0')
  assert.ok(Object.isFrozen(plan.manifest.questions[0]) && Object.isFrozen(plan.blocks[0].order))
})

test('reject duplicate identities or content, mutable thresholds, malformed and unbounded plans', () => {
  const input = fixture(1)
  const [one, two] = input.questions
  for (const patch of [
    { questions: [] }, { questions: [one, { ...two, id: one.id }] },
    { questions: [one, { ...two, sha256: one.sha256 }] }, { questions: [{ ...one, sha256: 'x' }] },
    { seeds: [17, 17, 47] }, { minPerFamily: 1 }, { confidence: 0.8 }, { orderSeed: -1 },
    { limits: { ...input.limits, requests: 0 } }, { limits: { ...input.limits, tokens: 1.5 } },
    { maxMicroUsdPerToken: -1 }, { maxMicroUsdPerToken: Number.MAX_SAFE_INTEGER },
  ]) assert.throws(() => makePlan({ ...input, ...patch }), JSON.stringify(patch))
})

test('CLI previews all runs and conservative tree totals, rejects holdout and reports absent pricing as unknown', t => {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-preview-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'sample.json')
  const input = fixture(1)
  const invoke = (...args: string[]) => spawnSync(process.execPath,
    ['--import', 'tsx/esm', cli, '--plan', path, ...args], { encoding: 'utf8' })
  writeFileSync(path, JSON.stringify(input))
  const result = invoke('--dry-run')
  assert.equal(result.status, 0, result.stderr)
  const preview = JSON.parse(result.stdout)
  assert.equal(preview.runs, 96)
  assert.equal(preview.maxRequests, 6144)
  assert.equal(preview.maxTokens, 11520000)
  assert.equal(preview.maxCostMicroUsd, 57600000)
  assert.equal(preview.issuedRequests, 0)
  assert.equal(preview.sha256, makePlan(input).sha256)
  for (const args of [[], ['--holdout'], ['--dry-run', '--holdout'], ['--dry-run', '--sha256', '0'.repeat(64)]]) {
    assert.notEqual(invoke(...args).status, 0)
  }
  writeFileSync(path, JSON.stringify({ ...input, maxMicroUsdPerToken: null }))
  assert.equal(JSON.parse(invoke('--dry-run').stdout).maxCostMicroUsd, null)
})
