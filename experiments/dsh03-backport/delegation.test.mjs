import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const target = process.env.DSH_BACKPORT_TARGET
const rc5 = target === 'rc5'
const skip = target ? false : 'BLOCKED: set DSH_BACKPORT_TARGET in the isolated rc5 or alpha SDK checkout'
const goal = { objective: 'Check delegation', successCriteria: 'Child inherits policy', constraints: 'Scripted model only' }
const task = { task: 'Check policy', context: '' }
const remote = { id: 'remote-test', cwd: '/work' }

async function fixture(t, mount = true) {
  assert.ok(rc5 || target === 'alpha', 'BLOCKED: expected rc5 or alpha')
  const sdk = await import('@deepseek-ai/dsh-subagent/package.json', { with: { type: 'json' } })
  assert.equal(sdk.default.version, rc5 ? '0.3.0-rc.5' : '0.4.0-alpha.2', 'BLOCKED: wrong SDK')
  const { bootKernel, createHostAgent, settle } = await import('../../tests/fixtures/kernel.ts')
  const dir = await mkdtemp(join(tmpdir(), 'atn-policy-'))
  const kernel = await bootKernel(dir)
  const { ctx } = kernel
  t.after(async () => {
    try { await ctx.fiber.dispose() } finally { await rm(dir, { recursive: true, force: true }) }
  })
  if (mount) {
    await ctx.plugin((await import('@deepseek-ai/dsh-fs-local')).default, { cwd: dir })
    await ctx.plugin((await import('@deepseek-ai/dsh-working-directory')).default, { defaultDirectory: dir })
    assert.equal(typeof ctx.workingDirectory.setHost, rc5 ? 'undefined' : 'function')
  }
  const host = await createHostAgent(kernel, 'host')
  const { networkId } = await ctx.atn.start(host, goal)
  // Finish the entry's initial task before measuring any steps attributable to spawn.
  await settle(kernel)
  const created = []
  ctx.on('session/created', session => { created.push(session.id) })
  return { ctx, host, networkId, created, dir }
}

test('local delegation writes the three captured events exactly once', { skip }, async t => {
  const { ctx, host, created } = await fixture(t)
  ctx.provide('permissionPresets', { current: () => 'auto' })
  ctx.provide('sandboxPolicy', { overrideOf: () => 'read-only' })
  ctx.provide('approval', {})
  const { sessionId } = await ctx.atn.spawn(host, task)
  assert.deepEqual(created, [sessionId])
  const events = ctx.agents.get(sessionId).session.snapshotEvents()
  const policy = events.filter(e => ['sandbox/mode', 'approval/policy', 'permission/preset'].includes(e.type))
  assert.deepEqual(policy.map(e => [e.type, e.data]), [
    ['sandbox/mode', { mode: 'read-only', source: 'delegation' }],
    ['approval/policy', { policy: 'never', source: 'delegation' }],
    ['permission/preset', { preset: 'auto' }],
  ])
})

if (rc5 || !target) {
  test('rc.5 keeps custody refusal ahead of an unsupported host', { skip }, async t => {
    const { ctx, host, networkId, created, dir } = await fixture(t)
    const { defineCustodyPolicy } = await import('../../src/information-boundary.ts')
    host.session.append('workspace-root/change', { cwd: dir, host: remote })
    const foreign = 'artifacts/foreign.json'
    ctx.atn.installOutboundPolicy(networkId, defineCustodyPolicy({
      custody: () => [], extractClaims: () => [foreign],
    }))
    const before = structuredClone(await ctx.atn.network(networkId))
    await assert.rejects(ctx.atn.spawn(host, { ...task, task: foreign }), { code: 'evidence-not-owned' })
    assert.deepEqual(created, [])
    assert.deepEqual(await ctx.atn.network(networkId), before)
  })

  test('rc.5 honors a later return to local when the projection is unmounted', { skip }, async t => {
    const { ctx, host, dir, created } = await fixture(t, false)
    host.session.append('workspace-root/change', { cwd: dir, host: remote })
    host.session.append('workspace-root/change', { cwd: dir })
    const { sessionId } = await ctx.atn.spawn(host, task)
    assert.deepEqual(created, [sessionId])
  })

  for (const source of ['directory', 'policy', 'unmounted']) {
    test('rc.5 refuses a remote ' + source + ' before child creation or network writes', { skip }, async t => {
      const { ctx, host, networkId, created, dir } = await fixture(t, source !== 'unmounted')
      if (source === 'policy') {
        const selected = { kind: 'exec-host', ...remote }
        ctx.provide('execHostPolicy', { currentHost: () => selected, allowedHosts: () => [selected] })
      } else {
        host.session.append('workspace-root/change', { cwd: dir, host: remote })
        if (source === 'directory') assert.deepEqual(ctx.workingDirectory.host(host.session), remote)
      }
      const before = structuredClone(await ctx.atn.network(networkId))
      await assert.rejects(ctx.atn.spawn(host, task), { name: 'AtnRefusal', code: 'exec-host-unavailable' })
      assert.deepEqual(created, [])
      assert.deepEqual(await ctx.atn.network(networkId), before)
    })
  }
}
