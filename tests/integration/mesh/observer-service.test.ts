import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import test from 'node:test'
import { observerHost, target } from './observer-host.ts'

const visible = {
  contacts: [{ from: 'B', to: 'A', acceptedAt: 17 }],
  reads: [{ by: 'A', material: 'manifest', version: '1' }],
}

function reply(value: unknown) {
  return { type: 'server-response', rpcId: 't5', result: { ok: true, value } }
}

test('observer host keeps its storage available until disposal completes', async t => {
  const { ctx, agent } = await observerHost(t)
  const scratch = agent.session.header.cwd!
  let presentDuringDisposal = false
  ctx.effect(() => () => { presentDuringDisposal = existsSync(scratch) })
  t.after(() => {
    assert.ok(presentDuringDisposal, 'storage was removed before disposal')
    assert.equal(existsSync(scratch), false)
  })
})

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

test('a versioned view binds the visible revision to the authorized epoch and target', async t => {
  const { rpc, owner, state, bindings, selected } = await observerHost(t)
  const grant = Object.assign(bindings.get(owner)!, { viewEpoch: 'view-1' })
  assert.deepEqual(JSON.parse(await rpc(owner)), reply(null), 'a versioned grant requires marked history')
  const record = Object.assign(selected, { viewEpoch: 'view-1', revision: 5 })
  const before = await rpc(owner)
  assert.deepEqual(JSON.parse(before), reply({
    ...visible, view: { sessionId: target.sessionId, epoch: 'view-1', revision: 5 },
  }))
  record.reads.push({ ...record.reads[0], version: 'PRIVATE-VERSION' })
  assert.equal(await rpc(owner), before)
  state.afterRead = () => { grant.viewEpoch = record.viewEpoch = 'view-2' }
  assert.deepEqual(JSON.parse(await rpc(owner)), reply(null))
  record.viewEpoch = 'view-1'
  assert.deepEqual(JSON.parse(await rpc(owner)), reply(null))
  record.viewEpoch = 'view-2'
  record.revision = -1
  assert.deepEqual(JSON.parse(await rpc(owner)), reply(null))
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

test('production snapshot cancels a pending load across source removal and remount', async t => {
  const { ctx, source, rpc, owner } = await observerHost(t, 'unbound')
  let started!: (signal: AbortSignal) => void
  let resume!: () => void
  const loading = new Promise<AbortSignal>(resolve => { started = resolve })
  const blocked = new Promise<void>(resolve => { resume = resolve })
  const binding = await ctx.plugin(inner => {
    inner.provide('meshObserverSource', {
      ...source,
      async load(sessionId: string, _scope: unknown, signal: AbortSignal) {
        started(signal)
        await blocked
        return source.load(sessionId)
      },
    })
  })
  const pending = rpc(owner)
  const signal = await loading
  try {
    assert.equal(signal.aborted, false)
    await binding.dispose()
    assert.equal(signal.aborted, true)
    await ctx.plugin(inner => { inner.provide('meshObserverSource', source) })
    assert.deepEqual(JSON.parse(await rpc(owner)), reply(visible))
  } finally {
    resume()
  }
  assert.deepEqual(JSON.parse(await pending), reply(null))
})

for (const change of ['origin', 'target', 'sender', 'recipient'] as const) {
  test(`production snapshot rechecks ${change} after loading history`, async t => {
    const { rpc, owner, state, bindings } = await observerHost(t)
    state.afterRead = () => {
      const grant = bindings.get(owner)!
      if (change === 'origin') grant.origin = 'remote'
      else grant.sessions.delete(change === 'target' ? target.sessionId : change === 'sender' ? 'B' : 'A')
    }
    const expected = change === 'sender' ? { contacts: [], reads: visible.reads }
      : change === 'recipient' ? { contacts: [], reads: [] } : null
    assert.deepEqual(JSON.parse(await rpc(owner)), reply(expected))
    assert.deepEqual(state.loads, [target.sessionId])
  })
}

test('host rechecks the live session preset before loading and before releasing a snapshot', async t => {
  const { ctx, agent, state, rpc, owner } = await observerHost(t)
  assert.ok(ctx.get('connection:authentication'))
  assert.equal(agent.session.header.agentPreset, 'standard')
  assert.equal(ctx.agentPresets.presetForSession(agent.session), 'autonomous-mesh')
  assert.deepEqual(JSON.parse(await rpc(owner)), reply(visible))
  await ctx.agentPresets.select(agent, 'standard')
  assert.deepEqual(JSON.parse(await rpc(owner)), reply(null))
  assert.deepEqual(state.loads, [target.sessionId])
  await ctx.agentPresets.select(agent, 'autonomous-mesh')
  state.afterRead = async () => { await ctx.agentPresets.select(agent, 'standard') }
  assert.deepEqual(JSON.parse(await rpc(owner)), reply(null))
  assert.deepEqual(state.loads, [target.sessionId, target.sessionId])
})
