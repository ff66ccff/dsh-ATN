import { z } from 'zod'
import { readPrice } from '../preflight.ts'
import type { freezePilot } from './protocol.ts'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const count = z.int().nonnegative()
const measured = count.nullable()
const call = z.strictObject({
  idSha256: digest, elapsedMs: count, inputTokens: measured, outputTokens: measured,
  cacheReadTokens: measured, cacheWriteTokens: measured, reasoningTokens: measured, costMicroUsd: measured,
})
const injection = z.strictObject({
  plannedAtMs: z.literal(60_000), openedAtMs: measured, rootAtMs: measured, visibleAtMs: measured,
  received: z.boolean(), discovered: z.boolean(), corrected: z.boolean(),
})
const reasons = {
  success: [null],
  failure: ['wrong-answer', 'invalid-action', 'unprocessed-update'],
  timeout: ['deadline'],
  'over-budget': ['limit'],
  missing: ['not-run', 'injection-failed', 'transport', 'fixture', 'unscored'],
}
const row = z.strictObject({
  questionId: z.string(), seed: z.literal([17, 31, 47]), arm: z.enum(['solo-one', 'solo-batch']),
  outcome: z.enum(['success', 'failure', 'timeout', 'over-budget', 'missing']),
  reason: z.enum(Object.values(reasons).flat().filter(s => s !== null)).nullable(),
  traceSha256: digest, elapsedMs: count, readBytes: count, calls: z.array(call), injection: injection.nullable(),
})
export const resultsSchema = z.strictObject({
  planSha256: digest, bindingSha256: digest, rows: z.array(row).length(24),
})

function requireValid(ok: boolean) {
  if (!ok) throw new Error('invalid-result')
}

// Check consistency only. Neither a trace digest nor an outcome label authenticates provider evidence.
export function checkResults(pilot: ReturnType<typeof freezePilot>, input: unknown, waiver?: 'unpriced-unlimited') {
  const data = resultsSchema.parse(input)
  const { config, waves, questions } = pilot.manifest
  const slots = waves.flat()
  const { limits } = config
  const priced = config.pricingMode !== 'unlimited-unpriced' && readPrice(config.price) !== null
  const unlimited = waiver === 'unpriced-unlimited'
  if (unlimited) requireValid(!priced)
  const seen = new Set<string>()
  let missing = 0, overruns = 0
  requireValid(pilot.sha256 === data.planSha256 && slots.length === data.rows.length)
  for (const [i, r] of data.rows.entries()) {
    const slot = slots[i]
    requireValid(slot.questionId === r.questionId && slot.seed === r.seed && slot.arm === r.arm)
    const validReasons: (string | null)[] = reasons[r.outcome]
    requireValid(validReasons.includes(r.reason))
    if (r.outcome === 'missing') missing++
    if (r.reason === 'not-run') requireValid(!r.calls.length && !r.readBytes && !r.elapsedMs)
    const graded = r.outcome === 'success' || r.outcome === 'failure'
    if (graded) requireValid(r.calls.length > 0)
    let over = r.elapsedMs > limits.elapsedMs || r.readBytes > limits.readBytes || r.calls.length > limits.requests
    for (const c of r.calls) {
      requireValid(!seen.has(c.idSha256))
      seen.add(c.idSha256)
      requireValid(priced || c.costMicroUsd === null)
      if (c.inputTokens !== null) requireValid((c.cacheReadTokens ?? 0) + (c.cacheWriteTokens ?? 0) <= c.inputTokens)
      if (c.outputTokens !== null) requireValid((c.reasoningTokens ?? 0) <= c.outputTokens)
      over ||= c.elapsedMs > limits.requestMs || (!unlimited && ((c.inputTokens ?? 0) > limits.maxInputTokens ||
        (c.outputTokens ?? 0) > limits.maxOutputTokens))
    }
    if (over) {
      overruns++
      requireValid(r.outcome === 'timeout' || r.outcome === 'over-budget')
    }
    const counter = questions.some(q => q.id === slot.questionId && q.family === 'counterexample')
    requireValid(counter === (r.injection !== null))
    if (!counter) requireValid(r.reason !== 'injection-failed' && r.reason !== 'unprocessed-update')
    if (r.injection && graded) {
      const { openedAtMs, rootAtMs, visibleAtMs, received, discovered, corrected } = r.injection
      const { atMs, maxLatenessMs } = config.injection
      requireValid(openedAtMs !== null && rootAtMs !== null && openedAtMs >= atMs &&
        rootAtMs >= openedAtMs && rootAtMs <= Math.min(atMs + maxLatenessMs, r.elapsedMs) &&
        (visibleAtMs === null || (visibleAtMs >= rootAtMs && visibleAtMs <= r.elapsedMs)))
      requireValid(corrected === (r.outcome === 'success') && (!corrected || discovered) &&
        (!discovered || received) && (!received || visibleAtMs !== null))
    }
  }
  return { missing, overruns }
}
