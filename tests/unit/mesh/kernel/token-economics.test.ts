import assert from 'node:assert/strict'
import test from 'node:test'
import {
  compareYieldPerToken, computeEffectiveTokens, estimateReplayCrossover, measureMessageSavings,
  type ModelTierProfile, type TokenWorkload,
} from '../../../../src/mesh/kernel/token-economics.ts'
import { AdaptiveTierTracker } from '../../../../src/mesh/kernel/cascade-policy.ts'

const model: ModelTierProfile = {
  id: 'draft', family: 'deepseek', tier: 'fast', inputWeight: 2, outputWeight: 3,
  cachedInputDiscount: 0.1, maxContextTokens: 1024, priorSuccessByClass: { edit: 0.4 },
  errorCorrelationWith: () => 0,
}
const workload: TokenWorkload = {
  prefixTokens: 100, cacheHitRate: 1, mode: 'append-only',
  turns: [
    { dynamicTokens: 10, outputTokens: 5, cacheHitRate: 0 },
    { dynamicTokens: 20, outputTokens: 4 },
    { dynamicTokens: 7, outputTokens: 1, cacheHitRate: 0.5 },
  ],
}

test('charge the prefix once per turn, replay only earlier suffixes and outputs as input', () => {
  // Charged inputs are 110, 45 and 101. Generated tokens are charged only once.
  assert.equal(computeEffectiveTokens(model, workload), 542)
  assert.equal(computeEffectiveTokens(model, { ...workload, mode: 'isolated' }), 434)
  assert.equal(computeEffectiveTokens({ ...model, cachedInputDiscount: 1 }, workload), 812)
  const hit = { ...workload, turns: [{ dynamicTokens: 0, outputTokens: 0 }] }
  assert.equal(computeEffectiveTokens(model, hit), 20)
  assert.equal(computeEffectiveTokens(model, { ...hit, cacheHitRate: 0 }), 200)
  assert.equal(computeEffectiveTokens({ ...model, cachedInputDiscount: 1 }, hit), 200)
})

test('physical context uses undiscounted prefix, history and reserved output', () => {
  const small = { ...model, maxContextTokens: 124 }
  assert.equal(computeEffectiveTokens(small, { ...workload, mode: 'isolated' }), 434)
  assert.throws(() => computeEffectiveTokens(small, workload), /context/)
  assert.throws(() => computeEffectiveTokens({ ...small, maxContextTokens: 123 },
    { ...workload, mode: 'isolated' }), /context/)
})

test('reject malformed profiles, impossible cache rates, unsafe counts and free work', () => {
  for (const n of [-1, 0, NaN, Infinity]) {
    for (const key of ['inputWeight', 'outputWeight', 'cachedInputDiscount', 'maxContextTokens']) {
      assert.throws(() => computeEffectiveTokens({ ...model, [key]: n }, workload))
    }
  }
  for (const n of [1.01, NaN, -1, Infinity]) {
    assert.throws(() => computeEffectiveTokens({ ...model, cachedInputDiscount: n }, workload))
    assert.throws(() => computeEffectiveTokens(model, { ...workload, cacheHitRate: n }))
    assert.throws(() => computeEffectiveTokens(model, {
      ...workload, turns: [{ dynamicTokens: 1, outputTokens: 0, cacheHitRate: n }],
    }))
  }
  for (const n of [-1, NaN, Infinity, 0.1, 2 ** 53]) {
    assert.throws(() => computeEffectiveTokens(model, { ...workload, prefixTokens: n }))
    assert.throws(() => computeEffectiveTokens(model, {
      ...workload, turns: [{ dynamicTokens: 0, outputTokens: n }],
    }))
  }
  assert.throws(() => computeEffectiveTokens(model, { ...workload, turns: [] }))
  assert.throws(() => computeEffectiveTokens(model, {
    ...workload, prefixTokens: 0, turns: [{ dynamicTokens: 0, outputTokens: 0 }],
  }))
  assert.throws(() => computeEffectiveTokens({ ...model, inputWeight: Number.MAX_VALUE }, workload))
})

test('compare exact Y/T even when quotients round together or cross products overflow', () => {
  const score = (expectedYield: number | bigint, effectiveTokens: number | bigint) =>
    ({ expectedYield, effectiveTokens })
  const n = 2n ** 80n
  assert.equal(compareYieldPerToken(score(n, n - 1n), score(n + 1n, n)), 1)
  assert.equal(compareYieldPerToken(score(0.1, 0.3), score(1, 3)), 0)
  assert.equal(compareYieldPerToken(score(1e299, 1e300), score(2e299, 1e300)), -1)
  assert.equal(compareYieldPerToken(score(0, 1), score(Number.MIN_VALUE, 2)), -1)
  for (const v of [0, -1, NaN, Infinity, 0n]) {
    assert.throws(() => compareYieldPerToken(score(1, v), score(1, 1)))
    assert.throws(() => compareYieldPerToken(score(1, 1), score(1, v)))
  }
  for (const v of [-1, -1n, NaN, Infinity]) {
    assert.throws(() => compareYieldPerToken(score(v, 1), score(1, 1)))
  }
})

const session = { profile: model, prefixTokens: 100, cacheHitRate: 1, dynamicTokens: 6, outputTokens: 4 }
const replay = { solo: session, specialist: session, setupTokens: 0, coordinationTokensPerTask: 30 }

test('first strict crossover excludes exact ties and reports capacity separately', () => {
  // Replay overhead 10*k*(k-1) ties 30*k at k=4.
  assert.deepEqual(estimateReplayCrossover(replay), { firstCheaper: 5, maxSoloSubtasks: 92 })
  assert.equal(estimateReplayCrossover({ ...replay, setupTokens: 50 }).firstCheaper, 6)
  const cheaper = { ...session, prefixTokens: 0 }
  assert.equal(estimateReplayCrossover({
    ...replay, specialist: cheaper, coordinationTokensPerTask: 0,
  }).firstCheaper, 1)
  const flat = { ...session, dynamicTokens: 0, outputTokens: 0 }
  assert.deepEqual(estimateReplayCrossover({ ...replay, solo: flat, specialist: flat }),
    { firstCheaper: null, maxSoloSubtasks: null })
  assert.equal(estimateReplayCrossover({
    ...replay, solo: flat, specialist: { ...flat, prefixTokens: 50 },
    coordinationTokensPerTask: 0, setupTokens: 40,
  }).firstCheaper, 5)
  assert.equal(estimateReplayCrossover({
    ...replay, coordinationTokensPerTask: 10 ** 13,
  }).firstCheaper, 1_000_000_000_002)
  assert.throws(() => estimateReplayCrossover({ ...replay, setupTokens: -1 }))
  assert.throws(() => estimateReplayCrossover({ ...replay, coordinationTokensPerTask: Infinity }))
})

test('crossover agrees with summing variable-size sessions for different weights and setup costs', () => {
  for (const setupTokens of [0, 15, 100]) {
    for (const cacheHitRate of [0, 0.25, 1]) {
      const specialist = { ...session, cacheHitRate, profile: { ...model, inputWeight: 2.25 } }
      const { firstCheaper } = estimateReplayCrossover({ ...replay, specialist, setupTokens })
      const cost = (s: typeof session, k: number) => computeEffectiveTokens(s.profile, {
        ...s, mode: 'append-only', turns: Array(k).fill(s),
      })
      const expected = Array.from({ length: 100 }, (_, i) => i + 1).find(k =>
        cost(session, k) > setupTokens + k * (30 + cost(specialist, 1)))
      assert.equal(firstCheaper, expected)
    }
  }
})

const message = {
  raw: '界'.repeat(40), pointer: '[source:ref@3]', recipients: 4,
  encode: (s: string) => Array.from(s, c => c.codePointAt(0)!),
  prefix: { expected: 'abc', nextPrompt: 'abc variable' },
}

test('broadcast savings use host tokenization and UTF-8 independently, including negative savings', () => {
  const result = measureMessageSavings(message)
  assert.equal(result.tokensSaved, 4 * (40 - 14))
  assert.equal(result.bytesSaved, 4 * (120 - 14))
  assert.equal(result.stablePrefixTokens, 3)
  assert.deepEqual(result.warnings, [])
  assert.equal(measureMessageSavings({ ...message, raw: 'x' }).tokensSaved, -52)
  for (const recipients of [-1, 0, 0.5, Infinity, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => measureMessageSavings({ ...message, recipients }))
  }
  for (const pointer of ['raw', '[source:x]', '[source:x@]', '[source:conflict@2] more']) {
    assert.throws(() => measureMessageSavings({ ...message, pointer }))
  }
})

test('detect both dynamic insertions and token boundary changes in a shared prefix', () => {
  for (const nextPrompt of ['a!bc', 'a']) {
    const result = measureMessageSavings({ ...message, prefix: { expected: 'abc', nextPrompt } })
    assert.equal(result.stablePrefixTokens, 1)
    assert.deepEqual(result.warnings, ['prefix-invalidated'])
  }
  const result = measureMessageSavings({
    ...message, encode: s => s === 'abc' ? [1, 2] : [1, 3],
  })
  assert.equal(result.stablePrefixTokens, 1)
  assert.deepEqual(result.warnings, ['prefix-invalidated'])
})

test('verified labels update bounded independent posteriors and restore without drift', () => {
  const tracker = new AdaptiveTierTracker(9)
  const pass = (id = 'draft', task = 'edit') => tracker.passRate(id, task, 0.4)
  assert.equal(pass(), 0.4)
  tracker.record('draft', 'edit', { passed: true, review: { verifierId: 'check', escalated: false } })
  assert.equal(pass(), 0.46)
  assert.equal(pass('other'), 0.4)
  assert.equal(pass('draft', 'merge'), 0.4)
  assert.equal(tracker.escalationRate('draft', 'edit', 'check', true, 0.2), 0.18)
  assert.equal(tracker.escalationRate('draft', 'edit', 'check', false, 0.2), 0.2)
  assert.equal(tracker.escalationRate('draft', 'edit', 'other', true, 0.2), 0.2)
  const copy = AdaptiveTierTracker.restore(JSON.parse(JSON.stringify(tracker.snapshot())))
  for (let i = 0; i < 100; i++) {
    const prev = pass()
    const label = { passed: i % 2 === 0, review: { verifierId: 'check', escalated: true } }
    tracker.record('draft', 'edit', label)
    copy.record('draft', 'edit', label)
    assert.ok(Math.abs(pass() - prev) <= 1 / (11 + i))
  }
  assert.deepEqual(copy.snapshot(), tracker.snapshot())
  assert.equal(copy.passRate('draft', 'edit', 0.4), pass())
})

test('tracker rejects invalid weights, labels, corrupt counters and duplicate observations in snapshots', () => {
  for (const n of [0, -1, NaN, Infinity]) assert.throws(() => new AdaptiveTierTracker(n))
  const tracker = new AdaptiveTierTracker(10)
  assert.throws(() => tracker.record('x', 'a', { passed: 1 as unknown as boolean }))
  assert.throws(() => tracker.record('x', 'a', {
    passed: false, review: { verifierId: '', escalated: true },
  }))
  tracker.record('x', 'a', { passed: false })
  const { rows } = tracker.snapshot()
  assert.equal(rows.length, 1)
  assert.throws(() => AdaptiveTierTracker.restore({ weight: 10, rows: [...rows, ...rows] }))
  for (const hits of [-1, 2, Infinity, NaN, 0.5]) {
    assert.throws(() => AdaptiveTierTracker.restore({ weight: 10, rows: [{ ...rows[0], hits }] }))
  }
})

test('decimal exponent notation preserves identical ratios above the safe integer range', () => {
  assert.equal(compareYieldPerToken(
    { expectedYield: 1e30, effectiveTokens: 1e29 },
    { expectedYield: 10n, effectiveTokens: 1n },
  ), 0)
})

test('recovery rejects review counts inconsistent with verified labels', () => {
  const tracker = new AdaptiveTierTracker(10)
  tracker.record('x', 'a', { passed: false, review: { verifierId: 'v', escalated: true } })
  const { weight, rows } = tracker.snapshot()
  assert.throws(() => AdaptiveTierTracker.restore({ weight, rows: [rows[1]] }))
  assert.throws(() => AdaptiveTierTracker.restore({ weight, rows: [rows[0], { ...rows[1], total: 2 }] }))
  assert.throws(() => AdaptiveTierTracker.restore({ weight, rows: [{ ...rows[0], hits: 1 }, rows[1]] }))
})
