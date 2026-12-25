import { types } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { MESH_EVIDENCE_NOT_OWNED as denied } from '../runtime.ts'
import { createCustodyGuard, type CustodyPolicy } from './guard.ts'

export type MeshCustodyPolicyForSession = (
  sessionId: string,
) => CustodyPolicy | undefined | Promise<CustodyPolicy | undefined>

function reject(): never {
  throw new Error(denied)
}

// Called only after the bounded snapshot has ruled out cycles, getters and proxies.
function frozenData(value: unknown): boolean {
  return value === null || typeof value !== 'object'
    || (Object.isFrozen(value) && Object.values(value).every(frozenData))
}

/** DSH dispatches the original options. Bound calls require frozen data, including auxiliary calls. */
export function installMeshCustodyMiddleware(
  ctx: Context,
  policyForSession: MeshCustodyPolicyForSession,
): () => void {
  return ctx.on('llm/stream', async function* (request, next) {
    if (types.isProxy(request)) reject()
    const session = Object.getOwnPropertyDescriptor(request, 'sessionId')
    if (session && !('value' in session)) reject()
    if (session?.value === undefined) return yield* next()

    let policy: CustodyPolicy | undefined
    try {
      policy = await policyForSession(session.value)
    } catch {
      reject()
    }
    if (policy === undefined) return yield* next()

    // Keep toolHistory and any request extensions. Only the live AbortSignal
    // is out of band. Preserve descriptors so the guard can reject accessors.
    if (!Object.isFrozen(request) || request.sessionId !== session.value) reject()
    const { signal, ...fields } = Object.getOwnPropertyDescriptors(request)
    if ((signal && !('value' in signal)) || !fields.messages || !('value' in fields.messages)) reject()
    const wire: GenerateOptions = Object.create(Object.getPrototypeOf(request), fields)
    const guard = createCustodyGuard(policy)
    const history = await guard.send('history', wire.messages, () => {}, signal?.value)
    if (history === denied) reject()

    let batch: readonly StreamChunk[] | undefined
    try {
      await guard.send('provider', wire, async () => {
        if (!Object.values(wire).every(frozenData)) reject()
        await guard.stream(next(), chunks => { batch = chunks }, signal?.value)
      }, signal?.value)
    } catch (error) {
      // A downstream listener may throw synchronously from next(). Never
      // forward its original stack, cause, custom metadata or serializers.
      if (!types.isNativeError(error) || Object.hasOwn(error, 'cause') || error instanceof AggregateError) reject()
      const message = Object.getOwnPropertyDescriptor(error, 'message')?.value
      if (typeof message !== 'string') reject()
      for (const channel of ['diagnostic', 'error'] as const) {
        if (await guard.send(channel, { message }, () => {}, signal?.value) === denied) reject()
      }
      throw new Error(message)
    }
    // Both guard sinks must have run before any chunk can escape.
    if (batch === undefined) reject()
    for (const chunk of batch) {
      if (signal?.value?.aborted || !guard.current('stream')) reject()
      yield chunk
    }
  }, { global: true, prepend: true })
}
