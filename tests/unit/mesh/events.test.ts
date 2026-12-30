import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import * as plugin from '../../../src/index.ts'
import * as mesh from '../../../src/mesh/index.ts'
import {
  MESH_EVENT_JSON_SCHEMA,
  MESH_EVENT_KINDS,
  canonicalMeshEventJson,
  createMeshEvent,
  meshEventSchema,
  parseMeshEvent,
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

const envelope = {
  ...ids,
  visibility: 'user',
  at: '2026-12-26T00:00:00.000Z',
} as const

test('accepts the minimal observable vocabulary for every event kind', () => {
  const events: MeshEvent[] = [
    createMeshEvent({ ...envelope, kind: 'network', data: { state: 'open', memberCount: 2, activeCount: 1 } }),
    createMeshEvent({ ...envelope, kind: 'actor', data: { state: 'active', subjectActorId: 'actor_02' } }),
    createMeshEvent({ ...envelope, kind: 'query', data: { operationId: 'operation_01', capability: 'granted', target: 'materials', resultCount: 1 } }),
    createMeshEvent({ ...envelope, kind: 'contact', data: { operationId: 'operation_02', action: 'send', capability: 'granted', state: 'accepted', recipientActorId: 'actor_02', messageId: 'message_01' } }),
    createMeshEvent({ ...envelope, kind: 'record', data: { operationId: 'operation_03', action: 'update', capability: 'granted', state: 'accepted', recordId: 'record_01', revision: 2 } }),
    createMeshEvent({ ...envelope, kind: 'receipt', data: { operationId: 'operation_04', state: 'accepted', receiptId: 'receipt_01', messageId: 'message_01' } }),
    createMeshEvent({ ...envelope, kind: 'budget', data: { dimension: 'requests', limit: 10, spent: 2, reserved: 1, remaining: 7 } }),
    createMeshEvent({ ...envelope, kind: 'stop', data: { state: 'requested', reason: 'user', inFlight: 1, activeChildren: 0 } }),
    createMeshEvent({ ...envelope, kind: 'error', data: { code: 'evidence-not-owned', phase: 'admission', retryable: false, diagnostic: 'redacted' } }),
    createMeshEvent({ ...envelope, kind: 'projection', data: { projectionId: 'projection_01', revision: 4, capability: 'granted', result: 'ready', rowCount: 2, changedCount: 1 } }),
  ]

  assert.deepEqual(events.map(value => value.kind), MESH_EVENT_KINDS)
  for (const value of events) {
    assert.deepEqual(meshEventSchema.parse(value), value)
    assert.deepEqual(parseMeshEvent(JSON.parse(serializeMeshEvent(value)), ids), value)
    for (const key of ['body', 'apiKey', 'reasoning', 'credentials', 'cause', 'stack']) {
      assert.throws(() => parseMeshEvent({ ...value, [key]: 'PRIVATE' }, ids))
      assert.throws(() => serializeMeshEvent({ ...value, data: { ...value.data, [key]: 'PRIVATE' } }))
    }
  }
})

test('rejects bodies, credentials, causes, free text, and sensitive error codes', () => {
  const base = createMeshEvent({ ...envelope, kind: 'error', data: { code: 'evidence-not-owned', phase: 'admission', retryable: false, diagnostic: 'redacted' } })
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
  const base = createMeshEvent({ ...envelope, kind: 'stop', data: { state: 'requested', reason: 'user', inFlight: 1, activeChildren: 0 } })
  assert.throws(() => meshEventSchema.parse({ ...base, data: { ...base.data, state: 'finished' } }))
  assert.throws(() => meshEventSchema.parse({ ...base, unexpected: true }))
  assert.throws(() => parseMeshEventStream([base], { workspaceId: 'workspace_02', actorEpoch: 3 }))
  assert.throws(() => parseMeshEventStream([{ ...base, actorEpoch: 2 }], { workspaceId: 'workspace_01', actorEpoch: 3 }))
})

test('validates replay sequence and deterministic serialization', () => {
  const first = createMeshEvent({ ...envelope, kind: 'network', data: { state: 'open', memberCount: 2, activeCount: 1 } })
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

test('ties the event kind to its data in both TypeScript and the runtime', () => {
  const mismatched = {
    ...ids, kind: 'error', visibility: 'user', at: '2026-12-26T00:00:00Z',
    data: { state: 'open', memberCount: 2, activeCount: 1 },
  } as const
  // @ts-expect-error Network counts are not error data.
  assert.throws(() => createMeshEvent(mismatched))
})

const first = createMeshEvent({ ...envelope, kind: 'network', data: { state: 'open', memberCount: 1, activeCount: 1 } })

test('rejects unsupported versions, invalid timestamps and impossible single-event links', () => {
  for (const changes of [
    { schemaVersion: 2 }, { at: '2026-02-30T00:00:00Z' }, { seq: 0 }, { seq: null },
    { seq: 2 }, { previousEventId: 'event_02' }, { seq: 2, previousEventId: first.eventId },
  ]) {
    assert.throws(() => parseMeshEvent({ ...first, ...changes }, ids))
  }
  const wrongVersion = { ...first, schemaVersion: 2 }
  assert.throws(() => createMeshEvent(wrongVersion))
})

test('rejects credential-like strings, prose and paths in ID slots', () => {
  const query = createMeshEvent({ ...envelope, kind: 'query', data: { operationId: 'operation_01', capability: 'granted', target: 'materials' } })
  for (const id of ['PRIVATE_REASONING', 'sk-demo_PRIVATE', 'foo.txt', '../x', 'event_01\n', 'x'.repeat(129)]) {
    assert.throws(() => serializeMeshEvent({ ...query, eventId: id }))
    assert.throws(() => serializeMeshEvent({ ...query, data: { ...query.data, materialId: id } }))
  }
  assert.throws(() => parseMeshEvent({ ...query, actorId: ids.workspaceId }, ids))
})

test('validation failures do not echo untrusted keys through public parsers or serialization', () => {
  const bad = { ...first, PRIVATE_REASONING: 'PRIVATE' }
  for (const attempt of [() => parseMeshEvent(bad, ids), () => parseMeshEventStream([bad], ids), () => serializeMeshEvent(bad)]) {
    assert.throws(attempt, { message: 'invalid-event' })
  }
})

test('denied and unknown operations cannot report object IDs, results or successful effects', () => {
  const base = { ...first, visibility: 'model' }
  for (const capability of ['denied', 'unknown']) {
    const operation = { operationId: 'operation_01', capability }
    const state = capability === 'denied' ? 'rejected' : 'unknown'
    for (const [kind, data, extras] of [
      ['query', { ...operation, target: 'materials' }, { materialId: 'material_01', versionId: 'version_01', cursorId: 'cursor_01', resultCount: 1 }],
      ['contact', { ...operation, action: 'send', state }, { recipientActorId: 'actor_02', messageId: 'message_01', state: 'accepted' }],
      ['record', { ...operation, action: 'update', state }, { recordId: 'record_01', revision: 1, state: 'accepted' }],
      ['projection', { capability, result: capability }, { projectionId: 'projection_01', revision: 1, rowCount: 1, changedCount: 1, result: 'ready' }],
    ] as const) {
      const minimal = { ...base, kind, data }
      assert.deepEqual(parseMeshEvent(minimal, ids), minimal)
      for (const [key, value] of Object.entries(extras)) {
        assert.throws(() => serializeMeshEvent({ ...minimal, data: { ...data, [key]: value } }))
      }
    }
  }
})

test('enforces safe integers and count invariants in the schema and parser', () => {
  for (const candidate of [
    ...[-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1].map(memberCount => ({
      ...first, data: { ...first.data, memberCount },
    })),
    { ...first, data: { ...first.data, activeCount: 2 } },
    { ...first, kind: 'budget', data: { dimension: 'requests', limit: 10, spent: 4, reserved: 1, remaining: 6 } },
    { ...first, kind: 'projection', data: { projectionId: 'projection_01', revision: 1, capability: 'granted', result: 'ready', rowCount: 0, changedCount: 1 } },
  ]) {
    assert.throws(() => meshEventSchema.parse(candidate))
    assert.throws(() => parseMeshEvent(candidate, ids))
  }
})

test('requires trusted workspace and epoch for ingestion, including a uniformly stale stream', () => {
  assert.throws(() => Reflect.apply(parseMeshEvent, undefined, [first]))
  assert.throws(() => Reflect.apply(parseMeshEventStream, undefined, [[first]]))
  assert.throws(() => parseMeshEventStream({ events: [first] }, ids))
  for (const changes of [
    { workspaceId: 'workspace_02' }, { actorEpoch: 4 }, { actorId: 'actor_02' },
    { streamId: 'stream_02' }, { runId: 'run_02' }, { visibility: 'host' },
  ] as const) {
    const expected = { ...ids, ...changes }
    assert.throws(() => parseMeshEvent(first, expected))
    assert.throws(() => parseMeshEventStream([first], expected))
  }
})

test('rejects mixed scopes, repeated IDs, gaps and broken links even with a minimal context', () => {
  const second = { ...first, seq: 2, previousEventId: first.eventId, eventId: 'event_02' }
  const context = { workspaceId: ids.workspaceId, actorEpoch: ids.actorEpoch }
  assert.deepEqual(parseMeshEventStream([first, second], context), [first, second])
  for (const changes of [
    { streamId: 'stream_02' }, { runId: 'run_02' }, { actorId: 'actor_02' }, { visibility: 'host' },
    { workspaceId: 'workspace_02' }, { actorEpoch: 2 }, { seq: 3 }, { previousEventId: 'event_03' },
  ]) assert.throws(() => parseMeshEventStream([first, { ...second, ...changes }], context))
  const duplicate = { ...first, seq: 3, previousEventId: second.eventId }
  assert.throws(() => parseMeshEventStream([first, second, duplicate], context))
})

test('exposes only the validating event serializer through the package and mesh entry points', () => {
  for (const api of [plugin, mesh]) {
    assert.equal(api.MESH_EVENT_JSON_SCHEMA, MESH_EVENT_JSON_SCHEMA)
    assert.equal(api.parseMeshEventStream, parseMeshEventStream)
    assert.equal(api.serializeMeshEvent, serializeMeshEvent)
    assert.equal('canonicalMeshEventJson' in api, false)
    assert.throws(() => api.serializeMeshEvent({ ...first, body: 'PRIVATE' }))
  }
})

test('bounds timestamp size even when the date and offset are valid', () => {
  const at = '2026-12-26T08:00:00.123456789+08:00'
  assert.equal(parseMeshEvent({ ...first, at }, ids).at, at)
  assert.throws(() => serializeMeshEvent({ ...first, at: `2026-12-26T00:00:00.${'1'.repeat(1024)}Z` }))
})

test('keeps material IDs in material queries and contact results in their own action', () => {
  const operation = { operationId: 'operation_01', capability: 'granted' }
  const material = { materialId: 'material_12', versionId: 'version_01' }
  const query = { ...first, kind: 'query', data: { ...operation, target: 'materials', ...material } }
  assert.deepEqual(parseMeshEvent(query, ids), query)
  for (const target of ['peers', 'receipt', 'projection']) {
    assert.throws(() => serializeMeshEvent({ ...query, data: { ...query.data, target } }))
  }
  const contact = { ...first, kind: 'contact' }
  const accepted = { ...operation, state: 'accepted', recipientActorId: 'actor_02' }
  const invite = { ...accepted, action: 'invite', childActorId: 'actor_02' }
  assert.deepEqual(parseMeshEvent({ ...contact, data: invite }, ids).data, invite)
  assert.throws(() => serializeMeshEvent({ ...contact, data: { ...invite, action: 'send' } }))
  assert.throws(() => serializeMeshEvent({ ...contact, data: { ...invite, messageId: 'message_01' } }))
})

test('checks the required host context even for an empty replay', () => {
  assert.deepEqual(parseMeshEventStream([], ids), [])
  assert.throws(() => parseMeshEventStream([], { ...ids, workspaceId: '' }))
  assert.throws(() => parseMeshEventStream([], { ...ids, actorEpoch: 0 }))
})
