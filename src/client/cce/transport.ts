/** Authenticated CCE snapshot reader over the shared Web/Desktop Gateway carrier. */
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import { eventSchema, snapshotSchema, type CceEvent, type CceSnapshot } from '../../cce/protocol.ts'

/** Capture the owning connection before callbacks run on React's event stack. */
export function createCceSnapshotReader(ctx: Context): (sessionId: string, signal: AbortSignal) => Promise<CceSnapshot | undefined> {
  const connection = ctx.get('connection') as ConnectionHandle
  return async (sessionId, signal) => {
    signal.throwIfAborted()
    const result = await connection.rpc.call('/api', 'cce/snapshot', { args: { sessionId } }, signal)
    signal.throwIfAborted()
    if (!result.ok) {
      throw Object.assign(new Error(result.error.message), { code: result.error.code, details: result.error.details })
    }
    return result.value === undefined ? undefined : snapshotSchema.parse(result.value)
  }
}

export type CceEventReader = (sessionId: string, cursor: number, signal: AbortSignal) => Promise<readonly CceEvent[]>

/** Read owner-authorized events after the zero-based snapshot cursor. */
export function createCceEventReader(ctx: Context): CceEventReader {
  const connection = ctx.get('connection') as ConnectionHandle
  return async (sessionId, cursor, signal) => {
    signal.throwIfAborted()
    const result = await connection.rpc.call('/api', 'cce/events', { args: { sessionId, cursor } }, signal)
    signal.throwIfAborted()
    if (!result.ok) {
      throw Object.assign(new Error(result.error.message), { code: result.error.code, details: result.error.details })
    }
    return eventSchema.array().parse(result.value)
  }
}
