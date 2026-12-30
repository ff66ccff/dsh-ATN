/** Exercise ATN registration against the provider's actual shipped service implementation. */
import { build } from 'esbuild'
import { writeFile, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { verifiedSidebarPackage } from './sidebar-compatibility.mjs'
const { directory, manifest } = await verifiedSidebarPackage()
await mkdir('.artifacts/sidebar-registry', { recursive: true })
const entry = resolve('.artifacts/sidebar-registry/entry.ts')
const output = resolve('.artifacts/sidebar-registry/check.mjs')
await writeFile(entry, `import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { JSDOM } from 'jsdom'
import * as plugin from '../../src/client/index.tsx'
import { createBetterSidebarService } from ${JSON.stringify(resolve(directory, 'src/client/service.ts').replaceAll('\\', '/'))}
import { createSidebarStore } from ${JSON.stringify(resolve(directory, 'src/client/shell/state.ts').replaceAll('\\', '/'))}
const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>')
Object.assign(globalThis, { document: dom.window.document, window: dom.window })
const ctx = new Context()
const store = createSidebarStore()
const service = createBetterSidebarService(store)
assert.equal(service.version, ${JSON.stringify(manifest.version)}, 'Service implementation must match the verified manifest')
assert.ok(service.features.includes('agentCardBadges'))
assert.equal(typeof service.registerAgentCardBadge, 'function')
const notifications: number[] = []
const unsubscribe = service.subscribe(() => notifications.push(service.getTabs().length))
ctx.provide('betterSidebar', service)
ctx.provide('slots', { inject: (_key, callback) => ctx.effect(callback), register: () => () => {} })
ctx.provide('locale', { register: () => () => {}, bind: () => key => key })
const byId = {
  'atn-session': { projectionValues: { agentPreset: 'atn' } },
  'cce-session': { projectionValues: { agentPreset: 'cce' } },
  'vaf-session': { projectionValues: { agentPreset: 'vaf' } },
  'other-session': { projectionValues: { agentPreset: 'ptc' } },
  'second-session': { projectionValues: { agentPreset: 'ptc' } },
}
const listeners = new Set<() => void>()
ctx.provide('sessions', { list: {
  getSnapshot: () => ({ byId }),
  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
} })
function setPreset(preset: string, id: keyof typeof byId = 'other-session') {
  byId[id].projectionValues.agentPreset = preset
  for (const notify of [...listeners]) notify()
}
let modelCalls = 0
const noModel = () => { modelCalls++; throw new Error('Registration must not call a model') }
ctx.provide('llm', { prepareCall: noModel, stream: noModel, listModels: noModel })
let rpcCalls = 0
ctx.provide('connection', { rpc: { call: async () => { rpcCalls++; throw new Error('Registration must not fetch') } } })
try {
  const fiber = await ctx.plugin(plugin)
  assert.equal(service.getTabs().length, 3)
  const tab = service.getTab('atn-network')!
  assert.equal(tab.id, 'atn-network')
  assert.equal(tab.single, true)
  assert.equal('bottomOnly' in tab, false, 'ATN must remain available to the native right Sidebar')
  assert.equal(tab.available?.(ctx, { sessionId: 'atn-session' }, store.getSnapshot().state), true)
  assert.equal(tab.available?.(ctx, { sessionId: 'other-session' }, store.getSnapshot().state), false)
  assert.equal(tab.available?.(ctx, { sessionId: 'missing-session' }, store.getSnapshot().state), false)
  const cce = service.getTab('cce-mesh')!
  assert.equal(cce.id, 'cce-mesh')
  assert.equal(cce.single, true)
  assert.equal('bottomOnly' in cce, false, 'CCE must remain available to the native right Sidebar')
  assert.equal(cce.available?.(ctx, { sessionId: 'cce-session' }, store.getSnapshot().state), true)
  assert.equal(cce.available?.(ctx, { sessionId: 'other-session' }, store.getSnapshot().state), false)
  const vaf = service.getTab('vaf-control-plane')!
  assert.equal(vaf.id, 'vaf-control-plane')
  assert.equal(vaf.single, true)
  assert.equal('bottomOnly' in vaf, false, 'VAF must remain available to the native right Sidebar')
  assert.equal(vaf.available?.(ctx, { sessionId: 'vaf-session' }, store.getSnapshot().state), true)
  assert.equal(vaf.available?.(ctx, { sessionId: 'other-session' }, store.getSnapshot().state), false)
  assert.equal(vaf.available?.(ctx, { sessionId: 'missing-session' }, store.getSnapshot().state), false)
  assert.throws(() => service.registerTab(tab), /already registered/)
  assert.throws(() => service.registerTab(cce), /already registered/)
  assert.throws(() => service.registerTab(vaf), /already registered/)
  assert.deepEqual(notifications, [1, 2, 3])
  assert.equal(service.getTab('dsh-atn:mesh'), undefined)
  setPreset('autonomous-mesh')
  const mesh = service.getTab('dsh-atn:mesh')!
  assert.equal(mesh.single, true)
  assert.equal('bottomOnly' in mesh, false)
  assert.equal('hidden' in mesh, false)
  assert.equal(mesh.available(ctx, { sessionId: 'other-session' }, store.getSnapshot().state), true)
  for (const sessionId of ['atn-session', 'cce-session', 'vaf-session', 'missing-session']) {
    assert.equal(mesh.available(ctx, { sessionId }, store.getSnapshot().state), false)
  }
  assert.throws(() => service.registerTab({ ...mesh }), /already registered/)
  assert.equal(service.getTab(mesh.id), mesh)
  setPreset('autonomous-mesh', 'second-session')
  setPreset('ptc')
  assert.equal(service.getTab(mesh.id), mesh)
  assert.equal(mesh.available(ctx, { sessionId: 'other-session' }, store.getSnapshot().state), false)
  assert.equal(mesh.available(ctx, { sessionId: 'second-session' }, store.getSnapshot().state), true)
  setPreset('ptc', 'second-session')
  assert.equal(service.getTab(mesh.id), undefined)
  assert.equal(mesh.available(ctx, { sessionId: 'other-session' }, store.getSnapshot().state), false)
  assert.deepEqual(notifications, [1, 2, 3, 4, 3])
  await fiber.dispose()
  assert.equal(service.getTabs().length, 0)
  assert.equal(listeners.size, 0)
  assert.deepEqual(notifications.slice(-3), [2, 1, 0])
  await ctx.plugin(plugin)
  assert.equal(service.getTabs().length, 3)
  setPreset('autonomous-mesh')
  assert.deepEqual(notifications.slice(-4), [1, 2, 3, 4])
  const four = service.getTabs().map(tab => tab.id)
  assert.deepEqual([...four].sort(), ['atn-network', 'cce-mesh', 'dsh-atn:mesh', 'vaf-control-plane'])
  setPreset('mesh-v3', 'second-session')
  const v3 = service.getTab('dsh-atn:mesh-v3')!
  assert.equal(v3.single, true)
  assert.equal('bottomOnly' in v3, false)
  assert.equal(v3.available(ctx, { sessionId: 'second-session' }, store.getSnapshot().state), true)
  for (const sessionId of ['atn-session', 'cce-session', 'vaf-session', 'other-session', 'missing-session']) {
    assert.equal(v3.available(ctx, { sessionId }, store.getSnapshot().state), false)
  }
  assert.throws(() => service.registerTab({ ...v3 }), /already registered/)
  const tabIds = service.getTabs().map(tab => tab.id)
  assert.deepEqual([...tabIds].sort(), ['atn-network', 'cce-mesh', 'dsh-atn:mesh', 'dsh-atn:mesh-v3', 'vaf-control-plane'])
  setPreset('ptc', 'second-session')
  assert.equal(service.getTab(v3.id), undefined)
  setPreset('mesh-v3', 'second-session')
  assert.equal(service.getTabs().length, 5)
  assert.equal(modelCalls, 0)
  assert.equal(rpcCalls, 0)
  console.log('SIDEBAR_REAL_REGISTRY '+JSON.stringify({
    version: service.version, registered: true, tabIds, duplicateRejected: true, disposed: true, remounted: true,
    presetGating: true, mixedSessions: true, registryNotifications: true, bottomOnly: false, rpcCalls, modelCalls,
    implementationBasis: 'provider src/client/service.ts and src/client/shell/state.ts',
    hostUi: 'fixture-only; not rendered', hostActivation: 'not-tested-by-this-check',
  }))
} finally { unsubscribe(); await ctx.fiber.dispose(); dom.window.close() }
`)
await build({ entryPoints: [entry], outfile: output, bundle: true, format: 'esm', platform: 'node',
  packages: 'external', jsx: 'automatic', alias: {
    '@deepseek-ai/dsh-client-ui-primitives/client': resolve('tests/client/modal-fixture.tsx'),
    '@deepseek-ai/dsh-client-ui-primitives': resolve('tests/client/modal-fixture.tsx'),
  } })
const child = spawn(process.execPath, [output], { stdio: 'inherit' })
await new Promise((done, reject) => { child.on('error', reject); child.on('exit', code => { process.exitCode = code ?? 1; done() }) })
