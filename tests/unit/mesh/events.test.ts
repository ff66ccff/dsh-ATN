import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  MESH_EVENT_JSON_SCHEMA,
  canonicalMeshEventJson,
  createMeshEvent,
  meshEventSchema,
  parseMeshEventStream,
  serializeMeshEvent,
  type MeshEvent,
} from '../../../src/mesh/events.ts'

const ids = {
  streamId: 'stream_01',
  eventId: 'event_01',
  previousEventId: null,
  workspaceId: 'workspace_01',
  runId: 'run_01',
  actorId: 'actor_01',
  actorEpoch: 3,
}

function event(kind: MeshEvent['kind'], data: MeshEvent['data']): MeshEvent {
  return createMeshEvent({
    ...ids,
    kind,
    visibility: 'user',
    data,
    at: '2026-12-26T00:00:00.000Z',
  })
}

test('accepts the minimal observable vocabulary for every event kind', () => {
  const events: MeshEvent[] = [
    event('network', { state: 'open', memberCount: 2, activeCount: 1 }),
    event('actor', { state: 'active', subjectActorId: 'actor_02' }),
    event('query', { operationId: 'operation_01', capability: 'granted', target: 'materials', resultCount: 1 }),
    event('contact', { operationId: 'operation_02', action: 'send', capability: 'granted', state: 'accepted', recipientActorId: 'actor_02', messageId: 'message_01' }),
    event('record', { operationId: 'operation_03', action: 'update', capability: 'granted', state: 'accepted', recordId: 'record_01', revision: 2 }),
    event('receipt', { operationId: 'operation_04', state: 'accepted', receiptId: 'receipt_01', messageId: 'message_01' }),
    event('budget', { dimension: 'requests', limit: 10, spent: 2, reserved: 1, remaining: 7 }),
    event('stop', { state: 'requested', reason: 'user', inFlight: 1, activeChildren: 0 }),
    event('error', { code: 'evidence-not-owned', phase: 'admission', retryable: false, diagnostic: 'redacted' }),
    event('projection', { projectionId: 'projection_01', revision: 4, capability: 'granted', result: 'ready', rowCount: 2, changedCount: 1 }),
  ]

  for (const value of events) assert.deepEqual(meshEventSchema.parse(value), value)
})

test('rejects bodies, credentials, causes, free text, and sensitive error codes', () => {
  const base = event('error', { code: 'evidence-not-owned', phase: 'admission', retryable: false, diagnostic: 'redacted' })
  for (const field of ['body', 'credential', 'cause', 'message', 'details', 'stack']) {
    const candidate = { ...base, data: { ...base.data, [field]: 'PRIVATE' } }
    assert.throws(() => meshEventSchema.parse(candidate), /Unrecognized key|Invalid input/)
  }

  assert.throws(() => meshEventSchema.parse({
    ...base,
    data: { ...base.data, code: 'provider-secret-response-body' },
  }))
})

test('rejects invalid states, unknown fields, old actor epochs, and cross-workspace events', () => {
  const base = event('stop', { state: 'requested', reason: 'user', inFlight: 1, activeChildren: 0 })
  assert.throws(() => meshEventSchema.parse({ ...base, data: { ...base.data, state: 'finished' } }))
  assert.throws(() => meshEventSchema.parse({ ...base, unexpected: true }))
  assert.throws(() => parseMeshEventStream([base], { workspaceId: 'workspace_02', actorEpoch: 3 }))
  assert.throws(() => parseMeshEventStream([{ ...base, actorEpoch: 2 }], { workspaceId: 'workspace_01', actorEpoch: 3 }))
})

test('validates replay sequence and deterministic serialization', () => {
  const first = event('network', { state: 'open', memberCount: 2, activeCount: 1 })
  const second = createMeshEvent({
    ...ids,
    eventId: 'event_02',
    previousEventId: first.eventId,
    seq: 2,
    kind: 'projection',
    visibility: 'user',
    at: '2026-12-26T00:00:01.000Z',
    data: { projectionId: 'projection_01', revision: 1, capability: 'granted', result: 'ready', rowCount: 0, changedCount: 0 },
  })
  const stream = parseMeshEventStream([first, second], { workspaceId: 'workspace_01', actorEpoch: 3 })
  assert.equal(stream.length, 2)
  assert.equal(serializeMeshEvent(first), canonicalMeshEventJson({ ...first, data: { activeCount: 1, memberCount: 2, state: 'open' } }))
  assert.equal(serializeMeshEvent(first), serializeMeshEvent({ ...first, data: { state: 'open', memberCount: 2, activeCount: 1 } }))

  assert.throws(() => parseMeshEventStream([{ ...second, seq: 3 }], { workspaceId: 'workspace_01', actorEpoch: 3 }))
  assert.throws(() => parseMeshEventStream([first, { ...second, previousEventId: 'event_03' }], { workspaceId: 'workspace_01', actorEpoch: 3 }))
  assert.throws(() => parseMeshEventStream([first, { ...second, workspaceId: 'workspace_02' }], { actorEpoch: 3, workspaceId: 'workspace_01' }))
})

test('keeps the checked-in JSON Schema aligned with the TypeScript export', () => {
  const file = readFileSync(new URL('../../../docs/specs/autonomous-mesh/mesh-events.schema.json', import.meta.url), 'utf8').trim()
  assert.equal(file, canonicalMeshEventJson(MESH_EVENT_JSON_SCHEMA))
})
