/** Typed browser client for the eight owner-only VAF unary Remote endpoints. */
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionRpcResult } from '@deepseek-ai/dsh-client-connection/client'
import { z } from 'zod'
import {
  cursorSchema,
  missionFormSchema,
  proposalIdSchema,
  remoteMissionIdSchema,
  sessionIdSchema,
  vafEventSchema,
  vafSnapshotSchema,
  workflowViewSchema,
  type MissionInput,
  type VafEvent,
  type VafSnapshot,
  type VafWorkflowView,
} from './types.ts'

export const vafTransportInject = ['connection'] as const

/** Coded client failure preserving the Remote code and structured details. */
export class VafRemoteError extends Error {
  readonly code: string
  readonly details: object

  constructor(code: string, message: string, details: object) {
    super(message)
    this.name = 'VafRemoteError'
    this.code = code
    this.details = details
  }
}

/** Narrow RPC seam used by the browser client and its focused tests. */
export type VafRpcCall = (
  endpoint: string,
  args: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
) => Promise<ConnectionRpcResult<unknown>>

/** Exactly the eight unary methods exposed by the VAF Remote service. */
export interface VafClient {
  readonly snapshot: (sessionId: string, signal: AbortSignal) => Promise<VafSnapshot>
  readonly events: (sessionId: string, cursor: number, signal: AbortSignal) => Promise<readonly VafEvent[]>
  readonly pause: (sessionId: string, missionId: string, signal: AbortSignal) => Promise<null>
  readonly cancel: (sessionId: string, missionId: string, signal: AbortSignal) => Promise<null>
  readonly createMission: (sessionId: string, mission: MissionInput, signal: AbortSignal) => Promise<VafEvent>
  readonly retry: (sessionId: string, missionId: string, signal: AbortSignal) => Promise<null>
  readonly approve: (sessionId: string, missionId: string, proposalId: string, signal: AbortSignal) => Promise<VafEvent>
  readonly workflows: (sessionId: string, signal: AbortSignal) => Promise<readonly VafWorkflowView[]>
}

function issueMessages(issues: readonly z.core.$ZodIssue[]): string {
  return issues.map(issue => {
    const path = issue.path.length > 0 ? issue.path.join('.') : 'value'
    return path + ': ' + issue.message
  }).join('; ')
}

function parseArgument<T>(schema: z.ZodType<T>, value: unknown, endpoint: string): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    throw new VafRemoteError('invalid-request', 'Invalid VAF argument for ' + endpoint + ': ' + issueMessages(parsed.error.issues), {
      endpoint,
      issues: parsed.error.issues,
    })
  }
  return parsed.data
}

function parseResponse<T>(schema: z.ZodType<T>, value: unknown, endpoint: string): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    throw new VafRemoteError('invalid-response', 'Invalid VAF response from ' + endpoint + ': ' + issueMessages(parsed.error.issues), {
      endpoint,
      issues: parsed.error.issues,
    })
  }
  return parsed.data
}

/** Build the typed client over an RPC call without exposing a generic invocation method. */
export function createVafClientFromRpc(call: VafRpcCall): VafClient {
  async function invoke<T>(
    endpoint: string,
    args: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
    responseSchema: z.ZodType<T>,
  ): Promise<T> {
    signal.throwIfAborted()
    const result = await call(endpoint, args, signal)
    if (!result.ok) {
      throw new VafRemoteError(result.error.code, result.error.message, result.error.details)
    }
    signal.throwIfAborted()
    return parseResponse(responseSchema, result.value, endpoint)
  }

  return {
    async snapshot(sessionId, callSignal) {
      callSignal.throwIfAborted()
      const args = { sessionId: parseArgument(sessionIdSchema, sessionId, 'vaf/snapshot') }
      return invoke('vaf/snapshot', args, callSignal, vafSnapshotSchema)
    },
    async events(sessionId, cursor, callSignal) {
      callSignal.throwIfAborted()
      const args = {
        sessionId: parseArgument(sessionIdSchema, sessionId, 'vaf/events'),
        cursor: parseArgument(cursorSchema, cursor, 'vaf/events'),
      }
      return invoke('vaf/events', args, callSignal, z.array(vafEventSchema))
    },
    async pause(sessionId, missionId, callSignal) {
      callSignal.throwIfAborted()
      const args = {
        sessionId: parseArgument(sessionIdSchema, sessionId, 'vaf/pause'),
        missionId: parseArgument(remoteMissionIdSchema, missionId, 'vaf/pause'),
      }
      return invoke('vaf/pause', args, callSignal, z.null())
    },
    async cancel(sessionId, missionId, callSignal) {
      callSignal.throwIfAborted()
      const args = {
        sessionId: parseArgument(sessionIdSchema, sessionId, 'vaf/cancel'),
        missionId: parseArgument(remoteMissionIdSchema, missionId, 'vaf/cancel'),
      }
      return invoke('vaf/cancel', args, callSignal, z.null())
    },
    async createMission(sessionId, mission, callSignal) {
      callSignal.throwIfAborted()
      const args = {
        sessionId: parseArgument(sessionIdSchema, sessionId, 'vaf/create-mission'),
        mission: parseArgument(missionFormSchema, mission, 'vaf/create-mission'),
      }
      return invoke('vaf/create-mission', args, callSignal, vafEventSchema)
    },
    async retry(sessionId, missionId, callSignal) {
      callSignal.throwIfAborted()
      const args = {
        sessionId: parseArgument(sessionIdSchema, sessionId, 'vaf/retry'),
        missionId: parseArgument(remoteMissionIdSchema, missionId, 'vaf/retry'),
      }
      return invoke('vaf/retry', args, callSignal, z.null())
    },
    async approve(sessionId, missionId, proposalId, callSignal) {
      callSignal.throwIfAborted()
      const args = {
        sessionId: parseArgument(sessionIdSchema, sessionId, 'vaf/approve'),
        missionId: parseArgument(remoteMissionIdSchema, missionId, 'vaf/approve'),
        proposalId: parseArgument(proposalIdSchema, proposalId, 'vaf/approve'),
      }
      return invoke('vaf/approve', args, callSignal, vafEventSchema)
    },
    async workflows(sessionId, callSignal) {
      callSignal.throwIfAborted()
      const args = { sessionId: parseArgument(sessionIdSchema, sessionId, 'vaf/workflows') }
      return invoke('vaf/workflows', args, callSignal, z.array(workflowViewSchema))
    },
  }
}

interface VafConnection {
  readonly rpc: {
    readonly call: (
      channel: string,
      endpoint: string,
      payload: unknown,
      signal?: AbortSignal,
    ) => Promise<ConnectionRpcResult<unknown>>
  }
}

function isVafConnection(value: unknown): value is VafConnection {
  if (typeof value !== 'object' || value === null || !('rpc' in value)) return false
  const rpc = value.rpc
  return typeof rpc === 'object' && rpc !== null && 'call' in rpc && typeof rpc.call === 'function'
}

/** Capture the authenticated Connection before React callbacks own the client. */
export function createVafClient(ctx: Context): VafClient {
  const connection: unknown = ctx.get('connection')
  if (!isVafConnection(connection)) {
    throw new VafRemoteError('host-unavailable', 'VAF client requires the host Connection service', { service: 'connection' })
  }
  return createVafClientFromRpc((endpoint, args, signal) => connection.rpc.call('/api', endpoint, { args }, signal))
}
