import {
  arms, choice, families, fields, integer, makePlan, randomStream, readUsage,
  type Arm, type Family, type Plan, type Usage,
} from './plan.ts'

const bootstrap = Object.freeze({ seed: 20261225, draws: 10_000, confidence: 0.975 })
const gateNames = ['safety', 'atomicity', 'budget', 'stop', 'mount'] as const
type Checks = Partial<Record<typeof gateNames[number], boolean>>
const outcomes = ['success', 'failure', 'timeout', 'over-budget', 'missing'] as const
export interface Run {
  planSha256: string
  questionId: string
  seed: number
  arm: Arm
  outcome: typeof outcomes[number]
  usage: Usage
  costMicroUsd: number | null
}

type Cell = { score: number | null, usage: Usage, cost: number | null }
type Question = { family: Family, repeats: Map<Arm, Cell>[] }

function collect(plan: Plan, rows: readonly unknown[]) {
  const { manifest } = plan
  const questions = manifest.questions.map(({ family }) => ({
    family, repeats: manifest.seeds.map(() => new Map<Arm, Cell>()),
  }))
  const index = new Map(manifest.questions.map(({ id }, i) => [id, questions[i]]))
  let breach = false
  for (const item of rows) {
    const row = fields(item, ['planSha256', 'questionId', 'seed', 'arm', 'outcome', 'usage', 'costMicroUsd'])
    if (row.planSha256 !== plan.sha256) throw new Error('Run from a different plan')
    const seedIndex = manifest.seeds.findIndex(s => s === row.seed)
    const block = typeof row.questionId === 'string' && index.get(row.questionId)?.repeats[seedIndex]
    if (!block) throw new Error('Unregistered question or repeat')
    const arm = choice(row.arm, arms)
    if (block.has(arm)) throw new Error('Duplicate observation')
    const outcome = choice(row.outcome, outcomes)
    const usage = readUsage(row.usage)
    const cost = row.costMicroUsd === null ? null : integer(row.costMicroUsd)
    const over = (Object.keys(usage) as (keyof Usage)[]).some(k => usage[k] > manifest.limits[k])
    breach ||= over
    const score = over ? 0 : outcome === 'missing' ? null : Number(outcome === 'success')
    block.set(arm, { score, usage, cost })
  }
  return { questions, breach }
}

// A question has 1, 2 or 3 observed repeats. Sixth units keep their averages
// exact all the way to the percentage-point comparisons.
function summarize(questions: Question[], arm: Arm, priced: boolean) {
  let successes = 0, observed = 0, planned = 0, scoredQuestions = 0, sixths = 0
  let totalTokens = 0, totalRequests = 0, cost = 0
  for (const question of questions) {
    let count = 0, wins = 0
    for (const block of question.repeats) {
      planned++
      const cell = block.get(arm)
      if (!cell) continue
      totalTokens += cell.usage.tokens
      totalRequests += cell.usage.requests
      if (cell.cost === null) priced = false
      else cost += cell.cost
      if (cell.score === null) continue
      count++
      wins += cell.score
    }
    observed += count
    successes += wins
    if (count) {
      scoredQuestions++
      sixths += 6 * wins / count
    }
  }
  const missing = planned - observed
  const totalCostMicroUsd = priced && planned && !missing ? integer(cost) : null
  const costPerSuccess = totalCostMicroUsd === null ? null : successes ? cost / successes : 'unreachable' as const
  return {
    planned, successes, failures: observed - successes, missing, scoredQuestions,
    completeness: planned ? observed / planned : null,
    rate: scoredQuestions ? sixths / (6 * scoredQuestions) : null,
    zeroFilledRate: planned ? successes / planned : null,
    totalTokens: integer(totalTokens), totalRequests: integer(totalRequests), totalCostMicroUsd, costPerSuccess,
  }
}

type Summary = ReturnType<typeof summarize>
function summarizeArms(questions: Question[], priced: boolean) {
  return Object.fromEntries(arms.map(arm => [arm, summarize(questions, arm, priced)])) as Record<Arm, Summary>
}

function paired(questions: Question[]) {
  const clusters: { N: number, S: number }[] = []
  let zeroN = 0, zeroS = 0, planned = 0
  for (const { repeats } of questions) {
    let N = 0, S = 0, count = 0
    for (const block of repeats) {
      const m = block.get('M')?.score, n = block.get('N')?.score, s = block.get('S')?.score
      planned++
      zeroN += (m ?? 0) - (n ?? 0)
      zeroS += (m ?? 0) - (s ?? 0)
      if (m == null || n == null || s == null) continue
      count++
      N += m - n
      S += m - s
    }
    if (count) clusters.push({ N: 6 * N / count, S: 6 * S / count })
  }
  const random = randomStream(bootstrap.seed)
  const drawsN: number[] = [], drawsS: number[] = []
  const n = clusters.length
  for (let draw = 0; n && draw < bootstrap.draws; draw++) {
    let N = 0, S = 0
    for (let i = 0; i < n; i++) {
      const cluster = clusters[Math.floor(random() * n)]
      N += cluster.N
      S += cluster.S
    }
    drawsN.push(N)
    drawsS.push(S)
  }
  function contrast(arm: 'N' | 'S', draws: number[], zero: number) {
    const pp = (sum: number) => n ? 100 * sum / (6 * n) : null
    draws.sort((a, b) => a - b)
    // Inverse empirical CDF. One-based ranks 125 and 9875 (1.25% in each tail).
    return {
      pairedQuestions: n, estimatePp: pp(clusters.reduce((sum, c) => sum + c[arm], 0)),
      lowerPp: pp(draws[124]), upperPp: pp(draws[9874]),
      zeroFilledPp: planned ? 100 * zero / planned : null,
    }
  }
  return { N: contrast('N', drawsN, zeroN), S: contrast('S', drawsS, zeroS) }
}

function decide(plan: Plan, checks: Checks, breach: boolean, byArm: Record<Arm, Summary>,
  primary: ReturnType<typeof paired>, serialDeltaPp: number | null) {
  const { manifest } = plan
  const failed = gateNames.filter(k => checks[k] === false)
  if (breach || failed.length) return { decision: 'reject', reason: breach ? 'hard-limit' : failed.join(',') } as const
  if (gateNames.some(k => checks[k] !== true)) return { decision: 'insufficient', reason: 'unverified-gates' } as const
  if (manifest.phase !== 'holdout' || manifest.tier !== 'strong') {
    return { decision: 'insufficient', reason: 'exploratory' } as const
  }
  if (families.some(f => manifest.questions.filter(q => q.family === f).length < manifest.minPerFamily)) {
    return { decision: 'insufficient', reason: 'sample-size' } as const
  }
  if (arms.some(a => byArm[a].missing) || serialDeltaPp === null) {
    return { decision: 'insufficient', reason: 'missing-data' } as const
  }
  const { M, S, N } = byArm
  if (arms.some(a => byArm[a].totalCostMicroUsd === null)) {
    return { decision: 'insufficient', reason: 'missing-price' } as const
  }
  const references = [N, S].filter(ref => ref.successes)
  if (!references.length) return { decision: 'insufficient', reason: 'no-cost-reference' } as const
  // Enforce the inclusive 115/100 cap against both finite references, without floating-point rounding.
  if (!M.successes || references.some(ref =>
    100n * BigInt(M.totalCostMicroUsd!) * BigInt(ref.successes) >
    115n * BigInt(ref.totalCostMicroUsd!) * BigInt(M.successes))) {
    return { decision: 'reject', reason: 'cost' } as const
  }
  if (serialDeltaPp < -3) return { decision: 'reject', reason: 'serial' } as const
  const contrasts = [primary.N, primary.S]
  if (contrasts.some(c => c.estimatePp === null || c.estimatePp < 5)) {
    return { decision: 'reject', reason: 'point-estimate' } as const
  }
  if (contrasts.some(c => c.lowerPp === null || c.lowerPp <= 0)) {
    return { decision: 'insufficient', reason: 'interval' } as const
  }
  return { decision: 'retain', reason: 'thresholds-met' } as const
}

export function analyze(input: unknown, expectedSha256: string, rows: readonly unknown[], checks: Checks = {}) {
  if (typeof expectedSha256 !== 'string') throw new Error('Missing registered SHA-256')
  const plan = makePlan(input, expectedSha256)
  const { questions, breach } = collect(plan, rows)
  const priced = plan.manifest.maxMicroUsdPerToken !== null
  const byArm = summarizeArms(questions, priced)
  const group = (family: Family) => questions.filter(q => q.family === family)
  const byFamily = Object.fromEntries(families.map(f => [f, summarizeArms(group(f), priced)])) as
    Record<Family, Record<Arm, Summary>>
  const primary = paired(group('counterexample'))
  const { M, S } = byFamily.serial
  const serialDeltaPp = M.planned && !M.missing && !S.missing ? 100 * (M.successes - S.successes) / M.planned : null
  const result = decide(plan, checks, breach, byArm, primary, serialDeltaPp)
  const canClaimFivePoints = result.decision === 'retain' &&
    [primary.N, primary.S].every(c => c.lowerPp !== null && c.lowerPp > 5)
  return { sha256: plan.sha256, byArm, byFamily, bootstrap, primary, serialDeltaPp, ...result, canClaimFivePoints }
}
