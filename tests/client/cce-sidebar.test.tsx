/** CCE sidebar transport, registration, visibility lifetime, and presentation states. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { act, useSyncExternalStore, type ReactNode } from 'react'
import { Context } from '@deepseek-ai/cordis'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { TabDescriptor } from 'dsh-better-sidebar/client/service'
import {
  artifactHash,
  commandId,
  emptySnapshot,
  eventId,
  missionId,
  principalId,
  type CceEvent,
  type CceSnapshot,
} from '../../src/cce/protocol.ts'
import { CceAction, type CceActionProps, registerCceHeader } from '../../src/client/cce/CceAction.tsx'
import { CceSidebar, registerCceSidebar } from '../../src/client/cce/CceSidebar.tsx'
import { createCceEventReader, createCceSnapshotReader } from '../../src/client/cce/transport.ts'
import { cceZh } from '../../src/client/cce/locales.ts'

export interface CceSidebarTestHarness {
  render: (element: ReactNode) => Promise<void>
}

interface RpcCall {
  channel: string
  endpoint: string
  payload: unknown
  signal?: AbortSignal
}

function fixture(objective = 'Deliver CCE evidence safely'): CceSnapshot {
  const mission = missionId('mission-1')
  return {
    ...emptySnapshot(),
    missions: {
      [mission]: {
        id: mission,
        objective,
        successCriteria: 'All checks pass',
        constraints: 'No network writes',
        budget: 100,
        deadlineAt: 2_000,
        status: 'executing',
        contractIds: [],
        createdAt: 1_000,
      },
    },
    eventCount: 1,
  }
}

function eventFixture(): CceEvent {
  const actor = principalId('human')
  const payload = {
    type: 'principal.register' as const,
    id: commandId('command-1'),
    at: 1_000,
    principal: { id: actor, kind: 'human' as const, displayName: 'Operator', epoch: 0 },
  }
  return {
    id: eventId('event-1'), commandId: payload.id, type: payload.type, at: payload.at,
    actor, actorEpoch: 0, payload, previousHash: null, hash: artifactHash('sha256-event-1'),
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function sessionSource() {
  let state = { byId: {} } as SessionListState
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    setPreset: (sessionId: string, preset: string | undefined) => {
      state = {
        ...state,
        byId: { ...state.byId, [sessionId]: { projectionValues: { agentPreset: preset } } },
      } as SessionListState
      for (const listener of [...listeners]) listener()
    },
  }
}

function localeSource() {
  const state = {}
  return { getSnapshot: () => state, subscribe: () => () => {} }
}

const t = (key: keyof typeof cceZh) => cceZh[key]

export function registerCceSidebarTests(harness: CceSidebarTestHarness): void {
  test('CCE-TRANSPORT: calls cce/snapshot, validates with Zod, preserves denial codes, and honors abort', async () => {
    const calls: RpcCall[] = []
    let response: unknown = { ok: true, value: fixture() }
    const ctx = new Context()
    ctx.provide('connection', { rpc: { call: async (channel: string, endpoint: string, payload: unknown, signal?: AbortSignal) => {
      calls.push({ channel, endpoint, payload, signal })
      return response
    } } })
    try {
      const read = createCceSnapshotReader(ctx)
      const controller = new AbortController()
      assert.deepEqual(await read('session-a', controller.signal), fixture())
      assert.deepEqual(calls[0], {
        channel: '/api', endpoint: 'cce/snapshot', payload: { args: { sessionId: 'session-a' } }, signal: controller.signal,
      })

      response = { ok: true, value: undefined }
      assert.equal(await read('session-a', controller.signal), undefined)

      response = { ok: true, value: { ...emptySnapshot(), eventCount: -1 } }
      await assert.rejects(() => read('session-a', controller.signal))

      response = { ok: false, error: { code: 'label-denied', message: 'Observe denied', details: {} } }
      await assert.rejects(() => read('session-a', controller.signal), (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.equal((error as Error & { code?: string }).code, 'label-denied')
        return true
      })

      const beforeAbort = calls.length
      const aborted = new AbortController()
      aborted.abort()
      await assert.rejects(() => read('session-a', aborted.signal))
      assert.equal(calls.length, beforeAbort, 'A pre-aborted read never reaches RPC')

      let resolveRpc!: (value: unknown) => void
      response = new Promise(resolve => { resolveRpc = resolve })
      const late = new AbortController()
      const pending = read('session-a', late.signal)
      late.abort()
      resolveRpc({ ok: true, value: fixture('Late response') })
      await assert.rejects(() => pending, 'A response arriving after abort is rejected')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  test('CCE-EVENT-TRANSPORT: calls cce/events with the cursor, validates events, preserves denials, and honors abort', async () => {
    const calls: RpcCall[] = []
    let response: unknown = { ok: true, value: [eventFixture()] }
    const ctx = new Context()
    ctx.provide('connection', { rpc: { call: async (channel: string, endpoint: string, payload: unknown, signal?: AbortSignal) => {
      calls.push({ channel, endpoint, payload, signal })
      return response
    } } })
    try {
      const read = createCceEventReader(ctx)
      const controller = new AbortController()
      assert.deepEqual(await read('session-a', 7, controller.signal), [eventFixture()])
      assert.deepEqual(calls[0], {
        channel: '/api', endpoint: 'cce/events', payload: { args: { sessionId: 'session-a', cursor: 7 } }, signal: controller.signal,
      })

      response = { ok: true, value: [] }
      assert.deepEqual(await read('session-a', 8, controller.signal), [])

      response = { ok: true, value: [{}] }
      await assert.rejects(() => read('session-a', 8, controller.signal))

      response = { ok: false, error: { code: 'label-denied', message: 'Observe denied', details: {} } }
      await assert.rejects(() => read('session-a', 8, controller.signal), (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.equal((error as Error & { code?: string }).code, 'label-denied')
        return true
      })

      const beforeAbort = calls.length
      const aborted = new AbortController()
      aborted.abort()
      await assert.rejects(() => read('session-a', 8, aborted.signal))
      assert.equal(calls.length, beforeAbort, 'A pre-aborted event read never reaches RPC')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  test('CCE-HEADER: registers a localized action without Better Sidebar and opens the shared store in a Modal', async () => {
    const ctx = new Context()
    const sessions = sessionSource()
    const calls: RpcCall[] = []
    let action: { id: string; locale?: string; inject?: () => unknown } | undefined
    let releases = 0
    ctx.provide('slots', { inject: (_name: string, install: () => () => void) => ctx.effect(install),
      register: (descriptor: typeof action) => { action = descriptor; return () => { releases++ } } })
    ctx.provide('locale', { bind: (namespace: string) => {
      assert.equal(namespace, 'cce')
      return (key: string) => `[${key}]`
    } })
    ctx.provide('sessions', { list: sessions })
    ctx.provide('connection', { rpc: { call: async (channel: string, endpoint: string, payload: unknown, signal?: AbortSignal) => {
      calls.push({ channel, endpoint, payload, signal })
      return { ok: true, value: endpoint === 'cce/events' ? [] : fixture('Header fallback objective') }
    } } })
    try {
      registerCceHeader(ctx)
      assert.ok(action)
      assert.equal(action.id, 'cce-mesh')
      assert.equal(action.locale, 'cce')
      const injected = action.inject!() as { readSnapshot: unknown; readEvents: unknown }
      assert.equal(typeof injected.readSnapshot, 'function')
      assert.equal(typeof injected.readEvents, 'function')

      const useSessions = <T,>(selector: (state: SessionListState) => T): T => useSyncExternalStore(
        listener => sessions.subscribe(listener), () => selector(sessions.getSnapshot()),
      )
      const props = {
        sessionId: 'session-a', useSessions, t,
        readSnapshot: injected.readSnapshot as CceActionProps['readSnapshot'],
        readEvents: injected.readEvents as CceActionProps['readEvents'],
      } as CceActionProps
      await harness.render(<CceAction {...props} />)
      assert.equal(document.querySelector('[aria-haspopup="dialog"]'), null)
      assert.equal(calls.length, 0)
      await act(async () => { sessions.setPreset('session-a', 'cce') })
      const trigger = document.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!
      assert.ok(trigger)
      assert.equal(trigger.getAttribute('aria-expanded'), 'false')
      await act(async () => { trigger.click() })
      assert.ok(document.querySelector('[role="dialog"]'))
      assert.match(document.body.textContent!, /Header fallback objective/)
      assert.equal(calls[0].endpoint, 'cce/snapshot')
      assert.equal(calls[1].endpoint, 'cce/events')
      assert.deepEqual(calls[1].payload, { args: { sessionId: 'session-a', cursor: fixture().eventCount } })
      const close = document.querySelector<HTMLButtonElement>('.cce-close')!
      await act(async () => { close.click() })
      assert.equal(document.querySelector('[role="dialog"]'), null)
      assert.equal(calls[0].signal?.aborted, true)
    } finally {
      await harness.render(null)
      await ctx.fiber.dispose()
      assert.equal(releases, 1)
    }
  })

  test('CCE-SIDEBAR-MENU: registers localized cce-mesh only for cce sessions and wires the RPC reader', async () => {
    const ctx = new Context()
    const sessions = sessionSource()
    const locale = localeSource()
    const calls: RpcCall[] = []
    let tab: TabDescriptor | undefined
    let releases = 0
    ctx.provide('sessions', { list: sessions })
    ctx.provide('locale', { ...locale, bind: (namespace: string) => {
      assert.equal(namespace, 'cce')
      return (key: string) => `[${key}]`
    } })
    ctx.provide('connection', { rpc: { call: async (channel: string, endpoint: string, payload: unknown, signal?: AbortSignal) => {
      calls.push({ channel, endpoint, payload, signal })
      return { ok: true, value: endpoint === 'cce/events' ? [] : fixture('Registered sidebar objective') }
    } } })
    ctx.provide('betterSidebar', { registerTab: (descriptor: TabDescriptor) => {
      tab = descriptor
      return () => { releases++ }
    } })
    try {
      registerCceSidebar(ctx)
      assert.ok(tab)
      assert.equal(tab.id, 'cce-mesh')
      assert.equal(tab.single, true)
      const title = tab.title
      const description = tab.description
      if (typeof title !== 'function' || typeof description !== 'function') assert.fail('CCE tab metadata must be locale-reactive')
      assert.equal(title(), '[title]')
      assert.equal(description(), '[viewDescription]')
      assert.equal(tab.available!(ctx, { sessionId: 'session-a' }, {}), false)
      sessions.setPreset('session-a', 'atn')
      assert.equal(tab.available!(ctx, { sessionId: 'session-a' }, {}), false)
      sessions.setPreset('session-a', 'cce')
      assert.equal(tab.available!(ctx, { sessionId: 'session-a' }, {}), true)

      await harness.render(tab.component({ ctx, scope: { sessionId: 'session-a' },
        store: {}, tab: { id: 'tab-1', type: 'cce-mesh', title: '[title]' }, visible: true }))
      assert.equal(calls.length, 2)
      assert.equal(calls[0].endpoint, 'cce/snapshot')
      assert.deepEqual(calls[0].payload, { args: { sessionId: 'session-a' } })
      assert.equal(calls[1].endpoint, 'cce/events')
      assert.deepEqual(calls[1].payload, { args: { sessionId: 'session-a', cursor: fixture().eventCount } })
      assert.equal(document.querySelectorAll('.cce-partition').length, 4)
      assert.match(document.body.textContent!, /Registered sidebar objective/)
    } finally {
      await harness.render(null)
      await ctx.fiber.dispose()
      assert.equal(releases, 1)
    }
  })

  test('CCE-SIDEBAR-VISIBLE: hidden tabs do not read, late responses stay hidden, and preset/session changes reset', async () => {
    const sessions = sessionSource()
    sessions.setPreset('session-a', 'cce')
    const calls: { sessionId: string; signal: AbortSignal; value: ReturnType<typeof deferred<CceSnapshot | undefined>> }[] = []
    const readSnapshot = (sessionId: string, signal: AbortSignal) => {
      const value = deferred<CceSnapshot | undefined>()
      calls.push({ sessionId, signal, value })
      return value.promise
    }
    const props = { sessions, locale: localeSource(), t, readSnapshot }
    const draw = (sessionId: string, visible: boolean) => harness.render(
      <CceSidebar {...props} sessionId={sessionId} visible={visible} />,
    )

    await draw('session-a', false)
    assert.equal(calls.length, 0)
    await draw('session-a', true)
    assert.equal(calls.length, 1)
    await act(async () => { calls[0].value.resolve(fixture('Visible objective')) })
    assert.match(document.body.textContent!, /Visible objective/)

    await draw('session-a', false)
    await draw('session-a', true)
    assert.equal(calls.length, 2)
    await draw('session-a', false)
    assert.equal(calls[1].signal.aborted, true)
    await act(async () => { calls[1].value.resolve(fixture('Hidden late objective')) })
    assert.doesNotMatch(document.body.textContent!, /Hidden late objective/)

    await act(async () => { sessions.setPreset('session-a', 'standard') })
    assert.equal(document.querySelector('.cce-view'), null)
    await act(async () => { sessions.setPreset('session-a', 'cce') })
    assert.equal(calls.length, 2, 'A hidden CCE tab remains paused after preset churn')
    await draw('session-a', true)
    assert.equal(calls.length, 3)
    assert.doesNotMatch(document.body.textContent!, /Visible objective|Hidden late objective/)

    await act(async () => { sessions.setPreset('session-b', 'cce') })
    await draw('session-b', true)
    assert.equal(calls[2].signal.aborted, true)
    assert.equal(calls[3].sessionId, 'session-b')
    await act(async () => { calls[3].value.resolve(fixture('Session B objective')) })
    assert.match(document.body.textContent!, /Session B objective/)
    assert.doesNotMatch(document.body.textContent!, /Visible objective|Hidden late objective/)
    await harness.render(null)
  })

  test('CCE-SIDEBAR-STATES: loading and empty are distinct from stale, retryable error, and permission denial', async () => {
    const sessions = sessionSource()
    sessions.setPreset('session-a', 'cce')
    const calls: ReturnType<typeof deferred<CceSnapshot | undefined>>[] = []
    const readSnapshot = () => {
      const value = deferred<CceSnapshot | undefined>()
      calls.push(value)
      return value.promise
    }
    const props = { sessions, locale: localeSource(), t, readSnapshot }
    const draw = (visible: boolean) => harness.render(<CceSidebar {...props} sessionId="session-a" visible={visible} />)

    await draw(true)
    assert.ok(document.querySelector('[data-cce-banner="loading"]'))
    await act(async () => { calls[0].resolve(undefined) })
    assert.match(document.querySelector('[role="status"]')!.textContent!, /暂无 CCE 快照/)
    assert.equal(document.querySelectorAll('.cce-partition').length, 0)
    await harness.render(null)

    calls.length = 0
    await draw(true)
    await act(async () => { calls[0].resolve(fixture('Before failure')) })
    assert.equal(document.querySelector('[data-cce-state="ready"]') !== null, true)
    await draw(false)
    assert.ok(document.querySelector('[data-cce-banner="stale"]'))
    await draw(true)
    await act(async () => { calls[1].reject(new Error('Offline')) })
    assert.match(document.querySelector('[data-cce-banner="error"]')!.textContent!, /Offline/)
    assert.ok(document.querySelector('[data-cce-banner="stale"]'))
    assert.match(document.body.textContent!, /Before failure/)

    const retry = document.querySelector<HTMLButtonElement>('[data-cce-banner="error"] button')!
    await act(async () => { retry.click() })
    assert.equal(calls.length, 3)
    assert.ok(document.querySelector('[data-cce-banner="loading"]'))
    await act(async () => { calls[2].resolve(fixture('Recovered objective')) })
    assert.match(document.body.textContent!, /Recovered objective/)
    assert.equal(document.querySelector('[data-cce-banner="error"]'), null)

    await draw(false)
    await draw(true)
    await act(async () => { calls[3].reject(Object.assign(new Error('Observe denied'), { code: 'label-denied' })) })
    const denied = document.querySelector('[data-cce-banner="permission-denied"]')!
    assert.equal(denied.getAttribute('role'), 'alert')
    assert.match(denied.textContent!, /权限不足/)
    assert.doesNotMatch(document.body.textContent!, /Recovered objective/)
    assert.equal(document.querySelectorAll('.cce-partition').length, 0)
    await harness.render(null)
  })
}
