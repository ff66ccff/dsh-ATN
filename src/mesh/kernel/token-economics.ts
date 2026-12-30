export type ModelFamily = 'deepseek' | 'orthogonal'

export interface ModelTierProfile {
  readonly id: string
  readonly family: ModelFamily
  readonly tier: 'fast' | 'strong' | 'verifier'
  readonly inputWeight: number
  readonly cachedInputDiscount: number
  readonly outputWeight: number
  readonly maxContextTokens: number
  readonly priorSuccessByClass: Readonly<Record<string, number>>
  /** Common-mode miss probability conditional on an incorrect draft. */
  errorCorrelationWith(otherFamily: ModelFamily): number
}

interface Turn {
  dynamicTokens: number
  outputTokens: number
  cacheHitRate?: number
}

export interface TokenWorkload {
  mode: 'append-only' | 'isolated'
  prefixTokens: number
  cacheHitRate: number
  turns: readonly Turn[]
}

export function probability(n: number): number {
  if (!Number.isFinite(n) || n < 0 || n > 1) throw new RangeError('invalid probability')
  return n
}

function count(n: number): number {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('invalid token count')
  return n
}

export function nonnegative(n: number): number {
  if (!Number.isFinite(n) || n < 0) throw new RangeError('invalid effective tokens')
  return n
}

// Keep host-supplied decimal weights exact through comparison, including ties.
// Reduce after each operation so the denominator cannot grow with repeated turns.
export class Rational {
  private constructor(private readonly n: bigint, private readonly d: bigint) {}

  static from(value: number | bigint): Rational {
    if (typeof value === 'bigint') return new Rational(value, 1n)
    if (!Number.isFinite(value)) throw new RangeError('non-finite quantity')
    if (Number.isSafeInteger(value)) return new Rational(BigInt(value), 1n)
    const [mantissa, exponent = '0'] = value.toString().split('e')
    const places = (mantissa.split('.')[1]?.length ?? 0) - Number(exponent)
    const digits = BigInt(mantissa.replace('.', ''))
    return places < 0
      ? new Rational(digits * 10n ** BigInt(-places), 1n)
      : new Rational(digits, 10n ** BigInt(places))
  }

  private static reduced(n: bigint, d: bigint): Rational {
    let a = n < 0n ? -n : n
    let b = d
    while (b) [a, b] = [b, a % b]
    return new Rational(n / a, d / a)
  }

  plus(b: Rational) {
    return Rational.reduced(this.n * b.d + b.n * this.d, this.d * b.d)
  }

  minus(b: Rational) {
    return Rational.reduced(this.n * b.d - b.n * this.d, this.d * b.d)
  }

  times(b: Rational) {
    return Rational.reduced(this.n * b.n, this.d * b.d)
  }

  over(b: Rational) {
    if (b.n <= 0n) throw new RangeError('non-positive denominator')
    return Rational.reduced(this.n * b.d, this.d * b.n)
  }

  compare(b: Rational) {
    const diff = this.n * b.d - b.n * this.d
    return diff < 0n ? -1 : diff > 0n ? 1 : 0
  }

  toNumber(): number {
    if (!this.n) return 0
    const magnitude = this.n < 0n ? -this.n : this.n
    const scale = Math.max(0, 24 + this.d.toString().length - magnitude.toString().length)
    const value = Number(String(this.n * 10n ** BigInt(scale) / this.d) + 'e-' + scale)
    if (!Number.isFinite(value) || value === 0) throw new RangeError('quantity outside number range')
    return value
  }
}

const exact = Rational.from
const one = exact(1)
const zero = exact(0)

function validateProfile(profile: ModelTierProfile) {
  if (!profile.id.trim() || !['fast', 'strong', 'verifier'].includes(profile.tier) ||
      !['deepseek', 'orthogonal'].includes(profile.family) || !count(profile.maxContextTokens) ||
      !nonnegative(profile.inputWeight) || !nonnegative(profile.outputWeight) ||
      !probability(profile.cachedInputDiscount) || typeof profile.errorCorrelationWith !== 'function') {
    throw new RangeError('invalid tier profile')
  }
  for (const prior of Object.values(profile.priorSuccessByClass)) probability(prior)
}

/** Null means a well-formed request exceeds physical context capacity. */
export function effectiveCost(profile: ModelTierProfile, work: TokenWorkload) {
  validateProfile(profile)
  if (!['isolated', 'append-only'].includes(work.mode) || !work.turns.length) {
    throw new RangeError('invalid workload')
  }
  const prefix = count(work.prefixTokens)
  probability(work.cacheHitRate)
  const discount = one.minus(exact(profile.cachedInputDiscount))
  let history = 0n
  let rawInput = 0n
  let cached = zero
  let output = 0n
  let fits = true
  for (const turn of work.turns) {
    const hit = exact(probability(turn.cacheHitRate === undefined ? work.cacheHitRate : turn.cacheHitRate))
    const dynamic = BigInt(count(turn.dynamicTokens))
    const generated = BigInt(count(turn.outputTokens))
    const raw = history + dynamic + generated
    if (BigInt(prefix) + raw > profile.maxContextTokens) fits = false
    rawInput += BigInt(prefix) + history + dynamic
    cached = cached.plus(exact(prefix).times(hit))
    output += generated
    if (work.mode === 'append-only') history = raw
  }
  if (!rawInput && !output) throw new RangeError('empty work')
  if (!fits) return null
  const inputWeight = exact(profile.inputWeight)
  const reserve = exact(rawInput).times(inputWeight).plus(exact(output).times(exact(profile.outputWeight)))
  const expected = reserve.minus(cached.times(discount).times(inputWeight))
  return { expected, reserve }
}

export function computeEffectiveTokens(profile: ModelTierProfile, work: TokenWorkload): number {
  const cost = effectiveCost(profile, work)
  if (!cost) throw new RangeError('context exceeded')
  return cost.expected.toNumber()
}

interface Score {
  expectedYield: number | bigint
  effectiveTokens: number | bigint
}

/** Positive iff a is better. Cross-products never pass through floating point. */
export function compareYieldPerToken(a: Score, b: Score): -1 | 0 | 1 {
  const ay = exact(a.expectedYield)
  const by = exact(b.expectedYield)
  const at = exact(a.effectiveTokens)
  const bt = exact(b.effectiveTokens)
  if (ay.compare(zero) < 0 || by.compare(zero) < 0 || at.compare(zero) <= 0 || bt.compare(zero) <= 0) {
    throw new RangeError('invalid yield or cost')
  }
  return ay.times(bt).compare(by.times(at))
}

interface ReplaySession extends Turn {
  profile: ModelTierProfile
  prefixTokens: number
  cacheHitRate: number
}

function firstTurn(session: ReplaySession): Rational {
  const cost = effectiveCost(session.profile, { ...session, mode: 'isolated', turns: [session] })
  if (!cost) throw new RangeError('context exceeded')
  return cost.expected
}

export function estimateReplayCrossover(input: {
  solo: ReplaySession
  specialist: ReplaySession
  setupTokens: number
  coordinationTokensPerTask: number
}) {
  const { solo, specialist } = input
  const advantage = firstTurn(solo).minus(firstTurn(specialist))
    .minus(exact(nonnegative(input.coordinationTokensPerTask)))
  const setup = exact(nonnegative(input.setupTokens))
  const history = BigInt(solo.dynamicTokens) + BigInt(solo.outputTokens)
  const replay = exact(history).times(exact(solo.profile.inputWeight))
  const maxSoloSubtasks = history
    ? Number(BigInt(solo.profile.maxContextTokens - solo.prefixTokens) / history)
    : null
  if (!history && advantage.compare(zero) <= 0) return { firstCheaper: null, maxSoloSubtasks }

  // For positive k, advantage + replay*(k-1)/2 - setup/k is nondecreasing.
  const wins = (k: bigint) => advantage.times(exact(k))
    .plus(replay.times(exact(k * (k - 1n) / 2n))).compare(setup) > 0
  let lo = 0n
  let hi = BigInt(Number.MAX_SAFE_INTEGER)
  if (!wins(hi)) throw new RangeError('crossover outside safe integer range')
  while (hi - lo > 1n) {
    const mid = (hi + lo) / 2n
    if (wins(mid)) hi = mid
    else lo = mid
  }
  return { firstCheaper: Number(hi), maxSoloSubtasks }
}

export function measureMessageSavings(input: {
  raw: string
  pointer: string
  recipients: number
  encode: (text: string) => readonly number[]
  prefix?: { expected: string, nextPrompt: string }
}) {
  const { raw, pointer, recipients, prefix, encode } = input
  if (!count(recipients) || !/^\[source:[^\s@\[\]]+@[^\s@\[\]]+\]$/u.test(pointer)) {
    throw new RangeError('invalid broadcast')
  }
  function tokens(text: string) {
    const ids = encode(text)
    for (const id of ids) count(id)
    return ids
  }
  const saved = (before: number, after: number) => count(before * recipients) - count(after * recipients)
  let stablePrefixTokens = 0
  const warnings: 'prefix-invalidated'[] = []
  if (prefix) {
    const expected = tokens(prefix.expected)
    const actual = tokens(prefix.nextPrompt)
    while (stablePrefixTokens < expected.length && expected[stablePrefixTokens] === actual[stablePrefixTokens]) {
      stablePrefixTokens++
    }
    if (stablePrefixTokens < expected.length) warnings.push('prefix-invalidated')
  }
  return {
    tokensSaved: saved(tokens(raw).length, tokens(pointer).length),
    bytesSaved: saved(Buffer.byteLength(raw), Buffer.byteLength(pointer)),
    stablePrefixTokens, warnings,
  }
}
