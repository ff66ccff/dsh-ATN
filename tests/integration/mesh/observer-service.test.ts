import assert from 'node:assert/strict'
import test from 'node:test'
import { observerHost, target } from './observer-host.ts'

const visible = {
  contacts: [{ from: 'B', to: 'A', acceptedAt: 17 }],
  reads: [{ by: 'A', material: 'manifest', version: '1' }],
}

function reply(value: unknown) {
  return { type: 'server-response', rpcId: 't5', result: { ok: true, value } }
}

test('meshObserver requires a trusted host source and mounts with the runtime', async t => {
  const { ctx, source, rpc, owner } = await observerHost(t, 'unbound')
  assert.equal(ctx.get('meshObserver'), undefined)
  const binding = await ctx.plugin(inner => { inner.provide('meshObserverSource', source) })
  assert.ok(ctx.get('meshObserver'), 'trusted source should activate the production receiver')
  assert.deepEqual(JSON.parse(await rpc(owner)), reply(visible))
  await binding.dispose()
  assert.equal(ctx.get('meshObserver'), undefined)
})

test('production snapshot filters both endpoints and material versions before serialization', async t => {
  const { rpc, selected, owner, bindings, ctx } = await observerHost(t, 'production')
  const before = await rpc(owner)
  assert.deepEqual(JSON.parse(before), reply(visible))
  selected.contacts.push({ ...selected.contacts[0], to: 'PRIVATE-SESSION' })
  selected.reads.push({ ...selected.reads[0], version: 'PRIVATE-VERSION' })
  assert.equal(await rpc(owner), before)
  bindings.get(owner)!.materials.get('manifest')!.clear()
  ctx.remoteAccess.invalidate()
  assert.deepEqual(JSON.parse(await rpc(owner)), reply({ contacts: visible.contacts, reads: [] }))
})

test('production snapshot denies before loading guessed, revoked or stale data', async t => {
  const { rpc, owner, bindings, state } = await observerHost(t, 'production')
  for (const sessionId of ['guessed', 'missing']) {
    assert.deepEqual(JSON.parse(await rpc(owner, { target: { sessionId } })), reply(null))
  }
  const grant = bindings.get(owner)!
  grant.sessions.delete('root')
  assert.deepEqual(JSON.parse(await rpc(owner)), reply(null))
  grant.sessions.add('root')
  state.grantEpoch++
  assert.deepEqual(JSON.parse(await rpc(owner)), reply(null))
  assert.deepEqual(state.loads, [])
})

for (const field of ['sessionId', 'workspaceId', 'cwd', 'rootId', 'runId'] as const) {
  test(`production snapshot rejects cached history with mismatched ${field}`, async t => {
    const { rpc, owner, selected } = await observerHost(t, 'production')
    selected[field] = 'PRIVATE-WRONG-SCOPE'
    assert.deepEqual(JSON.parse(await rpc(owner)), reply(null))
  })
}

for (const field of ['grantEpoch', 'loginEpoch', 'runId', 'workspaceId'] as const) {
  test(`production snapshot cannot cross a live ${field} change, even with a new valid grant`, async t => {
    const { rpc, owner, selected, state, bindings } = await observerHost(t, 'production')
    state.afterRead = () => {
      const grant = bindings.get(owner)!
      if (field === 'runId' || field === 'workspaceId') grant[field] = selected[field] = 'new'
      else grant[field] = ++state[field]
    }
    assert.deepEqual(JSON.parse(await rpc(owner)), reply(null))
    assert.deepEqual(state.loads, [target.sessionId])
    assert.deepEqual(JSON.parse(await rpc(owner)), reply(visible))
  })
}

test('production snapshot hides loader errors and never replays the prior success', async t => {
  const { rpc, owner, state } = await observerHost(t, 'production')
  assert.deepEqual(JSON.parse(await rpc(owner)), reply(visible))
  state.afterRead = () => { throw new Error('PRIVATE-HISTORY') }
  assert.deepEqual(JSON.parse(await rpc(owner)), reply(null))
})
