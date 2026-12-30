import { z } from 'zod'

// Local D6 projection of §4.4. Only these fields cross into the rendered view.
// A scope is opaque and server-issued. It is never sent as proof of authority.
const id = z.string().trim().min(1)
const count = z.int().nonnegative()
const measurement = z.number().nonnegative().nullish()
const tokens = count.nullish()
export const operation = z.enum(['start', 'pause', 'resume', 'stop', 'approve', 'abort', 'restrictRoute'])
export type Operation = z.infer<typeof operation>

const item = z.object({
  id, weight: z.number().positive(), status: z.string(), dependenciesValid: z.boolean(),
  revertWindow: z.enum(['open', 'closed', 'none']),
})
const review = z.object({ id, rev: count, changeSummary: id, checksVersion: id })
export type Review = z.infer<typeof review>

const summary = z.object({
  runId: z.string(), state: id, partial: z.boolean(),
  acceptedWeight: z.number().nonnegative(), eligibleWeight: z.number().nonnegative(),
  revertedWeight: z.number().nonnegative(), failedCount: count, blockedCount: count,

  // Coverage is a fraction of the same population as Y. C includes tools and compute (USD).
  uncached: tokens, read: tokens, write: tokens, output: tokens, total: tokens,
  usageCoverage: z.number().min(0).max(1).nullish(), totalRange: z.tuple([count, count]).optional(),
  costCoverage: z.number().min(0).max(1).nullish(),
  held: tokens, equivalentTokens: measurement, observedCost: measurement,
  priceVersion: id.nullish(), p95Ms: measurement,

  tier: z.int().min(0).max(3).nullish(), modelVersion: id.nullish(), stage: id.nullish(),
  policyVersion: id.nullish(), reason: id.nullish(), rho: measurement,
  predictedDeltaY: z.number().nullish(), predictedDeltaT: z.number().nullish(), scoreLCB: z.number().nullish(),
  observedDeltaY: z.number().nullish(), observedDeltaT: z.number().nullish(),

  prefixClass: id.nullish(), initTokens: tokens, replayTokens: tokens, refTokens: tokens,
  fetchTokens: tokens, consumerCount: tokens, attribution: z.enum(['exclusive', 'estimate']).optional(),

  attempts: count, unknownCount: count, readyCount: count, activeCount: count, sleepCalls: tokens,
  leaseConflicts: count, staleRejects: count, reviewOutcome: id.nullish(),
  actions: z.array(operation).default([]), allowedRoutes: z.array(id).default([]), review: review.nullish(),
})
export type Summary = z.infer<typeof summary>

const version = z.object({
  epoch: count, rev: count, cursor: z.string().min(1),
  authorized: z.literal(true).optional(), sessionId: id.optional(), presetId: z.literal('mesh-v3').optional(),
})
export const frameHeader = version.extend({ prevCursor: z.string(), scopeId: id.optional() })
export const snapshot = version.extend({ scopeId: id, summary, items: z.array(item) })
export type Snapshot = z.infer<typeof snapshot>

export const controlFields = {
  sessionId: id, runId: z.string(), expectedRev: count, epoch: count, opId: id, type: operation,
  args: z.record(z.string(), z.json()),
}
export type Command =
  | { type: 'start'; args: { criteria: { id: string; weight: number }[] } }
  | { type: 'approve'; args: { reviewId: string; reviewRev: number } }
  | { type: 'restrictRoute'; args: { allowedRoutes: string[] } }
  | { type: 'pause' | 'resume' | 'stop' | 'abort'; args: Record<string, never> }
export type Control = Command & {
  sessionId: string; runId: string; expectedRev: number; epoch: number; opId: string
}
