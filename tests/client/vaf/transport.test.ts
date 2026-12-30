/** VAF browser transport validation, cancellation, and endpoint-scope tests. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionRpcResult } from '@deepseek-ai/dsh-client-connection/client'
import {
  emptySnapshot,
  artifactHash,
  commandId,
  contractId,
  eventId,
  missionId,
  principalId,
  type VafEvent,
} from '../../../src/vaf/protocol.ts'
import {
  missionFormSchema,
  type MissionInput,
  type VafSnapshot,
  type VafWorkflowView,
} from '../../../src/client/vaf/types.ts'
import {
  createVafClient,
  createVafClientFromRpc,
  VafRemoteError,
  type VafRpcCall,
} from '../../../src/client/vaf/transport.ts'

const signal = () => new AbortController().signal

function event(): VafEvent {
  const id = commandId('command-1')
  return {
    id: eventId('event-1'),
    commandId: id,
    type: 'mission.create',
    at: 1_000,
    actor: principalId('human'),
    actorEpoch: 0,
    payload: {
      type: 'mission.create',
      id,
      at: 1_000,
      missionId: missionId('mission-1'),
      objective: 'Deliver the VAF client',
      successCriteria: 'Focused tests pass',
      constraints: 'No host writes from reads',
      budget: 5,
      deadlineAt: 2_000,
      contracts: [{
        id: contractId('contract-1'),
        description: 'Implement the browser client',
        budget: 5,
        deadlineAt: 2_000,
      }],
    },
    previousHash: null,
    hash: artifactHash('a'.repeat(64)),
  }
}

function mission(): MissionInput {
  return {
    missionId: 'mission-1',
    objective: 'Deliver the VAF client',
    successCriteria: 'Focused tests pass',
    constraints: 'No host writes from reads',
    budget: 5,
    deadlineAt: 2_000,
    contracts: [{
      id: 'contract-1',
      description: 'Implement the browser client',
      budget: 5,
      deadlineAt: 2_000,
    }],
  }
}

function workflows(): readonly VafWorkflowView[] {
  return [{
    missionId: 'mission-1',
    proposalId: 'proposal-1',
    status: 'pending',
    payload: { action: 'revise', reason: 'Needs evidence' },
  }]
}

interface RpcCall {
  readonly endpoint: string
  readonly args: Readonly<Record<string, unknown>>
  readonly signal: AbortSignal
}

function harness(results: Readonly<Record<string, unknown>> = {}) {
  const calls: RpcCall[] = []
  const call: VafRpcCall = async (endpoint, args, callSignal) => {
    calls.push({ endpoint, args, signal: callSignal })
    return { ok: true, value: results[endpoint] } as ConnectionRpcResult<unknown>
  }
  return { client: createVafClientFromRpc(call), calls }
}

function failureClient(error: { code: string; message: string; details: object }) {
  const call: VafRpcCall = async () => ({ ok: false, error }) as ConnectionRpcResult<unknown>
  return createVafClientFromRpc(call)
}

async function rejection(operation: Promise<unknown>): Promise<VafRemoteError> {
  try {
    await operation
  } catch (error) {
    assert.ok(error instanceof VafRemoteError)
    return error
  }
  assert.fail('Expected the VAF client to reject')
}

test('VAF-TRANSPORT: exposes exactly eight unary methods and maps only their declared endpoints', async () => {
  const value = event()
  const { client, calls } = harness({
    'vaf/snapshot': emptySnapshot(),
    'vaf/events': [value],
    'vaf/pause': null,
    'vaf/cancel': null,
    'vaf/create-mission': value,
    'vaf/retry': null,
    'vaf/approve': value,
    'vaf/workflows': workflows(),
  })
  assert.deepEqual(Object.keys(client).sort(), [
    'approve', 'cancel', 'createMission', 'events', 'pause', 'retry', 'snapshot', 'workflows',
  ])

  const lifetime = signal()
  await client.snapshot('session-1', lifetime)
  await client.events('session-1', 3, lifetime)
  await client.pause('session-1', 'mission-1', lifetime)
  await client.cancel('session-1', 'mission-1', lifetime)
  await client.createMission('session-1', mission(), lifetime)
  await client.retry('session-1', 'mission-1', lifetime)
  await client.approve('session-1', 'mission-1', 'proposal-1', lifetime)
  await client.workflows('session-1', lifetime)

  assert.deepEqual(calls, [
    { endpoint: 'vaf/snapshot', args: { sessionId: 'session-1' }, signal: lifetime },
    { endpoint: 'vaf/events', args: { sessionId: 'session-1', cursor: 3 }, signal: lifetime },
    { endpoint: 'vaf/pause', args: { sessionId: 'session-1', missionId: 'mission-1' }, signal: lifetime },
    { endpoint: 'vaf/cancel', args: { sessionId: 'session-1', missionId: 'mission-1' }, signal: lifetime },
    { endpoint: 'vaf/create-mission', args: { sessionId: 'session-1', mission: mission() }, signal: lifetime },
    { endpoint: 'vaf/retry', args: { sessionId: 'session-1', missionId: 'mission-1' }, signal: lifetime },
    { endpoint: 'vaf/approve', args: { sessionId: 'session-1', missionId: 'mission-1', proposalId: 'proposal-1' }, signal: lifetime },
    { endpoint: 'vaf/workflows', args: { sessionId: 'session-1' }, signal: lifetime },
  ])
})

test('VAF-TRANSPORT: production factory uses the authenticated shared API carrier', async () => {
  const calls: Array<{ channel: string; endpoint: string; payload: unknown; signal?: AbortSignal }> = []
  const connection = {
    rpc: {
      async call(channel: string, endpoint: string, payload: unknown, callSignal?: AbortSignal) {
        calls.push({ channel, endpoint, payload, signal: callSignal })
        return { ok: true, value: emptySnapshot() }
      },
    },
  }
  const ctx = {
    get(name: string) {
      assert.equal(name, 'connection')
      return connection
    },
  } as Context
  const client = createVafClient(ctx)
  const lifetime = signal()
  await client.snapshot('session-1', lifetime)
  assert.deepEqual(calls, [{
    channel: '/api',
    endpoint: 'vaf/snapshot',
    payload: { args: { sessionId: 'session-1' } },
    signal: lifetime,
  }])
})

test('VAF-TRANSPORT: owner-only Remote exposes the wire snapshot DTO', () => {
  const snapshot: VafSnapshot = emptySnapshot()
  assert.equal(snapshot.eventCount, 0)
  assert.equal(Object.hasOwn(snapshot, 'missions'), true)
})

test('VAF-TRANSPORT: rejects invalid scalar arguments before any RPC', async () => {
  const { client, calls } = harness()
  const lifetime = signal()
  const cases: Array<[string, Promise<unknown>]> = [
    ['snapshot session', client.snapshot('', lifetime)],
    ['events session', client.events('', 0, lifetime)],
    ['events cursor', client.events('session-1', -1, lifetime)],
    ['events fractional cursor', client.events('session-1', 1.5, lifetime)],
    ['pause mission', client.pause('session-1', '', lifetime)],
    ['cancel mission', client.cancel('session-1', '', lifetime)],
    ['retry mission', client.retry('session-1', '', lifetime)],
    ['approve mission', client.approve('session-1', '', 'proposal-1', lifetime)],
    ['approve proposal', client.approve('session-1', 'mission-1', '', lifetime)],
    ['workflows session', client.workflows('', lifetime)],
  ]
  for (const [label, operation] of cases) {
    const error = await rejection(operation)
    assert.equal(error.code, 'invalid-request', label)
  }
  assert.deepEqual(calls, [])
})

test('VAF-TRANSPORT: mission form requires at least one static contract and rejects command fields', async () => {
  assert.equal(missionFormSchema.safeParse({ ...mission(), contracts: [] }).success, false)
  assert.equal(missionFormSchema.safeParse(mission()).success, true)

  const { client, calls } = harness({ 'vaf/create-mission': event() })
  const empty = await rejection(client.createMission('session-1', { ...mission(), contracts: [] }, signal()))
  assert.equal(empty.code, 'invalid-request')
  const commandLike = await rejection(client.createMission('session-1', {
    ...mission(),
    type: 'mission.create',
    id: 'client-command',
    at: 1_000,
  } as MissionInput, signal()))
  assert.equal(commandLike.code, 'invalid-request')
  assert.deepEqual(calls, [])
})

test('VAF-TRANSPORT: leaves domain admission authoritative on the server', async () => {
  const input = {
    ...mission(),
    contracts: [
      { id: 'duplicate', description: 'First', budget: 3, deadlineAt: 2_000 },
      { id: 'duplicate', description: 'Second', budget: 3, deadlineAt: 2_000 },
    ],
  }
  assert.equal(missionFormSchema.safeParse(input).success, true)
  const calls: RpcCall[] = []
  const call: VafRpcCall = async (endpoint, args, callSignal) => {
    calls.push({ endpoint, args, signal: callSignal })
    return { ok: false, error: { code: 'invalid-request', message: 'Contract ids must be unique', details: { field: 'contracts' } } }
  }
  const serverClient = createVafClientFromRpc(call)
  const error = await rejection(serverClient.createMission('session-1', input, signal()))
  assert.equal(error.code, 'invalid-request')
  assert.deepEqual(error.details, { field: 'contracts' })
  assert.equal(calls.length, 1)
})

test('VAF-TRANSPORT: validates every response before exposing it', async () => {
  const invalidSnapshot = { ...emptySnapshot(), eventCount: -1 }
  const invalidEvent = { ...event(), hash: 'not-a-hash' }
  const invalidWorkflows = [{ ...workflows()[0], status: 'rejected' }]
  const cases: Array<[string, unknown, (client: ReturnType<typeof createVafClientFromRpc>) => Promise<unknown>]> = [
    ['vaf/snapshot', invalidSnapshot, client => client.snapshot('session-1', signal())],
    ['vaf/events', [invalidEvent], client => client.events('session-1', 0, signal())],
    ['vaf/pause', {}, client => client.pause('session-1', 'mission-1', signal())],
    ['vaf/cancel', {}, client => client.cancel('session-1', 'mission-1', signal())],
    ['vaf/create-mission', invalidEvent, client => client.createMission('session-1', mission(), signal())],
    ['vaf/retry', {}, client => client.retry('session-1', 'mission-1', signal())],
    ['vaf/approve', invalidEvent, client => client.approve('session-1', 'mission-1', 'proposal-1', signal())],
    ['vaf/workflows', invalidWorkflows, client => client.workflows('session-1', signal())],
  ]
  for (const [endpoint, value, invoke] of cases) {
    const { client } = harness({ [endpoint]: value })
    const error = await rejection(invoke(client))
    assert.equal(error.code, 'invalid-response', endpoint)
    assert.deepEqual(error.details, { endpoint, issues: (error.details as { issues: unknown[] }).issues })
  }
})

test('VAF-TRANSPORT: preserves unknown usage without inventing zeroes', async () => {
  const snapshot = {
    ...emptySnapshot(),
    budget: {
      'reservation-1': {
        id: 'reservation-1',
        missionId: missionId('mission-1'),
        amount: 5,
        state: 'unknown',
        outcome: 'unknown',
        createdAt: 1_000,
      },
    },
  }
  const { client } = harness({ 'vaf/snapshot': snapshot })
  const parsed = await client.snapshot('session-1', signal())
  assert.equal(parsed.budget['reservation-1']?.state, 'unknown')
  assert.equal(parsed.budget['reservation-1']?.outcome, 'unknown')
  assert.equal(Object.hasOwn(parsed.budget['reservation-1']!, 'usage'), false)
  assert.equal(Object.hasOwn(parsed.budget['reservation-1']!, 'settledUsd'), false)
})

test('VAF-TRANSPORT: preserves Remote error code, message, and structured details', async () => {
  const details = { action: 'observe', resource: 'session-1', nested: { reason: 'owner-only' } }
  const client = failureClient({ code: 'capability-missing', message: 'VAF observation denied by policy', details })
  const error = await rejection(client.snapshot('session-1', signal()))
  assert.equal(error.code, 'capability-missing')
  assert.equal(error.message, 'VAF observation denied by policy')
  assert.deepEqual(error.details, details)
})

test('VAF-TRANSPORT: pre-aborted signals prevent reads and writes', async () => {
  const { client, calls } = harness()
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(client.snapshot('session-1', controller.signal), { name: 'AbortError' })
  await assert.rejects(client.createMission('session-1', mission(), controller.signal), { name: 'AbortError' })
  assert.deepEqual(calls, [])
})

test('VAF-TRANSPORT: forwards cancellation and discards a late successful response', async () => {
  const controller = new AbortController()
  let observedSignal: AbortSignal | undefined
  let resolveCall!: (result: ConnectionRpcResult<unknown>) => void
  const call: VafRpcCall = (_endpoint, _args, callSignal) => {
    observedSignal = callSignal
    return new Promise(resolve => { resolveCall = resolve })
  }
  const client = createVafClientFromRpc(call)
  const pending = client.snapshot('session-1', controller.signal)
  assert.equal(observedSignal, controller.signal)
  controller.abort()
  resolveCall({ ok: true, value: emptySnapshot() })
  await assert.rejects(pending, { name: 'AbortError' })
})

test('VAF-TRANSPORT: preserves a Remote cancellation failure', async () => {
  const client = failureClient({ code: 'gateway/cancelled', message: 'Remote invocation was aborted', details: {} })
  const error = await rejection(client.events('session-1', 0, signal()))
  assert.equal(error.code, 'gateway/cancelled')
  assert.deepEqual(error.details, {})
})

test('VAF-TRANSPORT: DTO and transport modules bundle for a browser without Node built-ins', async () => {
  for (const entryPoint of ['src/client/vaf/types.ts', 'src/client/vaf/transport.ts']) {
    const result = await build({
      entryPoints: [entryPoint],
      bundle: true,
      platform: 'browser',
      format: 'esm',
      write: false,
      metafile: true,
    })
    assert.ok(result.outputFiles.every(file => file.text.length > 0))
    assert.ok(Object.keys(result.metafile.inputs).every(path => !path.includes('node:')))
  }
})