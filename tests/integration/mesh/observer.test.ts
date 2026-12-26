import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { endpoint, observerHost, target } from './observer-host.ts'

const contacts = [{ from: 'B', to: 'A', acceptedAt: 17 }]
const reads = [{ by: 'A', material: 'manifest', version: '1' }]
const visible = { contacts, reads }

function success(raw: string, value: unknown) {
  assert.doesNotMatch(raw, /PRIVATE-|"(?:total|count|body|text|cursor)"/i)
  assert.deepEqual(JSON.parse(raw), { type: 'server-response', rpcId: 't5', result: { ok: true, value } })
}

function failure(raw: string, code: string) {
  assert.doesNotMatch(raw, /PRIVATE-|"(?:total|count|contacts|reads|value|body|text)"/i)
  const { result } = JSON.parse(raw)
  assert.equal(result.ok, false, raw)
  assert.equal(result.error.code, code, raw)
}

test('T5 transport control — admitted reader reaches the same invocation peer through invoke and RPC', async t => {
  const { ctx, rpc, granted, denied } = await observerHost(t)
  class Probe extends TypertRemoteService {
    constructor(ctx: Context) { super(ctx, 't5Probe') }

    @Remote({ resources: { session: request => request.sessionId } })
    matches(request: typeof target) {
      return this.ctx.invocation?.peer === granted && request.sessionId === target.sessionId
    }
  }
  await ctx.plugin(Probe)
  const args = { request: target }
  assert.equal(await ctx.typertGateway.invoke({ peer: granted, namespace: 't5Probe', method: 'matches', args }), true)
  success(await rpc(granted, args, 't5Probe/matches'), true)
  failure(await rpc(denied, args, 't5Probe/matches'), 'remote-access/denied')
})

test('T5 Gateway — no grant or wrong session is denied before dispatch, without an existence oracle', async t => {
  const { ctx, rpc, denied, granted } = await observerHost(t)
  await assert.rejects(ctx.typertGateway.invoke({
    peer: denied, namespace: 'meshObserver', method: 'snapshot', args: { target },
  }), { code: 'remote-access/denied' })
  const refusal = await rpc(denied)
  failure(refusal, 'remote-access/denied')
  for (const sessionId of ['guessed', 'missing', 'other-workspace']) {
    assert.equal(await rpc(granted, { target: { sessionId } }), refusal)
  }
})

test('T5 Gateway — reject unknown wire fields and client-supplied identity, origin or scope', async t => {
  const { rpc, owner } = await observerHost(t)
  failure(await rpc(owner, { target, peer: 'PRIVATE-PEER' }), 'gateway/arguments-invalid')
  for (const field of ['principal', 'origin', 'loginEpoch', 'workspaceId', 'cursor', 'extra']) {
    failure(await rpc(owner, { target: { ...target, [field]: 'PRIVATE-SPOOF' } }), 'gateway/input-invalid')
  }
})

test('T5 local owner — only accepted contacts and authorized version reads cross the wire', async t => {
  const { ctx, rpc, owner, selected } = await observerHost(t)
  const before = await rpc(owner)
  selected.contacts.splice(1)
  selected.reads.splice(1)
  selected.reads[0].text = 'PRIVATE-CHANGED'
  assert.equal(await rpc(owner), before, 'hidden rows, contents and totals must not affect any reply bytes')
  success(before, visible)
  assert.deepEqual(await ctx.typertGateway.invoke({
    peer: owner, namespace: 'meshObserver', method: 'snapshot', args: { target },
  }), visible)
})

for (const caller of ['remote', 'api', 'unbound', 'old login', 'granted reader'] as const) {
  test(`T5 server — ${caller} gets null even after Gateway admission`, async t => {
    const { ctx, rpc, peer, owner, granted, state } = await observerHost(t)
    if (caller === 'old login') state.loginEpoch++
    const client = caller === 'granted reader' ? granted
      : caller === 'unbound' ? ctx.connection.browserPeer
      : caller === 'old login' ? owner : peer(caller)
    success(await rpc(client), null)
  })
}

test('T5 server — direct call without invocation has no owner authority', async t => {
  const { ctx } = await observerHost(t)
  assert.equal(ctx.invocation, undefined)
  const service = ctx.get('meshObserver') as { snapshot(request: typeof target): Promise<unknown> } | undefined
  assert.equal(await service?.snapshot(target), null)
})

test('T5 server — guessed and absent sessions and a granted ID in a different workspace look alike', async t => {
  const { rpc, owner, selected, records } = await observerHost(t)
  const other = records.get('other-workspace')!
  assert.equal(other.cwd, selected.cwd)
  assert.notEqual(other.workspaceId, selected.workspaceId)
  const missing = await rpc(owner, { target: { sessionId: 'missing' } })
  for (const sessionId of ['guessed', other.sessionId]) {
    assert.equal(await rpc(owner, { target: { sessionId } }), missing)
  }
  success(missing, null)
})

test('T5 server — an authorized lookup cannot return a record for a different session', async t => {
  const { rpc, owner, selected, records } = await observerHost(t)
  records.set(target.sessionId, { ...selected, sessionId: 'A' })
  success(await rpc(owner), null)
})

test('T5 server — malformed display fields cannot carry private data across the wire', async t => {
  const { rpc, owner, selected } = await observerHost(t)
  // Simulate corrupt history in a permitted field, alongside a valid read.
  Object.assign(selected.contacts[0], { acceptedAt: { body: 'PRIVATE-MESSAGE' } })
  success(await rpc(owner), null)
})

test('T5 server — invalid authorized times and blank versions deny the whole projection', async t => {
  const { rpc, owner, selected, bindings } = await observerHost(t)
  for (const acceptedAt of [-1, 8_640_000_000_000_001]) {
    selected.contacts[0].acceptedAt = acceptedAt
    success(await rpc(owner), null)
  }
  selected.contacts[0].acceptedAt = 17
  selected.reads[0].version = ' '
  bindings.get(owner)!.materials.get('manifest')!.add(' ')
  success(await rpc(owner), null)
})

for (const changed of ['loginEpoch', 'grantEpoch'] as const) {
  test(`T5 server — a request dispatched before a ${changed} rotation cannot use the new grant`, async t => {
    const { rpc, owner, state, bindings } = await observerHost(t)
    state.afterRead = () => {
      bindings.get(owner)![changed]++
    }
    success(await rpc(owner), null)
    // A new connection binding alone does not rotate the independent authority.
    success(await rpc(owner), null)
    state[changed]++
    success(await rpc(owner), visible)
  })
}

for (const [revoked, expected] of [
  ['root', null],
  [target.sessionId, null],
  ['B', { contacts: [], reads }],
  ['A', { contacts: [], reads: [] }],
  ['manifest', { contacts, reads: [] }],
] as const) {
  test(`T5 server — reauthorize cached history after revoking ${revoked}`, async t => {
    const { ctx, rpc, owner, bindings, selected } = await observerHost(t)
    const history = structuredClone(selected)
    const first = await rpc(owner)
    const grant = bindings.get(owner)!
    if (revoked === 'manifest') grant.materials.delete('manifest')
    else grant.sessions.delete(revoked)
    ctx.remoteAccess.invalidate()
    const replay = await rpc(owner)
    assert.deepEqual(selected, history, 'filtering must leave source history intact')
    success(first, visible)
    success(replay, expected)
  })
}

for (const change of ['login', 'binding', 'root', 'material'] as const) {
  test(`T5 server — ${change} revoked during asynchronous history load`, async t => {
    const { rpc, owner, bindings, state } = await observerHost(t)
    let revoked = false
    state.afterRead = () => {
      const grant = bindings.get(owner)!
      if (change === 'login') state.loginEpoch++
      if (change === 'binding') bindings.delete(owner)
      if (change === 'root') bindings.set(owner, { ...grant, sessions: new Set(['selected', 'A', 'B']) })
      if (change === 'material') bindings.set(owner, { ...grant, materials: new Map() })
      revoked = true
    }
    success(await rpc(owner), change === 'material' ? { contacts, reads: [] } : null)
    assert.ok(revoked, 'the load must actually cross the revocation point')
  })
}
