import { z } from 'zod'

const id = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.:-]*$/)
const count = z.int().nonnegative()
const amount = z.number().finite().nonnegative()
const share = z.number().min(0).max(1)
const ids = z.array(id).max(128).refine(values => new Set(values).size === values.length, 'Duplicate ID')
const binding = { criterionId: id, criteriaVersion: id, targetVersion: id, checkId: id }

export const Criterion = z.object({
  ...binding,
  effectId: id,
  weight: z.number().finite().positive(),
  dependsOn: ids.readonly(),
  deadlineMs: count,
  revertWindowMs: count,
}).strict().readonly()
export type Criterion = z.infer<typeof Criterion>

// Preserve the frozen order on the wire. Validate the graph before considering any verdict.
function validChecklist(criteria: readonly Criterion[]): boolean {
  const byId = new Map(criteria.map(c => [c.criterionId, c]))
  if (byId.size !== criteria.length || new Set(criteria.map(c => c.effectId)).size !== criteria.length) return false
  const visiting = new Set<string>()
  const done = new Set<string>()
  function visit(key: string): boolean {
    if (done.has(key)) return true
    const c = byId.get(key)
    if (!c || visiting.has(key) || c.criteriaVersion !== criteria[0].criteriaVersion) return false
    visiting.add(key)
    if (!c.dependsOn.every(visit)) return false
    visiting.delete(key)
    done.add(key)
    return true
  }
  return criteria.every(c => visit(c.criterionId))
}

export const FrozenChecklist = z.array(Criterion).min(1).max(1024)
  .refine(validChecklist, 'Invalid checklist version, effect, ID or dependency graph').readonly()

export const CriterionVerdict = z.object({
  ...binding,
  accepted: z.boolean(),
  deliveredAtMs: count.nullable(),
  revertedAtMs: count.optional(),
  regressedAtMs: count.optional(),
}).strict().refine(v => !v.accepted || v.deliveredAtMs !== null, 'Accepted delivery needs a receipt')
export type CriterionVerdict = z.infer<typeof CriterionVerdict>

/** Final yield only. A pending observation window is provisional, and later known reversals still invalidate it. */
export function computeAcceptedYield(
  criteria: readonly Criterion[], verdicts: readonly CriterionVerdict[], nowMs: number,
): number {
  count.parse(nowMs)
  const checklist = FrozenChecklist.parse(criteria)
  const byId = new Map(checklist.map(c => [c.criterionId, c]))
  const passed = new Set<string>()
  const seen = new Set<string>()
  for (const v of z.array(CriterionVerdict).parse(verdicts)) {
    const c = byId.get(v.criterionId)
    if (!c || seen.has(v.criterionId)) throw new Error('Unknown or duplicate criterion verdict')
    seen.add(v.criterionId)
    if (v.accepted && v.criteriaVersion === c.criteriaVersion && v.targetVersion === c.targetVersion &&
        v.checkId === c.checkId && v.deliveredAtMs !== null && v.deliveredAtMs <= c.deadlineMs &&
        nowMs - v.deliveredAtMs >= c.revertWindowMs &&
        (v.revertedAtMs === undefined || v.revertedAtMs > nowMs) &&
        (v.regressedAtMs === undefined || v.regressedAtMs > nowMs)) passed.add(c.criterionId)
  }
  const valid = new Map<string, boolean>()
  function retained(key: string): boolean {
    if (!valid.has(key)) valid.set(key, passed.has(key) && byId.get(key)!.dependsOn.every(retained))
    return valid.get(key)!
  }
  return amount.parse(checklist.reduce((sum, c) => sum + (retained(c.criterionId) ? c.weight : 0), 0))
}

export const BudgetVector = z.object({ tokens: count, microUsd: count, requests: count }).strict()
export type BudgetVector = z.infer<typeof BudgetVector>

export function checkBudgetVector(
  settled: BudgetVector, held: BudgetVector, newMax: BudgetVector, unheldMandatoryTail: BudgetVector, cap: BudgetVector,
): boolean {
  const charges = [settled, held, newMax, unheldMandatoryTail].map(v => BudgetVector.parse(v))
  const limit = BudgetVector.parse(cap)
  return (['tokens', 'microUsd', 'requests'] as const)
    .every(key => charges.reduce((sum, v) => sum + v[key], 0) <= limit[key])
}

// U, H, W and O are disjoint. A provider total alone is sufficient only for the raw ledger.
const breakdown = z.object({
  uncachedInput: count, cacheRead: count, cacheWrite: count, output: count,
  totalTokens: count.optional(), reasoningTokens: count.optional(),
}).strict()

function tokenSum(u: z.infer<typeof breakdown>): number {
  return u.uncachedInput + u.cacheRead + u.cacheWrite + u.output
}

export const AttemptUsage = z.union([
  breakdown.refine(u => Number.isSafeInteger(tokenSum(u)) && (u.reasoningTokens ?? 0) <= u.output &&
    (u.totalTokens === undefined || u.totalTokens === tokenSum(u)), 'Inconsistent usage breakdown'),
  z.object({ totalTokens: count }).strict(),
])
export type AttemptUsage = z.infer<typeof AttemptUsage>

const route = { routeId: id, priceVersion: id }
export const RoutePriceCard = z.object({
  ...route, p_u: amount, p_h: amount, p_w: amount, p_o: amount, referenceP0: z.number().finite().positive(),
}).strict()
export type RoutePriceCard = z.infer<typeof RoutePriceCard>

const attemptSample = z.object({
  ...route, attemptId: id, phase: z.enum(['stream', 'final']).optional(), usage: AttemptUsage.nullish(),
}).strict()

// One row per run, including failed and zero-call runs. The host supplies Y once, never per sample.
const ledgerRun = z.object({
  runId: id, acceptedYield: amount, toolMicroUsd: count, computeMicroUsd: count,
  attempts: z.array(attemptSample).readonly(),
}).strict()
export type LedgerRun = z.infer<typeof ledgerRun>

function priceKey(value: { routeId: string, priceVersion: string }): string {
  return value.routeId + '/' + value.priceVersion
}

function uniqueAttempts(runs: readonly LedgerRun[]) {
  const attempts = new Map<string, z.infer<typeof attemptSample>>()
  const seen = new Set<string>()
  for (const run of runs) {
    const current = new Map<string, z.infer<typeof attemptSample>>()
    if (seen.has(run.runId)) throw new Error('Duplicate run')
    seen.add(run.runId)
    for (const sample of run.attempts) {
      const previous = current.get(sample.attemptId)
      if (attempts.has(sample.attemptId) || (previous &&
          (previous.phase !== 'stream' || priceKey(previous) !== priceKey(sample)))) {
        throw new Error('Duplicate or inconsistent attempt')
      }
      current.set(sample.attemptId, sample)
    }
    for (const [key, sample] of current) attempts.set(key, sample)
  }
  return attempts
}

// USD per million tokens is microUSD per token. Align decimal rates before multiplying
// so a binary floating point error at half a microUSD cannot change settlement.
function modelMeter() {
  let units = 0n
  let places = 0
  function add(tokens: number, price: number) {
    if (!tokens || !price) return
    const [mantissa, exp = '0'] = String(price).split('e')
    const [whole, fraction = ''] = mantissa.split('.')
    const digits = fraction.length - Number(exp)
    if (digits > places) {
      units *= 10n ** BigInt(digits - places)
      places = digits
    }
    units += BigInt(tokens) * BigInt(whole + fraction) * 10n ** BigInt(places - digits)
  }
  return {
    add,
    unrounded: () => Number(units + 'e-' + places),
    settled: () => {
      const scale = 10n ** BigInt(places)
      return count.parse(Number((units + scale / 2n) / scale))
    },
  }
}

export function computeThreeLedgers(attempts: readonly LedgerRun[], prices: readonly RoutePriceCard[]) {
  const cards = new Map<string, RoutePriceCard>()
  for (const card of z.array(RoutePriceCard).parse(prices)) {
    if (cards.has(priceKey(card)) || card.referenceP0 !== prices[0].referenceP0) {
      throw new Error('Duplicate price or inconsistent reference price')
    }
    cards.set(priceKey(card), card)
  }

  const runs = z.array(ledgerRun).parse(attempts)
  const calls = uniqueAttempts(runs)
  const meter = modelMeter()
  let measured = 0
  let missingUsageCount = 0
  let priced = true
  for (const sample of calls.values()) {
    const card = cards.get(priceKey(sample))
    if (!card) throw new Error('Missing route price version')
    const u = sample.usage
    if (!u || sample.phase === 'stream') {
      missingUsageCount++
      priced = false
    } else if ('uncachedInput' in u) {
      measured += tokenSum(u)
      meter.add(u.uncachedInput, card.p_u)
      meter.add(u.cacheRead, card.p_h)
      meter.add(u.cacheWrite, card.p_w)
      meter.add(u.output, card.p_o)
    } else {
      measured += u.totalTokens
      priced = false
    }
  }

  const y = amount.parse(runs.reduce((sum, r) => sum + r.acceptedYield, 0))
  const rawTokens = missingUsageCount ? null : count.parse(measured)
  const equivalentTokens = priced ? amount.parse(calls.size ? meter.unrounded() / prices[0].referenceP0 : 0) : null
  const modelMicroUsd = priced ? meter.settled() : null
  const toolMicroUsd = count.parse(runs.reduce((sum, r) => sum + r.toolMicroUsd, 0))
  const computeMicroUsd = count.parse(runs.reduce((sum, r) => sum + r.computeMicroUsd, 0))
  const totalMicroUsd = modelMicroUsd === null ? null : count.parse(modelMicroUsd + toolMicroUsd + computeMicroUsd)
  const ratio = (denominator: number | null) =>
    rawTokens && denominator ? amount.parse(y * 1_000_000 / denominator) : null
  const deterministic = runs.filter(r => !r.attempts.length && r.acceptedYield > 0).length
  return {
    rawTokens, equivalentTokens, modelMicroUsd, toolMicroUsd, computeMicroUsd, totalMicroUsd,
    yPerMillionT: ratio(rawTokens), yPerMillionTeq: ratio(equivalentTokens), yPerUsd: ratio(totalMicroUsd),
    usageCoverage: calls.size ? (calls.size - missingUsageCount) / calls.size : 1,
    missingUsageCount, deterministicZeroTokenShare: runs.length ? deterministic / runs.length : 0,
  }
}

const range = z.object({ start: count, end: count }).strict()
  .refine(r => r.start <= r.end, 'Invalid range').readonly()

export const ArtifactRef = z.object({
  artifactId: id, version: id, range: range.optional(), scope: id, digest: id,
}).strict().readonly()
export type ArtifactRef = z.infer<typeof ArtifactRef>

// Models see local IDs, never host evidence pointers, authorization flags or raw factual claims.
const evidence = z.array(z.object({ refId: id, range }).strict()).min(1).max(32)
const goal = z.object({ goalId: id, criterionId: id, interfaces: ids, dependsOn: ids, scope: id }).strict()
export const CandidateOutput = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('finding'), criterionId: id, factType: z.enum(['present', 'absent', 'matches', 'mismatch']), evidence,
  }).strict(),
  z.object({ kind: z.literal('plan'), goals: z.array(goal).min(1).max(32) }).strict(),
  z.object({
    kind: z.literal('edit'), targetAlias: id, baseObject: id, range, text: z.string().max(65_536),
  }).strict(),
  z.object({ kind: z.literal('objection'), criterionId: id, evidence, checkId: id }).strict(),
  z.object({
    kind: z.literal('insufficient'), criterionId: id, missing: z.enum(['evidence', 'criterion', 'interface', 'baseline']),
  }).strict(),
])
export type CandidateOutput = z.infer<typeof CandidateOutput>

/** The host must supply the current invocation's authorized projection on every admission. */
export function parseCandidateOutput(value: unknown, owned: ReadonlyMap<string, ArtifactRef>): CandidateOutput {
  const candidate = CandidateOutput.parse(value)
  if ('evidence' in candidate) {
    for (const { refId, range } of candidate.evidence) {
      const ref = ArtifactRef.safeParse(owned.get(refId)).data
      if (!ref || (ref.range && (range.start < ref.range.start || range.end > ref.range.end))) {
        throw new Error('evidence-not-owned')
      }
    }
  }
  return candidate
}

// Better Sidebar 0.37.0 receives only the host's scoped projection.
export const MESH_V3_REMOTE_NAMESPACE = 'meshv3'
export const DeliverySummary = z.object({
  acceptedWeight: amount, eligibleWeight: amount, revertedWeight: amount, failedCount: count, blockedCount: count,
  provisionalWeight: amount.optional(),
}).strict().refine(d => d.acceptedWeight <= d.eligibleWeight, 'Invalid accepted weight')
export type DeliverySummary = z.infer<typeof DeliverySummary>

export const EfficiencySummary = z.object({
  uncached: count.nullable(), read: count.nullable(), write: count.nullable(), output: count.nullable(),
  total: count.nullable(), usageCoverage: share, held: BudgetVector, observedCost: count.nullable(), priceVersion: id,
  equivalentTokens: amount.nullable(), yPerMillionT: amount.nullable(), p95Ms: count.nullable(),
  yPerMillionTeq: amount.nullable().optional(), yPerUsd: amount.nullable().optional(),
}).strict().refine(s => {
  if (s.usageCoverage < 1 && s.total !== null) return false
  if (!s.total && (s.yPerMillionT !== null || s.yPerMillionTeq != null || s.yPerUsd != null)) return false
  if ((!s.equivalentTokens && s.yPerMillionTeq != null) || (!s.observedCost && s.yPerUsd != null)) return false
  if (s.uncached === null || s.read === null || s.write === null || s.output === null) {
    return s.equivalentTokens === null && s.observedCost === null
  }
  return s.total === s.uncached + s.read + s.write + s.output
}, 'Inconsistent efficiency coverage or denominator')
export type EfficiencySummary = z.infer<typeof EfficiencySummary>

export const RoutingDecisionView = z.object({
  tier: z.int().min(0).max(3), modelVersion: id, stage: id, policyVersion: id, reason: id,
  predictedDeltaY: z.number().finite(), predictedDeltaT: z.number().finite(), scoreLCB: z.number().finite(),
}).strict()
export type RoutingDecisionView = z.infer<typeof RoutingDecisionView>

export const ContextCacheSummary = z.object({
  prefixClass: id, hitShare: share.nullable(), initTokens: count, replayTokens: count,
  refTokens: count, fetchTokens: count, consumerCount: count,
}).strict()
export type ContextCacheSummary = z.infer<typeof ContextCacheSummary>

export const ReliabilitySummary = z.object({
  attempts: count, unknownCount: count, readyCount: count, activeCount: count, sleepCalls: count,
  leaseConflicts: count, staleRejects: count, reviewOutcome: z.enum(['none', 'pending', 'passed', 'failed', 'unknown']),
}).strict()
export type ReliabilitySummary = z.infer<typeof ReliabilitySummary>

const cursor = z.string().min(1).max(512)
const revision = { epoch: count, rev: count }
const projection = {
  scopeId: id, ...revision, cursor,
  summary: z.object({
    delivery: DeliverySummary, efficiency: EfficiencySummary, routing: z.array(RoutingDecisionView).max(128),
    contextCache: ContextCacheSummary, reliability: ReliabilitySummary, partial: z.boolean().optional(),
  }).strict().refine(({ efficiency, contextCache }) => {
    const { uncached, read, write } = efficiency
    if (uncached === null || read === null || write === null) return contextCache.hitShare === null
    const inputs = uncached + read + write
    return contextCache.hitShare === (inputs ? read / inputs : null)
  }, 'Cache share requires the same measured input buckets'),
  items: z.array(z.object({
    runId: id, criterionId: id,
    status: z.enum(['blocked', 'ready', 'active', 'provisional', 'accepted', 'failed', 'reverted', 'unresolved']),
  }).strict()).max(1024),
}

// The only Remote protocol. Cost is USD here, while domain accounting uses integer microUSD.
const measurement = z.number().nonnegative().nullish()
const tokens = count.nullish()
export const operation = z.enum(['start', 'pause', 'resume', 'stop', 'approve', 'abort', 'restrictRoute'])
export type Operation = z.infer<typeof operation>

const label = z.string().trim().min(1).max(512)
const item = z.strictObject({
  id: label, depends: ids.optional(), weight: z.number().positive(), status: z.string(), dependenciesValid: z.boolean(),
  revertWindow: z.enum(['open', 'closed', 'none']),
})
const review = z.strictObject({ id, rev: count, changeSummary: label, checksVersion: id })
export type Review = z.infer<typeof review>

const summary = z.strictObject({
  runId: z.string().max(128), state: z.enum(['idle','running','paused','waiting','stopping','stopped','unresolved','completed','blocked']), partial: z.boolean(),
  acceptedWeight: z.number().nonnegative(), eligibleWeight: z.number().nonnegative(),
  revertedWeight: z.number().nonnegative(), failedCount: count, blockedCount: count,

  // Coverage is a fraction of the same population as Y. C includes tools and compute (USD).
  uncached: tokens, read: tokens, write: tokens, output: tokens, total: tokens,
  usageCoverage: z.number().min(0).max(1).nullish(), totalRange: z.tuple([count, count]).optional(),
  costCoverage: z.number().min(0).max(1).nullish(),
  held: tokens, heldBudget: BudgetVector.optional(), reasoningTokens: tokens, equivalentTokens: measurement, observedCost: measurement,
  priceVersion: label.nullish(), p95Ms: measurement,

  tier: z.int().min(0).max(3).nullish(), modelVersion: label.nullish(), stage: label.nullish(),
  policyVersion: label.nullish(), reason: label.nullish(), rho: measurement,
  predictedDeltaY: z.number().nullish(), predictedDeltaT: z.number().nullish(), scoreLCB: z.number().nullish(),
  observedDeltaY: z.number().nullish(), observedDeltaT: z.number().nullish(),

  chunks: z.array(z.int().positive()).max(1024).optional(), hitShare: share.nullable().optional(),
  boundary: z.strictObject({ tier: z.literal('B'), wholeTurnAtomicRollback: z.literal(false) }).optional(),
  prefixClass: label.nullish(), initTokens: tokens, replayTokens: tokens, refTokens: tokens,
  fetchTokens: tokens, consumerCount: tokens, attribution: z.enum(['exclusive', 'estimate']).optional(),

  attempts: count, unknownCount: count, readyCount: count, activeCount: count, sleepCalls: tokens,
  leaseConflicts: count, staleRejects: count, reviewOutcome: label.nullish(),
  actions: z.array(operation).max(7).default([]), allowedRoutes: ids.default([]), review: review.nullish(),
}).refine(s => {
  if (s.heldBudget && s.held !== s.heldBudget.tokens) return false
  if (s.reasoningTokens != null && (s.output == null || s.reasoningTokens > s.output)) return false
  if (s.hitShare === undefined) return true
  const { uncached, read, write, output } = s
  if (uncached == null || read == null || write == null || output == null) return s.hitShare === null
  const input = uncached + read + write
  return s.total === input + output && s.hitShare === (input ? read / input : null)
}, 'Inconsistent usage, hold or cache share')
export type Summary = z.infer<typeof summary>

const version = z.strictObject({
  epoch: count, rev: count, cursor,
  authorized: z.literal(true).optional(), sessionId: id.optional(), presetId: z.literal('mesh-v3').optional(),
})
export const frameHeader = version.loose().extend({ prevCursor: cursor, scopeId: id.optional() })
export const MeshV3WireSnapshot = version.extend({ scopeId: id, summary, items: z.array(item).max(1024) })
export type MeshV3WireSnapshot = z.infer<typeof MeshV3WireSnapshot>
export const MeshV3WireFrame = MeshV3WireSnapshot.extend({ prevCursor: cursor })
export type MeshV3WireFrame = z.infer<typeof MeshV3WireFrame>

export const controlFields = {
  sessionId: id, runId: z.string(), expectedRev: count, epoch: count, opId: id, type: operation,
  args: z.record(z.string(), z.json()),
}
const bindingFields = { sessionId: id, runId: id, expectedRev: count, epoch: count, opId: id }
const domainCommand = z.discriminatedUnion('type', [
  z.object({
    ...bindingFields, runId: z.null(), expectedRev: z.literal(0), type: z.literal('start'),
    args: z.object({ criteria: FrozenChecklist }).strict(),
  }).strict(),
  z.object({
    ...bindingFields, type: z.enum(['pause', 'resume', 'stop', 'abort']), args: z.object({}).strict(),
  }).strict(),
  z.object({
    ...bindingFields, type: z.literal('approve'), args: z.object({ reviewVersion: id }).strict(),
  }).strict(),
  z.object({
    ...bindingFields, type: z.literal('restrictRoute'), args: z.object({ allowedRoutes: ids }).strict(),
  }).strict(),
])
export const MeshV3WireCommand = z.discriminatedUnion('type', [
  z.object({
    ...bindingFields, runId: z.literal(''), expectedRev: z.literal(0), type: z.literal('start'),
    args: z.object({ criteria: z.array(z.strictObject({ id, weight: z.number().positive() })).min(1).max(1024)
      .refine(rows => new Set(rows.map(row => row.id)).size === rows.length) }).strict(),
  }).strict(),
  z.object({
    ...bindingFields, type: z.enum(['pause', 'resume', 'stop', 'abort']), args: z.object({}).strict(),
  }).strict(),
  z.object({
    ...bindingFields, type: z.literal('approve'), args: z.object({ reviewId: id, reviewRev: count }).strict(),
  }).strict(),
  z.object({
    ...bindingFields, type: z.literal('restrictRoute'), args: z.object({ allowedRoutes: ids.refine(routes => routes.length > 0) }).strict(),
  }).strict(),
])
export type MeshV3WireCommand = z.infer<typeof MeshV3WireCommand>

// Preserve the original D1 domain forms for local readers. Remote callers cannot submit them.
export const MeshV3Snapshot = z.union([z.strictObject(projection), MeshV3WireSnapshot])
export type MeshV3Snapshot = z.infer<typeof MeshV3Snapshot>
export const MeshV3Frame = z.union([z.strictObject({ ...projection, prevCursor: cursor }), MeshV3WireFrame])
export type MeshV3Frame = z.infer<typeof MeshV3Frame>

export const MeshV3ControlCommand = z.union([domainCommand, MeshV3WireCommand])
export type MeshV3ControlCommand = z.infer<typeof MeshV3ControlCommand>

const result = { sessionId: id, runId: id, opId: id, ...revision }
export const MeshV3ControlResult = z.discriminatedUnion('ok', [
  z.object({ ...result, ok: z.literal(true) }).strict(),
  z.object({
    ...result, runId: id.nullable(), ok: z.literal(false),
    status: z.literal(409).optional(), code: z.enum(['conflict', 'forbidden', 'invalid', 'unavailable', 'evidence-not-owned']),
  }).strict(),
])
export type MeshV3ControlResult = z.infer<typeof MeshV3ControlResult>

// Provider format is deliberately separate from the host-owned pointers and operator commands.
export const driverId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/)
const driverIds = z.array(driverId).min(1).max(32)
const edit = z.strictObject({
  type: z.literal('edit'), target: driverId, baseObject: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  start: count, end: count, text: z.string().max(65536),
}).refine(e => e.start <= e.end && e.end - e.start <= 65536)

export const DriverCandidate = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('finding'), criterion: driverId, fact: z.enum(['observed', 'inferred']),
    evidence: driverIds, scope: driverIds,
  }),
  z.strictObject({
    type: z.literal('plan'), goals: z.array(z.string().trim().min(1).max(512)).min(1).max(16),
    interfaces: z.array(driverId).max(32), prerequisites: z.array(driverId).max(32), scope: driverIds,
  }),
  edit,
  z.strictObject({ type: z.literal('objection'), criterion: driverId, evidence: driverIds, check: driverId }),
  z.strictObject({
    type: z.literal('insufficient'), missing: z.enum(['evidence', 'scope', 'interface', 'baseline']), criterion: driverId,
  }),
])
export type DriverCandidate = z.infer<typeof DriverCandidate>
