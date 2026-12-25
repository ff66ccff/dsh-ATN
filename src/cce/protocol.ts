/**
 * CCE wire protocol and durable record schemas.
 *
 * @module dsh-atn/cce/protocol
 */
import { z } from 'zod'

/** Compile-time brand carried by CCE identifiers. */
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

const principalKinds = ['human', 'agent', 'service'] as const
const missionStatuses = ['draft', 'open', 'executing', 'verifying', 'settled', 'failed', 'cancelled'] as const
const contractStatuses = ['open', 'leased', 'submitted', 'accepted', 'rejected', 'settled'] as const
const actions = [
  'principal.register',
  'mission.create',
  'contract.claim',
  'contract.submit',
  'artifact.read',
  'artifact.publish',
  'attestation.issue',
  'budget.reserve',
  'budget.settle',
  'capability.issue',
  'capability.revoke',
  'observe',
] as const

export type PrincipalKind = (typeof principalKinds)[number]
export type MissionStatus = (typeof missionStatuses)[number]
export type ContractStatus = (typeof contractStatuses)[number]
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
}

export interface Contract {
  readonly id: ContractId
  readonly missionId: MissionId
  readonly description: string
  readonly dependsOn: readonly ContractId[]
  readonly budget: number
  readonly deadlineAt: number
  readonly status: ContractStatus
  readonly submittedArtifactHash?: ArtifactHash
  readonly lease?: {
    readonly principal: PrincipalId
    readonly expiresAt: number
  }
}

export interface Artifact {
  readonly hash: ArtifactHash
  readonly bytes: Uint8Array
  readonly labels: LabelSet
  readonly producer: PrincipalId
}

export type ArtifactMetadata = Omit<Artifact, 'bytes'>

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
  readonly state: 'reserved' | 'settled' | 'released' | 'unknown'
  readonly usage?: ModelUsage
  readonly createdAt: number
  readonly settledAt?: number
}

export interface ContractInput {
  readonly id: ContractId
  readonly description: string
  readonly dependsOn?: readonly ContractId[]
  readonly budget: number
  readonly deadlineAt: number
}

export type CceCommand =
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

export interface CceEvent {
  readonly id: EventId
  readonly commandId: CommandId
  readonly type: CceCommand['type']
  readonly at: number
  readonly actor: PrincipalId
  readonly actorEpoch: number
  readonly payload: CceCommand
  readonly previousHash: ArtifactHash | null
  readonly hash: ArtifactHash
}

export interface PolicyReceipt {
  readonly id: string
  readonly commandId: CommandId
  readonly principal: PrincipalId
  readonly action: Action
  readonly resource: string
  readonly allowed: boolean
  readonly reasonCode: CceErrorCode | null
  readonly policyVersion: string
  readonly epoch: number
  readonly decidedAt: number
}

export interface CceSnapshot {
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
] as const

export type CceErrorCode = (typeof errorCodes)[number]

export class CceError extends Error {
  constructor(
    readonly code: CceErrorCode,
    message: string,
    readonly details?: Readonly<Record<string, unknown>>,
  ) {
    super(message)
    this.name = 'CceError'
  }
}

const principalIdSchema = z.custom<PrincipalId>((value) => typeof value === 'string')
const missionIdSchema = z.custom<MissionId>((value) => typeof value === 'string')
const contractIdSchema = z.custom<ContractId>((value) => typeof value === 'string')
const artifactHashSchema = z.custom<ArtifactHash>((value) => typeof value === 'string')
const commandIdSchema = z.custom<CommandId>((value) => typeof value === 'string')
const eventIdSchema = z.custom<EventId>((value) => typeof value === 'string')
const timestampSchema = z.number().int().nonnegative()
const epochSchema = z.number().int().nonnegative()
const amountSchema = z.number().nonnegative()
const tokenCountSchema = z.number().int().nonnegative()
const commandTypes = [
  'principal.register',
  'mission.create',
  'contract.claim',
  'contract.submit',
  'artifact.publish',
  'attestation.issue',
  'budget.reserve',
  'budget.settle',
  'capability.issue',
  'capability.revoke',
] as const satisfies readonly CceCommand['type'][]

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
    submittedArtifactHash: artifactHashSchema.optional(),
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
  })
  .strict() satisfies z.ZodType<ArtifactMetadata>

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

const modelUsageSchema = z
  .object({
    inputTokens: tokenCountSchema.optional(),
    outputTokens: tokenCountSchema.optional(),
    cacheReadTokens: tokenCountSchema.optional(),
    cacheWriteTokens: tokenCountSchema.optional(),
    amount: amountSchema.optional(),
  })
  .strict()

export const budgetReservationSchema = z
  .object({
    id: z.string(),
    missionId: missionIdSchema,
    contractId: contractIdSchema.optional(),
    amount: amountSchema,
    state: z.enum(['reserved', 'settled', 'released', 'unknown']),
    usage: modelUsageSchema.optional(),
    createdAt: timestampSchema,
    settledAt: timestampSchema.optional(),
  })
  .strict() satisfies z.ZodType<BudgetReservation>

const contractInputSchema = z
  .object({
    id: contractIdSchema,
    description: z.string(),
    dependsOn: z.array(contractIdSchema).optional(),
    budget: amountSchema,
    deadlineAt: timestampSchema,
  })
  .strict()

const commandBase = {
  id: commandIdSchema,
  at: timestampSchema,
}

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
]) satisfies z.ZodType<CceCommand>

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
  .strict() satisfies z.ZodType<CceEvent>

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
  .strict() satisfies z.ZodType<CceSnapshot>

/** Return the least upper bound of two labels in the product lattice. */
export function joinLabels(left: Readonly<LabelSet>, right: Readonly<LabelSet>): LabelSet {
  return {
    confidentiality: Math.max(left.confidentiality, right.confidentiality),
    integrity: Math.min(left.integrity, right.integrity),
  }
}

/** True when the destination is at least as confidential and no more trustworthy than the source. */
export function canFlow(source: Readonly<LabelSet>, destination: Readonly<LabelSet>): boolean {
  return source.confidentiality <= destination.confidentiality
    && source.integrity >= destination.integrity
}

/** Create an empty snapshot with fresh record maps. */
export function emptySnapshot(): CceSnapshot {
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
