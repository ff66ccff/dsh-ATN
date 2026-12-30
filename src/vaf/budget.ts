/**
 * Authoritative VAF budget ledger. Amounts are kept as integer micro-USD,
 * mission/global aggregates are updated incrementally, and snapshots never scan
 * reservations. Serialization and journal replay preserve the hard-stop latch.
 *
 * @module dsh-atn/vaf/budget
 */

import {
  estimateUsageCost,
  type PriceBook,
  type UsageEstimate,
} from './price-book.ts'
import {
  VafError,
  modelUsageSchema,
  unitsToUsd,
  usdToUnits,
  type BudgetReservation,
  type BudgetState,
  type BudgetView,
  type MissionId,
  type ModelUsage,
  type VafErrorCode,
  type VafEvent,
  type VafSnapshot,
} from './protocol.ts'

export const HARD_CAP_USD = 30
export const WARNING_USD = 24

const USD_UNITS_PER_USD = 1_000_000
const HARD_CAP_UNITS = HARD_CAP_USD * USD_UNITS_PER_USD
const WARNING_UNITS = WARNING_USD * USD_UNITS_PER_USD

type AggregateState = 'reserved' | 'settled' | 'unknown'
type AggregateAdjustments = Partial<Record<AggregateState, number>>

export interface BudgetStoreOptions {
  /** Optional per-mission totals. Unlisted missions use the global hard cap. */
  readonly missionBudgets?: Readonly<Record<string, number>>
}

interface StoredReservation {
  readonly id: string
  readonly missionId: MissionId
  readonly amountUnits: number
  state: BudgetState
  usage: ModelUsage | undefined
  outcome: BudgetReservation['outcome']
  readonly createdAt: number
  settledAt: number | undefined
  settledUnits: number
}

interface Aggregate {
  reserved: number
  settled: number
  unknown: number
}

interface SerializedReservation {
  readonly key: string
  readonly id: string
  readonly missionId: MissionId
  readonly amountUnits: number
  readonly state: BudgetState
  readonly usage?: ModelUsage
  readonly outcome?: BudgetReservation['outcome']
  readonly createdAt: number
  readonly settledAt?: number
  readonly settledUnits: number
}

interface SerializedBudgetStore {
  readonly version: 1
  readonly missionBudgetUnits: Readonly<Record<string, number>>
  readonly reservations: readonly SerializedReservation[]
  readonly hardStopped: boolean
}

function invalidRequest(message: string): never {
  throw new VafError('invalid-request', message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSafeUnits(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isTimestamp(value: unknown): value is number {
  return isSafeUnits(value)
}

function toUnits(value: number, code: VafErrorCode = 'invalid-request'): number {
  return usdToUnits(value, code)
}

function sameUsage(left: ModelUsage | undefined, right: ModelUsage | undefined): boolean {
  if (left === undefined || right === undefined) return left === right
  return left.inputTokens === right.inputTokens
    && left.outputTokens === right.outputTokens
    && left.cacheReadTokens === right.cacheReadTokens
    && left.cacheWriteTokens === right.cacheWriteTokens
    && (left.amount === undefined) === (right.amount === undefined)
    && (left.amount === undefined || usdToUnits(left.amount) === usdToUnits(right.amount!))
}

function assertMissionId(value: MissionId): void {
  if (typeof value !== 'string' || value.length === 0) invalidRequest('Invalid mission id')
}

function emptyAggregate(): Aggregate {
  return { reserved: 0, settled: 0, unknown: 0 }
}

function committed(aggregate: Aggregate): number {
  return aggregate.reserved + aggregate.settled + aggregate.unknown
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

/** Encode the mission and reservation identity into the BudgetStore key. */
export function budgetKey(mission: MissionId, reservationId: string): string {
  assertMissionId(mission)
  if (typeof reservationId !== 'string' || reservationId.length === 0) {
    invalidRequest('Invalid budget reservation id')
  }
  return JSON.stringify([mission, reservationId])
}

function parseBudgetKey(key: string): { missionId: MissionId; reservationId: string } {
  if (typeof key !== 'string' || key.length === 0) invalidRequest('Invalid budget key')
  let parsed: unknown
  try {
    parsed = JSON.parse(key)
  } catch {
    invalidRequest('Invalid budget key')
  }
  if (!Array.isArray(parsed) || parsed.length !== 2) invalidRequest('Invalid budget key')
  const [mission, reservationId] = parsed
  if (typeof mission !== 'string' || mission.length === 0) invalidRequest('Invalid budget key mission')
  if (typeof reservationId !== 'string' || reservationId.length === 0) {
    invalidRequest('Invalid budget key reservation')
  }
  return { missionId: mission as MissionId, reservationId }
}

function isBudgetState(value: unknown): value is BudgetState {
  return value === 'reserved' || value === 'settled' || value === 'released' || value === 'unknown'
}

function isBudgetOutcome(value: unknown): value is NonNullable<BudgetReservation['outcome']> {
  return value === 'completed' || value === 'failed' || value === 'unknown'
}

/**
 * Single-process budget authority. Reserve/settle/release mutate only the
 * affected reservation and O(1) counters. Unknown settlement retains the full
 * estimate and cannot be released as though it were free.
 */
export class BudgetStore {
  readonly hardCapUsd = HARD_CAP_USD
  readonly warningUsd = WARNING_USD

  private reservations = new Map<string, StoredReservation>()
  private reservationIds = new Map<string, string>()
  private missionTotals = new Map<string, number>()
  private aggregates = new Map<string, Aggregate>()
  private globalAggregate = emptyAggregate()
  private hardStop = false

  constructor(options: BudgetStoreOptions = {}) {
    for (const [mission, total] of Object.entries(options.missionBudgets ?? {})) {
      this.setMissionBudget(mission as MissionId, total)
    }
  }

  get warning(): boolean {
    return committed(this.globalAggregate) >= WARNING_UNITS
  }

  get hardStopped(): boolean {
    return this.hardStop
  }

  /** Close new paid work without discarding authoritative reservations. */
  latchHardStop(): void {
    this.hardStop = true
  }

  async reserve(key: string, estimateUsd: number): Promise<boolean> {
    return this.reserveSync(key, estimateUsd)
  }

  /** Reserve a conservative pre-call estimate; missing verified prices fail closed. */
  async reserveEstimated(
    key: string,
    priceBook: PriceBook,
    provider: string,
    model: string,
    estimate: UsageEstimate,
  ): Promise<boolean> {
    const estimateUsd = await estimateUsageCost(priceBook, provider, model, estimate)
    if (estimateUsd === undefined) {
      throw new VafError('usage-unknown', 'Cannot reserve a call without a verified provider/model price')
    }
    return this.reserveSync(key, estimateUsd)
  }

  async settle(
    key: string,
    actualUsd: number | undefined,
    usage: ModelUsage,
    outcome?: BudgetReservation['outcome'],
  ): Promise<void> {
    this.settleSync(key, actualUsd, usage, false, outcome)
  }

  async release(key: string): Promise<void> {
    this.releaseSync(key)
  }

  /** O(1) detached projection of one mission's incrementally maintained totals. */
  snapshot(missionId: MissionId): BudgetView {
    assertMissionId(missionId)
    const aggregate = this.aggregates.get(missionId)
    const reserved = aggregate?.reserved ?? 0
    const settled = aggregate?.settled ?? 0
    const unknown = aggregate?.unknown ?? 0
    const total = this.totalForUnits(missionId)
    return {
      missionId,
      total: unitsToUsd(total),
      reserved: unitsToUsd(reserved),
      settled: unitsToUsd(settled),
      unknown: unitsToUsd(unknown),
      available: unitsToUsd(total - reserved - settled - unknown),
    }
  }

  /** Deterministic durable form including the closed latch. */
  serialize(): string {
    const reservations: SerializedReservation[] = [...this.reservations.entries()]
      .sort(([left], [right]) => compareStrings(left, right))
      .map(([key, reservation]) => ({
        key,
        id: reservation.id,
        missionId: reservation.missionId,
        amountUnits: reservation.amountUnits,
        state: reservation.state,
        ...(reservation.usage === undefined ? {} : { usage: reservation.usage }),
        ...(reservation.outcome === undefined ? {} : { outcome: reservation.outcome }),
        createdAt: reservation.createdAt,
        ...(reservation.settledAt === undefined ? {} : { settledAt: reservation.settledAt }),
        settledUnits: reservation.settledUnits,
      }))
    const missionBudgetUnits = Object.fromEntries(
      [...this.missionTotals.entries()].sort(([left], [right]) => compareStrings(left, right)),
    )
    const value: SerializedBudgetStore = {
      version: 1,
      missionBudgetUnits,
      reservations,
      hardStopped: this.hardStop,
    }
    return JSON.stringify(value)
  }

  /** Restore a serialized ledger without trusting persisted aggregate counters. */
  static hydrate(serialized: string, options: { readonly hardStopped?: boolean } = {}): BudgetStore {
    let parsed: unknown
    try {
      parsed = JSON.parse(serialized)
    } catch {
      invalidRequest('Invalid serialized budget ledger')
    }
    if (!isRecord(parsed) || parsed.version !== 1) invalidRequest('Invalid serialized budget ledger')
    if (!isRecord(parsed.missionBudgetUnits) || !Array.isArray(parsed.reservations)) {
      invalidRequest('Invalid serialized budget ledger')
    }
    if (typeof parsed.hardStopped !== 'boolean') invalidRequest('Invalid serialized budget hard stop')

    const store = new BudgetStore()
    for (const [mission, units] of Object.entries(parsed.missionBudgetUnits)) {
      assertMissionId(mission as MissionId)
      if (!isSafeUnits(units) || units > HARD_CAP_UNITS) invalidRequest('Invalid persisted mission budget')
      store.missionTotals.set(mission, units)
    }

    for (const item of parsed.reservations) {
      if (!isRecord(item)) invalidRequest('Invalid persisted budget reservation')
      const key = item.key
      if (typeof key !== 'string') invalidRequest('Invalid persisted budget key')
      const { missionId, reservationId } = parseBudgetKey(key)
      if (item.id !== reservationId || item.missionId !== missionId) {
        invalidRequest('Persisted budget identity does not match its key')
      }
      if (!isSafeUnits(item.amountUnits) || !isSafeUnits(item.settledUnits)) {
        invalidRequest('Invalid persisted budget amount')
      }
      if (!isBudgetState(item.state)) invalidRequest('Invalid persisted budget state')
      if (!isTimestamp(item.createdAt)) invalidRequest('Invalid persisted budget timestamp')
      if (item.settledAt !== undefined && !isTimestamp(item.settledAt)) {
        invalidRequest('Invalid persisted budget settlement timestamp')
      }
      if (item.outcome !== undefined && !isBudgetOutcome(item.outcome)) {
        invalidRequest('Invalid persisted budget settlement outcome')
      }
      let usage: ModelUsage | undefined
      if (item.usage !== undefined) {
        const parsedUsage = modelUsageSchema.safeParse(item.usage)
        if (!parsedUsage.success) invalidRequest('Invalid persisted model usage')
        usage = parsedUsage.data
      }
      if (item.state === 'reserved' || item.state === 'released') {
        if (item.settledUnits !== 0) invalidRequest('Invalid persisted budget settlement amount')
      } else if (item.state === 'unknown') {
        if (item.settledUnits !== item.amountUnits) invalidRequest('Unknown budget must retain its estimate')
      } else if (
        usage?.amount === undefined
        || (usage.amount !== unitsToUsd(item.settledUnits) && toUnits(usage.amount) !== item.settledUnits)
      ) {
        invalidRequest('Settled budget is missing its actual amount')
      }
      if (item.state === 'reserved' ? item.settledAt !== undefined : item.settledAt === undefined) {
        invalidRequest('Invalid persisted budget settlement timestamp')
      }
      if (store.reservations.has(key) || store.reservationIds.has(reservationId)) {
        invalidRequest('Duplicate persisted budget reservation')
      }

      const reservation: StoredReservation = {
        id: reservationId,
        missionId,
        amountUnits: item.amountUnits,
        state: item.state,
        usage,
        outcome: item.outcome,
        createdAt: item.createdAt,
        settledAt: item.settledAt,
        settledUnits: item.settledUnits,
      }
      store.reservations.set(key, reservation)
      store.reservationIds.set(reservationId, key)
      const adjustments: AggregateAdjustments = item.state === 'reserved'
        ? { reserved: item.amountUnits }
        : item.state === 'unknown'
          ? { unknown: item.amountUnits }
          : item.state === 'settled'
            ? { settled: item.settledUnits }
            : {}
      store.commitAdjustment(missionId, adjustments, true)
    }

    store.hardStop = parsed.hardStopped || options.hardStopped === true || committed(store.globalAggregate) >= HARD_CAP_UNITS
    return store
  }

  /**
   * Rebuild from authoritative journal events. Replay is atomic: a malformed or
   * over-budget history leaves the current ledger untouched.
   */
  replay(
    events: readonly VafEvent[],
    options: { readonly hardStopped?: boolean } = {},
  ): void {
    const replayed = new BudgetStore()
    for (const event of events) {
      const command = event.payload
      if (command.type === 'mission.create') {
        replayed.setMissionBudget(command.missionId, command.budget)
        continue
      }
      if (command.type === 'budget.reserve') {
        const key = budgetKey(command.missionId, `reservation-${event.id}`)
        if (!replayed.reserveSync(key, command.amount)) {
          throw new VafError('budget-hard-stop', 'Journal reservation exceeds the budget')
        }
        continue
      }
      if (command.type === 'budget.settle') {
        const key = replayed.reservationIds.get(command.reservationId)
        if (key === undefined) throw new VafError('unknown-resource', 'Unknown journal budget reservation')
        const actualUsd = command.actualUsd
        replayed.settleSync(key, actualUsd, command.usage ?? {}, command.outcome === 'unknown', command.outcome)
      }
    }
    replayed.hardStop = replayed.hardStop || options.hardStopped === true
    this.adopt(replayed)
  }

  /** Rebuild from a journal projection; pass a persisted latch when available. */
  static fromSnapshot(
    snapshot: VafSnapshot,
    options: { readonly hardStopped?: boolean } = {},
  ): BudgetStore {
    const store = new BudgetStore()
    for (const mission of Object.values(snapshot.missions)) {
      store.setMissionBudget(mission.id, mission.budget)
    }
    for (const reservation of Object.values(snapshot.budget)) {
      store.restoreProjectionReservation(reservation)
    }
    store.hardStop = options.hardStopped === true || committed(store.globalAggregate) >= HARD_CAP_UNITS
    return store
  }

  private reserveSync(key: string, estimateUsd: number): boolean {
    const { missionId, reservationId } = parseBudgetKey(key)
    const amountUnits = toUnits(estimateUsd)
    const existing = this.reservations.get(key)
    if (existing !== undefined) {
      if (existing.state === 'reserved' && existing.amountUnits === amountUnits) return true
      if (existing.state === 'reserved') {
        throw new VafError('idempotency-conflict', 'Budget key was already reserved with a different amount')
      }
      throw new VafError('invalid-transition', 'Budget key is no longer reserved')
    }
    if (this.reservationIds.has(reservationId)) {
      throw new VafError('idempotency-conflict', 'Budget reservation id was already used')
    }

    if (this.hardStop) return false
    const missionAvailable = this.totalForUnits(missionId) - committed(this.aggregateFor(missionId))
    const globalAvailable = HARD_CAP_UNITS - committed(this.globalAggregate)
    if (amountUnits > missionAvailable || amountUnits > globalAvailable) return false

    this.commitAdjustment(missionId, { reserved: amountUnits }, true)
    this.reservations.set(key, {
      id: reservationId,
      missionId,
      amountUnits,
      state: 'reserved',
      usage: undefined,
      outcome: undefined,
      createdAt: Date.now(),
      settledAt: undefined,
      settledUnits: 0,
    })
    this.reservationIds.set(reservationId, key)
    return true
  }

  private settleSync(
    key: string,
    actualUsd: number | undefined,
    usage: ModelUsage,
    forceUnknown = false,
    outcome?: BudgetReservation['outcome'],
  ): void {
    const reservation = this.requireReservation(key)
    if (outcome !== undefined && !isBudgetOutcome(outcome)) invalidRequest('Invalid budget settlement outcome')
    if (outcome === 'unknown') forceUnknown = true
    if (forceUnknown) actualUsd = undefined

    let actualUnits: number | undefined
    if (actualUsd !== undefined) {
      actualUnits = this.settlementUnits(actualUsd)
    } else if (!forceUnknown && usage !== null && typeof usage === 'object' && usage.amount !== undefined) {
      actualUnits = this.settlementUnits(usage.amount)
    }

    const parsedUsage = modelUsageSchema.safeParse(usage)
    if (!parsedUsage.success) invalidRequest('Invalid model usage')
    const nextState: 'unknown' | 'settled' = forceUnknown || actualUnits === undefined ? 'unknown' : 'settled'
    const nextOutcome = outcome ?? (nextState === 'unknown' ? 'unknown' : 'completed')
    const nextAmount = nextState === 'unknown' ? reservation.amountUnits : actualUnits!

    if (reservation.state === 'settled' || reservation.state === 'unknown') {
      const sameOutcome = outcome === undefined || reservation.outcome === undefined || reservation.outcome === nextOutcome
      if (sameOutcome && reservation.state === nextState && reservation.settledUnits === nextAmount && sameUsage(reservation.usage, parsedUsage.data)) return
      throw new VafError('idempotency-conflict', 'Budget key was already settled with a different result')
    }
    if (reservation.state !== 'reserved') {
      throw new VafError('invalid-transition', 'Only a reserved budget can settle')
    }

    this.commitAdjustment(reservation.missionId, {
      reserved: -reservation.amountUnits,
      [nextState]: nextAmount,
    }, true)
    reservation.state = nextState
    reservation.outcome = nextOutcome
    reservation.usage = nextState === 'unknown'
      ? parsedUsage.data
      : { ...parsedUsage.data, amount: unitsToUsd(actualUnits!) }
    reservation.settledAt = Date.now()
    reservation.settledUnits = nextAmount
  }

  private releaseSync(key: string): void {
    const reservation = this.requireReservation(key)
    if (reservation.state === 'released') return
    if (reservation.state !== 'reserved') {
      throw new VafError('invalid-transition', 'Only a live reservation can be released')
    }

    this.commitAdjustment(reservation.missionId, { reserved: -reservation.amountUnits }, true)
    reservation.state = 'released'
    reservation.settledAt = Date.now()
  }

  private settlementUnits(value: number): number {
    try {
      return toUnits(value, 'budget-hard-stop')
    } catch (error) {
      this.hardStop = true
      throw error
    }
  }

  private requireReservation(key: string): StoredReservation {
    const reservation = this.reservations.get(key)
    if (reservation === undefined) throw new VafError('unknown-resource', 'Unknown budget reservation')
    return reservation
  }

  private aggregateFor(missionId: MissionId): Aggregate {
    let aggregate = this.aggregates.get(missionId)
    if (aggregate === undefined) {
      aggregate = emptyAggregate()
      this.aggregates.set(missionId, aggregate)
    }
    return aggregate
  }

  private totalForUnits(missionId: MissionId): number {
    return this.missionTotals.get(missionId) ?? HARD_CAP_UNITS
  }

  /** Register a Mission allocation without replaying or replacing live reservations. */
  setMissionBudget(missionId: MissionId, budgetUsd: number): void {
    assertMissionId(missionId)
    const units = toUnits(budgetUsd)
    if (units > HARD_CAP_UNITS) invalidRequest('Mission budget exceeds the global hard cap')
    this.missionTotals.set(missionId, units)
  }

  private commitAdjustment(
    missionId: MissionId,
    adjustments: AggregateAdjustments,
    enforceLimits: boolean,
  ): void {
    const mission = { ...this.aggregateFor(missionId) }
    const global = { ...this.globalAggregate }
    for (const state of ['reserved', 'settled', 'unknown'] as const) {
      const delta = adjustments[state] ?? 0
      mission[state] += delta
      global[state] += delta
    }
    const values = [mission.reserved, mission.settled, mission.unknown, global.reserved, global.settled, global.unknown]
    if (!values.every(Number.isSafeInteger)) {
      this.hardStop = true
      throw new VafError('budget-hard-stop', 'Budget aggregate exceeds safe accounting precision')
    }

    const missionCommitted = committed(mission)
    const globalCommitted = committed(global)
    if (enforceLimits && (missionCommitted > this.totalForUnits(missionId) || globalCommitted > HARD_CAP_UNITS)) {
      this.hardStop = true
      throw new VafError('budget-hard-stop', 'Settlement would exceed the budget hard cap')
    }

    Object.assign(this.aggregateFor(missionId), mission)
    Object.assign(this.globalAggregate, global)
    if (globalCommitted >= HARD_CAP_UNITS) this.hardStop = true
  }

  private restoreProjectionReservation(reservation: BudgetReservation): void {
    const key = budgetKey(reservation.missionId, reservation.id)
    if (this.reservations.has(key) || this.reservationIds.has(reservation.id)) {
      invalidRequest('Duplicate projected budget reservation')
    }
    const amountUnits = toUnits(reservation.amount)
    let state = reservation.state
    let usage = reservation.usage
    let settledUnits = 0
    if (state === 'unknown') {
      settledUnits = amountUnits
    } else if (state === 'settled') {
      const settledUsd = reservation.settledUsd
      const actualUsd = settledUsd ?? usage?.amount
      if (actualUsd === undefined) {
        state = 'unknown'
        settledUnits = amountUnits
      } else {
        settledUnits = this.settlementUnits(actualUsd)
        usage = { ...(usage ?? {}), amount: actualUsd }
      }
    }

    const restored: StoredReservation = {
      id: reservation.id,
      missionId: reservation.missionId,
      amountUnits,
      state,
      usage,
      outcome: reservation.outcome,
      createdAt: reservation.createdAt,
      settledAt: reservation.settledAt,
      settledUnits,
    }
    this.reservations.set(key, restored)
    this.reservationIds.set(reservation.id, key)
    const adjustments: AggregateAdjustments = state === 'reserved'
      ? { reserved: amountUnits }
      : state === 'unknown'
        ? { unknown: amountUnits }
        : state === 'settled'
          ? { settled: settledUnits }
          : {}
    this.commitAdjustment(reservation.missionId, adjustments, true)
  }

  private adopt(replayed: BudgetStore): void {
    this.reservations = replayed.reservations
    this.reservationIds = replayed.reservationIds
    this.missionTotals = replayed.missionTotals
    this.aggregates = replayed.aggregates
    this.globalAggregate = replayed.globalAggregate
    this.hardStop = replayed.hardStop
  }
}
