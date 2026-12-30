/** Browser-safe VAF DTOs and JSON validation schemas. */
import { z } from 'zod'
import {
  eventSchema,
  snapshotSchema,
  type VafEvent,
  type VafSnapshot,
} from '../../vaf/protocol.ts'

export type {
  ArtifactMetadata,
  Attestation,
  BudgetReservation,
  Capability,
  Contract,
  LabelSet,
  Mission,
  ModelUsage,
  Principal,
  ProvenanceEdge,
  VafEvent,
  VafSnapshot,
} from '../../vaf/protocol.ts'

export { eventSchema as vafEventSchema, snapshotSchema as vafSnapshotSchema }

/** One static Contract supplied by the Mission form. */
export interface MissionContractInput {
  readonly id: string
  readonly description: string
  readonly dependsOn?: readonly string[]
  readonly budget: number
  readonly deadlineAt: number
}

/** Browser input for the owner-only create-mission Remote endpoint. */
export interface MissionInput {
  readonly missionId: string
  readonly objective: string
  readonly successCriteria: string
  readonly constraints: string
  readonly budget: number
  readonly deadlineAt: number
  readonly contracts: readonly MissionContractInput[]
}

/** Mission form values; the server remains authoritative for domain admission. */
export type MissionFormInput = MissionInput

/** One workflow approval row returned by the VAF Remote API. */
export interface VafWorkflowView {
  readonly missionId: string
  readonly proposalId: string
  readonly status: 'pending' | 'approved'
  readonly payload: Readonly<Record<string, unknown>>
}

export const sessionIdSchema = z.string().min(1).max(4096)
export const remoteMissionIdSchema = z.string().min(1).max(4096)
export const cursorSchema = z.number().int().nonnegative()
export const proposalIdSchema = z.string().min(1)

export const missionContractInputSchema = z.object({
  id: z.string().min(1),
  description: z.string(),
  dependsOn: z.array(z.string().min(1)).optional(),
  budget: z.number().nonnegative(),
  deadlineAt: z.number().int().nonnegative(),
}).strict()

/** The UI requires at least one static Contract; host validation still decides admission. */
export const missionFormSchema = z.object({
  missionId: z.string().min(1),
  objective: z.string(),
  successCriteria: z.string(),
  constraints: z.string(),
  budget: z.number().nonnegative(),
  deadlineAt: z.number().int().nonnegative(),
  contracts: z.array(missionContractInputSchema).min(1, 'At least one static Contract is required'),
}).strict() satisfies z.ZodType<MissionInput>

export const missionInputSchema = missionFormSchema

export const workflowViewSchema = z.object({
  missionId: z.string(),
  proposalId: z.string(),
  status: z.enum(['pending', 'approved']),
  payload: z.record(z.string(), z.unknown()),
}).strict() satisfies z.ZodType<VafWorkflowView>

export const vafWorkflowViewSchema = workflowViewSchema
