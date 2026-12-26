/** Read-only audit of public, terminal Mesh records. No provider, driver or private corpus access. */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { arms, families, integer, makePlan, type Plan } from './plan.ts'
import { analyze, type Run } from './stats.ts'

const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const sha = z.string().regex(/^[0-9a-f]{64}$/)
const count = z.int().nonnegative()
const route = { model: z.literal('ccs-pirte-copy/gpt-6.3-astra'), reasoning: z.literal('max') }
const rate = z.string().regex(/^(0|[1-9]\d{0,14})(\.\d{1,6})?$/).nullable()
const registration = z.strictObject({
  version: z.literal(1), source: z.enum(['synthetic', 'recorded']), planSha256: sha, ...route,
  mode: z.literal('unpriced-unlimited').optional(),
  maxConcurrency: z.int().min(1).max(8),
  price: z.strictObject({
    model: route.model, costKnown: z.boolean(), perRequestMicroUsd: count.nullable(),
    usdPerMillion: z.strictObject({ input: rate, output: rate, cacheRead: rate, cacheWrite: rate }).nullable(),
  }).nullish(),
}).refine(s => s.mode === 'unpriced-unlimited' || s.price !== undefined)

const times = { startedAtMs: count, endedAtMs: count }
const attempt = z.strictObject({
  requestSha256: sha, retryOf: sha.nullable(), kind: z.enum(['main', 'title', 'auxiliary']),
  ...route, ...times, status: z.enum(['ok', 'timeout', 'error']),
  usage: z.strictObject({ input: count, output: count, cacheRead: count, cacheWrite: count, reasoning: count }).nullable(),
  costMicroUsd: count.nullable(),
})
const reasons = {
  success: [null], failure: ['incorrect', 'execution-error'], timeout: ['request-timeout', 'deadline'],
  'over-budget': ['limit'], missing: ['ungraded', 'fixture', 'interrupted'],
} satisfies Record<Run['outcome'], Array<string | null>>
const record = z.strictObject({
  planSha256: sha, manifestSha256: sha, questionId: z.string(), seed: count, arm: z.enum(arms),
  ...times, readBytes: count, spawns: count, attempts: z.array(attempt),
  outcome: z.enum(Object.keys(reasons) as Run['outcome'][]), reason: z.string().nullable(),
})

type Attempt = z.infer<typeof attempt>
type RecordLine = z.infer<typeof record>
type Settings = z.infer<typeof registration>
interface AuditInput {
  plan: unknown
  planSha256: string
  manifest: string
  manifestSha256: string
  log: string
}

class AuditError extends Error {}

// Accept JSON.stringify tokens with arbitrary JSON whitespace. Comparing the spelling also rejects
// duplicate keys and rounded numeric literals that JSON.parse alone would silently replace.
function parseJson(text: string): unknown {
  const value: unknown = JSON.parse(text)
  const compact = text.replace(/"(?:[^"\\]|\\.)*"|\s+/g, token => token.startsWith('"') ? token : '')
  if (JSON.stringify(value) !== compact) throw new Error()
  return value
}

function verify(input: AuditInput) {
  try {
    const plan = makePlan(input.plan, input.planSha256)
    const settings = registration.parse(parseJson(input.manifest))
    if (plan.manifest.version === 2 && input.planSha256 === plan.sha256 && settings.planSha256 === plan.sha256 &&
        hash(input.manifest) === input.manifestSha256) return { plan, settings }
  } catch {
    // Plan and schema errors may contain rejected input. Never echo them.
  }
  throw new AuditError('invalid-registration')
}

// Input includes cache reads/writes, output includes reasoning. Round only the full physical request.
function pricing(price: Settings['price']) {
  const rates = price?.usdPerMillion
  const fee = price?.perRequestMicroUsd
  if (!price?.costKnown || fee == null || !rates?.input || !rates.output || !rates.cacheRead || !rates.cacheWrite) {
    return null
  }
  function scaled(rate: string) {
    const [whole, fraction = ''] = rate.split('.')
    return BigInt(whole + fraction.padEnd(6, '0'))
  }
  const input = scaled(rates.input), output = scaled(rates.output)
  const read = scaled(rates.cacheRead), write = scaled(rates.cacheWrite)
  return (u: NonNullable<Attempt['usage']>) => {
    const total = BigInt(u.input - u.cacheRead - u.cacheWrite) * input + BigInt(u.output) * output +
      BigInt(u.cacheRead) * read + BigInt(u.cacheWrite) * write
    return integer(Number((total + 999_999n) / 1_000_000n) + fee)
  }
}

type Edge = [time: number, delta: number]
function peak(edges: Edge[]) {
  let active = 0, maximum = 0
  // Half-open intervals. Release a slot before starting another at the same instant.
  for (const [, delta] of edges.sort(([a, x], [b, y]) => a - b || x - y)) {
    active += delta
    maximum = Math.max(active, maximum)
  }
  return maximum
}

function counters() {
  return { requests: 0, retries: 0, timeoutRequests: 0, tokens: 0, unknownUsageRequests: 0,
    unknownCostRequests: 0, knownCostMicroUsd: 0 }
}

function measure(row: RecordLine, plan: Plan, cost: ReturnType<typeof pricing>, ids: Set<string>, global: Edge[]) {
  const { outcome, reason, attempts, startedAtMs, endedAtMs } = row
  const elapsedMs = integer(endedAtMs - startedAtMs)
  const allowed: readonly (string | null)[] = reasons[outcome]
  if (!allowed.includes(reason) ||
      (reason === 'deadline' && elapsedMs < plan.manifest.limits.elapsedMs) ||
      (reason === 'request-timeout' && !attempts.some(a => a.status === 'timeout')) ||
      (outcome === 'success' && !attempts.some(a => a.kind === 'main' && a.status === 'ok'))) throw new Error()

  const local: Edge[] = []
  const previous = new Map<string, Attempt>()
  const sums = counters()
  for (const a of attempts) {
    if (ids.has(a.requestSha256)) throw new AuditError('duplicate-request')
    ids.add(a.requestSha256)
    if (a.startedAtMs < startedAtMs || a.endedAtMs > endedAtMs || a.startedAtMs >= a.endedAtMs) throw new Error()
    local.push([a.startedAtMs, 1], [a.endedAtMs, -1])
    if (a.retryOf !== null) {
      const prior = previous.get(a.retryOf)
      if (!prior || prior.status === 'ok' || prior.kind !== a.kind || prior.endedAtMs > a.startedAtMs) throw new Error()
      previous.delete(a.retryOf)
      sums.retries++
    }
    previous.set(a.requestSha256, a)
    sums.requests++
    if (a.status === 'timeout') sums.timeoutRequests++
    const u = a.usage
    if (u === null) sums.unknownUsageRequests++
    else {
      if (u.cacheRead + u.cacheWrite > u.input || u.reasoning > u.output) throw new Error()
      sums.tokens = integer(sums.tokens + u.input + u.output)
      if (cost && a.costMicroUsd !== null && cost(u) !== a.costMicroUsd) throw new Error()
    }
    if (a.costMicroUsd === null) sums.unknownCostRequests++
    else sums.knownCostMicroUsd = integer(sums.knownCostMicroUsd + a.costMicroUsd)
  }
  for (const edge of local) global.push(edge)
  const usage = { tokens: sums.tokens, requests: sums.requests, concurrency: peak(local),
    elapsedMs, spawns: row.spawns, readBytes: row.readBytes }
  const costMicroUsd = cost && !sums.unknownCostRequests && !sums.unknownUsageRequests ? sums.knownCostMicroUsd : null
  return { usage, costMicroUsd, sums }
}

type Key = Pick<Run, 'questionId' | 'seed' | 'arm'>
const key = ({ questionId, seed, arm }: Key) => JSON.stringify([questionId, seed, arm])

export function auditScores(input: AuditInput) {
  const { plan, settings } = verify(input)
  const { manifest, sha256 } = plan
  const unpriced = settings.mode === 'unpriced-unlimited'
  const cost = unpriced ? null : pricing(settings.price)
  const schedule = plan.blocks.flatMap(({ questionId, seed, order }) => order.map(arm => ({ questionId, seed, arm })))
  const pending = new Set(schedule.map(key))
  const ids = new Set<string>()
  const edges: Edge[] = []
  const totals = counters()
  const runs: Run[] = []
  const traces = new Map<string, ReturnType<typeof measure> & {
    line: number, outcome: Run['outcome'], reason: string | null
  }>()

  const lines = input.log.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  for (const [i, text] of lines.entries()) {
    const line = i + 1
    try {
      const row = record.parse(parseJson(text))
      const id = key(row)
      if (row.planSha256 !== sha256 || row.manifestSha256 !== input.manifestSha256) throw new Error()
      if (traces.has(id)) throw new AuditError('duplicate-cell')
      if (!pending.delete(id)) throw new Error()
      const measured = measure(row, plan, cost, ids, edges)
      const { questionId, seed, arm, outcome, reason } = row
      const { usage, costMicroUsd, sums } = measured
      for (const k of Object.keys(sums) as (keyof typeof totals)[]) totals[k] = integer(totals[k] + sums[k])
      runs.push({ planSha256: sha256, questionId, seed, arm, outcome, usage, costMicroUsd })
      traces.set(id, { line, outcome, reason, ...measured })
    } catch (error) {
      const code = error instanceof AuditError ? error.message : 'invalid-record'
      throw new AuditError(code + ':' + line)
    }
  }

  const peakConcurrency = peak(edges)
  if (peakConcurrency > settings.maxConcurrency) throw new AuditError('concurrency-limit')
  const cells = schedule.map(slot => ({
    ...slot, ...(traces.get(key(slot)) ?? { line: null, outcome: 'missing' as const, reason: 'no-record' }),
  }))
  const outcomes = Object.fromEntries(arms.map(arm => [arm, {
    success: 0, failure: 0, timeout: 0, 'over-budget': 0, missing: 0, absent: 0,
  }]))
  for (const cell of cells) outcomes[cell.arm][cell.line === null ? 'absent' : cell.outcome]++
  // Public telemetry cannot attest any independent host gate. Never accept checks from a runner.
  const report = analyze(manifest, sha256, runs, {}, settings.mode)
  if (!('v2' in report)) throw new AuditError('invalid-registration')
  const byFamily = Object.fromEntries(families.map(family => {
    const group = manifest.questions.filter(q => q.family === family)
    const clusters = new Set(group.map(q => 'clusterId' in q ? q.clusterId : undefined)).size
    return [family, { questions: group.length, clusters }]
  }))
  const blockers: string[] = []
  if (settings.source === 'synthetic') blockers.push('synthetic')
  if (manifest.phase === 'pilot') blockers.push('pilot')
  if (manifest.tier !== 'strong') blockers.push('weak')
  if (Object.values(byFamily).some(group => group.questions < manifest.minPerFamily)) blockers.push('sample-size')
  const missing = pending.size > 0 || runs.some(r => r.outcome === 'missing')
  if (missing) blockers.push('missing-data')
  if (totals.unknownUsageRequests) blockers.push('missing-usage')
  if (!unpriced && (!cost || totals.unknownCostRequests || manifest.maxMicroUsdPerToken === null)) {
    blockers.push('missing-price')
  }
  // With a zero-cost reference stats v2 can yield Infinity or NaN before serialization.
  for (const interval of Object.values(report.v2.cost)) {
    if (!Number.isFinite(interval.estimateRatio)) interval.estimateRatio = null
  }
  if (!unpriced && Object.values(report.v2.cost).some(interval => interval.estimateRatio === null)) {
    blockers.push('undefined-cost-ratio')
  }
  if (report.decision === 'reject') blockers.push(report.reason)
  blockers.push('unverified-gates')
  const costMicroUsd = cost && !pending.size && !totals.unknownCostRequests && !totals.unknownUsageRequests
    ? totals.knownCostMicroUsd : null
  const auditStatus = report.decision === 'reject' ? 'rejected'
    : missing || totals.unknownUsageRequests ? 'incomplete' : 'complete'
  return {
    ...(unpriced && { mode: settings.mode, auditStatus, costClaimsAllowed: false }),
    source: settings.source, model: settings.model, reasoning: settings.reasoning, phase: manifest.phase, tier: manifest.tier,
    planSha256: sha256, manifestSha256: input.manifestSha256, logSha256: hash(input.log),
    sample: { planned: schedule.length, submitted: runs.length, minPerFamily: manifest.minPerFamily, byFamily },
    peakConcurrency, totals: { ...totals, costMicroUsd }, blockers, outcomes, report, cells,
  }
}

if (import.meta.main) {
  try {
    const { values, tokens } = parseArgs({ tokens: true, options: {
      plan: { type: 'string' }, 'plan-sha256': { type: 'string' }, manifest: { type: 'string' },
      'manifest-sha256': { type: 'string' }, log: { type: 'string' },
    } })
    if (tokens.length !== 5 || !values.plan || !values.manifest || !values.log ||
        !values['plan-sha256'] || !values['manifest-sha256']) {
      throw new AuditError('invalid-arguments')
    }
    const board = auditScores({
      plan: parseJson(readFileSync(values.plan, 'utf8')), planSha256: values['plan-sha256'],
      manifest: readFileSync(values.manifest, 'utf8'), manifestSha256: values['manifest-sha256'],
      log: readFileSync(values.log, 'utf8'),
    })
    console.log(JSON.stringify(board))
  } catch (error) {
    console.error(JSON.stringify({ error: error instanceof AuditError ? error.message : 'invalid-input' }))
    process.exitCode = 2
  }
}
