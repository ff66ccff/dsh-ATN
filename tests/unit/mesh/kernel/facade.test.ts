import test from 'node:test'
import assert from 'node:assert/strict'
import { meterContext } from '../../../../src/mesh/context-meter.ts'
import {
  SotaMeshKernel, MESH_V2_TOOL_DEFINITIONS, toolSurface, type ControlAction,
} from '../../../../src/mesh/kernel/index.ts'

test('model tool surface has zero solo overhead and bounded UTF-8 schemas plus guidance in every projection', () => {
  const names = ['mesh_look', 'mesh_invite', 'mesh_send', 'mesh_open', 'mesh_task', 'mesh_patch']
  assert.deepEqual(MESH_V2_TOOL_DEFINITIONS.map(tool => tool.name), names)
  for (const team of [true, false]) for (const write of [true, false]) {
    assert.deepEqual(toolSurface('solo', team, write), { tools: [], guidance: '' })
    const { tools, guidance } = toolSurface('mesh', team, write)
    assert.deepEqual(tools.map(tool => tool.name), names.slice(0, team ? write ? 6 : 5 : 4))
    const schema = JSON.stringify(tools)
    const bytes = Buffer.byteLength(schema, 'utf8')
    const rules = Buffer.byteLength(guidance, 'utf8')
    const report = meterContext({ run: 'tools', count: 2, events: [
      { actor: 'a', op: 'dispatch', seq: 1, kind: 'schema', text: schema },
      { actor: 'a', op: 'dispatch', seq: 2, kind: 'prompt', text: guidance },
    ] })
    assert.equal(report.total.contextBytes, bytes + rules)
    assert.deepEqual([bytes, rules], [team ? write ? 2036 : 1709 : 1270, 127])
    assert.ok(bytes <= 4096 && rules <= 256 && bytes + rules <= 4352 && bytes + rules < 7956)
  }
})

const scope = { actorId: 'a', preset: 'sota-mesh-v2' }
const route = { model: 'large', effort: 'high' as const }
const policy = { owns: () => true, verify: () => true, allowRoute: () => true }

test('live ACL filters the board, owner, reverse edges, topology and audit details, including after revocation', () => {
  let enabled = true
  const kernel = new SotaMeshKernel({ ...policy, authorize: (_, permission, id) =>
    enabled && id !== 'hidden' && permission !== 'budget' })
  kernel.roster.spawn('a', 'chat-a', route)
  kernel.roster.spawn('hidden', 'hidden-chat', route)
  kernel.roster.start('hidden')
  kernel.tasks.create('visible')
  kernel.tasks.create('hidden', ['visible'])
  kernel.tasks.claim('visible', 'hidden', 0)
  kernel.board.define('private', ['hidden'])
  kernel.board.post('hidden', { topic: 'private', text: 'hidden content' })
  kernel.board.define('public', ['a'])
  kernel.executeControlAction(scope, { kind: 'postBoard', post: { topic: 'public', text: 'hello' } })
  const view = kernel.getMissionControlSnapshot(scope)
  assert.equal(view.board.length, 1)
  assert.equal(view.tasks[0].owner, null)
  assert.deepEqual(view.tasks[0].blocks, [])
  assert.equal(JSON.stringify(view).includes('hidden'), false)
  assert.throws(() => kernel.executeControlAction(scope, { kind: 'pause', id: 'hidden' }))
  assert.throws(() => kernel.executeControlAction({ ...scope, preset: 'other' }, { kind: 'stopAll' }))
  enabled = false
  assert.throws(() => kernel.getMissionControlSnapshot(scope))
  const actions: ControlAction[] = [
    { kind: 'pause', id: 'a' }, { kind: 'resume', id: 'a' }, { kind: 'retire', id: 'a' },
    { kind: 'wake', id: 'a' }, { kind: 'stopAll' }, { kind: 'overrideRoute', mode: 'mesh' },
    { kind: 'switchModel', id: 'a', route }, { kind: 'postBoard', post: { topic: 'public', text: 'x' } },
    { kind: 'abortMerge', id: 'a' }, { kind: 'approveMerge', id: 'a', review: kernelReview },
  ]
  for (const action of actions) assert.throws(() => kernel.executeControlAction(scope, action), /forbidden/)
  assert.equal(kernel.roster.get('a').state, 'spawning')
})

const kernelReview = { head: 'x', base: 'x', target: 'x', paths: [], tree: 'x', dirty: false, conflicts: false }

test('sleep has no runnable work, mentions and accepted dependencies wake once, controls retain state', () => {
  const kernel = new SotaMeshKernel({ ...policy, authorize: () => true })
  for (const id of ['a', 'b']) {
    kernel.roster.spawn(id, 'chat-' + id, route)
    kernel.roster.start(id)
    kernel.roster.sleep(id)
  }
  kernel.board.define('dev', ['a', 'b'])
  assert.deepEqual(kernel.roster.runnable(), [])
  kernel.executeControlAction(scope, { kind: 'postBoard', post: { topic: 'dev', text: '@b @b' } })
  assert.deepEqual(kernel.processWakes(), ['b'])
  assert.deepEqual(kernel.processWakes(), [])
  kernel.roster.sleep('b')
  kernel.tasks.create('one')
  kernel.tasks.create('two', ['one'])
  kernel.watchTask('b', 'two')
  kernel.tasks.claim('one', 'a', 0)
  kernel.tasks.start('one', 'a', 1)
  kernel.tasks.submit('one', 'a', 2, [{ id: 'proof', version: '1' }])
  assert.deepEqual(kernel.processWakes(), [])
  kernel.tasks.verify('one', 'reviewer', 3)
  assert.deepEqual(kernel.processWakes(), ['b'])
  kernel.executeControlAction(scope, { kind: 'pause', id: 'b' })
  kernel.executeControlAction(scope, { kind: 'switchModel', id: 'b', route: { model: 'small', effort: 'low' } })
  kernel.executeControlAction(scope, { kind: 'resume', id: 'b' })
  assert.equal(kernel.roster.get('b').route.model, 'small')
  assert.equal(kernel.roster.audit()[0].reason, 'operator')
  kernel.executeControlAction(scope, { kind: 'overrideRoute', mode: 'solo' })
  assert.equal(kernel.getMissionControlSnapshot(scope).preference, 'solo')
  kernel.executeControlAction(scope, { kind: 'stopAll' })
  assert.deepEqual(kernel.roster.runnable(), [])
  assert.throws(() => kernel.executeControlAction(scope, { kind: 'wake', id: 'a' }))
})

test('topology feedback ranks visible available peers within the adaptive degree', () => {
  const kernel = new SotaMeshKernel({ ...policy, ceiling: 2, authorize: (_, __, id) => id !== 'e' })
  for (const id of ['a', 'b', 'c', 'd', 'e']) {
    kernel.roster.spawn(id, 'chat-' + id, route)
    kernel.roster.start(id)
  }
  kernel.feedback('e', 99)
  kernel.feedback('d', 2)
  assert.deepEqual(kernel.getMissionControlSnapshot(scope).peers, ['d', 'b'])
  kernel.executeControlAction(scope, { kind: 'retire', id: 'd' })
  assert.deepEqual(kernel.getMissionControlSnapshot(scope).peers, ['b', 'c'])
})

test('a revoked pointer cannot mask another valid wake and a hidden author cannot leak a thread parent', () => {
  const kernel = new SotaMeshKernel({ ...policy, authorize: (_, __, id) => id !== 'hidden',
    canWake: (_, pointer) => pointer !== 'denied' })
  kernel.roster.spawn('a', 'chat-a', route)
  kernel.roster.start('a')
  kernel.roster.sleep('a')
  kernel.tasks.create('one')
  for (const id of ['denied', 'allowed']) {
    kernel.tasks.create(id, ['one'])
    kernel.watchTask('a', id)
  }
  kernel.tasks.claim('one', 'b', 0)
  kernel.tasks.start('one', 'b', 1)
  kernel.tasks.submit('one', 'b', 2, [{ id: 'proof', version: '1' }])
  kernel.tasks.verify('one', 'reviewer', 3)
  assert.deepEqual(kernel.processWakes(), ['a'])
  kernel.board.define('dev', ['a', 'hidden'])
  const parent = kernel.board.post('hidden', { topic: 'dev', text: 'context' })
  kernel.board.post('a', { topic: 'dev', parent: parent.id, text: 'reply' })
  assert.equal(JSON.stringify(kernel.getMissionControlSnapshot(scope)).includes(parent.id), false)
})

test('a budget limit is observable even when the host has no delivery transport', async () => {
  const { ResourceLedger } = await import('../../../../src/mesh/ledger/index.ts')
  const limits = { tokens: 5, requests: 1, derivations: 0, childSlots: 0, externalCost: 0 }
  const ledger = new ResourceLedger({ limits })
  ledger.reserve({ scope: { treeId: 'root', actorId: 'a', runId: 'run' },
    operationId: 'model', kind: 'model.request', payload: {}, upperBound: limits })
  const kernel = new SotaMeshKernel({ ...policy, authorize: () => true, ledger })
  assert.equal(kernel.inspect()[0].kind, 'stop-barrier')
  assert.deepEqual(kernel.getMissionControlSnapshot(scope).budget?.held, limits)
})

test('mission control filters workspace rows and stopAll fences outstanding leases even before spawn', () => {
  const kernel = new SotaMeshKernel({ ...policy, authorize: (_, __, id) => id !== 'hidden',
    workspace: { repo: process.cwd() } })
  const work = kernel.workspaces!
  work.createWorkspace('a', 'inherit')
  work.createWorkspace('hidden', 'inherit')
  work.acquire('a', ['pkg-a/**'])
  work.acquire('hidden', ['pkg-b/**'])
  const view = kernel.getMissionControlSnapshot(scope)
  assert.deepEqual(view.workspaces.map(row => row.id), ['a'])
  assert.equal(JSON.stringify(view).includes(process.cwd()), false)
  kernel.executeControlAction(scope, { kind: 'stopAll' })
  assert.throws(() => work.authorizeWrite('a', 'pkg-a/file'))
  assert.throws(() => work.authorizeWrite('hidden', 'pkg-b/file'))
})
