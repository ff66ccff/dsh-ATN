import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import type { TabDescriptor } from 'dsh-better-sidebar/client/service'
import { JSDOM } from 'jsdom'
import { act, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import type { MeshMissionControlAction as Action } from '../../../src/mesh/mission-control-protocol.ts'
import { mission } from './mission-fixture.ts'
import { loadSidebar } from './registry.ts'

const client = await import(new URL('./mesh-client.mjs', import.meta.url).href)
const key = 'dsh-atn:mesh-v2'
const tabId = 'dsh-atn:mesh'
const resource = 'remote:dsh-atn/mesh-v2'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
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

async function mount(t: TestContext, options: {
  projection?: unknown
  remote?: boolean
  noSidebar?: boolean
  legacy?: boolean
  read?: (id: string) => Promise<unknown>
  execute?: (action: Action) => Promise<unknown>
  native?: boolean
} = {}) {
  const dom = new JSDOM('<main></main>', { url: 'http://localhost/' })
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const main = document.querySelector('main')!
  const root = createRoot(main)
  const ctx = new Context()
  const tabs = new Map<string, TabDescriptor>()
  const registry = options.native ? await loadSidebar(process.env.SIDEBAR_PACKAGE_DIR!) : {
    store: {}, service: {
      registerTab(tab: TabDescriptor) {
        assert.equal(tab.id, tabId)
        assert.equal(tabs.size, 0)
        tabs.set(tab.id, tab)
        return () => { tabs.delete(tab.id) }
      },
      getTab: (id: string) => tabs.get(id),
    },
  }
  const calls: [string, Action][] = []
  const reads: string[] = []
  const streams: ReturnType<typeof feed>[] = []
  const subscriptions: string[] = []
  const remote = {
    async getSnapshot(id: string) {
      reads.push(id)
      return options.read ? options.read(id) : { ok: true, value: mission(id) }
    },
    async executeControl(id: string, action: Action) {
      calls.push([id, action])
      return options.execute ? options.execute(action) : { ok: true, value: { ok: true } }
    },
    subscribe(id: string) {
      subscriptions.push(id)
      const stream = feed()
      streams.push(stream)
      return stream
    },
  }
  const listeners = new Set<() => void>()
  const byId = { A: { projectionValues: { agentPreset: 'autonomous-mesh' } },
    B: { projectionValues: { agentPreset: 'autonomous-mesh' } } }
  const values: Record<string, unknown> = {}
  if ('projection' in options) values[key] = options.projection
  const projectionsBySession = { A: { state: 'ready', values } }
  const notify = () => { for (const listener of [...listeners]) listener() }
  ctx.provide('sessions', { list: {
    getSnapshot: () => ({ byId, projectionsBySession }),
    subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener) },
  } })
  type Banner = ComponentType<{ sessionId: string }>
  let banner: Banner | undefined
  ctx.provide('slots', {
    inject: (_slot: string, install: () => () => void) => install(),
    register: (_slot: unknown, component: Banner) => {
      banner = component
      return () => { banner = undefined }
    },
  })
  if (!options.noSidebar) ctx.provide('betterSidebar', registry.service)
  const removeRemote = options.remote ? ctx.provide(resource, remote) : undefined
  if (options.legacy) ctx.provide('meshObserver', {
    subscribe: () => () => {},
    snapshot: async () => ({ contacts: [], reads: [{ by: 'reader', material: 'Legacy only', version: '1' }] }),
  })
  const fiber = await ctx.plugin(client)
  const tab = () => registry.service.getTab(tabId)
  assert.deepEqual([reads, calls, subscriptions], [[], [], []], 'registration cannot fetch or subscribe')
  t.after(async () => {
    await act(async () => root.unmount())
    await ctx.fiber.dispose()
    dom.window.close()
    assert.equal(listeners.size, 0)
    assert.ok(streams.every(s => s.disposed))
    assert.equal(tab(), undefined)
  })
  const text = () => main.textContent ?? ''
  const button = (name: string) => {
    const found = [...main.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name)
    assert.ok(found, 'missing button ' + name)
    return found
  }
  return {
    main, tab, calls, reads, streams, subscriptions, values, byId, notify, text, button, fiber, removeRemote,
    provideRemote: () => ctx.provide(resource, remote),
    setPreset(preset: string) { byId.A.projectionValues.agentPreset = preset; notify() },
    project: (snapshot: unknown) => act(async () => { values[key] = snapshot; notify() }),
    async show(sessionId = 'A', visible = true) {
      const Component = tab()?.component
      assert.ok(Component)
      await act(async () => root.render(<Component ctx={ctx} scope={{ sessionId }} store={registry.store}
        tab={{ id: 'page', type: tabId, title: '协作' }} visible={visible} />))
    },
    async fallback() {
      const Component = banner
      assert.ok(Component)
      await act(async () => root.render(<Component sessionId="A" />))
    },
    click: (name: string) => act(async () => button(name).click()),
    input: (name: string, value: string) => act(async () => {
      const field = main.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('[aria-label="' + name + '"]')
      assert.ok(field, 'missing input ' + name)
      field.value = value
      field.dispatchEvent(new dom.window.Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
    }),
  }
}

test('v2 projection renders scope, scaled budgets, alerts and honest capabilities in read-only mode', async t => {
  const h = await mount(t, { projection: mission(), legacy: true })
  await h.show()
  for (const word of ['Mission Control', 'Mesh', '2/4', 'Independent work', 'stalled', 'Waiting on review',
    'Wake a reviewer', 'Tier A', 'Tier B', 'H01', '不支持整轮原子回滚', '只读', '$0.125']) assert.ok(h.text().includes(word), word)
  assert.deepEqual([...h.main.querySelectorAll('progress')].map(p => p.position), [0.25, 0.6, 0.25])
  assert.doesNotMatch(h.text(), /Legacy only|紧急停止/)
  const empty = mission()
  empty.route.mode = 'solo'
  empty.budget.costMicroUsd = null
  empty.budget.costCapMicroUsd = null
  empty.budget.tokenCap = 0
  empty.monitor.health = 'budget_capped'
  empty.custody.activeGuards = []
  empty.capabilities.tierA.remoteControls = false
  await h.project(empty)
  assert.match(h.text(), /Solo/)
  assert.match(h.text(), /budget_capped/)
  assert.match(h.text(), /未启用守卫/)
  assert.doesNotMatch(h.text(), /NaN|Infinity|\$0.125/)
})

test('v2 SVG topology and DAG expose links, keyboard-accessible inspection and verifier facts', async t => {
  const h = await mount(t, { projection: mission() })
  await h.show()
  const topology = h.main.querySelector('svg[aria-label="协作拓扑"]')!
  const dag = h.main.querySelector('svg[aria-label="任务依赖"]')!
  assert.ok(topology && dag)
  assert.equal(topology.querySelectorAll('[data-edge]').length, 1)
  assert.equal(dag.querySelectorAll('[data-edge]').length, 6)
  for (const task of mission().tasks) assert.ok(dag.textContent!.includes(task.status))
  await act(async () => { topology.querySelector('[aria-label="查看节点 w0"]')!
    .dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
  assert.match(h.text(), /0\.75/)
  const task = dag.querySelector('[aria-label="查看任务 task-1"]')!
  assert.equal(task.getAttribute('tabindex'), '0')
  await act(async () => { task.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  for (const word of ['ev-1', 'task-0', 'pending', '2026-12-29']) assert.ok(h.text().includes(word), word)
  await h.project({ ...mission(), tasks: [], topology: { nodes: [], edges: [] } })
  assert.match(h.text(), /暂无节点/)
  assert.match(h.text(), /暂无任务/)
  assert.doesNotMatch(h.text(), /ev-1/)
})

test('v2 worker controls dispatch actor-scoped payloads and validate model switches', async t => {
  const h = await mount(t, { remote: true })
  await h.show()
  await h.click('成员')
  for (const word of ['working', 'waiting', '0 token', 'paused', 'retired', 'failed', 'spawning', 'medium',
    'lab/base', 'branch', 'inherit', 'share', '901', '$0.021', 'task-0']) assert.ok(h.text().includes(word), word)
  await h.click('暂停 w0')
  await h.click('继续 w1')
  await h.click('唤醒 w2')
  await h.click('退役 w0')
  await h.click('确认退役')
  await h.click('切换模型 w0')
  await h.input('模型', 'lab/new')
  await h.input('推理强度', 'high')
  await h.input('原因', '   ')
  await h.click('应用模型')
  assert.equal(h.calls.length, 4)
  await h.input('原因', 'Review')
  await h.click('应用模型')
  assert.deepEqual(h.calls, [
    ['A', { type: 'pause', actorId: 'w0' }], ['A', { type: 'resume', actorId: 'w1' }],
    ['A', { type: 'wake', actorId: 'w2' }], ['A', { type: 'retire', actorId: 'w0' }],
    ['A', { type: 'switchModel', actorId: 'w0', model: 'lab/new', effort: 'high', reason: 'Review' }],
  ])
})

test('v2 board filters skip all redacted fields, receipt inspection follows live updates and compose is typed', async t => {
  const h = await mount(t, { projection: mission(), remote: true })
  await h.show()
  await h.click('看板')
  assert.match(h.text(), /已脱敏/)
  assert.doesNotMatch(h.main.innerHTML, /hidden-(body|id|summary|user|author|channel)/)
  await h.input('筛选频道', 'dev')
  assert.match(h.text(), /Review ready/)
  assert.doesNotMatch(h.text(), /Tests running/)
  await h.input('筛选提及', 'w0')
  assert.match(h.text(), /暂无可见消息/)
  await h.input('筛选提及', 'w1')
  await h.click('查看凭证 r1')
  assert.match(h.text(), /已验证/)
  assert.match(h.text(), /Build passed/)
  await h.click('查看凭证 r2')
  assert.match(h.text(), /未验证/)
  assert.doesNotMatch(h.text(), /Build passed/)
  await h.input('频道', 'dev')
  await h.input('正文', 'Checked')
  await h.input('提及', '@w0, @w1')
  await h.input('凭证 ID', 'r1 r2')
  await h.click('发布')
  assert.deepEqual(h.calls, [['A', { type: 'postBoard', channel: 'dev', body: 'Checked', mentions: ['w0', 'w1'], evidenceIds: ['r1', 'r2'] }]])
  await h.project({ ...mission(), board: [] })
  assert.doesNotMatch(h.text(), /未验证|Review ready/)
})

test('v2 workspace review exposes conflicts and leases and gates explicit merge decisions', async t => {
  const h = await mount(t, { remote: true })
  await h.show()
  await h.click('工作区')
  for (const word of ['ui/**', '/tree/one', 'feat/one', 'overlap.ts', 'pending_review', 'conflict', 'share', '2 个改动']) {
    assert.ok(h.text().includes(word), word)
  }
  assert.equal(h.main.querySelector('[aria-label="批准合并 ws2"]'), null)
  await h.click('批准合并 ws1')
  assert.equal(h.calls.length, 0)
  await h.click('确认合并')
  await h.click('中止合并 ws2')
  await h.click('确认中止')
  assert.deepEqual(h.calls, [['A', { type: 'approveMerge', workspaceId: 'ws1' }], ['A', { type: 'abortMerge', workspaceId: 'ws2' }]])
})

test('v2 custody audit presents actual guards, receipt counters, refusal details and empty states', async t => {
  const h = await mount(t, { projection: mission() })
  await h.show()
  await h.click('审计')
  for (const word of ['receipt-owner', 'write-lease', '拒绝 7', '待确认 3', '已确认 18',
    'evidence-not-owned', 'Not held', 'lease-denied', 'Overlapping lease']) assert.ok(h.text().includes(word), word)
  const empty = mission()
  empty.custody.recentRefusals = []
  await h.project({ ...empty, roster: [], workspaces: [], board: [] })
  assert.match(h.text(), /暂无拒绝记录/)
  for (const [nav, word] of [['成员', '暂无成员'], ['工作区', '暂无工作区'], ['看板', '暂无可见消息']]) {
    await h.click(nav)
    assert.ok(h.text().includes(word))
  }
})

test('v2 route override and emergency stop need live capability and explicit stop confirmation', async t => {
  const h = await mount(t, { remote: true, projection: mission() })
  await h.show()
  await h.click('切换至 Solo')
  await h.click('紧急停止')
  await h.click('取消')
  assert.equal(h.calls.length, 1)
  await h.click('紧急停止')
  await h.click('确认停止全部')
  assert.deepEqual(h.calls, [['A', { type: 'overrideRoute', mode: 'solo' }], ['A', { type: 'stopAll' }]])
  const stopped = mission()
  stopped.budget.stopBarrierActive = true
  await h.project(stopped)
  assert.match(h.text(), /停止屏障/)
  assert.equal(h.main.querySelector('[aria-label="切换至 Solo"]'), null)
  stopped.capabilities.tierA.remoteControls = false
  stopped.budget.stopBarrierActive = false
  await h.project(structuredClone(stopped))
  assert.match(h.text(), /只读/)
  assert.doesNotMatch(h.text(), /紧急停止/)
})

test('v2 pending commands are single-flight and control failures are sanitized', async t => {
  const pending = deferred<unknown>()
  const h = await mount(t, { remote: true, execute: () => pending.promise })
  await h.show()
  await h.click('成员')
  await h.click('暂停 w0')
  assert.match(h.text(), /处理中/)
  assert.ok(h.button('暂停 w0').disabled)
  await h.click('暂停 w0')
  assert.equal(h.calls.length, 1)
  await act(async () => pending.resolve({ ok: false, error: { message: 'internal-only' } }))
  assert.match(h.main.querySelector('[role="alert"]')!.textContent!, /失败/)
  assert.doesNotMatch(h.main.innerHTML, /internal-only|处理中/)
  assert.equal(h.button('暂停 w0').disabled, false)
})

test('v2 mounted gating and dispatch read live membership even before a store notification', async t => {
  const h = await mount(t, { projection: mission(), remote: true })
  h.byId.A.projectionValues.agentPreset = 'ptc'
  await h.show()
  assert.doesNotMatch(h.text(), /Independent work/)
  assert.equal(h.subscriptions.length, 0)
  await act(async () => h.setPreset('autonomous-mesh'))
  await h.click('紧急停止')
  h.byId.A.projectionValues.agentPreset = 'ptc'
  await h.click('确认停止全部')
  assert.equal(h.calls.length, 0)
  assert.doesNotMatch(h.text(), /Independent work|紧急停止/)
})

test('v2 projection is rechecked before every action and never leaks wrong-scope or malformed replies', async t => {
  const h = await mount(t, { projection: mission(), remote: true, legacy: true })
  await h.show()
  h.values[key] = { ...mission(), authorized: false }
  await h.click('切换至 Solo')
  assert.equal(h.calls.length, 0)
  for (const bad of [mission('B'), { ...mission(), presetId: 'ptc' }, { ...mission(), authorized: false },
    { ...mission(), budget: null }, { ...mission(), schemaVersion: 'other' }, null]) {
    await h.project(bad)
    assert.match(h.text(), /权限|锁定|不可用/)
    assert.doesNotMatch(h.text(), /Independent work|Legacy only|紧急停止/)
  }
})

test('v2 live subscription wins over a late initial read and expires on hide, session change and revocation', async t => {
  const delayed = deferred<unknown>()
  const h = await mount(t, { remote: true, read: () => delayed.promise })
  await h.show('A', false)
  assert.deepEqual(h.reads, [])
  await h.show()
  assert.deepEqual(h.reads, ['A'])
  assert.deepEqual(h.subscriptions, ['A'])
  const latest = mission()
  latest.route.reason = 'Live update'
  await act(async () => h.streams[0].push(latest))
  assert.match(h.text(), /Live update/)
  await act(async () => delayed.resolve({ ok: true, value: mission() }))
  assert.doesNotMatch(h.text(), /Independent work/)
  await act(async () => h.streams[0].push({ ...mission(), authorized: false }))
  assert.doesNotMatch(h.text(), /Live update|紧急停止/)
  await h.show('A', false)
  assert.ok(h.streams[0].disposed)
  await h.show('B')
  assert.deepEqual(h.subscriptions, ['A', 'B'])
  assert.doesNotMatch(h.text(), /Independent work/)
  await h.show('A')
  assert.ok(h.streams[1].disposed)
  await act(async () => { await h.fiber.dispose() })
  assert.ok(h.streams.at(-1)!.disposed)
  assert.doesNotMatch(h.text(), /Independent work|紧急停止/)
})

test('v2 switches away immediately, batches exit/re-entry safely and drops drafts and late control errors', async t => {
  const pending = deferred<unknown>()
  const h = await mount(t, { projection: mission(), remote: true, execute: () => pending.promise })
  await h.show()
  await h.click('看板')
  await h.input('正文', 'Old draft')
  await h.click('切换至 Solo')
  await act(async () => { h.setPreset('ptc'); h.setPreset('autonomous-mesh') })
  assert.ok(h.streams[0].disposed)
  await act(async () => pending.reject(new Error('delayed')))
  await h.click('看板')
  assert.equal(h.main.querySelector('textarea')!.value, '')
  assert.doesNotMatch(h.text(), /delayed|失败|处理中/)
  await act(async () => h.setPreset('ptc'))
  assert.match(h.text(), /锁定|已切换/)
  assert.doesNotMatch(h.text(), /Independent work|紧急停止|Review ready/)
  assert.equal(h.main.querySelector('button,form'), null)
})

test('v2 sanitized read failure offers recovery, and remote withdrawal clears the session', async t => {
  let failed = true
  const h = await mount(t, { remote: true, read: async id => {
    if (failed) throw new Error('host-internal')
    return { ok: true, value: mission(id) }
  } })
  await h.show()
  assert.match(h.text(), /加载失败/)
  assert.doesNotMatch(h.main.innerHTML, /host-internal/)
  failed = false
  await h.click('重试')
  assert.match(h.text(), /Independent work/)
  await act(async () => { await h.removeRemote!() })
  assert.doesNotMatch(h.text(), /Independent work|紧急停止/)
  assert.match(h.text(), /不可用/)
})

test('v2 absence of Sidebar provides a scoped native header fallback without fetching', async t => {
  const h = await mount(t, { noSidebar: true, remote: true })
  await h.fallback()
  assert.match(h.text(), /Better Sidebar/)
  assert.equal(h.main.querySelector('button,form'), null)
  await act(async () => h.setPreset('ptc'))
  assert.equal(h.text(), '')
  assert.deepEqual([h.reads, h.subscriptions], [[], []])
})

test('legacy observer stays read-only and a late v2 service takes precedence on the same registered tab', async t => {
  const h = await mount(t, { legacy: true })
  await h.show()
  assert.match(h.text(), /Legacy only/)
  assert.equal(h.main.querySelector('form,input,select,textarea'), null)
  const tab = h.tab()
  await act(async () => { h.provideRemote() })
  assert.equal(h.tab(), tab)
  assert.match(h.text(), /Mission Control/)
  assert.doesNotMatch(h.text(), /Legacy only/)
})

test('v2 native Better Sidebar 0.37.0 mounts the same typed descriptor and dispatches to the scoped session',
  { skip: !process.env.SIDEBAR_PACKAGE_DIR }, async t => {
    const h = await mount(t, { native: true, remote: true })
    await h.show('B')
    await h.click('切换至 Solo')
    assert.deepEqual(h.calls, [['B', { type: 'overrideRoute', mode: 'solo' }]])
  })

test('v2 health and active guards use distinct warning and success colors', async t => {
  const h = await mount(t, { projection: mission() })
  await h.show()
  const color = (level: string) => window.getComputedStyle(h.main.querySelector('.mc-badge[data-level=' + level + ']')!).color
  assert.notEqual(color('ok'), color('warn'))
})

test('v2 emergency stop remains available during a stalled worker command and does not double-send', async t => {
  const pause = deferred<unknown>()
  const stop = deferred<unknown>()
  const h = await mount(t, { remote: true, execute: async action => action.type === 'pause' ? pause.promise : stop.promise })
  await h.show()
  await h.click('成员')
  await h.click('暂停 w0')
  assert.equal(h.button('紧急停止').disabled, false)
  await h.click('紧急停止')
  await h.click('确认停止全部')
  await h.click('确认停止全部')
  assert.deepEqual(h.calls.map(([, action]) => action.type), ['pause', 'stopAll'])
  await act(async () => stop.resolve({ ok: true, value: true }))
  assert.ok(h.button('暂停 w0').disabled)
  await act(async () => pause.resolve({ ok: true, value: true }))
})

test('v2 in-place projection revocation immediately removes the mounted view and controls', async t => {
  const snapshot = mission()
  const h = await mount(t, { projection: snapshot, remote: true })
  await h.show()
  await act(async () => { snapshot.authorized = false; h.notify() })
  assert.doesNotMatch(h.text(), /Independent work|紧急停止/)
  assert.ok(h.streams[0].disposed)
})

test('v2 revocation and regrant batched in one tick cannot preserve drafts or pending errors', async t => {
  const pending = deferred<unknown>()
  const h = await mount(t, { projection: mission(), remote: true, execute: () => pending.promise })
  await h.show()
  await h.click('看板')
  await h.input('正文', 'draft before regrant')
  await h.click('切换至 Solo')
  await act(async () => {
    h.values[key] = { ...mission(), authorized: false }
    h.notify()
    h.values[key] = mission()
    h.notify()
  })
  await act(async () => pending.reject(new Error('late failure')))
  await h.click('看板')
  assert.equal(h.main.querySelector('textarea')!.value, '')
  assert.doesNotMatch(h.text(), /操作失败|处理中/)
})

test('v2 projection-only session switching away removes facts and still explains the lock', async t => {
  const h = await mount(t, { projection: mission() })
  await h.show()
  await act(async () => { delete h.values[key]; h.setPreset('ptc') })
  assert.match(h.text(), /锁定|切换/)
  assert.doesNotMatch(h.text(), /Independent work/)
})

test('v2 stream denial clears the session and late command failures cannot follow a new grant', async t => {
  const pending = deferred<unknown>()
  const h = await mount(t, { remote: true, execute: () => pending.promise })
  await h.show()
  await h.click('切换至 Solo')
  await act(async () => h.streams[0].push({ ...mission(), authorized: false }))
  assert.doesNotMatch(h.text(), /Independent work/)
  await act(async () => h.streams[0].push(mission()))
  await act(async () => pending.reject(new Error('old grant')))
  assert.match(h.text(), /Independent work/)
  assert.doesNotMatch(h.text(), /操作失败|处理中/)
})

test('v2 checks the live preset again when a remote read settles before the store notifies', async t => {
  const pending = deferred<unknown>()
  const h = await mount(t, { remote: true, read: () => pending.promise })
  await h.show()
  h.byId.A.projectionValues.agentPreset = 'ptc'
  await act(async () => pending.resolve({ ok: true, value: mission() }))
  assert.match(h.text(), /锁定|切换/)
  assert.doesNotMatch(h.text(), /Independent work|紧急停止/)
})

test('v2 graph abbreviates wide labels without losing full node and task names in inspection', async t => {
  const snapshot = mission()
  const name = '开发者并行执行任务队列'
  const title = '自动合并分支与回归测试'
  const id = '关键任务示例第二号'
  snapshot.topology.nodes[0].label = name
  snapshot.tasks[1].title = title
  snapshot.tasks[1].id = id
  const h = await mount(t, { projection: snapshot })
  await h.show()
  const node = h.main.querySelector('g[aria-label="查看节点 w0"]')!
  const task = h.main.querySelector('g[aria-label="查看任务 ' + id + '"]')!
  assert.ok(node.querySelector('text')!.textContent!.length <= 5)
  assert.ok(task.querySelector('text')!.textContent!.length <= 9)
  assert.ok(task.querySelector('text.mc-sub')!.textContent!.length <= 5)
  for (const item of [node, task]) {
    await act(async () => { item.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
  }
  const details = [...h.main.querySelectorAll('aside')].map(a => a.textContent).join(' ')
  for (const part of [name, title, id]) assert.ok(details.includes(part))
})
