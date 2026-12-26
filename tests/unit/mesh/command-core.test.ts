import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MeshCommandCore,
  type Command,
  type CommandResult,
  type FragmentRef,
  type HostActor,
  type HostCall,
  type HostGrant,
  type Material,
  type Capability,
  type SuccessResult,
} from '../../../src/mesh/command-core.ts'

const capabilities: readonly Capability[] = [
  'query.peers', 'query.materials', 'query.receipt', 'query.tasks', 'query.fragment',
  'contact.invite', 'contact.send', 'record.task',
]

const ref = { id: 'manifest', version: 'v1' } as const
const secondRef = { id: 'runtime', version: 'v1' } as const
const material: Material = {
  workspaceId: 'workspace-a',
  ref,
  text: 'yes: loader accepts alpha\nno: peer rejects alpha',
}
const secondMaterial: Material = {
  workspaceId: 'workspace-a',
  ref: secondRef,
  text: 'unrelated private detail',
}

const alice: HostActor = {
  id: 'alice', workspaceId: 'workspace-a', rootId: 'root', runId: 'run-1', generation: 'gen-1', grantEpoch: 1,
}
const bob: HostActor = {
  id: 'bob', workspaceId: 'workspace-a', rootId: 'root', runId: 'run-1', generation: 'gen-1', grantEpoch: 1,
}
const outsider: HostActor = {
  id: 'outsider', workspaceId: 'workspace-b', rootId: 'other-root', runId: 'other-run', generation: 'gen-1', grantEpoch: 1,
}

function grant(actor: HostActor, options: Partial<Pick<HostGrant, 'capabilities' | 'readable' | 'shareable'>> = {}): HostGrant {
  return {
    actorId: actor.id,
    workspaceId: actor.workspaceId,
    generation: actor.generation,
    grantEpoch: actor.grantEpoch,
    capabilities: options.capabilities ?? capabilities,
    readable: options.readable ?? [ref, secondRef],
    shareable: options.shareable ?? [ref, secondRef],
  }
}

function call(actor: HostActor, actorGrant: HostGrant, requestId: string, upperBound = 1): HostCall {
  return {
    actor,
    grant: actorGrant,
    operation: { requestId, batchIndex: 0, upperBound },
  }
}

function makeCore(limit = 100, aliceGrant = grant(alice), bobGrant = grant(bob)): MeshCommandCore {
  return new MeshCommandCore({
    workspaceId: 'workspace-a',
    rootId: 'root',
    runId: 'run-1',
    actors: [alice, bob, outsider],
    grants: [aliceGrant, bobGrant, grant(outsider)],
    materials: [material, secondMaterial],
    budgetLimit: limit,
  })
}

function success<T>(result: CommandResult<T>): SuccessResult<T> {
  if (!result.ok) throw new Error(`${result.code}`)
  return result
}

function send(text: string, requestId: string, refs?: readonly FragmentRef[]): [HostCall, Command] {
  const actorGrant = grant(alice)
  return [call(alice, actorGrant, requestId), {
    command: 'contact', action: 'send', to: 'bob', text, ...(refs === undefined ? {} : { refs }),
  }]
}

test('three commands express discovery, reading, contact, invitation, and record progression', () => {
  const core = makeCore()
  const actorGrant = grant(alice)

  const peers = success(core.execute(call(alice, actorGrant, 'discover-peers'), {
    command: 'query', view: 'peers',
  }))
  assert.deepEqual(peers.value.map(row => row.id), ['bob'])

  const pointers = success(core.execute(call(alice, actorGrant, 'discover-materials'), {
    command: 'query', view: 'materials',
  }))
  assert.deepEqual(pointers.value, [ref, secondRef])
  assert.equal('text' in (pointers.value[0] as object), false)

  const opened = success(core.execute(call(alice, actorGrant, 'open-manifest'), {
    command: 'query', view: 'fragment', ref, offset: 0, bytes: 3,
  }))
  assert.equal(opened.value.text, 'yes')
  assert.equal(opened.receipt.state, 'opened')

  const invited = success(core.execute(call(alice, actorGrant, 'invite-bob'), {
    command: 'contact', action: 'invite', question: 'Please inspect the loader.',
  }))
  assert.equal(invited.value.kind, 'invite')
  assert.equal(invited.receipt.state, 'received')

  const task = success(core.execute(call(alice, actorGrant, 'task-create'), {
    command: 'record', action: 'create', subject: 'Check loader', description: 'Compare loader and peer rules.',
  }))
  assert.equal(task.value.kind, 'task')
  assert.equal(task.receipt.state, 'received')
  assert.equal(core.snapshot().effects.length, 2)
})

test('model-provided actor fields cannot change the host-bound sender', () => {
  const core = makeCore()
  const [hostCall, command] = send('hello', 'host-bound')
  const malicious = { ...command, actorId: 'outsider', workspaceId: 'workspace-b' } as Command & Record<string, unknown>
  const result = success(core.execute(hostCall, malicious))
  const effect = core.snapshot().effects.find(row => row.kind === 'send')
  assert.equal(result.receipt.actorId, 'alice')
  assert.equal(effect?.from, 'alice')
})

test('unauthorized fragment reads are refused without a receipt, effect, or budget charge', () => {
  const limited: HostGrant = grant(bob, { capabilities: ['query.materials'] })
  const core = makeCore(4, grant(alice), limited)
  const before = core.snapshot()
  const result = core.execute(call(bob, limited, 'unauthorized-read'), {
    command: 'query', view: 'fragment', ref,
  })
  assert.deepEqual(result, { ok: false, code: 'grant-denied' })
  const after = core.snapshot()
  assert.deepEqual(after.receipts, before.receipts)
  assert.deepEqual(after.effects, before.effects)
  assert.deepEqual(after.budget, before.budget)
})

test('cross-workspace contacts are refused even when the target id is present', () => {
  const core = makeCore()
  const actorGrant = grant(alice)
  const result = core.execute(call(alice, actorGrant, 'cross-workspace'), {
    command: 'contact', action: 'send', to: 'outsider', text: 'should not cross the boundary',
  })
  assert.deepEqual(result, { ok: false, code: 'workspace-mismatch' })
  assert.equal(core.snapshot().effects.length, 0)
})

test('old generation and old grant epoch cannot reuse a prior host call', () => {
  const core = makeCore()
  const oldGrant = grant(alice)
  const oldCall = call(alice, oldGrant, 'stale-call')
  core.rotateActor({ ...alice, generation: 'gen-2', grantEpoch: 2 }, grant({ ...alice, generation: 'gen-2', grantEpoch: 2 }))

  assert.deepEqual(core.execute(oldCall, { command: 'query', view: 'peers' }), {
    ok: false, code: 'stale-generation',
  })

  const current = { ...alice, generation: 'gen-2', grantEpoch: 2 }
  const oldEpochCall = call(current, grant({ ...current, grantEpoch: 1 }), 'stale-epoch')
  assert.deepEqual(core.execute(oldEpochCall, { command: 'query', view: 'peers' }), {
    ok: false, code: 'stale-grant',
  })
})

test('evidence is bound to the current generation and grant epoch', () => {
  const core = makeCore()
  const oldGrant = grant(alice)
  success(core.execute(call(alice, oldGrant, 'old-read'), {
    command: 'query', view: 'fragment', ref, offset: 0, bytes: 3,
  }))

  const current = { ...alice, generation: 'gen-2', grantEpoch: 2 }
  const currentGrant = grant(current)
  core.rotateActor(current, currentGrant)
  assert.deepEqual(core.execute(call(current, currentGrant, 'new-send'), {
    command: 'contact', action: 'send', to: 'bob', text: 'old evidence must not cross the epoch',
    refs: [{ ...ref, start: 0, end: 3 }],
  }), { ok: false, code: 'evidence-not-owned' })
})

test('material pointers never include bodies and opening one fact does not force a second read', () => {
  const core = makeCore()
  const actorGrant = grant(alice)
  const pointers = success(core.execute(call(alice, actorGrant, 'pointers-only'), {
    command: 'query', view: 'materials',
  }))
  assert.deepEqual(pointers.value, [ref, secondRef])
  assert.equal(JSON.stringify(pointers.value).includes(material.text), false)

  const opened = success(core.execute(call(alice, actorGrant, 'short-circuit-or'), {
    command: 'query', view: 'fragment', ref, offset: 0, bytes: 3,
  }))
  const answer = opened.value.text === 'yes' ? true : success(core.execute(call(alice, actorGrant, 'or-second'), {
    command: 'query', view: 'fragment', ref: secondRef,
  })).value.text.includes('yes')
  assert.equal(answer, true)
  assert.deepEqual(core.snapshot().evidence.map(row => row.ref), [ref])
})

test('a citation is refused before opening, then accepted only for the opened range', () => {
  const core = makeCore()
  const actorGrant = grant(alice)
  const citation: FragmentRef = { ...ref, start: 0, end: 3 }
  const before = core.execute(call(alice, actorGrant, 'cite-before-read'), {
    command: 'contact', action: 'send', to: 'bob', text: 'the loader accepts alpha', refs: [citation],
  })
  assert.deepEqual(before, { ok: false, code: 'evidence-not-owned' })

  success(core.execute(call(alice, actorGrant, 'read-before-cite'), {
    command: 'query', view: 'fragment', ref, offset: 0, bytes: 3,
  }))
  const after = success(core.execute(call(alice, actorGrant, 'cite-after-read'), {
    command: 'contact', action: 'send', to: 'bob', text: 'the loader accepts alpha', refs: [citation],
  }))
  assert.equal(after.receipt.state, 'received')
  const effect = core.snapshot().effects.find(row => row.kind === 'send')
  assert.deepEqual(effect && 'refs' in effect ? effect.refs : undefined, [citation])
})

test('delivery, opening, and adoption are separate receipt facts', () => {
  const core = makeCore()
  const actorGrant = grant(alice)
  const bobGrant = grant(bob)
  const result = success(core.execute(call(alice, actorGrant, 'receipt-send'), {
    command: 'contact', action: 'send', to: 'bob', text: 'review this',
  }))
  assert.equal(result.receipt.state, 'received')

  const opened = success(core.advanceReceipt(call(bob, bobGrant, 'bob-view'), result.receipt.key, 'opened'))
  assert.equal(opened.receipt.state, 'opened')
  const adopted = success(core.advanceReceipt(call(bob, bobGrant, 'bob-adopt'), result.receipt.key, 'adopted'))
  assert.equal(adopted.receipt.state, 'adopted')
  assert.deepEqual(core.advanceReceipt(call(alice, actorGrant, 'sender-adopt'), result.receipt.key, 'adopted'), {
    ok: false, code: 'grant-denied',
  })
})

test('record is optional CAS-style status progression with a stale revision refusal', () => {
  const core = makeCore()
  const actorGrant = grant(alice)
  const created = success(core.execute(call(alice, actorGrant, 'task-create-cas'), {
    command: 'record', action: 'create', subject: 'Track review', description: 'Keep the current status explicit.',
  }))
  const claimed = success(core.execute(call(alice, actorGrant, 'task-claim-cas'), {
    command: 'record', action: 'claim', id: created.value.task.id, revision: 0,
  }))
  assert.equal(claimed.value.task.status, 'claimed')
  assert.equal(claimed.value.task.revision, 1)
  assert.deepEqual(core.execute(call(alice, actorGrant, 'task-stale-cas'), {
    command: 'record', action: 'complete', id: created.value.task.id, revision: 0,
  }), { ok: false, code: 'invalid-transition' })
})

test('the host operation tuple is the stable idempotency key and conflicts bind content', () => {
  const core = makeCore()
  const actorGrant = grant(alice)
  const hostCall = call(alice, actorGrant, 'same-operation')
  const first = success(core.execute(hostCall, { command: 'contact', action: 'send', to: 'bob', text: 'one' }))
  const replay = success(core.execute(hostCall, { command: 'contact', action: 'send', to: 'bob', text: 'one' }))
  assert.equal(replay.replay, true)
  assert.equal(replay.receipt.key, first.receipt.key)
  assert.equal(core.snapshot().effects.filter(row => row.kind === 'send').length, 1)

  assert.deepEqual(core.execute(hostCall, { command: 'contact', action: 'send', to: 'bob', text: 'two' }), {
    ok: false, code: 'operation-conflict',
  })
  assert.equal(core.snapshot().effects.filter(row => row.kind === 'send').length, 1)
})

test('unknown settlement is retained and never redispatches on replay', () => {
  const core = makeCore()
  const actorGrant = grant(alice)
  const hostCall = call(alice, actorGrant, 'lost-operation')
  const prepared = success(core.prepare(hostCall, { command: 'contact', action: 'send', to: 'bob', text: 'may have escaped' }))
  const unknown = success(core.settle(prepared.receipt.key, 'unknown'))
  assert.equal(unknown.receipt.state, 'unknown')
  assert.equal(core.snapshot().budget.held, 1)

  const replay = success(core.execute(hostCall, { command: 'contact', action: 'send', to: 'bob', text: 'may have escaped' }))
  assert.equal(replay.replay, true)
  assert.equal(replay.receipt.state, 'unknown')
  assert.equal(core.snapshot().effects.length, 0)
})

test('budget reservation blocks concurrent work and failed settlement releases the hold', () => {
  const core = makeCore(1)
  const actorGrant = grant(alice)
  const first = success(core.prepare(call(alice, actorGrant, 'held'), {
    command: 'contact', action: 'send', to: 'bob', text: 'held',
  }))
  assert.deepEqual(core.snapshot().budget, { limit: 1, held: 1, spent: 0, available: 0 })
  assert.deepEqual(core.prepare(call(alice, actorGrant, 'blocked'), {
    command: 'contact', action: 'send', to: 'bob', text: 'blocked',
  }), { ok: false, code: 'budget-exceeded' })
  success(core.settle(first.receipt.key, 'failed'))
  assert.deepEqual(core.snapshot().budget, { limit: 1, held: 0, spent: 0, available: 1 })
  assert.equal(success(core.prepare(call(alice, actorGrant, 'retry'), {
    command: 'contact', action: 'send', to: 'bob', text: 'retry',
  })).receipt.state, 'pending')
})

test('cancellation is silent for commands that were never admitted', () => {
  const core = makeCore()
  const actorGrant = grant(alice)
  core.cancel()
  const before = core.snapshot()
  const result = core.execute(call(alice, actorGrant, 'after-cancel'), {
    command: 'contact', action: 'send', to: 'bob', text: 'must stay silent',
  })
  assert.deepEqual(result, { ok: false, code: 'cancelled' })
  const after = core.snapshot()
  assert.deepEqual(after.receipts, before.receipts)
  assert.deepEqual(after.effects, before.effects)
  assert.deepEqual(after.budget, before.budget)
})
