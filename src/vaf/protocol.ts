/**
 * VAF wire protocol and durable record schemas.
 *
 * @module dsh-atn/vaf/protocol
 */

import { z } from 'zod'

/** Compile-time brand carried by VAF identifiers. */
export type Brand<Name extends string, Value> = Value & { readonly __brand: Name }

export type PrincipalId = Brand<'PrincipalId', string>
export type MissionId = Brand<'MissionId', string>
export type ContractId = Brand<'ContractId', string>
export type ArtifactHash = Brand<'ArtifactHash', string>
export type CommandId = Brand<'CommandId', string>
export type EventId = Brand<'EventId', string>

export const principalId = (value: string): PrincipalId => value as PrincipalId
export const missionId = (value: string): MissionId => value as MissionId
export const contractId = (value: string): ContractId => value as ContractId
export const artifactHash = (value: string): ArtifactHash => value as ArtifactHash
export const commandId = (value: string): CommandId => value as CommandId
export const eventId = (value: string): EventId => value as EventId

export const principalKinds = ['human', 'agent', 'service'] as const
export const missionStatuses = [
  'draft',
  'planning',
  'executing',
  'verifying',
  'settled',
  'paused',
  'cancelled',
  'failed',
] as const
export const contractStatuses = [
  'open',
  'assigned',
  'running',
  'submitted',
  'accepted',
  'rejected',
  'settled',
] as const
export const capabilityStatuses = ['issued', 'active', 'expired', 'revoked'] as const
export const artifactStatuses = [
  'proposed',
  'admitted',
  'verified',
  'rejected',
  'superseded',
  'quarantined',
] as const
export const budgetStates = ['reserved', 'settled', 'released', 'unknown'] as const
export const actions = [
  'principal.register',
  'mission.create',
  'mission.pause',
  'mission.resume',
  'mission.cancel',
  'contract.create',
  'contract.claim',
  'contract.submit',
  'contract.fail',
  'contract.reopen',
  'artifact.publish',
  'artifact.read',
  'artifact.search',
  'attestation.issue',
  'budget.reserve',
  'budget.settle',
  'capability.issue',
  'capability.revoke',
  'agent.spawn',
  'agent.wake',
  'workflow.propose',
  'workflow.approve',
  'observe',
] as const

export type PrincipalKind = (typeof principalKinds)[number]
export type MissionStatus = (typeof missionStatuses)[number]
export type ContractStatus = (typeof contractStatuses)[number]
export type CapabilityStatus = (typeof capabilityStatuses)[number]
export type ArtifactStatus = (typeof artifactStatuses)[number]
export type BudgetState = (typeof budgetStates)[number]
export type Action = (typeof actions)[number]

export interface LabelSet {
  readonly confidentiality: number
  readonly integrity: number
}

export interface Principal {
  readonly id: PrincipalId
  readonly kind: PrincipalKind
  readonly displayName: string
  readonly epoch: number
}

export interface Mission {
  readonly id: MissionId
  readonly objective: string
  readonly successCriteria: string
  readonly constraints: string
  readonly budget: number
  readonly deadlineAt: number
  readonly status: MissionStatus
  readonly contractIds: readonly ContractId[]
  readonly createdAt: number
}

export interface Capability {
  readonly id: string
  readonly issuer: PrincipalId
  readonly principal: PrincipalId
  readonly action: Action
  readonly resource: string
  readonly labels: LabelSet
  readonly expiresAt: number
  readonly epoch: number
  readonly caveats: readonly string[]
  readonly parentId?: string
  readonly status?: CapabilityStatus
}

export interface Contract {
  readonly id: ContractId
  readonly missionId: MissionId
  readonly description: string
  readonly dependsOn: readonly ContractId[]
  readonly budget: number
  readonly deadlineAt: number
  readonly status: ContractStatus
  readonly lease?: {
    readonly principal: PrincipalId
    readonly expiresAt: number
  }
}

export interface ArtifactMetadata {
  readonly hash: ArtifactHash
  readonly labels: LabelSet
  readonly producer: PrincipalId
  readonly status?: ArtifactStatus
}

export interface Artifact extends ArtifactMetadata {
  readonly bytes: Uint8Array
}

export type ArtifactMeta = ArtifactMetadata

export interface ProvenanceEdge {
  readonly artifactHash: ArtifactHash
  readonly inputArtifactHashes: readonly ArtifactHash[]
  readonly contractId: ContractId
  readonly producer: PrincipalId
  readonly at: number
}

export interface Attestation {
  readonly id: string
  readonly artifactHash: ArtifactHash
  readonly contractId: ContractId
  readonly issuer: PrincipalId
  readonly verdict: 'accepted' | 'rejected'
  readonly labels: LabelSet
  readonly createdAt: number
  readonly expiresAt: number
}

export interface ModelUsage {
  readonly inputTokens?: number
  readonly outputTokens?: number
  readonly cacheReadTokens?: number
  readonly cacheWriteTokens?: number
  readonly amount?: number
}

export interface BudgetReservation {
  readonly id: string
  readonly missionId: MissionId
  readonly contractId?: ContractId
  readonly amount: number
  readonly state: BudgetState
  readonly usage?: ModelUsage
  readonly settledUsd?: number
  readonly outcome?: 'completed' | 'failed' | 'unknown'
  readonly createdAt: number
  readonly settledAt?: number
}

export type Budget = BudgetReservation

export interface BudgetView {
  readonly missionId: MissionId
  readonly total: number
  readonly reserved: number
  readonly settled: number
  readonly unknown: number
  readonly available: number
}

export interface ContractInput {
  readonly id: ContractId
  readonly description: string
  readonly dependsOn?: readonly ContractId[]
  readonly budget: number
  readonly deadlineAt: number
}

export type VafCommand =
  | {
      readonly type: 'principal.register'
      readonly id: CommandId
      readonly at: number
      readonly principal: Principal
    }
  | {
      readonly type: 'mission.create'
      readonly id: CommandId
      readonly at: number
      readonly missionId: MissionId
      readonly objective: string
      readonly successCriteria: string
      readonly constraints: string
      readonly budget: number
      readonly deadlineAt: number
      readonly contracts: readonly ContractInput[]
    }
  | {
      readonly type: 'mission.pause'
      readonly id: CommandId
      readonly at: number
      readonly missionId: MissionId
    }
  | {
      readonly type: 'mission.resume'
      readonly id: CommandId
      readonly at: number
      readonly missionId: MissionId
    }
  | {
      readonly type: 'mission.cancel'
      readonly id: CommandId
      readonly at: number
      readonly missionId: MissionId
    }
  | {
      readonly type: 'contract.create'
      readonly id: CommandId
      readonly at: number
      readonly missionId: MissionId
      readonly contract: ContractInput
    }
  | {
      readonly type: 'contract.claim'
      readonly id: CommandId
      readonly at: number
      readonly missionId: MissionId
      readonly contractId: ContractId
      readonly leaseMs: number
    }
  | {
      readonly type: 'contract.submit'
      readonly id: CommandId
      readonly at: number
      readonly missionId: MissionId
      readonly contractId: ContractId
      readonly artifactHash: ArtifactHash
    }
  | {
      readonly type: 'contract.fail'
      readonly id: CommandId
      readonly at: number
      readonly missionId: MissionId
      readonly contractId: ContractId
      readonly reason: string
    }
  | {
      readonly type: 'contract.reopen'
      readonly id: CommandId
      readonly at: number
      readonly missionId: MissionId
      readonly contractId: ContractId
    }
  | {
      readonly type: 'artifact.publish'
      readonly id: CommandId
      readonly at: number
      readonly missionId: MissionId
      readonly contractId: ContractId
      readonly artifactHash: ArtifactHash
      readonly labels: LabelSet
      readonly inputs?: readonly ArtifactHash[]
    }
  | {
      readonly type: 'artifact.read'
      readonly id: CommandId
      readonly at: number
      readonly missionId: MissionId
      readonly artifactHash: ArtifactHash
    }
  | {
      readonly type: 'artifact.search'
      readonly id: CommandId
      readonly at: number
      readonly missionId: MissionId
      readonly query: string
      readonly limit?: number
    }
  | {
      readonly type: 'attestation.issue'
      readonly id: CommandId
      readonly at: number
      readonly missionId: MissionId
      readonly contractId: ContractId
      readonly artifactHash: ArtifactHash
      readonly verdict: 'accepted' | 'rejected'
      readonly labels: LabelSet
      readonly expiresAt: number
    }
  | {
      readonly type: 'budget.reserve'
      readonly id: CommandId
      readonly at: number
      readonly missionId: MissionId
      readonly contractId?: ContractId
      readonly amount: number
    }
  | {
      readonly type: 'budget.settle'
      readonly id: CommandId
      readonly at: number
      readonly reservationId: string
      readonly outcome: 'completed' | 'failed' | 'unknown'
      readonly actualUsd?: number
      readonly usage?: ModelUsage
    }
  | {
      readonly type: 'capability.issue'
      readonly id: CommandId
      readonly at: number
      readonly capability: Capability
    }
  | {
      readonly type: 'capability.revoke'
      readonly id: CommandId
      readonly at: number
      readonly capabilityId: string
      readonly epoch: number
    }
  | {
      readonly type: 'agent.spawn'
      readonly id: CommandId
      readonly at: number
      readonly missionId: MissionId
      readonly payload: Readonly<Record<string, unknown>>
    }
  | {
      readonly type: 'agent.wake'
      readonly id: CommandId
      readonly at: number
      readonly missionId: MissionId
      readonly payload: Readonly<Record<string, unknown>>
    }
  | {
      readonly type: 'workflow.propose'
      readonly id: CommandId
      readonly at: number
      readonly missionId: MissionId
      readonly payload: Readonly<Record<string, unknown>>
    }
  | {
      readonly type: 'workflow.approve'
      readonly id: CommandId
      readonly at: number
      readonly missionId: MissionId
      readonly payload: Readonly<Record<string, unknown>>
    }

export type Command = VafCommand

export const commandTypes = [
  'principal.register',
  'mission.create',
  'mission.pause',
  'mission.resume',
  'mission.cancel',
  'contract.create',
  'contract.claim',
  'contract.submit',
  'contract.fail',
  'contract.reopen',
  'artifact.publish',
  'artifact.read',
  'artifact.search',
  'attestation.issue',
  'budget.reserve',
  'budget.settle',
  'capability.issue',
  'capability.revoke',
  'agent.spawn',
  'agent.wake',
  'workflow.propose',
  'workflow.approve',
] as const satisfies readonly VafCommand['type'][]

export interface VafEvent {
  readonly id: EventId
  readonly commandId: CommandId
  readonly type: VafCommand['type']
  readonly at: number
  readonly actor: PrincipalId
  readonly actorEpoch: number
  readonly payload: VafCommand
  readonly previousHash: ArtifactHash | null
  readonly hash: ArtifactHash
}

export type Event = VafEvent

export interface VafSnapshot {
  readonly principals: Readonly<Record<string, Principal>>
  readonly missions: Readonly<Record<string, Mission>>
  readonly contracts: Readonly<Record<string, Contract>>
  readonly capabilities: Readonly<Record<string, Capability>>
  readonly artifacts: Readonly<Record<string, ArtifactMetadata>>
  readonly attestations: Readonly<Record<string, Attestation>>
  readonly provenance: Readonly<Record<string, readonly ProvenanceEdge[]>>
  readonly budget: Readonly<Record<string, BudgetReservation>>
  readonly revokedCapabilities: Readonly<Record<string, number>>
  readonly lastHash: ArtifactHash | null
  readonly eventCount: number
}

export type Snapshot = VafSnapshot

const errorCodes = [
  'invalid-request',
  'not-live-principal',
  'capability-missing',
  'capability-expired',
  'capability-revoked',
  'label-denied',
  'epoch-stale',
  'budget-exceeded',
  'invalid-transition',
  'lease-expired',
  'already-claimed',
  'unknown-resource',
  'idempotency-conflict',
  'journal-corrupt',
  'usage-unknown',
  'committed-unknown',
  'artifact-missing',
  'host-unavailable',
  'benchmark-blocked',
  'budget-hard-stop',
  'evidence-not-owned',
] as const

export type VafErrorCode = (typeof errorCodes)[number]
export type ErrorCode = VafErrorCode

export class VafError extends Error {
  constructor(
    readonly code: VafErrorCode,
    message: string,
    readonly details?: Readonly<Record<string, unknown>>,
  ) {
    super(message)
    this.name = 'VafError'
  }
}

/** Convert USD to the ledger's integer micro-USD units, rounding up. */
export function usdToUnits(value: number, code: VafErrorCode = 'invalid-request'): number {
  if (!Number.isFinite(value) || value < 0) throw new VafError(code, 'Invalid USD amount')
  const units = Math.ceil(value * 1_000_000)
  if (!Number.isSafeInteger(units)) throw new VafError(code, 'USD amount exceeds safe accounting precision')
  return Object.is(units, -0) ? 0 : units
}

/** Convert integer micro-USD units back to a USD wire amount. */
export function unitsToUsd(units: number): number {
  return units / 1_000_000
}

export const principalIdSchema = z.custom<PrincipalId>((value) => typeof value === 'string')
export const missionIdSchema = z.custom<MissionId>((value) => typeof value === 'string')
export const contractIdSchema = z.custom<ContractId>((value) => typeof value === 'string')
export const artifactHashSchema = z.custom<ArtifactHash>((value) => (
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
))
export const commandIdSchema = z.custom<CommandId>((value) => typeof value === 'string')
export const eventIdSchema = z.custom<EventId>((value) => typeof value === 'string')
export const errorCodeSchema = z.enum(errorCodes)

const timestampSchema = z.number().int().nonnegative()
const epochSchema = z.number().int().nonnegative()
const amountSchema = z.number().nonnegative()
const tokenCountSchema = z.number().int().nonnegative()

export const labelSetSchema = z
  .object({
    confidentiality: z.number().int().nonnegative(),
    integrity: z.number().int().nonnegative(),
  })
  .strict()

export const principalSchema = z
  .object({
    id: principalIdSchema,
    kind: z.enum(principalKinds),
    displayName: z.string(),
    epoch: epochSchema,
  })
  .strict() satisfies z.ZodType<Principal>

export const missionSchema = z
  .object({
    id: missionIdSchema,
    objective: z.string(),
    successCriteria: z.string(),
    constraints: z.string(),
    budget: amountSchema,
    deadlineAt: timestampSchema,
    status: z.enum(missionStatuses),
    contractIds: z.array(contractIdSchema),
    createdAt: timestampSchema,
  })
  .strict() satisfies z.ZodType<Mission>

export const capabilitySchema = z
  .object({
    id: z.string(),
    issuer: principalIdSchema,
    principal: principalIdSchema,
    action: z.enum(actions),
    resource: z.string(),
    labels: labelSetSchema,
    expiresAt: timestampSchema,
    epoch: epochSchema,
    caveats: z.array(z.string()),
    parentId: z.string().optional(),
    status: z.enum(capabilityStatuses).optional(),
  })
  .strict() satisfies z.ZodType<Capability>

export const contractSchema = z
  .object({
    id: contractIdSchema,
    missionId: missionIdSchema,
    description: z.string(),
    dependsOn: z.array(contractIdSchema),
    budget: amountSchema,
    deadlineAt: timestampSchema,
    status: z.enum(contractStatuses),
    lease: z
      .object({
        principal: principalIdSchema,
        expiresAt: timestampSchema,
      })
      .strict()
      .optional(),
  })
  .strict() satisfies z.ZodType<Contract>

export const artifactMetadataSchema = z
  .object({
    hash: artifactHashSchema,
    labels: labelSetSchema,
    producer: principalIdSchema,
    status: z.enum(artifactStatuses).optional(),
  })
  .strict() satisfies z.ZodType<ArtifactMetadata>

export const artifactSchema = artifactMetadataSchema
  .extend({
    bytes: z.custom<Uint8Array>((value) => value instanceof Uint8Array),
  })
  .strict() satisfies z.ZodType<Artifact>

export const provenanceEdgeSchema = z
  .object({
    artifactHash: artifactHashSchema,
    inputArtifactHashes: z.array(artifactHashSchema),
    contractId: contractIdSchema,
    producer: principalIdSchema,
    at: timestampSchema,
  })
  .strict() satisfies z.ZodType<ProvenanceEdge>

export const attestationSchema = z
  .object({
    id: z.string(),
    artifactHash: artifactHashSchema,
    contractId: contractIdSchema,
    issuer: principalIdSchema,
    verdict: z.enum(['accepted', 'rejected']),
    labels: labelSetSchema,
    createdAt: timestampSchema,
    expiresAt: timestampSchema,
  })
  .strict() satisfies z.ZodType<Attestation>

export const modelUsageSchema = z
  .object({
    inputTokens: tokenCountSchema.optional(),
    outputTokens: tokenCountSchema.optional(),
    cacheReadTokens: tokenCountSchema.optional(),
    cacheWriteTokens: tokenCountSchema.optional(),
    amount: amountSchema.optional(),
  })
  .strict() satisfies z.ZodType<ModelUsage>

export const budgetReservationSchema = z
  .object({
    id: z.string(),
    missionId: missionIdSchema,
    contractId: contractIdSchema.optional(),
    amount: amountSchema,
    state: z.enum(budgetStates),
    usage: modelUsageSchema.optional(),
    settledUsd: amountSchema.optional(),
    outcome: z.enum(['completed', 'failed', 'unknown']).optional(),
    createdAt: timestampSchema,
    settledAt: timestampSchema.optional(),
  })
  .strict() satisfies z.ZodType<BudgetReservation>

export const budgetViewSchema = z
  .object({
    missionId: missionIdSchema,
    total: amountSchema,
    reserved: amountSchema,
    settled: amountSchema,
    unknown: amountSchema,
    available: z.number(),
  })
  .strict() satisfies z.ZodType<BudgetView>

const contractInputSchema = z
  .object({
    id: contractIdSchema,
    description: z.string(),
    dependsOn: z.array(contractIdSchema).optional(),
    budget: amountSchema,
    deadlineAt: timestampSchema,
  })
  .strict() satisfies z.ZodType<ContractInput>

const commandBase = {
  id: commandIdSchema,
  at: timestampSchema,
}

const opaquePayloadSchema = z.record(z.string(), z.json()).refine((payload) => {
  try {
    JSON.stringify(payload)
    return true
  } catch {
    return false
  }
}, { message: 'Payload must be JSON-serializable' })

export const commandSchema = z.discriminatedUnion('type', [
  z
    .object({
      ...commandBase,
      type: z.literal('principal.register'),
      principal: principalSchema,
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal('mission.create'),
      missionId: missionIdSchema,
      objective: z.string(),
      successCriteria: z.string(),
      constraints: z.string(),
      budget: amountSchema,
      deadlineAt: timestampSchema,
      contracts: z.array(contractInputSchema),
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal('mission.pause'),
      missionId: missionIdSchema,
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal('mission.resume'),
      missionId: missionIdSchema,
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal('mission.cancel'),
      missionId: missionIdSchema,
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal('contract.create'),
      missionId: missionIdSchema,
      contract: contractInputSchema,
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal('contract.claim'),
      missionId: missionIdSchema,
      contractId: contractIdSchema,
      leaseMs: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal('contract.submit'),
      missionId: missionIdSchema,
      contractId: contractIdSchema,
      artifactHash: artifactHashSchema,
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal('contract.fail'),
      missionId: missionIdSchema,
      contractId: contractIdSchema,
      reason: z.string().min(1),
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal('contract.reopen'),
      missionId: missionIdSchema,
      contractId: contractIdSchema,
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal('artifact.publish'),
      missionId: missionIdSchema,
      contractId: contractIdSchema,
      artifactHash: artifactHashSchema,
      labels: labelSetSchema,
      inputs: z.array(artifactHashSchema).optional(),
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal('artifact.read'),
      missionId: missionIdSchema,
      artifactHash: artifactHashSchema,
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal('artifact.search'),
      missionId: missionIdSchema,
      query: z.string(),
      limit: z.number().int().positive().optional(),
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal('attestation.issue'),
      missionId: missionIdSchema,
      contractId: contractIdSchema,
      artifactHash: artifactHashSchema,
      verdict: z.enum(['accepted', 'rejected']),
      labels: labelSetSchema,
      expiresAt: timestampSchema,
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal('budget.reserve'),
      missionId: missionIdSchema,
      contractId: contractIdSchema.optional(),
      amount: amountSchema,
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal('budget.settle'),
      reservationId: z.string(),
      outcome: z.enum(['completed', 'failed', 'unknown']),
      actualUsd: amountSchema.optional(),
      usage: modelUsageSchema.optional(),
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal('capability.issue'),
      capability: capabilitySchema,
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal('capability.revoke'),
      capabilityId: z.string(),
      epoch: epochSchema,
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal('agent.spawn'),
      missionId: missionIdSchema,
      payload: opaquePayloadSchema,
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal('agent.wake'),
      missionId: missionIdSchema,
      payload: opaquePayloadSchema,
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal('workflow.propose'),
      missionId: missionIdSchema,
      payload: opaquePayloadSchema,
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal('workflow.approve'),
      missionId: missionIdSchema,
      payload: opaquePayloadSchema,
    })
    .strict(),
]) satisfies z.ZodType<VafCommand>

export const eventSchema = z
  .object({
    id: eventIdSchema,
    commandId: commandIdSchema,
    type: z.enum(commandTypes),
    at: timestampSchema,
    actor: principalIdSchema,
    actorEpoch: epochSchema,
    payload: commandSchema,
    previousHash: artifactHashSchema.nullable(),
    hash: artifactHashSchema,
  })
  .strict()
  .superRefine((event, ctx) => {
    if (event.type !== event.payload.type) {
      ctx.addIssue({
        code: 'custom',
        path: ['type'],
        message: 'Event type must match its command payload',
      })
    }
    if (event.commandId !== event.payload.id) {
      ctx.addIssue({
        code: 'custom',
        path: ['commandId'],
        message: 'Event commandId must match its command payload',
      })
    }
    if (event.at !== event.payload.at) {
      ctx.addIssue({
        code: 'custom',
        path: ['at'],
        message: 'Event timestamp must match its command payload',
      })
    }
  }) satisfies z.ZodType<VafEvent>

export const snapshotSchema = z
  .object({
    principals: z.record(z.string(), principalSchema),
    missions: z.record(z.string(), missionSchema),
    contracts: z.record(z.string(), contractSchema),
    capabilities: z.record(z.string(), capabilitySchema),
    artifacts: z.record(z.string(), artifactMetadataSchema),
    attestations: z.record(z.string(), attestationSchema),
    provenance: z.record(z.string(), z.array(provenanceEdgeSchema)),
    budget: z.record(z.string(), budgetReservationSchema),
    revokedCapabilities: z.record(z.string(), epochSchema),
    lastHash: artifactHashSchema.nullable(),
    eventCount: z.number().int().nonnegative(),
  })
  .strict() satisfies z.ZodType<VafSnapshot>

/** Return the least upper bound of two labels in the product lattice. */
export function joinLabels(left: Readonly<LabelSet>, right: Readonly<LabelSet>): LabelSet {
  return {
    confidentiality: Math.max(left.confidentiality, right.confidentiality),
    integrity: Math.min(left.integrity, right.integrity),
  }
}

/**
 * Compute the least upper bound of an artifact's declared labels and every
 * declared input's admitted labels. Missing inputs fail closed; callers must
 * persist this closure rather than the potentially weaker declaration.
 */
export function artifactPublishLabels(
  snapshot: Pick<VafSnapshot, 'artifacts'>,
  command: Extract<VafCommand, { type: 'artifact.publish' }>,
): LabelSet {
  let labels = { ...command.labels }
  for (const inputHash of command.inputs ?? []) {
    const input = Object.hasOwn(snapshot.artifacts, inputHash) ? snapshot.artifacts[inputHash] : undefined
    if (input === undefined) throw new VafError('label-denied', 'Artifact input is missing')
    labels = joinLabels(labels, input.labels)
  }
  return labels
}

/** True when the destination is at least as confidential and no more trustworthy than the source. */
export function canFlow(source: Readonly<LabelSet>, destination: Readonly<LabelSet>): boolean {
  return source.confidentiality <= destination.confidentiality
    && source.integrity >= destination.integrity
}

/** Create an empty snapshot with fresh record maps. */
export function emptySnapshot(): VafSnapshot {
  return {
    principals: {},
    missions: {},
    contracts: {},
    capabilities: {},
    artifacts: {},
    attestations: {},
    provenance: {},
    budget: {},
    revokedCapabilities: {},
    lastHash: null,
    eventCount: 0,
  }
}
