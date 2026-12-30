export const HARD_BUDGET_USD = 30
export const WARNING_BUDGET_USD = 24

export interface BudgetSnapshot {
  reservedUsd: number
  settledUsd: number
  unknownUsd: number
  closed: boolean
}

export interface BudgetDecision {
  allowed: boolean
  warning: boolean
  committedUsd: number
  remainingUsd: number
  reason?: 'budget-hard-stop' | 'budget-invalid'
}

export function emptyBudget(): BudgetSnapshot {
  return { reservedUsd: 0, settledUsd: 0, unknownUsd: 0, closed: false }
}

export function committedBudgetUsd(snapshot: BudgetSnapshot): number {
  return snapshot.reservedUsd + snapshot.settledUsd + snapshot.unknownUsd
}

export function evaluateBudget(snapshot: BudgetSnapshot, hardLimitUsd: number = HARD_BUDGET_USD): BudgetDecision {
  const committedUsd = committedBudgetUsd(snapshot)
  const values = [snapshot.reservedUsd, snapshot.settledUsd, snapshot.unknownUsd, hardLimitUsd]
  if (!Number.isFinite(hardLimitUsd) || hardLimitUsd <= 0 || values.some(value => !Number.isFinite(value) || value < 0)) {
    return { allowed: false, warning: false, committedUsd: 0, remainingUsd: 0, reason: 'budget-invalid' }
  }
  const remainingUsd = Math.max(0, hardLimitUsd - committedUsd)
  const warning = committedUsd >= WARNING_BUDGET_USD
  if (snapshot.closed || committedUsd >= hardLimitUsd) {
    return { allowed: false, warning, committedUsd, remainingUsd, reason: 'budget-hard-stop' }
  }
  return { allowed: true, warning, committedUsd, remainingUsd }
}

export function reserveBudget(
  snapshot: BudgetSnapshot,
  estimateUsd: number,
  hardLimitUsd: number = HARD_BUDGET_USD,
): { snapshot: BudgetSnapshot; decision: BudgetDecision } {
  const current = evaluateBudget(snapshot, hardLimitUsd)
  if (!current.allowed || !Number.isFinite(estimateUsd) || estimateUsd < 0) {
    return { snapshot, decision: current.allowed
      ? { allowed: false, warning: current.warning, committedUsd: current.committedUsd, remainingUsd: current.remainingUsd, reason: 'budget-invalid' }
      : current }
  }
  if (current.committedUsd + estimateUsd > hardLimitUsd) {
    return { snapshot, decision: { ...current, allowed: false, reason: 'budget-hard-stop' } }
  }
  const reserved = { ...snapshot, reservedUsd: snapshot.reservedUsd + estimateUsd }
  const committedUsd = committedBudgetUsd(reserved)
  return {
    snapshot: reserved,
    decision: { allowed: true, warning: committedUsd >= WARNING_BUDGET_USD, committedUsd, remainingUsd: Math.max(0, hardLimitUsd - committedUsd) },
  }
}
