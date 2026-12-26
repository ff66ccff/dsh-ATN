import { z } from 'zod'
import { arms, families, integer, type Plan } from './plan.ts'

const route = z.literal('ccs-pirte-copy/gpt-6.3-astra')
export const warningMicroUsd = 24_000_000
export const hardStopMicroUsd = 30_000_000

const call = z.strictObject({
  requests: z.int().positive(),
  maxRetries: z.int().nonnegative(),
  maxInputTokens: z.int().positive(),
  maxOutputTokens: z.int().positive(),
})

// Decimal USD per million tokens. Keep six fractional places until the per-request ceiling.
const rate = z.string().regex(/^(0|[1-9]\d{0,14})(\.\d{1,6})?$/).nullish()
const config = z.strictObject({
  profile: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/),
  dshVersion: z.string().regex(/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/),
  model: route,
  credentialEnv: z.array(z.string().regex(/^[A-Z_][A-Z0-9_]*$/)).nonempty(),
  price: z.strictObject({
    model: route.nullish(),
    costKnown: z.boolean().nullish(),
    usdPerMillion: z.strictObject({ input: rate, output: rate, cacheRead: rate, cacheWrite: rate }).nullish(),
    perRequestMicroUsd: z.int().nonnegative().nullish(),
  }).nullish(),
  calls: z.strictObject({ main: call, title: call.nullable(), auxiliary: call.nullable() }),
  power: z.strictObject({
    target: z.number().gt(0).lt(1),
    requiredClustersPerFamily: z.int().positive(),
    seed: z.int().min(0).max(0xffffffff),
  }),
})

export const priceSchema = config.shape.price

function scaled(rate: string) {
  const [whole, fraction = ''] = rate.split('.')
  return BigInt(whole + fraction.padEnd(6, '0'))
}

export function readPrice(price: z.infer<typeof config>['price']) {
  const rates = price?.usdPerMillion
  if (!price?.model || price.costKnown !== true || price.perRequestMicroUsd == null ||
      !rates?.input || !rates.output || !rates.cacheRead || !rates.cacheWrite) return null

  // No assumed cache discount. The input rates must cover all charges for a given input token.
  const input = [rates.input, rates.cacheRead, rates.cacheWrite].map(scaled).reduce((a, b) => a > b ? a : b)
  const output = scaled(rates.output)
  const fee = price.perRequestMicroUsd
  return {
    status: input === 0n && output === 0n && fee === 0 ? 'free' : 'paid',
    cost(c: z.infer<typeof call>) {
      const total = input * BigInt(c.maxInputTokens) + output * BigInt(c.maxOutputTokens)
      return integer(Number((total + 999_999n) / 1_000_000n) + fee)
    },
  }
}

export function preflight(plan: Plan, value: unknown) {
  const { manifest, blocks, bounds } = plan
  if (manifest.version !== 2) throw new Error('Expected v2 plan')
  const data = config.parse(value)
  const price = readPrice(data.price)
  const credentials = [...new Set(data.credentialEnv)].map(name => ({ name, present: name in process.env }))

  function summarize(runs: number) {
    function budget(c: z.infer<typeof call> | null) {
      const plannedRequests = integer(runs * (c?.requests ?? 0))
      const retries = integer(plannedRequests * (c?.maxRetries ?? 0))
      const maxRequests = integer(plannedRequests + retries)
      const maxTokens = c ? integer(maxRequests * (c.maxInputTokens + c.maxOutputTokens)) : 0
      const perAttempt = c && price ? price.cost(c) : 0
      return {
        plannedRequests, maxRequests, maxTokens,
        maxCostMicroUsd: price ? integer(maxRequests * perAttempt) : null,
        retries: { requests: retries, maxCostMicroUsd: price ? integer(retries * perAttempt) : null },
      }
    }

    const byKind = {
      main: budget(data.calls.main),
      title: budget(data.calls.title),
      auxiliary: budget(data.calls.auxiliary),
    }
    const rows = Object.values(byKind)
    const sum = (get: (row: typeof rows[number]) => number) => integer(rows.reduce((n, row) => n + get(row), 0))
    return {
      runs, byKind,
      plannedRequests: sum(row => row.plannedRequests),
      maxRequests: sum(row => row.maxRequests),
      maxTokens: sum(row => row.maxTokens),
      maxCostMicroUsd: price ? sum(row => row.maxCostMicroUsd!) : null,
      retries: {
        requests: sum(row => row.retries.requests),
        maxCostMicroUsd: price ? sum(row => row.retries.maxCostMicroUsd!) : null,
      },
    }
  }

  const sampleSize = (questions: typeof manifest.questions) => ({
    questions: questions.length,
    clusters: new Set(questions.map(q => 'clusterId' in q ? q.clusterId : undefined)).size,
  })
  const byFamily = Object.fromEntries(families.map(family => [
    family, sampleSize(manifest.questions.filter(q => q.family === family)),
  ]))
  const meetsMinimum = Object.values(byFamily).every(row =>
    row.questions >= manifest.minPerFamily && row.clusters >= data.power.requiredClustersPerFamily)
  const sample = {
    ...sampleSize(manifest.questions), byFamily, repeats: manifest.seeds.length,
    minPerFamily: manifest.minPerFamily, power: data.power, meetsMinimum,
  }

  const totals = summarize(bounds.runs)
  const cost = totals.maxCostMicroUsd
  const budgetStatus = cost === null ? 'unknown' : cost >= hardStopMicroUsd ? 'hard-stop'
    : cost >= warningMicroUsd ? 'warning' : 'ok'
  const blockers: string[] = []
  if (!price) blockers.push('unknown-price')
  if (credentials.some(row => !row.present)) blockers.push('missing-credential')
  if (totals.maxRequests > bounds.maxRequests) blockers.push('request-limit')
  if (totals.maxTokens > bounds.maxTokens) blockers.push('token-limit')
  if (budgetStatus === 'hard-stop') blockers.push('hard-stop')

  return {
    apiVersion: 2, sha256: plan.sha256, phase: manifest.phase, tier: manifest.tier,
    model: data.model, profile: data.profile, dshVersion: data.dshVersion, credentials, sample,
    priceStatus: price?.status ?? 'unknown', warningMicroUsd, hardStopMicroUsd, budgetStatus,
    ...totals, byArm: Object.fromEntries(arms.map(arm => [arm, summarize(blocks.length)])),
    executable: blockers.length === 0, blockers, issuedRequests: 0,
  }
}
