import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountSidebar } from './fullstack-sidebar.tsx'
import { mission } from './mission-fixture.ts'

const sidebar = { skip: process.env.SIDEBAR_PACKAGE_DIR ? false : 'requires Better Sidebar 0.37.0' }

test('DSH client Gateway mounts the alias, keeps the live roster across public refresh and cancels on exit', sidebar, async t => {
  const calls: string[] = []
  const live = { ...mission(), presetId: 'atn-mesh' }
  const projection = { ...live, roster: [] }
  let cancelled = false
  const h = await mountSidebar(t, 'A', 'atn-mesh', { projection, transport: { rpc: {
    async call(channel, endpoint, payload) {
      calls.push(channel + '/' + endpoint)
      assert.deepEqual(JSON.parse(JSON.stringify(payload)), { args: { sessionId: 'A' } })
      return { ok: true, value: live }
    },
    async *open(channel, endpoint, payload, signal) {
      calls.push(channel + '/' + endpoint)
      assert.deepEqual(JSON.parse(JSON.stringify(payload)), { args: { sessionId: 'A' } })
      yield live
      await new Promise<void>(resolve => signal.addEventListener('abort', () => { cancelled = true; resolve() }, { once: true }))
    },
  } } })
  assert.deepEqual(calls.sort(), ['/api/dsh-atn/getSnapshot', '/api/dsh-atn/subscribe'])
  await h.click('成员')
  assert.match(h.text(), /lab\/base/)
  await h.project(structuredClone(projection))
  assert.match(h.text(), /lab\/base/)
  const readOnly = structuredClone(projection)
  readOnly.capabilities.tierA.remoteControls = false
  await h.project(readOnly)
  assert.doesNotMatch(h.text(), /紧急停止|切换模型/)
  await h.changePreset('standard')
  assert.equal(cancelled, true)
  assert.match(h.text(), /锁定/)
})

for (const source of ['resource', 'observer']) test('a generic Gateway does not displace the legacy ' + source, sidebar, async t => {
  const unexpected: string[] = []
  const h = await mountSidebar(t, 'A', 'autonomous-mesh', {
    resource: source === 'resource' ? { async getSnapshot(id: string) { return mission(id) } } : undefined,
    observer: source === 'observer' ? {
      subscribe: () => () => {},
      snapshot: async () => ({ contacts: [], reads: [{ by: 'reader', material: 'Legacy only', version: '1' }] }),
    } : undefined,
    transport: { rpc: {
      async call(_, endpoint) { unexpected.push(endpoint); return { ok: true, value: null } },
      async *open(_, endpoint) { unexpected.push(endpoint) },
    } },
  })
  assert.deepEqual(unexpected, [])
  assert.match(h.text(), source === 'resource' ? /Independent work/ : /Legacy only/)
})

test('Mesh prefers the single-segment namespace and treats a null Gateway control result as denial', sidebar, async t => {
  const calls: string[] = []
  const view = { ...mission(), presetId: 'mesh-v2' }
  const h = await mountSidebar(t, 'A', 'mesh-v2', {
    namespace: {
      async getSnapshot(id: string) { calls.push(id); return { ok: true, value: view } },
      async executeControl(id: string) { calls.push('control:' + id); return { ok: true, value: null } },
    },
    resource: { async getSnapshot() { calls.push('wrong provider'); return null } },
  })
  assert.deepEqual(calls, ['A'])
  await h.click('切换至 Solo')
  assert.deepEqual(calls, ['A', 'control:A'])
  assert.match(h.text(), /操作失败/)
  await h.changePreset('atn-mesh')
  assert.deepEqual(calls, ['A', 'control:A', 'A'])
  assert.match(h.text(), /锁定/)
  assert.doesNotMatch(h.text(), /Independent work|紧急停止/)
})

test('alias accepts only its own projection and invalidates it on a switch to another Mesh preset', sidebar, async t => {
  const h = await mountSidebar(t, 'A', 'atn-mesh', { projection: { ...mission(), presetId: 'atn-mesh' } })
  assert.match(h.text(), /Independent work/)
  await h.changePreset('mesh-v2')
  assert.match(h.text(), /锁定/)
  assert.doesNotMatch(h.text(), /Independent work/)
})

test('legacy sessions can use the supplied single-segment Typert service without a resource fixture', sidebar, async t => {
  const h = await mountSidebar(t, 'A', 'autonomous-mesh', {
    namespace: { async getSnapshot(id: string) { return { ok: true, value: mission(id) } } },
  })
  assert.match(h.text(), /Independent work/)
})
