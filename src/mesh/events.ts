import { z } from 'zod'

/**
 * Mesh events are observations of custody-controlled state transitions. They
 * never carry source text, credentials, model reasoning, exception objects, or
 * arbitrary diagnostic strings.
 */

const opaqueId = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._~-]*$/)
const count = z.number().int().nonnegative().safe()
const positiveCount = z.number().int().positive().safe()
const timestamp = z.iso.datetime({ offset: true })
const visibility = z.enum(['model', 'host', 'user'])
const capability = z.enum(['granted', 'denied', 'unknown'])

const networkData = z.strictObject({
  state: z.enum(['open', 'degraded', 'closed']),
  memberCount: count,
  activeCount: count,
})

const actorData = z.strictObject({
  state: z.enum(['created', 'active', 'idle', 'stopped', 'unknown']),
  subjectActorId: opaqueId,
  parentActorId: opaqueId.optional(),
})

const queryData = z.strictObject({
  operationId: opaqueId,
  capability,
  target: z.enum(['peers', 'materials', 'receipt', 'projection']),
  resultCount: count.optional(),
  cursorId: opaqueId.optional(),
  materialId: opaqueId.optional(),
  versionId: opaqueId.optional(),
})

const contactData = z.strictObject({
  operationId: opaqueId,
  action: z.enum(['invite', 'send']),
  capability,
  state: z.enum(['accepted', 'rejected', 'unknown']),
  recipientActorId: opaqueId,
  messageId: opaqueId.optional(),
  childActorId: opaqueId.optional(),
})

const recordData = z.strictObject({
  operationId: opaqueId,
  action: z.enum(['create', 'update', 'claim', 'release', 'complete', 'reopen', 'reassign']),
  capability,
  state: z.enum(['accepted', 'rejected', 'unknown']),
  recordId: opaqueId,
  revision: positiveCount.optional(),
  ownerActorId: opaqueId.optional(),
})

const receiptData = z.strictObject({
  operationId: opaqueId,
  receiptId: opaqueId,
  state: z.enum(['pending', 'accepted', 'unknown', 'failed']),
  messageId: opaqueId.optional(),
  childActorId: opaqueId.optional(),
  recordId: opaqueId.optional(),
})

const budgetData = z.strictObject({
  dimension: z.enum(['tokens', 'requests', 'derivations', 'childSlots', 'bytes', 'wallMs']),
  limit: count,
  spent: count,
  reserved: count,
  remaining: count,
})

const stopData = z.strictObject({
  state: z.enum(['open', 'requested', 'draining', 'settled', 'unknown']),
  reason: z.enum(['user', 'limit', 'error', 'host', 'unknown']),
  inFlight: count,
  activeChildren: count,
  barrierSeq: positiveCount.optional(),
})

const errorData = z.strictObject({
  code: z.enum([
    'invalid-event',
    'unknown-field',
    'invalid-state',
    'invalid-error-code',
    'replay-sequence',
    'invalid-opaque-id',
    'evidence-not-owned',
    'custody-unavailable',
    'authorization-denied',
    'stale-generation',
    'cross-workspace',
    'operation-conflict',
    'budget-exhausted',
    'stop-requested',
    'persistence-unknown',
    'projection-stale',
  ]),
  phase: z.enum(['admission', 'delivery', 'persistence', 'replay', 'projection', 'stop']),
  retryable: z.boolean(),
  diagnostic: z.enum(['redacted', 'opaque']),
  operationId: opaqueId.optional(),
  retryCount: count.optional(),
})

const projectionData = z.strictObject({
  projectionId: opaqueId,
  revision: positiveCount,
  capability,
  result: z.enum(['ready', 'stale', 'unknown', 'denied']),
  rowCount: count,
  changedCount: count,
})

const envelope = {
  schemaVersion: z.literal(1),
  streamId: opaqueId,
  eventId: opaqueId,
  previousEventId: opaqueId.nullable(),
  seq: positiveCount,
  at: timestamp,
  workspaceId: opaqueId,
  runId: opaqueId,
  actorId: opaqueId,
  actorEpoch: positiveCount,
}

export const meshEventSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...envelope, kind: z.literal('network'), visibility, data: networkData }),
  z.strictObject({ ...envelope, kind: z.literal('actor'), visibility, data: actorData }),
  z.strictObject({ ...envelope, kind: z.literal('query'), visibility, data: queryData }),
  z.strictObject({ ...envelope, kind: z.literal('contact'), visibility, data: contactData }),
  z.strictObject({ ...envelope, kind: z.literal('record'), visibility, data: recordData }),
  z.strictObject({ ...envelope, kind: z.literal('receipt'), visibility, data: receiptData }),
  z.strictObject({ ...envelope, kind: z.literal('budget'), visibility, data: budgetData }),
  z.strictObject({ ...envelope, kind: z.literal('stop'), visibility, data: stopData }),
  z.strictObject({ ...envelope, kind: z.literal('error'), visibility, data: errorData }),
  z.strictObject({ ...envelope, kind: z.literal('projection'), visibility, data: projectionData }),
])

export type MeshEvent = z.infer<typeof meshEventSchema>
export type MeshEventKind = MeshEvent['kind']
export type MeshEventData = MeshEvent['data']
export type MeshEventVisibility = z.infer<typeof visibility>

export const MESH_EVENT_KINDS = [
  'network', 'actor', 'query', 'contact', 'record',
  'receipt', 'budget', 'stop', 'error', 'projection',
] as const satisfies readonly MeshEventKind[]

export const MESH_EVENT_JSON_SCHEMA = z.toJSONSchema(meshEventSchema, { target: 'draft-2020-12' })

export interface MeshEventValidationContext {
  readonly workspaceId: string
  readonly actorEpoch: number
  readonly streamId?: string
  readonly runId?: string
}

export interface MeshEventCreateInput {
  readonly streamId: string
  readonly eventId: string
  readonly previousEventId?: string | null
  readonly seq?: number
  readonly at: string
  readonly workspaceId: string
  readonly runId: string
  readonly actorId: string
  readonly actorEpoch: number
  readonly visibility: MeshEventVisibility
  readonly kind: MeshEventKind
  readonly data: MeshEventData
}

function semanticCheck(event: MeshEvent): MeshEvent {
  if (event.kind === 'network' && event.data.activeCount > event.data.memberCount) {
    throw new Error('invalid network counts')
  }
  if (event.kind === 'budget'
    && event.data.spent + event.data.reserved + event.data.remaining !== event.data.limit) {
    throw new Error('invalid budget counts')
  }
  if (event.kind === 'projection' && event.data.changedCount > event.data.rowCount) {
    throw new Error('invalid projection counts')
  }
  return event
}

function validateContext(event: MeshEvent, context?: MeshEventValidationContext): MeshEvent {
  if (!context) return event
  if (event.workspaceId !== context.workspaceId) throw new Error('cross-workspace event')
  if (event.actorEpoch !== context.actorEpoch) throw new Error('stale actor epoch')
  if (context.streamId !== undefined && event.streamId !== context.streamId) throw new Error('wrong event stream')
  if (context.runId !== undefined && event.runId !== context.runId) throw new Error('wrong event run')
  return event
}

export function parseMeshEvent(value: unknown, context?: MeshEventValidationContext): MeshEvent {
  return validateContext(semanticCheck(meshEventSchema.parse(value)), context)
}

export function createMeshEvent(input: MeshEventCreateInput): MeshEvent {
  return parseMeshEvent({
    ...input,
    schemaVersion: 1,
    previousEventId: input.previousEventId ?? null,
    seq: input.seq ?? 1,
  })
}

export function parseMeshEventStream(
  values: readonly unknown[],
  context?: MeshEventValidationContext,
): MeshEvent[] {
  const events: MeshEvent[] = []
  const seen = new Set<string>()
  let streamId: string | undefined
  let workspaceId: string | undefined
  let runId: string | undefined
  let actorEpoch: number | undefined
  let previousEventId: string | null = null

  for (let index = 0; index < values.length; index++) {
    const event = parseMeshEvent(values[index], context)
    if (event.seq !== index + 1 || event.previousEventId !== previousEventId) {
      throw new Error('invalid replay sequence')
    }
    if (seen.has(event.eventId)) throw new Error('duplicate event id')
    if (streamId !== undefined && event.streamId !== streamId) throw new Error('mixed event streams')
    if (workspaceId !== undefined && event.workspaceId !== workspaceId) throw new Error('cross-workspace event stream')
    if (runId !== undefined && event.runId !== runId) throw new Error('mixed event runs')
    if (actorEpoch !== undefined && event.actorEpoch !== actorEpoch) throw new Error('mixed actor epochs')
    streamId = event.streamId
    workspaceId = event.workspaceId
    runId = event.runId
    actorEpoch = event.actorEpoch
    seen.add(event.eventId)
    events.push(event)
    previousEventId = event.eventId
  }
  return events
}

export function canonicalMeshEventJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('non-finite number')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map(canonicalMeshEventJson).join(',')}]`
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).sort()
    return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalMeshEventJson(record[key])}`).join(',')}}`
  }
  throw new TypeError('unsupported canonical JSON value')
}

export function serializeMeshEvent(value: unknown): string {
  return canonicalMeshEventJson(parseMeshEvent(value))
}
