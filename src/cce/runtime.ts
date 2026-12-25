/**
 * Unified CCE admission runtime. Policy and module decisions are pure; the
 * journal append is the single linearization point for accepted commands.
 *
 * @module dsh-atn/cce/runtime
 */
import { isDeepStrictEqual } from 'node:util'
import {
  CceError,
  commandSchema,
  type Capability,
  type CceCommand,
  type CceEvent,
  type CceSnapshot,
  type ContractId,
  type LabelSet,
  type PolicyReceipt,
  type Principal,
  type PrincipalId,
} from './protocol.ts'
import { InMemoryJournal, type Journal } from './journal.ts'
import { POLICY_VERSION, evaluateCommand, evaluatePolicy } from './policy.ts'
import { BudgetLedger } from './budget.ts'
import type { EvidenceStore } from './evidence.ts'
import { Market } from './market.ts'

export interface Admission {
  readonly accepted: true
  readonly event: CceEvent
  readonly receipt: PolicyReceipt
}

export interface BootstrapCommand {
  readonly command: CceCommand
  readonly actor: PrincipalId
}

export interface Broker {
  admit(command: CceCommand, actor: PrincipalId): Promise<Admission>
}

export interface CceRuntimeOptions {
  readonly now: () => number
}

type MissionCommand = Extract<CceCommand, { type: 'mission.create' }>
type ClaimCommand = Extract<CceCommand, { type: 'contract.claim' }>
type SubmitCommand = Extract<CceCommand, { type: 'contract.submit' }>
type PublishCommand = Extract<CceCommand, { type: 'artifact.publish' }>
type AttestCommand = Extract<CceCommand, { type: 'attestation.issue' }>
type ReserveCommand = Extract<CceCommand, { type: 'budget.reserve' }>
type SettleCommand = Extract<CceCommand, { type: 'budget.settle' }>

function invalidRequest(message = 'Invalid CCE request'): never {
  throw new CceError('invalid-request', message)
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Non-finite number in canonical JSON')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => item === undefined ? 'null' : canonicalJson(item)).join(',')}]`
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
  }
  throw new TypeError('Unsupported value in canonical JSON')
}

function commandResource(command: CceCommand): string {
  switch (command.type) {
    case 'principal.register':
      return command.principal.id
    case 'mission.create':
      return command.missionId
    case 'contract.claim':
    case 'contract.submit':
      return command.contractId
    case 'artifact.publish':
    case 'attestation.issue':
      return command.artifactHash
    case 'budget.reserve':
      return command.contractId ?? command.missionId
    case 'budget.settle':
      return command.reservationId
    case 'capability.issue':
      return command.capability.id
    case 'capability.revoke':
      return command.capabilityId
  }
}

function validateMissionDag(command: MissionCommand): void {
  const ids = command.contracts.map((contract) => contract.id)
  if (new Set(ids).size !== ids.length) invalidRequest('Contract ids must be unique')

  const byId = new Map(command.contracts.map((contract) => [contract.id, contract]))
  for (const contract of command.contracts) {
    for (const dependency of contract.dependsOn ?? []) {
      if (!byId.has(dependency)) invalidRequest('Contract dependency does not exist')
    }
  }

  const visiting = new Set<ContractId>()
  const visited = new Set<ContractId>()
  const visit = (id: ContractId): void => {
    if (visiting.has(id)) invalidRequest('Contract dependency graph must be acyclic')
    if (visited.has(id)) return
    visiting.add(id)
    const contract = byId.get(id)
    for (const dependency of contract?.dependsOn ?? []) visit(dependency)
    visiting.delete(id)
    visited.add(id)
  }
  for (const id of ids) visit(id)

  const total = command.contracts.reduce((sum, contract) => sum + contract.budget, 0)
  if (total > command.budget) throw new CceError('budget-exceeded', 'Contract budgets exceed mission budget')
}

export class CceRuntime implements Broker {
  private readonly receipts = new Map<string, PolicyReceipt>()

  constructor(
    private readonly journal: Journal,
    private readonly evidence: EvidenceStore,
    private readonly options: CceRuntimeOptions,
  ) {}

  private lookupExisting(command: CceCommand, actor: PrincipalId): CceEvent | undefined {
    const existing = this.journal.lookup(command.id)
    if (!existing) return undefined
    const normalized = { ...command, at: existing.at } as CceCommand
    if (existing.actor !== actor || canonicalJson(existing.payload) !== canonicalJson(normalized)) {
      throw new CceError('idempotency-conflict', 'CommandId was already used with different content')
    }
    return existing
  }

  private normalizeHostTime(command: CceCommand): { readonly command: CceCommand; readonly hostNow: number } {
    const hostNow = this.options.now()
    if (!Number.isInteger(hostNow) || hostNow < 0) invalidRequest('Invalid host time')
    return { command: { ...command, at: hostNow } as CceCommand, hostNow }
  }

  private normalize(command: CceCommand, actor: PrincipalId): {
    readonly command: CceCommand
    readonly hostNow: number
    readonly existing: CceEvent | undefined
  } {
    const parsed = commandSchema.safeParse(command)
    if (!parsed.success) invalidRequest('Invalid CCE command')
    const existing = this.lookupExisting(parsed.data, actor)
    if (existing) {
      const normalized = { ...parsed.data, at: existing.at } as CceCommand
      return { command: normalized, hostNow: existing.at, existing }
    }
    const normalized = this.normalizeHostTime(parsed.data)
    return { command: normalized.command, hostNow: normalized.hostNow, existing: undefined }
  }

  private replayReceipt(event: CceEvent): PolicyReceipt {
    return {
      id: `policy-${event.commandId}`,
      commandId: event.commandId,
      principal: event.actor,
      action: event.type,
      resource: commandResource(event.payload),
      allowed: true,
      reasonCode: null,
      policyVersion: POLICY_VERSION,
      epoch: event.actorEpoch,
      decidedAt: event.at,
    }
  }

  private lookupExistingPublish(command: PublishCommand, actor: PrincipalId): CceEvent | undefined {
    const existing = this.journal.lookup(command.id)
    if (existing === undefined) return undefined
    if (existing.actor !== actor || existing.payload.type !== 'artifact.publish') {
      throw new CceError('idempotency-conflict', 'CommandId was already used with different content')
    }
    const normalized = { ...command, at: existing.at, labels: existing.payload.labels }
    if (canonicalJson(existing.payload) !== canonicalJson(normalized)) {
      throw new CceError('idempotency-conflict', 'CommandId was already used with different content')
    }
    return existing
  }

  private admissionFor(event: CceEvent): Admission {
    const receipt = this.receipts.get(event.commandId) ?? this.replayReceipt(event)
    this.receipts.set(event.commandId, receipt)
    return { accepted: true, event, receipt }
  }

  private requirePolicy(snapshot: CceSnapshot, command: CceCommand, actor: PrincipalId, hostNow: number): PolicyReceipt {
    const receipt = evaluateCommand(snapshot, command, actor, hostNow)
    if (!receipt.allowed) {
      throw new CceError(receipt.reasonCode ?? 'invalid-request', 'Command denied by policy')
    }
    return receipt
  }

  private validateModule(snapshot: CceSnapshot, command: CceCommand, actor: PrincipalId, hostNow: number): void {
    switch (command.type) {
      case 'mission.create':
        validateMissionDag(command)
        return
      case 'contract.claim':
        new Market(snapshot).decideClaim(command, actor)
        return
      case 'contract.submit': {
        new Market(snapshot).decideSubmit(command, actor)
        if (!Object.hasOwn(snapshot.artifacts, command.artifactHash)) {
          throw new CceError('invalid-transition', 'Submitted Artifact is not eligible for this Contract')
        }
        return
      }
      case 'attestation.issue':
        this.evidence.validateAttestation(snapshot, command, actor, hostNow)
        return
      case 'budget.reserve': {
        if (command.contractId !== undefined) {
          const contract = Object.hasOwn(snapshot.contracts, command.contractId)
            ? snapshot.contracts[command.contractId]
            : undefined
          if (!contract) throw new CceError('unknown-resource', 'Unknown budget contract')
          if (contract.missionId !== command.missionId) {
            throw new CceError('invalid-transition', 'Budget contract belongs to another mission')
          }
        }
        const decision = new BudgetLedger(snapshot).decideReserve(command, actor)
        if (!decision.allowed) throw new CceError(decision.reasonCode ?? 'invalid-request', 'Command denied by budget policy')
        return
      }
      case 'budget.settle': {
        const decision = new BudgetLedger(snapshot).decideSettle(command, actor)
        if (!decision.allowed) throw new CceError(decision.reasonCode ?? 'invalid-request', 'Command denied by budget policy')
        return
      }
      default:
        return
    }
  }

  async admit(command: CceCommand, actor: PrincipalId): Promise<Admission> {
    const prepared = this.normalize(command, actor)
    if (prepared.existing) return this.admissionFor(prepared.existing)
    return this.journal.runExclusive(async () => {
      const raced = this.lookupExisting(prepared.command, actor)
      if (raced) return this.admissionFor(raced)
      const normalized = this.normalizeHostTime(prepared.command)
      return this.admitPrepared(normalized.command, normalized.hostNow, actor)
    })
  }

  /** Preflight host bootstrap and a business command under one journal lock. */
  async admitWithBootstrap(
    command: CceCommand,
    actor: PrincipalId,
    bootstrap: readonly BootstrapCommand[],
    beforeCommit?: () => void,
  ): Promise<Admission> {
    const prepared = this.normalize(command, actor)
    if (prepared.existing) return this.admissionFor(prepared.existing)
    return this.journal.runExclusive(async () => {
      const raced = this.lookupExisting(prepared.command, actor)
      if (raced) return this.admissionFor(raced)
      const normalized = this.normalizeHostTime(prepared.command)
      const { commands, runtime: preview } = await this.prepareBootstrap(bootstrap, normalized.hostNow)
      preview.validateOnly(normalized.command, normalized.hostNow, actor)

      let committedEventId: string | undefined
      try {
        for (const item of commands) {
          beforeCommit?.()
          const event = await this.journal.append(item.command, item.actor)
          committedEventId = event.id
        }
        return await this.admitPrepared(normalized.command, normalized.hostNow, actor, beforeCommit)
      } catch (error) {
        if (committedEventId === undefined) throw error
        throw this.asCommittedUnknown(error, committedEventId)
      }
    })
  }

  /** Preflight publish plus host bootstrap before any authorization or bytes persist. */
  async publishArtifactWithBootstrap(
    command: PublishCommand,
    actor: PrincipalId,
    bytes: Uint8Array,
    bootstrap: readonly BootstrapCommand[],
    beforeCommit?: () => void,
  ): Promise<Admission> {
    const parsed = commandSchema.safeParse(command)
    if (!parsed.success || parsed.data.type !== 'artifact.publish') invalidRequest('Invalid artifact publication command')
    const publishCommand = parsed.data as PublishCommand
    const first = this.lookupExistingPublish(publishCommand, actor)
    if (first !== undefined) return this.admissionFor(first)
    return this.journal.runExclusive(async () => {
      const raced = this.lookupExistingPublish(publishCommand, actor)
      if (raced !== undefined) return this.admissionFor(raced)
      const normalized = this.normalizeHostTime(publishCommand)
      const normalizedPublish = normalized.command as PublishCommand
      if (!this.evidence.verify(normalizedPublish.artifactHash, bytes)) {
        throw new CceError('invalid-request', 'Artifact hash does not match its content')
      }
      const { commands, runtime: preview } = await this.prepareBootstrap(bootstrap, normalized.hostNow)
      const derived = preview.preparePublish(normalizedPublish, normalized.hostNow, actor)
      const existing = this.lookupExisting(derived, actor)
      if (existing) return this.admissionFor(existing)
      preview.validatePublishPrepared(derived, normalized.hostNow, actor)

      let committedEventId: string | undefined
      try {
        for (const item of commands) {
          beforeCommit?.()
          const event = await this.journal.append(item.command, item.actor)
          committedEventId = event.id
        }
        return await this.publishArtifactPrepared(derived, normalized.hostNow, actor, bytes, beforeCommit)
      } catch (error) {
        if (committedEventId === undefined) throw error
        throw this.asCommittedUnknown(error, committedEventId)
      }
    })
  }

  private async prepareBootstrap(
    bootstrap: readonly BootstrapCommand[],
    hostNow: number,
  ): Promise<{ readonly commands: readonly BootstrapCommand[]; readonly runtime: CceRuntime }> {
    const journal = new InMemoryJournal(this.journal.events())
    const runtime = new CceRuntime(journal, this.evidence, { now: () => hostNow })
    const commands: BootstrapCommand[] = []

    for (const item of bootstrap) {
      const parsed = commandSchema.safeParse(item.command)
      if (!parsed.success) invalidRequest('Invalid CCE bootstrap command')
      const command = { ...parsed.data, at: hostNow } as CceCommand
      runtime.lookupExisting(command, item.actor)

      if (command.type === 'principal.register') {
        const existing = journal.view().principals[command.principal.id]
        if (existing !== undefined) {
          if (!isDeepStrictEqual(existing, command.principal)) {
            invalidRequest('Bootstrap principal conflicts with its registered Session principal')
          }
          continue
        }
        if (command.principal.id === item.actor
          && (command.principal.kind === 'human' || command.principal.kind === 'service')) {
          await journal.append(command, item.actor)
        } else {
          await runtime.admit(command, item.actor)
        }
      } else if (command.type === 'capability.issue') {
        const existing = journal.view().capabilities[command.capability.id]
        if (existing !== undefined) {
          if (!isDeepStrictEqual(existing, command.capability)) {
            invalidRequest('Bootstrap capability conflicts with its registered Session capability')
          }
          continue
        }
        await runtime.admit(command, item.actor)
      } else {
        invalidRequest('Unsupported CCE bootstrap command')
      }
      commands.push({ command, actor: item.actor })
    }
    return { commands, runtime }
  }

  private asCommittedUnknown(error: unknown, eventId: string): CceError {
    return new CceError('committed-unknown', 'CCE bootstrap committed but the business command could not be confirmed', {
      eventId,
      reason: error instanceof Error ? error.message : String(error),
    })
  }

  private validatePrepared(command: CceCommand, hostNow: number, actor: PrincipalId): PolicyReceipt {
    const snapshot = this.journal.view()
    const receipt = this.requirePolicy(snapshot, command, actor, hostNow)
    if (command.type === 'artifact.publish') invalidRequest('Artifact publication requires bytes')
    this.validateModule(snapshot, command, actor, hostNow)
    return receipt
  }

  private preparePublish(
    command: CceCommand,
    hostNow: number,
    actor: PrincipalId,
  ): PublishCommand {
    if (command.type !== 'artifact.publish') invalidRequest('Invalid artifact publication command')
    const parsed = commandSchema.safeParse(command)
    if (!parsed.success || parsed.data.type !== 'artifact.publish') invalidRequest('Invalid artifact publication command')
    const value = parsed.data
    const snapshot = this.journal.view()
    const contract = Object.hasOwn(snapshot.contracts, value.contractId)
      ? snapshot.contracts[value.contractId]
      : undefined
    if (!contract || contract.missionId !== value.missionId) {
      throw new CceError('unknown-resource', 'Artifact contract is not available in this mission')
    }

    const inputs = value.inputs ?? []
    for (const input of inputs) {
      this.requireArtifactRead(snapshot, value, input, actor, hostNow, value.labels)
    }
    let labels: LabelSet
    try {
      labels = this.evidence.deriveLabels(inputs, snapshot)
    } catch (error) {
      if (error instanceof CceError && error.code === 'unknown-resource') {
        throw new CceError('label-denied', 'Artifact input labels are unavailable')
      }
      throw error
    }
    return { ...value, labels }
  }

  private validatePublishPrepared(
    command: CceCommand,
    hostNow: number,
    actor: PrincipalId,
  ): PolicyReceipt {
    const derived = this.preparePublish(command, hostNow, actor)
    if (command.type !== 'artifact.publish'
      || command.labels.confidentiality !== derived.labels.confidentiality
      || command.labels.integrity !== derived.labels.integrity) {
      throw new CceError('label-denied', 'Artifact labels do not match input label join')
    }
    const snapshot = this.journal.view()
    const receipt = this.requirePolicy(snapshot, derived, actor, hostNow)
    for (const input of derived.inputs ?? []) {
      const metadata = Object.hasOwn(snapshot.artifacts, input)
      ? snapshot.artifacts[input]
      : undefined
      if (!metadata) throw new CceError('label-denied', 'Artifact input labels are unavailable')
      this.requireArtifactRead(snapshot, derived, input, actor, hostNow, metadata.labels)
    }
    return receipt
  }

  private validateOnly(command: CceCommand, hostNow: number, actor: PrincipalId): PolicyReceipt {
    return command.type === 'artifact.publish'
      ? this.validatePublishPrepared(command, hostNow, actor)
      : this.validatePrepared(command, hostNow, actor)
  }

  private async admitPrepared(
    command: CceCommand,
    hostNow: number,
    actor: PrincipalId,
    beforeCommit?: () => void,
  ): Promise<Admission> {
    const receipt = this.validatePrepared(command, hostNow, actor)
    beforeCommit?.()
    const event = await this.journal.append(command, actor)
    const firstReceipt = this.receipts.get(command.id) ?? receipt
    this.receipts.set(command.id, firstReceipt)
    return { accepted: true, event, receipt: firstReceipt }
  }

  async publishArtifact(command: PublishCommand, actor: PrincipalId, bytes: Uint8Array): Promise<Admission> {
    const prepared = this.normalize(command, actor)
    if (prepared.existing) return this.admissionFor(prepared.existing)
    return this.journal.runExclusive(async () => {
      const raced = this.lookupExisting(prepared.command, actor)
      if (raced) return this.admissionFor(raced)
      const normalized = this.normalizeHostTime(prepared.command)
      return this.publishArtifactPrepared(normalized.command, normalized.hostNow, actor, bytes)
    })
  }

  private requireArtifactRead(
    snapshot: CceSnapshot,
    command: CceCommand,
    input: string,
    actor: PrincipalId,
    hostNow: number,
    labels: LabelSet,
  ): void {
    const receipt = evaluatePolicy(snapshot, {
      commandId: command.id,
      principal: actor,
      action: 'artifact.read',
      resource: input,
      labels,
    }, hostNow)
    if (!receipt.allowed) throw new CceError(receipt.reasonCode ?? 'invalid-request', 'Artifact read denied by policy')
  }

  private async publishArtifactPrepared(
    command: CceCommand,
    hostNow: number,
    actor: PrincipalId,
    bytes: Uint8Array,
    beforeCommit?: () => void,
  ): Promise<Admission> {
    if (command.type !== 'artifact.publish') invalidRequest('Invalid artifact publication command')
    const receipt = this.validatePublishPrepared(command, hostNow, actor)
    beforeCommit?.()
    await this.evidence.put({
      hash: command.artifactHash,
      bytes,
      labels: command.labels,
      producer: actor,
    }, {
      artifactHash: command.artifactHash,
      inputArtifactHashes: command.inputs ?? [],
      contractId: command.contractId,
      producer: actor,
      at: command.at,
    })
    try {
      beforeCommit?.()
    } catch (error) {
      throw new CceError('committed-unknown', 'Artifact bytes were stored but publication was not committed', {
        commandId: command.id,
        artifactHash: command.artifactHash,
        reason: error instanceof Error ? error.message : String(error),
      })
    }
    const event = await this.journal.append(command, actor)
    const firstReceipt = this.receipts.get(command.id) ?? receipt
    this.receipts.set(command.id, firstReceipt)
    return { accepted: true, event, receipt: firstReceipt }
  }

  registerPrincipal(
    command: Extract<CceCommand, { type: 'principal.register' }>,
    actor: PrincipalId,
  ): Promise<Admission> {
    return this.admit(command, actor)
  }

  createMission(command: MissionCommand, actor: PrincipalId): Promise<Admission> {
    return this.admit(command, actor)
  }

  claim(command: ClaimCommand, actor: PrincipalId): Promise<Admission> {
    return this.admit(command, actor)
  }

  submit(command: SubmitCommand, actor: PrincipalId): Promise<Admission> {
    return this.admit(command, actor)
  }

  attest(command: AttestCommand, actor: PrincipalId): Promise<Admission> {
    return this.admit(command, actor)
  }

  reserve(command: ReserveCommand, actor: PrincipalId): Promise<Admission> {
    return this.admit(command, actor)
  }

  settle(command: SettleCommand, actor: PrincipalId): Promise<Admission> {
    return this.admit(command, actor)
  }

  restore(events: readonly CceEvent[]): void {
    this.journal.restore(events)
    this.receipts.clear()
  }

  snapshot(): CceSnapshot {
    return this.journal.snapshot()
  }

  /**
   * Read the current projection without copying it.
   *
   * The result is stable across later appends and must be treated as read-only;
   * use {@link CceRuntime.snapshot} when the caller may mutate it. This is the
   * O(1) read used by observation and status paths.
   */
  view(): CceSnapshot {
    return this.journal.view()
  }

  eventsSince(cursor: number): readonly CceEvent[] {
    if (!Number.isInteger(cursor) || cursor < 0) invalidRequest('Invalid event cursor')
    return this.journal.eventsSince(cursor)
  }
}
