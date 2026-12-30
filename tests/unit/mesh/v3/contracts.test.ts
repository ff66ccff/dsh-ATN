import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ArtifactRef, AttemptUsage, BudgetVector, CandidateOutput, ContextCacheSummary, Criterion,
  CriterionVerdict, DeliverySummary, EfficiencySummary, FrozenChecklist, MESH_V3_REMOTE_NAMESPACE,
  MeshV3ControlCommand, MeshV3ControlResult, MeshV3Frame, MeshV3Snapshot, ReliabilitySummary,
  RoutePriceCard, RoutingDecisionView, checkBudgetVector, computeAcceptedYield, computeThreeLedgers,
  parseCandidateOutput,
} from '../../../../src/mesh/v3/contracts.ts'

function criterion(criterionId: string, weight = 1, dependsOn: string[] = []): Criterion {
  return {
    criterionId, effectId: 'effect-' + criterionId, criteriaVersion: 'v1', targetVersion: 'tree-1',
    checkId: 'check-' + criterionId, weight, dependsOn, deadlineMs: 100, revertWindowMs: 20,
  }
}

function verdict(criterionId: string): CriterionVerdict {
  return {
    criterionId, checkId: 'check-' + criterionId, criteriaVersion: 'v1', targetVersion: 'tree-1',
    accepted: true, deliveredAtMs: 100,
  }
}

const a = criterion('a', 2)
const va = verdict('a')
const criteria = [criterion('c', 5, ['b']), a, criterion('b', 3, ['a']), criterion('d')]
const verdicts = [va, verdict('b'), verdict('c'), verdict('d')]

test('the frozen checklist rejects duplicate credit, split effects and post-hoc steps', () => {
  const frozen = FrozenChecklist.parse(criteria)
  assert.ok(Object.isFrozen(frozen) && Object.isFrozen(frozen[0]) && Object.isFrozen(frozen[0].dependsOn))
  assert.throws(() => computeAcceptedYield([a, a], [va], 120))
  assert.throws(() => computeAcceptedYield([a, { ...criterion('copy'), effectId: a.effectId }], [], 120))
  assert.throws(() => computeAcceptedYield([a], [va, va], 120))
  assert.throws(() => computeAcceptedYield([a], [va, verdict('new')], 120))
  for (const key of ['lines', 'messages', 'step', 'weight']) {
    assert.throws(() => computeAcceptedYield([a], [{ ...va, [key]: 1 }], 120))
  }
  assert.equal(computeAcceptedYield(frozen, verdicts, 120), 11)
})

test('criteria require positive finite weights, one version and an acyclic closed graph', () => {
  for (const weight of [0, -1, NaN, Infinity]) assert.throws(() => Criterion.parse({ ...a, weight }))
  for (const dependsOn of [['a'], ['unknown'], ['b', 'b'], ['b']]) {
    assert.throws(() => computeAcceptedYield([{ ...a, dependsOn }, criterion('b', 1, ['a'])], [], 120))
  }
  assert.throws(() => FrozenChecklist.parse([a, { ...criterion('b'), criteriaVersion: 'v2' }]))
  assert.throws(() => computeAcceptedYield([a], [], NaN))
})

test('only an independent verdict for the correct version and on-time delivery survives the window', () => {
  assert.equal(computeAcceptedYield([a], [va], 99), 0)
  assert.equal(computeAcceptedYield([a], [va], 119), 0)
  assert.equal(computeAcceptedYield([a], [va], 120), 2)
  for (const change of [
    { accepted: false }, { deliveredAtMs: 101 }, { checkId: 'other' },
    { targetVersion: 'other' }, { criteriaVersion: 'other' },
  ]) assert.equal(computeAcceptedYield([a], [{ ...va, ...change }], 200), 0)
  assert.throws(() => CriterionVerdict.parse({ ...va, deliveredAtMs: undefined }))
})

test('reverts, regressions and missing prerequisites invalidate all descendants in any order', () => {
  for (const change of [{ revertedAtMs: 110 }, { regressedAtMs: 120 }, { revertedAtMs: 135 }]) {
    assert.equal(computeAcceptedYield(criteria, [{ ...va, ...change }, ...verdicts.slice(1)], 150), 1)
  }
  assert.equal(computeAcceptedYield(criteria, verdicts.slice(1), 150), 1)
  assert.equal(computeAcceptedYield(criteria, [va, { ...verdict('b'), accepted: false }, verdict('c')], 150), 2)
})

const card: RoutePriceCard = {
  routeId: 'fast', priceVersion: 'p1', p_u: 2, p_h: 0.5, p_w: 3, p_o: 4, referenceP0: 2,
}
const usage = {
  uncachedInput: 10, cacheRead: 4, cacheWrite: 2, output: 4, reasoningTokens: 3, totalTokens: 20,
}
const attempt = { attemptId: 'call', routeId: 'fast', priceVersion: 'p1', usage }
const run = { runId: 'run', acceptedYield: 2, attempts: [attempt], toolMicroUsd: 3, computeMicroUsd: 5 }

test('three ledgers use disjoint token buckets, keep reasoning inside output and retain reverted spend', () => {
  const before = computeThreeLedgers([run], [card])
  assert.deepEqual(before, {
    rawTokens: 20, equivalentTokens: 22, modelMicroUsd: 44, toolMicroUsd: 3, computeMicroUsd: 5,
    totalMicroUsd: 52, yPerMillionT: 100_000, yPerMillionTeq: 2_000_000 / 22, yPerUsd: 2_000_000 / 52,
    usageCoverage: 1, missingUsageCount: 0, deterministicZeroTokenShare: 0,
  })
  const acceptedYield = computeAcceptedYield([a], [{ ...va, revertedAtMs: 110 }], 120)
  assert.deepEqual(computeThreeLedgers([{ ...run, acceptedYield }], [card]), {
    ...before, yPerMillionT: 0, yPerMillionTeq: 0, yPerUsd: 0,
  })
  assert.throws(() => AttemptUsage.parse({ ...usage, totalTokens: 23 }))
  assert.throws(() => AttemptUsage.parse({ ...usage, reasoningTokens: 5 }))
  assert.throws(() => AttemptUsage.parse({ ...usage, cacheRead: 8 }))
})

test('price versions, retries and stream replacement settle once, with rounding only after aggregation', () => {
  const retry = { ...attempt, attemptId: 'retry', priceVersion: 'p2' }
  const cards = [card, { ...card, priceVersion: 'p2', p_o: 5 }]
  const result = computeThreeLedgers([{ ...run, attempts: [
    { ...attempt, phase: 'stream', usage: { totalTokens: 7 } }, attempt, retry,
  ] }], cards)
  assert.equal(result.rawTokens, 40)
  assert.equal(result.modelMicroUsd, 92)
  assert.equal(result.equivalentTokens, 46)
  assert.throws(() => computeThreeLedgers([{ ...run, attempts: [attempt, attempt] }], cards))
  assert.throws(() => computeThreeLedgers([run, run], [card]))
  assert.throws(() => computeThreeLedgers([run], [card, card]))
  assert.throws(() => computeThreeLedgers([run], [cards[1]]))
  assert.throws(() => computeThreeLedgers([run], [card, { ...cards[1], referenceP0: 3 }]))
  const fractional = { ...card, p_u: 0.04, p_h: 0, p_w: 0, p_o: 0 }
  assert.equal(computeThreeLedgers([{ ...run, attempts: [attempt, { ...attempt, attemptId: 'b' }] }],
    [fractional]).modelMicroUsd, 1)
  const half = { ...attempt, usage: { uncachedInput: 50, cacheRead: 0, cacheWrite: 0, output: 0 } }
  const precise = computeThreeLedgers([{ ...run, attempts: [half] }], [{ ...card, p_u: 0.29 }])
  assert.equal(precise.modelMicroUsd, 15)
  assert.equal(precise.equivalentTokens, 7.25)
})

test('missing and stream-only usage suppress unknown totals but retain coverage and independent charges', () => {
  for (const other of [{ usage: null }, { usage: undefined }, { phase: 'stream' as const }]) {
    const result = computeThreeLedgers([{ ...run, attempts: [attempt, { ...attempt, attemptId: 'b', ...other }] }], [card])
    assert.deepEqual(result, {
      rawTokens: null, equivalentTokens: null, modelMicroUsd: null, toolMicroUsd: 3, computeMicroUsd: 5,
      totalMicroUsd: null, yPerMillionT: null, yPerMillionTeq: null, yPerUsd: null,
      usageCoverage: 0.5, missingUsageCount: 1, deterministicZeroTokenShare: 0,
    })
  }
  const totalOnly = computeThreeLedgers([{ ...run, attempts: [{ ...attempt, usage: { totalTokens: 12 } }] }], [card])
  assert.equal(totalOnly.rawTokens, 12)
  assert.equal(totalOnly.usageCoverage, 1)
  assert.equal(totalOnly.yPerMillionT, 2_000_000 / 12)
  assert.equal(totalOnly.totalMicroUsd, null)
  assert.equal(totalOnly.equivalentTokens, null)
  assert.equal(totalOnly.yPerUsd, null)
})

test('deterministic delivery enters the pooled numerator and zero denominators yield N/A', () => {
  const local = { ...run, runId: 'local', attempts: [] }
  const only = computeThreeLedgers([local], [])
  assert.equal(only.rawTokens, 0)
  assert.equal(only.totalMicroUsd, 8)
  assert.equal(only.deterministicZeroTokenShare, 1)
  assert.equal(only.usageCoverage, 1)
  assert.deepEqual([only.yPerMillionT, only.yPerMillionTeq, only.yPerUsd], [null, null, null])
  const both = computeThreeLedgers([run, local], [card])
  assert.equal(both.deterministicZeroTokenShare, 0.5)
  assert.equal(both.yPerMillionT, 200_000)
  const free = computeThreeLedgers([run], [{ ...card, p_u: 0, p_h: 0, p_w: 0, p_o: 0 }])
  assert.equal(free.rawTokens, 20)
  assert.equal(free.equivalentTokens, 0)
  assert.equal(free.yPerMillionTeq, null)
  assert.equal(free.yPerUsd, 250_000)
})

test('negative, non-finite, unsafe and incomplete measurements are never silently normalized', () => {
  for (const invalid of [-1, NaN, Infinity]) {
    assert.throws(() => computeThreeLedgers([{ ...run, acceptedYield: invalid }], [card]))
    assert.throws(() => computeThreeLedgers([{ ...run, toolMicroUsd: invalid }], [card]))
    assert.throws(() => computeThreeLedgers([run], [{ ...card, p_h: invalid }]))
    assert.throws(() => AttemptUsage.parse({ ...usage, output: invalid }))
  }
  assert.throws(() => AttemptUsage.parse({ totalTokens: 10, output: 2 }))
  assert.throws(() => AttemptUsage.parse({ totalTokens: Number.MAX_SAFE_INTEGER + 1 }))
  assert.throws(() => computeThreeLedgers([run], [{ ...card, referenceP0: 0 }]))
  assert.throws(() => computeThreeLedgers([run], [{ ...card, p_o: Number.MAX_VALUE }]))
})

test('§2 split and escalation examples reverse direction at equal yield', () => {
  function tokens(input: number) {
    const usage = { uncachedInput: input, cacheRead: 0, cacheWrite: 0, output: 0 }
    return computeThreeLedgers([{ ...run, attempts: [{ ...attempt, usage }] }], [card]).rawTokens!
  }
  for (const [growth, solo, split] of [[400, 19_200, 14_300], [40, 9_120, 9_980]]) {
    assert.equal(tokens(8 * 1000 + 28 * growth), solo)
    assert.equal(tokens(2 * (4 * 1000 + 6 * growth + 300) + 900), split)
  }
  const direct = tokens(5000)
  const cascade = (q: number) => tokens(2000) + q * tokens(6000)
  assert.deepEqual([cascade(0.25), cascade(0.5), cascade(0.75), cascade(1)], [3500, direct, 6500, 8000])
})

const zero = { tokens: 0, microUsd: 0, requests: 0 }
const part = { tokens: 2000, microUsd: 10, requests: 1 }
const cap = { tokens: 8000, microUsd: 40, requests: 4 }

test('all three budget coordinates include existing holds and the unheld tail exactly once', () => {
  assert.equal(checkBudgetVector(part, part, part, part, cap), true)
  assert.equal(checkBudgetVector(zero, cap, zero, zero, cap), true)
  for (const key of ['tokens', 'microUsd', 'requests'] as const) {
    assert.equal(checkBudgetVector(part, part, part, { ...part, [key]: part[key] + 1 }, cap), false)
    for (const invalid of [-1, NaN, Infinity, 0.5]) {
      assert.throws(() => checkBudgetVector(zero, part, { ...part, [key]: invalid }, part, cap))
    }
  }
  assert.throws(() => BudgetVector.parse({ ...part, held: 1 }))
})

const range = { start: 2, end: 10 }
const ref = ArtifactRef.parse({ artifactId: 'artifact', version: 'v1', range, scope: 'scope', digest: 'abc123' })
const evidence = [{ refId: 'e1', range }]
const finding = { kind: 'finding', criterionId: 'a', factType: 'present', evidence }
const objection = { kind: 'objection', criterionId: 'a', checkId: 'check-a', evidence }
const plan = { kind: 'plan', goals: [{ goalId: 'g', criterionId: 'a', interfaces: ['i'], dependsOn: [], scope: 's' }] }
const edit = { kind: 'edit', targetAlias: 'doc', baseObject: 'base', range, text: 'replacement' }
const insufficient = { kind: 'insufficient', criterionId: 'a', missing: 'evidence' }

test('five bounded, mutually exclusive output shapes reject raw claims and nested unknown fields', () => {
  for (const candidate of [finding, objection, plan, edit, insufficient]) {
    assert.deepEqual(CandidateOutput.parse(candidate), candidate)
    assert.throws(() => CandidateOutput.parse({ ...candidate, claim: 'unverified' }))
  }
  for (const bad of [
    { ...finding, evidence: [] }, { ...finding, evidence: ['raw'] }, { ...finding, evidence: [ref] },
    { ...finding, checkId: 'c' }, { ...finding, evidence: [{ ...evidence[0], owned: true }] },
    { ...objection, evidence: undefined }, { ...plan, goals: [{ ...plan.goals[0], weight: 2 }] },
    { ...edit, range: { start: 5, end: 4 } }, { ...edit, targetAlias: '../doc' },
    { ...edit, text: 'x'.repeat(100_000) }, { ...insufficient, missing: 'anything' },
  ]) assert.throws(() => CandidateOutput.parse(bad))
})

test('only invocation-local evidence within the authorized immutable pointer range is accepted', () => {
  assert.ok(Object.isFrozen(ref) && Object.isFrozen(ref.range))
  assert.throws(() => ArtifactRef.parse({ ...ref, digest: '' }))
  const owned = new Map([['e1', ref]])
  for (const candidate of [finding, objection]) {
    assert.deepEqual(parseCandidateOutput(candidate, owned), candidate)
    assert.throws(() => parseCandidateOutput(candidate, new Map()), /evidence-not-owned/)
    assert.throws(() => parseCandidateOutput({
      ...candidate, evidence: [...evidence, { refId: 'e1', range: { start: 1, end: 10 } }],
    }, owned), /evidence-not-owned/)
  }
})

test('an unvalidated ownership entry cannot confer evidence rights', () => {
  for (const invalid of [{}, { ...ref, version: '' }, { ...ref, range: { start: 1, end: NaN } }]) {
    const untrusted = new Map([['e1', invalid as ArtifactRef]])
    assert.throws(() => parseCandidateOutput(finding, untrusted), /evidence-not-owned/)
  }
})

const delivery = { acceptedWeight: 2, eligibleWeight: 3, revertedWeight: 1, failedCount: 0, blockedCount: 0 }
const efficiency = {
  uncached: 10, read: 4, write: 2, output: 4, total: 20, usageCoverage: 1, held: part,
  observedCost: 52, priceVersion: 'p1', equivalentTokens: 22, yPerMillionT: 100_000, p95Ms: 80,
}
const routing = {
  tier: 1, modelVersion: 'm1', stage: 'repair', policyVersion: 'v1', reason: 'retry',
  predictedDeltaY: -1, predictedDeltaT: -10, scoreLCB: -0.2,
}
const contextCache = {
  prefixClass: 'public', hitShare: 0.25, initTokens: 2, replayTokens: 1, refTokens: 3, fetchTokens: 4, consumerCount: 1,
}
const reliability = {
  attempts: 1, unknownCount: 0, readyCount: 0, activeCount: 0, sleepCalls: 0, leaseConflicts: 0,
  staleRejects: 0, reviewOutcome: 'passed',
}
const snapshot = {
  scopeId: 'scope', epoch: 2, rev: 7, cursor: 'opaque-2',
  summary: { delivery, efficiency, routing: [routing], contextCache, reliability },
  items: [{ runId: 'run', criterionId: 'a', status: 'accepted' }],
}

test('meshv3 snapshots and frames enforce five strict, bounded, scope-safe panels', () => {
  assert.equal(MESH_V3_REMOTE_NAMESPACE, 'meshv3')
  for (const [schema, value] of [
    [DeliverySummary, delivery], [EfficiencySummary, efficiency], [RoutingDecisionView, routing],
    [ContextCacheSummary, contextCache], [ReliabilitySummary, reliability], [MeshV3Snapshot, snapshot],
    [MeshV3Frame, { ...snapshot, prevCursor: 'opaque-1' }],
  ] as const) {
    assert.deepEqual(schema.parse(value), value)
    assert.throws(() => schema.parse({ ...value, rawInput: 'private' }))
  }
  assert.throws(() => MeshV3Frame.parse(snapshot))
  assert.throws(() => MeshV3Snapshot.parse({ ...snapshot, rev: -1 }))
  assert.throws(() => MeshV3Snapshot.parse({ ...snapshot, items: [{ ...snapshot.items[0], path: 'a' }] }))
  assert.throws(() => EfficiencySummary.parse({ ...efficiency, total: 23 }))
  assert.throws(() => EfficiencySummary.parse({ ...efficiency, usageCoverage: 0.5 }))
  assert.throws(() => ContextCacheSummary.parse({ ...contextCache, hitShare: 1.01 }))
  assert.throws(() => RoutingDecisionView.parse({ ...routing, scoreLCB: NaN }))
})

test('authoritative totals without details cannot supply cache share or priced ratios', () => {
  const totalOnly = { ...efficiency, uncached: null, read: null, write: null, output: null,
    observedCost: null, equivalentTokens: null }
  const summary = { ...snapshot.summary, efficiency: totalOnly, contextCache: { ...contextCache, hitShare: null } }
  assert.ok(MeshV3Snapshot.safeParse({ ...snapshot, summary }).success)
  assert.throws(() => MeshV3Snapshot.parse({ ...snapshot, summary: { ...summary, contextCache } }))
  assert.throws(() => EfficiencySummary.parse({ ...totalOnly, observedCost: 5, yPerUsd: 2 }))
  assert.throws(() => MeshV3Frame.parse({
    ...snapshot, prevCursor: 'prior', summary: { ...snapshot.summary, contextCache: { ...contextCache, hitShare: 0.9 } },
  }))
})

test('typed control arguments bind start, approval and route restriction to the operation and revision', () => {
  const command = { sessionId: 's', runId: 'run', expectedRev: 7, epoch: 2, opId: 'op', args: {} }
  const start = { ...command, type: 'start', runId: null, expectedRev: 0, args: { criteria } }
  const approve = { ...command, type: 'approve', args: { reviewVersion: 'v2' } }
  const restrict = { ...command, type: 'restrictRoute', args: { allowedRoutes: ['r'] } }
  for (const op of [
    start, approve, restrict, ...['pause', 'resume', 'stop', 'abort'].map(type => ({ ...command, type })),
  ]) {
    assert.deepEqual(MeshV3ControlCommand.parse(op), op)
    assert.throws(() => MeshV3ControlCommand.parse({ ...op, principal: 'self' }))
  }
  for (const bad of [
    { ...start, expectedRev: 1 }, { ...start, runId: 'run' }, { ...approve, args: {} },
    { ...restrict, args: { allowedRoutes: ['r', 'r'] } }, { ...command, type: 'resume', args: { force: true } },
  ]) assert.throws(() => MeshV3ControlCommand.parse(bad))
  const result = { sessionId: 's', runId: 'run', opId: 'op', epoch: 2, rev: 8, ok: true }
  assert.deepEqual(MeshV3ControlResult.parse(result), result)
  assert.ok(MeshV3ControlResult.safeParse({ ...result, ok: false, code: 'conflict' }).success)
  assert.throws(() => MeshV3ControlResult.parse({ ...result, code: 'conflict' }))
})
