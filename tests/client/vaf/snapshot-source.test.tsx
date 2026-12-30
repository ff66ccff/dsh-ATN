/** Owner-only Remote snapshot source: bounded serial polling and lifetime isolation. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  artifactHash,
  commandId,
  contractId,
  emptySnapshot,
  eventId,
  missionId,
  principalId,
  type VafEvent,
  type VafSnapshot,
} from '../../../src/vaf/protocol.ts'
import type { VafWorkflowView } from '../../../src/client/vaf/types.ts'
import { VafRemoteError, type VafClient } from '../../../src/client/vaf/transport.ts'
import { createVafSnapshotSource } from '../../../src/client/vaf/snapshot-source.ts'

function event(index: number): VafEvent {
  const id = commandId('command-' + index)
  return {
    id: eventId('event-' + index), commandId: id, type: 'mission.create', at: 1_000 + index,
    actor: principalId('human'), actorEpoch: 0,
    payload: {
      type: 'mission.create', id, at: 1_000 + index, missionId: missionId('mission-' + index),
      objective: 'Objective ' + index, successCriteria: 'Criteria ' + index, constraints: 'Constraints ' + index,
      budget: 5, deadlineAt: 2_000 + index,
      contracts: [{ id: contractId('contract-' + index), description: 'Contract ' + index, budget: 5, deadlineAt: 2_000 + index }],
    },
    previousHash: null, hash: artifactHash(String(index).padStart(64, '0')),
  }
}

function workflows(): readonly VafWorkflowView[] {
  return [{ missionId: 'mission-1', proposalId: 'proposal-1', status: 'pending', payload: { reason: 'review' } }]
}

function unknownUsageSnapshot(): VafSnapshot {
  return {
    ...emptySnapshot(), eventCount: 4,
    budget: {
      'reservation-1': {
        id: 'reservation-1', missionId: missionId('mission-1'), amount: 5,
        state: 'unknown', outcome: 'unknown', createdAt: 1_000,
      },
    },
  }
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
    schedule(callback: () => void, _delay: number) {
      const id = next++
      callbacks.set(id, () => { callbacks.delete(id); callback() })
      return id
    },
    cancel(handle: unknown) { callbacks.delete(handle as number) },
  }
}

interface HarnessOptions {
  readonly snapshot?: VafSnapshot
  readonly readSnapshot?: VafClient['snapshot']
  readonly readEvents?: VafClient['events']
  readonly readWorkflows?: VafClient['workflows']
  readonly maxEvents?: number
}

function harness(options: HarnessOptions = {}) {
  const value = options.snapshot ?? emptySnapshot()
  const snapshotCalls: Array<{ sessionId: string; signal: AbortSignal }> = []
  const eventCalls: Array<{ sessionId: string; cursor: number; signal: AbortSignal }> = []
  const workflowCalls: Array<{ sessionId: string; signal: AbortSignal }> = []
  const scheduler = fakeScheduler()
  const client: Pick<VafClient, 'snapshot' | 'events' | 'workflows'> = {
    async snapshot(sessionId, signal) {
      snapshotCalls.push({ sessionId, signal })
      return options.readSnapshot ? options.readSnapshot(sessionId, signal) : value
    },
    async events(sessionId, cursor, signal) {
      eventCalls.push({ sessionId, cursor, signal })
      return options.readEvents ? options.readEvents(sessionId, cursor, signal) : []
    },
    async workflows(sessionId, signal) {
      workflowCalls.push({ sessionId, signal })
      return options.readWorkflows ? options.readWorkflows(sessionId, signal) : workflows()
    },
  }
  const source = createVafSnapshotSource({
    sessionId: 'session-a', client, pollIntervalMs: 1_000,
    maxEvents: options.maxEvents ?? 100, scheduler,
  })
  return { source, snapshotCalls, eventCalls, workflowCalls, scheduler }
}

test('VAF-SOURCE: uses the owner-only snapshot unchanged and initializes the cursor from eventCount', async () => {
  const snapshot = unknownUsageSnapshot()
  const refreshed = { ...snapshot, eventCount: 5 }
  const received: VafEvent[] = []
  let reads = 0
  let snapshots = 0
  const h = harness({ readSnapshot: async () => ++snapshots === 1 ? snapshot : refreshed, readEvents: async (_sessionId, _cursor, signal) => {
    signal.throwIfAborted()
    if (++reads > 1) return []
    const value = event(5)
    received.push(value)
    return [value]
  } })
  h.source.start()
  await h.source.poll()
  const state = h.source.getState()
  assert.equal(state.snapshot, refreshed)
  assert.equal(state.snapshot?.budget['reservation-1']?.state, 'unknown')
  assert.equal(state.snapshot?.budget['reservation-1']?.outcome, 'unknown')
  assert.equal(Object.hasOwn(state.snapshot!.budget['reservation-1']!, 'usage'), false)
  assert.equal(Object.hasOwn(state.snapshot!.budget['reservation-1']!, 'settledUsd'), false)
  assert.deepEqual(state.events, received)
  assert.equal(state.snapshot, refreshed, 'events must never be folded into domain state')
  assert.deepEqual(h.eventCalls.map(call => call.cursor), [4, 5])
  assert.equal(state.loading, false)
  assert.equal(state.stale, false)
  h.source.dispose()
})

test('VAF-SOURCE: initial readiness waits for snapshot, events and workflows', async () => {
  const eventsPending = deferred<readonly VafEvent[]>()
  const workflowsPending = deferred<readonly VafWorkflowView[]>()
  const eventsStarted = deferred<void>()
  const workflowsStarted = deferred<void>()
  const h = harness({
    snapshot: { ...emptySnapshot(), eventCount: 2 },
    readEvents: async () => { eventsStarted.resolve(); return eventsPending.promise },
    readWorkflows: async () => { workflowsStarted.resolve(); return workflowsPending.promise },
  })
  h.source.start()
  await eventsStarted.promise
  assert.equal(h.source.getState().loading, true)
  assert.equal(h.source.getState().snapshot?.eventCount, 2)
  assert.equal(h.workflowCalls.length, 0)
  eventsPending.resolve([])
  await workflowsStarted.promise
  assert.equal(h.source.getState().loading, true)
  assert.equal(h.source.getState().workflows, undefined)
  workflowsPending.resolve(workflows())
  await h.source.poll()
  assert.equal(h.source.getState().loading, false)
  assert.deepEqual(h.source.getState().workflows, workflows())
  h.source.dispose()
})

test('VAF-SOURCE: bounds trace rows while advancing the cursor by every received event', async () => {
  const batches = [[event(5), event(6), event(7)], []] as const
  let batch = 0
  let snapshots = 0
  const h = harness({
    maxEvents: 2,
    readSnapshot: async () => ({ ...emptySnapshot(), eventCount: ++snapshots >= 2 ? 7 : 4 }),
    readEvents: async () => batches[batch++] ?? [],
  })
  h.source.start()
  await h.source.poll()
  assert.deepEqual(h.source.getState().events?.map(value => value.id), ['event-6', 'event-7'])
  await h.source.poll()
  assert.equal(h.eventCalls.at(-1)?.cursor, 7)
  h.source.dispose()
})

test('VAF-SOURCE: serializes poll cycles and reads workflows only after events settle', async () => {
  const pending = deferred<readonly VafEvent[]>()
  const started = deferred<void>()
  let events = 0
  const h = harness({ readEvents: async () => {
    events++
    started.resolve()
    return events === 1 ? pending.promise : []
  } })
  h.source.start()
  await started.promise
  const first = h.source.poll()
  const second = h.source.poll()
  assert.equal(first, second)
  assert.equal(h.workflowCalls.length, 0)
  pending.resolve([event(1)])
  await first
  assert.equal(h.workflowCalls.length, 2)
  h.source.dispose()
})

test('VAF-SOURCE: marks retained data stale before snapshot refresh I/O', async () => {
  const pending = deferred<VafSnapshot>()
  const started = deferred<void>()
  let refreshes = 0
  const snapshot = emptySnapshot()
  const h = harness({ readSnapshot: async () => {
    refreshes++
    if (refreshes >= 3) { started.resolve(); return pending.promise }
    return snapshot
  } })
  h.source.start()
  await h.source.poll()
  const poll = h.source.poll()
  await started.promise
  assert.equal(h.source.getState().loading, true)
  assert.equal(h.source.getState().stale, true)
  pending.resolve(snapshot)
  await poll
  assert.equal(h.source.getState().loading, false)
  assert.equal(h.source.getState().stale, false)
  h.source.dispose()
})

test('VAF-SOURCE: advances the cursor and marks stale before post-event snapshot I/O', async () => {
  const pending = deferred<VafSnapshot>()
  const started = deferred<void>()
  let snapshots = 0
  let eventReads = 0
  const h = harness({
    readSnapshot: async () => {
      snapshots++
      if (snapshots >= 2) { started.resolve(); return pending.promise }
      return emptySnapshot()
    },
    readEvents: async () => ++eventReads === 1 ? [event(1)] : [],
  })
  h.source.start()
  await started.promise
  assert.equal(h.source.getState().loading, true)
  assert.equal(h.source.getState().stale, true)
  assert.deepEqual(h.source.getState().events?.map(value => value.id), ['event-1'])
  pending.resolve({ ...emptySnapshot(), eventCount: 1 })
  await h.source.poll()
  assert.equal(h.source.getState().stale, false)
  assert.equal(h.eventCalls.at(-1)?.cursor, 1)
  h.source.dispose()
})

test('VAF-SOURCE: a later snapshot cannot skip events after the last consumed cursor', async () => {
  let count = 0
  const h = harness({
    readSnapshot: async () => ({ ...emptySnapshot(), eventCount: count }),
    readEvents: async (_sessionId, cursor) => cursor === 0 && count === 1 ? [event(1)] : [],
  })
  h.source.start()
  await h.source.poll()
  assert.deepEqual(h.source.getState().events, [])
  count = 1
  await h.source.poll()
  assert.deepEqual(h.source.getState().events?.map(value => value.id), ['event-1'])
  assert.deepEqual(h.eventCalls.map(call => call.cursor), [0, 0, 0])
  assert.equal(h.source.getState().snapshot?.eventCount, 1)
  assert.equal(h.source.getState().stale, false)
  h.source.dispose()
})

test('VAF-SOURCE: post-event refresh drains events committed before the refreshed snapshot', async () => {
  let snapshots = 0
  const h = harness({
    readSnapshot: async () => ({ ...emptySnapshot(), eventCount: ++snapshots === 1 ? 0 : 2 }),
    readEvents: async (_sessionId, cursor) => cursor === 0 ? [event(1)] : cursor === 1 ? [event(2)] : [],
  })
  h.source.start()
  await h.source.poll()
  assert.deepEqual(h.source.getState().events?.map(value => value.id), ['event-1', 'event-2'])
  assert.deepEqual(h.eventCalls.slice(0, 3).map(call => call.cursor), [0, 1, 2])
  assert.equal(h.source.getState().snapshot?.eventCount, 2)
  assert.equal(h.source.getState().stale, false)
  h.source.dispose()
})

test('VAF-SOURCE: a non-denied read failure retains stale data and retry clears it', async () => {
  let fail = true
  const failure = new Error('events unavailable')
  const snapshot = unknownUsageSnapshot()
  const h = harness({ snapshot, readEvents: async () => { if (fail) throw failure; return [] } })
  h.source.start()
  await h.source.poll()
  assert.equal(h.source.getState().snapshot, snapshot)
  assert.equal(h.source.getState().stale, true)
  assert.equal(h.source.getState().error, failure)
  assert.equal(h.source.getState().permissionDenied, false)
  fail = false
  await h.source.retry()
  assert.equal(h.source.getState().stale, false)
  assert.equal(h.source.getState().error, undefined)
  h.source.dispose()
})

for (const endpoint of ['snapshot', 'events', 'workflows'] as const) {
  test('VAF-SOURCE: masked unknown-resource from ' + endpoint + ' clears all retained data and stops polling', async () => {
    let deny = false
    const denial = new VafRemoteError('unknown-resource', 'Resource is not available', {})
    const h = harness({
      snapshot: unknownUsageSnapshot(),
      readSnapshot: async () => { if (deny && endpoint === 'snapshot') throw denial; return unknownUsageSnapshot() },
      readEvents: async () => { if (deny && endpoint === 'events') throw denial; return [] },
      readWorkflows: async () => { if (deny && endpoint === 'workflows') throw denial; return workflows() },
    })
    h.source.start()
    await h.source.poll()
    assert.ok(h.source.getState().snapshot)
    deny = true
    await h.source.poll()
    const state = h.source.getState()
    assert.equal(state.permissionDenied, true)
    assert.equal(state.snapshot, undefined)
    assert.equal(state.events, undefined)
    assert.equal(state.workflows, undefined)
    assert.equal(state.error, denial)
    assert.equal(h.scheduler.callbacks.size, 0)
    const calls = h.snapshotCalls.length + h.eventCalls.length + h.workflowCalls.length
    await h.source.poll()
    assert.equal(h.snapshotCalls.length + h.eventCalls.length + h.workflowCalls.length, calls, 'denied reads must not poll')
    h.source.dispose()
  })
}

test('VAF-SOURCE: retry reauthorizes with a fresh snapshot before republishing data', async () => {
  let deny = true
  const h = harness({ readSnapshot: async () => {
    if (deny) throw new VafRemoteError('unknown-resource', 'Resource is not available', {})
    return emptySnapshot()
  } })
  h.source.start()
  await h.source.poll()
  assert.equal(h.source.getState().permissionDenied, true)
  deny = false
  await h.source.retry()
  assert.equal(h.source.getState().permissionDenied, false)
  assert.equal(h.source.getState().loading, false)
  assert.deepEqual(h.source.getState().workflows, workflows())
  assert.ok(h.snapshotCalls.length >= 2)
  h.source.dispose()
})

test('VAF-SOURCE: session switch aborts old snapshot reads and ignores their late responses', async () => {
  const oldRead = deferred<VafSnapshot>()
  const oldStarted = deferred<void>()
  const oldSignal = deferred<AbortSignal>()
  const snapshotA = { ...emptySnapshot(), eventCount: 2 }
  const snapshotB = { ...emptySnapshot(), eventCount: 7 }
  let blockOld = false
  const h = harness({ readSnapshot: async (sessionId, signal) => {
    if (sessionId === 'session-a' && blockOld) {
      oldSignal.resolve(signal); oldStarted.resolve(); return oldRead.promise
    }
    return sessionId === 'session-a' ? snapshotA : snapshotB
  } })
  h.source.start()
  await h.source.poll()
  blockOld = true
  const oldPoll = h.source.poll()
  await oldStarted.promise
  h.source.setSession('session-b')
  const newPoll = h.source.poll()
  assert.equal((await oldSignal.promise).aborted, true)
  await newPoll
  oldRead.resolve(snapshotA)
  await oldPoll
  assert.equal(h.source.getState().snapshot, snapshotB)
  assert.deepEqual(h.source.getState().events, [])
  assert.equal(h.eventCalls[0]?.sessionId, 'session-a')
  assert.equal(h.eventCalls[0]?.cursor, 2)
  assert.ok(h.eventCalls.filter(call => call.sessionId === 'session-b').every(call => call.cursor === 7))
  h.source.dispose()
})

test('VAF-SOURCE: a late events rejection cannot overwrite a newer session snapshot', async () => {
  const pending = deferred<readonly VafEvent[]>()
  const started = deferred<void>()
  const h = harness({ readEvents: async sessionId => {
    if (sessionId === 'session-a') { started.resolve(); return pending.promise }
    return []
  } })
  h.source.start()
  await started.promise
  h.source.setSession('session-b')
  await h.source.poll()
  pending.reject(new Error('late events failure'))
  await h.source.poll()
  assert.equal(h.source.getState().snapshot?.eventCount, 0)
  assert.equal(h.source.getState().error, undefined)
  assert.equal(h.source.getState().permissionDenied, false)
  h.source.dispose()
})

test('VAF-SOURCE: stop and dispose invalidate late reads', async () => {
  const pending = deferred<readonly VafEvent[]>()
  const started = deferred<void>()
  const h = harness({ readEvents: async () => { started.resolve(); return pending.promise } })
  h.source.start()
  await started.promise
  const poll = h.source.poll()
  h.source.stop()
  pending.resolve([event(1)])
  await poll
  assert.equal(h.source.getState().events, undefined)
  assert.equal(h.source.getState().loading, false)
  h.source.dispose()
  assert.equal(h.scheduler.callbacks.size, 0)
})

test('VAF-SOURCE: automatic polling reauthorizes through snapshot and keeps one timer', async () => {
  const h = harness()
  h.source.start()
  await h.source.poll()
  assert.equal(h.scheduler.callbacks.size, 1)
  const before = h.snapshotCalls.length
  for (const callback of h.scheduler.callbacks.values()) callback()
  await h.source.poll()
  assert.ok(h.snapshotCalls.length > before)
  assert.equal(h.scheduler.callbacks.size, 1)
  h.source.dispose()
})