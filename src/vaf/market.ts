/**
 * Incremental VAF contract market. Ready work is held in per-mission heaps
 * ordered by deadline and contract id; dependency counters change only for
 * contracts touched by a journal delta. The market appends accepted commands
 * through the narrow authorized MarketBroker and never imports a host implementation.
 *
 * @module dsh-atn/vaf/market
 */

import {
  commandId,
  VafError,
  type ArtifactHash,
  type Contract,
  type CommandId,
  type ContractId,
  type MissionId,
  type PrincipalId,
  type VafCommand,
  type VafEvent,
  type VafSnapshot,
} from './protocol.ts'

/** Durable failure request passed to TerminalizePort. */
export interface TerminalizeRequest {
  readonly missionId: MissionId
  readonly contractId: ContractId
  readonly reason: 'retry-exhausted'
  readonly at: number
}

/** Durable failure hook implemented by the broker/projection owner. */
export interface TerminalizePort {
  failContract(request: TerminalizeRequest, actor: PrincipalId): Promise<void>
}

/**
 * Narrow market boundary. commit must be the authorized broker commit point:
 * policy, budget, and evidence checks happen there before the journal append.
 */
export interface MarketBroker extends TerminalizePort {
  view(): VafSnapshot
  eventsSince(cursor: number): readonly VafEvent[]
  commit(command: VafCommand, actor: PrincipalId): Promise<VafEvent>
}

export interface MarketOptions {
  readonly leaseMs?: number
  readonly maxAttempts?: number
}

export interface ClaimRequest {
  readonly contractId: ContractId
  readonly principal: PrincipalId
  readonly at: number
  readonly leaseMs?: number
}

export interface ClaimNextRequest {
  readonly missionId: MissionId
  readonly principal: PrincipalId
  readonly at: number
  readonly leaseMs?: number
}

export interface SubmitRequest {
  readonly contractId: ContractId
  readonly principal: PrincipalId
  readonly artifactHash: ArtifactHash
  readonly at: number
}

export interface CancelRequest {
  readonly missionId: MissionId
  readonly principal: PrincipalId
  readonly at: number
}

export interface FailureRequest {
  readonly contractId: ContractId
  readonly principal: PrincipalId
  readonly at: number
}

export interface ClaimResult {
  readonly event: VafEvent
  readonly contract: Contract
  readonly attempt: number
}

export interface SubmitResult {
  readonly event: VafEvent
  readonly contract: Contract
}

export interface FailureDecision {
  readonly contractId: ContractId
  readonly outcome: 'waiting' | 'retry' | 'exhausted'
  readonly retryAt: number
  readonly attempt: number
  readonly remainingAttempts: number
}

interface MarketRecord {
  contract: Contract
  remaining: number
}

interface ReadyEntry {
  readonly id: ContractId
  readonly deadlineAt: number
  readonly generation: number
}

const activeMissionStatuses = new Set(['draft', 'planning', 'executing', 'verifying'])
const satisfiedStatuses = new Set(['accepted', 'settled'])

function invalidRequest(message: string): never {
  throw new VafError('invalid-request', message)
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function compareContracts(left: Contract, right: Contract): number {
  return left.deadlineAt - right.deadlineAt || compareStrings(left.id, right.id)
}

function compareReady(left: ReadyEntry, right: ReadyEntry): number {
  return left.deadlineAt - right.deadlineAt || compareStrings(left.id, right.id)
}

function isSatisfied(contract: Contract | undefined): boolean {
  return contract !== undefined && satisfiedStatuses.has(contract.status)
}

function isActiveMission(snapshot: VafSnapshot, missionId: MissionId): boolean {
  const mission = Object.hasOwn(snapshot.missions, missionId) ? snapshot.missions[missionId] : undefined
  return mission !== undefined && activeMissionStatuses.has(mission.status)
}

function assertAt(at: number): void {
  if (!Number.isInteger(at) || at < 0) invalidRequest('Invalid market host time')
}

function assertPrincipal(principal: PrincipalId): void {
  if (typeof principal !== 'string' || principal.length === 0) invalidRequest('Invalid market principal')
}

function assertLeaseMs(leaseMs: number): void {
  if (!Number.isInteger(leaseMs) || leaseMs <= 0) invalidRequest('Contract lease must be a positive integer')
}

function heapPush(heap: ReadyEntry[], entry: ReadyEntry): void {
  heap.push(entry)
  let index = heap.length - 1
  while (index > 0) {
    const parent = Math.floor((index - 1) / 2)
    if (compareReady(heap[parent]!, entry) <= 0) break
    heap[index] = heap[parent]!
    index = parent
  }
  heap[index] = entry
}

function heapPop(heap: ReadyEntry[]): ReadyEntry | undefined {
  const first = heap[0]
  const last = heap.pop()
  if (first === undefined || last === undefined || heap.length === 0) return first
  let index = 0
  while (true) {
    const left = index * 2 + 1
    const right = left + 1
    if (left >= heap.length) break
    let child = left
    if (right < heap.length && compareReady(heap[right]!, heap[left]!) < 0) child = right
    if (compareReady(last, heap[child]!) <= 0) break
    heap[index] = heap[child]!
    index = child
  }
  heap[index] = last
  return first
}

/**
 * Single-process scheduler over the authoritative journal view. Callers supply
 * host time explicitly; command timestamps are never used as a wall clock.
 */
export class Market {
  private readonly leaseMs: number
  private readonly maxAttempts: number
  private snapshot: VafSnapshot | undefined
  private eventCursor = 0
  private readonly records = new Map<ContractId, MarketRecord>()
  private readonly dependents = new Map<ContractId, Set<ContractId>>()
  private readonly readyIds = new Set<ContractId>()
  private readonly readyGenerations = new Map<ContractId, number>()
  private readonly readyHeaps = new Map<MissionId, ReadyEntry[]>()
  private readonly attemptCounts = new Map<ContractId, number>()
  private readonly claimEvents = new Map<CommandId, { readonly event: VafEvent; readonly attempt: number }>()
  private readonly submitEvents = new Map<CommandId, VafEvent>()
  private readonly terminalizations = new Map<ContractId, Promise<FailureDecision>>()
  private readonly missionStatuses = new Map<MissionId, string>()

  constructor(private readonly broker: MarketBroker, options: MarketOptions = {}) {
    this.leaseMs = options.leaseMs ?? 30_000
    this.maxAttempts = options.maxAttempts ?? 3
    assertLeaseMs(this.leaseMs)
    if (!Number.isInteger(this.maxAttempts) || this.maxAttempts <= 0) {
      invalidRequest('maxAttempts must be a positive integer')
    }
  }

  /** Apply only the journal delta since the previous synchronization. */
  sync(): VafSnapshot {
    const next = this.broker.view()
    if (this.snapshot === undefined
      || next.eventCount < this.snapshot.eventCount
      || (next.eventCount === this.snapshot.eventCount && next !== this.snapshot)) {
      try {
        this.rebuild(next)
      } catch (error) {
        this.snapshot = undefined
        throw error
      }
      return next
    }
    if (next === this.snapshot) return next

    try {
      const events = this.broker.eventsSince(this.eventCursor)
      const affected = new Set<ContractId>()
      const affectedMissions = new Set<MissionId>()
      for (const event of events) {
        const command = event.payload
        if (command.type === 'contract.claim') {
          const id = command.contractId
          this.attemptCounts.set(id, (this.attemptCounts.get(id) ?? 0) + 1)
          this.claimEvents.set(event.commandId, { event, attempt: this.attemptCounts.get(id)! })
          affected.add(id)
          affectedMissions.add(command.missionId)
        } else if (command.type === 'contract.submit') {
          this.submitEvents.set(event.commandId, event)
          affected.add(command.contractId)
          affectedMissions.add(command.missionId)
        } else if (command.type === 'attestation.issue') {
          affected.add(command.contractId)
          affectedMissions.add(command.missionId)
        } else if (command.type === 'contract.create') {
          affected.add(command.contract.id)
          affectedMissions.add(command.missionId)
        } else if (command.type === 'mission.create') {
          affectedMissions.add(command.missionId)
          for (const contract of command.contracts) affected.add(contract.id)
        } else if (command.type === 'mission.pause' || command.type === 'mission.resume' || command.type === 'mission.cancel') {
          affectedMissions.add(command.missionId)
        } else if (command.type === 'contract.fail') {
          affected.add(command.contractId)
          affectedMissions.add(command.missionId)
        } else if (command.type === 'contract.reopen') {
          this.attemptCounts.set(command.contractId, 0)
          this.terminalizations.delete(command.contractId)
          affected.add(command.contractId)
          affectedMissions.add(command.missionId)
        }
      }
      this.eventCursor = next.eventCount
      this.snapshot = next

      for (const id of affected) {
        const contract = Object.hasOwn(next.contracts, id) ? next.contracts[id] : undefined
        if (contract === undefined) continue
        const previous = this.records.get(id)
        if (previous === undefined) {
          this.addRecord(contract)
          continue
        }
        if (previous.contract === contract) continue
        const wasSatisfied = isSatisfied(previous.contract)
        const nowSatisfied = isSatisfied(contract)
        this.records.set(contract.id, { contract, remaining: previous.remaining })
        if (!wasSatisfied && nowSatisfied) this.satisfyDependents(contract.id, affected)
        if (wasSatisfied && !nowSatisfied) this.unsatisfyDependents(contract.id, affected)
      }

      for (const missionId of affectedMissions) {
        const mission = Object.hasOwn(next.missions, missionId) ? next.missions[missionId] : undefined
        if (mission === undefined) continue
        const previousStatus = this.missionStatuses.get(missionId)
        this.missionStatuses.set(missionId, mission.status)
        if (previousStatus !== undefined
          && activeMissionStatuses.has(previousStatus) === activeMissionStatuses.has(mission.status)) {
          continue
        }
        for (const contractId of mission.contractIds) affected.add(contractId)
      }
      for (const id of affected) this.refreshReady(id)
      return next
    } catch (error) {
      this.snapshot = undefined
      throw error
    }
  }

  /** Current immutable journal view after applying any pending delta. */
  view(): VafSnapshot {
    return this.sync()
  }

  /** Ready contracts in stable deadline/id order, optionally scoped to a mission. */
  ready(missionId?: MissionId): readonly Contract[] {
    const snapshot = this.sync()
    if (missionId !== undefined) {
      if (!Object.hasOwn(snapshot.missions, missionId)) {
        throw new VafError('unknown-resource', 'Unknown mission')
      }
      this.cleanHeap(missionId)
      const heap = this.readyHeaps.get(missionId) ?? []
      return heap
        .filter((entry) => this.isCurrentReadyEntry(entry))
        .map((entry) => this.records.get(entry.id)!.contract)
        .sort(compareContracts)
    }
    return [...this.readyIds]
      .map((id) => this.records.get(id)!.contract)
      .sort(compareContracts)
  }

  /** Claim the highest-priority ready contract in a mission, if one exists. */
  async claimNext(request: ClaimNextRequest): Promise<ClaimResult | undefined> {
    const snapshot = this.sync()
    if (!Object.hasOwn(snapshot.missions, request.missionId)) {
      throw new VafError('unknown-resource', 'Unknown mission')
    }
    this.cleanHeap(request.missionId)
    const next = this.readyHeaps.get(request.missionId)?.[0]
    if (next === undefined) return undefined
    return this.claim({ ...request, contractId: next.id })
  }

  /** Append a lease claim, including transfer after an expired failed lease. */
  async claim(request: ClaimRequest): Promise<ClaimResult> {
    assertAt(request.at)
    assertPrincipal(request.principal)
    const leaseMs = request.leaseMs ?? this.leaseMs
    assertLeaseMs(leaseMs)
    const snapshot = this.sync()
    const record = this.requireRecord(request.contractId)
    const contract = record.contract
    const command = {
      type: 'contract.claim' as const,
      id: commandIdFor('claim', contract.id, request.principal, request.at),
      at: request.at,
      missionId: contract.missionId,
      contractId: contract.id,
      leaseMs,
    }
    const prior = this.claimEvents.get(command.id)
    if (prior !== undefined) {
      const event = await this.broker.commit(command, request.principal)
      this.sync()
      return { event, contract: this.requireRecord(contract.id).contract, attempt: prior.attempt }
    }
    if (!isActiveMission(snapshot, contract.missionId)) {
      throw new VafError('invalid-transition', 'Mission is not active')
    }
    if (record.remaining !== 0) {
      throw new VafError('invalid-transition', 'Contract dependencies are not accepted or settled')
    }
    const attempt = (this.attemptCounts.get(contract.id) ?? 0) + 1
    if (attempt > this.maxAttempts) {
      throw new VafError('invalid-transition', 'Contract retry limit exhausted')
    }
    if (contract.status === 'running') {
      if (contract.lease === undefined) throw new VafError('invalid-transition', 'Running contract has no lease')
      if (contract.lease.expiresAt > request.at) {
        throw new VafError('already-claimed', 'Contract already has an unexpired lease')
      }
    } else if (contract.status !== 'open') {
      throw new VafError('invalid-transition', 'Contract is not open or an expired lease')
    }

    const event = await this.broker.commit(command, request.principal)
    this.sync()
    return { event, contract: this.requireRecord(contract.id).contract, attempt: this.attemptCounts.get(contract.id) ?? attempt }
  }

  /** Submit only as the current, unexpired lease holder. */
  async submit(request: SubmitRequest): Promise<SubmitResult> {
    assertAt(request.at)
    assertPrincipal(request.principal)
    const snapshot = this.sync()
    const contract = this.requireRecord(request.contractId).contract
    const command = {
      type: 'contract.submit' as const,
      id: commandIdFor('submit', contract.id, request.principal, request.at, request.artifactHash),
      at: request.at,
      missionId: contract.missionId,
      contractId: contract.id,
      artifactHash: request.artifactHash,
    }
    const prior = this.submitEvents.get(command.id)
    if (prior !== undefined) {
      const event = await this.broker.commit(command, request.principal)
      this.sync()
      return { event, contract: this.requireRecord(contract.id).contract }
    }
    if (!isActiveMission(snapshot, contract.missionId)) {
      throw new VafError('invalid-transition', 'Mission is not active')
    }
    if (contract.status !== 'running' || contract.lease?.principal !== request.principal) {
      throw new VafError('invalid-transition', 'Actor is not the current lease holder')
    }
    if (contract.lease.expiresAt <= request.at) {
      throw new VafError('lease-expired', 'Contract lease has expired')
    }
    const event = await this.broker.commit(command, request.principal)
    this.sync()
    return { event, contract: this.requireRecord(contract.id).contract }
  }

  /** Append mission cancellation and immediately remove all of its ready work. */
  async cancel(request: CancelRequest): Promise<VafEvent> {
    assertAt(request.at)
    assertPrincipal(request.principal)
    const snapshot = this.sync()
    if (!Object.hasOwn(snapshot.missions, request.missionId)) {
      throw new VafError('unknown-resource', 'Unknown mission')
    }
    const event = await this.broker.commit({
      type: 'mission.cancel',
      id: commandIdFor('cancel', request.missionId, request.principal, request.at),
      at: request.at,
      missionId: request.missionId,
    }, request.principal)
    this.sync()
    return event
  }

  /** Classify a failed lease as waiting, retryable, or exhausted. */
  async failure(request: FailureRequest): Promise<FailureDecision> {
    assertAt(request.at)
    assertPrincipal(request.principal)
    const cached = this.terminalizations.get(request.contractId)
    if (cached !== undefined) return cached
    const snapshot = this.sync()
    const contract = this.requireRecord(request.contractId).contract
    if (!isActiveMission(snapshot, contract.missionId)) {
      throw new VafError('invalid-transition', 'Mission is not active')
    }
    if (contract.status !== 'running' || contract.lease?.principal !== request.principal) {
      throw new VafError('invalid-transition', 'Actor is not the current lease holder')
    }
    const attempt = this.attemptCounts.get(contract.id) ?? 0
    const remainingAttempts = Math.max(0, this.maxAttempts - attempt)
    const outcome = request.at < contract.lease.expiresAt
      ? 'waiting'
      : remainingAttempts === 0 ? 'exhausted' : 'retry'
    if (outcome === 'exhausted') {
      const run = this.terminalizeExhausted(contract, request, attempt)
      this.terminalizations.set(contract.id, run)
      try {
        return await run
      } catch (error) {
        if (this.terminalizations.get(contract.id) === run) this.terminalizations.delete(contract.id)
        throw error
      }
    }
    return {
      contractId: contract.id,
      outcome,
      retryAt: contract.lease.expiresAt,
      attempt,
      remainingAttempts,
    }
  }

  private async terminalizeExhausted(
    contract: Contract,
    request: FailureRequest,
    attempt: number,
  ): Promise<FailureDecision> {
    await this.broker.failContract({
      missionId: contract.missionId,
      contractId: contract.id,
      reason: 'retry-exhausted',
      at: request.at,
    }, request.principal)
    try {
      this.sync()
    } catch {
      // The broker confirmed durable terminalization. Keep the exhausted decision
      // cached; the next market operation retries projection synchronization.
    }
    return {
      contractId: contract.id,
      outcome: 'exhausted',
      retryAt: request.at,
      attempt,
      remainingAttempts: 0,
    }
  }

  /** Expired leases are the deterministic failover point for another worker. */
  expiredLeases(at: number): readonly Contract[] {
    assertAt(at)
    const snapshot = this.sync()
    return [...this.records.values()]
      .map((record) => record.contract)
      .filter((contract) => isActiveMission(snapshot, contract.missionId)
        && contract.status === 'running'
        && contract.lease !== undefined
        && contract.lease.expiresAt <= at)
      .sort(compareContracts)
  }

  remainingDependencies(contractId: ContractId): number {
    this.sync()
    return this.requireRecord(contractId).remaining
  }

  attempts(contractId: ContractId): number {
    this.sync()
    this.requireRecord(contractId)
    return this.attemptCounts.get(contractId) ?? 0
  }

  private rebuild(snapshot: VafSnapshot): void {
    this.snapshot = snapshot
    this.records.clear()
    this.dependents.clear()
    this.readyIds.clear()
    this.readyGenerations.clear()
    this.readyHeaps.clear()
    this.attemptCounts.clear()
    this.claimEvents.clear()
    this.submitEvents.clear()
    this.missionStatuses.clear()

    const events = this.broker.eventsSince(0)
    for (const event of events) {
      if (event.payload.type === 'contract.claim') {
        const id = event.payload.contractId
        this.attemptCounts.set(id, (this.attemptCounts.get(id) ?? 0) + 1)
        this.claimEvents.set(event.commandId, { event, attempt: this.attemptCounts.get(id)! })
      } else if (event.payload.type === 'contract.submit') {
        this.submitEvents.set(event.commandId, event)
      } else if (event.payload.type === 'contract.reopen') {
        const id = event.payload.contractId
        this.attemptCounts.set(id, 0)
        this.terminalizations.delete(id)
      }
    }
    this.eventCursor = snapshot.eventCount

    const contracts = Object.values(snapshot.contracts).sort(compareContracts)
    for (const contract of contracts) {
      this.records.set(contract.id, { contract, remaining: 0 })
      this.missionStatuses.set(contract.missionId, snapshot.missions[contract.missionId]?.status ?? 'missing')
    }
    for (const contract of contracts) {
      for (const dependency of new Set(contract.dependsOn)) this.dependentsFor(dependency).add(contract.id)
      let remaining = 0
      for (const dependency of new Set(contract.dependsOn)) {
        if (!isSatisfied(this.records.get(dependency)?.contract)) remaining += 1
      }
      this.records.get(contract.id)!.remaining = remaining
    }
    for (const contract of contracts) this.refreshReady(contract.id)
  }

  private addRecord(contract: Contract): void {
    this.records.set(contract.id, { contract, remaining: 0 })
    let remaining = 0
    for (const dependency of new Set(contract.dependsOn)) {
      this.dependentsFor(dependency).add(contract.id)
      if (!isSatisfied(this.records.get(dependency)?.contract)) remaining += 1
    }
    this.records.get(contract.id)!.remaining = remaining
    if (isSatisfied(contract)) {
      const affected = new Set<ContractId>()
      this.satisfyDependents(contract.id, affected)
      for (const id of affected) this.refreshReady(id)
    }
  }

  private satisfyDependents(id: ContractId, affected: Set<ContractId>): void {
    for (const dependent of this.dependents.get(id) ?? []) {
      const record = this.records.get(dependent)
      if (record === undefined) continue
      if (record.remaining <= 0) throw new VafError('journal-corrupt', 'Dependency counter underflow')
      record.remaining -= 1
      affected.add(dependent)
    }
  }

  private unsatisfyDependents(id: ContractId, affected: Set<ContractId>): void {
    for (const dependent of this.dependents.get(id) ?? []) {
      const record = this.records.get(dependent)
      if (record === undefined) continue
      record.remaining += 1
      affected.add(dependent)
    }
  }

  private refreshReady(id: ContractId): void {
    const record = this.records.get(id)
    if (record === undefined) {
      this.readyIds.delete(id)
      return
    }
    const contract = record.contract
    const ready = record.remaining === 0
      && contract.status === 'open'
      && this.snapshot !== undefined
      && isActiveMission(this.snapshot, contract.missionId)
    if (!ready) {
      this.readyIds.delete(id)
      return
    }
    if (this.readyIds.has(id)) return
    this.readyIds.add(id)
    const generation = (this.readyGenerations.get(id) ?? 0) + 1
    this.readyGenerations.set(id, generation)
    let heap = this.readyHeaps.get(contract.missionId)
    if (heap === undefined) {
      heap = []
      this.readyHeaps.set(contract.missionId, heap)
    }
    heapPush(heap, { id: contract.id, deadlineAt: contract.deadlineAt, generation })
  }

  private cleanHeap(missionId: MissionId): void {
    const heap = this.readyHeaps.get(missionId)
    if (heap === undefined) return
    while (heap.length > 0) {
      const entry = heap[0]!
      if (this.isCurrentReadyEntry(entry)) return
      heapPop(heap)
    }
  }

  private isCurrentReadyEntry(entry: ReadyEntry): boolean {
    return this.readyIds.has(entry.id) && this.readyGenerations.get(entry.id) === entry.generation
  }

  private requireRecord(id: ContractId): MarketRecord {
    const record = this.records.get(id)
    if (record === undefined) throw new VafError('unknown-resource', 'Unknown contract')
    return record
  }

  private dependentsFor(id: ContractId): Set<ContractId> {
    let children = this.dependents.get(id)
    if (children === undefined) {
      children = new Set()
      this.dependents.set(id, children)
    }
    return children
  }
}

function commandIdFor(operation: string, resourceId: ContractId | MissionId, principal: PrincipalId, at: number, suffix?: string | number): CommandId {
  // Deterministic command ids let the journal absorb transport-level retries.
  return commandId(operation + ':' + resourceId + ':' + principal + ':' + at + (suffix === undefined ? '' : ':' + suffix))
}
