/**
 * Group-sequential plan for the paired CCE cost/quality gate.
 *
 * The one-sided exact sign test is computed on discordant pairs only. Each of the
 * K interim looks spends alpha/K, so the overall type-I error is bounded by the
 * union bound without depending on the joint distribution; futility stops when
 * even a perfect remainder cannot reach the final-look boundary.
 *
 * Everything here is deterministic arithmetic: no provider call, no simulation
 * randomness. Paid runs only need the expected number of pairs this prints.
 */

export interface SequentialLook {
  /** Pairs evaluated by this look. */
  readonly pairs: number
  /** Per-look alpha after the Bonferroni split. */
  readonly alpha: number
  /** Minimum gains at this look that reject the null. */
  readonly criticalGains: number
}

export interface SequentialPlan {
  readonly maxPairs: number
  readonly alpha: number
  readonly looks: readonly SequentialLook[]
  readonly method: string
  readonly limitation: string
}

function binomialCoefficient(n: number, k: number): number {
  if (k < 0 || k > n) return 0
  const m = Math.min(k, n - k)
  let result = 1
  for (let index = 1; index <= m; index += 1) result = result * (n - m + index) / index
  return result
}

/** Exact one-sided p-value of observing at least `gains` discordant wins. */
export function signTestPValue(gains: number, losses: number): number {
  if (!Number.isSafeInteger(gains) || !Number.isSafeInteger(losses) || gains < 0 || losses < 0) {
    throw new Error('Discordant counts must be non-negative integers')
  }
  const discordant = gains + losses
  if (discordant === 0) return 1
  let tail = 0
  for (let k = gains; k <= discordant; k += 1) tail += binomialCoefficient(discordant, k)
  return tail / 2 ** discordant
}

/** Smallest number of gains, given `losses`, whose exact p-value is at most alpha. */
export function criticalGains(losses: number, alpha: number): number {
  if (!(alpha > 0 && alpha < 1)) throw new Error('alpha must be between zero and one')
  for (let gains = 0; gains <= 10_000; gains += 1) {
    if (signTestPValue(gains, losses) <= alpha) return gains
  }
  return Number.POSITIVE_INFINITY
}

export function planSequential(options: { maxPairs: number; looks?: readonly number[]; alpha?: number }): SequentialPlan {
  const maxPairs = options.maxPairs
  const alpha = options.alpha ?? 0.05
  if (!Number.isSafeInteger(maxPairs) || maxPairs < 2) throw new Error('maxPairs must be an integer of at least two')
  if (!(alpha > 0 && alpha < 1)) throw new Error('alpha must be between zero and one')
  const looks = [...(options.looks ?? [Math.ceil(maxPairs / 2), maxPairs])]
  if (!looks.length || looks.some((pairs) => !Number.isSafeInteger(pairs) || pairs < 1 || pairs > maxPairs)) {
    throw new Error('each look must be an integer pair count within maxPairs')
  }
  if (new Set(looks).size !== looks.length) throw new Error('looks must be distinct')
  if (looks.at(-1) !== maxPairs) throw new Error('the last look must equal maxPairs')
  const perLook = alpha / looks.length
  return {
    maxPairs,
    alpha,
    looks: looks.map((pairs) => ({ pairs, alpha: perLook,
      // With zero losses the smallest discordance count that still reaches the
      // boundary; the decision function additionally handles observed losses.
      criticalGains: criticalGains(0, perLook) })),
    method: 'one-sided exact sign test on discordant pairs; Bonferroni per-look alpha',
    limitation: 'Bonferroni is conservative: it bounds type-I exactly but gives up power versus a spending function.',
  }
}

export type SequentialDecision = 'stop-superior' | 'stop-futility' | 'continue'

/**
 * Decide one look. Superiority uses the exact p-value at the observed discordance;
 * futility stops when even winning every remaining pair cannot reach the boundary.
 */
export function decideSequential(plan: SequentialPlan, pairs: number, gains: number, losses: number): SequentialDecision {
  if (!Number.isSafeInteger(pairs) || pairs < 0 || pairs > plan.maxPairs) throw new Error('pairs must be within the plan')
  const look = plan.looks.find((entry) => entry.pairs === pairs)
  if (look === undefined) throw new Error('pairs must match a planned look')
  if (signTestPValue(gains, losses) <= look.alpha) return 'stop-superior'
  const finalAlpha = plan.looks.at(-1)!.alpha
  const remaining = plan.maxPairs - pairs
  // The most favourable remainder is either every remaining pair a win or every
  // remaining pair a tie; anything else is worse, so the smaller p-value bounds
  // the best outcome this design can still reach.
  const bestReachable = Math.min(
    signTestPValue(gains + remaining, losses),
    signTestPValue(gains, losses),
  )
  if (bestReachable > finalAlpha) return 'stop-futility'
  if (look.pairs === plan.maxPairs) return 'stop-futility'
  return 'continue'
}

export interface ExpectedStop {
  /** Expected number of pairs consumed. */
  readonly expectedPairs: number
  /** Probability of stopping for superiority by the final look. */
  readonly power: number
  /** Probability of stopping early for futility. */
  readonly futility: number
}

/**
 * Exact expected stopping time under a trinomial alternative.
 *
 * `discordance` is the probability that a pair disagrees, split evenly around
 * `effect` (the true win-rate difference among discordant pairs).
 */
export function expectedStop(plan: SequentialPlan, discordance: number, effect = 0): ExpectedStop {
  if (!(discordance >= Math.abs(effect)) || discordance > 1) throw new Error('Invalid alternative')
  if (Math.abs(effect) > 1) throw new Error('Invalid effect')
  const win = (discordance + effect) / 2
  const lose = (discordance - effect) / 2
  const tie = 1 - discordance
  const state = new Map<string, number>([[`0|0|0`, 1]])
  let expectedPairs = 0
  let power = 0
  let futility = 0
  const looks = new Map(plan.looks.map((look) => [look.pairs, look]))
  for (let pairs = 1; pairs <= plan.maxPairs; pairs += 1) {
    const next = new Map<string, number>()
    for (const [key, probability] of state) {
      const [pairsSoFar, gains, losses] = key.split('|').map(Number) as [number, number, number]
      for (const [bucket, weight] of [['g', win], ['l', lose], ['t', tie]] as const) {
        if (weight <= 0) continue
        const g = gains + (bucket === 'g' ? 1 : 0)
        const l = losses + (bucket === 'l' ? 1 : 0)
        const pathProbability = probability * weight
        const reached = pairsSoFar + 1
        const look = looks.get(reached)
        if (look !== undefined) {
          const decision = decideSequential(plan, reached, g, l)
          if (decision !== 'continue') {
            expectedPairs += pathProbability * reached
            if (decision === 'stop-superior') power += pathProbability
            else futility += pathProbability
            continue
          }
        }
        const id = reached + '|' + g + '|' + l
        next.set(id, (next.get(id) ?? 0) + pathProbability)
      }
    }
    state.clear()
    for (const [key, value] of next) state.set(key, value)
    if (state.size === 0) break
  }
  return { expectedPairs, power, futility }
}
