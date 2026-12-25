/**
 * Authoritative VAF admission broker.
 *
 * Every externally visible command passes through policy first, then budget,
 * evidence, and contract checks, and only then the append-only journal. The
 * broker is also the MarketBroker/TerminalizePort used by the pure scheduler.
 *
 * @module dsh-atn/vaf/runtime
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { Evidence, type EvidenceReadResult, type EvidenceSearchHit } from './evidence.ts'
import type { ArtifactStore } from './artifact-store.ts'
import { BudgetStore, budgetKey } from './budget.ts'
import { InMemoryJournal, canonicalJson, type Journal, type OutboxEntry } from './journal.ts'
import { artifactPublishProvenance } from './projection.ts'
import type { MarketBroker, TerminalizeRequest } from './market.ts'
import {
  estimateUsageCost,
  resolveUsageCost,
  type PriceBook,
  type UsageEstimate,
} from './price-book.ts'
import { evaluateCommand, evaluatePolicy } from './policy.ts'
import {
  VafError,
  artifactPublishLabels,
  usdToUnits,
  commandId,
  commandSchema,
  type ArtifactHash,
  type CommandId,
  type Contract,
  type ContractId,
  type MissionId,
  type ModelUsage,
  type PrincipalId,
  type VafCommand,
  type VafEvent,
  type VafSnapshot,
} from './protocol.ts'

export interface VafRuntimeOptions {
  readonly now?: () => number
  readonly priceBook?: PriceBook
  readonly budget?: BudgetStore
  /** Recovery input for a previously latched hard stop. */
  readonly budgetSerialized?: string
  readonly hardStopped?: boolean
  /** Persist non-journal budget state, including a newly latched hard stop. */
  readonly persistBudget?: (
    snapshot: { readonly serialized: string; readonly hardStopped: boolean },
  ) => void | Promise<void>
}

export interface ReserveEstimatedRequest {
  readonly id: CommandId
  readonly missionId: MissionId
  readonly contractId?: ContractId
  readonly provider: string
  readonly model: string
  readonly estimate: UsageEstimate
}

export interface ReserveEstimatedResult {
  readonly event: VafEvent
  readonly reservationId: string
  readonly key: string
  readonly estimateUsd: number
}

export interface SettleReservationRequest {
  readonly id: CommandId
  readonly reservationId: string
  readonly outcome: 'completed' | 'failed' | 'unknown'
  readonly provider?: string
  readonly model?: string
  readonly actualUsd?: number
  readonly usage?: ModelUsage
}

export interface VafBatchRequest {
  readonly command: VafCommand
  readonly actor: PrincipalId
}

type Rollback = () => void

interface UncertainCommand {
  readonly command: VafCommand
  readonly actor: PrincipalId
  readonly batchKey?: string
}

interface AdmissionContext {
  active: boolean
  parent?: AdmissionContext
}

interface ExclusiveContext {
  tail: Promise<void>
  admissionTail: Promise<void>
  closed: boolean
  active: boolean
  parent?: ExclusiveContext
  hasError: boolean
  error?: unknown
}

interface DisposalContext {
  active: boolean
  hasError: boolean
  error?: unknown
}

interface AdmissionResult<T> {
  readonly value: T
  readonly events: readonly VafEvent[]
}

interface DeliveryBarrier {
  readonly promise: Promise<void>
  readonly resolve: () => void
  readonly pending: Set<number>
}

interface EstimatedRequestRecord {
  readonly requestKey: string
  readonly command: VafCommand
}

function invalid(message: string): never {
  throw new VafError('invalid-request', message)
}

function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

function isCommittedUnknown(error: unknown): boolean {
  return error instanceof VafError && error.code === 'committed-unknown'
}

function sameCommandPayload(left: VafCommand, right: VafCommand): boolean {
  return left.type === right.type && canonicalJson({ ...left, at: 0 }) === canonicalJson({ ...right, at: 0 })
}

function canonicalBatchKey(requests: readonly VafBatchRequest[]): string {
  return canonicalJson(requests)
}

function parseBatchKey(batchKey: string): readonly VafBatchRequest[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(batchKey)
  } catch {
    invalid('Invalid serialized uncertain batch identity')
  }
  if (!Array.isArray(parsed) || parsed.length === 0) invalid('Invalid serialized uncertain batch identity')
  const requests = parsed.map((item) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) invalid('Invalid serialized uncertain batch identity')
    const value = item as Record<string, unknown>
    const command = commandSchema.safeParse(value.command)
    if (!command.success || typeof value.actor !== 'string') invalid('Invalid serialized uncertain batch identity')
    return { command: command.data, actor: value.actor as PrincipalId }
  })
  if (canonicalBatchKey(requests) !== batchKey) invalid('Invalid serialized uncertain batch identity')
  return requests
}

function committedReservationAmount(reservation: VafSnapshot['budget'][string]): number {
  if (reservation.state === 'released') return 0
  if (reservation.state === 'settled') return usdToUnits(reservation.settledUsd ?? reservation.usage?.amount ?? reservation.amount)
  return usdToUnits(reservation.amount)
}

function requireMission(snapshot: VafSnapshot, missionId: MissionId) {
  const mission = own(snapshot.missions, missionId)
  if (mission === undefined) throw new VafError('unknown-resource', 'Unknown mission')
  return mission
}

function requireContract(snapshot: VafSnapshot, missionId: MissionId, contractId: ContractId): Contract {
  const contract = own(snapshot.contracts, contractId)
  if (contract === undefined) throw new VafError('unknown-resource', 'Unknown contract')
  if (contract.missionId !== missionId) throw new VafError('invalid-transition', 'Contract belongs to another mission')
  return contract
}

function validateGraph(contracts: readonly { id: ContractId; dependsOn?: readonly ContractId[] }[]): void {
  const ids = new Set(contracts.map(contract => contract.id))
  if (ids.size !== contracts.length) invalid('Contract ids must be unique')
  const visiting = new Set<ContractId>()
  const visited = new Set<ContractId>()
  const byId = new Map(contracts.map(contract => [contract.id, contract]))
  const visit = (id: ContractId): void => {
    if (visiting.has(id)) invalid('Contract dependencies must be acyclic')
    if (visited.has(id)) return
    visiting.add(id)
    for (const dependency of byId.get(id)?.dependsOn ?? []) {
      if (!ids.has(dependency)) invalid('Contract dependency is outside the Mission')
      visit(dependency)
    }
    visiting.delete(id)
    visited.add(id)
  }
  for (const id of ids) visit(id)
}

function committedForContract(snapshot: VafSnapshot, contractId: ContractId): number {
  let total = 0
  for (const reservation of Object.values(snapshot.budget)) {
    if (reservation.contractId !== contractId || reservation.state === 'released') continue
    total += committedReservationAmount(reservation)
  }
  return total
}

/** Single admission point for policy, budget, evidence, and journal state. */
export class VafRuntime implements MarketBroker {
  private readonly now: () => number
  private readonly priceBook: PriceBook | undefined
  private budgetStore: BudgetStore
  private budgetFromJournal: boolean
  private budgetCommitUnknown = false
  private readonly uncertainCommands = new Map<string, UncertainCommand>()
  private readonly estimatedRequests = new Map<string, EstimatedRequestRecord>()
  private readonly persistBudget: VafRuntimeOptions['persistBudget']
  // tail tracks complete public mutations, including listener delivery. admissionTail
  // stops after an exclusive body and its admissions so prequeued external work can
  // outlive a listener without overlapping the section's authorization decisions.
  private tail: Promise<void> = Promise.resolve()
  private admissionTail: Promise<void> = Promise.resolve()
  private heldAdmissionTail: Promise<void> = Promise.resolve()
  private deliveryStartTail: Promise<void> = Promise.resolve()
  private pendingDeliveries = 0
  private deliveryBarrier: DeliveryBarrier | undefined
  private closed = false
  private closePromise: Promise<void> | undefined
  private nextAdmissionId = 0
  private readonly pendingAdmissions = new Set<number>()
  private readonly commitListeners = new Set<(event: VafEvent) => void | Promise<void>>()
  private readonly commitListenerContext = new AsyncLocalStorage<boolean>()
  private readonly admissionContext = new AsyncLocalStorage<AdmissionContext>()
  private readonly exclusiveContext = new AsyncLocalStorage<ExclusiveContext>()
  private readonly disposalContext = new AsyncLocalStorage<DisposalContext>()

  constructor(
    readonly journal: Journal,
    readonly artifacts: ArtifactStore,
    options: VafRuntimeOptions = {},
  ) {
    this.now = options.now ?? Date.now
    this.priceBook = options.priceBook
    this.budgetFromJournal = options.budget === undefined && options.budgetSerialized === undefined
    this.persistBudget = options.persistBudget
    this.budgetStore = options.budget ?? (options.budgetSerialized === undefined
      ? BudgetStore.fromSnapshot(this.journal.view(), { hardStopped: options.hardStopped })
      : BudgetStore.hydrate(options.budgetSerialized, { hardStopped: options.hardStopped }))
    if (options.budget !== undefined && options.hardStopped === true) this.budgetStore.latchHardStop()
    if (options.budgetSerialized !== undefined) {
      this.restoreUncertainCommands(options.budgetSerialized)
      this.restoreEstimatedRequests(options.budgetSerialized)
      this.budgetCommitUnknown = this.uncertainCommands.size > 0
    }
  }

  get budget(): BudgetStore {
    return this.budgetStore
  }

  view(): VafSnapshot {
    return this.journal.view()
  }

  snapshot(): VafSnapshot {
    return this.journal.snapshot()
  }

  eventsSince(cursor: number): readonly VafEvent[] {
    return this.journal.eventsSince(cursor)
  }

  events(): readonly VafEvent[] {
    return this.journal.events()
  }

  /** Expose committed-event delivery records for incremental consumers. */
  outbox(): readonly OutboxEntry[] {
    return this.journal.outbox()
  }

  outboxSince(cursor: number): readonly OutboxEntry[] {
    return this.journal.outboxSince(cursor)
  }

  /** Reuse a stable-id command's committed payload when only host time advanced. */
  reuseCommittedCommand<T extends VafCommand>(command: T, actor: PrincipalId): T {
    const event = this.journal.lookup(command.id)
    const uncertain = this.uncertainCommands.get(command.id)
    const prior = event?.payload ?? uncertain?.command
    const priorActor = event?.actor ?? uncertain?.actor
    if (prior !== undefined && priorActor === actor && sameCommandPayload(prior, command)) return prior as T
    return command
  }

  /** Recover the original atomic batch after a preview replayed one of its members. */
  uncertainBatchFor(commandIds: readonly CommandId[]): readonly VafBatchRequest[] | undefined {
    if (commandIds.length === 0) return undefined
    const ids = new Set(commandIds)
    for (const uncertain of this.uncertainCommands.values()) {
      if (uncertain.batchKey === undefined) continue
      const batch = parseBatchKey(uncertain.batchKey)
      if (batch.some(request => ids.has(request.command.id))) return batch
    }
    return undefined
  }

  /**
   * Observe committed events for mirrors and durable derived state.
   * Listeners are invoked in registration order; their completions may overlap.
   * They must not invoke or await queued runtime mutations such as commit,
   * publishArtifact, readArtifact, or searchArtifacts. Those calls reject immediately
   * from listener context; an escaping listener failure maps to committed-unknown.
   * A listener may await a mutation queued before the active delivery barrier began,
   * but must not await work arriving during that delivery or form cyclic awaits on
   * runtime work (for example A awaits B while B awaits A).
   */
  onCommit(listener: (event: VafEvent) => void | Promise<void>): () => void {
    this.commitListeners.add(listener)
    return () => { this.commitListeners.delete(listener) }
  }

  /**
   * Block external work and drain every mutation or exclusive section accepted
   * before close. Operation failures stay with their callers; close itself is
   * idempotent quiescence and does not reject. Reentrant close from an active
   * admission, active or draining exclusive section, or commit listener rejects
   * instead of waiting on itself.
   */
  close(): Promise<void> {
    if (this.commitListenerContext.getStore() === true) {
      return Promise.reject(new VafError('invalid-request', 'Commit listeners must not invoke or await VAF runtime close'))
    }
    let exclusive = this.exclusiveContext.getStore()
    while (exclusive !== undefined) {
      if (exclusive.active) {
        return Promise.reject(new VafError('invalid-request', 'Active exclusive sections must not invoke or await VAF runtime close'))
      }
      exclusive = exclusive.parent
    }
    let admission = this.admissionContext.getStore()
    while (admission !== undefined) {
      if (admission.active) {
        return Promise.reject(new VafError('invalid-request', 'Active VAF runtime admissions must not invoke or await VAF runtime close'))
      }
      admission = admission.parent
    }
    if (this.closePromise !== undefined) return this.closePromise
    this.closed = true
    this.closePromise = this.tail.then(() => undefined, () => undefined)
    return this.closePromise
  }

  /**
   * Run host-trusted adapter teardown that must settle retained reservations.
   * This scope is internal and is not model-reachable. External work stays
   * closed, while detached disposal failures are drained and surfaced.
   * @internal
   */
  async duringClose<T>(operation: () => T | Promise<T>): Promise<T> {
    if (this.commitListenerContext.getStore() === true) {
      throw new VafError('invalid-request', 'Commit listeners must not invoke VAF runtime disposal scopes')
    }
    if (!this.closed) throw new VafError('invalid-request', 'VAF runtime is not closed')
    const context: DisposalContext = { active: true, hasError: false }
    return this.disposalContext.run(context, async () => {
      let failed = false
      try {
        return await operation()
      } catch (error) {
        failed = true
        throw error
      } finally {
        context.active = false
        await this.tail
        if (!failed && context.hasError) throw context.error
      }
    })
  }

  private trackDisposalFailure<T>(promise: Promise<T>): void {
    const context = this.disposalContext.getStore()
    if (context === undefined) return
    void promise.catch(error => {
      if (context.hasError) return
      context.hasError = true
      context.error = error
    })
  }

  /** Policy-checked read-only observation without inventing a journal command. */
  observe(actor: PrincipalId, resource: string, missionId?: MissionId): VafSnapshot {
    const receipt = evaluatePolicy(this.journal.view(), {
      commandId: commandId('vaf:observe:' + actor + ':' + resource + ':' + this.hostTime()),
      principal: actor, action: 'observe', resource,
      labels: { confidentiality: 0, integrity: 0 },
      ...(missionId === undefined ? {} : { missionId }),
    }, this.hostTime())
    if (!receipt.allowed) throw new VafError(receipt.reasonCode ?? 'capability-missing', 'VAF observation denied by policy')
    const snapshot = this.journal.snapshot()
    if (missionId === undefined) return snapshot
    const mission = own(snapshot.missions, missionId)
    if (mission === undefined) throw new VafError('unknown-resource', 'Unknown observed mission')
    const contractIds = new Set(mission.contractIds)
    const artifactHashes = new Set(Object.entries(snapshot.provenance)
      .filter(([, edges]) => edges.some(edge => contractIds.has(edge.contractId)))
      .map(([hash]) => hash))
    return {
      principals: {},
      missions: { [missionId]: mission },
      contracts: Object.fromEntries(Object.entries(snapshot.contracts).filter(([, contract]) => contractIds.has(contract.id))),
      capabilities: {},
      artifacts: Object.fromEntries(Object.entries(snapshot.artifacts).filter(([hash]) => artifactHashes.has(hash))),
      attestations: Object.fromEntries(Object.entries(snapshot.attestations).filter(([, attestation]) => contractIds.has(attestation.contractId))),
      provenance: Object.fromEntries(Object.entries(snapshot.provenance)
        .filter(([hash]) => artifactHashes.has(hash))
        .map(([hash, edges]) => [hash, edges.filter(edge => contractIds.has(edge.contractId))])),
      budget: Object.fromEntries(Object.entries(snapshot.budget).filter(([, reservation]) => reservation.missionId === missionId)),
      revokedCapabilities: {},
      lastHash: null,
      eventCount: 0,
    }
  }

  /**
   * Run one service-level authorization/admission section against the same queue as direct mutations.
   * Internal lock order is service context.tail -> runtime.tail/admissionTail; callers must not invert it.
   * Nested mutations and exclusive sections resolve after admission; the top-level
   * result still drains their listener deliveries and surfaces delivery failures.
   * Any nested mutation rejection is section-fatal after drain, even if the operation caught it.
   * @internal
   */
  exclusive<T>(operation: () => Promise<T>): Promise<T> {
    if (this.commitListenerContext.getStore() === true) {
      return Promise.reject(new VafError('invalid-request', 'Commit listeners must not invoke or await queued VAF runtime mutations'))
    }
    if (this.closed && this.disposalContext.getStore()?.active !== true) {
      return Promise.reject(new VafError('invalid-request', 'VAF runtime is closed'))
    }
    const parent = this.exclusiveContext.getStore()
    if (parent !== undefined) {
      if (parent.closed) return Promise.reject(new VafError('invalid-request', 'VAF runtime exclusive section is closed'))
      return this.queueExclusive(parent, operation)
    }
    const context: ExclusiveContext = { tail: Promise.resolve(), admissionTail: Promise.resolve(), closed: false, active: true, hasError: false }
    const id = ++this.nextAdmissionId
    this.pendingAdmissions.add(id)
    const barrier = this.deliveryBarrier
    const start = barrier === undefined ? this.admissionTail : this.heldAdmissionTail
    const body = start.then(
      () => this.exclusiveContext.run(context, () => this.runExclusiveBody(context, operation)),
      () => this.exclusiveContext.run(context, () => this.runExclusiveBody(context, operation)),
    )
    const result = this.drainExclusive(context, body).finally(() => {
      context.active = false
      this.finishAdmission(id)
    })
    this.trackDisposalFailure(result)
    const settled = body.then(() => undefined, () => undefined)
    const tracked = this.tail.then(() => result, () => result)
    this.tail = tracked.then(() => undefined, () => undefined)
    this.admissionTail = settled
    this.heldAdmissionTail = settled
    return result
  }

  private queueExclusive<T>(parent: ExclusiveContext, operation: () => Promise<T>): Promise<T> {
    const context: ExclusiveContext = { tail: Promise.resolve(), admissionTail: Promise.resolve(), closed: false, active: true, parent, hasError: false }
    const id = ++this.nextAdmissionId
    this.pendingAdmissions.add(id)
    // Nested work belongs to the active authorization body. Only external
    // arrivals wait on the delivery barrier; waiting on parent.tail here would
    // recreate the listener -> external work -> exclusive body cycle.
    const body = parent.admissionTail.then(
      () => this.exclusiveContext.run(context, () => this.runExclusiveBody(context, operation)),
      () => this.exclusiveContext.run(context, () => this.runExclusiveBody(context, operation)),
    )
    const result = this.drainExclusive(context, body).finally(() => {
      context.active = false
      this.finishAdmission(id)
    })
    this.trackDisposalFailure(result)
    this.trackExclusiveRun(parent, result)
    parent.admissionTail = body.then(() => undefined, () => undefined)
    return body
  }

  private trackExclusiveRun<T>(context: ExclusiveContext, run: Promise<T>): Promise<T> {
    context.tail = context.tail.then(() => run, () => run).then(() => undefined, () => undefined)
    void run.catch(error => {
      if (context.hasError) return
      context.hasError = true
      context.error = error
    })
    return run
  }

  private async runExclusiveBody<T>(context: ExclusiveContext, operation: () => Promise<T>): Promise<T> {
    let failed = false
    try {
      return await operation()
    } catch (error) {
      failed = true
      throw error
    } finally {
      context.closed = true
      await context.admissionTail
      if (!failed && context.hasError) throw context.error
    }
  }

  private async drainExclusive<T>(context: ExclusiveContext, body: Promise<T>): Promise<T> {
    let failed = false
    try {
      return await body
    } catch (error) {
      failed = true
      throw error
    } finally {
      await context.tail
      if (!failed && context.hasError) throw context.error
    }
  }

  commit(command: VafCommand, actor: PrincipalId): Promise<VafEvent> {
    const captured = structuredClone(command)
    return this.enqueueAdmission(async () => {
      const event = await this.admit(captured, actor)
      return { value: event, events: [event] }
    })
  }

  /** Atomically admit ordered commands after validating them against a private preview. */
  admitBatch(requests: readonly VafBatchRequest[]): Promise<readonly VafEvent[]> {
    const captured = structuredClone(requests)
    return this.enqueueAdmission(async () => {
      const events = await this.admitBatchExclusive(captured)
      return { value: events, events }
    })
  }

  /** Durable Market terminalization; no scheduler-private state is invented. */
  failContract(request: TerminalizeRequest, actor: PrincipalId): Promise<void> {
    const command: Extract<VafCommand, { type: 'contract.fail' }> = {
      type: 'contract.fail',
      id: commandId('vaf:terminalize:' + request.missionId + ':' + request.contractId + ':' + request.at),
      at: request.at,
      missionId: request.missionId,
      contractId: request.contractId,
      reason: request.reason,
    }
    return this.enqueueAdmission(async () => {
      const event = await this.admit(command, actor)
      return { value: undefined, events: [event] }
    })
  }

  /** Store bytes only after policy and non-byte constraints have accepted them. */
  publishArtifact(
    command: Extract<VafCommand, { type: 'artifact.publish' }>,
    actor: PrincipalId,
    bytes: Uint8Array,
  ): Promise<VafEvent> {
    return this.enqueueAdmission(async () => {
      const parsed = commandSchema.safeParse(command)
      if (!parsed.success || parsed.data.type !== 'artifact.publish') invalid('Invalid artifact.publish command')
      if (!(bytes instanceof Uint8Array)) invalid('Artifact bytes must be a Uint8Array')
      const value = parsed.data
      const { hashArtifactBytes } = await import('./artifact-store.ts')
      if (hashArtifactBytes(bytes) !== value.artifactHash) invalid('Artifact bytes do not match their hash')
      const event = await this.admit(value, actor, async () => {
        await this.artifacts.put(value.artifactHash, bytes, {
          hash: value.artifactHash,
          labels: artifactPublishLabels(this.journal.view(), value),
          producer: actor,
          status: 'admitted',
        })
      })
      return { value: event, events: [event] }
    })
  }

  /** Reserve a planned model call from verified prices before any host dispatch. */
  reserveEstimated(request: ReserveEstimatedRequest, actor: PrincipalId): Promise<ReserveEstimatedResult> {
    const input = structuredClone(request)
    return this.enqueueAdmission(async () => {
      const requestKey = canonicalJson(input)
      const prior = this.estimatedRequests.get(input.id)
      let command: Extract<VafCommand, { type: 'budget.reserve' }>
      if (prior?.requestKey === requestKey && prior.command.type === 'budget.reserve') {
        command = prior.command
      } else if (prior !== undefined) {
        this.assertPolicyAllowed({
          type: 'budget.reserve',
          id: input.id,
          at: prior.command.at,
          missionId: input.missionId,
          ...(input.contractId === undefined ? {} : { contractId: input.contractId }),
          amount: prior.command.type === 'budget.reserve' ? prior.command.amount : 0,
        }, actor)
        throw new VafError('idempotency-conflict', 'CommandId was already used with different content')
      } else {
        const committed = this.journal.lookup(input.id)?.payload ?? this.uncertainCommands.get(input.id)?.command
        if (committed !== undefined) {
          this.assertPolicyAllowed({
            type: 'budget.reserve',
            id: input.id,
            at: committed.at,
            missionId: input.missionId,
            ...(input.contractId === undefined ? {} : { contractId: input.contractId }),
            amount: committed.type === 'budget.reserve' ? committed.amount : 0,
          }, actor)
          throw new VafError('idempotency-conflict', 'CommandId was already used with different content')
        }
        if (this.priceBook === undefined) throw new VafError('usage-unknown', 'No verified price book is configured')
        const estimateUsd = await estimateUsageCost(this.priceBook, input.provider, input.model, input.estimate)
        if (estimateUsd === undefined) throw new VafError('usage-unknown', 'Cannot price the planned model call')
        command = {
          type: 'budget.reserve',
          id: input.id,
          at: this.hostTime(),
          missionId: input.missionId,
          ...(input.contractId === undefined ? {} : { contractId: input.contractId }),
          amount: estimateUsd,
        }
      }
      const event = await this.admitEstimated(command, actor, requestKey)
      const reservationId = 'reservation-' + event.id
      const value = { event, reservationId, key: budgetKey(input.missionId, reservationId), estimateUsd: command.amount }
      return { value, events: [event] }
    })
  }

  /** Settle from provider usage; incomplete usage stays unknown and conservative. */
  settleReservation(request: SettleReservationRequest, actor: PrincipalId): Promise<VafEvent> {
    const input = structuredClone(request)
    return this.enqueueAdmission(async () => {
      const requestKey = canonicalJson(input)
      const prior = this.estimatedRequests.get(input.id)
      if (prior?.requestKey === requestKey && prior.command.type === 'budget.settle') {
        const event = await this.admit(prior.command, actor)
        return { value: event, events: [event] }
      }
      if (prior !== undefined) {
        this.assertPolicyAllowed({
          type: 'budget.settle',
          id: input.id,
          at: prior.command.at,
          reservationId: input.reservationId,
          outcome: input.outcome,
          ...(input.actualUsd === undefined ? {} : { actualUsd: input.actualUsd }),
          ...(input.usage === undefined ? {} : { usage: input.usage }),
        }, actor)
        throw new VafError('idempotency-conflict', 'CommandId was already used with different content')
      }

      const committed = this.journal.lookup(input.id)?.payload ?? this.uncertainCommands.get(input.id)?.command
      if (committed !== undefined) {
        this.assertPolicyAllowed({
          type: 'budget.settle',
          id: input.id,
          at: committed.at,
          reservationId: input.reservationId,
          outcome: input.outcome,
          ...(input.actualUsd === undefined ? {} : { actualUsd: input.actualUsd }),
          ...(input.usage === undefined ? {} : { usage: input.usage }),
        }, actor)
        throw new VafError('idempotency-conflict', 'CommandId was already used with different content')
      }
      const now = this.hostTime()
      let outcome = input.outcome
      let actualUsd = input.actualUsd ?? input.usage?.amount
      if (outcome !== 'unknown' && actualUsd === undefined && input.usage !== undefined && this.priceBook !== undefined) {
        const reservation = own(this.journal.view().budget, input.reservationId)
        if (reservation !== undefined) {
          actualUsd = await resolveUsageCost(this.priceBook, input.provider ?? '', input.model ?? '', input.usage)
        }
      }
      if (outcome !== 'unknown' && actualUsd === undefined) outcome = 'unknown'
      let command: Extract<VafCommand, { type: 'budget.settle' }> = {
        type: 'budget.settle',
        id: input.id,
        at: now,
        reservationId: input.reservationId,
        outcome,
        ...(actualUsd === undefined ? {} : { actualUsd }),
        ...(input.usage === undefined ? {} : { usage: input.usage }),
      }
      const event = await this.admitEstimated(command, actor, requestKey)
      return { value: event, events: [event] }
    })
  }

  /** Journal an authorized read, then return verified bytes and provenance. */
  readArtifact(
    command: Extract<VafCommand, { type: 'artifact.read' }>,
    actor: PrincipalId,
  ): Promise<EvidenceReadResult> {
    return this.enqueueAdmission(async () => {
      const parsed = commandSchema.safeParse(command)
      if (!parsed.success || parsed.data.type !== 'artifact.read') invalid('Invalid artifact.read command')
      const value = parsed.data
      const existing = this.journal.lookup(value.id)
      if (existing !== undefined && this.isExactRetry(existing, value, actor)) {
        const event = await this.admit(value, actor)
        const result = await this.evidenceAt(event).read(value, { principal: actor, labels: { confidentiality: 0, integrity: 0 } })
        return { value: result, events: [event] }
      }
      const now = this.hostTime()
      const receipt = evaluateCommand(this.journal.view(), value, actor, now)
      if (!receipt.allowed) throw new VafError(receipt.reasonCode ?? 'capability-missing', 'VAF command denied by policy', { action: value.type, resource: receipt.resource, principal: actor })
      if (existing !== undefined) throw new VafError('idempotency-conflict', 'CommandId was already used with different content')
      const result = await new Evidence(this.journal.view(), this.artifacts, now)
        .read(value, { principal: actor, labels: { confidentiality: 0, integrity: 0 } })
      const event = await this.admit(value, actor)
      return { value: result, events: [event] }
    })
  }

  /** Journal an authorized search and return bounded, provenance-safe hits. */
  searchArtifacts(
    command: Extract<VafCommand, { type: 'artifact.search' }>,
    actor: PrincipalId,
  ): Promise<readonly EvidenceSearchHit[]> {
    return this.enqueueAdmission(async () => {
      const parsed = commandSchema.safeParse(command)
      if (!parsed.success || parsed.data.type !== 'artifact.search') invalid('Invalid artifact.search command')
      const value = parsed.data
      const existing = this.journal.lookup(value.id)
      if (existing !== undefined && this.isExactRetry(existing, value, actor)) {
        const event = await this.admit(value, actor)
        const evidence = this.evidenceAt(event)
        const hits = await evidence.search(value, { principal: actor, labels: { confidentiality: 0, integrity: 0 } })
        return { value: hits, events: [event] }
      }
      const now = this.hostTime()
      const receipt = evaluateCommand(this.journal.view(), value, actor, now)
      if (!receipt.allowed) throw new VafError(receipt.reasonCode ?? 'capability-missing', 'VAF command denied by policy', { action: value.type, resource: receipt.resource, principal: actor })
      if (existing !== undefined) throw new VafError('idempotency-conflict', 'CommandId was already used with different content')
      const evidence = new Evidence(this.journal.view(), this.artifacts, now)
      const hits = await evidence.search(value, { principal: actor, labels: { confidentiality: 0, integrity: 0 } })
      const event = await this.admit(value, actor)
      return { value: hits, events: [event] }
    })
  }

  serializeBudget(): string {
    const serialized = this.budgetStore.serialize()
    const extra: Record<string, unknown> = {}
    if (this.uncertainCommands.size > 0) extra.uncertainCommands = [...this.uncertainCommands.values()]
    if (this.estimatedRequests.size > 0) extra.estimatedRequests = [...this.estimatedRequests.values()]
    return Object.keys(extra).length === 0 ? serialized : JSON.stringify({ ...JSON.parse(serialized), ...extra })
  }

  private restoreUncertainCommands(serialized: string, target = this.uncertainCommands): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(serialized)
    } catch {
      invalid('Invalid serialized budget ledger')
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return
    const record = parsed as Record<string, unknown>
    if (record.uncertainCommands === undefined) return
    if (!Array.isArray(record.uncertainCommands)) invalid('Invalid serialized uncertain commands')
    for (const item of record.uncertainCommands) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) invalid('Invalid serialized uncertain command')
      const value = item as Record<string, unknown>
      const command = commandSchema.safeParse(value.command)
      if (!command.success || typeof value.actor !== 'string') invalid('Invalid serialized uncertain command')
      let batchKey: string | undefined
      if (value.batchKey !== undefined) {
        if (typeof value.batchKey !== 'string') invalid('Invalid serialized uncertain batch identity')
        const batch = parseBatchKey(value.batchKey)
        const member = batch.find(request => request.command.id === command.data.id)
        if (member === undefined || member.actor !== value.actor || canonicalJson(member.command) !== canonicalJson(command.data)) {
          invalid('Serialized uncertain command does not belong to its batch')
        }
        batchKey = value.batchKey
      }
      target.set(command.data.id, {
        command: command.data,
        actor: value.actor as PrincipalId,
        ...(batchKey === undefined ? {} : { batchKey }),
      })
    }
  }

  private restoreEstimatedRequests(serialized: string, target = this.estimatedRequests): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(serialized)
    } catch {
      invalid('Invalid serialized budget ledger')
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return
    const record = parsed as Record<string, unknown>
    if (record.estimatedRequests === undefined) return
    if (!Array.isArray(record.estimatedRequests)) invalid('Invalid serialized estimated requests')
    for (const item of record.estimatedRequests) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) invalid('Invalid serialized estimated request')
      const value = item as Record<string, unknown>
      const command = commandSchema.safeParse(value.command)
      if (!command.success || typeof value.requestKey !== 'string') invalid('Invalid serialized estimated request')
      target.set(command.data.id, { requestKey: value.requestKey, command: command.data })
    }
  }

  /** Restore a persisted latch; callers must supply the serialized ledger. */
  restoreBudget(serialized: string): Promise<void> {
    return this.enqueue(async () => {
      // Prequeued recovery may run before listeners settle. A stale ledger must
      // not erase occupancy that an in-flight delivery can still mark unknown.
      if (this.uncertainCommands.size > 0 || ((this.budgetCommitUnknown || this.pendingDeliveries > 0) && serialized !== this.serializeBudget())) {
        throw new VafError('committed-unknown', 'Cannot replace budget while a journal outcome or committed-event delivery is uncertain')
      }
      const uncertain = new Map<string, UncertainCommand>()
      const estimated = new Map<string, EstimatedRequestRecord>()
      this.restoreUncertainCommands(serialized, uncertain)
      this.restoreEstimatedRequests(serialized, estimated)
      const hydrated = BudgetStore.hydrate(serialized, { hardStopped: this.budgetStore.hardStopped })
      this.budgetStore = hydrated
      this.budgetFromJournal = false
      this.uncertainCommands.clear()
      for (const [id, value] of uncertain) this.uncertainCommands.set(id, value)
      this.estimatedRequests.clear()
      for (const [id, value] of estimated) this.estimatedRequests.set(id, value)
      this.budgetCommitUnknown = uncertain.size > 0
    })
  }

  /** Rebuild from journal events while explicitly carrying a persisted latch. */
  replayBudget(options: { hardStopped?: boolean } = {}): Promise<void> {
    return this.enqueue(async () => {
      if (this.uncertainCommands.size > 0) throw new VafError('committed-unknown', 'Cannot replay budget while a journal outcome is uncertain')
      this.budgetStore.replay(this.journal.events(), { hardStopped: this.budgetStore.hardStopped || options.hardStopped === true })
      this.budgetFromJournal = true
      this.budgetCommitUnknown = false
    })
  }

  private hostTime(): number {
    const now = this.now()
    if (!Number.isInteger(now) || now < 0) invalid('Invalid host time')
    return now
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    return this.enqueueAdmission(async () => ({ value: await operation(), events: [] }))
  }

  private enqueueAdmission<T>(operation: () => Promise<AdmissionResult<T>>): Promise<T> {
    if (this.commitListenerContext.getStore() === true) {
      return Promise.reject(new VafError('invalid-request', 'Commit listeners must not invoke or await queued VAF runtime mutations'))
    }
    if (this.closed && this.disposalContext.getStore()?.active !== true) {
      return Promise.reject(new VafError('invalid-request', 'VAF runtime is closed'))
    }
    const context = this.exclusiveContext.getStore()
    if (context !== undefined) {
      if (context.closed) return Promise.reject(new VafError('invalid-request', 'VAF runtime exclusive section is closed'))
      const admitted = context.admissionTail.then(operation, operation)
      context.admissionTail = admitted.then(() => undefined, () => undefined)
      const run = admitted.then(async result => {
        await this.deliverOrdered(result.events)
        return result.value
      })
      this.trackDisposalFailure(run)
      this.trackExclusiveRun(context, run)
      const value = admitted.then(result => result.value)
      // The section observes delivery failures; also observe this separate
      // admission-facing promise when a caller detaches it without a catch.
      void value.catch(() => undefined)
      return value
    }

    const id = ++this.nextAdmissionId
    this.pendingAdmissions.add(id)
    const parentAdmission = this.admissionContext.getStore()
    const admission: AdmissionContext = { active: true, ...(parentAdmission === undefined ? {} : { parent: parentAdmission }) }
    const barrier = this.deliveryBarrier
    const admitted = (barrier === undefined ? this.admissionTail : this.heldAdmissionTail).then(
      () => this.admissionContext.run(admission, operation),
      () => this.admissionContext.run(admission, operation),
    )
    const settledAdmission = admitted.then(() => undefined, () => undefined)
    if (barrier === undefined) {
      this.admissionTail = settledAdmission
    } else {
      this.heldAdmissionTail = settledAdmission
      this.admissionTail = settledAdmission
    }

    const full = admitted.then(async (result) => {
      await this.deliverOrdered(result.events)
      return result.value
    })
    const result = full.finally(() => {
      admission.active = false
      this.finishAdmission(id)
    })
    this.trackDisposalFailure(result)
    const tracked = this.tail.then(() => result, () => result)
    this.tail = tracked.then(() => undefined, () => undefined)
    return result
  }

  private finishAdmission(id: number): void {
    this.pendingAdmissions.delete(id)
    const barrier = this.deliveryBarrier
    if (barrier === undefined || !barrier.pending.delete(id)) return
    if (barrier.pending.size !== 0) return
    this.deliveryBarrier = undefined
    barrier.resolve()
  }

  private beginDeliveryBarrier(): void {
    if (this.deliveryBarrier !== undefined) return
    // Snapshot the admissions that predate this delivery. They may proceed while
    // listeners run; later arrivals wait on heldAdmissionTail until this cohort drains.
    let resolve!: () => void
    const promise = new Promise<void>((done) => { resolve = done })
    const pending = new Set(this.pendingAdmissions)
    const barrier: DeliveryBarrier = { promise, resolve, pending }
    this.deliveryBarrier = barrier
    this.heldAdmissionTail = promise
    if (pending.size === 0) {
      this.deliveryBarrier = undefined
      barrier.resolve()
    }
  }

  private async admit(
    command: VafCommand,
    actor: PrincipalId,
    beforeJournal?: () => Promise<void>,
    recordAdmission?: () => void,
  ): Promise<VafEvent> {
    const parsed = commandSchema.safeParse(command)
    if (!parsed.success) invalid('Invalid VAF command')
    const value = parsed.data
    const now = this.hostTime()
    const snapshot = this.journal.view()
    const existing = this.journal.lookup(value.id)
    if (existing !== undefined && this.isExactRetry(existing, value, actor)) {
      // A prior attempt may have committed but failed while mirroring. Replaying
      // listeners is idempotent and lets the caller confirm the mirror caught up.
      const clearedUncertain = this.uncertainCommands.delete(value.id)
      if (beforeJournal !== undefined) {
        try {
          await beforeJournal()
        } catch (error) {
          throw new VafError('committed-unknown', 'VAF command committed but artifact restoration failed', {
            commandId: existing.commandId,
            eventId: existing.id,
            cause: error instanceof Error ? error.message : String(error),
          })
        }
      }
      recordAdmission?.()
      if (clearedUncertain) await this.persistBudgetState()
      return existing
    }
    const uncertain = this.uncertainCommands.get(value.id)
    if (uncertain !== undefined && uncertain.actor === actor && canonicalJson(uncertain.command) === canonicalJson(value)) {
      if (uncertain.batchKey !== undefined) throw new VafError('committed-unknown', 'Uncertain command belongs to an atomic batch; retry the whole batch')
      if (beforeJournal !== undefined) await beforeJournal()
      if (value.type === 'artifact.publish' && !(await this.hasBytes(value.artifactHash))) {
        throw new VafError('artifact-missing', 'Artifact bytes are missing')
      }
      recordAdmission?.()
      return this.commitUncertain(uncertain)
    }

    // New and conflicting commands remain policy-gated. Policy is pure, so a
    // denial cannot create a principal, capability, reservation, artifact, or event.
    this.assertPolicyAllowed(value, actor, snapshot, now)
    if (existing !== undefined || uncertain !== undefined) {
      throw new VafError('idempotency-conflict', 'CommandId was already used with different content')
    }
    if (this.uncertainCommands.size > 0) {
      throw new VafError('committed-unknown', 'New commands are blocked until the uncertain journal outcome is retried')
    }

    if (beforeJournal !== undefined) await this.validateConstraints(value, actor, snapshot, false)
    if (beforeJournal !== undefined) await beforeJournal()
    const rollback = await this.validateConstraints(value, actor, this.journal.view(), true)
    recordAdmission?.()
    let event: VafEvent
    try {
      event = await this.journal.append(value, actor)
    } catch (error) {
      if (isCommittedUnknown(error)) {
        this.budgetCommitUnknown = true
        if (this.journal.lookup(value.id) === undefined) this.uncertainCommands.set(value.id, { command: value, actor })
        if (value.type === 'mission.create') this.budgetStore.setMissionBudget(value.missionId, value.budget)
        if (this.uncertainCommands.size > 0) await this.persistBudgetState()
      } else {
        rollback?.()
      }
      throw error
    }
    if (value.type === 'mission.create') this.budgetStore.setMissionBudget(value.missionId, value.budget)
    return event
  }

  private async admitBatchExclusive(requests: readonly VafBatchRequest[]): Promise<readonly VafEvent[]> {
    if (!Array.isArray(requests)) invalid('Invalid VAF batch request list')
    if (requests.length === 0) return []
    const values = requests.map((request) => {
      if (request === null || typeof request !== 'object') invalid('Invalid VAF batch request')
      const parsed = commandSchema.safeParse(request.command)
      if (!parsed.success || typeof request.actor !== 'string') invalid('Invalid VAF batch request')
      return { command: parsed.data, actor: request.actor }
    })
    const batchKey = canonicalBatchKey(values)
    const uncertain = values.map(request => this.uncertainCommands.get(request.command.id))
    if (uncertain.some(pending => pending !== undefined)) {
      const exact = uncertain.every((pending, index) => {
        const request = values[index]!
        if (pending === undefined) {
          const existing = this.journal.lookup(request.command.id)
          return existing !== undefined && this.isExactRetry(existing, request.command, request.actor)
        }
        return pending.actor === request.actor && canonicalJson(pending.command) === canonicalJson(request.command)
          && (pending.batchKey === undefined || pending.batchKey === batchKey)
      })
      if (!exact) {
        const conflict = uncertain.some((pending, index) => {
          const request = values[index]!
          return pending !== undefined && (pending.actor !== request.actor || canonicalJson(pending.command) !== canonicalJson(request.command))
        })
        throw new VafError(conflict ? 'idempotency-conflict' : 'committed-unknown', 'Batch cannot mixed resolved and unresolved uncertain commands')
      }
      for (const request of values) {
        if (request.command.type === 'artifact.publish' && !(await this.hasBytes(request.command.artifactHash))) {
          throw new VafError('artifact-missing', 'Artifact bytes are missing')
        }
      }
      let events: readonly VafEvent[]
      try {
        events = await this.journal.appendBatch(values.map(request => request.command), values.map(request => request.actor))
      } catch (error) {
        if (isCommittedUnknown(error)) {
          for (const request of values) {
            if (this.journal.lookup(request.command.id) === undefined) this.uncertainCommands.set(request.command.id, { ...request, batchKey })
            else this.uncertainCommands.delete(request.command.id)
          }
          await this.persistBudgetState()
        }
        throw error
      }
      for (const request of values) this.uncertainCommands.delete(request.command.id)
      await this.persistBudgetState()
      return events
    }
    if (this.uncertainCommands.size > 0) {
      throw new VafError('committed-unknown', 'New batches are blocked until the uncertain journal outcome is retried')
    }
    const wasHardStopped = this.budgetStore.hardStopped
    const batchNow = this.hostTime()
    const staging = new VafRuntime(new InMemoryJournal(this.journal.events()), this.artifacts, {
      now: () => batchNow,
      priceBook: this.priceBook,
      budget: BudgetStore.hydrate(this.budgetStore.serialize()),
    })
    let events: readonly VafEvent[]
    try {
      for (const request of values) {
        await staging.commit(request.command, request.actor)
        if (request.command.type === 'mission.create') {
          staging.budget.setMissionBudget(request.command.missionId, request.command.budget)
        }
      }
      events = await this.journal.appendBatch(
        values.map(request => request.command),
        values.map(request => request.actor),
      )
      if (this.budgetFromJournal && !this.budgetCommitUnknown) {
        this.budgetStore.replay(this.journal.events(), { hardStopped: staging.budget.hardStopped })
      } else {
        this.budgetStore = staging.budget
      }
    } catch (error) {
      const committedUnknown = isCommittedUnknown(error)
      if (committedUnknown) {
        this.budgetCommitUnknown = true
        this.budgetStore = staging.budget
        for (const request of values) {
          if (this.journal.lookup(request.command.id) === undefined) this.uncertainCommands.set(request.command.id, { ...request, batchKey })
          else this.uncertainCommands.delete(request.command.id)
        }
        if (this.uncertainCommands.size > 0) await this.persistBudgetState()
      }
      if (!wasHardStopped && staging.budget.hardStopped) {
        if (!committedUnknown) this.budgetStore.replay(this.journal.events(), { hardStopped: true })
        await this.persistHardStop()
      }
      throw error
    }
    return events
  }

  private assertPolicyAllowed(
    command: VafCommand,
    actor: PrincipalId,
    snapshot: VafSnapshot = this.journal.view(),
    now: number = this.hostTime(),
  ): void {
    const receipt = evaluateCommand(snapshot, command, actor, now)
    if (!receipt.allowed) throw new VafError(receipt.reasonCode ?? 'capability-missing', 'VAF command denied by policy', { action: command.type, resource: receipt.resource, principal: actor })
  }

  private async admitEstimated(
    command: VafCommand,
    actor: PrincipalId,
    requestKey: string,
  ): Promise<VafEvent> {
    try {
      return await this.admit(command, actor, undefined, () => {
        this.estimatedRequests.set(command.id, { requestKey, command })
      })
    } catch (error) {
      const committed = this.journal.lookup(command.id)?.payload ?? this.uncertainCommands.get(command.id)?.command
      const recorded = this.estimatedRequests.get(command.id)
      if (recorded?.requestKey === requestKey && (committed === undefined || canonicalJson(committed) !== canonicalJson(command))) {
        this.estimatedRequests.delete(command.id)
      }
      throw error
    }
  }

  private isExactRetry(event: VafEvent, command: VafCommand, actor: PrincipalId): boolean {
    return event.actor === actor && canonicalJson(event.payload) === canonicalJson(command)
  }

  private async commitUncertain(uncertain: UncertainCommand): Promise<VafEvent> {
    let event: VafEvent
    try {
      event = await this.journal.append(uncertain.command, uncertain.actor)
    } catch (error) {
      if (isCommittedUnknown(error) && this.journal.lookup(uncertain.command.id) !== undefined) {
        this.uncertainCommands.delete(uncertain.command.id)
        await this.persistBudgetState()
      }
      throw error
    }
    this.uncertainCommands.delete(uncertain.command.id)
    if (uncertain.command.type === 'mission.create') {
      this.budgetStore.setMissionBudget(uncertain.command.missionId, uncertain.command.budget)
    }
    await this.persistBudgetState()
    return event
  }

  private async deliverOrdered(events: readonly VafEvent[]): Promise<void> {
    const deliveries = events.map(event => this.deliver(event))
    const outcomes = await Promise.allSettled(deliveries)
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') throw outcome.reason
    }
  }

  private deliver(event: VafEvent): Promise<void> {
    this.pendingDeliveries += 1
    const invoked = this.deliveryStartTail.then(() => {
      this.beginDeliveryBarrier()
      return this.invokeCommitListeners(event)
    })
    this.deliveryStartTail = invoked.then(() => undefined, () => undefined)
    return invoked.then(
      async (listeners) => {
        try {
          await this.awaitCommitListeners(listeners)
        } catch (error) {
          throw this.commitListenerFailure(event, error)
        }
      },
      (error) => { throw this.commitListenerFailure(event, error) },
    ).finally(() => { this.pendingDeliveries -= 1 })
  }

  private invokeCommitListeners(event: VafEvent): Promise<void>[] {
    const pending: Promise<void>[] = []
    for (const listener of this.commitListeners) {
      try {
        pending.push(Promise.resolve(this.commitListenerContext.run(true, () => listener(event))))
      } catch (error) {
        pending.push(Promise.reject(error))
      }
    }
    return pending
  }

  private async awaitCommitListeners(listeners: readonly Promise<void>[]): Promise<void> {
    const outcomes = await Promise.allSettled(listeners)
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') throw outcome.reason
    }
  }

  private commitListenerFailure(event: VafEvent, error: unknown): VafError {
    this.budgetCommitUnknown = true
    return new VafError('committed-unknown', 'VAF command committed but commit listener failed', {
      commandId: event.commandId,
      eventId: event.id,
      cause: error instanceof Error ? error.message : String(error),
    })
  }

  private evidenceAt(event: VafEvent): Evidence {
    const events = this.journal.events()
    const index = events.findIndex(candidate => candidate.id === event.id)
    if (index === -1) throw new VafError('journal-corrupt', 'Committed evidence event is missing from the journal')
    const snapshot = this.journal.replay(events.slice(0, index + 1))
    // Replay the historical policy state without a wall clock so later expiry
    // cannot rewrite the committed result. Closure authorization still runs.
    return new Evidence(snapshot, this.artifacts, 0)
  }

  private async validateConstraints(
    command: VafCommand,
    actor: PrincipalId,
    snapshot: VafSnapshot,
    checkBytes: boolean,
  ): Promise<Rollback | undefined> {
    if (this.budgetStore.hardStopped && new Set<VafCommand['type']>([
      'budget.reserve', 'agent.spawn', 'agent.wake', 'workflow.propose', 'workflow.approve',
    ]).has(command.type)) {
      throw new VafError('budget-hard-stop', 'Budget hard stop rejects new paid work')
    }

    if (command.type === 'mission.create') {
      if (command.budget > 30) invalid('Mission budget exceeds the global hard cap')
      validateGraph(command.contracts)
      const allocated = command.contracts.reduce((total, contract) => total + usdToUnits(contract.budget), 0)
      if (allocated > usdToUnits(command.budget)) throw new VafError('budget-exceeded', 'Contract budgets exceed the Mission budget')
      return undefined
    }

    if (command.type === 'contract.create') {
      const mission = requireMission(snapshot, command.missionId)
      const existing = Object.values(snapshot.contracts).filter(contract => contract.missionId === mission.id)
      validateGraph([...existing, command.contract])
      const allocated = existing.reduce((total, contract) => total + usdToUnits(contract.budget), usdToUnits(command.contract.budget))
      if (allocated > usdToUnits(mission.budget)) throw new VafError('budget-exceeded', 'Contract budgets exceed the Mission budget')
      return undefined
    }

    if (command.type === 'artifact.publish') {
      const mission = requireMission(snapshot, command.missionId)
      if (mission.status === 'paused' || mission.status === 'cancelled' || mission.status === 'failed' || mission.status === 'settled') {
        throw new VafError('invalid-transition', 'Mission is not active')
      }
      const contract = requireContract(snapshot, command.missionId, command.contractId)
      if (contract.status !== 'running' || contract.lease?.principal !== actor) {
        throw new VafError('invalid-transition', 'Actor is not the current Contract lease holder')
      }
      if (contract.lease.expiresAt <= Math.max(command.at, this.hostTime())) {
        throw new VafError('lease-expired', 'Contract lease has expired')
      }
      for (const input of command.inputs ?? []) {
        const closure = artifactPublishProvenance(snapshot, { ...command, inputs: [input] })
        for (const hash of closure) {
          const read = evaluateCommand(snapshot, {
            type: 'artifact.read', id: commandId(command.id + ':input:' + hash), at: command.at,
            missionId: command.missionId, artifactHash: hash,
          }, actor, this.hostTime())
          if (!read.allowed) throw new VafError(read.reasonCode ?? 'capability-missing', 'Artifact input read denied')
          if (!(await this.hasBytes(hash))) throw new VafError('artifact-missing', 'Artifact input bytes are missing')
        }
      }
      if (checkBytes && !(await this.hasBytes(command.artifactHash))) throw new VafError('artifact-missing', 'Artifact bytes are missing')
      return undefined
    }

    if (command.type === 'artifact.read') {
      if (own(snapshot.artifacts, command.artifactHash) === undefined) throw new VafError('artifact-missing', 'Artifact is missing')
      if (checkBytes && !(await this.hasBytes(command.artifactHash))) throw new VafError('artifact-missing', 'Artifact bytes are missing')
      return undefined
    }

    if (command.type === 'artifact.search') {
      requireMission(snapshot, command.missionId)
      if (command.query.trim().length === 0) invalid('Artifact search query must not be empty')
      return undefined
    }

    if (command.type === 'contract.claim') {
      const contract = requireContract(snapshot, command.missionId, command.contractId)
      if (contract.status === 'running') {
        const now = this.hostTime()
        if (contract.lease === undefined || contract.lease.expiresAt > now || contract.lease.expiresAt > command.at) {
          throw new VafError('already-claimed', 'Contract already leased')
        }
      } else if (contract.status !== 'open') {
        throw new VafError('invalid-transition', 'Contract is not open')
      }
      return undefined
    }

    if (command.type === 'contract.submit') {
      const contract = requireContract(snapshot, command.missionId, command.contractId)
      if (contract.status !== 'running' || contract.lease?.principal !== actor) {
        throw new VafError('invalid-transition', 'Actor is not the current lease holder')
      }
      if (contract.lease.expiresAt <= Math.max(command.at, this.hostTime())) {
        throw new VafError('lease-expired', 'Contract lease has expired')
      }
      const artifact = own(snapshot.artifacts, command.artifactHash)
      if (artifact === undefined) throw new VafError('artifact-missing', 'Submission artifact is missing')
      if (artifact.producer !== actor) throw new VafError('invalid-transition', 'Actor cannot submit another producer artifact')
      if (!(own(snapshot.provenance, command.artifactHash) ?? []).some(edge => edge.contractId === command.contractId)) {
        throw new VafError('invalid-transition', 'Artifact was not produced for this Contract')
      }
      if (checkBytes && !(await this.hasBytes(command.artifactHash))) throw new VafError('artifact-missing', 'Submission bytes are missing')
      return undefined
    }

    if (command.type === 'attestation.issue') {
      requireContract(snapshot, command.missionId, command.contractId)
      if (checkBytes && !(await this.hasBytes(command.artifactHash))) throw new VafError('artifact-missing', 'Attestation bytes are missing')
      return undefined
    }

    if (command.type === 'budget.reserve') {
      const mission = requireMission(snapshot, command.missionId)
      const contract = command.contractId === undefined ? undefined : requireContract(snapshot, mission.id, command.contractId)
      const projected = command.contractId === undefined ? 0 : committedForContract(snapshot, command.contractId)
      if (contract !== undefined && projected + usdToUnits(command.amount) > usdToUnits(contract.budget)) {
        throw new VafError('budget-exceeded', 'Reservation exceeds the Contract budget')
      }
      const reservationId = 'reservation-event-' + (snapshot.eventCount + 1)
      const key = budgetKey(mission.id, reservationId)
      const before = this.budgetStore.serialize()
      const wasHardStopped = this.budgetStore.hardStopped
      let reserved: boolean
      try {
        reserved = await this.budgetStore.reserve(key, command.amount)
      } catch (error) {
        await this.rollbackBudgetAfterFailure(before, wasHardStopped)
        throw error
      }
      if (!reserved) {
        const hardStopped = this.budgetStore.hardStopped
        await this.rollbackBudgetAfterFailure(before, wasHardStopped)
        throw new VafError(hardStopped ? 'budget-hard-stop' : 'budget-exceeded', 'Reservation exceeds the available budget')
      }
      return () => this.rollbackBudget(before, this.budgetStore.hardStopped)
    }

    if (command.type === 'budget.settle') {
      const reservation = own(snapshot.budget, command.reservationId)
      if (reservation === undefined) throw new VafError('unknown-resource', 'Unknown budget reservation')
      if (reservation.state === 'reserved' && reservation.contractId !== undefined) {
        const contract = requireContract(snapshot, reservation.missionId, reservation.contractId)
        const actualUsd = command.outcome === 'unknown' ? undefined : command.actualUsd ?? command.usage?.amount
        const nextAmount = actualUsd === undefined ? usdToUnits(reservation.amount) : usdToUnits(actualUsd)
        const projected = committedForContract(snapshot, contract.id) - committedReservationAmount(reservation) + nextAmount
        if (projected > usdToUnits(contract.budget)) throw new VafError('budget-exceeded', 'Settlement exceeds the Contract budget')
      }
      const key = budgetKey(reservation.missionId, reservation.id)
      const before = this.budgetStore.serialize()
      const wasHardStopped = this.budgetStore.hardStopped
      try {
        await this.budgetStore.settle(
          key,
          command.outcome === 'unknown' ? undefined : command.actualUsd ?? command.usage?.amount,
          command.outcome === 'unknown' && command.usage !== undefined
            ? { ...command.usage, amount: undefined }
            : command.usage ?? {},
          command.outcome,
        )
      } catch (error) {
        await this.rollbackBudgetAfterFailure(before, wasHardStopped)
        throw error
      }
      return () => this.rollbackBudget(before, this.budgetStore.hardStopped)
    }

    if ('missionId' in command) requireMission(snapshot, command.missionId)
    return undefined
  }

  private rollbackBudget(serialized: string, preserveHardStop: boolean): void {
    if (preserveHardStop) {
      if (this.budgetFromJournal) this.budgetStore.replay(this.journal.events(), { hardStopped: true })
      else this.budgetStore = BudgetStore.hydrate(serialized, { hardStopped: true })
    } else {
      this.budgetStore = BudgetStore.hydrate(serialized)
    }
  }

  private async rollbackBudgetAfterFailure(serialized: string, wasHardStopped: boolean): Promise<void> {
    const newlyHardStopped = !wasHardStopped && this.budgetStore.hardStopped
    this.rollbackBudget(serialized, this.budgetStore.hardStopped)
    if (newlyHardStopped) await this.persistHardStop()
  }

  private async persistBudgetState(): Promise<void> {
    if (this.persistBudget === undefined) return
    try {
      await this.persistBudget({ serialized: this.serializeBudget(), hardStopped: this.budgetStore.hardStopped })
    } catch (error) {
      throw new VafError('host-unavailable', 'Failed to persist VAF budget state', {
        cause: error instanceof Error ? error.message : String(error),
      })
    }
  }

  private async persistHardStop(): Promise<void> {
    if (this.persistBudget === undefined) return
    this.budgetStore.latchHardStop()
    await this.persistBudgetState()
  }

  private async hasBytes(hash: ArtifactHash): Promise<boolean> {
    const bytes = await this.artifacts.get(hash)
    return bytes !== undefined && this.artifacts.verify(hash, bytes)
  }
}
