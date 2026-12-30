/**
 * Host-independent resource accounting for one autonomous mesh.
 *
 * The ledger is deliberately synchronous. A host can place each transition
 * behind its own atomic admission and persistence boundary without importing
 * DSH types or depending on a particular storage engine.
 */

export type LedgerOperationKind =
  | 'model.request'
  | 'model.title'
  | 'model.retry'
  | 'tool'
  | 'child.slot'
  | 'derived'
  | 'external'

export interface LedgerScope {
  readonly treeId: string
  readonly runId: string
  readonly actorId: string
}

export interface ResourceUsage {
  readonly tokens: number
  readonly requests: number
  readonly derivations: number
  readonly childSlots: number
  readonly externalCost: number
}

export interface LedgerLimits extends ResourceUsage {}

export type PriceSchedule = Partial<Record<'tokens' | 'requests' | 'derivations' | 'childSlots', number>>
export type PriceBook = Partial<Record<LedgerOperationKind, PriceSchedule>>

export interface LedgerReservationRequest {
  readonly scope: LedgerScope
  readonly operationId: string
  readonly kind: LedgerOperationKind
  readonly payload: unknown
  readonly upperBound: ResourceUsage
}

export type SettlementOutcome = 'success' | 'failed' | 'cancelled' | 'unknown'

export interface LedgerSettlement {
  readonly outcome: SettlementOutcome
  readonly usage?: ResourceUsage
}

export type ReservationState = 'reserved' | 'settled' | 'failed' | 'cancelled' | 'unknown' | 'released'

export interface LedgerOperationReport {
  readonly usage: ResourceUsage
  readonly cost: number | null
}

export interface LedgerReservationRecord {
  readonly key: string
  readonly scope: LedgerScope
  readonly operationId: string
  readonly kind: LedgerOperationKind
  readonly payload: unknown
  readonly upperBound: ResourceUsage
  readonly state: ReservationState
  readonly usage: ResourceUsage
  readonly report: LedgerOperationReport
  readonly identity: string
  readonly terminalFingerprint: string | null
}

export interface LedgerTotals {
  readonly spent: ResourceUsage
  readonly held: ResourceUsage
  readonly total: ResourceUsage
}

export type LedgerScopeSelector = Partial<LedgerScope> & Pick<LedgerScope, 'treeId'>

export interface LedgerSnapshot {
  readonly version: 1 | 2
  readonly limits: LedgerLimits
  readonly priceBook: PriceBook
  readonly spent: ResourceUsage
  readonly held: ResourceUsage
  readonly available: ResourceUsage
  readonly reservations: readonly LedgerReservationRecord[]
}

export interface ResourceLedgerOptions {
  readonly limits: LedgerLimits
  readonly priceBook?: PriceBook
}

export type LedgerErrorCode =
  | 'invalid-input'
  | 'operation-conflict'
  | 'unknown-operation'
  | 'invalid-transition'
  | 'usage-exceeds-reservation'
  | 'zero-success-cost'
  | 'invalid-snapshot'

export class LedgerError extends Error {
  readonly code: LedgerErrorCode

  constructor(code: LedgerErrorCode, message: string) {
    super(message)
    this.name = 'LedgerError'
    this.code = code
  }
}

export interface AcceptedReserve {
  readonly accepted: true
  readonly idempotent: boolean
  readonly key: string
  readonly record: LedgerReservationRecord
}

export interface RejectedReserve {
  readonly accepted: false
  readonly idempotent: false
  readonly key: string
  readonly reason: 'limit-exceeded'
  readonly available: ResourceUsage
}

export type ReserveResult = AcceptedReserve | RejectedReserve

export interface TransitionResult {
  readonly idempotent: boolean
  readonly record: LedgerReservationRecord
}

const DIMENSIONS: readonly (keyof ResourceUsage)[] = [
  'tokens',
  'requests',
  'derivations',
  'childSlots',
  'externalCost',
]

const INTEGER_DIMENSIONS: ReadonlySet<keyof ResourceUsage> = new Set([
  'tokens',
  'requests',
  'derivations',
  'childSlots',
])

function zeroUsage(): ResourceUsage {
  return { tokens: 0, requests: 0, derivations: 0, childSlots: 0, externalCost: 0 }
}

function cloneUsage(value: ResourceUsage): ResourceUsage {
  return { ...value }
}

// Use each input's round-trip decimal spelling. Even Number.MIN_VALUE (5e-324)
// fits this scale. Round only at the public boundary, never between operations.
const COST_SCALE = 324
type Balance = Omit<ResourceUsage, 'externalCost'> & { readonly externalCost: bigint }

function costUnits(cost: number): bigint {
  if (cost === 0) return 0n
  const [mantissa, exponent = '0'] = cost.toString().split('e')
  const [whole, fraction = ''] = mantissa.split('.')
  const shift = COST_SCALE + Number(exponent) - fraction.length
  return BigInt(whole + fraction) * 10n ** BigInt(shift)
}

function toBalance(value: ResourceUsage): Balance {
  return { ...value, externalCost: costUnits(value.externalCost) }
}

function toUsage(value: Balance): ResourceUsage {
  return { ...value, externalCost: Number(`${value.externalCost}e-${COST_SCALE}`) }
}

// A caller must be able to reserve the advertised remainder. If conversion
// rounded up, use the preceding non-negative binary64 value.
function availableUsage(value: Balance): ResourceUsage {
  const usage = toUsage(value)
  if (costUnits(usage.externalCost) <= value.externalCost) return usage
  const amount = new Float64Array([usage.externalCost])
  const bits = new BigUint64Array(amount.buffer)
  bits[0] -= 1n
  return { ...usage, externalCost: amount[0] }
}

function addUsage(left: Balance, right: Balance): Balance {
  return {
    tokens: left.tokens + right.tokens,
    requests: left.requests + right.requests,
    derivations: left.derivations + right.derivations,
    childSlots: left.childSlots + right.childSlots,
    externalCost: left.externalCost + right.externalCost,
  }
}

function subtractUsage(left: Balance, right: Balance): Balance {
  return {
    tokens: left.tokens - right.tokens,
    requests: left.requests - right.requests,
    derivations: left.derivations - right.derivations,
    childSlots: left.childSlots - right.childSlots,
    externalCost: left.externalCost - right.externalCost,
  }
}

function isZero(value: ResourceUsage): boolean {
  return DIMENSIONS.every((dimension) => value[dimension] === 0)
}

function fits(value: Balance, limit: Balance): boolean {
  return DIMENSIONS.every((dimension) => value[dimension] <= limit[dimension])
}

function matches(scope: LedgerScope, selector: LedgerScopeSelector): boolean {
  return scope.treeId === selector.treeId
    && (selector.runId === undefined || scope.runId === selector.runId)
    && (selector.actorId === undefined || scope.actorId === selector.actorId)
}

function assertIdentifier(value: string, name: string): void {
  if (typeof value !== 'string' || value.length === 0) {
    throw new LedgerError('invalid-input', `${name} must be a non-empty string`)
  }
}

function assertUsage(value: ResourceUsage, name: string): void {
  if (value === null || typeof value !== 'object') {
    throw new LedgerError('invalid-input', `${name} must be a usage object`)
  }
  for (const dimension of DIMENSIONS) {
    const amount = value[dimension]
    const integer = INTEGER_DIMENSIONS.has(dimension)
    if (!Number.isFinite(amount) || amount < 0 || (integer && !Number.isSafeInteger(amount))) {
      throw new LedgerError('invalid-input', `${name}.${dimension} must be a non-negative ${integer ? 'safe integer' : 'finite number'}`)
    }
  }
}

function cloneScope(scope: LedgerScope): LedgerScope {
  return { treeId: scope.treeId, runId: scope.runId, actorId: scope.actorId }
}

function assertScope(scope: LedgerScope): void {
  assertIdentifier(scope.treeId, 'scope.treeId')
  assertIdentifier(scope.runId, 'scope.runId')
  assertIdentifier(scope.actorId, 'scope.actorId')
}

function stableEncode(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new LedgerError('invalid-input', 'payload contains a non-finite number')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map((item) => stableEncode(item)).join(',')}]`
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([key, item]) => `${JSON.stringify(key)}:${stableEncode(item)}`)
    return `{${entries.join(',')}}`
  }
  throw new LedgerError('invalid-input', 'payload must contain only JSON-compatible values')
}

function clonePayload<T>(value: T): T {
  return JSON.parse(stableEncode(value)) as T
}

function identityFor(request: LedgerReservationRequest): string {
  return stableEncode({
    scope: request.scope,
    operationId: request.operationId,
    kind: request.kind,
    payload: request.payload,
    upperBound: request.upperBound,
  })
}

function settlementFingerprint(settlement: LedgerSettlement): string {
  return stableEncode({ outcome: settlement.outcome, usage: settlement.usage ?? null })
}

function releaseFingerprint(reason: string | undefined): string {
  return stableEncode({ operation: 'release', reason: reason ?? null })
}

function cloneRecord(record: LedgerReservationRecord): LedgerReservationRecord {
  return {
    ...record,
    scope: cloneScope(record.scope),
    payload: clonePayload(record.payload),
    upperBound: cloneUsage(record.upperBound),
    usage: cloneUsage(record.usage),
    report: { usage: cloneUsage(record.report.usage), cost: record.report.cost },
  }
}

function validatePriceBook(priceBook: PriceBook): PriceBook {
  const copy: PriceBook = {}
  for (const kind of Object.keys(priceBook) as LedgerOperationKind[]) {
    const schedule = priceBook[kind]
    if (schedule === undefined) continue
    const scheduleCopy: PriceSchedule = {}
    for (const dimension of ['tokens', 'requests', 'derivations', 'childSlots'] as const) {
      const price = schedule[dimension]
      if (price !== undefined) {
        if (!Number.isFinite(price) || price < 0) {
          throw new LedgerError('invalid-input', `priceBook.${kind}.${dimension} must be finite and non-negative`)
        }
        scheduleCopy[dimension] = price
      }
    }
    copy[kind] = scheduleCopy
  }
  return copy
}

function validateOptions(options: ResourceLedgerOptions): { limits: Balance; priceBook: PriceBook } {
  assertUsage(options.limits, 'limits')
  return { limits: toBalance(options.limits), priceBook: validatePriceBook(options.priceBook ?? {}) }
}

function keyFrom(value: LedgerReservationRequest | string): string {
  return typeof value === 'string' ? value : operationKey(value)
}

function assertRequest(request: LedgerReservationRequest): void {
  assertScope(request.scope)
  assertIdentifier(request.operationId, 'operationId')
  if (!['model.request', 'model.title', 'model.retry', 'tool', 'child.slot', 'derived', 'external'].includes(request.kind)) {
    throw new LedgerError('invalid-input', `unknown operation kind ${String(request.kind)}`)
  }
  assertUsage(request.upperBound, 'upperBound')
  stableEncode(request.payload)
}

function assertSettlement(settlement: LedgerSettlement): void {
  if (!['success', 'failed', 'cancelled', 'unknown'].includes(settlement.outcome)) {
    throw new LedgerError('invalid-input', `unknown settlement outcome ${String(settlement.outcome)}`)
  }
  if (settlement.usage !== undefined) assertUsage(settlement.usage, 'usage')
  if (settlement.outcome === 'unknown' && settlement.usage !== undefined) {
    throw new LedgerError('invalid-input', 'unknown settlement cannot include measured usage')
  }
}

/** Create the stable key shared by reserve, settle, release, and replay. */
export function operationKey(request: Pick<LedgerReservationRequest, 'scope' | 'operationId' | 'kind'>): string {
  assertScope(request.scope)
  assertIdentifier(request.operationId, 'operationId')
  return stableEncode([request.scope.treeId, request.scope.runId, request.scope.actorId, request.kind, request.operationId])
}

export class ResourceLedger {
  private readonly limits: Balance
  private readonly priceBook: PriceBook
  private readonly reservations = new Map<string, LedgerReservationRecord>()
  private spent = toBalance(zeroUsage())
  private held = toBalance(zeroUsage())

  constructor(options: ResourceLedgerOptions) {
    const validated = validateOptions(options)
    this.limits = validated.limits
    this.priceBook = validated.priceBook
  }

  static fromSnapshot(snapshot: LedgerSnapshot): ResourceLedger {
    if ((snapshot.version !== 1 && snapshot.version !== 2) || !Array.isArray(snapshot.reservations)) {
      throw new LedgerError('invalid-snapshot', 'unsupported ledger snapshot')
    }
    const ledger = new ResourceLedger({ limits: snapshot.limits, priceBook: snapshot.priceBook })
    for (const record of snapshot.reservations) ledger.restore(record)
    if (!fits(addUsage(ledger.spent, ledger.held), ledger.limits)) {
      throw new LedgerError('invalid-snapshot', 'snapshot exceeds the hard limits')
    }
    const { spent, held, available } = snapshot
    if (stableEncode({ spent, held, available }) !== stableEncode(ledger.snapshotTotals(snapshot.version))) {
      throw new LedgerError('invalid-snapshot', 'snapshot totals do not match reservations')
    }
    return ledger
  }

  reserve(request: LedgerReservationRequest): ReserveResult {
    assertRequest(request)
    const key = operationKey(request)
    const identity = identityFor(request)
    const existing = this.reservations.get(key)
    if (existing !== undefined) {
      if (existing.identity !== identity) throw new LedgerError('operation-conflict', `operation ${key} was reused with different content`)
      return { accepted: true, idempotent: true, key, record: cloneRecord(existing) }
    }

    const nextHeld = addUsage(this.held, toBalance(request.upperBound))
    if (!fits(addUsage(this.spent, nextHeld), this.limits)) {
      return { accepted: false, idempotent: false, key, reason: 'limit-exceeded', available: this.available() }
    }

    const record: LedgerReservationRecord = {
      key,
      scope: cloneScope(request.scope),
      operationId: request.operationId,
      kind: request.kind,
      payload: clonePayload(request.payload),
      upperBound: cloneUsage(request.upperBound),
      state: 'reserved',
      usage: zeroUsage(),
      report: { usage: zeroUsage(), cost: null },
      identity,
      terminalFingerprint: null,
    }
    this.reservations.set(key, record)
    this.held = nextHeld
    return { accepted: true, idempotent: false, key, record: cloneRecord(record) }
  }

  settle(value: LedgerReservationRequest | string, settlement: LedgerSettlement): TransitionResult {
    const record = this.requireRecord(value)
    if (typeof value !== 'string') this.assertMatchingRequest(record, value)
    assertSettlement(settlement)
    const fingerprint = settlementFingerprint(settlement)
    if (record.state !== 'reserved') {
      if (record.terminalFingerprint === fingerprint) return { idempotent: true, record: cloneRecord(record) }
      throw new LedgerError('operation-conflict', `operation ${record.key} already has a different terminal result`)
    }

    const measured = settlement.outcome === 'unknown' ? record.upperBound : settlement.usage ?? zeroUsage()
    const charge = toBalance(measured)
    const upperBound = toBalance(record.upperBound)
    if (!fits(charge, upperBound)) {
      throw new LedgerError('usage-exceeds-reservation', `usage for ${record.key} exceeds its reservation upper bound`)
    }
    if (settlement.outcome === 'success' && isZero(measured)) {
      throw new LedgerError('zero-success-cost', `successful operation ${record.key} must have positive usage`)
    }

    const next: LedgerReservationRecord = {
      ...record,
      state: settlement.outcome === 'unknown'
        ? 'unknown'
        : settlement.outcome === 'success' ? 'settled' : settlement.outcome,
      usage: cloneUsage(measured),
      report: { usage: cloneUsage(measured), cost: this.reportedCost(record.kind, measured) },
      terminalFingerprint: fingerprint,
    }
    this.reservations.set(record.key, next)
    this.held = subtractUsage(this.held, upperBound)
    this.spent = addUsage(this.spent, charge)
    return { idempotent: false, record: cloneRecord(next) }
  }

  release(value: LedgerReservationRequest | string, reason?: string): TransitionResult {
    const record = this.requireRecord(value)
    if (typeof value !== 'string') this.assertMatchingRequest(record, value)
    const fingerprint = releaseFingerprint(reason)
    if (record.state !== 'reserved') {
      if (record.terminalFingerprint === fingerprint) return { idempotent: true, record: cloneRecord(record) }
      throw new LedgerError('invalid-transition', `operation ${record.key} cannot be released from ${record.state}`)
    }
    const next: LedgerReservationRecord = {
      ...record,
      state: 'released',
      usage: zeroUsage(),
      report: { usage: zeroUsage(), cost: null },
      terminalFingerprint: fingerprint,
    }
    this.reservations.set(record.key, next)
    this.held = subtractUsage(this.held, toBalance(record.upperBound))
    return { idempotent: false, record: cloneRecord(next) }
  }

  snapshot(): LedgerSnapshot {
    return {
      version: 2,
      limits: toUsage(this.limits),
      priceBook: validatePriceBook(this.priceBook),
      ...this.snapshotTotals(2),
      reservations: [...this.reservations.values()].map(cloneRecord),
    }
  }

  toSnapshot(): LedgerSnapshot {
    return this.snapshot()
  }

  totalsAt(selector: LedgerScopeSelector): LedgerTotals {
    assertIdentifier(selector.treeId, 'selector.treeId')
    if (selector.actorId !== undefined && selector.runId === undefined) {
      throw new LedgerError('invalid-input', 'selector.actorId requires selector.runId')
    }
    let spent = toBalance(zeroUsage())
    let held = toBalance(zeroUsage())
    for (const record of this.reservations.values()) {
      if (!matches(record.scope, selector)) continue
      if (record.state === 'reserved') held = addUsage(held, toBalance(record.upperBound))
      else spent = addUsage(spent, toBalance(record.usage))
    }
    return { spent: toUsage(spent), held: toUsage(held), total: toUsage(addUsage(spent, held)) }
  }

  private available(): ResourceUsage {
    return availableUsage(subtractUsage(this.limits, addUsage(this.spent, this.held)))
  }

  private snapshotTotals(version: LedgerSnapshot['version']) {
    const spent = toUsage(this.spent)
    const held = toUsage(this.held)
    const available = this.available()
    if (version === 2) return { spent, held, available }

    // Validate v1 in its original reservation order, without a tolerance.
    // Only the exact balances reconstructed by restore() are used for admission.
    let spentCost = 0
    let heldCost = 0
    for (const record of this.reservations.values()) {
      if (record.state === 'reserved') heldCost += record.upperBound.externalCost
      else spentCost += record.usage.externalCost
    }
    const remaining = toUsage(this.limits).externalCost - (spentCost + heldCost)
    if (remaining < 0) throw new LedgerError('invalid-snapshot', 'snapshot exceeds the hard limits')
    return {
      spent: { ...spent, externalCost: spentCost },
      held: { ...held, externalCost: heldCost },
      available: { ...available, externalCost: remaining },
    }
  }

  private requireRecord(value: LedgerReservationRequest | string): LedgerReservationRecord {
    const key = keyFrom(value)
    const record = this.reservations.get(key)
    if (record === undefined) throw new LedgerError('unknown-operation', `unknown operation ${key}`)
    return record
  }

  private assertMatchingRequest(record: LedgerReservationRecord, request: LedgerReservationRequest): void {
    assertRequest(request)
    if (operationKey(request) !== record.key || identityFor(request) !== record.identity) {
      throw new LedgerError('operation-conflict', `operation ${record.key} was reused with different content`)
    }
  }

  private reportedCost(kind: LedgerOperationKind, value: ResourceUsage): number | null {
    const schedule = this.priceBook[kind]
    let cost = value.externalCost
    for (const dimension of ['tokens', 'requests', 'derivations', 'childSlots'] as const) {
      if (value[dimension] === 0) continue
      const price = schedule?.[dimension]
      if (price === undefined) return null
      cost += value[dimension] * price
    }
    return cost
  }

  private restore(record: LedgerReservationRecord): void {
    if (this.reservations.has(record.key)) throw new LedgerError('invalid-snapshot', `duplicate operation ${record.key}`)
    assertScope(record.scope)
    assertIdentifier(record.operationId, 'operationId')
    assertUsage(record.upperBound, 'reservation.upperBound')
    assertUsage(record.usage, 'reservation.usage')
    const expectedKey = operationKey(record)
    const expectedIdentity = identityFor(record)
    if (record.key !== expectedKey || record.identity !== expectedIdentity) {
      throw new LedgerError('invalid-snapshot', `reservation ${record.key} identity does not match its content`)
    }
    const usage = toBalance(record.usage)
    const upperBound = toBalance(record.upperBound)
    if (!fits(usage, upperBound)) {
      throw new LedgerError('invalid-snapshot', `reservation ${record.key} usage exceeds its upper bound`)
    }
    if (!['reserved', 'settled', 'failed', 'cancelled', 'unknown', 'released'].includes(record.state)) {
      throw new LedgerError('invalid-snapshot', `reservation ${record.key} has an invalid state`)
    }
    if (stableEncode(record.report.usage) !== stableEncode(record.usage)) {
      throw new LedgerError('invalid-snapshot', `reservation ${record.key} report usage does not match usage`)
    }
    if (record.state === 'reserved' && !isZero(record.usage)) {
      throw new LedgerError('invalid-snapshot', `reserved operation ${record.key} has settled usage`)
    }
    if (record.state === 'reserved') this.held = addUsage(this.held, upperBound)
    else this.spent = addUsage(this.spent, usage)
    this.reservations.set(record.key, cloneRecord(record))
  }
}
