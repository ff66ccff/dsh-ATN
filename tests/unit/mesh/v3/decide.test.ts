import test from 'node:test'
import assert from 'node:assert/strict'
import {
  Rat, compareRates, solveDinkelbachOptimal, verifyOptimalityCertificate, tierSwitchPrice,
  replayCost, solveOptimalContextChunks, computeReplayCrossover, selectEdgeTransport,
  evaluateCascade, evaluateEscalation, evaluateCrossFamilyReview, reviewGain, rejectWastefulFanout,
  decide, type Action, type Budget, type DecisionPolicy, type DecisionSnapshot, type Forecast,
} from '../../../../src/mesh/v3/decide.ts'

const r = (n: bigint | number, d: bigint | number = 1) => new Rat(n, d)
const outcome = (Y: Rat, T: number) => ({ Y, T: r(T) })
const route = (id: string, Y: Rat, T: number) => ({ id, ...outcome(Y, T) })
const fleet = [
  [route('L', r(1, 3), 1), route('H', r(1), 4)],
  [route('L', r(0), 1), route('H', r(1, 3), 4)],
]

test('Rat normalizes signs, rejects inexact integers and preserves cross products above 2^53', () => {
  assert.deepEqual(r(3, -9).add(r(1, 2)), r(1, 6))
  assert.deepEqual(r(0, -5), r(0))
  assert.throws(() => r(1, 0))
  assert.throws(() => r(0.1))
  assert.throws(() => r(Number.MAX_SAFE_INTEGER + 1))
  assert.throws(() => r(1).div(r(0)))
  const n = 10n ** 60n
  assert.equal(compareRates({ Y: r(n + 1n), T: r(n) }, { Y: r(n), T: r(n - 1n) }), -1)
  assert.equal(JSON.stringify(r(2, 10)), '"1/5"')
})

test('refute_ratio_partition, tier_switch_iff and a certificate recomputed from the menus', () => {
  const { policy, shadowPrice, certificate, iterations } = solveDinkelbachOptimal(fleet)
  assert.deepEqual(policy, ['H', 'L'])
  assert.deepEqual(shadowPrice, r(1, 5))
  assert.ok(iterations > 1)
  const [a, b] = fleet
  const rate = (i: number, j: number) => a[i].Y.add(b[j].Y).div(a[i].T.add(b[j].T))
  assert.deepEqual([rate(0, 1), rate(0, 0), rate(1, 1), rate(1, 0)], [r(2, 15), r(1, 6), r(1, 6), r(1, 5)])
  assert.deepEqual(tierSwitchPrice(a[0], a[1]), r(2, 9))
  assert.deepEqual(tierSwitchPrice(b[0], b[1]), r(1, 9))
  assert.deepEqual(certificate.margins, [r(1, 5), r(-1, 5)])
  assert.ok(verifyOptimalityCertificate(fleet, certificate))
  for (const change of [
    { policy: ['L', 'H'], shadowPrice: r(2, 15), Y: r(2, 3), T: r(5), margins: [r(1, 5), r(-1, 5)] },
    { policy: ['missing', 'H'] }, { policy: ['H'] }, { shadowPrice: r(1, 6) },
    { Y: r(2) }, { T: r(6) }, { margins: [r(0), r(0)] },
  ]) assert.equal(verifyOptimalityCertificate(fleet, { ...certificate, ...change }), false)
  assert.equal(verifyOptimalityCertificate([a, [...b, route('X', r(3), 1)]], certificate), false)
})

test('finite menus include negative yields, exact ties and coupled complete networks as one menu', () => {
  for (let i = -5; i <= 5; i++) {
    const menus = [...fleet, [route('a', r(i), 1), route('b', r(2 * i), 6), route('c', r(-3), 8)]]
    const result = solveDinkelbachOptimal(menus)
    assert.ok(verifyOptimalityCertificate(menus, result.certificate))
    const complete = []
    for (const x of menus[0]) for (const y of menus[1]) for (const z of menus[2]) {
      const Y = x.Y.add(y.Y).add(z.Y), T = x.T.add(y.T).add(z.T)
      complete.push({ id: x.id + y.id + z.id, Y, T })
      assert.ok(Y.cmp(T.mul(result.shadowPrice)) <= 0)
    }
    assert.deepEqual(solveDinkelbachOptimal([complete.reverse()]).shadowPrice, result.shadowPrice)
  }
  const tie = [route('z', r(-2), 4), route('a', r(-1), 2)]
  assert.deepEqual(solveDinkelbachOptimal([tie]).policy, ['a'])
  for (const invalid of [[], [[]], [[route('x', r(1), 0)]], [[tie[0], tie[0]]]]) {
    assert.throws(() => solveDinkelbachOptimal(invalid))
  }
})

test('mixed_optimum and exact DP over every positive composition through k=7', () => {
  const opts = { k: 4, B0: 10n, s: 4n, A: 8n }
  const best = solveOptimalContextChunks(opts)
  assert.deepEqual(best.chunks, [2, 2])
  assert.equal(best.cost, 64n)
  assert.equal(best.solo, 72n)
  assert.equal(4n * (opts.A + replayCost(1n, opts)), 72n)
  for (const h of [0n, 1n, 3n]) for (let k = 0; k <= 7; k++) {
    const input = { ...opts, k, m: 3n, h }
    const dp = solveOptimalContextChunks(input)
    const enumerate = (left: number, cost: bigint): void => {
      if (!left) assert.ok(dp.cost <= cost)
      for (let j = 1; j <= left; j++) {
        let bill = opts.A
        for (let t = 0n; t < j; t++) bill += t ? 12n + h * (10n + (t - 1n) * 4n) : 30n
        enumerate(left - j, cost + bill)
      }
    }
    enumerate(k, 0n)
    assert.equal(dp.chunks.reduce((a, b) => a + b, 0), k)
    assert.equal(dp.chunks.reduce((sum, j) => sum + 8n + replayCost(BigInt(j), input), 0n), dp.cost)
  }
})

test('§2.1 search seed, balanced fees and short inputs where Solo wins', () => {
  for (const [s, solo, split, seed] of [[400n, 19200n, 14300n, 6], [40n, 9120n, 9980n, 2]] as const) {
    const opts = { k: 8, B0: 1000n, s, A: 300n, soloA: 0n, splitExtra: 900n }
    const best = solveOptimalContextChunks(opts)
    assert.equal(best.seed, seed)
    assert.equal(best.solo, solo)
    assert.equal(2n * (opts.A + replayCost(4n, opts)) + opts.splitExtra, split)
    if (s === 400n) assert.ok(best.cost < split)
    else assert.deepEqual(best.chunks, [8])
  }
  assert.deepEqual(solveOptimalContextChunks({ k: 2, B0: 10n, s: 2n, A: 3n }).chunks, [2])
})

test('strict crossover including equality, linear limits and roots too large for Number', () => {
  const v = { B0: 10n, s: 2n, C: 11n, S0: 3n }
  assert.equal(replayCost(3n, v), 36n)
  assert.equal(computeReplayCrossover(v), 4n)
  assert.equal(computeReplayCrossover({ B0: 20n, s: 1n, C: 5n, S0: 0n }), 1n)
  assert.equal(computeReplayCrossover({ ...v, s: 0n }), null)
  assert.equal(computeReplayCrossover({ ...v, s: 0n, C: 9n }), 4n)
  const n = 10n ** 35n
  assert.equal(computeReplayCrossover({ ...v, C: 10n, S0: n * (n - 1n) }), n + 1n)
  for (let s = 1n; s <= 6n; s++) for (let C = 0n; C <= 15n; C++) {
    const k = computeReplayCrossover({ ...v, C, s })!
    assert.ok(replayCost(k, { ...v, s }) > 3n + C * k)
    assert.ok(replayCost(k - 1n, { ...v, s }) <= 3n + C * (k - 1n))
  }
})

test('cache_reversal including one paid delivery and free-hit optimal single session', () => {
  const cold = { B0: 10n, s: 8n, C: 13n, S0: 3n, m: 1n, h: 1n }
  const warm = { ...cold, h: 0n }
  assert.equal(replayCost(5n, cold), 130n)
  assert.equal(replayCost(5n, warm), 42n)
  assert.equal(cold.S0 + cold.C * 5n, 68n)
  assert.equal(computeReplayCrossover(cold), 3n)
  assert.equal(computeReplayCrossover(warm), null)
  assert.equal(solveOptimalContextChunks({ ...warm, k: 5, A: 0n }).cost, 42n)
  assert.equal(computeReplayCrossover({ ...cold, S0: 11n }), 3n)
  assert.equal(replayCost(5n, cold) > 68n + 8n, true)
  assert.equal(replayCost(5n, warm) < 68n + 2n, true)
})

const edge = {
  f: 100n, r: 5n, s: 100n, u: 0n, q: r(1), B: 0n, essential: true,
  window: 110n, outputReserve: 5n, budget: 105n,
}

test('direct_beats_pointer, pointer_iff and per-edge accounting without a degree preset', () => {
  const full = selectEdgeTransport(edge)!
  assert.equal(full.mode, 'push_full')
  assert.deepEqual(full.tokens, r(100))
  assert.deepEqual(full.ref, r(105))
  const sparse = selectEdgeTransport({ ...edge, q: r(3, 10) })!
  assert.equal(sparse.mode, 'host_deref_ref')
  assert.deepEqual(sparse.tokens.mul(r(10)), r(350))
  assert.deepEqual(sparse.push.sub(sparse.ref).mul(r(10)), r(650))
  assert.deepEqual(full.ref.mul(r(10)), r(1050))
  const repeated = selectEdgeTransport({ ...edge, q: r(1, 4), B: 2n, l: r(2), lRef: r(3), u: 12n, budget: 250n, window: 150n })!
  assert.deepEqual([repeated.push, repeated.ref], [r(200), r(45)])
  for (const [count, cost] of [[8, 80], [32, 320], [56, 560]]) {
    assert.deepEqual(selectEdgeTransport({ ...edge, f: 10n, budget: 600n, l: r(count) })!.push, r(cost))
  }
  for (const n of [1, 2, 3, 4]) {
    assert.deepEqual(selectEdgeTransport({ ...edge, f: 14n, l: r(n) })!.tokens, r(14 * n))
  }
})

test('window includes outputs, hard budget includes retrieval, omit requires non-essential evidence', () => {
  assert.equal(selectEdgeTransport({ ...edge, snippet: 12n })?.mode, 'snippet')
  assert.equal(selectEdgeTransport({ ...edge, essential: false })?.mode, 'omit')
  assert.equal(selectEdgeTransport({ ...edge, window: 104n }), null)
  assert.equal(selectEdgeTransport({ ...edge, q: r(1, 100), budget: 99n }), null)
  assert.equal(selectEdgeTransport({ ...edge, q: r(1, 100), budget: 100n })?.mode, 'push_full')
  assert.equal(selectEdgeTransport({ ...edge, r: 0n, s: 10n, window: 15n })?.mode, 'host_deref_ref')
  assert.throws(() => selectEdgeTransport({ ...edge, q: r(2) }))
})

const cascade = {
  low: outcome(r(3, 4), 1), high: outcome(r(1), 4), verifier: r(1), p: r(3, 4), a: r(1),
}

test('no_free_cascade, uplift, strict pass threshold, strong_optimal_iff', () => {
  const c = evaluateCascade(cascade)
  assert.deepEqual(c.result, outcome(r(1), 3))
  assert.deepEqual(c.passThreshold, r(1, 2))
  assert.ok(c.noFreeCascade && !c.beatsBoth && !c.strongOptimal)
  const uplift = { ...cascade, low: outcome(r(1, 5), 1) }
  assert.ok(evaluateCascade(uplift).beatsBoth)
  assert.ok(evaluateCascade({ ...uplift, p: r(1, 4) }).strongOptimal)
  const tie = evaluateCascade({ ...uplift, p: r(1, 2) })
  assert.ok(!tie.strongOptimal && !tie.beatsBoth)
  assert.equal(evaluateCascade({ ...uplift, a: r(-1) }).passThreshold, null)
  assert.equal(evaluateCascade({ ...uplift, verifier: r(5) }).strongOptimal, true)
})

test('§2.3 conditional repair, cost threshold and worst path reservation', () => {
  for (const [q, tokens] of [[1, 3500], [3, 6500]]) {
    const c = evaluateCascade({
      low: outcome(r(4 - q, 4), 2000), high: outcome(r(1), 5000), verifier: r(0),
      p: r(4 - q, 4), a: r(1), trigger: r(q, 4), repair: outcome(r(1), 6000), rho: r(1, 1000),
    })
    assert.deepEqual(c.result, outcome(r(1), tokens))
    assert.deepEqual(c.costThreshold, r(1, 2))
    assert.deepEqual(c.worstCase, r(8000))
    assert.equal(c.surplus.cmp(r(0)), q === 1 ? 1 : -1)
    assert.equal(c.passThreshold, null)
  }
  assert.throws(() => evaluateCascade({ ...cascade, trigger: r(1, 2) }))
})

test('post-failure escalation compares future increments and cannot purchase permission', () => {
  const x = {
    w: r(2), pR: r(3, 4), pb: r(1, 2), tR: r(6000), tb: r(2000), rho: r(1, 10000),
    scoreLCB: r(1, 20), available: r(6000), authorized: true, evidenceReady: true,
  }
  assert.equal(evaluateEscalation(x), 'escalate')
  assert.equal(evaluateEscalation({ ...x, rho: r(1, 8000) }), 'baseline')
  assert.equal(evaluateEscalation({ ...x, scoreLCB: r(0) }), 'baseline')
  assert.equal(evaluateEscalation({ ...x, scoreLCB: r(-1), mandatory: true }), 'escalate')
  for (const bad of [{ authorized: false }, { evidenceReady: false }, { available: r(5999) }]) {
    assert.equal(evaluateEscalation({ ...x, ...bad, mandatory: true }), 'blocked')
  }
})

test('verifier_bound_iff wins/ties/loses at 6/7/8 and §2.4 charges false rejections', () => {
  const self = { g: r(1, 2), e: r(1, 4), k: r(2) }
  for (const k of [6, 7, 8]) {
    const cross = { g: r(1, 2), e: r(1, 8), k: r(k) }
    const result = evaluateCrossFamilyReview({ G: r(8), V: r(1), K: r(1), self, cross })
    assert.deepEqual(result.ceiling, r(7))
    assert.equal(result.comparison, 7 - k)
    assert.equal(evaluateCrossFamilyReview({ G: r(8), V: r(1), K: r(2), self, cross }).ceiling, null)
  }
  const review = { w: r(2), e: r(1, 4), m: r(1, 2), f: r(1, 8), repair: r(1), loss: r(1), rho: r(1, 100), tokens: r(5) }
  assert.deepEqual(reviewGain(review), r(1, 80))
  assert.ok(reviewGain({ ...review, m: r(1) }).cmp(r(0)) < 0)
})

test('independent_fanout_loss and strict net gain comparison for complementary workers', () => {
  for (const p of [r(1, 1000), r(1)]) for (const k of [2, 4, 1000]) {
    assert.ok(rejectWastefulFanout({ p, k, t: r(7) }))
  }
  assert.equal(rejectWastefulFanout({ p: r(0), k: 3, t: r(1) }), false)
  assert.equal(rejectWastefulFanout({ p: r(1), k: 1, t: r(1) }), false)
  const base = outcome(r(1), 100)
  assert.equal(rejectWastefulFanout({ base, gain: r(0), extra: r(1, 4).mul(r(40)) }), true)
  assert.equal(rejectWastefulFanout({ base, gain: r(1, 10), extra: r(10) }), false)
  for (const [a, b] of [[130, 55], [100, 60], [7956, 2163]]) {
    assert.equal(compareRates(outcome(r(1), a), outcome(r(1), b)), -1)
  }
})

const budget = (tokens = 0, microUSD = 0, requests = 0): Budget =>
  ({ tokens: BigInt(tokens), microUSD: BigInt(microUSD), requests: BigInt(requests) })
const action = (id: string, change: Partial<Action> = {}): Action => ({
  id, workKey: id, tier: 'flash', stage: 'execute', authorized: true, evidenceReady: true,
  writes: [], logical: [], deadline: 100, criticalPath: 9, newMax: budget(10, 2, 1), ...change,
})
const forecast = (deltaY = 1, change: Partial<Forecast> = {}): Forecast => ({
  pass: r(9, 10), missRisk: r(1, 100), costMicros: r(2), criticalPath: 9, unheldMandatoryTail: budget(),
  pairs: Array.from({ length: 30 }, () => ({ deltaY: r(deltaY), deltaT: r(0) })), ...change,
})
const policy: DecisionPolicy = {
  maxTokens: 10000n, maxMicros: 100n, maxRequests: 10n, maxParallel: 4, maxPlans: 32,
  deadline: 100, allowedRoutes: ['flash', 'pro'], minPassByClass: { work: r(4, 5) },
  maxMissByRisk: { low: r(1, 10) }, minPairs: 30, rho: r(1, 10), policyVersion: 'p1',
}
const base = action('base', { standalone: true })
const snapshot = (change: Partial<DecisionSnapshot> = {}): DecisionSnapshot => ({
  actions: [base, action('a')], baseline: ['base'], settled: budget(), held: budget(),
  now: 10, taskClass: 'work', risk: 'low', kind: 'public-mechanical', availableSlots: 4,
  calibrationPairs: 30, forecast: ids => ids.length === 1 ? forecast() : undefined, ...change,
})

test('feasibility precedes score and a mandatory result cannot stop early', () => {
  for (const change of [
    { authorized: false }, { evidenceReady: false }, { deadline: 18 }, { tier: 'cross-family' },
    { tier: 'host', stage: 'stop' }, { tier: 'host', stage: 'wait' },
    { stage: 'repair', newEvidence: false }, { stage: 'repair', newEvidence: true, priorRepairs: 1 },
  ] satisfies Partial<Action>[]) {
    assert.deepEqual(decide(snapshot({ actions: [base, action('a', change)] }), policy).ids, ['base'])
  }
  for (const change of [{ pass: r(3, 4) }, { missRisk: r(1, 9) }, { criticalPath: 91 }, { costMicros: r(-1) }]) {
    assert.deepEqual(decide(snapshot({ forecast: ids => forecast(100, ids.includes('a') ? change : {}) }), policy).ids, ['base'])
  }
  assert.equal(decide(snapshot({ taskClass: 'unknown' }), policy).reason, 'blocked')
  assert.equal(decide(snapshot({ usageUncertain: true }), policy).reason, 'blocked')
  assert.equal(decide(snapshot({ availableSlots: 0 }), policy).reason, 'blocked')
  const wait = action('w', { tier: 'host', stage: 'wait', wakeAt: 50, newMax: budget() })
  assert.deepEqual(decide(snapshot({ availableSlots: 0, actions: [wait] }), policy).ids, ['w'])
  assert.equal(decide(snapshot({ actions: [{ ...wait, wakeAt: 96 }] }), policy).reason, 'blocked')
})

test('all three hard dimensions include settled, held, worst new attempt and unheld tail exactly once', () => {
  const s = snapshot({
    actions: [base, action('a', { newMax: budget(8000, 60, 2) })],
    settled: budget(1000, 10, 1), held: budget(500, 20, 5),
    forecast: ids => ids.length === 1 ? forecast(1, { unheldMandatoryTail: budget(500, 10, 2) }) : undefined,
  })
  assert.deepEqual(decide(s, policy).ids, ['a'])
  for (const change of [{ maxTokens: 9999n }, { maxMicros: 99n }, { maxRequests: 9n }]) {
    assert.deepEqual(decide(s, { ...policy, ...change }).ids, ['base'])
  }
  assert.equal(decide({ ...s, held: budget(-1) }, policy).reason, 'blocked')
})

test('conflicting writes, logical keys, active leases and capacity force serialization', () => {
  const a = action('a', { writes: ['src/area'], logical: ['schema'] })
  for (const writes of [['src/area'], ['src/area/file'], ['src/**'], ['SRC\\AREA\\file'], ['src/x/../area']]) {
    const conflicts = { writes, logical: [] }
    const b = action('b', conflicts)
    const s = snapshot({ actions: [base, a, b], forecast: ids => forecast(ids.length) })
    assert.equal(decide(s, policy).ids.length, 1)
    assert.deepEqual(decide({ ...s, actions: [base, a], active: [conflicts] }, policy).ids, ['base'])
  }
  const s = snapshot({ actions: [base, a, action('b', { logical: ['schema'] })], forecast: ids => forecast(ids.length) })
  assert.equal(decide(s, policy).ids.length, 1)
  const parallel = { ...s, actions: [base, a, action('b', { writes: ['src/area2'] })] }
  assert.deepEqual(decide(parallel, policy).ids, ['a', 'b'])
  assert.equal(decide({ ...parallel, availableSlots: 1 }, policy).ids.length, 1)
  assert.equal(decide(parallel, { ...policy, maxRequests: 1n }).ids.length, 1)
})

test('indispensable complements survive negative individual values and require a joint forecast', () => {
  const s = snapshot({
    actions: [base, action('b'), action('a')], bundles: [['a', 'b']],
    forecast: ids => forecast(ids.length === 2 ? 5 : -1),
  })
  const plan = decide(s, { ...policy, maxPlans: 2 })
  assert.deepEqual(plan.ids, ['a', 'b'])
  assert.ok(plan.truncated)
  assert.deepEqual(plan.scoreLCB, r(5))
  assert.deepEqual(decide({ ...s, forecast: ids => ids.length === 1 ? forecast(-1) : undefined }, policy).ids, ['base'])
  const alias = { ...s, actions: [base, action('a'), action('b', { workKey: 'a', tier: 'pro' as const })] }
  assert.deepEqual(decide(alias, policy).ids, ['base'])
})

test('exhaustive small graphs agree with the untruncated beam, including non-additive values', () => {
  const names = ['a', 'b', 'c', 'd']
  for (let graph = 0; graph < 64; graph++) {
    const locks: string[][] = names.map(() => [])
    let edgeIndex = 0
    const edges: [number, number][] = []
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++, edgeIndex++) {
      if (graph & (1 << edgeIndex)) {
        locks[i].push(String(edgeIndex))
        locks[j].push(String(edgeIndex))
        edges.push([i, j])
      }
    }
    const value = (mask: number) => mask === 5 ? 21 : mask - 3
    let optimum = 0
    for (let mask = 1; mask < 16; mask++) {
      if (!edges.some(([i, j]) => (mask & (1 << i)) && (mask & (1 << j)))) optimum = Math.max(optimum, value(mask))
    }
    const result = decide(snapshot({
      actions: [base, ...names.map((id, i) => action(id, { logical: locks[i] }))],
      forecast: ids => forecast(value(ids.reduce((mask, id) => mask | (1 << names.indexOf(id)), 0))),
    }), policy)
    assert.deepEqual(result.scoreLCB, r(optimum))
    assert.equal(result.truncated, false)
  }
})

test('paired cluster LCB rejects a noisy positive mean, retries and equality, reports signed deltas', () => {
  const choose = (pairs: Forecast['pairs']) =>
    decide(snapshot({ forecast: () => forecast(0, { pairs }) }), policy)
  const samples = Array.from({ length: 30 }, (_, i) => ({ deltaY: r(i ? -1 : 60), deltaT: r(0) }))
  assert.deepEqual(choose(samples).ids, ['base'])
  const constant = (t: number) => samples.map(() => ({ deltaY: r(1), deltaT: r(t) }))
  for (const t of [10, 11]) assert.deepEqual(choose(constant(t)).ids, ['base'])
  assert.deepEqual(choose(constant(1).slice(1)).ids, ['base'])
  const winner = choose(constant(-2))
  assert.deepEqual(winner.ids, ['a'])
  assert.deepEqual([winner.predictedDeltaY, winner.predictedDeltaT, winner.scoreLCB, winner.shadowPrice],
    [r(1), r(-2), r(6, 5), policy.rho])
  assert.deepEqual([winner.tier, winner.stage, winner.reason, winner.policyVersion], ['flash', 'execute', 'positive-lcb', 'p1'])
  assert.deepEqual(choose(samples.map((_, i) => ({ deltaY: r(i + 1), deltaT: r(i * 10) }))).scoreLCB, r(1))
})

test('ties prefer lower miss risk, cost, critical path then stable ID regardless of menu order', () => {
  for (const better of [{ missRisk: r(0) }, { costMicros: r(1) }, { criticalPath: 8 }, {}]) {
    const actions = [base, action('z'), action('a')]
    const s = snapshot({ actions, forecast: ids => ids.length === 1 ? forecast(1, ids[0] === 'z' ? better : {}) : undefined })
    for (const order of [actions, [...actions].reverse()]) {
      assert.deepEqual(decide({ ...s, actions: order }, policy).ids, [Object.keys(better).length ? 'z' : 'a'])
    }
  }
})

test('cold start is single lane, independent of input order and never silently enables review or speculation', () => {
  const pro = action('p', { tier: 'pro' })
  const cross = action('x', { tier: 'cross-family', stage: 'review', reviewEligible: true })
  const actions = [cross, action('s', { speculative: true }), pro, base]
  const enabled: DecisionPolicy = { ...policy, maxExtraReview: 1, allowedRoutes: ['flash', 'pro', 'cross-family'] }
  const cold = snapshot({ calibrationPairs: 0, actions, baseline: ['x'], forecast: ids => forecast(ids.includes('x') ? 20 : 1) })
  assert.deepEqual(decide(cold, enabled).ids, ['base'])
  assert.deepEqual(decide({ ...cold, kind: 'shared' }, enabled).ids, ['p'])
  assert.equal(decide({ ...cold, actions: [cross, pro] }, enabled).reason, 'blocked')
  const warm = { ...cold, calibrationPairs: 30, actions: [base, cross], baseline: ['base'] }
  assert.deepEqual(decide(warm, enabled).ids, ['x'])
  assert.deepEqual(decide(warm, { ...enabled, maxExtraReview: 0 }).ids, ['base'])
  assert.deepEqual(decide({ ...warm, actions: [base, { ...cross, reviewEligible: false }] }, enabled).ids, ['base'])
  const refused = snapshot({ actions: [{ ...base, authorized: false }, pro], kind: 'failure' })
  assert.deepEqual(decide(refused, policy).ids, ['p'])
})

test('stable deadline/path priority, deduplication, 32-plan hard cap and measured truncation gap', () => {
  const early = action('z', { deadline: 40 })
  const hot = action('y', { deadline: 40, criticalPath: 20 })
  const menu = Array.from({ length: 40 }, (_, i) => action('id' + String(i).padStart(2, '0')))
  let calls = 0
  const s = snapshot({
    actions: [...menu, early, hot, base],
    forecast: ids => {
      calls++
      return forecast(ids.includes('id39') ? 100 : 1)
    },
  })
  const result = decide(s, { ...policy, maxPlans: 80 })
  assert.ok(calls <= 32 && result.truncated)
  assert.equal(result.evaluated, 32)
  assert.deepEqual(r(100).sub(result.scoreLCB), r(99))
  assert.deepEqual(decide(s, { ...policy, maxPlans: 2 }).ids, ['y'])
  assert.deepEqual(decide(s, { ...policy, maxPlans: 1 }).ids, ['base'])
  const duplicate = snapshot({ actions: [base, action('a'), action('z', { workKey: 'a' })] })
  assert.equal(decide(duplicate, policy).evaluated, 2)
})

test('malformed certificate witnesses are rejected without crashing the verifier', () => {
  const { certificate } = solveDinkelbachOptimal(fleet)
  for (const change of [
    { margins: [undefined, r(-1, 5)] }, { policy: undefined }, { shadowPrice: { n: 0n, d: 0n } },
    { T: { n: 0n, d: 0n } },
  ]) {
    const malformed = { ...certificate, ...change } as unknown as typeof certificate
    assert.equal(verifyOptimalityCertificate(fleet, malformed), false)
  }
})

test('incomplete host inputs fail closed and only explicitly optional evidence may be omitted', () => {
  for (const key of ['allowedRoutes', 'minPassByClass', 'maxMissByRisk', 'maxRequests', 'maxMicros', 'maxTokens']) {
    assert.equal(decide(snapshot(), { ...policy, [key]: undefined }).reason, 'blocked')
  }
  assert.equal(selectEdgeTransport({ ...edge, essential: undefined, window: 9n } as unknown as typeof edge), null)
  assert.equal(selectEdgeTransport({ ...edge, essential: false, retainValue: r(101) })?.mode, 'push_full')
})

test('wait must leave time for both the action and joint continuation after wakeup', () => {
  const wait = action('w', { tier: 'host', stage: 'wait', wakeAt: 95, newMax: budget() })
  const s = snapshot({ actions: [wait], forecast: () => forecast(0, { criticalPath: 1 }) })
  assert.equal(decide(s, policy).reason, 'blocked')
})

test('fractional repetition estimates cannot substitute for a hard bound', () => {
  assert.throws(() => selectEdgeTransport({ ...edge, l: r(3, 2) }))
  assert.equal(selectEdgeTransport({ ...edge, l: r(3, 2), maxReads: 2n, budget: 150n })?.mode, 'host_deref_ref')
})
