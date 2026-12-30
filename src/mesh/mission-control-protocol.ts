/** Shared JSON contract. The host still owns authorization and command semantics. */
import { z } from 'zod'

export const MESH_V2_PROJECTION_KEY = 'dsh-atn:mesh-v2'
export const MESH_V2_REMOTE_NAMESPACE = 'dsh-atn'
export const MESH_V2_REMOTE_RESOURCE = `${MESH_V2_REMOTE_NAMESPACE}/mesh-v2`
export const MESH_SIDEBAR_TAB_ID = 'dsh-atn:mesh'

const id = z.string().regex(/\S/)
const ids = z.array(id)
const text = z.string()
const count = z.int().nonnegative()
const flag = z.boolean()
const routeMode = z.enum(['solo', 'mesh'])
const workspaceMode = z.enum(['inherit', 'share', 'branch'])

export const meshMissionControlSnapshotSchema = z.strictObject({
  schemaVersion: z.literal('mesh-v2.1'),
  sessionId: id,
  presetId: id,
  authorized: flag,
  generatedAt: id,
  route: z.strictObject({
    mode: routeMode, reason: text, degreeCeiling: count, activeDegree: count, autoRouted: flag,
  }),
  capabilities: z.strictObject({
    tierA: z.strictObject({
      preStep: flag, modelStream: flag, preTool: flag, postTool: flag, batchAppend: flag,
      projections: flag, remoteControls: flag,
    }),
    tierB: z.strictObject({ wholeTurnAtomicRollback: z.literal(false), unsupported: z.array(text) }),
  }),
  roster: z.array(z.strictObject({
    actorId: id, role: text, state: z.enum(['spawning', 'working', 'waiting', 'paused', 'retired', 'failed']),
    model: text, effort: text, workspaceMode, worktreePath: text.optional(), tokensUsed: count,
    costUsd: z.number().nonnegative().nullable().optional(), lastActiveAt: text, activeTaskId: id.optional(),
  })),
  topology: z.strictObject({
    nodes: z.array(z.strictObject({ id, label: text, state: text, degree: count })),
    edges: z.array(z.strictObject({ from: id, to: id, weight: z.number(), active: flag })),
  }),
  tasks: z.array(z.strictObject({
    id, title: text, status: z.enum(['pending', 'claimed', 'in_progress', 'verifying', 'done', 'rejected', 'blocked']),
    revision: count, assigneeId: id.optional(), blockedBy: ids, evidenceIds: ids,
    verifierStatus: z.enum(['pending', 'passed', 'failed']).optional(), leaseExpiresAt: text.optional(),
  })),
  board: z.array(z.strictObject({
    id, channel: text, threadId: text.optional(), authorId: text, body: text, mentions: z.array(text),
    evidenceRefs: z.array(z.strictObject({ receiptId: id, verified: flag, summary: text.optional() })),
    createdAt: text, redacted: flag.optional(),
  })),
  workspaces: z.array(z.strictObject({
    workspaceId: id, actorId: id, mode: workspaceMode, path: text, branch: text.optional(),
    writeLeases: z.array(text), dirtyFiles: count,
    mergeState: z.enum(['clean', 'dirty', 'conflict', 'pending_review', 'merged', 'aborted']),
    conflictFiles: z.array(text),
  })),
  custody: z.strictObject({
    activeGuards: z.array(text), totalRefusals: count,
    recentRefusals: z.array(z.strictObject({ code: text, channel: text, actorId: text, at: text, detail: text })),
    pendingReceipts: count, ackedReceipts: count,
  }),
  budget: z.strictObject({
    tokensUsed: count, tokenCap: count, stepsUsed: count, stepCap: count,
    costMicroUsd: count.nullable(), costCapMicroUsd: count.nullable(), stopBarrierActive: flag,
  }),
  monitor: z.strictObject({
    health: z.enum(['healthy', 'degraded', 'stalled', 'deadlocked', 'budget_capped']),
    alerts: z.array(z.strictObject({
      id, kind: z.enum(['deadlock', 'stall', 'unacked_handoff', 'retry_storm', 'budget_burn']),
      severity: z.enum(['info', 'warn', 'critical']), message: text, suggestedAction: text.optional(), at: text,
    })),
  }),
})

export type MeshMissionControlSnapshot = z.infer<typeof meshMissionControlSnapshotSchema>

const target = z.string().trim().min(1).max(128)
export const meshMissionControlActionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('pause'), actorId: target }),
  z.strictObject({ type: z.literal('resume'), actorId: target }),
  z.strictObject({ type: z.literal('wake'), actorId: target }),
  z.strictObject({ type: z.literal('retire'), actorId: target }),
  z.strictObject({ type: z.literal('switchModel'), actorId: target, model: target,
    effort: z.string().pipe(z.enum(['low', 'medium', 'high', 'max'])), reason: id }),
  z.strictObject({ type: z.literal('postBoard'), channel: target, body: id.max(4096),
    mentions: z.array(target).max(8), evidenceIds: z.array(target).max(4) }),
  z.strictObject({ type: z.literal('approveMerge'), workspaceId: target }),
  z.strictObject({ type: z.literal('abortMerge'), workspaceId: target }),
  z.strictObject({ type: z.literal('overrideRoute'), mode: routeMode }),
  z.strictObject({ type: z.literal('stopAll') }),
])

export type MeshMissionControlInput = z.input<typeof meshMissionControlActionSchema>
export type MeshMissionControlAction = z.infer<typeof meshMissionControlActionSchema>

/** A session is a separate RPC argument. Reject even otherwise valid actions carrying extra keys. */
export function validateControlAction(value: unknown): value is MeshMissionControlAction {
  return meshMissionControlActionSchema.safeParse(value).success
}
