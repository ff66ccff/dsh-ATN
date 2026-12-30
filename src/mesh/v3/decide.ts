// D2 is a pure decision layer. Only the host can admit, reserve, or dispatch a plan.
function requireValue(condition: boolean, message: string): void {
  if (!condition) throw new RangeError(message)
}

function integer(value: number | bigint): bigint {
  if (typeof value === 'bigint') return value
  requireValue(Number.isSafeInteger(value), 'expected an exact integer')
  return BigInt(value)
}

function gcd(a: bigint, b: bigint): bigint {
  while (b) [a, b] = [b, a % b]
  return a < 0n ? -a : a
}

/** Reduced, positive denominator. Decimal fractions must be supplied as integer pairs. */
export class Rat {
  readonly n: bigint
  readonly d: bigint

  constructor(numerator: bigint | number, denominator: bigint | number = 1n) {
    const n = integer(numerator), d = integer(denominator)
    requireValue(d !== 0n, 'zero denominator')
    const factor = gcd(n, d) * (d < 0n ? -1n : 1n)
    this.n = n / factor
    this.d = d / factor
    Object.freeze(this)
  }

  add(b: Rat): Rat { return new Rat(this.n * b.d + b.n * this.d, this.d * b.d) }
  sub(b: Rat): Rat { return new Rat(this.n * b.d - b.n * this.d, this.d * b.d) }
  mul(b: Rat): Rat { return new Rat(this.n * b.n, this.d * b.d) }
  div(b: Rat): Rat { return new Rat(this.n * b.d, this.d * b.n) }
  cmp(b: Rat): -1 | 0 | 1 {
    const delta = this.n * b.d - b.n * this.d
    return delta < 0n ? -1 : delta > 0n ? 1 : 0
  }
  toString(): string { return this.d === 1n ? String(this.n) : this.n + '/' + this.d }
  toJSON(): string { return this.toString() }
}

const zero = new Rat(0)
const one = new Rat(1)
const probability = (p: Rat) => p.n >= 0n && p.n <= p.d
const sum = (xs: readonly Rat[]) => xs.reduce((a, b) => a.add(b), zero)
const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0

export interface Outcome { readonly Y: Rat, readonly T: Rat }
export interface Route extends Outcome { readonly id: string }
export type Fleet = readonly (readonly Route[])[]
export interface OptimalityCertificate extends Outcome {
  readonly policy: readonly string[]
  readonly margins: readonly Rat[]
  readonly shadowPrice: Rat
}

export function compareRates(a: Outcome, b: Outcome): -1 | 0 | 1 {
  requireValue(a.T.n > 0n && b.T.n > 0n, 'rates need positive cost')
  return a.Y.mul(b.T).cmp(b.Y.mul(a.T))
}

export function tierSwitchPrice(low: Outcome, high: Outcome): Rat {
  requireValue(low.T.n > 0n && high.T.cmp(low.T) > 0, 'expected a strictly more costly tier')
  return high.Y.sub(low.Y).div(high.T.sub(low.T))
}

function validFleet(fleet: Fleet): boolean {
  return fleet.length > 0 && fleet.every(menu => menu.length > 0 &&
    new Set(menu.map(a => a.id)).size === menu.length && menu.every(a => a.id !== '' && a.T.n > 0n))
}

const margin = (a: Outcome, q: Rat) => a.Y.sub(q.mul(a.T))

/** Independent task menus. For coupled constraints supply ONE menu of feasible complete policies. */
export function solveDinkelbachOptimal(fleet: Fleet) {
  requireValue(validFleet(fleet), 'expected nonempty menus with unique IDs and positive costs')
  let q = zero
  for (let iterations = 1; ; iterations++) {
    const choices = fleet.map(menu => menu.reduce((best, a) => {
      const difference = margin(a, q).cmp(margin(best, q))
      return difference > 0 || (difference === 0 && a.id < best.id) ? a : best
    }))
    const Y = sum(choices.map(a => a.Y)), T = sum(choices.map(a => a.T))
    if (Y.cmp(q.mul(T)) === 0) {
      const policy = choices.map(a => a.id)
      const certificate: OptimalityCertificate = {
        policy, shadowPrice: q, Y, T, margins: choices.map(a => margin(a, q)),
      }
      return { policy, shadowPrice: q, certificate, iterations }
    }
    // After the first update q is attainable. Every nonzero residual then strictly
    // increases q to another member of the finite set of feasible rates.
    q = Y.div(T)
  }
}

/** Recheck membership, witnesses, upper bounds and attainment without replaying the solver. */
export function verifyOptimalityCertificate(fleet: Fleet, cert: OptimalityCertificate): boolean {
  if (!validFleet(fleet) || !Array.isArray(cert?.policy) || !Array.isArray(cert.margins) ||
      fleet.length !== cert.policy.length || fleet.length !== cert.margins.length ||
      !(cert.Y instanceof Rat) || !(cert.T instanceof Rat) || !(cert.shadowPrice instanceof Rat)) return false
  let Y = zero, T = zero
  for (const [i, menu] of fleet.entries()) {
    const selected = menu.find(a => a.id === cert.policy[i])
    if (!selected || !(cert.margins[i] instanceof Rat)) return false
    const bound = margin(selected, cert.shadowPrice)
    if (bound.cmp(cert.margins[i]) !== 0 || menu.some(a => margin(a, cert.shadowPrice).cmp(bound) > 0)) return false
    Y = Y.add(selected.Y)
    T = T.add(selected.T)
  }
  return Y.cmp(cert.Y) === 0 && T.cmp(cert.T) === 0 && Y.cmp(cert.shadowPrice.mul(T)) === 0
}

export interface Replay {
  B0: bigint
  s: bigint
  /** Integer price units. Both default to one for raw token counts. */
  m?: bigint
  h?: bigint
}

function replayTerms({ B0, s, m = 1n, h = 1n }: Replay) {
  requireValue([B0, s, m, h].every(x => x >= 0n), 'negative replay parameter')
  return { first: m * B0, next: m * s + h * B0, growth: h * s }
}

export function replayCost(k: bigint, input: Replay): bigint {
  requireValue(k >= 0n, 'negative request count')
  const { first, next, growth } = replayTerms(input)
  const n = k - 1n
  return k === 0n ? 0n : first + n * next + growth * n * (n - 1n) / 2n
}

function integerSqrt(n: bigint): bigint {
  if (n < 2n) return n
  let x = 1n << ((BigInt(n.toString(2).length) + 1n) / 2n)
  for (;;) {
    const y = (x + n / x) / 2n
    if (y >= x) return x
    x = y
  }
}

/** First k >= 1 from which mesh is strictly cheaper forever, or null if none. */
export function computeReplayCrossover(input: Replay & { C: bigint, S0: bigint }): bigint | null {
  const { C, S0 } = input
  requireValue(C >= 0n && S0 >= 0n, 'negative team cost')
  const { first, next, growth: a } = replayTerms(input)
  // Twice (KV - mesh) = a n² + b n + c, for n = k - 1.
  const b = 2n * (next - C) - a, c = 2n * (first - C - S0)
  if (a === 0n) {
    if (b <= 0n) return b === 0n && c > 0n ? 1n : null
    return c > 0n ? 1n : -c / b + 2n
  }
  const disc = b * b - 4n * a * c
  if (disc < 0n) return 1n
  const numerator = integerSqrt(disc) - b
  if (numerator < 0n) return 1n
  const n = numerator / (2n * a)
  // A cold first step can be expensive enough that neither root encloses an integer.
  return a * n * n + b * n + c <= 0n ? n + 2n : 1n
}

export interface ChunkInput extends Replay {
  k: number
  A: bigint
  /** Override the single-session fee, and charge synchronization only on splits. */
  soloA?: bigint
  splitExtra?: bigint
}

export function solveOptimalContextChunks(input: ChunkInput) {
  const { k, A, soloA = A, splitExtra = 0n, s } = input
  requireValue(Number.isSafeInteger(k) && k >= 0 && [A, soloA, splitExtra].every(x => x >= 0n), 'invalid partition')
  const K = BigInt(k)
  const solo = replayCost(K, input) + (k ? soloA : 0n)
  if (k < 2) return { chunks: k ? [1] : [], cost: solo, solo, seed: k }
  const approx = A ? integerSqrt(K * K * s / (2n * A)) : K
  const seed = Number(approx > K ? K : approx || 1n)
  const price = Array.from({ length: k + 1 }, (_, j) => A + replayCost(BigInt(j), input))
  const dp: bigint[] = [0n]
  const first: number[] = [0]
  const count: number[] = [0]
  for (let n = 1; n <= k; n++) {
    // Only the final state must split. This keeps the unsplit fee out of all subproblems.
    const limit = n === k ? n - 1 : n
    let best = n === k ? Math.min(limit, Math.ceil(k / seed)) : n
    let cost = price[best] + dp[n - best]
    for (let j = 1; j <= limit; j++) {
      if (j === best) continue
      const candidate = price[j] + dp[n - j]
      if (candidate < cost || (candidate === cost && count[n - j] < count[n - best])) {
        best = j
        cost = candidate
      }
    }
    dp[n] = cost
    first[n] = best
    count[n] = 1 + count[n - best]
  }
  const cost = dp[k] + splitExtra
  if (solo <= cost) return { chunks: [k], cost: solo, solo, seed }
  const chunks: number[] = []
  for (let n = k; n > 0; n -= first[n]) chunks.push(first[n])
  return { chunks, cost, solo, seed }
}

export interface EvidenceEdge {
  f: bigint
  r: bigint
  s: bigint
  u: bigint
  q: Rat
  /** Marginal encoding cost. Charge it once per shared version. */
  B: bigint
  l?: Rat
  lRef?: Rat
  maxReads?: bigint
  maxRefReads?: bigint
  /** Supply only when the snippet contains all required evidence. */
  snippet?: bigint
  essential: boolean
  window: bigint
  outputReserve: bigint
  budget: bigint
  /** Optional benefit in equivalent token units, e.g. deltaY / rho. */
  retainValue?: Rat
}

type Transport = 'push_full' | 'snippet' | 'host_deref_ref' | 'omit'

export function selectEdgeTransport(edge: EvidenceEdge) {
  const { f, r, s, u, B, q, l = one, lRef = one, window, outputReserve, budget, snippet } = edge
  const reads = edge.maxReads ?? l.n, refs = edge.maxRefReads ?? lRef.n
  requireValue(probability(q) && [f, r, s, u, B, window, outputReserve, budget, snippet ?? 0n].every(x => x >= 0n),
    'invalid evidence cost')
  requireValue(l.n >= 0n && lRef.n >= 0n && (l.d === 1n || edge.maxReads !== undefined) &&
    (lRef.d === 1n || edge.maxRefReads !== undefined) && new Rat(reads).cmp(l) >= 0 && new Rat(refs).cmp(lRef) >= 0,
  'expected repetitions require hard upper bounds')
  const push = l.mul(new Rat(f))
  const ref = new Rat(B).add(lRef.mul(new Rat(r))).add(q.mul(new Rat(s + u)))
  const choices: { mode: Transport, tokens: Rat, reserve: bigint }[] = []
  function offer(mode: Transport, tokens: Rat, size: bigint, reserve: bigint) {
    if (size + outputReserve <= window && reserve <= budget) choices.push({ mode, tokens, reserve })
  }
  offer('push_full', push, f, reads * f)
  if (snippet !== undefined) offer('snippet', l.mul(new Rat(snippet)), snippet, reads * snippet)
  offer('host_deref_ref', ref, r + s + u, B + refs * r + s + u)
  choices.sort((a, b) => a.tokens.cmp(b.tokens))
  if (edge.essential === false && outputReserve <= window &&
      (!choices.length || choices[0].tokens.cmp(edge.retainValue ?? zero) >= 0)) {
    choices.unshift({ mode: 'omit', tokens: zero, reserve: 0n })
  }
  return choices.length ? { ...choices[0], push, ref } : null
}

export interface Cascade {
  low: Outcome
  high: Outcome
  p: Rat
  a: Rat
  verifier: Rat
  /** Absent overrides mean every rejection receives the same H as direct execution. */
  trigger?: Rat
  repair?: Outcome
  rho?: Rat
  firstMax?: Rat
  repairMax?: Rat
}

export function evaluateCascade(input: Cascade) {
  const { low, high, p, a, verifier, trigger = one.sub(p), repair = high, rho = zero } = input
  const c = low.T.add(verifier)
  const { firstMax = c, repairMax = repair.T } = input
  requireValue(probability(p) && probability(trigger) && p.add(trigger).cmp(one) <= 0 &&
    verifier.n >= 0n && repair.T.n > 0n && firstMax.cmp(c) >= 0 && repairMax.cmp(repair.T) >= 0,
  'invalid cascade branches or bounds')
  const accepted = p.mul(a)
  const result = { Y: accepted.add(trigger.mul(repair.Y)), T: c.add(trigger.mul(repair.T)) }
  const standard = p.add(trigger).cmp(one) === 0 && repair.T.cmp(high.T) === 0 && repair.Y.cmp(high.Y) === 0
  const vsH = compareRates(result, high), vsL = compareRates(result, low)
  return {
    result, worstCase: firstMax.add(repairMax),
    surplus: margin(result, rho).sub(margin(high, rho)),
    costThreshold: high.T.sub(c).div(repair.T),
    passThreshold: standard && a.n > 0n ? high.Y.mul(c).div(a.mul(high.T)) : null,
    beatsBoth: vsH > 0 && vsL > 0,
    noFreeCascade: standard && low.Y.n >= 0n && accepted.cmp(low.Y) <= 0,
    strongOptimal: vsH < 0 && compareRates(high, low) > 0,
  }
}

export function evaluateEscalation(x: {
  w: Rat, pR: Rat, pb: Rat, tR: Rat, tb: Rat, rho: Rat, scoreLCB: Rat, available: Rat,
  authorized: boolean, evidenceReady: boolean, mandatory?: boolean, repairMax?: Rat,
}): 'escalate' | 'baseline' | 'blocked' {
  const { w, pR, pb, tR, tb, rho, scoreLCB, available, repairMax = tR } = x
  requireValue(w.n > 0n && probability(pR) && probability(pb) && tR.n >= 0n && tb.n >= 0n &&
    repairMax.cmp(tR) >= 0, 'invalid repair')
  if (!x.authorized || !x.evidenceReady) return 'blocked'
  if (repairMax.cmp(available) > 0) return x.mandatory ? 'blocked' : 'baseline'
  const gain = w.mul(pR.sub(pb)).sub(rho.mul(tR.sub(tb)))
  return x.mandatory || (gain.n > 0n && scoreLCB.n > 0n) ? 'escalate' : 'baseline'
}

export interface Review { g: Rat, e: Rat, k: Rat }

export function evaluateCrossFamilyReview(input: { G: Rat, V: Rat, K: Rat, self: Review, cross: Review }) {
  const { G, V, K } = input
  requireValue(G.n > 0n && V.n > 0n && K.n > 0n, 'invalid verification units')
  function result({ g, e, k }: Review) {
    requireValue(g.n >= 0n && e.n >= 0n && g.add(e).cmp(one) <= 0 && k.n >= 0n, 'invalid review')
    return { Y: V.mul(g).sub(K.mul(e)), T: G.add(k) }
  }
  const self = result(input.self), cross = result(input.cross)
  const ceiling = self.Y.n > 0n ? cross.Y.mul(self.T).div(self.Y).sub(G) : null
  return { self, cross, ceiling, comparison: compareRates(cross, self) }
}

/** Use conditional error rates from jointly labelled cases after any prior review. */
export function reviewGain(x: { w: Rat, e: Rat, m: Rat, f: Rat, repair: Rat, loss: Rat, rho: Rat, tokens: Rat }): Rat {
  const { w, e, m, f, repair, loss, rho, tokens } = x
  requireValue([e, m, f, repair, loss].every(probability) && w.n > 0n && tokens.n >= 0n, 'invalid review inputs')
  const saved = e.mul(one.sub(m)).mul(repair), lost = one.sub(e).mul(f).mul(loss)
  return w.mul(saved.sub(lost)).sub(rho.mul(tokens))
}

export function rejectWastefulFanout(x: { p: Rat, k: number, t: Rat } | { base: Outcome, gain: Rat, extra: Rat }): boolean {
  if ('base' in x) {
    requireValue(x.base.T.n > 0n && x.extra.n >= 0n, 'invalid fanout costs')
    return x.gain.mul(x.base.T).cmp(x.base.Y.mul(x.extra)) < 0
  }
  requireValue(probability(x.p) && x.t.n > 0n && Number.isSafeInteger(x.k) && x.k > 0, 'invalid fanout')
  // independent_fanout_loss: fully paid, independent, at most one success credited.
  return x.p.n > 0n && x.k >= 2
}

export interface Budget {
  tokens: bigint
  microUSD: bigint
  requests: bigint
}

export interface Resources {
  /** Host-resolved repo-relative paths, including aliases and both ends of renames. */
  writes: readonly string[]
  logical: readonly string[]
}

type Tier = 'host' | 'flash' | 'pro' | 'cross-family'
type Stage = 'execute' | 'repair' | 'review' | 'wait' | 'stop' | 'merge' | 'split' | 'reuse'

export interface Action extends Resources {
  id: string
  /** Host fingerprint of work version, frozen read set, target and checks. */
  workKey: string
  tier: Tier
  stage: Stage
  authorized: boolean
  evidenceReady: boolean
  deadline: number
  criticalPath: number
  /** Concurrent actions sum. Within an action use componentwise maxima for exclusive branches. */
  newMax: Budget
  standalone?: boolean
  speculative?: boolean
  wakeAt?: number
  newEvidence?: boolean
  priorRepairs?: number
  /** Host attests disclosure, required checks, labelled risk and incremental review benefit. */
  reviewEligible?: boolean
  priorReviews?: number
}

export interface Forecast {
  pass: Rat
  missRisk: Rat
  costMicros: Rat
  criticalPath: number
  unheldMandatoryTail: Budget
  /** One paired difference per independent calibration cluster, including continuation. */
  pairs?: readonly { deltaY: Rat, deltaT: Rat }[]
}

export interface DecisionSnapshot {
  actions: readonly Action[]
  baseline: readonly string[]
  /** Seed indispensable joint actions, merged contexts or other complementary alternatives. */
  bundles?: readonly (readonly string[])[]
  /** Pure lookup against frozen forecasts. Never infer joint benefit by summing individual gains. */
  forecast: (ids: readonly string[], baseline: readonly string[]) => Forecast | undefined
  active?: readonly Resources[]
  settled: Budget
  held: Budget
  now: number
  taskClass: string
  risk: string
  kind: 'public-mechanical' | 'shared' | 'failure'
  availableSlots: number
  calibrationPairs: number
  mandatorySatisfied?: boolean
  usageUncertain?: boolean
}

export interface DecisionPolicy {
  maxTokens: bigint
  maxMicros: bigint
  maxRequests: bigint
  deadline: number
  minPassByClass: Readonly<Record<string, Rat>>
  maxMissByRisk: Readonly<Record<string, Rat>>
  allowedRoutes: readonly Tier[]
  maxParallel: number
  maxPlans?: number
  maxRepair?: number
  maxExtraReview?: number
  minPairs?: number
  confidence?: Rat
  rho: Rat
  policyVersion: string
}

export interface Plan {
  ids: readonly string[]
  tier: Tier
  stage: Stage | 'blocked'
  reason: 'blocked' | 'cold-start' | 'baseline' | 'positive-lcb'
  predictedDeltaY: Rat
  predictedDeltaT: Rat
  scoreLCB: Rat
  shadowPrice: Rat
  policyVersion: string
  evaluated: number
  truncated: boolean
}

const natural = (n: number) => Number.isSafeInteger(n) && n >= 0
const dimensions = ['tokens', 'microUSD', 'requests'] as const
function withinBudget(p: DecisionPolicy, amounts: Budget[]): boolean {
  const limit = { tokens: p.maxTokens, microUSD: p.maxMicros, requests: p.maxRequests }
  return dimensions.every(d => typeof limit[d] === 'bigint' &&
    amounts.every(a => typeof a?.[d] === 'bigint' && a[d] >= 0n) &&
    amounts.reduce((total, a) => total + a[d], 0n) <= limit[d])
}

// Unknown glob suffixes overlap the entire static parent. Realpath/lease enforcement is D4's job.
function prefix(path: string): string[] {
  const parts: string[] = []
  for (const part of path.toLowerCase().split(/[\\/]/)) {
    if (!part || part === '.') continue
    if (/[*?\[{}]/.test(part)) break
    if (part === '..') {
      if (!parts.pop()) return []
    } else parts.push(part)
  }
  return parts
}

function conflicts(a: Resources, b: Resources): boolean {
  if (a.logical.some(key => b.logical.includes(key))) return true
  return a.writes.some(x => b.writes.some(y => {
    const left = prefix(x), right = prefix(y)
    return left.every((part, i) => i >= right.length || part === right[i])
  }))
}

function allowed(a: Action, s: DecisionSnapshot, p: DecisionPolicy, cold: boolean): boolean {
  if (!a.authorized || !a.evidenceReady || !a.id || !a.workKey ||
    !natural(a.deadline) || !natural(a.criticalPath) || s.now + a.criticalPath > Math.min(a.deadline, p.deadline) ||
    s.active?.some(lock => conflicts(a, lock))) return false
  if (a.tier !== 'host' && (!p.allowedRoutes?.includes(a.tier) || s.usageUncertain)) return false
  if (cold && (a.speculative || (a.tier !== 'host' && a.tier !== (s.kind === 'public-mechanical' ? 'flash' : 'pro')))) return false
  if (a.stage === 'wait') return a.tier === 'host' && a.wakeAt !== undefined &&
    natural(a.wakeAt) && a.wakeAt > s.now && a.newMax.requests === 0n && a.newMax.tokens === 0n
  if (a.stage === 'stop') return a.tier === 'host' && s.mandatorySatisfied === true
  if (a.stage === 'repair' && (!a.newEvidence || !natural(a.priorRepairs ?? 0) ||
    (a.priorRepairs ?? 0) >= Math.min(1, p.maxRepair ?? 1))) return false
  return a.tier !== 'cross-family' || (a.stage === 'review' && !!a.reviewEligible &&
    natural(a.priorReviews ?? 0) && (a.priorReviews ?? 0) < (p.maxExtraReview ?? 0))
}

function compatible(actions: readonly Action[], s: DecisionSnapshot, p: DecisionPolicy): boolean {
  if (!actions.length || (actions.length > 1 && actions.some(a =>
    a.standalone || a.stage === 'wait' || a.stage === 'stop'))) return false
  if (actions.filter(a => a.tier !== 'host').length > Math.min(s.availableSlots, p.maxParallel) ||
      actions.filter(a => a.tier === 'cross-family').length > (p.maxExtraReview ?? 0)) return false
  return actions.every((a, i) => actions.slice(0, i).every(b => a.workKey !== b.workKey && !conflicts(a, b))) &&
    withinBudget(p, [s.settled, s.held, ...actions.map(a => a.newMax)])
}

function feasible(actions: readonly Action[], f: Forecast, s: DecisionSnapshot, p: DecisionPolicy): boolean {
  const floor = p.minPassByClass[s.taskClass], cap = p.maxMissByRisk[s.risk]
  const start = actions[0].stage === 'wait' ? actions[0].wakeAt! : s.now
  return probability(f.pass) && f.pass.cmp(floor) >= 0 && probability(f.missRisk) && f.missRisk.cmp(cap) <= 0 &&
    f.costMicros.n >= 0n && natural(f.criticalPath) && start + f.criticalPath <= p.deadline &&
    actions.every(a => start + Math.max(a.criticalPath, f.criticalPath) <= Math.min(a.deadline, p.deadline)) &&
    withinBudget(p, [s.settled, s.held, ...actions.map(a => a.newMax), f.unheldMandatoryTail])
}

type Prediction = Pick<Plan, 'predictedDeltaY' | 'predictedDeltaT' | 'scoreLCB'>
const baselineScore: Prediction = { predictedDeltaY: zero, predictedDeltaT: zero, scoreLCB: zero }

/** Paired cluster percentile bootstrap. Identical fixed draws across candidates, exact sums
 * and a Bonferroni lower tail fixed before search. This is a statistical estimate only. */
function pairedScore(pairs: NonNullable<Forecast['pairs']>, rho: Rat, tail: Rat): Prediction {
  const n = new Rat(pairs.length)
  const predictedDeltaY = sum(pairs.map(x => x.deltaY)).div(n)
  const predictedDeltaT = sum(pairs.map(x => x.deltaT)).div(n)
  const samples = pairs.map(x => x.deltaY.sub(rho.mul(x.deltaT)))
  if (samples.every(x => x.cmp(samples[0]) === 0)) return { predictedDeltaY, predictedDeltaT, scoreLCB: samples[0] }

  // Convert once to a common exact unit instead of reducing a rational for every draw.
  const unit = samples.reduce((d, x) => d / gcd(d, x.d) * x.d, 1n)
  const scaled = samples.map(x => x.n * (unit / x.d))
  const totals: bigint[] = []
  let state = 0x53a9e721
  const draws = 4096
  for (let b = 0; b < draws; b++) {
    let total = 0n
    for (let i = 0; i < pairs.length; i++) {
      state ^= state << 13
      state ^= state >>> 17
      state ^= state << 5
      total += scaled[(state >>> 0) % pairs.length]
    }
    totals.push(total)
  }
  totals.sort((a, b) => a < b ? -1 : a > b ? 1 : 0)
  const index = Number(BigInt(draws) * tail.n / tail.d)
  const scoreLCB = new Rat(totals[index], unit * n.n)
  return { predictedDeltaY, predictedDeltaT, scoreLCB }
}

interface Candidate {
  actions: Action[]
  ids: string[]
  forecast: Forecast
  prediction: Prediction
}

function rank(a: Candidate, b: Candidate): number {
  return b.prediction.scoreLCB.cmp(a.prediction.scoreLCB) ||
    a.forecast.missRisk.cmp(b.forecast.missRisk) || a.forecast.costMicros.cmp(b.forecast.costMicros) ||
    a.forecast.criticalPath - b.forecast.criticalPath || order(JSON.stringify(a.ids), JSON.stringify(b.ids))
}

function priority(a: Action, b: Action): number {
  return a.deadline - b.deadline || b.criticalPath - a.criticalPath || order(a.id, b.id)
}

export function decide(s: DecisionSnapshot, p: DecisionPolicy): Plan {
  let evaluated = 0, truncated = false
  const limit = Math.min(32, p.maxPlans ?? 32)
  const minPairs = p.minPairs ?? 30, confidence = p.confidence ?? new Rat(95, 100)
  const cold = !natural(s.calibrationPairs) || s.calibrationPairs < minPairs
  function plan(winner?: Candidate): Plan {
    const first = winner?.actions[0]
    return {
      ids: winner?.ids ?? [], tier: first?.tier ?? 'host', stage: first?.stage ?? 'blocked',
      reason: !winner ? 'blocked' : cold ? 'cold-start' : winner.prediction.scoreLCB.n > 0n ? 'positive-lcb' : 'baseline',
      ...(winner?.prediction ?? baselineScore), shadowPrice: p.rho, policyVersion: p.policyVersion, evaluated, truncated,
    }
  }

  const floor = p.minPassByClass?.[s.taskClass], cap = p.maxMissByRisk?.[s.risk]
  if (!(floor instanceof Rat) || !(cap instanceof Rat) || !probability(floor) || !probability(cap) ||
      !natural(limit) || !limit || !natural(minPairs) || !minPairs || !natural(p.maxParallel) ||
      !natural(p.maxRepair ?? 1) || !natural(p.maxExtraReview ?? 0) || !natural(s.availableSlots) ||
      !natural(s.now) || !natural(p.deadline) || !probability(confidence) || confidence.n === 0n ||
      !withinBudget(p, [s.settled, s.held]) || new Set(s.actions.map(a => a.id)).size !== s.actions.length) return plan()

  const tail = one.sub(confidence).div(new Rat(Math.max(1, limit - 1)))
  const ready = s.actions.filter(a => allowed(a, s, p, cold)).sort(priority)
  const byId = new Map(ready.map(a => [a.id, a]))
  const resolve = (ids: readonly string[]) => ids.every(id => byId.has(id)) ? ids.map(id => byId.get(id)!) : []
  const seen = new Set<string>()
  let baseline: Candidate | undefined

  function inspect(group: Action[]): Candidate | undefined {
    if (!compatible(group, s, p)) return
    const actions = [...group].sort((a, b) => order(a.id, b.id))
    const ids = actions.map(a => a.id)
    const key = JSON.stringify(actions.map(a => [a.workKey, a.tier, a.stage, !!a.speculative]).sort(
      (a, b) => order(JSON.stringify(a), JSON.stringify(b))))
    if (seen.has(key)) return
    if (evaluated >= limit) {
      truncated = true
      return
    }
    seen.add(key)
    evaluated++
    const forecast = s.forecast(ids, baseline?.ids ?? ids)
    if (!forecast || !feasible(actions, forecast, s, p)) return
    if (!baseline) return { actions, ids, forecast, prediction: baselineScore }
    if (!forecast.pairs || forecast.pairs.length < minPairs) return
    return { actions, ids, forecast, prediction: pairedScore(forecast.pairs, p.rho, tail) }
  }

  // A speculative or optional external route cannot bootstrap its own evidence.
  const conservative = (a: Action) => !a.speculative && a.tier !== 'cross-family'
  const requested = resolve(s.baseline)
  if ((!cold || requested.length === 1) && requested.every(conservative)) baseline = inspect(requested)
  for (const a of ready) {
    if (baseline || truncated) break
    if (conservative(a)) baseline = inspect([a])
  }
  if (!baseline || cold) return plan(baseline)

  let best = baseline
  let beam: Candidate[] = [baseline]
  function consider(group: Action[], layer: Candidate[]) {
    const candidate = inspect(group)
    if (candidate) {
      layer.push(candidate)
      if (candidate.prediction.scoreLCB.n > 0n && rank(candidate, best) < 0) best = candidate
    }
  }

  // Score indivisible bundles as seeds even if their components are individually infeasible.
  const seeds = (s.bundles ?? []).map(ids => [...ids].sort(order)).sort((a, b) => order(JSON.stringify(a), JSON.stringify(b)))
  for (const ids of seeds) {
    if (truncated) break
    consider(resolve(ids), beam)
  }
  for (const a of ready) {
    if (truncated) break
    consider([a], beam)
  }
  // Expand highest-scoring compatible parents first. The event-wide cap includes the baseline,
  // missing predictions and every layer, so the beam never grows past the policy limit.
  while (beam.length && !truncated) {
    const next: Candidate[] = []
    expand: for (const parent of beam.sort(rank)) {
      for (const a of ready) {
        consider([...parent.actions, a], next)
        if (truncated) break expand
      }
    }
    beam = next
  }
  return plan(best)
}
