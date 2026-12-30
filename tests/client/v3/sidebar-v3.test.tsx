import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { test, type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import * as Gateway from '@deepseek-ai/dsh-api-gateway/client'
import { installConnection } from '@deepseek-ai/dsh-client-connection/client'
import * as Typert from '@deepseek-ai/dsh-typert-registry/client'
import type { TabDescriptor } from 'dsh-better-sidebar/client/service'
import { JSDOM } from 'jsdom'
import { act, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { loadSidebar, type Registry } from '../mesh/registry.ts'
import { registerMeshV3Sidebar } from '../../../src/client/v3/index.tsx'
import type { MeshV3Remote } from '../../../src/client/v3/MeshV3Session.tsx'
import type { Control, Snapshot } from '../../../src/client/v3/types.ts'

const tabId = 'dsh-atn:mesh-v3'
const preset = 'mesh-v3'
const sidebarDir = process.env.SIDEBAR_PACKAGE_DIR

function view(sessionId = 'A', rev = 7, cursor = 'end:z'): Snapshot {
  return {
    scopeId: 'scope-' + sessionId, epoch: 3, rev, cursor,
    items: [
      { id: 'criterion-' + sessionId, weight: 3, status: 'accepted', dependenciesValid: true, revertWindow: 'open' },
      { id: 'lint', weight: 2, status: 'reverted', dependenciesValid: false, revertWindow: 'closed' },
    ],
    summary: {
      runId: 'run-' + sessionId, state: 'running', partial: false,
      acceptedWeight: 3, eligibleWeight: 8, revertedWeight: 2, failedCount: 1, blockedCount: 2,
      uncached: 40, read: 50, write: 10, output: 20, total: 120, usageCoverage: 1, held: 900,
      equivalentTokens: 60, observedCost: 0.25, priceVersion: 'tariff-6', p95Ms: 184,
      tier: 2, modelVersion: 'pro-r4', stage: 'repair', policyVersion: 'policy-r3',
      reason: '升级以修复跨模块冲突', rho: 0.012, predictedDeltaY: 2, predictedDeltaT: 95,
      scoreLCB: -0.4, observedDeltaY: 1, observedDeltaT: 112,
      prefixClass: 'stable-8', initTokens: 21, replayTokens: 42, refTokens: 13, fetchTokens: 24,
      consumerCount: 4, attribution: 'exclusive',
      attempts: 9, unknownCount: 1, readyCount: 4, activeCount: 2, sleepCalls: 0,
      leaseConflicts: 6, staleRejects: 7, reviewOutcome: 'pending',
      actions: ['pause', 'resume', 'abort', 'stop', 'approve', 'restrictRoute'],
      allowedRoutes: ['flash', 'pro'],
      review: { id: 'change-' + sessionId, rev: 4, changeSummary: '修订验收清单', checksVersion: 'suite-2' },
    },
  }
}

function initial(id = 'A') {
  const s = view(id, 0)
  Object.assign(s.summary, { runId: '', state: 'idle', actions: ['start'], review: undefined })
  return s
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function feed() {
  let next = deferred<IteratorResult<unknown>>()
  return {
    disposed: false,
    push(value: unknown) {
      next.resolve({ done: false, value })
      next = deferred<IteratorResult<unknown>>()
    },
    dispose() {
      this.disposed = true
      next.resolve({ done: true, value: undefined })
    },
    [Symbol.asyncIterator]() { return { next: () => next.promise } },
  }
}

async function setup(t: TestContext, options: {
  native?: boolean
  noSidebar?: boolean
  noSession?: boolean
  read?: (id: string) => unknown
  control?: (action: Control) => unknown
} = {}) {
  const tabs = new Map<string, TabDescriptor>()
  const local: Registry = {
    getTab: id => tabs.get(id),
    registerTab(tab) {
      assert.equal(tabs.size, 0)
      tabs.set(tab.id, tab)
      return () => { tabs.delete(tab.id) }
    },
  }
  const { store, service } = options.native ? await loadSidebar(sidebarDir!) : { store: {}, service: local }
  const dom = new JSDOM('<main></main>', { url: 'http://localhost/' })
  const originalFormData = globalThis.FormData
  Object.assign(globalThis, { window: dom.window, document: dom.window.document,
    FormData: dom.window.FormData, IS_REACT_ACT_ENVIRONMENT: true })
  const main = document.querySelector('main')!
  const root = createRoot(main)
  const ctx = new Context()
  const byId = {
    A: { projectionValues: { agentPreset: options.noSession ? 'standard' : preset } },
    B: { projectionValues: { agentPreset: 'mesh-v2' } },
  }
  const list = { byId, ids: ['A', 'B'], phase: 'ready' }
  const listeners = new Set<() => void>()
  const notify = () => { for (const fn of [...listeners]) fn() }
  ctx.provide('sessions', { list: {
    getSnapshot: () => list,
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } },
  } })
  type Banner = ComponentType<{ sessionId: string }>
  let banner: Banner | undefined
  ctx.provide('slots', {
    inject: (slot: string, add: () => () => void) => {
      assert.equal(slot, 'conversation.session.header.actions')
      return add()
    },
    register: (_slot: unknown, component: Banner) => {
      banner = component
      return () => { banner = undefined }
    },
  })
  if (!options.noSidebar) ctx.provide('betterSidebar', service)
  const reads: string[] = []
  const streams: ReturnType<typeof feed>[] = []
  const subscriptions: string[][] = []
  const commands: Control[] = []
  const calls: [string, unknown][] = []
  let cancelled = false
  const remote = {
    async snapshot(id: string) {
      reads.push(id)
      return { ok: true, value: options.read ? await options.read(id) : view(id) }
    },
    subscribe(id: string, cursor: string) {
      subscriptions.push([id, cursor])
      const stream = feed()
      streams.push(stream)
      return stream
    },
    async control(...params: Parameters<MeshV3Remote['control']>) {
      const [sessionId, runId, expectedRev, epoch, opId, type, args] = params
      const action = { sessionId, runId, expectedRev, epoch, opId, type, args } as Control
      commands.push(action)
      return options.control ? options.control(action) : { ok: true, value: { ok: true } }
    },
  }
  if (options.native) {
    installConnection(ctx, { interactions: 'none', transport: { rpc: {
      async call(channel, endpoint, payload) {
        calls.push([channel + '/' + endpoint, payload])
        return { ok: true, value: endpoint === 'meshv3/snapshot' ? view() : { ok: true } }
      },
      async *open(channel, endpoint, payload, signal) {
        calls.push([channel + '/' + endpoint, payload])
        yield { ...view('A', 8, 'new'), prevCursor: 'end:z' }
        await new Promise<void>(done => signal.addEventListener('abort', () => { cancelled = true; done() }, { once: true }))
      },
    } } })
    await ctx.plugin(Typert)
    await ctx.plugin(Gateway)
  }
  const removeRemote = options.native ? undefined : ctx.provide('remote:meshv3', remote)
  const tab = () => service.getTab(tabId)
  t.after(async () => {
    await act(async () => root.unmount())
    await ctx.fiber.dispose()
    dom.window.close()
    globalThis.FormData = originalFormData
    for (const name of ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT']) Reflect.deleteProperty(globalThis, name)
    assert.equal(listeners.size, 0)
    assert.ok(streams.every(s => s.disposed))
    assert.equal(tab(), undefined)
    assert.equal(banner, undefined)
  })
  const fiber = await ctx.plugin({ apply: registerMeshV3Sidebar })
  assert.deepEqual([calls, reads, subscriptions, commands], [[], [], [], []])
  const find = (name: string) => [...main.querySelectorAll('button')].find(b => b.textContent?.trim() === name)
  function button(name: string) {
    const b = find(name)
    assert.ok(b, 'missing ' + name)
    return b
  }
  return {
    ctx, main, tab, list, notify, reads, subscriptions, streams, commands, calls, find, button, fiber, removeRemote,
    cancelled: () => cancelled, text: () => main.textContent ?? '', banner: () => banner,
    installSidebar: () => ctx.provide('betterSidebar', service),
    async header(sessionId: string) {
      const Header = banner
      assert.ok(Header)
      await act(async () => root.render(<Header sessionId={sessionId} />))
    },
    async show(id: string | { sessionId: string } = 'A', visible = true) {
      const Tab = tab()?.component
      assert.ok(Tab)
      const scope = typeof id === 'string' ? { sessionId: id } : id
      await act(async () => root.render(<Tab ctx={ctx} store={store} scope={scope}
        tab={{ id: 'page', title: 'Mesh', type: tabId }} visible={visible} />))
    },
    click: (name: string) => act(async () => {
      const b = button(name)
      assert.ok(!b.disabled, 'disabled ' + name)
      b.click()
    }),
    field: (name: string) => {
      const field = main.querySelector<HTMLInputElement>('input[aria-label="' + name + '"]')
      assert.ok(field, 'missing ' + name)
      return field
    },
    push: (value: unknown) => act(async () => { streams.at(-1)!.push(value) }),
  }
}

test('real Sidebar 0.37.0 + Typert Gateway mount, named arguments, streamed rev and synchronous release',
  { skip: !sidebarDir }, async t => {
    const h = await setup(t, { native: true })
    const tab = h.tab()!
    assert.equal(tab.single, true)
    assert.equal('bottomOnly' in tab, false)
    assert.equal(tab.available?.(h.ctx, { sessionId: 'A' }, {}), true)
    assert.equal(tab.available?.(h.ctx, { sessionId: 'B' }, {}), false)
    await h.show('B')
    await h.show('A', false)
    assert.deepEqual(h.calls, [])
    await h.show()
    assert.match(h.text(), /criterion-A/)
    await h.click('可靠性')
    await h.click('暂停')
    const calls = JSON.parse(JSON.stringify(h.calls))
    assert.deepEqual(calls.slice(0, 2), [
      ['/api/meshv3/snapshot', { args: { sessionId: 'A' } }],
      ['/api/meshv3/subscribe', { args: { sessionId: 'A', cursor: 'end:z' } }],
    ])
    assert.equal(calls.length, 3)
    assert.equal(calls[2][0], '/api/meshv3/control')
    const { opId, ...request } = calls[2][1].args
    assert.ok(opId)
    assert.deepEqual(request, { sessionId: 'A', runId: 'run-A', epoch: 3, expectedRev: 8, type: 'pause', args: {} })
    await h.show('A', false)
    assert.ok(h.cancelled())
    await act(async () => { await h.fiber.dispose() })
    assert.equal(h.tab(), undefined)
  })

test('late service replaces eligible-only header, idle or retained rows do not register', async t => {
  const h = await setup(t, { noSidebar: true, noSession: true })
  assert.equal(h.banner(), undefined)
  h.list.byId.A.projectionValues.agentPreset = preset
  h.notify()
  await h.header('B')
  assert.equal(h.text(), '')
  await h.header('A')
  assert.match(h.text(), /Better Sidebar 0\.37\.0/)
  await act(async () => { h.installSidebar() })
  assert.equal(h.banner(), undefined)
  assert.ok(h.tab())
  await act(async () => { h.list.ids = ['B']; h.notify() })
  assert.equal(h.tab(), undefined)
  assert.deepEqual(h.reads, [])
})

test('scope switch clears the checklist and draft, hiding releases the subscription', async t => {
  const h = await setup(t, { read: initial })
  h.list.byId.B.projectionValues.agentPreset = preset
  h.notify()
  await h.show()
  await h.click('可靠性')
  h.field('验收项 ID').value = 'draft'
  await h.show('B')
  assert.ok(h.streams[0].disposed)
  assert.doesNotMatch(h.text(), /criterion-A/)
  assert.match(h.text(), /criterion-B/)
  await h.click('可靠性')
  assert.equal(h.field('验收项 ID').value, '')
  await h.show('B', false)
  assert.ok(h.streams[1].disposed)
  assert.equal(h.text(), '')
})

test('regaining the same preset in one batch cannot revive an earlier grant or confirmation', async t => {
  const h = await setup(t)
  await h.show()
  await h.click('可靠性')
  await h.click('中止')
  await act(async () => {
    for (const value of ['standard', preset]) {
      h.list.byId.A.projectionValues.agentPreset = value
      h.notify()
    }
  })
  assert.ok(h.streams[0].disposed)
  assert.ok(!h.find('确认中止'))
  assert.equal(h.reads.length, 2)
  await act(async () => { await h.removeRemote!() })
  assert.ok(h.streams[1].disposed)
  assert.doesNotMatch(h.text(), /criterion-A/)
})

test('a late snapshot rechecks a mutated scope even without a list notification', async t => {
  const wait = deferred<Snapshot>()
  const h = await setup(t, { read: () => wait.promise })
  const scope = { sessionId: 'A' }
  await h.show(scope)
  scope.sessionId = 'B'
  await act(async () => wait.resolve(view()))
  assert.deepEqual(h.subscriptions, [])
  assert.doesNotMatch(h.text(), /criterion-A/)
})

test('silent preset loss on frame immediately purges details and blocks later callbacks', async t => {
  const h = await setup(t)
  await h.show()
  h.list.byId.A.projectionValues.agentPreset = 'standard'
  await h.push({ ...view('A', 8, 'next'), prevCursor: 'end:z' })
  assert.ok(h.streams[0].disposed)
  assert.doesNotMatch(h.text(), /criterion-A/)
})

for (const mutate of ['scope', 'preset']) test('dispatch rechecks live ' + mutate + ' before confirmation', async t => {
  const h = await setup(t)
  const scope = { sessionId: 'A' }
  await h.show(scope)
  await h.click('可靠性')
  await h.click('紧急停止')
  if (mutate === 'scope') scope.sessionId = 'B'
  else h.list.byId.A.projectionValues.agentPreset = 'mesh-v2'
  await h.click('确认停止')
  assert.equal(h.commands.length, 0)
  assert.doesNotMatch(h.text(), /run-A|确认停止/)
  assert.ok(h.streams[0].disposed)
})

test('duplicate, older epoch/rev and opaque cursor gap trigger exactly one full resync', async t => {
  const recovered = view('A', 14, 'fresh:?')
  recovered.items[0].id = 'recovered'
  const next = deferred<Snapshot>()
  let n = 0
  const h = await setup(t, { read: () => ++n === 1 ? view() : next.promise })
  await h.show()
  const advance = view('A', 10, 'a')
  advance.items[0].id = 'newer'
  await h.push({ ...advance, prevCursor: 'end:z' })
  await h.push({ ...advance, prevCursor: 'end:z' })
  await h.push({ ...view('A', 9, 'x'), prevCursor: 'bad' })
  await h.push({ ...view('A', 99, 'x'), epoch: 2, prevCursor: 'bad' })
  assert.match(h.text(), /newer/)
  assert.equal(h.reads.length, 1)
  await h.push({ ...view('A', 12, 'third'), prevCursor: 'missing' })
  assert.ok(h.streams[0].disposed)
  assert.equal(h.reads.length, 2)
  assert.doesNotMatch(h.text(), /newer|criterion-A/)
  await act(async () => next.resolve(recovered))
  assert.match(h.text(), /recovered/)
  assert.deepEqual(h.subscriptions, [['A', 'end:z'], ['A', 'fresh:?']])
  await h.push(null)
  assert.ok(h.streams[1].disposed)
  assert.doesNotMatch(h.text(), /recovered/)
})

test('new epoch requires a fresh grant and rejects a rollback snapshot', async t => {
  const h = await setup(t)
  await h.show()
  await h.push({ ...view('A', 1), epoch: 4, prevCursor: 'end:z' })
  assert.equal(h.reads.length, 2)
  assert.equal(h.subscriptions.length, 1)
  assert.doesNotMatch(h.text(), /criterion-A/)
})

test('foreign, malformed or denied data never reaches the panel', async t => {
  const h = await setup(t, { read: () => ({ ...view(), sessionId: 'B', authorized: false }) })
  await h.show()
  assert.doesNotMatch(h.text(), /criterion-A|run-A/)
  assert.deepEqual(h.subscriptions, [])
})

test('delivery, ledger, routing, attribution and reliability are separate views', async t => {
  const h = await setup(t)
  await h.show()
  assert.equal(h.main.querySelectorAll('[role=tab]').length, 5)
  assert.match(h.text(), /已验收.*3.*可验收.*8.*已回退.*2.*失败.*1.*阻塞.*2/)
  assert.match(h.text(), /criterion-A.*权重.*3.*依赖有效.*观察中.*lint.*依赖失效.*观察窗结束/)
  await h.click('效率')
  assert.match(h.text(), /U.*40.*H.*50.*W.*10.*O.*20/)
  assert.match(h.text(), /25,?000/)
  for (const label of ['60', '0.05', '12', 'tariff-6', '0.25', '184', '900']) assert.ok(h.text().includes(label))
  await h.click('路由')
  assert.match(h.text(), /DeepSeek Pro.*pro-r4.*repair.*policy-r3/)
  assert.match(h.text(), /升级以修复跨模块冲突/)
  assert.match(h.text(), /0\.012/)
  assert.match(h.text(), /预测.*实测.*ΔY.*2.*1.*ΔT.*95.*112/)
  assert.match(h.text(), /-0\.4/)
  await h.click('上下文')
  assert.match(h.text(), /stable-8.*50%/)
  assert.match(h.text(), /互斥.*21.*42.*13.*24.*4/)
  await h.click('可靠性')
  assert.match(h.text(), /待核实.*1.*不自动重试/)
  assert.match(h.text(), /等待.*0.*LLM/)
  assert.match(h.text(), /尝试.*9.*就绪.*4.*活跃.*2.*租约冲突.*6.*过期拒绝.*7.*pending/)
})

for (const scenario of ['missing', 'partial', 'zero', 'mismatch', 'no detail']) {
  test('efficiency is conservative under ' + scenario, async t => {
    const s = view()
    if (scenario === 'partial') s.summary.partial = true
    if (scenario === 'missing') Object.assign(s.summary, { usageCoverage: 0.8, totalRange: [120, 220] })
    if (scenario === 'zero') Object.assign(s.summary, { uncached: 0, read: 0, write: 0, output: 0, total: 0 })
    if (scenario === 'mismatch') s.summary.total = 500
    if (scenario === 'no detail') s.summary.read = null
    s.summary.attribution = 'estimate'
    s.summary.sleepCalls = 2
    const h = await setup(t, { read: () => s })
    await h.show()
    if (scenario === 'partial') assert.match(h.text(), /局部视图/)
    await h.click('效率')
    if (scenario === 'no detail') assert.match(h.text(), /25,?000/)
    else {
      assert.doesNotMatch(h.text(), /25,?000|0\.05|NaN|Infinity/)
      assert.match(h.text(), /Y\/T.*N\/A.*Y\/T.*N\/A.*Y\/C.*N\/A/)
    }
    if (scenario === 'missing') assert.match(h.text(), /80%.*120.*220/)
    if (scenario === 'zero') assert.match(h.text(), /确定性完成量/)
    await h.click('上下文')
    assert.match(h.text(), /估算/)
    if (scenario !== 'partial') assert.match(h.text(), /命中率.*N\/A/)
    await h.click('可靠性')
    assert.match(h.text(), /异常.*2.*LLM/)
  })
}

test('start freezes a positive criterion with empty run and rev zero', async t => {
  const h = await setup(t, { read: initial })
  await h.show()
  await h.click('可靠性')
  await h.click('启动')
  assert.equal(h.commands.length, 0)
  h.field('验收项 ID').value = 'outcome-1'
  h.field('权重').value = '2'
  await h.click('启动')
  const { opId, ...action } = h.commands[0]
  assert.ok(opId)
  assert.deepEqual(action, { type: 'start', args: { criteria: [{ id: 'outcome-1', weight: 2 }] },
    runId: '', expectedRev: 0, epoch: 3, sessionId: 'A' })
})

test('stop needs explicit confirmation but never queues behind a pending resume', async t => {
  const held = deferred<unknown>()
  const h = await setup(t, { control: () => held.promise })
  await h.show()
  await h.click('可靠性')
  await h.click('恢复')
  await h.click('紧急停止')
  assert.equal(h.commands.length, 1)
  await h.click('确认停止')
  assert.deepEqual(h.commands.map(c => c.type), ['resume', 'stop'])
  assert.notEqual(h.commands[0].opId, h.commands[1].opId)
  await act(async () => held.resolve({ ok: true, value: { ok: true } }))
})

test('route can only shrink and abort can be cancelled before committing', async t => {
  const h = await setup(t)
  await h.show()
  await h.click('可靠性')
  await h.click('中止')
  await h.click('取消')
  assert.equal(h.commands.length, 0)
  await act(async () => h.field('保留 pro').click())
  await h.click('限制路由')
  assert.equal(h.commands.length, 0)
  await h.click('确认限制')
  assert.equal(h.commands[0].type, 'restrictRoute')
  assert.deepEqual(h.commands[0].args, { allowedRoutes: ['flash'] })
  await h.push({ ...view('A', 8, 'new'), prevCursor: 'end:z' })
  await h.click('中止')
  await h.click('确认中止')
  assert.equal(h.commands[1].type, 'abort')
  assert.equal(h.commands[1].expectedRev, 8)
})

test('approve requires an explicit read and is invalidated by a newer revision', async t => {
  let s = view()
  const h = await setup(t, { read: () => s })
  await h.show()
  await h.click('可靠性')
  assert.ok(!h.find('确认批准'))
  await h.click('读取审查')
  assert.equal(h.reads.length, 2)
  assert.match(h.text(), /修订验收清单.*suite-2/)
  assert.ok(h.find('确认批准'))
  s = view('A', 8, 'next')
  await h.push({ ...s, prevCursor: 'end:z' })
  assert.ok(!h.find('确认批准'))
  assert.doesNotMatch(h.text(), /修订验收清单/)
  assert.equal(h.commands.length, 0)
})

test('409 refreshes the exact read revision without replaying approval or rendering host errors', async t => {
  let calls = 0
  const h = await setup(t, {
    read: () => ++calls < 3 ? view() : view('A', 11, 'new'),
    control: () => ({ ok: false, error: { status: 409, message: 'internal-detail' } }),
  })
  await h.show()
  await h.click('可靠性')
  await h.click('读取审查')
  await h.click('确认批准')
  assert.equal(h.commands.length, 1)
  const { opId, ...approve } = h.commands[0]
  assert.ok(opId)
  assert.deepEqual(approve, { sessionId: 'A', runId: 'run-A', expectedRev: 7, epoch: 3,
    type: 'approve', args: { reviewId: 'change-A', reviewRev: 4 } })
  assert.equal(h.reads.length, 3)
  assert.deepEqual(h.subscriptions[1], ['A', 'new'])
  assert.match(h.text(), /冲突/)
  assert.doesNotMatch(h.text(), /internal-detail|确认批准/)
  assert.ok(h.streams[0].disposed)
})

test('a control denial clears the entire grant', async t => {
  const h = await setup(t, { control: () => ({ ok: true, value: null }) })
  await h.show()
  await h.click('可靠性')
  await h.click('暂停')
  assert.doesNotMatch(h.text(), /run-A|暂停|中止/)
  assert.ok(h.streams[0].disposed)
})

test('an internal tab render rechecks a silent preset change before exposing review details', async t => {
  const h = await setup(t)
  await h.show()
  h.list.byId.A.projectionValues.agentPreset = 'standard'
  await h.click('可靠性')
  assert.doesNotMatch(h.text(), /run-A|读取审查|criterion-A/)
  assert.ok(h.streams[0].disposed)
})

test('public availability denial invalidates the grant without reading any projected detail', async t => {
  const h = await setup(t)
  await h.show()
  await h.click('可靠性')
  await h.click('读取审查')
  const projection = { state: 'ready', values: { [tabId]: { available: false, note: 'not-for-display' } } }
  await act(async () => {
    Object.assign(h.list, { projectionsBySession: { A: projection } })
    h.notify()
  })
  assert.equal(h.tab(), undefined)
  assert.ok(h.streams[0].disposed)
  assert.doesNotMatch(h.text(), /not-for-display|修订验收清单|run-A/)
})

test('an acknowledged command stays single-flight until a new frame, with stop still reachable', async t => {
  const h = await setup(t)
  await h.show()
  await h.click('可靠性')
  await h.click('暂停')
  await act(async () => h.button('暂停').click())
  assert.equal(h.commands.length, 1)
  await h.click('紧急停止')
  await h.click('确认停止')
  assert.deepEqual(h.commands.map(c => c.type), ['pause', 'stop'])
  await h.push({ ...view('A', 8, 'next'), prevCursor: 'end:z' })
  assert.equal(h.button('暂停').disabled, false)
  assert.doesNotMatch(h.text(), /等待宿主更新/)
})

test('a delayed review cannot restore approval after stop has been submitted', async t => {
  const late = deferred<Snapshot>()
  let count = 0
  const h = await setup(t, { read: () => ++count === 1 ? view() : late.promise })
  await h.show()
  await h.click('可靠性')
  await h.click('读取审查')
  await h.click('紧急停止')
  await h.click('确认停止')
  await act(async () => late.resolve(view()))
  assert.ok(!h.find('确认批准'))
  assert.doesNotMatch(h.text(), /修订验收清单/)
  assert.deepEqual(h.commands.map(c => c.type), ['stop'])
})

test('an approval read observing a higher epoch cannot refresh back to the older epoch', async t => {
  let count = 0
  const h = await setup(t, { read: () => ++count === 2 ? { ...view(), epoch: 4 } : view() })
  await h.show()
  await h.click('可靠性')
  await h.click('读取审查')
  assert.doesNotMatch(h.text(), /run-A|criterion-A|确认批准/)
  assert.equal(h.subscriptions.length, 1)
  assert.equal(h.commands.length, 0)
})

test('server cost coverage differing from Y forbids cost and equivalent rates', async t => {
  const s = view()
  Object.assign(s.summary, { costCoverage: 0.6 })
  const h = await setup(t, { read: () => s })
  await h.show()
  await h.click('效率')
  assert.match(h.text(), /25,?000/)
  assert.match(h.text(), /费用覆盖率.*60%/)
  assert.match(h.text(), /Y\/Tₑq.*N\/A.*Y\/C.*N\/A/)
})

test('foreign session frame is denied even when its scope and cursor match', async t => {
  const h = await setup(t)
  await h.show()
  await h.push({ ...view('B', 8, 'frame'), scopeId: 'scope-A', sessionId: 'B', prevCursor: 'end:z' })
  assert.doesNotMatch(h.text(), /criterion-A|criterion-B/)
  assert.ok(h.streams[0].disposed)
})

test('Escape cancels destructive confirmation, arrow navigation focuses one selected tab', async t => {
  const h = await setup(t)
  await h.show()
  const key = (el: Element, value: string) => act(async () => {
    el.dispatchEvent(new window.KeyboardEvent('keydown', { key: value, bubbles: true }))
  })
  await key(h.button('交付'), 'ArrowLeft')
  assert.ok(document.activeElement === h.button('可靠性'))
  assert.equal(h.main.querySelectorAll('[role=tab][aria-selected=true]').length, 1)
  await h.click('中止')
  await key(h.button('确认中止'), 'Escape')
  assert.ok(!h.find('确认中止'))
  assert.equal(h.commands.length, 0)
})

// jsdom does not lay out elements. Run the same panels with real text metrics in an isolated Chromium profile.
const browser = process.env.MESH_V3_BROWSER
test('Chromium measures all five panels and expanded controls at 280/320/420 in both themes',
  { skip: !browser, timeout: 60_000 }, async t => {
    const scratch = resolve('.scratch')
    await mkdir(scratch, { recursive: true })
    const root = await mkdtemp(join(scratch, 'v3-layout-'))
    t.after(async () => {
      assert.equal(dirname(resolve(root)), scratch)
      await rm(root, { recursive: true, force: true, maxRetries: 5 })
    })
    const sample = view()
    const long = 'sample'.repeat(28)
    sample.items[0].id = long
    Object.assign(sample.summary, { runId: long, modelVersion: long, prefixClass: long,
      priceVersion: long, allowedRoutes: [long, 'flash'], partial: true })
    const page = join(root, 'layout.html')
    await writeFile(page, '<!doctype html><meta charset="utf-8"><main></main><output></output><script src="ui.js"></script>')
    await build({
      bundle: true, format: 'iife', platform: 'browser', jsx: 'automatic', outfile: join(root, 'ui.js'),
      define: { 'process.env.NODE_ENV': '"production"' },
      stdin: {
        loader: 'tsx', resolveDir: process.cwd(),
        contents: `
          import { createRoot } from 'react-dom/client'
          import { flushSync } from 'react-dom'
          import { MeshV3Sidebar } from './src/client/v3/MeshV3Sidebar.tsx'
          const node = document.querySelector('main')
          const root = createRoot(node)
          const controls = { inScope: () => true, current: () => true }
          const sample = ${JSON.stringify(sample)}
          const idle = ${JSON.stringify(initial())}
          const failures = []
          let count = 0
          function render(view) {
            flushSync(() => root.render(<MeshV3Sidebar view={view} controls={controls} notice="" />))
          }
          function click(label) {
            const btn = Array.from(node.querySelectorAll('button')).find(b => b.textContent === label)
            flushSync(() => btn.click())
          }
          for (const theme of ['light','dark']) for (const width of [280,320,420]) {
            node.style.cssText = 'font:13px system-ui;height:520px;color-scheme:' + theme + ';width:' + width + 'px'
            function measure(label) {
              const panel = node.querySelector('.mesh-v3')
              if (panel.offsetWidth !== width || !panel.querySelector('[role=tabpanel]').offsetHeight) throw Error('panel')
              for (const el of [node, ...node.querySelectorAll('*')]) {
                if (el.clientWidth && el.scrollWidth > el.clientWidth) {
                  failures.push([theme,width,label,el.tagName,el.scrollWidth - el.clientWidth])
                }
              }
              count++
            }
            render(sample)
            for (const tab of ['交付','效率','路由','上下文','可靠性']) { click(tab); measure(tab) }
            click('中止')
            measure('abort')
            click('紧急停止')
            measure('stop')
            render(idle)
            measure('start')
          }
          document.querySelector('output').textContent = JSON.stringify({ count, failures })
        `,
      },
    })
    const html = execFileSync(browser!, [
      '--headless', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--disable-extensions', '--disable-sync', '--user-data-dir=' + join(root, 'profile'),
      '--dump-dom', pathToFileURL(page).href,
    ], { encoding: 'utf8', windowsHide: true, timeout: 45_000, stdio: ['ignore', 'pipe', 'ignore'] })
    const result = /<output>(.+?)<\/output>/.exec(html)
    assert.ok(result, 'the layout probe did not finish')
    assert.deepEqual(JSON.parse(result[1]), { count: 48, failures: [] })
  })
