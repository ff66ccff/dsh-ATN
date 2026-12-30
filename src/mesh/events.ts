import { z } from 'zod'

// The host issues these aliases. Their shape alone proves neither ownership nor access.
const opaqueId = (namespace: string) => z.string().regex(new RegExp(`^${namespace}_[0-9a-f]{2,64}$`))
const actorId = opaqueId('actor')
const eventId = opaqueId('event')
const operationId = opaqueId('operation')
const messageId = opaqueId('message')
const recordId = opaqueId('record')
const count = z.number().int().nonnegative().safe()
const positiveCount = z.number().int().positive().safe()
const visibility = z.enum(['model', 'host', 'user'])
const granted = z.literal('granted')
const outcome = z.enum(['accepted', 'rejected', 'unknown'])
const denied = { capability: z.literal('denied'), state: z.literal('rejected') }
const unknownOutcome = { capability: z.literal('unknown'), state: z.literal('unknown') }

const networkData = z.strictObject({
  state: z.enum(['open', 'degraded', 'closed']),
  memberCount: count,
  activeCount: count,
}).refine(data => data.activeCount <= data.memberCount)

const actorData = z.strictObject({
  state: z.enum(['created', 'active', 'idle', 'stopped', 'unknown']),
  subjectActorId: actorId,
  parentActorId: actorId.optional(),
})

// Separate, closed branches also keep result fields out of the JSON Schema's
// denied and unknown cases. Redaction must happen before producing the event.
const otherTargets = ['peers', 'receipt', 'projection'] as const
const queryResult = {
  operationId, capability: granted,
  resultCount: count.optional(),
  cursorId: opaqueId('cursor').optional(),
}
const queryData = z.union([
  z.strictObject({
    ...queryResult, target: z.literal('materials'),
    materialId: opaqueId('material').optional(),
    versionId: opaqueId('version').optional(),
  }),
  z.strictObject({ ...queryResult, target: z.enum(otherTargets) }),
  z.strictObject({ operationId, target: z.enum([...otherTargets, 'materials']), capability: z.enum(['denied', 'unknown']) }),
])

const contactAction = z.enum(['invite', 'send'])
const contactResult = { operationId, capability: granted, state: outcome, recipientActorId: actorId }
const contactData = z.union([
  z.strictObject({ ...contactResult, action: z.literal('send'), messageId: messageId.optional() }),
  z.strictObject({ ...contactResult, action: z.literal('invite'), childActorId: actorId.optional() }),
  z.strictObject({ operationId, action: contactAction, ...denied }),
  z.strictObject({ operationId, action: contactAction, ...unknownOutcome }),
])

const recordAction = z.enum(['create', 'update', 'claim', 'release', 'complete', 'reopen', 'reassign'])
const recordData = z.discriminatedUnion('capability', [
  z.strictObject({
    operationId, action: recordAction, capability: granted, state: outcome,
    recordId,
    revision: positiveCount.optional(),
    ownerActorId: actorId.optional(),
  }),
  z.strictObject({ operationId, action: recordAction, ...denied }),
  z.strictObject({ operationId, action: recordAction, ...unknownOutcome }),
])

const receiptData = z.strictObject({
  operationId,
  receiptId: opaqueId('receipt'),
  state: z.enum(['pending', 'accepted', 'unknown', 'failed']),
  messageId: messageId.optional(),
  childActorId: actorId.optional(),
  recordId: recordId.optional(),
})

const budgetData = z.strictObject({
  dimension: z.enum(['tokens', 'requests', 'derivations', 'childSlots', 'bytes', 'wallMs']),
  limit: count,
  spent: count,
  reserved: count,
  remaining: count,
}).refine(data => data.spent + data.reserved + data.remaining === data.limit)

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
  operationId: operationId.optional(),
  retryCount: count.optional(),
})

const projectionData = z.discriminatedUnion('capability', [
  z.strictObject({
    projectionId: opaqueId('projection'),
    revision: positiveCount,
    capability: granted,
    result: z.enum(['ready', 'stale', 'unknown']),
    rowCount: count,
    changedCount: count,
  }).refine(data => data.changedCount <= data.rowCount),
  z.strictObject({ capability: z.literal('denied'), result: z.literal('denied') }),
  z.strictObject({ capability: z.literal('unknown'), result: z.literal('unknown') }),
])

const envelope = {
  schemaVersion: z.literal(1),
  streamId: opaqueId('stream'),
  eventId,
  previousEventId: eventId.nullable(),
  seq: positiveCount,
  at: z.iso.datetime({ offset: true }).max(35),
  workspaceId: opaqueId('workspace'),
  runId: opaqueId('run'),
  actorId,
  actorEpoch: positiveCount,
  visibility,
}

export const meshEventSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...envelope, kind: z.literal('network'), data: networkData }),
  z.strictObject({ ...envelope, kind: z.literal('actor'), data: actorData }),
  z.strictObject({ ...envelope, kind: z.literal('query'), data: queryData }),
  z.strictObject({ ...envelope, kind: z.literal('contact'), data: contactData }),
  z.strictObject({ ...envelope, kind: z.literal('record'), data: recordData }),
  z.strictObject({ ...envelope, kind: z.literal('receipt'), data: receiptData }),
  z.strictObject({ ...envelope, kind: z.literal('budget'), data: budgetData }),
  z.strictObject({ ...envelope, kind: z.literal('stop'), data: stopData }),
  z.strictObject({ ...envelope, kind: z.literal('error'), data: errorData }),
  z.strictObject({ ...envelope, kind: z.literal('projection'), data: projectionData }),
]).refine(event => (event.seq === 1) === (event.previousEventId === null) && event.eventId !== event.previousEventId)

export type MeshEvent = z.infer<typeof meshEventSchema>
export type MeshEventKind = MeshEvent['kind']
export type MeshEventData<K extends MeshEventKind = MeshEventKind> = Extract<MeshEvent, { kind: K }>['data']
export type MeshEventVisibility = z.infer<typeof visibility>

export const MESH_EVENT_KINDS = [
  'network', 'actor', 'query', 'contact', 'record',
  'receipt', 'budget', 'stop', 'error', 'projection',
] as const satisfies readonly MeshEventKind[]

export const MESH_EVENT_JSON_SCHEMA = z.toJSONSchema(meshEventSchema, { target: 'draft-2020-12', reused: 'ref' })

const validationContext = z.object({
  workspaceId: envelope.workspaceId,
  actorEpoch: envelope.actorEpoch,
  streamId: envelope.streamId.optional(),
  runId: envelope.runId.optional(),
  actorId: actorId.optional(),
  visibility: visibility.optional(),
})
export type MeshEventValidationContext = Readonly<z.infer<typeof validationContext>>

export type MeshEventCreateInput = {
  [E in MeshEvent as E['kind']]: Omit<E, 'schemaVersion' | 'previousEventId' | 'seq'>
    & { previousEventId?: string | null, seq?: number }
}[MeshEventKind]

function checkedEvent(value: unknown): MeshEvent {
  const result = meshEventSchema.safeParse(value)
  // Raw validation issues can contain untrusted field names.
  if (!result.success) throw new Error('invalid-event')
  return result.data
}

/** Supply a trusted host context, never one derived from the incoming payload. */
export function parseMeshEvent(value: unknown, context: MeshEventValidationContext): MeshEvent {
  const event = checkedEvent(value)
  if (!context || event.workspaceId !== context.workspaceId || event.actorEpoch !== context.actorEpoch) {
    throw new Error('invalid-event')
  }
  for (const key of ['streamId', 'runId', 'actorId', 'visibility'] as const) {
    if (context[key] !== undefined && event[key] !== context[key]) throw new Error('invalid-event')
  }
  return event
}

export function createMeshEvent(input: MeshEventCreateInput): MeshEvent {
  const { seq = 1, previousEventId = null, ...rest } = input
  return checkedEvent({ schemaVersion: 1, ...rest, previousEventId, seq })
}

export function parseMeshEventStream(
  values: unknown,
  context: MeshEventValidationContext,
): MeshEvent[] {
  if (!Array.isArray(values) || !validationContext.safeParse(context).success) throw new Error('invalid-event')
  const events: MeshEvent[] = []
  const seen = new Set<string>()
  let previousEventId: string | null = null

  for (const value of values) {
    // The validated first event pins every remaining scope field for the entire stream.
    const event = parseMeshEvent(value, events[0] ?? context)
    if (event.seq !== events.length + 1 || event.previousEventId !== previousEventId || seen.has(event.eventId)) {
      throw new Error('replay-sequence')
    }
    seen.add(event.eventId)
    events.push(event)
    previousEventId = event.eventId
  }
  return events
}

/** Internal encoding for the schema snapshot and already validated JSON values. */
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
  return canonicalMeshEventJson(checkedEvent(value))
}
