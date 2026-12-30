import assert from 'node:assert/strict'
import test from 'node:test'
import { Roster } from '../../../../src/mesh/kernel/roster-routing.ts'
import {
  AdaptiveTierTracker, planHeterogeneousExecution, selectFailoverTier,
  type ExecutionRequest, type ModelOffer, type TopologyOption,
} from '../../../../src/mesh/kernel/cascade-policy.ts'
import type { ModelTierProfile } from '../../../../src/mesh/kernel/token-economics.ts'

function offer(id: string, tier: ModelTierProfile['tier'], cost: number, success: number,
  family: ModelTierProfile['family'] = 'deepseek', cross = 0): ModelOffer {
  return {
    profile: {
      id, family, tier, inputWeight: 1, cachedInputDiscount: 0.1, outputWeight: 1,
      maxContextTokens: 512, priorSuccessByClass: { edit: success },
      errorCorrelationWith: other => other === family ? 0.8 : cross,
    },
    work: {
      mode: 'isolated', prefixTokens: 0, cacheHitRate: 0,
      turns: [{ dynamicTokens: cost - 1, outputTokens: 1 }],
    },
  }
}

const draft = offer('draft', 'fast', 10, 0.7)
const solve = offer('solve', 'strong', 100, 0.98)
const check = offer('check', 'verifier', 4, 0.95, 'orthogonal')
const risk = { minimumSuccess: 0, maxFalseAccept: 1, reworkTokens: 0 }
const request: ExecutionRequest = {
  taskClass: 'edit', risk, fleet: [solve, check, draft], remainingTokens: 50_000,
}
const guarded = { ...risk, minimumSuccess: 0.95, maxFalseAccept: 0.03 }
const plan = (overrides: Partial<ExecutionRequest> = {}) =>
  planHeterogeneousExecution({ ...request, ...overrides })

test('direct-fast wins easy work irrespective of fleet order or provider names', () => {
  const easy = offer('easy', 'fast', 10, 0.99)
  const a = plan({ fleet: [solve, easy, check, draft] })
  assert.equal(a?.strategy, 'direct-fast')
  assert.equal(a?.producer, 'easy')
  assert.equal(a?.expectedYield, 0.99)
  assert.equal(a?.effectiveTokens, 10)
  assert.deepEqual(a, plan({ fleet: [draft, easy, check, solve] }))
  const tied = offer('a', 'fast', 10, 0.99)
  assert.equal(plan({ fleet: [easy, tied] })?.producer, 'a')
  assert.equal(plan({ fleet: [tied, easy] })?.producer, 'a')
})

test('cascade pays strong cost only after rejection, but reserves the full reject path', () => {
  const best = plan({ risk: guarded })
  assert.equal(best?.strategy, 'cascade-fast-verify-escalate')
  assert.equal(best?.producer, 'draft')
  assert.equal(best?.verifier, 'check')
  assert.equal(best?.onReject, 'solve')
  // Accept good .665, accept bad .015, reject .32. Escalation succeeds with .98.
  assert.equal(best?.escalationProbability, 0.32)
  assert.equal(best?.expectedYield, 0.9786)
  assert.equal(best?.falseAccept, 0.0214)
  assert.equal(best?.effectiveTokens, 46)
  assert.equal(best?.reservedTokens, 114)
  assert.equal(plan({ risk: guarded, remainingTokens: 113 })?.strategy, 'direct-strong')
  assert.equal(plan({ risk: guarded, remainingTokens: 99 }), null)
  assert.equal(plan({ risk: { ...guarded, reworkTokens: 100 } })?.effectiveTokens, 48.14)
})

test('a separate fast review workload can verify without an orthogonal model', () => {
  const fast = { ...offer('quick', 'fast', 10, 0.8), review: check.work }
  const best = plan({ fleet: [fast, solve], risk: { ...risk, minimumSuccess: 0.81 } })
  assert.equal(best?.strategy, 'cascade-fast-verify-escalate')
  assert.equal(best?.verifier, 'quick')
  // Conditional miss probability .8 + .2 * .2. Good draft rejection .2.
  assert.equal(best?.escalationProbability, 0.192)
  assert.equal(best?.expectedYield, 0.82816)
})

test('direct-strong dominates on hard work even when every path fits risk and budget', () => {
  const hard = offer('hard', 'fast', 10, 0.05)
  const best = plan({ fleet: [hard, check, solve], risk: { ...risk, reworkTokens: 10 } })
  assert.equal(best?.strategy, 'direct-strong')
  assert.equal(best?.effectiveTokens, 100.2)
  assert.equal(best?.falseAccept, 0.02)
  assert.equal(best?.onReject, undefined)
})

test('decorrelated verification strictly beats direct and escalation under costly errors', () => {
  const audit = offer('audit', 'verifier', 3, 0.99, 'orthogonal')
  const producer = offer('merge', 'strong', 40, 0.98)
  const high = { ...risk, reworkTokens: 10_000 }
  const best = plan({ fleet: [draft, producer, audit], risk: high })
  assert.equal(best?.strategy, 'dual-family-verified')
  assert.equal(best?.producer, 'merge')
  assert.equal(best?.verifier, 'audit')
  assert.equal(best?.expectedYield, 0.9702)
  assert.equal(best?.falseAccept, 0.0002)
  assert.equal(best?.effectiveTokens, 45)
  assert.equal(best?.onReject, undefined)
  const strict = { ...high, maxFalseAccept: 0.0002 }
  assert.deepEqual(plan({ fleet: [producer, audit], risk: strict }), best)
  const correlated = offer('merge', 'strong', 40, 0.98, 'deepseek', 0.9)
  assert.equal(plan({ fleet: [correlated, audit], risk: strict }), null)
  assert.equal(plan({ fleet: [producer, offer('local', 'verifier', 3, 0.99)], risk: strict }), null)
})

test('estimated rejection and observed accuracy change the optimal route across recovery', () => {
  const tracker = new AdaptiveTierTracker(10)
  assert.equal(plan({ tracker, risk: guarded })?.strategy, 'cascade-fast-verify-escalate')
  for (let i = 0; i < 100; i++) {
    tracker.record('draft', 'edit', {
      passed: i % 10 < 7, review: { verifierId: 'check', escalated: true },
    })
  }
  const copy = AdaptiveTierTracker.restore(JSON.parse(JSON.stringify(tracker.snapshot())))
  assert.equal(plan({ tracker: copy, risk: guarded })?.strategy, 'direct-strong')
  for (let i = 0; i < 1000; i++) copy.record('draft', 'edit', { passed: false })
  assert.equal(plan({ tracker: copy, fleet: [draft, solve] })?.strategy, 'direct-strong')
})

test('zero success or no feasible work yields no plan, malformed estimates are rejected', () => {
  assert.equal(plan({ fleet: [] }), null)
  assert.equal(plan({ remainingTokens: 0 }), null)
  assert.equal(plan({ fleet: [offer('none', 'fast', 10, 0)] }), null)
  assert.equal(plan({ fleet: [{ ...draft, profile: { ...draft.profile, maxContextTokens: 9 } }, solve] })
    ?.producer, 'solve')
  for (const n of [-1, NaN, Infinity]) {
    assert.throws(() => plan({ remainingTokens: n }))
    assert.throws(() => plan({ risk: { ...risk, reworkTokens: n } }))
  }
  for (const n of [-1, NaN, Infinity, 1.1]) {
    assert.throws(() => plan({ risk: { ...risk, minimumSuccess: n } }))
    assert.throws(() => plan({ risk: { ...risk, maxFalseAccept: n } }))
    assert.throws(() => plan({ fleet: [offer('bad', 'fast', 1, n)] }))
    assert.throws(() => plan({ fleet: [offer('bad', 'fast', 1, 0.9, 'deepseek', n), check] }))
  }
  assert.throws(() => plan({ fleet: [draft, draft] }))
  assert.throws(() => plan({ taskClass: 'missing' }))
  assert.throws(() => plan({ taskClass: 'toString' }))
})

const tasks = [
  { id: 'a' }, { id: 'b', blockedBy: ['a'] }, { id: 'c', blockedBy: ['a', 'b'] },
  { id: 'd', blockedBy: ['c'] },
]
const dag: TopologyOption = { kind: 'dag', tokensPerEdge: 1 }
const star: TopologyOption = { kind: 'star', hub: 'a', tokensPerEdge: 1 }
const sparse: TopologyOption = {
  kind: 'sparse-mesh', edges: [['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'a']], tokensPerEdge: 1,
}
function graph(options: TopologyOption[], delivery: 'precedence' | 'direct' = 'precedence') {
  return { tasks, options, delivery }
}

test('minimal DAG uses transitive reduction only when reachability suffices', () => {
  const best = plan({ graph: graph([star, sparse, dag]) })
  assert.equal(best?.topology?.kind, 'dag')
  assert.deepEqual(best?.topology?.edges, [['a', 'b'], ['b', 'c'], ['c', 'd']])
  assert.equal(best?.effectiveTokens, 13)
  const direct = plan({ graph: graph([star, sparse, dag], 'direct') })
  assert.equal(direct?.topology?.edges.length, 4)
  assert.equal(direct?.effectiveTokens, 14)
  assert.equal(plan({ graph: graph([star, sparse], 'direct') }), null)
})

test('star and sparse candidates win on measured cost or yield, including joint model changes', () => {
  const hub = plan({ graph: graph([{ ...star, tokensPerEdge: 0.5 }, sparse, dag]) })
  assert.equal(hub?.topology?.kind, 'star')
  assert.equal(hub?.effectiveTokens, 12.5)
  assert.equal(plan({ graph: graph([star, { ...sparse, tokensPerEdge: 0.5 }, dag]) })?.topology?.kind,
    'sparse-mesh')
  assert.equal(plan({ graph: graph([star, { ...dag, yieldFactor: 0.5 }, sparse]) })?.topology?.kind,
    'sparse-mesh')
  const expensive = { ...dag, fixedTokens: 500 }
  assert.equal(plan({ graph: graph([expensive]), fleet: [solve, draft] })?.strategy, 'direct-strong')
  assert.equal(plan({ graph: graph([expensive]), remainingTokens: 512 }), null)
})

test('topologies reject malformed dependencies and skip disconnected routes without degree caps', () => {
  const options = [dag]
  assert.throws(() => plan({ graph: { ...graph(options), tasks: [{ id: 'a', blockedBy: ['a'] }] } }))
  assert.throws(() => plan({ graph: { ...graph(options), tasks: tasks.slice(1) } }))
  assert.throws(() => plan({ graph: { ...graph(options), tasks: [...tasks, tasks[0]] } }))
  assert.throws(() => plan({ graph: { ...graph(options),
    tasks: [{ id: 'x', blockedBy: ['y'] }, { id: 'y', blockedBy: ['x'] }] } }))
  assert.throws(() => plan({ graph: graph([{ ...dag, tokensPerEdge: -1 }]) }))
  assert.equal(plan({ graph: graph([{ ...sparse, edges: [['a', 'b']] }]) }), null)
  const wide = [tasks[0], ...Array.from({ length: 20 }, (_, i) => ({ id: String(i), blockedBy: ['a'] }))]
  assert.equal(plan({ graph: { ...graph(options), tasks: wide } })?.topology?.edges.length, 20)
})

test('429 and quota failover preserve Roster task and conversation with auditable reasons', () => {
  const roster = new Roster({ allowRoute: (_, route) => route.model !== 'denied', now: () => 10 })
  roster.spawn('worker', 'thread', { model: 'solve', effort: 'high' })
  roster.start('worker')
  roster.assign('worker', 'job')
  const current = roster.get('worker').route
  const alt = offer('alt', 'strong', 30, 0.96)
  const args = {
    ...request, current, fleet: [solve, alt, check, draft, offer('denied', 'fast', 1, 1)],
    allowRoute: (route: typeof current) => route.model !== 'denied',
  }
  const next = selectFailoverTier({ ...args, trigger: '429' })
  assert.equal(next.trigger, '429')
  assert.equal(next.reason, 'capacity')
  assert.deepEqual(next.route, { model: 'draft', effort: 'high' })
  assert.ok(next.route)
  const worker = roster.switchModel('worker', next.route, next.reason)
  assert.equal(worker.epoch, 1)
  assert.equal(worker.task, 'job')
  assert.equal(worker.conversationId, 'thread')
  assert.equal(roster.audit()[0].reason, 'capacity')
  const quota = selectFailoverTier({ ...args, trigger: 'quota', unavailable: ['draft'] })
  assert.equal(quota.reason, 'quota')
  assert.equal(quota.route?.model, 'alt')
})

test('budget downshift filters by cost, risk, context and role and never silently overspends', () => {
  const args = { ...request, current: { model: 'solve', effort: 'medium' }, trigger: 'budget' } as const
  const result = selectFailoverTier({ ...args, remainingTokens: 10 })
  assert.equal(result.route?.model, 'draft')
  assert.equal(result.reason, 'budget')
  assert.equal(selectFailoverTier({ ...args, remainingTokens: 9 }).route, null)
  assert.equal(selectFailoverTier({ ...args, risk: guarded }).route, null)
  assert.equal(selectFailoverTier({ ...args, current: { ...args.current, model: 'draft' } }).route, null)
  assert.equal(selectFailoverTier({ ...args, current: { ...args.current, model: 'check' } }).route, null)
  const tiny = { ...draft, profile: { ...draft.profile, maxContextTokens: 9 } }
  assert.equal(selectFailoverTier({ ...args, fleet: [solve, tiny] }).route, null)
  assert.throws(() => selectFailoverTier({ ...args, remainingTokens: NaN }))
})

test('cold-cache admission covers direct, review and escalation even at high predicted hit rates', () => {
  const prefix = { ...draft.work, prefixTokens: 100, cacheHitRate: 0.5 }
  const warm = { ...draft, work: prefix }
  const direct = plan({ fleet: [warm], remainingTokens: 110 })
  assert.equal(direct?.effectiveTokens, 65)
  assert.equal(direct?.reservedTokens, 110)
  assert.equal(plan({ fleet: [warm], remainingTokens: 109 }), null)
  const best = plan({
    fleet: [draft, solve, { ...check, work: { ...check.work, prefixTokens: 50, cacheHitRate: 1 } }],
    risk: guarded,
  })
  assert.equal(best?.strategy, 'cascade-fast-verify-escalate')
  assert.equal(best?.effectiveTokens, 51)
  assert.equal(best?.reservedTokens, 164)
  const failover = selectFailoverTier({
    ...request, current: { model: 'solve', effort: 'low' }, fleet: [solve, warm],
    trigger: 'quota', remainingTokens: 109,
  })
  assert.equal(failover.route, null)
})

test('compare placement-specific aligned, isolated prompts jointly with edge costs and window limits', () => {
  const turns = Array(4).fill({ dynamicTokens: 10, outputTokens: 5 })
  const replay = { ...draft, work: { ...draft.work, mode: 'append-only', turns } } as const
  const isolated = { ...draft.work, turns, prefixTokens: 20, cacheHitRate: 1 }
  const aligned = { ...sparse, workByModel: { draft: { work: isolated } } }
  const options = [dag, aligned]
  const chosen = plan({ fleet: [replay], graph: graph(options) })
  assert.equal(chosen?.topology?.kind, 'sparse-mesh')
  assert.equal(chosen?.topology?.optionIndex, 1)
  assert.equal(chosen?.effectiveTokens, 72)
  assert.equal(chosen?.reservedTokens, 144)
  const cold = { ...aligned, workByModel: { draft: { work: { ...isolated, cacheHitRate: 0 } } } }
  assert.equal(plan({ fleet: [replay], graph: graph([dag, cold]) })?.topology?.kind, 'sparse-mesh')
  const tight = { ...replay, profile: { ...draft.profile, maxContextTokens: 35 } }
  assert.equal(plan({ fleet: [tight], graph: graph([dag]) }), null)
  assert.equal(plan({ fleet: [tight], graph: graph(options) })?.topology?.kind, 'sparse-mesh')
  const shifted = { ...isolated, prefixTokens: 25, cacheHitRate: 0 }
  const stable = { ...aligned, workByModel: { draft: { work: { ...shifted, cacheHitRate: 1 } } } }
  assert.equal(plan({ fleet: [replay], graph: graph([dag, stable]) })?.topology?.kind, 'sparse-mesh')
  const broken = { ...aligned, workByModel: { draft: { work: shifted } } }
  assert.equal(plan({ fleet: [replay], graph: graph([dag, broken]) })?.topology?.kind, 'dag')
  assert.throws(() => plan({ graph: graph([{ ...dag, workByModel: { unknown: { work: isolated } } }]) }))
})

test('budget pressure cannot select a cheaper call that increases expected rework cost', () => {
  const result = selectFailoverTier({
    ...request, risk: { ...risk, reworkTokens: 1000 }, trigger: 'budget',
    current: { model: 'solve', effort: 'medium' },
  })
  assert.equal(result.route, null)
})
