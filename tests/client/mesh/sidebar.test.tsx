import './mission-control.test.tsx'
import './fullstack-wire.test.tsx'
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import type { TabDescriptor } from 'dsh-better-sidebar/client/service'
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { MeshBinding, MeshPage, MeshSource } from '../../../src/client/mesh/MeshSidebar.tsx'
import { loadSidebar, type Registry } from './registry.ts'

const id = 'dsh-atn:mesh'
const client = await import(new URL('./mesh-client.mjs', import.meta.url).href)
const sidebarDir = process.env.SIDEBAR_PACKAGE_DIR
const native = { skip: sidebarDir ? false : 'set SIDEBAR_PACKAGE_DIR to the 0.37.0 checkout' }
const response = (material: string) => ({
  contacts: [{ from: 'Bravo', to: 'Alpha', acceptedAt: new Date(2026, 0, 2, 11, 23).getTime() }],
  reads: [{ by: 'Reader', material, version: 'rev-42' }],
})
type View = ReturnType<typeof response> | null
type Notice = 'revoked' | 'disconnected' | 'reconnected'

function offlineRegistry(): Registry {
  const tabs = new Map<string, TabDescriptor>()
  return {
    registerTab(tab) { tabs.set(tab.id, tab); return () => { tabs.delete(tab.id) } },
    getTab: key => tabs.get(key),
  }
}

async function mount(t: TestContext, sidebar: Registry | null = offlineRegistry(), store = {},
  bound: boolean | MeshSource | 'transport' = true, currentEpoch?: () => string | undefined) {
  const dom = new JSDOM('<main></main>', { url: 'http://localhost/' })
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const main = document.querySelector('main')!
  const root = createRoot(main)
  const ctx = new Context()
  const requests: { target: { sessionId: string }; resolve: (view: View) => void }[] = []
  const listeners = new Set<(notice: Notice) => void>()
  const otherCalls: unknown[][] = []
  t.after(async () => {
    await act(async () => root.unmount())
    await ctx.fiber.dispose()
    dom.window.close()
    assert.equal(listeners.size, 0, 'unmount must release the observer subscription')
    assert.deepEqual(otherCalls, [], 'the tab must never send commands or fall back to raw RPC')
  })

  // The existing client also installs unrelated header actions.
  ctx.provide('slots', { inject: () => () => {}, register: () => () => {} })
  ctx.provide('locale', { register: () => () => {}, bind: () => (key: string) => key })
  const calls: unknown[][] = []
  ctx.provide('connection', { rpc: { call: (...args: unknown[]) => {
    if (bound !== 'transport') return otherCalls.push(args)
    calls.push(args)
    const payload = args[2] as { args: { target: { sessionId: string } } }
    return new Promise<View>(resolve => requests.push({ target: payload.args.target, resolve }))
      .then(value => ({ ok: true, value }))
  } } })
  const summary = { projectionValues: { agentPreset: 'autonomous-mesh' } }
  const list = {
    byId: { A: summary, B: summary },
    projectionsBySession: { A: { state: 'ready', values: {
      agentTeam: { enabled: false, tasks: [{ body: 'CHAT_CANARY' }] },
      subagentCatalog: [{ id: 'PRIVATE_MEMBER', label: 'PRIVATE_MEMBER' }],
      meshObserver: { ...response('PROJECTION_CANARY'), restrictedCount: 98765 },
    } } },
  }
  const sessionListeners = new Set<() => void>()
  ctx.provide('sessions', { list: {
    getSnapshot: () => list,
    subscribe(listener: () => void) {
      sessionListeners.add(listener)
      return () => sessionListeners.delete(listener)
    },
  } })
  if (sidebar) ctx.provide('betterSidebar', sidebar)
  const lifecycle = {
    currentEpoch,
    subscribe(listener: (notice: Notice) => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  if (bound === 'transport') ctx.provide('meshObserverLifecycle', lifecycle)
  else if (bound) ctx.provide('meshObserver', bound === true ? {
    ...lifecycle,
    snapshot: (target: { sessionId: string }) => new Promise<View>(resolve => requests.push({ target, resolve })),
  } : bound)

  function setPreset(agentPreset: string) {
    list.byId.A = { projectionValues: { agentPreset } }
    for (const listener of [...sessionListeners]) listener()
  }
  const install = () => ctx.plugin(client)
  const fiber = await install()
  const tab = () => sidebar?.getTab(id)
  return {
    ctx, tab, fiber, install, main, requests, calls, listeners,
    setPreset,
    async notify(notice: Notice) {
      assert.equal(listeners.size, 1, 'visible tab must subscribe to observer invalidations')
      await act(async () => { for (const listener of [...listeners]) listener(notice) })
    },
    async show(sessionId: string, visible = true) {
      const Component = tab()?.component
      const page = { id: 'page-1', type: id, title: '协作' }
      await act(async () => root.render(Component
        ? <Component ctx={ctx} store={store} scope={{ sessionId }} tab={page} visible={visible} />
        : null))
    },
    async reply(index: number, view: View) {
      assert.ok(requests[index], `expected snapshot request #${index + 1}`)
      await act(async () => requests[index].resolve(view))
    },
  }
}

test('T5 Sidebar 0.37 registry rejects duplicate IDs and permits remount after disposal', native, async () => {
  const { service } = await loadSidebar(sidebarDir!)
  const original = { id, title: 'Existing tab', component: () => null }
  const dispose = service.registerTab(original)
  assert.throws(() => service.registerTab({ ...original, title: 'Replacement' }), /already registered/)
  assert.equal(service.getTab(id), original)
  dispose()
  assert.equal(service.getTab(id), undefined)
  const remove = service.registerTab(original)
  assert.equal(service.getTab(id), original)
  remove()
})

test('T5 Sidebar 0.37 registers a single 协作 tab, renders it, unloads and remounts', native, async t => {
  const { service, store } = await loadSidebar(sidebarDir!)
  const h = await mount(t, service, store)
  const tab = h.tab()
  assert.ok(tab, '0.37 registry must contain dsh-atn:mesh')
  assert.equal(typeof tab.title === 'function' ? tab.title() : tab.title, '协作')
  assert.equal(tab.single, true)
  assert.notEqual('bottomOnly' in tab && tab.bottomOnly, true)
  assert.notEqual('hidden' in tab && tab.hidden, true)
  assert.throws(() => service.registerTab({ ...tab }), /already registered/)
  assert.equal(h.tab(), tab)
  assert.equal(h.requests.length, 0)
  await h.show('A')
  await h.reply(0, response('native-material'))
  assert.match(h.main.textContent!, /native-material/)
  await h.show('A', false)
  await act(async () => { await h.fiber.dispose() })
  assert.equal(h.tab(), undefined)
  await h.install()
  assert.ok(h.tab(), 'remount must restore the tab')
})

test('T5 missing Sidebar does not prevent client startup or trigger reads', async t => {
  const h = await mount(t, null)
  assert.deepEqual(h.requests, [])
  await h.fiber.dispose()
})

test('T5 without an observer the tab reports unavailable without falling back to projections or taking chat focus', async t => {
  const h = await mount(t, offlineRegistry(), {}, false)
  const tab = h.tab()
  assert.ok(tab, 'missing observer must not prevent tab registration')
  assert.ok(tab.available?.(h.ctx, { sessionId: 'A' }, {}) ?? true)
  const chat = document.body.appendChild(document.createElement('textarea'))
  chat.focus()
  await h.show('A')
  assert.match(h.main.textContent!, /不可用/)
  assert.doesNotMatch(h.main.innerHTML, /CANARY|PRIVATE_MEMBER|98765|Bravo|Reader|加载中/)
  assert.equal(document.activeElement, chat)
})

test('T5 visible 协作 shows only authorized acceptance and read facts, with no write controls', async t => {
  const h = await mount(t)
  await h.show('A')
  assert.match(h.main.textContent!, /加载|读取中/)
  assert.deepEqual(h.requests.map(r => r.target), [{ sessionId: 'A' }])
  await h.reply(0, response('公开材料'))
  for (const fact of ['Bravo', 'Alpha', '11:23', '受理', 'Reader', '查阅', '公开材料', 'rev-42'])
    assert.ok(h.main.textContent!.includes(fact), `missing visible fact: ${fact}`)
  assert.doesNotMatch(h.main.innerHTML, /CHAT_CANARY|PRIVATE_MEMBER|PROJECTION_CANARY|98765|已采纳/)
  assert.equal(h.main.querySelector('form,input,textarea,select,[contenteditable=true]'), null)
  for (const button of h.main.querySelectorAll('button')) assert.match(button.textContent!, /刷新/)
})

test('an already open tab stops reading when its scope leaves Mesh', async t => {
  const h = await mount(t)
  await h.show('A')
  await h.reply(0, response('previous-session'))
  await h.show('unrelated')
  assert.deepEqual(h.requests.map(r => r.target), [{ sessionId: 'A' }])
  assert.doesNotMatch(h.main.innerHTML, /previous-session|Bravo|Reader/)
})

test('T5 rejects a snapshot containing raw reader data as a whole', async t => {
  const h = await mount(t)
  await h.show('A')
  const view = response('public-manifest')
  const unsafe = { ...view.reads[0], text: 'BODY_CANARY' }
  await h.reply(0, { ...view, reads: [unsafe] })
  assert.match(h.main.textContent!, /加载失败/)
  assert.doesNotMatch(h.main.innerHTML, /Bravo|Reader|public-manifest|BODY_CANARY/)
})

test('T5 hidden tab clears rows, pauses reads and discards a late snapshot on reopen', async t => {
  const h = await mount(t)
  await h.show('A', false)
  assert.equal(h.requests.length, 0)
  await h.show('A')
  await h.reply(0, response('before-hide'))
  assert.match(h.main.textContent!, /before-hide/)
  await h.show('A', false)
  assert.doesNotMatch(h.main.innerHTML, /before-hide|Bravo|Reader/)
  await h.show('A')
  await h.show('A', false)
  await h.show('A')
  assert.equal(h.requests.length, 3)
  await h.reply(1, response('hidden-late'))
  assert.doesNotMatch(h.main.innerHTML, /before-hide|hidden-late|Bravo|Reader/)
  await h.reply(2, response('reopened'))
  assert.match(h.main.textContent!, /reopened/)
})

test('T5 A → B → A clears B immediately and ignores the first A response arriving last', async t => {
  const h = await mount(t)
  await h.show('A')
  await h.show('B')
  await h.reply(1, response('session-B'))
  assert.match(h.main.textContent!, /session-B/)
  await h.show('A')
  assert.doesNotMatch(h.main.innerHTML, /session-B|Bravo|Reader/)
  assert.deepEqual(h.requests.map(r => r.target), [{ sessionId: 'A' }, { sessionId: 'B' }, { sessionId: 'A' }])
  await h.reply(2, response('current-A'))
  await h.reply(0, response('obsolete-A'))
  assert.match(h.main.textContent!, /current-A/)
  assert.doesNotMatch(h.main.innerHTML, /obsolete-A|session-B/)
})

test('T5 revoked snapshot clears both lists and a late success cannot restore them', async t => {
  const h = await mount(t)
  await h.show('A')
  await h.show('A', false)
  await h.show('A')
  await h.reply(1, response('formerly-visible'))
  assert.match(h.main.textContent!, /formerly-visible/)
  const refresh = [...h.main.querySelectorAll('button')].find(button => button.textContent?.includes('刷新'))
  assert.ok(refresh, 'expected a read-only refresh action')
  await act(async () => refresh.click())
  await h.reply(2, null)
  const denied = h.main.innerHTML
  assert.doesNotMatch(denied, /formerly-visible|Bravo|Alpha|Reader|rev-42|98765|CANARY|PRIVATE_MEMBER/)
  await h.reply(0, response('revoked-late'))
  assert.equal(h.main.innerHTML, denied)
})

for (const notice of ['revoked', 'disconnected'] as const) {
  test(`T5 ${notice} clears rows without refresh and invalidates in-flight reads`, async t => {
    const h = await mount(t)
    await h.show('A')
    await h.reply(0, response('previous-grant'))
    assert.match(h.main.textContent!, /previous-grant/)
    await h.notify(notice)
    const privateRows = /previous-grant|late-grant|Bravo|Alpha|Reader|rev-42|98765|CANARY|PRIVATE_MEMBER/
    assert.doesNotMatch(h.main.innerHTML, privateRows)
    assert.equal(h.requests.length, 1, 'no read while the binding is invalid')

    await h.notify('reconnected')
    assert.doesNotMatch(h.main.innerHTML, privateRows)
    assert.deepEqual(h.requests.map(r => r.target), [{ sessionId: 'A' }, { sessionId: 'A' }])
    await h.notify(notice)
    await h.reply(1, response('late-grant'))
    assert.doesNotMatch(h.main.innerHTML, privateRows)
  })
}

test('T5 optional transport uses only the scoped snapshot and drops revoked in-flight results', async t => {
  const h = await mount(t, offlineRegistry(), {}, 'transport')
  await h.show('A')
  assert.deepEqual(h.calls.map(call => call.slice(0, 3)), [
    ['/api', 'meshObserver/snapshot', { args: { target: { sessionId: 'A' } } }],
  ])
  await h.reply(0, response('authorized'))
  assert.match(h.main.textContent!, /authorized/)
  await h.notify('revoked')
  assert.doesNotMatch(h.main.innerHTML, /authorized|Bravo|Reader/)
  await h.notify('reconnected')
  const pending = h.calls[1][3] as AbortSignal
  await h.notify('disconnected')
  assert.equal(pending.aborted, true)
  await h.reply(1, response('stale'))
  assert.doesNotMatch(h.main.innerHTML, /stale|Bravo|Reader/)
  assert.equal(h.calls.length, 2)
})

test('T5 optional transport refuses malformed wire data and does not fall back to native history', async t => {
  const h = await mount(t, offlineRegistry(), {}, 'transport')
  await h.show('B')
  const extra = { ...response('sensitive'), restrictedCount: 98765 }
  await h.reply(0, extra)
  assert.doesNotMatch(h.main.innerHTML, /sensitive|98765|Bravo|Reader|CANARY/)
  assert.equal(h.calls.length, 1)
})

for (const notice of ['revoked', 'disconnected'] as const) {
  test(`T5 ${notice} blocks refresh and reopening until the bridge reconnects`, async t => {
    const h = await mount(t, offlineRegistry(), {}, 'transport')
    await h.show('A')
    await h.reply(0, response('previous-grant'))
    await h.notify(notice)
    await act(async () => h.main.querySelector('button')?.click())
    assert.equal(h.calls.length, 1, 'refresh must respect the invalid binding')
    await h.show('A', false)
    await h.show('B')
    assert.equal(h.calls.length, 1, 'a different tab mount must not revive the binding')
    assert.doesNotMatch(h.main.innerHTML, /previous-grant|Bravo|Reader/)
    await h.notify('reconnected')
    assert.deepEqual(h.requests.map(r => r.target.sessionId), ['A', 'B'])
    await h.reply(1, response('current-grant'))
    assert.match(h.main.textContent!, /current-grant/)
  })
}

test('T5 unloading while visible clears displayed facts and releases the bridge before React unmounts', async t => {
  const h = await mount(t, offlineRegistry(), {}, 'transport')
  await h.show('A')
  await h.reply(0, response('before-unload'))
  assert.match(h.main.textContent!, /before-unload/)
  await act(async () => { await h.fiber.dispose() })
  assert.equal(h.tab(), undefined)
  assert.doesNotMatch(h.main.innerHTML, /before-unload|Bravo|Reader|rev-42/)
  assert.equal(h.listeners.size, 0)
})

test('T5 unloading cancels a visible read and a late success cannot reach a remounted tab', async t => {
  const h = await mount(t, offlineRegistry(), {}, 'transport')
  await h.show('A')
  const signal = h.calls[0][3] as AbortSignal
  await act(async () => { await h.fiber.dispose() })
  assert.equal(signal.aborted, true)
  assert.equal(h.listeners.size, 0)
  await h.install()
  await h.show('B')
  await h.reply(1, response('new-binding'))
  await h.reply(0, response('unloaded-late'))
  assert.match(h.main.textContent!, /new-binding/)
  assert.doesNotMatch(h.main.innerHTML, /unloaded-late/)
})

test('T5 a versioned bridge rejects unmarked, wrong-session, stale and delayed epoch replies', async t => {
  let epoch = 'view-1'
  const h = await mount(t, offlineRegistry(), {}, 'transport', () => epoch)
  const page = (revision: number, sessionId = 'A', mark = epoch) => ({
    ...response('material-' + revision), view: { epoch: mark, sessionId, revision },
  })
  const refresh = () => act(async () => h.main.querySelector('button')!.click())
  await h.show('A')
  await h.reply(0, response('unmarked'))
  assert.doesNotMatch(h.main.innerHTML, /unmarked|Bravo/)
  await refresh()
  await h.reply(1, page(5))
  assert.match(h.main.textContent!, /material-5/)
  for (const bad of [page(6, 'B'), page(7, 'A', 'old'), page(4)]) {
    await refresh()
    await h.reply(h.requests.length - 1, bad)
    assert.doesNotMatch(h.main.innerHTML, /material-|Bravo|Reader/)
  }
  await refresh()
  const delayed = page(8)
  epoch = 'view-2' // Authority has changed before the subscription notification arrives.
  await h.reply(5, delayed)
  assert.doesNotMatch(h.main.innerHTML, /material-|Bravo|Reader/)
  await h.notify('reconnected')
  await h.reply(6, page(1))
  assert.match(h.main.textContent!, /material-1/)
})

for (const observer of [true, 'transport'] as const) {
  test(`T5 ${observer === true ? 'direct' : 'RPC'} snapshots clear on refresh and reject corrupt versioned pages atomically`, async t => {
    const h = await mount(t, offlineRegistry(), {}, observer, () => 'view-1')
    const page = (revision: number) => ({
      ...response('visible-' + revision), view: { epoch: 'view-1', sessionId: 'A', revision },
    })
    const refresh = () => act(async () => h.main.querySelector('button')!.click())
    await h.show('A')
    await h.reply(0, page(5))
    assert.match(h.main.textContent!, /visible-5/)
    await refresh()
    assert.doesNotMatch(h.main.innerHTML, /visible-5|Bravo|Reader/)
    const corrupt = page(99)
    corrupt.contacts[0].acceptedAt = -1
    await h.reply(1, corrupt)
    assert.doesNotMatch(h.main.innerHTML, /visible-|Bravo|Reader/)
    await refresh()
    await h.reply(2, page(4))
    assert.doesNotMatch(h.main.innerHTML, /visible-|Bravo|Reader/)
    await refresh()
    await h.reply(3, page(6))
    assert.match(h.main.textContent!, /visible-6/)
  })
}

test('T5 a blank live epoch cannot authorize a read', async t => {
  const h = await mount(t, offlineRegistry(), {}, 'transport', () => ' ')
  await h.show('A')
  assert.equal(h.calls.length, 0)
  assert.match(h.main.textContent!, /无权限/)
})

test('T5 reconnect while hidden resumes only the newly visible session', async t => {
  const h = await mount(t)
  await h.show('A')
  await h.notify('disconnected')
  await h.show('A', false)
  await h.notify('reconnected')
  assert.equal(h.requests.length, 1)
  await h.show('B')
  assert.deepEqual(h.requests.map(r => r.target), [{ sessionId: 'A' }, { sessionId: 'B' }])
  await h.reply(1, response('fresh-B'))
  await h.reply(0, response('stale-A'))
  assert.match(h.main.textContent!, /fresh-B/)
  assert.doesNotMatch(h.main.innerHTML, /stale-A/)
})

test('a bare Remote without invalidation support cannot render or read protected facts', async t => {
  const h = await mount(t, offlineRegistry(), {}, false)
  let calls = 0
  h.ctx.provide('meshObserver', { snapshot: async () => { calls++; return response('UNBOUND') } })
  await h.show('A')
  assert.match(h.main.textContent!, /不可用/)
  assert.doesNotMatch(h.main.innerHTML, /UNBOUND|CANARY/)
  assert.equal(calls, 0)
})

const facts: MeshPage['rows'] = [
  { kind: 'received', actor: '甲', peer: '乙', at: '10:01', persistence: 'confirmed' },
  { kind: 'opened', actor: '乙', at: '10:02', material: { alias: '方案', version: 'v2' } },
  { kind: 'adopted', actor: '丙', at: '10:03', source: 'member' },
]

async function mountRemote(t: TestContext, late = false) {
  let binding: MeshBinding = { epoch: 'first' }
  const listeners = new Set<() => void>()
  const reads: {
    target: { sessionId: string }
    epoch: string
    signal: AbortSignal
    resolve(value: MeshPage | 'denied'): void
    reject(error: Error): void
  }[] = []
  const source: MeshSource = {
    getSnapshot: () => binding,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    // Keep cancelled requests deliverable, with the epoch at dispatch.
    snapshot: (target, signal) => new Promise((resolve, reject) => {
      const epoch = typeof binding === 'string' ? binding : binding.epoch
      reads.push({ target, epoch, signal, resolve, reject })
    }),
  }
  const h = await mount(t, offlineRegistry(), {}, late ? false : source)
  await h.show('A')
  function read(index: number) {
    const request = reads[index]
    assert.ok(request, `expected MeshSource.snapshot request #${index + 1}`)
    assert.ok(request.signal instanceof AbortSignal, 'registered tab must pass an AbortSignal to MeshSource.snapshot')
    return request
  }
  return {
    ...h, source, listeners, reads, read,
    change: (next: MeshBinding) => act(async () => {
      binding = next
      for (const listener of [...listeners]) listener()
    }),
    refresh: () => act(async () => {
      const button = [...h.main.querySelectorAll('button')].find(b => b.textContent === '刷新')
      assert.ok(button)
      button.click()
    }),
    reply: (index: number, value: Partial<MeshPage> | 'denied' = {}) => act(async () => {
      const { target, epoch, resolve } = read(index)
      resolve(value === 'denied' ? value : {
        sessionId: target.sessionId, epoch, revision: 1, sessionName: '协作调查',
        active: 3, remainingRequests: 4, stop: 'open', rows: [], ...value,
      })
    }),
  }
}

test('registered MeshSource keeps the latest manual refresh and distinguishes three server facts across sessions', async t => {
  const h = await mountRemote(t)
  assert.match(h.main.textContent!, /加载中/)
  assert.deepEqual(h.read(0).target, { sessionId: 'A' })
  await h.refresh()
  assert.ok(h.read(0).signal.aborted)
  await h.reply(1, { rows: facts })
  await h.reply(0, { sessionName: '迟到的刷新', revision: 9 })
  const rows = [...h.main.querySelectorAll('li')].map(row => row.textContent!)
  assert.equal(rows.length, 3)
  assert.match(rows[0], /甲.*乙.*宿主已接收/s)
  assert.match(rows[1], /乙.*已查阅.*方案.*v2/s)
  assert.match(rows[2], /丙.*成员自述已采纳/s)
  assert.doesNotMatch(h.main.innerHTML, /迟到的刷新|CANARY|PRIVATE_MEMBER|98765/)
  await h.refresh()
  await h.show('B')
  assert.ok(h.read(2).signal.aborted)
  assert.deepEqual(h.read(3).target, { sessionId: 'B' })
  assert.doesNotMatch(h.main.innerHTML, /协作调查|方案|已采纳/)
  await h.reply(3, { sessionName: '另一会话' })
  await h.reply(2, { rows: facts })
  assert.match(h.main.textContent!, /另一会话.*暂无可见记录/s)
  assert.doesNotMatch(h.main.innerHTML, /协作调查|方案|已采纳/)
})

test('registered MeshSource clears on disconnect, reloads on reconnect and drops a reply after revocation', async t => {
  const h = await mountRemote(t)
  await h.reply(0, { rows: facts })
  assert.match(h.main.textContent!, /方案/)
  await h.change('offline')
  assert.match(h.main.textContent!, /离线|断开/)
  assert.doesNotMatch(h.main.innerHTML, /协作调查|方案|已采纳/)
  assert.equal(h.reads.length, 1)
  await h.change({ epoch: 'reconnected' })
  assert.match(h.main.textContent!, /加载中/)
  await h.reply(1, { rows: facts })
  assert.match(h.main.textContent!, /已采纳/)
  await h.refresh()
  await h.change('denied')
  assert.ok(h.read(2).signal.aborted)
  assert.equal(h.reads.length, 3)
  assert.doesNotMatch(h.main.innerHTML, /协作调查|方案|已采纳/)
  await h.reply(2, { rows: facts })
  assert.match(h.main.textContent!, /无权限/)
  assert.doesNotMatch(h.main.innerHTML, /协作调查|方案|已采纳/)
})

test('registered MeshSource distinguishes failure, empty success and server denial', async t => {
  const h = await mountRemote(t)
  await act(async () => h.read(0).reject(new Error('PRIVATE_ERROR')))
  assert.match(h.main.textContent!, /加载失败/)
  assert.doesNotMatch(h.main.innerHTML, /PRIVATE_ERROR|暂无可见记录/)
  await h.refresh()
  await h.reply(1)
  assert.match(h.main.textContent!, /暂无可见记录/)
  assert.doesNotMatch(h.main.textContent!, /加载失败/)
  await h.refresh()
  await h.reply(2, 'denied')
  assert.match(h.main.textContent!, /无权限/)
  assert.doesNotMatch(h.main.innerHTML, /协作调查|暂无可见记录/)
})

test('an open tab releases the source if the current session changes preset in place', async t => {
  const h = await mountRemote(t)
  await h.reply(0, { rows: facts })
  await h.refresh()
  await act(async () => h.setPreset('atn'))
  assert.ok(h.read(1).signal.aborted)
  assert.equal(h.listeners.size, 0)
  await h.reply(1, { rows: facts })
  assert.equal(h.main.innerHTML, '')
  assert.equal(h.tab()?.available?.(h.ctx, { sessionId: 'A' }, {}), false)
})

test('leaving and re-entering Mesh in one update invalidates both old rows and pending reads', async t => {
  const h = await mountRemote(t)
  await h.reply(0, { revision: 30, rows: facts })
  await h.refresh()
  await act(async () => {
    h.setPreset('atn')
    h.setPreset('autonomous-mesh')
  })
  assert.ok(h.read(1).signal.aborted)
  assert.doesNotMatch(h.main.innerHTML, /方案|已采纳/)
  await h.reply(2, { revision: 1, sessionName: '重新加入' })
  await h.reply(1, { revision: 31, rows: facts })
  assert.match(h.main.textContent!, /重新加入/)
  assert.doesNotMatch(h.main.innerHTML, /方案|已采纳|版本过旧/)
})

test('registered MeshSource rejects the entire malformed page instead of stripping extra fields', async t => {
  const h = await mountRemote(t)
  const malformed = { ...facts[1], body: 'BODY_CANARY' }
  await h.reply(0, { rows: [facts[0], malformed] })
  assert.match(h.main.textContent!, /加载失败/)
  assert.doesNotMatch(h.main.innerHTML, /协作调查|宿主已接收|方案|BODY_CANARY/)
})

test('an open Mesh tab follows late service registration and removal without a host rerender', async t => {
  const h = await mountRemote(t, true)
  assert.match(h.main.textContent!, /不可用/)
  let remove!: () => void
  await act(async () => { remove = h.ctx.provide('meshObserver', h.source) })
  await h.reply(0, { rows: facts })
  assert.match(h.main.textContent!, /方案/)
  await act(async () => { await remove() })
  assert.equal(h.listeners.size, 0)
  assert.match(h.main.textContent!, /不可用/)
  assert.doesNotMatch(h.main.innerHTML, /协作调查|方案|已采纳|CANARY|PRIVATE_MEMBER|98765/)
})

test('replacing a provider with the same epoch cannot reuse its page or pending read', async t => {
  const h = await mountRemote(t, true)
  let remove!: () => void
  await act(async () => { remove = h.ctx.provide('meshObserver', h.source) })
  await h.reply(0, { revision: 100, rows: facts })
  await h.refresh()
  await act(async () => {
    await remove()
    h.ctx.provide('meshObserver', { ...h.source })
  })
  assert.ok(h.read(1).signal.aborted)
  assert.doesNotMatch(h.main.innerHTML, /协作调查|方案|已采纳/)
  await h.reply(2, { sessionName: '新来源' })
  await h.reply(1, { revision: 101, rows: facts })
  assert.match(h.main.textContent!, /新来源/)
  assert.doesNotMatch(h.main.innerHTML, /协作调查|方案|已采纳/)
})
