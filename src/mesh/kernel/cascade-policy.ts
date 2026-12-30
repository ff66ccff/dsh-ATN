import type { ModelRoute, SwitchReason } from './roster-routing.ts'
import {
  effectiveCost, nonnegative, probability, Rational,
  type ModelTierProfile, type TokenWorkload,
} from './token-economics.ts'

const exact = Rational.from
const one = exact(1)
const zero = exact(0)

type RateKey = [model: string, taskClass: string] |
  [model: string, taskClass: string, verifier: string, passed: boolean]
interface RateRow {
  key: RateKey
  total: number
  hits: number
}

function keyOf(key: RateKey) {
  if (!Array.isArray(key) || !key[0]?.trim() || !key[1]?.trim() ||
      !(key.length === 2 || (key.length === 4 && key[2]?.trim() && typeof key[3] === 'boolean'))) {
    throw new RangeError('invalid calibration key')
  }
  return JSON.stringify(key)
}

/** Only host-verified labels belong here. A rejection alone is not a failure label. */
export class AdaptiveTierTracker {
  readonly #rows = new Map<string, RateRow>()

  constructor(private readonly weight: number) {
    if (!Number.isSafeInteger(weight) || weight <= 0) throw new RangeError('invalid prior weight')
  }

  record(model: string, taskClass: string, outcome: {
    passed: boolean
    review?: { verifierId: string, escalated: boolean }
  }) {
    const changes: [RateKey, boolean][] = [[[model, taskClass], outcome.passed]]
    if (outcome.review) {
      const { verifierId, escalated } = outcome.review
      changes.push([[model, taskClass, verifierId, outcome.passed], escalated])
    }
    const updates = changes.map(([key, hit]) => {
      const id = keyOf(key)
      const row = this.#rows.get(id)
      if (typeof hit !== 'boolean' || row?.total === Number.MAX_SAFE_INTEGER) {
        throw new RangeError('invalid observation')
      }
      return { id, key, hits: (row?.hits ?? 0) + Number(hit), total: (row?.total ?? 0) + 1 }
    })
    for (const { id, ...row } of updates) this.#rows.set(id, row)
  }

  posterior(key: RateKey, prior: Rational): Rational {
    const row = this.#rows.get(keyOf(key))
    if (!row) return prior
    const weight = exact(this.weight)
    return prior.times(weight).plus(exact(row.hits)).over(weight.plus(exact(row.total)))
  }

  passRate(model: string, taskClass: string, prior: number) {
    return this.posterior([model, taskClass], exact(probability(prior))).toNumber()
  }

  escalationRate(model: string, taskClass: string, verifier: string, passed: boolean, prior: number) {
    return this.posterior([model, taskClass, verifier, passed], exact(probability(prior))).toNumber()
  }

  snapshot() {
    return { weight: this.weight, rows: structuredClone([...this.#rows.values()]) }
  }

  static restore(snapshot: { weight: number, rows: RateRow[] }) {
    const tracker = new AdaptiveTierTracker(snapshot.weight)
    for (const { key, hits, total } of snapshot.rows) {
      const id = keyOf(key)
      if (tracker.#rows.has(id) || !Number.isSafeInteger(total) || total <= 0 ||
          !Number.isSafeInteger(hits) || hits < 0 || hits > total) {
        throw new RangeError('invalid calibration counters')
      }
      tracker.#rows.set(id, { key: [...key], hits, total })
    }
    // Each verified label contributes at most one review in its outcome stratum.
    const remaining = new Map<string, number>()
    for (const { key, total } of tracker.#rows.values()) {
      if (key.length === 2) continue
      const [model, task, , passed] = key
      const labels = tracker.#rows.get(keyOf([model, task]))
      if (!labels) throw new RangeError('missing calibration labels')
      const group = JSON.stringify([model, task, passed])
      const available = remaining.get(group) ?? (passed ? labels.hits : labels.total - labels.hits)
      if (total > available) throw new RangeError('inconsistent calibration counters')
      remaining.set(group, available - total)
    }
    return tracker
  }
}

export interface ModelOffer {
  profile: ModelTierProfile
  /** Includes the review prompt and output for a dedicated verifier. */
  work: TokenWorkload
  /** Optional independent review pass for a producer. */
  review?: TokenWorkload
}

type Edge = readonly [from: string, to: string]
export type TopologyOption = {
  tokensPerEdge: number
  fixedTokens?: number
  yieldFactor?: number
  /** Override context layout or cache alignment for this communication pattern. */
  workByModel?: Readonly<Record<string, Omit<ModelOffer, 'profile'>>>
} & (
  | { kind: 'dag' }
  | { kind: 'star', hub: string }
  | { kind: 'sparse-mesh', edges: readonly Edge[] }
)

interface Graph {
  tasks: readonly { id: string, blockedBy?: readonly string[] }[]
  delivery: 'precedence' | 'direct'
  options: readonly TopologyOption[]
}

export interface ExecutionRequest {
  taskClass: string
  risk: { minimumSuccess: number, maxFalseAccept: number, reworkTokens: number }
  fleet: readonly ModelOffer[]
  remainingTokens: number
  tracker?: AdaptiveTierTracker
  graph?: Graph
}

interface Topology {
  optionIndex: number
  kind: TopologyOption['kind']
  edges: Edge[]
}

type Links = Map<string, Set<string>>

function links(ids: readonly string[], edges: readonly Edge[]): Links {
  const graph: Links = new Map(ids.map(id => [id, new Set()]))
  for (const [from, to] of edges) {
    if (!graph.has(from) || !graph.has(to) || from === to) throw new RangeError('invalid edge')
    graph.get(from)!.add(to)
  }
  return graph
}

function visit(graph: Links, start: string, seen: Set<string>) {
  const stack = [start]
  while (stack.length) {
    const node = stack.pop()!
    if (seen.has(node)) continue
    seen.add(node)
    for (const to of graph.get(node)!) stack.push(to)
  }
}

function dependencies(graph: Graph, ids: string[]): Edge[] {
  if (!ids.length || new Set(ids).size !== ids.length || ids.some(id => !id.trim()) ||
      !['precedence', 'direct'].includes(graph.delivery)) throw new RangeError('invalid tasks')
  const all = links(ids, graph.tasks.flatMap(t => (t.blockedBy ?? []).map(id => [id, t.id] as const)))
  const indegree = new Map(ids.map(id => [id, 0]))
  for (const targets of all.values()) {
    for (const to of targets) indegree.set(to, indegree.get(to)! + 1)
  }
  const order = ids.filter(id => indegree.get(id) === 0)
  for (const id of order) {
    for (const to of all.get(id)!) {
      const degree = indegree.get(to)! - 1
      indegree.set(to, degree)
      if (degree === 0) order.push(to)
    }
  }
  if (order.length !== ids.length) throw new RangeError('cyclic dependencies')
  const rank = new Map(order.map((id, i) => [id, i]))
  const required: Edge[] = []
  for (const [from, targets] of all) {
    // A later neighbor reachable via an earlier neighbor is transitively redundant.
    const seen = new Set<string>()
    const sorted = [...targets].sort((a, b) => rank.get(a)! - rank.get(b)!)
    for (const to of sorted) {
      if (seen.has(to)) continue
      required.push([from, to])
      if (graph.delivery === 'precedence' && targets.size > 1) visit(all, to, seen)
    }
  }
  return required
}

interface Communication {
  topology?: Topology
  cost: Rational
  yieldFactor: Rational
}

function communicationOptions(graph?: Graph): Communication[] {
  if (!graph) return [{ cost: zero, yieldFactor: one }]
  const ids = graph.tasks.map(t => t.id)
  const required = dependencies(graph, ids)
  const demands = links(ids, required)
  const result: Communication[] = []
  for (const [optionIndex, option] of graph.options.entries()) {
    const fixed = exact(nonnegative(option.fixedTokens ?? 0))
    const perEdge = exact(nonnegative(option.tokensPerEdge))
    const yieldFactor = exact(probability(option.yieldFactor ?? 1))
    let edges: readonly Edge[]
    switch (option.kind) {
      case 'dag':
        edges = required
        break
      case 'star': {
        const { hub } = option
        if (!demands.has(hub)) throw new RangeError('unknown hub')
        edges = required.flatMap(([a, b]): Edge[] =>
          a === hub || b === hub ? [[a, b]] : [[a, hub], [hub, b]])
        break
      }
      case 'sparse-mesh':
        edges = option.edges
        break
      default:
        throw new RangeError('invalid topology')
    }
    const network = links(ids, edges)
    const feasible = [...demands].every(([from, targets]) => {
      const reached = new Set(network.get(from))
      if (graph.delivery === 'precedence' && [...targets].some(to => !reached.has(to))) {
        reached.clear()
        visit(network, from, reached)
      }
      return [...targets].every(to => reached.has(to))
    })
    if (!feasible) continue
    const unique = [...network].flatMap(([a, targets]) => [...targets].map(b => [a, b] as const))
    result.push({
      topology: { optionIndex, kind: option.kind, edges: unique },
      cost: fixed.plus(perEdge.times(exact(unique.length))), yieldFactor,
    })
  }
  return result
}

interface PricedModel {
  profile: ModelTierProfile
  cost: ReturnType<typeof effectiveCost>
  review: ReturnType<typeof effectiveCost>
  pass: Rational
}

type Conditions = Omit<ExecutionRequest, 'graph'>

function priceFleet({ taskClass, risk, fleet, remainingTokens, tracker }: Conditions,
  overrides?: TopologyOption['workByModel']): PricedModel[] {
  if (!taskClass.trim()) throw new RangeError('missing task class')
  probability(risk.minimumSuccess)
  probability(risk.maxFalseAccept)
  nonnegative(risk.reworkTokens)
  nonnegative(remainingTokens)
  const ids = new Set<string>()
  const models = fleet.map(offer => {
    const { profile } = offer
    const { id, priorSuccessByClass } = profile
    if (ids.has(id) || !Object.hasOwn(priorSuccessByClass, taskClass)) {
      throw new RangeError('duplicate model or missing prior')
    }
    ids.add(id)
    const layout = overrides && Object.hasOwn(overrides, id) ? overrides[id] : offer
    const cost = effectiveCost(profile, layout.work)
    const review = layout.review ?? offer.review
    const prior = exact(probability(priorSuccessByClass[taskClass]))
    return {
      profile, cost,
      review: review ? effectiveCost(profile, review) : profile.tier === 'verifier' ? cost : null,
      pass: tracker?.posterior([id, taskClass], prior) ?? prior,
    }
  })
  if (overrides && Object.keys(overrides).some(id => !ids.has(id))) throw new RangeError('unknown model')
  return models.sort((a, b) => a.profile.id < b.profile.id ? -1 : 1)
}

type Strategy = 'direct-fast' | 'direct-strong' | 'cascade-fast-verify-escalate' | 'dual-family-verified'

interface Path {
  strategy: Strategy
  producer: string
  verifier?: string
  onReject?: string
  escalation: Rational
  success: Rational
  falseAccept: Rational
  cost: Rational
  reserve: Rational
}

function* executionPaths(models: PricedModel[], { taskClass, tracker }: Conditions): Generator<Path> {
  const strong = models.filter(m => m.profile.tier === 'strong' && m.cost)
  const reviewers = models.filter(m => m.review)
  for (const { profile, cost, pass } of models) {
    if (profile.tier === 'verifier' || !cost) continue
    const producer = profile.id
    yield {
      strategy: profile.tier === 'fast' ? 'direct-fast' : 'direct-strong',
      producer, escalation: zero, success: pass, falseAccept: one.minus(pass),
      cost: cost.expected, reserve: cost.reserve,
    }
    for (const reviewer of reviewers) {
      const verifier = reviewer.profile.id
      const cross = profile.family !== reviewer.profile.family
      const rho = exact(probability(profile.errorCorrelationWith(reviewer.profile.family)))
      const rejectRate = (good: boolean, prior: Rational) =>
        tracker?.posterior([producer, taskClass, verifier, good], prior) ?? prior
      // A common-mode mistake bypasses review. Otherwise sensitivity and specificity
      // start at the reviewer's class prior and are calibrated separately.
      const rejectGood = rejectRate(true, one.minus(reviewer.pass))
      const rejectBad = rejectRate(false, one.minus(rho).times(reviewer.pass))
      const accepted = pass.times(one.minus(rejectGood))
      const missed = one.minus(pass).times(one.minus(rejectBad))
      const reject = one.minus(accepted).minus(missed)
      const checked = cost.expected.plus(reviewer.review!.expected)
      const reserved = cost.reserve.plus(reviewer.review!.reserve)
      if (cross) {
        yield {
          strategy: 'dual-family-verified', producer, verifier, escalation: zero,
          success: accepted, falseAccept: missed, cost: checked, reserve: reserved,
        }
      }
      if (profile.tier !== 'fast') continue
      for (const fallback of strong) {
        yield {
          strategy: 'cascade-fast-verify-escalate', producer, verifier, onReject: fallback.profile.id,
          escalation: reject,
          success: accepted.plus(reject.times(fallback.pass)),
          falseAccept: missed.plus(reject.times(one.minus(fallback.pass))),
          cost: checked.plus(reject.times(fallback.cost!.expected)),
          reserve: reserved.plus(fallback.cost!.reserve),
        }
      }
    }
  }
}

interface Score {
  output: Rational
  expected: Rational
  reserved: Rational
}

function score(request: Conditions, success: Rational, error: Rational, cost: Rational, reserve: Rational,
  { yieldFactor, cost: overhead }: Communication): Score | null {
  const { risk } = request
  const output = success.times(yieldFactor)
  if (output.compare(zero) <= 0 || output.compare(exact(risk.minimumSuccess)) < 0 ||
      error.compare(exact(risk.maxFalseAccept)) > 0) return null
  const penalty = exact(risk.reworkTokens)
  const reserved = reserve.plus(overhead).plus(error.compare(zero) > 0 ? penalty : zero)
  if (reserved.compare(exact(request.remainingTokens)) > 0) return null
  const expected = cost.plus(overhead).plus(error.times(penalty))
  return { output, expected, reserved }
}

function better(a: Score, b: Score) {
  const cmp = a.output.times(b.expected).compare(b.output.times(a.expected))
  if (cmp !== 0) return cmp > 0
  const reserve = a.reserved.compare(b.reserved)
  if (reserve !== 0) return reserve < 0
  return a.expected.compare(b.expected) < 0
}

export interface ExecutionPlan {
  strategy: Strategy
  producer: string
  verifier?: string
  onReject?: string
  topology?: Topology
  escalationProbability: number
  expectedYield: number
  falseAccept: number
  effectiveTokens: number
  reservedTokens: number
}

/** Exhaustive joint optimization. No model calls, mutations or implicit budget relaxation. */
export function planHeterogeneousExecution(request: ExecutionRequest): ExecutionPlan | null {
  const models = priceFleet(request)
  const options = communicationOptions(request.graph)
  let best: { path: Path, score: Score, topology?: Topology } | undefined
  for (const option of options) {
    const overrides = option.topology && request.graph?.options[option.topology.optionIndex].workByModel
    const placed = overrides ? priceFleet(request, overrides) : models
    for (const path of executionPaths(placed, request)) {
      const candidate = score(request, path.success, path.falseAccept, path.cost, path.reserve, option)
      if (candidate && (!best || better(candidate, best.score))) {
        best = { path, score: candidate, topology: option.topology }
      }
    }
  }
  if (!best) return null
  const { path, score: result, topology } = best
  return {
    strategy: path.strategy, producer: path.producer, verifier: path.verifier,
    onReject: path.onReject, topology,
    escalationProbability: path.escalation.toNumber(), expectedYield: result.output.toNumber(),
    falseAccept: path.falseAccept.toNumber(), effectiveTokens: result.expected.toNumber(),
    reservedTokens: result.reserved.toNumber(),
  }
}

interface FailoverRequest extends Conditions {
  current: ModelRoute
  trigger: '429' | 'quota' | 'budget'
  unavailable?: readonly string[]
  allowRoute?: (route: Readonly<ModelRoute>) => boolean
}

/** Returns a proposal for Roster.switchModel at a committed boundary. */
export function selectFailoverTier(request: FailoverRequest) {
  const { current, trigger, unavailable, allowRoute } = request
  const models = priceFleet(request)
  const active = models.find(m => m.profile.id === current.model)
  if (!active || !['429', 'quota', 'budget'].includes(trigger)) throw new RangeError('invalid failover')
  const reason: Exclude<SwitchReason, 'operator'> = trigger === '429' ? 'capacity' : trigger
  const currentExpected = active.cost?.expected.plus(one.minus(active.pass).times(exact(request.risk.reworkTokens)))
  let best: { route: ModelRoute, score: Score } | undefined
  for (const { profile, cost, pass } of models) {
    if (!cost || profile.id === current.model || unavailable?.includes(profile.id) ||
        (profile.tier === 'verifier') !== (active.profile.tier === 'verifier')) continue
    const route = { model: profile.id, effort: current.effort }
    if (allowRoute && !allowRoute(route)) continue
    const candidate = score(request, pass, one.minus(pass), cost.expected, cost.reserve,
      { cost: zero, yieldFactor: one })
    if (!candidate) continue
    if (trigger === 'budget' && currentExpected && candidate.expected.compare(currentExpected) >= 0) continue
    if (!best || better(candidate, best.score)) best = { route, score: candidate }
  }
  return { trigger, reason, route: best?.route ?? null }
}
