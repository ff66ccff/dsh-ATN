import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  createMeshTab, type MeshBinding, type MeshPage, type MeshRow, type MeshSource,
} from '../../src/client/mesh/MeshSidebar.tsx'

let dom: JSDOM
let mount: HTMLElement
let root: Root
const globals = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const
const previous = globals.map(name => Object.getOwnPropertyDescriptor(globalThis, name))

beforeEach(() => {
  dom = new JSDOM('<!doctype html><body><main style="width:320px"></main></body>')
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  mount = document.querySelector('main')!
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  dom.window.close()
  globals.forEach((name, index) => {
    const descriptor = previous[index]
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else Reflect.deleteProperty(globalThis, name)
  })
})

const received: MeshRow = { kind: 'received', at: '09:23', actor: 'B', peer: 'A', persistence: 'unknown' }
const opened: MeshRow = { kind: 'opened', at: '09:25', actor: 'A', material: { alias: '清单', version: 'v3' } }
const adopted: MeshRow = { kind: 'adopted', at: '09:29', actor: 'A', source: 'member' }

function fixture(initial: MeshBinding = { epoch: 'login1/work1/grant1' }) {
  let binding = initial
  const listeners = new Set<() => void>()
  const reads: {
    sessionId: string
    signal: AbortSignal
    resolve(page: MeshPage | 'denied'): void
    reject(error: Error): void
  }[] = []
  // The transport deliberately ignores abort. Each response is a server-filtered page or a denial without rows.
  const source: MeshSource = {
    getSnapshot: () => binding,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    snapshot: ({ sessionId }, signal) => new Promise((resolve, reject) => {
      reads.push({ sessionId, signal, resolve, reject })
    }),
  }
  const tab = createMeshTab(source)
  const Tab = tab.component
  const emit = () => { for (const listener of [...listeners]) listener() }
  return {
    tab, reads, listeners, emit,
    notify: () => act(async () => emit()),
    render: (sessionId = 's1', visible = true) => act(async () => {
      root.render(<Tab scope={{ sessionId }} visible={visible} />)
    }),
    change: (next: MeshBinding) => act(async () => {
      binding = next
      for (const notify of listeners) notify()
    }),
    reply: (index: number, fields: Partial<MeshPage> = {}) => act(async () => {
      assert.ok(reads[index], 'expected snapshot read #' + (index + 1))
      reads[index].resolve({
        sessionId: reads[index].sessionId, epoch: typeof binding === 'string' ? 'expired' : binding.epoch,
        sessionName: '升级调查', active: 2, remainingRequests: 8, stop: 'open', revision: 1, rows: [],
        ...fields,
      })
    }),
  }
}

function refresh() {
  const button = mount.querySelector('button')
  assert.equal(button?.textContent, '刷新')
  return act(async () => button!.click())
}

function watchInsertions() {
  const changes: string[] = []
  const observer = new dom.window.MutationObserver(records => {
    for (const record of records) {
      changes.push(record.oldValue ?? '', record.target.textContent ?? '', mount.innerHTML)
      for (const node of record.addedNodes) changes.push(node.textContent ?? '')
    }
  })
  observer.observe(mount, { childList: true, subtree: true, characterDataOldValue: true, attributeOldValue: true })
  return () => {
    observer.disconnect()
    return changes.join('\n')
  }
}

test('Mesh shows independent receipt, opening and member-reported adoption facts', async () => {
  const f = fixture()
  assert.deepEqual([f.tab.id, f.tab.title, f.tab.single], ['dsh-atn:mesh', '协作', true])
  await f.render()
  assert.match(mount.textContent!, /加载中/)
  assert.equal(f.reads.length, 1)
  await f.reply(0, { rows: [received, opened, adopted] })
  assert.match(mount.textContent!, /升级调查.*活跃.*2.*剩余.*8/s)
  const rows = [...mount.querySelectorAll('li')].map(row => row.textContent!)
  assert.equal(rows.length, 3)
  assert.match(rows[0], /B.*A.*宿主已接收.*保存未确认/s)
  assert.doesNotMatch(rows[0], /查阅|采纳/)
  assert.match(rows[1], /A.*已查阅.*清单.*v3/s)
  assert.doesNotMatch(rows[1], /采纳/)
  assert.match(rows[2], /A.*成员自述已采纳/s)
  assert.doesNotMatch(mount.innerHTML, /login1|grant1/)
  assert.equal(mount.querySelectorAll('form,input,textarea,button').length, 1)
})

test('Mesh distinguishes no status, solo work, Team off, no visible records and unknown outcomes', async () => {
  const f = fixture('unknown')
  await f.render()
  assert.match(mount.textContent!, /尚未收到宿主状态/)
  assert.equal(f.reads.length, 0)
  await f.change({ epoch: 'a' })
  await f.reply(0, { solo: true, teamEnabled: false, active: null, remainingRequests: null, stop: 'unknown' })
  for (const label of ['当前独自工作', '任务板未开启', '暂无可见记录', '活跃人数未知', '剩余请求未知', '停止状态未知']) {
    assert.ok(mount.textContent!.includes(label), label)
  }
  await refresh()
  await f.reply(1, { revision: 2, rows: [{ kind: 'unknown', at: '10:01', actor: 'A' }] })
  assert.match(mount.textContent!, /结果待确认/)
  assert.match(mount.textContent!, /本页无可见材料/)
  assert.doesNotMatch(mount.textContent!, /独自工作|暂无可见记录|任务板未开启/)
})

test('Mesh denied or revoked bindings never fetch or mount restricted rows, even transiently', async () => {
  const f = fixture('denied')
  await f.render()
  assert.match(mount.textContent!, /无权限/)
  assert.equal(f.reads.length, 0)
  await f.change({ epoch: 'old' })
  await f.reply(0, { sessionName: '获准时可见', rows: [opened] })
  assert.match(mount.textContent!, /获准时可见/)
  await refresh()
  await f.change('denied')
  assert.equal(f.reads[1].signal.aborted, true)
  assert.doesNotMatch(mount.innerHTML, /获准时可见|清单/)
  const finish = watchInsertions()
  await f.reply(1, { epoch: 'old', sessionName: '撤权探针', rows: [adopted] })
  await f.change({ epoch: 'new' })
  await f.reply(2, { epoch: 'old', sessionName: '过期探针', rows: [adopted] })
  assert.match(mount.textContent!, /无权限/)
  assert.doesNotMatch(finish(), /探针|采纳|获准时可见|清单/)
})

test('Mesh server denial clears all facts and ignores a late successful read', async () => {
  const f = fixture()
  await f.render()
  await f.reply(0, { rows: [opened] })
  await refresh()
  await refresh()
  await act(async () => f.reads[2].resolve('denied'))
  assert.match(mount.textContent!, /无权限/)
  assert.doesNotMatch(mount.innerHTML, /升级调查|清单/)
  const finish = watchInsertions()
  await f.reply(1, { sessionName: '旧授权', rows: [opened] })
  assert.doesNotMatch(finish() + mount.innerHTML, /旧授权|清单/)
})

test('Mesh requires a bound session and epoch, and discards content when identity becomes unknown', async () => {
  const f = fixture()
  await f.render('')
  assert.match(mount.textContent!, /尚未收到宿主状态/)
  await f.change({ epoch: '' })
  await f.render()
  assert.equal(f.reads.length, 0)
  await f.change({ epoch: 'valid' })
  await f.reply(0, { rows: [opened] })
  await f.change('unknown')
  assert.match(mount.textContent!, /尚未收到宿主状态/)
  assert.doesNotMatch(mount.innerHTML, /升级调查|清单/)
})

test('Mesh survives A → B → A, workspace changes and wrong-session responses without reusing data', async () => {
  const f = fixture()
  await f.render('A')
  await f.render('B')
  await f.render('A')
  assert.deepEqual(f.reads.map(r => r.sessionId), ['A', 'B', 'A'])
  assert.deepEqual(f.reads.map(r => r.signal.aborted), [true, true, false])
  const finish = watchInsertions()
  await f.reply(2, { sessionName: '当前会话' })
  await f.reply(1, { sessionName: '旧会话B' })
  await f.reply(0, { sessionName: '旧会话A', revision: 90 })
  assert.match(mount.textContent!, /当前会话/)
  await f.change({ epoch: 'login1/work2/grant1' })
  assert.doesNotMatch(mount.innerHTML, /当前会话/)
  await f.reply(3, { sessionId: 'B', sessionName: '错误会话' })
  assert.doesNotMatch(finish() + mount.innerHTML, /旧会话|错误会话/)
})

test('Mesh drops superseded responses and does not roll back to a lower revision', async () => {
  const f = fixture()
  await f.render()
  assert.equal(f.reads.length, 1)
  await refresh()
  assert.ok(f.reads[0].signal.aborted)
  await f.reply(1, { revision: 4, sessionName: '最新记录' })
  await f.reply(0, { revision: 8, sessionName: '已过期请求' })
  await refresh()
  await f.reply(2, { revision: 3, sessionName: '旧版本记录' })
  assert.match(mount.textContent!, /最新记录/)
  assert.doesNotMatch(mount.innerHTML, /旧版本记录|已过期请求/)
})

test('Mesh remembers the highest revision after read failure without holding on to the page', async () => {
  const f = fixture()
  await f.render()
  await f.reply(0, { revision: 4, stop: 'settled', rows: [opened] })
  await refresh()
  await act(async () => f.reads[1].reject(new Error('private')))
  assert.doesNotMatch(mount.innerHTML, /清单|升级调查|private/)
  await refresh()
  const finish = watchInsertions()
  await f.reply(2, { revision: 3, stop: 'open', sessionName: '过期状态' })
  assert.doesNotMatch(finish() + mount.innerHTML, /过期状态|未请求停止/)
  assert.match(mount.textContent!, /版本过旧/)
  await refresh()
  await f.reply(3, { revision: 5, stop: 'settled' })
  assert.match(mount.textContent!, /协作已停止/)
})

test('Mesh rejects unsafe pages before storing rows or advancing the revision', async () => {
  const f = fixture()
  await f.render()
  await f.reply(0, { rows: [opened] })
  const invalid = [
    { restrictedCount: 98765 },
    { active: -1 },
    { stop: 'complete' },
    { rows: [received, { ...opened, material: { alias: '别名', version: 'v1', body: 'PRIVATE' } }] },
    { rows: [{ ...adopted, source: 'inferred' }] },
    { rows: [{ ...received, kind: 'opened' }] },
    { rows: [{ ...opened, actor: { name: 'PRIVATE' } }] },
  ]
  for (const [index, fields] of invalid.entries()) {
    await refresh()
    await f.reply(index + 1, { revision: 99, sessionName: '违规页面', ...fields } as Partial<MeshPage>)
    assert.match(mount.textContent!, /加载失败/)
    assert.equal(mount.querySelectorAll('li').length, 0)
    assert.doesNotMatch(mount.innerHTML, /违规页面|升级调查|清单|PRIVATE|98765|采纳/)
  }
  await refresh()
  await f.reply(invalid.length + 1, { revision: 2, rows: [received] })
  assert.match(mount.textContent!, /宿主已接收/)
})

test('Mesh rereads on a host notification even when the authorization binding is unchanged', async () => {
  const f = fixture()
  await f.render()
  await f.reply(0, { stop: 'open' })
  await f.notify()
  assert.equal(f.reads.length, 2)
  await f.reply(1, { revision: 2, stop: 'requested' })
  assert.match(mount.textContent!, /正在停止协作/)
  await f.render('s1', false)
  await f.notify()
  assert.equal(f.reads.length, 2)
})

test('Mesh invalidates before a same-tick reply and coalesces a burst of fact changes', async () => {
  const f = fixture()
  await f.render()
  const finish = watchInsertions()
  await act(async () => {
    f.emit()
    f.reads[0].resolve({
      sessionId: 's1', epoch: 'login1/work1/grant1', sessionName: '旧授权响应',
      active: 1, remainingRequests: 3, stop: 'open', revision: 9, rows: [opened],
    })
  })
  assert.ok(f.reads[0].signal.aborted)
  assert.equal(f.reads.length, 2)
  for (let i = 0; i < 6; i++) await f.notify()
  assert.equal(f.reads.length, 2)
  assert.equal(f.reads[1].signal.aborted, false)
  await f.reply(1, { revision: 4, sessionName: '当前快照' })
  assert.match(mount.textContent!, /当前快照/)
  assert.equal(f.reads.length, 3)
  await f.reply(2, { revision: 5, sessionName: '后续快照' })
  assert.match(mount.textContent!, /后续快照/)
  assert.doesNotMatch(finish(), /旧授权响应|清单|版本过旧/)
})

test('Mesh announces loading and empty states', async () => {
  const status = () => mount.querySelector('[role="status"]')?.textContent ?? ''
  const f = fixture()
  await f.render()
  assert.match(status(), /加载中/)
  await f.reply(0)
  assert.match(status(), /暂无可见记录/)
})

test('Mesh retries a transient failure or stale revision on the next polling interval', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const tick = () => act(async () => t.mock.timers.tick(30_000))
  const f = fixture()
  await f.render()
  await f.reply(0, { revision: 3 })
  await tick()
  await f.reply(1, { revision: 2 })
  assert.match(mount.textContent!, /版本过旧/)
  await tick()
  assert.equal(f.reads.length, 3)
  await act(async () => f.reads[2].reject(new Error('PRIVATE')))
  assert.match(mount.textContent!, /加载失败/)
  assert.doesNotMatch(mount.innerHTML, /PRIVATE/)
  await tick()
  assert.equal(f.reads.length, 4)
  await f.reply(3, { revision: 4, rows: [received] })
  assert.match(mount.textContent!, /宿主已接收/)
})

test('Mesh refreshes a visible page at low frequency without overlapping, polling denials or polling while hidden', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const tick = () => act(async () => t.mock.timers.tick(30_000))
  const f = fixture()
  await f.render()
  await f.reply(0)
  await tick()
  assert.equal(f.reads.length, 2)
  await tick()
  assert.equal(f.reads.length, 2)
  await act(async () => f.reads[1].resolve('denied'))
  await tick()
  assert.equal(f.reads.length, 2)
  await f.change({ epoch: 'new' })
  await f.reply(2)
  await f.render('s1', false)
  await tick()
  assert.equal(f.reads.length, 3)
})

test('Mesh clears on disconnect and hidden tabs, resumes with a fresh page and releases reads on close', async () => {
  const f = fixture()
  await f.render('s1', false)
  assert.equal(mount.innerHTML, '')
  assert.equal(f.reads.length, 0)
  await f.render()
  await f.reply(0, { rows: [opened] })
  await f.change('offline')
  assert.match(mount.textContent!, /离线/)
  assert.doesNotMatch(mount.innerHTML, /升级调查|清单/)
  await f.change({ epoch: 'reconnected' })
  assert.match(mount.textContent!, /加载中/)
  await f.render('s1', false)
  assert.equal(f.reads[1].signal.aborted, true)
  assert.equal(mount.innerHTML, '')
  assert.equal(f.listeners.size, 0)
  await f.render()
  await f.reply(2, { sessionName: '重连成功' })
  await f.reply(1, { sessionName: '隐藏前' })
  assert.match(mount.textContent!, /重连成功/)
  assert.doesNotMatch(mount.innerHTML, /隐藏前/)
  await refresh()
  await act(async () => root.render(null))
  assert.ok(f.reads[3].signal.aborted)
  assert.equal(f.listeners.size, 0)
})

test('Mesh sanitizes read errors, retries only the snapshot and keeps keyboard focus', async () => {
  const f = fixture()
  await f.render()
  assert.equal(f.reads.length, 1)
  await act(async () => f.reads[0].reject(new Error('private-session <img src=x>')))
  assert.match(mount.querySelector('[aria-live="polite"]')!.textContent!, /加载失败/)
  assert.doesNotMatch(mount.innerHTML, /private-session|img src/)
  const button = mount.querySelector('button')!
  button.focus()
  await refresh()
  await f.reply(1, { active: 0, remainingRequests: 0 })
  assert.match(mount.textContent!, /活跃.*0.*剩余.*0/s)
  assert.equal(document.activeElement, button)
  assert.equal(f.reads.length, 2)
})

test('Mesh only displays explicit host cancellation and distinguishes turn cancellation from stopping the tree', async () => {
  const f = fixture()
  await f.render()
  const states = [
    ['cancel-requested', '已请求取消本轮'], ['cancelled', '本轮已取消'],
    ['requested', '正在停止协作'], ['settled', '协作已停止'],
  ] as const
  for (const [index, [stop, label]] of states.entries()) {
    if (index) await refresh()
    await f.reply(index, { stop, revision: index + 1 })
    assert.ok(mount.textContent!.includes(label), label)
    if (stop !== 'settled') assert.doesNotMatch(mount.textContent!, /协作已停止/)
    assert.match(mount.textContent!, /关闭.*不会停止.*宿主/s)
    assert.deepEqual([...mount.querySelectorAll('button')].map(b => b.textContent), ['刷新'])
  }
})

test('Mesh uses a wrapping single column at 320px and a keyboard-accessible material disclosure', async () => {
  const f = fixture()
  await f.render()
  const alias = '清单'.repeat(120) + '<img src=x>'
  await f.reply(0, { rows: [{ ...opened, material: { alias, version: 'v3' } }] })
  const region = mount.querySelector<HTMLElement>('section[aria-label="协作"]')!
  const css = dom.window.getComputedStyle(region)
  assert.equal(css.minWidth, '0')
  assert.equal(css.overflowWrap, 'anywhere')
  assert.equal(css.boxSizing, 'border-box')
  const summary = region.querySelector('summary')!
  summary.focus()
  assert.equal(document.activeElement, summary)
  summary.click()
  assert.equal(region.querySelector('details')!.open, true)
  assert.ok(region.querySelector('details')!.textContent!.includes(alias))
  assert.equal(region.querySelector('img'), null)
  await refresh()
  await f.reply(1, { rows: [received, { ...opened, material: { alias, version: 'v3' } }], revision: 2 })
  assert.equal(region.querySelectorAll('li').length, 2)
  assert.equal(document.activeElement, summary)
  assert.equal(region.querySelector('details')!.open, true)
})
