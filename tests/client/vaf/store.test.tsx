/** React VAF store lifetime, action, and VafViewProps adapter tests. */
import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  artifactHash, commandId, contractId, emptySnapshot, eventId, missionId, principalId,
  type VafEvent, type VafSnapshot,
} from '../../../src/vaf/protocol.ts'
import type { MissionInput, VafWorkflowView } from '../../../src/client/vaf/types.ts'
import { VafRemoteError, type VafClient } from '../../../src/client/vaf/transport.ts'
import { VafView, type VafViewProps } from '../../../src/client/vaf/VafView.tsx'
import { createVafStore, useVafViewProps, type VafStoreOptions } from '../../../src/client/vaf/store.tsx'

function event(): VafEvent {
  const id = commandId('command-1')
  return {
    id: eventId('event-1'), commandId: id, type: 'mission.create', at: 1_000,
    actor: principalId('human'), actorEpoch: 0,
    payload: {
      type: 'mission.create', id, at: 1_000, missionId: missionId('mission-1'),
      objective: 'Deliver VAF', successCriteria: 'Tests pass', constraints: 'No client fold',
      budget: 5, deadlineAt: 2_000,
      contracts: [{ id: contractId('contract-1'), description: 'Client store', budget: 5, deadlineAt: 2_000 }],
    },
    previousHash: null, hash: artifactHash('a'.repeat(64)),
  }
}

function mission(): MissionInput {
  return {
    missionId: 'mission-1', objective: 'Deliver VAF', successCriteria: 'Tests pass',
    constraints: 'No client fold', budget: 5, deadlineAt: 2_000,
    contracts: [{ id: 'contract-1', description: 'Client store', budget: 5, deadlineAt: 2_000 }],
  }
}

function workflows(): readonly VafWorkflowView[] {
  return [{ missionId: 'mission-1', proposalId: 'proposal-1', status: 'pending', payload: {} }]
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function fakeScheduler() {
  let next = 1
  const callbacks = new Map<number, () => void>()
  return {
    callbacks,
    schedule(callback: () => void) { const id = next++; callbacks.set(id, callback); return id },
    cancel(handle: unknown) { callbacks.delete(handle as number) },
  }
}

interface HarnessOptions extends Partial<VafStoreOptions> {
  readonly snapshot?: VafSnapshot
}

function harness(overrides: HarnessOptions = {}) {
  const value = Object.hasOwn(overrides, 'snapshot') ? overrides.snapshot : emptySnapshot()
  const calls: Array<{ method: string; args: unknown[]; signal: AbortSignal }> = []
  const scheduler = fakeScheduler()
  const client: VafClient = {
    async snapshot(sessionId, signal) { calls.push({ method: 'snapshot', args: [sessionId], signal }); return value ?? emptySnapshot() },
    async events(sessionId, cursor, signal) { calls.push({ method: 'events', args: [sessionId, cursor], signal }); return [] },
    async workflows(sessionId, signal) { calls.push({ method: 'workflows', args: [sessionId], signal }); return workflows() },
    async pause(sessionId, missionId, signal) { calls.push({ method: 'pause', args: [sessionId, missionId], signal }); return null },
    async cancel(sessionId, missionId, signal) { calls.push({ method: 'cancel', args: [sessionId, missionId], signal }); return null },
    async createMission(sessionId, input, signal) { calls.push({ method: 'createMission', args: [sessionId, input], signal }); return event() },
    async retry(sessionId, missionId, signal) { calls.push({ method: 'retry', args: [sessionId, missionId], signal }); return null },
    async approve(sessionId, missionId, proposalId, signal) { calls.push({ method: 'approve', args: [sessionId, missionId, proposalId], signal }); return event() },
  }
  const store = createVafStore({ sessionId: 'session-a', client, scheduler, ...overrides })
  return { store, calls, scheduler }
}

let dom: JSDOM
let root: Root
let mount: HTMLDivElement

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/' })
  Object.assign(globalThis, {
    window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
    HTMLInputElement: dom.window.HTMLInputElement, HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
    HTMLButtonElement: dom.window.HTMLButtonElement, Event: dom.window.Event, MouseEvent: dom.window.MouseEvent,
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

test('VAF-STORE: acquire starts one Remote reader and final release aborts polling', async () => {
  const h = harness()
  assert.equal(h.store.getState().loading, true, 'the first render must not flash the empty state')
  const release = h.store.acquire()
  const second = h.store.acquire()
  await h.store.poll()
  assert.equal(h.store.getState().loading, false)
  assert.equal(h.calls.filter(call => call.method === 'snapshot').length, 2)
  second()
  assert.equal(h.scheduler.callbacks.size, 1)
  release()
  assert.equal(h.scheduler.callbacks.size, 0)
  assert.equal(h.store.getState().stale, true)
  h.store.dispose()
})

test('VAF-STORE: an inactive session switch stays loading until the next acquire', async () => {
  const h = harness()
  const release = h.store.acquire()
  await h.store.poll()
  release()
  h.store.setSession('session-b')
  assert.equal(h.store.getState().loading, true)
  const next = h.store.acquire()
  await h.store.poll()
  assert.equal(h.store.getState().loading, false)
  next()
  h.store.dispose()
})

test('VAF-STORE: hook supplies the exact VafViewProps shape and renders Remote state', async () => {
  const h = harness()
  let latest: VafViewProps | undefined
  function Probe() {
    latest = useVafViewProps(h.store)
    return <VafView {...latest} />
  }
  await act(async () => { root.render(<Probe />) })
  assert.ok(latest)
  assert.equal(latest.loading, false)
  assert.equal(latest.snapshot, h.store.getState().snapshot)
  assert.equal(latest.stale, false)
  assert.equal(latest.permissionDenied, false)
  assert.equal(typeof latest.onRetry, 'function')
  assert.equal(typeof latest.onCreateMission, 'function')
  assert.equal(typeof latest.onPause, 'function')
  assert.equal(typeof latest.onCancel, 'function')
  assert.equal(typeof latest.onRetryMission, 'function')
  assert.equal(typeof latest.onApprove, 'function')
  assert.equal(document.querySelector('[data-vaf-state="ready"]') !== null, true)
  assert.equal(document.querySelector('[data-vaf-partition="workflows"]') !== null, true)
  h.store.dispose()
})

test('VAF-STORE: direct controls cannot write before snapshot, events and workflows settle', async () => {
  const eventsPending = deferred<readonly VafEvent[]>()
  const workflowsPending = deferred<readonly VafWorkflowView[]>()
  const eventsStarted = deferred<void>()
  const workflowsStarted = deferred<void>()
  let writes = 0
  const scheduler = fakeScheduler()
  const controlled = createVafStore({ sessionId: 'session-a', scheduler, client: {
    snapshot: async () => emptySnapshot(),
    events: async () => { eventsStarted.resolve(); return eventsPending.promise },
    workflows: async () => { workflowsStarted.resolve(); return workflowsPending.promise },
    pause: async () => null, cancel: async () => null, retry: async () => null,
    async createMission() { writes++; return event() }, approve: async () => event(),
  } })
  const release = controlled.acquire()
  await eventsStarted.promise
  await controlled.createMission(mission())
  assert.equal(controlled.getState().actionPending, false)
  assert.equal(writes, 0)
  eventsPending.resolve([])
  await workflowsStarted.promise
  await controlled.createMission(mission())
  assert.equal(controlled.getState().actionPending, false)
  assert.equal(writes, 0)
  workflowsPending.resolve(workflows())
  await controlled.poll()
  await controlled.createMission(mission())
  assert.equal(controlled.getState().actionPending, false)
  assert.equal(writes, 1)
  release()
  controlled.dispose()
})

test('VAF-STORE: a ready empty Remote snapshot still allows the first mission', async () => {
  const h = harness()
  const release = h.store.acquire()
  await h.store.poll()
  assert.equal(h.store.getState().loading, false)
  await h.store.createMission(mission())
  assert.equal(h.calls.filter(call => call.method === 'createMission').length, 1)
  release()
  h.store.dispose()
})

test('VAF-STORE: retained callbacks cannot write after the final consumer releases', async () => {
  const h = harness()
  const release = h.store.acquire()
  await h.store.poll()
  release()
  await h.store.createMission(mission())
  assert.equal(h.calls.some(call => call.method === 'createMission'), false)
  h.store.dispose()
})

test('VAF-STORE: controls pass exact arguments and refresh through snapshot after success', async () => {
  const h = harness()
  const release = h.store.acquire()
  await h.store.poll()
  await h.store.createMission(mission())
  await h.store.pause('mission-1')
  await h.store.cancel('mission-1')
  await h.store.retryMission('mission-1')
  await h.store.approve('mission-1', 'proposal-1')
  assert.deepEqual(h.calls.filter(call => !['snapshot', 'events', 'workflows'].includes(call.method)).map(call => [call.method, ...call.args]), [
    ['createMission', 'session-a', mission()],
    ['pause', 'session-a', 'mission-1'],
    ['cancel', 'session-a', 'mission-1'],
    ['retry', 'session-a', 'mission-1'],
    ['approve', 'session-a', 'mission-1', 'proposal-1'],
  ])
  assert.equal(h.store.getState().actionPending, false)
  assert.equal(h.store.getState().actionError, undefined)
  release()
  h.store.dispose()
})

test('VAF-STORE: action failures remain visible and do not corrupt read state', async () => {
  const failure = new VafRemoteError('invalid-transition', 'Mission cannot pause', { missionId: 'mission-1' })
  const h = harness({ client: {
    snapshot: async () => emptySnapshot(), events: async () => [], workflows: async () => [],
    pause: async () => { throw failure }, cancel: async () => null,
    createMission: async () => event(), retry: async () => null, approve: async () => event(),
  } })
  const release = h.store.acquire()
  await h.store.poll()
  const before = h.store.getState().snapshot
  await h.store.pause('mission-1')
  assert.equal(h.store.getState().actionError, failure)
  assert.equal(h.store.getState().actionPending, false)
  assert.equal(h.store.getState().snapshot, before)
  release()
  h.store.dispose()
})

test('VAF-STORE: concurrent controls are serialized', async () => {
  const pending = deferred<null>()
  const started = deferred<void>()
  let cancels = 0
  const h = harness({ client: {
    snapshot: async () => emptySnapshot(), events: async () => [], workflows: async () => [],
    pause: async () => { started.resolve(); return pending.promise },
    async cancel() { cancels++; return null },
    createMission: async () => event(), retry: async () => null, approve: async () => event(),
  } })
  const release = h.store.acquire()
  await h.store.poll()
  const first = h.store.pause('mission-1')
  await started.promise
  assert.equal(h.store.getState().actionPending, true)
  await h.store.cancel('mission-1')
  assert.equal(cancels, 0)
  pending.resolve(null)
  await first
  assert.equal(h.store.getState().actionPending, false)
  release()
  h.store.dispose()
})

test('VAF-STORE: session switch aborts an old action and ignores its late result', async () => {
  const pending = deferred<VafEvent>()
  const started = deferred<void>()
  let oldSignal: AbortSignal | undefined
  const h = harness({ client: {
    snapshot: async () => emptySnapshot(), events: async () => [], workflows: async () => [],
    pause: async () => null, cancel: async () => null, retry: async () => null, approve: async () => event(),
    async createMission(_sessionId, _mission, signal) { oldSignal = signal; started.resolve(); return pending.promise },
  } })
  const release = h.store.acquire()
  await h.store.poll()
  const action = h.store.createMission(mission())
  await started.promise
  h.store.setSession('session-b')
  assert.equal(oldSignal?.aborted, true)
  pending.resolve(event())
  await action
  assert.equal(h.store.getState().actionPending, false)
  assert.equal(h.store.getState().actionError, undefined)
  release()
  h.store.dispose()
})

test('VAF-STORE: dispose aborts an in-flight action', async () => {
  const pending = deferred<null>()
  const started = deferred<void>()
  let signal: AbortSignal | undefined
  const h = harness({ client: {
    snapshot: async () => emptySnapshot(), events: async () => [], workflows: async () => [],
    async pause(_sessionId, _missionId, callSignal) { signal = callSignal; started.resolve(); return pending.promise },
    cancel: async () => null, createMission: async () => event(), retry: async () => null, approve: async () => event(),
  } })
  h.store.acquire()
  await h.store.poll()
  const action = h.store.pause('mission-1')
  await started.promise
  h.store.dispose()
  assert.equal(signal?.aborted, true)
  pending.resolve(null)
  await action
})

test('VAF-STORE: approval pending identity reaches the exact workflow row', async () => {
  const pending = deferred<VafEvent>()
  const started = deferred<void>()
  const h = harness({ client: {
    snapshot: async () => emptySnapshot(), events: async () => [], workflows: async () => workflows(),
    pause: async () => null, cancel: async () => null, retry: async () => null, createMission: async () => event(),
    approve: async () => { started.resolve(); return pending.promise },
  } })
  function Probe() { return <VafView {...useVafViewProps(h.store)} /> }
  await act(async () => { root.render(<Probe />) })
  let action!: Promise<void>
  await act(async () => { action = h.store.approve('mission-1', 'proposal-1') })
  await started.promise
  const button = document.querySelector<HTMLButtonElement>('button[aria-label="Approve proposal-1"]')!
  assert.equal(button.textContent, 'Approving…')
  assert.equal(button.getAttribute('aria-busy'), 'true')
  assert.equal(button.disabled, true)
  await act(async () => { pending.resolve(event()); await action })
  h.store.dispose()
})

test('VAF-STORE: masked action denial clears cached state and requires snapshot reauthorization', async () => {
  const denial = new VafRemoteError('unknown-resource', 'Resource is not available', {})
  const h = harness({ client: {
    snapshot: async () => emptySnapshot(), events: async () => [], workflows: async () => workflows(),
    pause: async () => null, cancel: async () => null, retry: async () => null, createMission: async () => event(),
    approve: async () => { throw denial },
  } })
  const release = h.store.acquire()
  await h.store.poll()
  assert.ok(h.store.getState().snapshot)
  await h.store.approve('mission-1', 'proposal-1')
  const state = h.store.getState()
  assert.equal(state.permissionDenied, true)
  assert.equal(state.snapshot, undefined)
  assert.equal(state.events, undefined)
  assert.equal(state.workflows, undefined)
  assert.equal(h.scheduler.callbacks.size, 0)
  release()
  h.store.dispose()
})

test('VAF-STORE: mission action pending identity is limited to the targeted row', async () => {
  const pending = deferred<null>()
  const started = deferred<void>()
  const first = missionId('mission-1')
  const second = missionId('mission-2')
  const snapshot: VafSnapshot = {
    ...emptySnapshot(),
    missions: Object.fromEntries([first, second].map(id => [id, {
      id, objective: id, successCriteria: 'Done', constraints: 'None', budget: 1,
      deadlineAt: 2_000, status: 'executing' as const, contractIds: [], createdAt: 1_000,
    }])),
  }
  const h = harness({ client: {
    snapshot: async () => snapshot, events: async () => [], workflows: async () => [],
    pause: async () => { started.resolve(); return pending.promise },
    cancel: async () => null, retry: async () => null, createMission: async () => event(), approve: async () => event(),
  } })
  function Probe() { return <VafView {...useVafViewProps(h.store)} /> }
  await act(async () => { root.render(<Probe />) })
  let action!: Promise<void>
  await act(async () => { action = h.store.pause(first) })
  await started.promise
  const firstPause = document.querySelector<HTMLButtonElement>('button[aria-label="Pause mission-1"]')!
  const secondPause = document.querySelector<HTMLButtonElement>('button[aria-label="Pause mission-2"]')!
  assert.equal(firstPause.getAttribute('aria-busy'), 'true')
  assert.equal(secondPause.getAttribute('aria-busy'), null)
  await act(async () => { pending.resolve(null); await action })
  h.store.dispose()
})
