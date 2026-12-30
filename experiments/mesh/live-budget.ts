import { integer, type Plan, type Usage } from './plan.ts'
import type { LiveEvent } from './live-journal.ts'
import type { Run } from './stats.ts'

export const warning = 24_000_000
export const hardStop = 30_000_000

type Reservation = Extract<LiveEvent, { type: 'reserve' }>
type Stop = Extract<LiveEvent, { type: 'stop' }>['reason']
export type Cell = Pick<Run, 'planSha256' | 'questionId' | 'seed' | 'arm'>

function emptyUsage(): Usage {
  return { tokens: 0, requests: 0, elapsedMs: 0, concurrency: 0, spawns: 0, readBytes: 0 }
}

function tree() {
  return {
    usage: emptyUsage(), pending: new Map<string, Reservation & { previousPeak: number }>(),
    heldTokens: 0, heldMicroUsd: 0, spentMicroUsd: 0, breached: false,
    outcome: undefined as Run['outcome'] | undefined,
  }
}

// Use the same transitions for the live writer and its checked journal prefix.
// Only a metered reply or proof that send never ran can release a reservation.
export function accounting(plan: Plan, cellLimit: number | null, prior: number) {
  const { limits } = plan.manifest
  const cells = plan.blocks.flatMap(({ questionId, seed, order }) =>
    order.map(arm => Object.freeze({ planSha256: plan.sha256, questionId, seed, arm })))
  const trees = new Map<number, ReturnType<typeof tree>>()
  const total = {
    spentMicroUsd: prior, heldMicroUsd: 0, warned: prior >= warning,
    stop: undefined as Stop | undefined,
  }

  function check(r: Reservation) {
    const t = trees.get(r.index)!
    if ((r.maxCostMicroUsd === null) !== (cellLimit === null)) throw new Error()
    if (r.maxCostMicroUsd !== null && cellLimit !== null) {
      if (r.maxCostMicroUsd >= hardStop - total.spentMicroUsd - total.heldMicroUsd) return 'hard-stop'
      if (r.maxCostMicroUsd > cellLimit - t.spentMicroUsd - t.heldMicroUsd) return 'over-budget'
    }
    if (t.usage.requests >= limits.requests ||
        r.maxInputTokens + r.maxOutputTokens > limits.tokens - t.usage.tokens - t.heldTokens) return 'over-budget'
  }

  function apply(event: LiveEvent) {
    if (event.type === 'stop') {
      total.stop ??= event.reason
      return
    }
    const { index } = event
    const t = trees.get(index)
    if (event.type === 'start') {
      if (!cells[index] || t || total.stop) throw new Error()
      trees.set(index, tree())
      return
    }
    if (!t || t.outcome) throw new Error()
    const { usage, pending } = t
    if (event.type === 'meter') {
      const { metric, amount } = event
      if (amount > limits[metric] - usage[metric]) throw new Error()
      usage[metric] += amount
    } else if (event.type === 'finish') {
      if (event.elapsedMs > limits.elapsedMs || pending.size && event.outcome === 'success') throw new Error()
      usage.elapsedMs = event.elapsedMs
      t.outcome = event.outcome
    } else if (event.type === 'reserve') {
      if (total.stop || pending.has(event.key) || pending.size >= Math.min(8, limits.concurrency) || check(event)) {
        throw new Error()
      }
      pending.set(event.key, { ...event, previousPeak: usage.concurrency })
      usage.requests++
      usage.concurrency = Math.max(usage.concurrency, pending.size)
      t.heldTokens += event.maxInputTokens + event.maxOutputTokens
      if (event.maxCostMicroUsd !== null) {
        t.heldMicroUsd += event.maxCostMicroUsd
        total.heldMicroUsd += event.maxCostMicroUsd
        total.warned ||= total.spentMicroUsd + total.heldMicroUsd >= warning
      }
    } else {
      const r = pending.get(event.key)
      if (!r) throw new Error()
      if (event.type === 'unpriced') {
        usage.tokens = integer(usage.tokens + event.inputTokens + event.outputTokens)
        total.stop ??= 'unknown-usage'
        return
      }
      pending.delete(event.key)
      t.heldTokens -= r.maxInputTokens + r.maxOutputTokens
      if (r.maxCostMicroUsd !== null) {
        t.heldMicroUsd -= r.maxCostMicroUsd
        total.heldMicroUsd -= r.maxCostMicroUsd
      }
      if (event.type === 'release') {
        usage.concurrency = r.previousPeak
        usage.requests--
        return
      }
      usage.tokens = integer(usage.tokens + event.inputTokens + event.outputTokens)
      if ((event.costMicroUsd === null) !== (cellLimit === null)) throw new Error()
      if (event.costMicroUsd !== null) {
        t.spentMicroUsd = integer(t.spentMicroUsd + event.costMicroUsd)
        total.spentMicroUsd = integer(total.spentMicroUsd + event.costMicroUsd)
      }
      if (event.inputTokens > r.maxInputTokens || event.outputTokens > r.maxOutputTokens ||
          event.costMicroUsd !== null && r.maxCostMicroUsd !== null && event.costMicroUsd > r.maxCostMicroUsd) {
        t.breached = true
        total.stop = 'bound-exceeded'
      }
    }
  }

  function rows(): Run[] {
    return cells.map((cell, index) => {
      const t = trees.get(index)
      return {
        ...cell, outcome: t?.outcome ?? 'missing', usage: t ? { ...t.usage } : emptyUsage(),
        costMicroUsd: cellLimit === null || t?.pending.size ? null : t?.spentMicroUsd ?? 0,
      }
    })
  }
  return { cells, trees, total, apply, check, rows }
}
