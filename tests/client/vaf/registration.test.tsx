/** T-9 registration contract: header-first VAF control plane, optional Sidebar, and clean ownership. */
import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, StrictMode, useSyncExternalStore, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Context } from '@deepseek-ai/cordis'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { TabDescriptor } from 'dsh-better-sidebar/client/service'
import {
  emptySnapshot,
  missionId,
  principalId,
  type VafSnapshot,
} from '../../../src/vaf/protocol.ts'
import {
  VafAction,
  type VafActionInjected,
  type VafActionProps,
} from '../../../src/client/vaf/VafAction.tsx'
import {
  VafSidebar,
  type VafSidebarProps,
} from '../../../src/client/vaf/VafSidebar.tsx'
import { apply, createVafStoreRegistry } from '../../../src/client/vaf/index.tsx'
import { vafZh } from '../../../src/client/vaf/locales.ts'
import type { VafClient } from '../../../src/client/vaf/transport.ts'
import { useVafViewProps } from '../../../src/client/vaf/store.tsx'

interface RpcCall {
  readonly endpoint: string
  readonly args: Readonly<Record<string, unknown>>
  readonly signal?: AbortSignal
}

interface HeaderDescriptor {
  readonly id: string
  readonly order?: number
  readonly locale?: string
  readonly inject?: () => unknown
}

interface SessionSource {
  getSnapshot: () => SessionListState
  subscribe: (listener: () => void) => () => void
  setSession: (sessionId: string, preset: string | undefined, snapshot?: VafSnapshot) => void
  setProjection: (sessionId: string, snapshot: VafSnapshot | undefined, state?: 'idle' | 'loading' | 'ready' | 'migration-required' | 'error', error?: unknown) => void
}

interface LocaleService {
  register: (namespace: string, dictionaries: unknown) => () => void
  bind: (namespace: string) => (key: string) => string
  getSnapshot: () => object
  subscribe: (listener: () => void) => () => void
}

interface MountOptions {
  readonly sidebar?: { registerTab: (descriptor: TabDescriptor) => () => void }
  readonly workflows?: (sessionId: string) => unknown | Promise<unknown>
}

const t = (key: keyof typeof vafZh): string => vafZh[key]

let dom: JSDOM
let root: Root
let mount: HTMLDivElement

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/' })
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HMLElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
    HTMLButtonElement: dom.window.HTMLButtonElement,
    Event: dom.window.Event,
    MouseEvent: dom.window.MouseEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  mount = document.createElement('div')
  document.body.appendChild(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  dom.window.close()
})

async function render(element: ReactNode): Promise<void> {
  await act(async () => { root.render(element) })
}

function snapshot(objective: string, principal = 'human-a', mission = 'mission-a'): VafSnapshot {
  const id = missionId(mission)
  return {
    ...emptySnapshot(),
    principals: {
      [principal]: { id: principalId(principal), kind: 'human', displayName: principal, epoch: 0 },
    },
    missions: {
      [id]: {
        id,
        objective,
        successCriteria: 'All checks pass',
        constraints: 'No cross-session writes',
        budget: 5,
        deadlineAt: 2_000,
        status: 'executing',
        contractIds: [],
        createdAt: 1_000,
      },
    },
    eventCount: 1,
  }
}

function sessionSource(): SessionSource {
  let state = { byId: {}, projectionsBySession: {} } as unknown as SessionListState
  const listeners = new Set<() => void>()
  const emit = () => { for (const listener of [...listeners]) listener() }
  return {
    getSnapshot: () => state,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    setSession(sessionId, preset, value) {
      state = {
        ...state,
        byId: { ...state.byId, [sessionId]: { projectionValues: { agentPreset: preset } } },
        projectionsBySession: {
          ...state.projectionsBySession,
          [sessionId]: { values: value === undefined ? {} : { vaf: value }, state: 'ready', error: null },
        },
      } as unknown as SessionListState
      emit()
    },
    setProjection(sessionId, value, projectionState = 'ready', error = null) {
      state = {
        ...state,
        projectionsBySession: {
          ...state.projectionsBySession,
          [sessionId]: { values: value === undefined ? {} : { vaf: value }, state: projectionState, error },
        },
      } as unknown as SessionListState
      emit()
    },
  }
}

function localeService(): LocaleService & { dictionaries: Map<string, unknown> } {
  const dictionaries = new Map<string, unknown>()
  const state = {}
  return {
    dictionaries,
    register(namespace, value) {
      dictionaries.set(namespace, value)
      return () => { if (dictionaries.get(namespace) === value) dictionaries.delete(namespace) }
    },
    bind(namespace) {
      assert.equal(namespace, 'vaf')
      return (key: string) => (vafZh as Record<string, string>)[key] ?? '[' + key + ']'
    },
    getSnapshot: () => state,
    subscribe: () => () => {},
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function useSessionsFor(source: SessionSource): VafActionProps['useSessions'] {
  return <T,>(selector: (state: SessionListState) => T): T => useSyncExternalStore(
    listener => source.subscribe(listener),
    () => selector(source.getSnapshot()),
  )
}

function headerProps(source: SessionSource, injected: VafActionInjected, sessionId = 'session-a'): VafActionProps {
  return { sessionId, useSessions: useSessionsFor(source), t, acquireStore: injected.acquireStore } as VafActionProps
}

function sidebarProps(source: SessionSource, locale: LocaleService, injected: VafActionInjected,
  sessionId = 'session-a', visible = true): VafSidebarProps {
  return { sessionId, visible, sessions: source, locale, t, acquireStore: injected.acquireStore }
}

async function mountPlugin(options: MountOptions = {}) {
  const host = new Context()
  const sessions = sessionSource()
  const remoteSnapshots = new Map<string, VafSnapshot>()
  const setSession = sessions.setSession.bind(sessions)
  sessions.setSession = (sessionId, preset, value) => {
    setSession(sessionId, preset, value)
    if (value !== undefined) remoteSnapshots.set(sessionId, value)
  }
  let snapshotFailure: { code: string; message: string } | undefined
  const locale = localeService()
  const calls: RpcCall[] = []
  const refreshes: string[] = []
  let action: HeaderDescriptor | undefined
  let headerReleases = 0
  let tab: TabDescriptor | undefined
  let tabReleases = 0

  host.provide('locale', locale)
  host.provide('sessions', {
    list: sessions,
    refreshProjections: async (sessionId: string) => { refreshes.push(sessionId) },
  })
  host.provide('connection', {
    rpc: {
      call: async (channel: string, endpoint: string, payload: unknown, signal?: AbortSignal) => {
        assert.equal(channel, '/api')
        const args = (payload as { args: Readonly<Record<string, unknown>> }).args
        calls.push({ endpoint, args, signal })
        if (endpoint === 'vaf/snapshot') {
          if (snapshotFailure !== undefined) return { ok: false, error: { ...snapshotFailure, details: {} } }
          return { ok: true, value: remoteSnapshots.get(String(args.sessionId)) ?? emptySnapshot() }
        }
        if (endpoint === 'vaf/events') return { ok: true, value: [] }
        if (endpoint === 'vaf/workflows') {
          const sessionId = String(args.sessionId)
          const value = options.workflows === undefined ? [] : await options.workflows(sessionId)
          return { ok: true, value }
        }
        if (endpoint === 'vaf/pause' || endpoint === 'vaf/cancel' || endpoint === 'vaf/retry') {
          return { ok: true, value: null }
        }
        throw new Error('Unexpected VAF endpoint: ' + endpoint)
      },
    },
  })
  if (options.sidebar !== undefined) host.provide('betterSidebar', options.sidebar)

  const install = () => host.plugin(inner => {
    inner.provide('slots', {
      inject: (_name: string, callback: () => () => void) => inner.effect(callback),
      register: (descriptor: HeaderDescriptor) => {
        action = descriptor
        return () => { headerReleases++; if (action === descriptor) action = undefined }
      },
    })
    apply(inner)
  })

  let plugin = await install()
  return {
    host,
    sessions,
    locale,
    calls,
    refreshes,
    get action() { return action },
    get headerReleases() { return headerReleases },
    get tab() { return tab },
    get tabReleases() { return tabReleases },
    failSnapshot(code: string, message: string) { snapshotFailure = { code, message } },
    captureTab(value: TabDescriptor | undefined) { tab = value },
    releaseTab() { tabReleases++ },
    async unload() {
      await plugin.dispose()
    },
    async remount() {
      plugin = await install()
      return plugin
    },
    async dispose() {
      await plugin.dispose()
      await host.fiber.dispose()
    },
  }
}

function injected(handle: Awaited<ReturnType<typeof mountPlugin>>): VafActionInjected {
  assert.ok(handle.action, 'VAF header action must be registered')
  return handle.action.inject!() as VafActionInjected
}

function sidebarRegistration(handle: Awaited<ReturnType<typeof mountPlugin>>) {
  return {
    registerTab: (descriptor: TabDescriptor) => {
      handle.captureTab(descriptor)
      return () => { handle.releaseTab(); if (handle.tab === descriptor) handle.captureTab(undefined) }
    },
  }
}

test('VAF-HEADER-FALLBACK: registers owned locale/style/action without Better Sidebar and opens the Modal only for vaf', async () => {
  const h = await mountPlugin()
  try {
    assert.equal(h.action?.id, 'vaf-control-plane')
    assert.equal(h.action?.locale, 'vaf')
    assert.equal(h.action?.order, 12)
    assert.ok(h.locale.dictionaries.has('vaf'))
    const style = document.querySelector<HTMLStyleElement>('style[data-plugin="dsh-atn-vaf"]')
    assert.ok(style)
    assert.match(style.textContent ?? '', /\.vaf-trigger/)

    h.sessions.setSession('session-a', 'standard', snapshot('Standard objective'))
    await render(<VafAction {...headerProps(h.sessions, injected(h))} />)
    assert.equal(document.querySelector('[aria-haspopup="dialog"]'), null)
    assert.equal(h.refreshes.length, 0)
    assert.equal(h.calls.length, 0)

    await act(async () => { h.sessions.setSession('session-a', 'vaf', snapshot('Header fallback objective')) })
    const trigger = document.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!
    assert.ok(trigger)
    assert.equal(trigger.getAttribute('aria-expanded'), 'false')
    await act(async () => { trigger.click() })
    assert.ok(document.querySelector('[role="dialog"]'))
    assert.match(document.body.textContent ?? '', /Header fallback objective/)
    assert.deepEqual(h.refreshes, [])
    assert.deepEqual(h.calls.map(call => call.endpoint), ['vaf/snapshot', 'vaf/events', 'vaf/workflows'])
    assert.deepEqual(h.calls[0]?.args, { sessionId: 'session-a' })
    assert.deepEqual(h.calls[1]?.args, { sessionId: 'session-a', cursor: 1 })

    const close = document.querySelector<HTMLButtonElement>('.vaf-close')!
    await act(async () => { close.click() })
    assert.equal(document.querySelector('[role="dialog"]'), null)
  } finally {
    await render(null)
    await h.dispose()
  }
  assert.equal(h.headerReleases, 1)
  assert.equal(h.locale.dictionaries.size, 0)
  assert.equal(document.querySelector('style[data-plugin="dsh-atn-vaf"]'), null)
})

test('VAF-SIDEBAR-OPTIONAL: late provider adds a vaf-only tab and provider loss removes only the tab', async () => {
  const h = await mountPlugin()
  let provider: Awaited<ReturnType<Context['plugin']>> | undefined
  try {
    assert.equal(h.tab, undefined)
    assert.ok(h.action, 'missing Better Sidebar must not block the header')
    provider = await h.host.plugin(inner => {
      inner.provide('betterSidebar', sidebarRegistration(h))
    })
    await new Promise(resolve => setTimeout(resolve, 0))
    const tab = h.tab as TabDescriptor | undefined
    assert.ok(tab)
    assert.equal(tab.id, 'vaf-control-plane')
    assert.equal(tab.single, true)
    assert.equal(tab.order, 52)
    assert.equal(typeof tab.title, 'function')
    assert.equal(typeof tab.description, 'function')
    if (typeof tab.title !== 'function' || typeof tab.description !== 'function') assert.fail('VAF tab metadata must be locale-reactive')
    assert.equal(tab.title(), vafZh.title)
    assert.equal(tab.description(), vafZh.viewDescription)

    h.sessions.setSession('session-a', 'standard', snapshot('Standard objective'))
    assert.equal(tab.available!(h.host, { sessionId: 'session-a' }, {}), false)
    h.sessions.setSession('session-a', 'cce', snapshot('CCE objective'))
    assert.equal(tab.available!(h.host, { sessionId: 'session-a' }, {}), false)
    h.sessions.setSession('session-a', 'vaf', snapshot('Sidebar objective'))
    assert.equal(tab.available!(h.host, { sessionId: 'session-a' }, {}), true)

    const props = sidebarProps(h.sessions, h.locale, injected(h))
    await render(<VafSidebar {...props} visible={false} />)
    assert.equal(h.refreshes.length, 0)
    await render(<VafSidebar {...props} visible />)
    assert.match(document.body.textContent ?? '', /Sidebar objective/)
    assert.deepEqual(h.refreshes, [])
    assert.deepEqual(h.calls.map(call => call.endpoint), ['vaf/snapshot', 'vaf/events', 'vaf/workflows'])
    await render(<VafSidebar {...props} visible={false} />)
    assert.equal(document.querySelector('.vaf-view'), null)

    await provider.dispose()
    assert.equal(h.tabReleases, 1)
    assert.equal(h.tab, undefined)
    assert.ok(h.action, 'losing Better Sidebar must preserve the header fallback')
    assert.ok(document.querySelector('style[data-plugin="dsh-atn-vaf"]'))

    await render(<VafAction {...headerProps(h.sessions, injected(h))} />)
    const trigger = document.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!
    await act(async () => { trigger.click() })
    assert.match(document.body.textContent ?? '', /Sidebar objective/)
  } finally {
    if (provider !== undefined) await provider.dispose()
    await render(null)
    await h.dispose()
  }
  assert.equal(h.headerReleases, 1)
  assert.equal(h.tabReleases, 1)
})

test('VAF-REGISTRATION-FAILURE: a throwing optional Sidebar provider leaves the primary fallback intact', async () => {
  const h = await mountPlugin()
  const provider = await h.host.plugin(inner => {
    inner.provide('betterSidebar', {
      registerTab: () => { throw new Error('Sidebar registration failed') },
    })
  })
  try {
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.ok(h.action)
    assert.ok(h.locale.dictionaries.has('vaf'))
    assert.ok(document.querySelector('style[data-plugin="dsh-atn-vaf"]'))
    assert.equal(h.tab, undefined)
  } finally {
    await provider.dispose()
    await h.dispose()
  }
})

test('VAF-HMR-ROLLBACK: unload aborts stores and removes every owned contribution before a clean remount', async () => {
  const pending = deferred<unknown[]>()
  const h = await mountPlugin({ workflows: () => pending.promise })
  const provider = await h.host.plugin(inner => {
    inner.provide('betterSidebar', sidebarRegistration(h))
  })
  try {
    await new Promise(resolve => setTimeout(resolve, 0))
    h.sessions.setSession('session-a', 'vaf', snapshot('Old generation objective'))
    await render(<VafAction {...headerProps(h.sessions, injected(h))} />)
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click() })
    assert.match(document.body.textContent ?? '', /Old generation objective/)
    const oldStyle = document.querySelector('style[data-plugin="dsh-atn-vaf"]')
    const oldSignal = h.calls[h.calls.length - 1]?.signal
    assert.ok(oldStyle)
    assert.ok(h.tab)

    await render(null)
    await h.unload()
    await act(async () => { pending.resolve([]) })
    assert.equal(oldSignal?.aborted, true)
    assert.equal(oldStyle.isConnected, false)
    assert.equal(document.querySelector('style[data-plugin="dsh-atn-vaf"]'), null)
    assert.equal(h.locale.dictionaries.size, 0)
    assert.equal(h.action, undefined)
    assert.equal(h.tab, undefined)
    assert.equal(h.headerReleases, 1)
    assert.equal(h.tabReleases, 1)

    await h.remount()
    await new Promise(resolve => setTimeout(resolve, 0))
    const newStyle = document.querySelector('style[data-plugin="dsh-atn-vaf"]')
    assert.ok(newStyle)
    assert.notEqual(newStyle, oldStyle)
    assert.equal(document.querySelectorAll('style[data-plugin="dsh-atn-vaf"]').length, 1)
    assert.equal(h.locale.dictionaries.size, 1)
    assert.ok(h.action)
    assert.ok(h.tab)

    h.sessions.setSession('session-a', 'vaf', snapshot('New generation objective'))
    await render(<VafAction {...headerProps(h.sessions, injected(h))} />)
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click() })
    assert.match(document.body.textContent ?? '', /New generation objective/)
    assert.doesNotMatch(document.body.textContent ?? '', /Old generation objective/)
  } finally {
    await provider.dispose()
    await render(null)
    await h.dispose()
  }
  assert.equal(h.headerReleases, 2)
  assert.equal(h.tabReleases, 2)
})

test('VAF-SESSION-PRINCIPAL-ISOLATION: controls target the active session and denial clears prior principal state', async () => {
  const late = deferred<unknown[]>()
  const h = await mountPlugin({
    workflows: sessionId => sessionId === 'session-a' ? late.promise : [],
  })
  try {
    h.sessions.setSession('session-a', 'vaf', snapshot('Session A principal-a objective', 'principal-a', 'mission-a'))
    h.sessions.setSession('session-b', 'vaf', snapshot('Session B principal-b objective', 'principal-b', 'mission-b'))
    const action = injected(h)

    await render(<VafAction {...headerProps(h.sessions, action, 'session-a')} />)
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click() })
    assert.match(document.body.textContent ?? '', /Session A principal-a objective/)
    const firstSignal = h.calls[0]?.signal

    await render(<VafAction {...headerProps(h.sessions, action, 'session-b')} />)
    assert.equal(document.querySelector('[role="dialog"]'), null, 'changing Session must close and reset the old Modal')
    assert.doesNotMatch(document.body.textContent ?? '', /Session A principal-a objective/)
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click() })
    assert.match(document.body.textContent ?? '', /Session B principal-b objective/)
    assert.equal(firstSignal?.aborted, true)

    await act(async () => { late.resolve([{ missionId: 'mission-a', proposalId: 'late-a', status: 'pending', payload: { text: 'late principal-a' } }]) })
    assert.doesNotMatch(document.body.textContent ?? '', /late principal-a/)

    const pause = document.querySelector<HTMLButtonElement>('button[aria-label="暂停 mission-b"]')!
    assert.ok(pause)
    await act(async () => { pause.click() })
    const mutation = h.calls.find(call => call.endpoint === 'vaf/pause')
    assert.deepEqual(mutation?.args, { sessionId: 'session-b', missionId: 'mission-b' })
    assert.equal(h.calls.some(call => call.endpoint === 'vaf/pause' && call.args.sessionId === 'session-a'), false)

    h.failSnapshot('unknown-resource', 'Session is not available')
    const lease = action.acquireStore('session-b')
    await act(async () => { await lease.store.poll() })
    lease.release()
    const denial = document.querySelector('[data-vaf-banner="permission-denied"]')
    assert.ok(denial)
    assert.match(denial.textContent ?? '', /unknown-resource/)
    assert.doesNotMatch(document.body.textContent ?? '', /Session B principal-b objective/)
  } finally {
    await render(null)
    await h.dispose()
  }
})

test('VAF-SNAPSHOT-FAILURE: the Modal reports host-unavailable instead of folding or leaking another Session', async () => {
  const h = await mountPlugin()
  try {
    h.sessions.setSession('session-a', 'vaf')
    h.failSnapshot('host-unavailable', 'VAF snapshot is unavailable for this session')
    await render(<VafAction {...headerProps(h.sessions, injected(h))} />)
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click() })
    const error = document.querySelector('[data-vaf-banner="error"]')
    assert.ok(error)
    assert.match(error.textContent ?? '', /VAF snapshot is unavailable for this session/)
    assert.equal(document.querySelector('.vaf-mission-form') !== null, true)
    assert.equal(document.querySelector<HTMLButtonElement>('.vaf-mission-form button[type="submit"]')?.disabled, true)
    assert.doesNotMatch(document.body.textContent ?? '', /Session A principal-a objective/)
  } finally {
    await render(null)
    await h.dispose()
  }
})

test('VAF-LEASE: an abandoned render retains no store and synchronous reads stay loading until commit', async () => {
  const signals: AbortSignal[] = []
  const client: VafClient = {
    async snapshot(_sessionId, signal) { signals.push(signal); return emptySnapshot() },
    async events() { return [] }, async workflows() { return [] },
    async pause() { return null }, async cancel() { return null }, async retry() { return null },
    async createMission() { throw new Error('unused') }, async approve() { throw new Error('unused') },
  }
  let nextTimer = 1
  const timers = new Set<number>()
  const scheduler = {
    schedule() { const id = nextTimer++; timers.add(id); return id },
    cancel(handle: unknown) { timers.delete(handle as number) },
  }
  const registry = createVafStoreRegistry({ client, scheduler })
  const abandoned = registry.acquire('session-a')
  assert.equal(abandoned.store.getState().loading, true)
  assert.equal(signals.length, 0, 'acquiring during render must not start I/O')

  const committed = registry.acquire('session-a')
  assert.equal(committed.store.getState().loading, true, 'synchronous render reads need a stable loading snapshot')
  const unsubscribe = committed.store.subscribe(() => {})
  const releaseStore = committed.store.acquire()
  await committed.store.poll()
  assert.equal(committed.store.getState().loading, false)
  assert.equal(abandoned.store.getState().loading, true, 'an uncommitted lease must not retain the committed store')
  assert.ok(signals.length > 0)

  unsubscribe()
  releaseStore()
  committed.release()
  abandoned.release()
  assert.equal(timers.size, 0, 'final committed release must stop polling even when an older render abandoned its lease')
  registry.dispose()
})

test('VAF-LEASE: registry disposal drops retained principal state from active facades', async () => {
  const client: VafClient = {
    async snapshot() { return emptySnapshot() },
    async events() { return [] }, async workflows() { return [] },
    async pause() { return null }, async cancel() { return null }, async retry() { return null },
    async createMission() { throw new Error('unused') }, async approve() { throw new Error('unused') },
  }
  const registry = createVafStoreRegistry({ client, scheduler: { schedule() { return 1 }, cancel() {} } })
  const lease = registry.acquire('session-a')
  const unsubscribe = lease.store.subscribe(() => {})
  const releaseStore = lease.store.acquire()
  await lease.store.poll()
  assert.ok(lease.store.getState().snapshot)
  registry.dispose()
  assert.equal(lease.store.getState().snapshot, undefined)
  assert.equal(lease.store.getState().events, undefined)
  assert.equal(lease.store.getState().workflows, undefined)
  assert.equal(lease.store.getState().loading, false)
  unsubscribe()
  releaseStore()
  lease.release()
})

test('VAF-LEASE: StrictMode effect replay reacquires a released committed facade', async () => {
  let snapshots = 0
  const client: VafClient = {
    async snapshot() { snapshots++; return emptySnapshot() },
    async events() { return [] }, async workflows() { return [] },
    async pause() { return null }, async cancel() { return null }, async retry() { return null },
    async createMission() { throw new Error('unused') }, async approve() { throw new Error('unused') },
  }
  const registry = createVafStoreRegistry({ client, scheduler: { schedule() { return 1 }, cancel() {} } })
  const lease = registry.acquire('session-a')
  function Probe() {
    const state = useVafViewProps(lease.store)
    return <div data-vaf-state={state.loading ? 'loading' : 'ready'}>{state.loading ? 'loading' : 'ready'}</div>
  }
  await render(<StrictMode><Probe /></StrictMode>)
  assert.equal(document.querySelector('[data-vaf-state="ready"]') !== null, true)
  assert.ok(snapshots >= 2, 'the replayed effect must start a fresh reader')
  await render(null)
  lease.release()
  registry.dispose()
})
