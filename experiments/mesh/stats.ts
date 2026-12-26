import {
  arms, choice, families, fields, integer, makePlan, randomStream, readUsage,
  type Arm, type Family, type Plan, type Usage,
} from './plan.ts'

const bootstrap = Object.freeze({ seed: 20261225, draws: 10_000, confidence: 0.975 })
const bootstrapV2 = Object.freeze({ seed: 20261225, draws: 100_000, confidence: 0.99 })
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
type Question = { family: Family, clusterId: string, repeats: Map<Arm, Cell>[] }

function collect(plan: Plan, rows: readonly unknown[], unpricedUnlimited: boolean) {
  const { manifest } = plan
  const questions = manifest.questions.map(question => ({
    family: question.family,
    clusterId: ('clusterId' in question ? question.clusterId : question.id),
    repeats: manifest.seeds.map(() => new Map<Arm, Cell>()),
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
    const over = (Object.keys(usage) as (keyof Usage)[]).some(k =>
      !(unpricedUnlimited && k === 'tokens') && usage[k] > manifest.limits[k])
    breach ||= over
    const score = over ? 0 : outcome === 'missing' ? null : Number(outcome === 'success')
    block.set(arm, { score, usage, cost: unpricedUnlimited ? null : cost })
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

type V2Interval = {
  estimatePp: number | null
  lowerPp: number | null
  upperPp: number | null
  clusterCount: number
  degenerate: boolean
}
type V2CostInterval = {
  estimateRatio: number | null
  lowerRatio: number | null
  upperRatio: number | null
  clusterCount: number
  degenerate: boolean
}
type CostCell = { cost: number, successes: number, count: number, invalid: boolean }
type CostTotals = Record<Family, Record<Arm, CostCell>>
type FlatCostTotals = { cost: number[], successes: number[], count: number[], invalid: boolean[] }
type V2Cluster = {
  primaryN: number | null
  primaryS: number | null
  serial: number | null
  cost: CostTotals
  flatCost: FlatCostTotals
}

const familyIndex = Object.fromEntries(families.map((family, index) => [family, index])) as Record<Family, number>
const armIndex = Object.fromEntries(arms.map((arm, index) => [arm, index])) as Record<Arm, number>
const flatCostSize = families.length * arms.length

function mean(values: readonly number[]) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null
}

function questionContrast(question: Question, reference: 'N' | 'S') {
  let count = 0, delta = 0
  for (const block of question.repeats) {
    const m = block.get('M')?.score
    const ref = block.get(reference)?.score
    if (m == null || ref == null) continue
    count++
    delta += m - ref
  }
  return count ? 100 * delta / count : null
}

function questionSerial(question: Question) {
  return questionContrast(question, 'S')
}

function emptyCostTotals(): CostTotals {
  return Object.fromEntries(families.map(family => [family, Object.fromEntries(arms.map(arm => [arm, {
    cost: 0, successes: 0, count: 0, invalid: false,
  }]))])) as CostTotals
}

function addCostTotals(target: CostTotals, source: CostTotals) {
  for (const family of families) for (const arm of arms) {
    const to = target[family][arm]
    const from = source[family][arm]
    to.cost += from.cost
    to.successes += from.successes
    to.count += from.count
    to.invalid ||= from.invalid
  }
}

function questionCost(question: Question): CostTotals {
  const totals = emptyCostTotals()
  for (const arm of arms) for (const block of question.repeats) {
    const cell = block.get(arm)
    if (!cell) {
      totals[question.family][arm].invalid = true
      continue
    }
    const total = totals[question.family][arm]
    total.count++
    if (cell.cost === null || cell.score === null) total.invalid = true
    else {
      total.cost += cell.cost
      total.successes += cell.score
    }
  }
  return totals
}

function costRatio(totals: CostTotals, reference: 'N' | 'S') {
  const costs = { M: 0, N: 0, S: 0 }
  const rates = { M: 0, N: 0, S: 0 }
  for (const family of families) {
    const m = totals[family].M
    const ref = totals[family][reference]
    if (m.invalid || ref.invalid || !m.count || !ref.count) return null
    costs.M += m.cost / m.count
    costs[reference] += ref.cost / ref.count
    rates.M += m.successes / m.count
    rates[reference] += ref.successes / ref.count
  }
  if (!rates.M || !rates[reference]) return null
  return (costs.M / rates.M) / (costs[reference] / rates[reference])
}

function emptyFlatCost(): FlatCostTotals {
  return {
    cost: Array(flatCostSize).fill(0),
    successes: Array(flatCostSize).fill(0),
    count: Array(flatCostSize).fill(0),
    invalid: Array(flatCostSize).fill(false),
  }
}

function flatCost(totals: CostTotals): FlatCostTotals {
  const result = emptyFlatCost()
  for (const family of families) for (const arm of arms) {
    const index = familyIndex[family] * arms.length + armIndex[arm]
    const cell = totals[family][arm]
    result.cost[index] = cell.cost
    result.successes[index] = cell.successes
    result.count[index] = cell.count
    result.invalid[index] = cell.invalid
  }
  return result
}

function addFlatCost(target: FlatCostTotals, source: FlatCostTotals) {
  for (let index = 0; index < flatCostSize; index++) {
    target.cost[index] += source.cost[index]
    target.successes[index] += source.successes[index]
    target.count[index] += source.count[index]
    target.invalid[index] ||= source.invalid[index]
  }
}

function flatCostRatio(totals: FlatCostTotals, reference: 'N' | 'S') {
  let meshCost = 0, meshRate = 0, referenceCost = 0, referenceRate = 0
  const refIndex = armIndex[reference]
  for (const family of families) {
    const base = familyIndex[family] * arms.length
    const mesh = base + armIndex.M
    const ref = base + refIndex
    if (totals.invalid[mesh] || totals.invalid[ref] || !totals.count[mesh] || !totals.count[ref]) return null
    meshCost += totals.cost[mesh] / totals.count[mesh]
    meshRate += totals.successes[mesh] / totals.count[mesh]
    referenceCost += totals.cost[ref] / totals.count[ref]
    referenceRate += totals.successes[ref] / totals.count[ref]
  }
  if (!meshRate || !referenceRate) return null
  return (meshCost / meshRate) / (referenceCost / referenceRate)
}

function interval(draws: readonly (number | null)[], estimate: number | null, clusterCount: number): V2Interval {
  if (!draws.length || draws.some(value => value === null || !Number.isFinite(value))) {
    return { estimatePp: estimate, lowerPp: null, upperPp: null, clusterCount, degenerate: false }
  }
  const sorted = [...draws] as number[]
  sorted.sort((a, b) => a - b)
  const lowerIndex = Math.floor((1 - bootstrapV2.confidence) / 2 * sorted.length)
  const upperIndex = Math.ceil((1 + bootstrapV2.confidence) / 2 * sorted.length) - 1
  const lowerPp = sorted[lowerIndex]
  const upperPp = sorted[upperIndex]
  return {
    estimatePp: estimate, lowerPp, upperPp, clusterCount,
    degenerate: clusterCount <= 1 || lowerPp === upperPp,
  }
}

function costInterval(draws: readonly (number | null)[], estimateRatio: number | null, clusterCount: number): V2CostInterval {
  if (!draws.length || draws.some(value => value === null || !Number.isFinite(value))) {
    return { estimateRatio, lowerRatio: null, upperRatio: null, clusterCount, degenerate: false }
  }
  const sorted = [...draws] as number[]
  sorted.sort((a, b) => a - b)
  const lowerIndex = Math.floor((1 - bootstrapV2.confidence) / 2 * sorted.length)
  const upperIndex = Math.ceil((1 + bootstrapV2.confidence) / 2 * sorted.length) - 1
  const lowerRatio = sorted[lowerIndex]
  const upperRatio = sorted[upperIndex]
  return {
    estimateRatio, lowerRatio, upperRatio, clusterCount,
    degenerate: clusterCount <= 1 || lowerRatio === upperRatio,
  }
}

function clusterValue(questions: Question[], family: Family, value: (question: Question) => number | null) {
  return mean(questions.filter(question => question.family === family)
    .map(value).filter((item): item is number => item !== null))
}

function v2Bootstrap(questions: Question[]) {
  const byCluster = new Map<string, Question[]>()
  for (const question of questions) byCluster.set(question.clusterId, [...(byCluster.get(question.clusterId) ?? []), question])
  const clusters: V2Cluster[] = [...byCluster.values()].map(group => ({
    primaryN: clusterValue(group, 'counterexample', question => questionContrast(question, 'N')),
    primaryS: clusterValue(group, 'counterexample', question => questionContrast(question, 'S')),
    serial: clusterValue(group, 'serial', questionSerial),
    cost: group.reduce((totals, question) => {
      addCostTotals(totals, questionCost(question))
      return totals
    }, emptyCostTotals()),
    flatCost: emptyFlatCost(),
  }))
  for (const cluster of clusters) cluster.flatCost = flatCost(cluster.cost)
  const clusterCount = clusters.length
  const primaryValues = (key: 'primaryN' | 'primaryS') => clusters.map(cluster => cluster[key])
  const primaryN = mean(primaryValues('primaryN').filter((value): value is number => value !== null))
  const primaryS = mean(primaryValues('primaryS').filter((value): value is number => value !== null))
  const serialDeltaPp = mean(clusters.map(cluster => cluster.serial).filter((value): value is number => value !== null))
  const allCosts = clusters.reduce((totals, cluster) => {
    addCostTotals(totals, cluster.cost)
    return totals
  }, emptyCostTotals())
  const costEstimateN = costRatio(allCosts, 'N')
  const costEstimateS = costRatio(allCosts, 'S')
  const drawsN: Array<number | null> = [], drawsS: Array<number | null> = [], drawsSerial: Array<number | null> = []
  const drawsCostN: Array<number | null> = [], drawsCostS: Array<number | null> = []
  const random = randomStream(bootstrapV2.seed)
  const drawCosts = emptyFlatCost()
  for (let draw = 0; draw < bootstrapV2.draws; draw++) {
    let sumN = 0, sumS = 0, sumSerial = 0, countN = 0, countS = 0, countSerial = 0
    drawCosts.cost.fill(0)
    drawCosts.successes.fill(0)
    drawCosts.count.fill(0)
    drawCosts.invalid.fill(false)
    for (let i = 0; i < clusterCount; i++) {
      const cluster = clusters[Math.floor(random() * clusterCount)]
      if (cluster.primaryN === null) countN = -1
      else if (countN >= 0) { sumN += cluster.primaryN; countN++ }
      if (cluster.primaryS === null) countS = -1
      else if (countS >= 0) { sumS += cluster.primaryS; countS++ }
      if (cluster.serial === null) countSerial = -1
      else if (countSerial >= 0) { sumSerial += cluster.serial; countSerial++ }
      addFlatCost(drawCosts, cluster.flatCost)
    }
    drawsN.push(countN > 0 ? sumN / countN : null)
    drawsS.push(countS > 0 ? sumS / countS : null)
    drawsSerial.push(countSerial > 0 ? sumSerial / countSerial : null)
    drawsCostN.push(flatCostRatio(drawCosts, 'N'))
    drawsCostS.push(flatCostRatio(drawCosts, 'S'))
  }
  const zeroFilled = (reference: 'N' | 'S') => {
    let planned = 0, delta = 0
    for (const question of questions.filter(item => item.family === 'counterexample')) for (const block of question.repeats) {
      planned++
      delta += (block.get('M')?.score ?? 0) - (block.get(reference)?.score ?? 0)
    }
    return planned ? 100 * delta / planned : null
  }
  const primary = {
    N: { ...interval(drawsN, primaryN, clusters.filter(cluster => cluster.primaryN !== null).length), zeroFilledPp: zeroFilled('N') },
    S: { ...interval(drawsS, primaryS, clusters.filter(cluster => cluster.primaryS !== null).length), zeroFilledPp: zeroFilled('S') },
  }
  return {
    primary,
    serial: interval(drawsSerial, serialDeltaPp, clusters.filter(cluster => cluster.serial !== null).length),
    cost: {
      N: costInterval(drawsCostN, costEstimateN, clusterCount),
      S: costInterval(drawsCostS, costEstimateS, clusterCount),
    },
    resampling: Object.freeze({ unit: 'source-cluster', clusterCount, draws: bootstrapV2.draws, confidence: bootstrapV2.confidence }),
    serialDeltaPp,
  }
}

function decideV2(plan: Plan, checks: Checks, breach: boolean, byArm: Record<Arm, Summary>, stats: ReturnType<typeof v2Bootstrap>) {
  const { manifest } = plan
  const failed = gateNames.filter(key => checks[key] === false)
  if (breach || failed.length) return { decision: 'reject', reason: breach ? 'hard-limit' : failed.join(',') } as const
  if (gateNames.some(key => checks[key] !== true)) return { decision: 'insufficient', reason: 'unverified-gates' } as const
  if (manifest.phase !== 'holdout' || manifest.tier !== 'strong') return { decision: 'insufficient', reason: 'exploratory' } as const
  if (families.some(family => manifest.questions.filter(question => question.family === family).length < manifest.minPerFamily)) {
    return { decision: 'insufficient', reason: 'sample-size' } as const
  }
  if (arms.some(arm => byArm[arm].missing)) return { decision: 'insufficient', reason: 'missing-data' } as const
  if (arms.some(arm => byArm[arm].totalCostMicroUsd === null)) return { decision: 'insufficient', reason: 'missing-price' } as const
  if (!byArm.M.successes || !byArm.N.successes && !byArm.S.successes) return { decision: 'insufficient', reason: 'no-cost-reference' } as const
  const primary = [stats.primary.N, stats.primary.S]
  const intervals = [...primary, stats.serial]
  const costs = [stats.cost.N, stats.cost.S]
  if (intervals.some(item => item.lowerPp === null || item.upperPp === null) ||
      costs.some(item => item.lowerRatio === null || item.upperRatio === null)) {
    return { decision: 'insufficient', reason: 'interval' } as const
  }
  if (primary.some(item => item.estimatePp === null || item.estimatePp < 5)) return { decision: 'reject', reason: 'point-estimate' } as const
  if (intervals.some(item => item.degenerate) || costs.some(item => item.degenerate)) {
    return { decision: 'insufficient', reason: 'interval' } as const
  }
  if (primary.some(item => item.lowerPp === null || item.lowerPp <= 0)) return { decision: 'insufficient', reason: 'interval' } as const
  if (stats.serial.lowerPp! < -3) return { decision: 'reject', reason: 'serial-interval' } as const
  if (costs.some(item => item.upperRatio! > 1.15)) return { decision: 'reject', reason: 'cost-interval' } as const
  return { decision: 'retain', reason: 'thresholds-met' } as const
}

export function analyze(input: unknown, expectedSha256: string, rows: readonly unknown[], checks: Checks = {},
  mode?: 'unpriced-unlimited') {
  if (typeof expectedSha256 !== 'string') throw new Error('Missing registered SHA-256')
  const plan = makePlan(input, expectedSha256)
  // Preserve the registered plan and actual usage. Only v2 can opt out of both token caps and cost inference.
  const unpricedUnlimited = plan.manifest.version === 2 && mode === 'unpriced-unlimited'
  const { questions, breach } = collect(plan, rows, unpricedUnlimited)
  const priced = !unpricedUnlimited && plan.manifest.maxMicroUsdPerToken !== null
  const byArm = summarizeArms(questions, priced)
  const group = (family: Family) => questions.filter(q => q.family === family)
  const byFamily = Object.fromEntries(families.map(f => [f, summarizeArms(group(f), priced)])) as
    Record<Family, Record<Arm, Summary>>
  if (plan.manifest.version === 2) {
    const stats = v2Bootstrap(questions)
    const result = decideV2(plan, checks, breach, byArm, stats)
    const canClaimFivePoints = result.decision === 'retain' &&
      [stats.primary.N, stats.primary.S].every(contrast => contrast.lowerPp !== null && contrast.lowerPp > 5)
    return {
      apiVersion: 2,
      sha256: plan.sha256,
      byArm,
      byFamily,
      bootstrap: stats.resampling,
      primary: stats.primary,
      serialDeltaPp: stats.serialDeltaPp,
      v2: stats,
      ...result,
      canClaimFivePoints,
    }
  }
  const primary = paired(group('counterexample'))
  const { M, S } = byFamily.serial
  const serialDeltaPp = M.planned && !M.missing && !S.missing ? 100 * (M.successes - S.successes) / M.planned : null
  const result = decide(plan, checks, breach, byArm, primary, serialDeltaPp)
  const canClaimFivePoints = result.decision === 'retain' &&
    [primary.N, primary.S].every(c => c.lowerPp !== null && c.lowerPp > 5)
  return { sha256: plan.sha256, byArm, byFamily, bootstrap, primary, serialDeltaPp, ...result, canClaimFivePoints }
}
