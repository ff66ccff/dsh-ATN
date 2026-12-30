/** CCE read-only view and shared-store contract tests, registered by observer-ui.test.tsx. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { act, type ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import {
  artifactHash,
  commandId,
  contractId,
  emptySnapshot,
  eventId,
  missionId,
  principalId,
  type CceCommand,
  type CceEvent,
  type CceSnapshot,
} from '../../src/cce/protocol.ts'
import { InMemoryJournal } from '../../src/cce/journal.ts'
import { applyCceEvent } from '../../src/client/cce/projection.ts'
import { CceView } from '../../src/client/cce/CceView.tsx'
import { CceStoreView, createCceStore } from '../../src/client/cce/store.tsx'
import { cceZh } from '../../src/client/cce/locales.ts'

export interface CceViewTestHarness {
  render: (element: ReactNode) => Promise<void>
}

function fixture(objective = 'Deliver <img src=x> safely'): CceSnapshot {
  const mission = missionId('mission-1')
  const contract = contractId('contract-1')
  const input = artifactHash('sha256-input')
  const output = artifactHash('sha256-output')
  return {
    ...emptySnapshot(),
    principals: {
      human: { id: principalId('human'), kind: 'human', displayName: 'Operator', epoch: 0 },
      worker: { id: principalId('worker'), kind: 'agent', displayName: 'Worker', epoch: 0 },
    },
    missions: {
      [mission]: {
        id: mission,
        objective,
        successCriteria: 'All checks pass',
        constraints: 'No network writes',
        budget: 100,
        deadlineAt: 2_000,
        status: 'executing',
        contractIds: [contract],
        createdAt: 1_000,
      },
    },
    contracts: {
      [contract]: {
        id: contract,
        missionId: mission,
        description: 'Inspect evidence',
        dependsOn: [],
        budget: 40,
        deadlineAt: 1_900,
        status: 'leased',
        lease: { principal: principalId('worker'), expiresAt: 1_800 },
      },
    },
    artifacts: {
      [output]: { hash: output, producer: principalId('worker'), labels: { confidentiality: 2, integrity: 3 } },
      [input]: { hash: input, producer: principalId('human'), labels: { confidentiality: 1, integrity: 3 } },
    },
    attestations: {
      'attestation-event-4': {
        id: 'attestation-event-4',
        artifactHash: output,
        contractId: contract,
        issuer: principalId('human'),
        verdict: 'accepted',
        labels: { confidentiality: 2, integrity: 3 },
        createdAt: 1_700,
        expiresAt: 3_000,
      },
    },
    provenance: {
      [output]: [{
        artifactHash: output,
        inputArtifactHashes: [input],
        contractId: contract,
        producer: principalId('worker'),
        at: 1_600,
      }],
    },
    budget: {
      'reservation-event-2': {
        id: 'reservation-event-2',
        missionId: mission,
        contractId: contract,
        amount: 40,
        state: 'unknown',
        usage: { inputTokens: 12, outputTokens: 4 },
        createdAt: 1_200,
      },
    },
    lastHash: output,
    eventCount: 4,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const flush = () => new Promise<void>(resolve => setImmediate(resolve))

async function incrementalFixture(): Promise<{ initial: CceSnapshot; event: CceEvent; latest: CceSnapshot }> {
  const journal = new InMemoryJournal()
  const actor = principalId('human')
  await journal.append({ type: 'principal.register', id: commandId('incremental-command-1'), at: 1_000,
    principal: { id: actor, kind: 'human', displayName: 'Operator', epoch: 0 } }, actor)
  await journal.append({ type: 'mission.create', id: commandId('incremental-command-2'), at: 1_100,
    missionId: missionId('mission-initial'), objective: 'Initial objective', successCriteria: 'Pass',
    constraints: 'Read only', budget: 10, deadlineAt: 5_000, contracts: [] }, actor)
  const initial = journal.snapshot()
  await journal.append({ type: 'mission.create', id: commandId('incremental-command-3'), at: 1_200,
    missionId: missionId('mission-incremental'), objective: 'Incremental objective', successCriteria: 'Pass',
    constraints: 'Read only', budget: 10, deadlineAt: 5_000, contracts: [] }, actor)
  return { initial, event: journal.events()[2], latest: journal.snapshot() }
}

export function registerCceViewTests(harness: CceViewTestHarness): void {
  test('CCE-PROJECTION: browser projection matches journal replay for every event type without mutating its input', async () => {
    const human = principalId('human')
    const worker = principalId('worker')
    const mission = missionId('mission-projection')
    const contract = contractId('contract-projection')
    const output = artifactHash('sha256-projection-output')
    const capability = {
      id: 'capability-projection', issuer: human, principal: worker, action: 'artifact.publish' as const,
      resource: 'artifact:projection', labels: { confidentiality: 1, integrity: 3 },
      expiresAt: 4_000, epoch: 0, caveats: [],
    }
    const commands: { command: CceCommand; actor: typeof human | typeof worker }[] = [
      { actor: human, command: { type: 'principal.register', id: commandId('command-1'), at: 1_000,
        principal: { id: human, kind: 'human', displayName: 'Operator', epoch: 0 } } },
      { actor: human, command: { type: 'principal.register', id: commandId('command-2'), at: 1_100,
        principal: { id: worker, kind: 'agent', displayName: 'Worker', epoch: 0 } } },
      { actor: human, command: { type: 'mission.create', id: commandId('command-3'), at: 1_200,
        missionId: mission, objective: 'Project safely', successCriteria: 'Parity', constraints: 'Read only', budget: 100,
        deadlineAt: 5_000, contracts: [{ id: contract, description: 'Produce evidence', dependsOn: [], budget: 40, deadlineAt: 4_500 }] } },
      { actor: worker, command: { type: 'contract.claim', id: commandId('command-4'), at: 1_300,
        missionId: mission, contractId: contract, leaseMs: 500 } },
      { actor: worker, command: { type: 'artifact.publish', id: commandId('command-6'), at: 1_350,
        missionId: mission, contractId: contract, artifactHash: output,
        labels: { confidentiality: 2, integrity: 3 }, inputs: [] } },
      { actor: worker, command: { type: 'contract.submit', id: commandId('command-5'), at: 1_400,
        missionId: mission, contractId: contract, artifactHash: output } },
      { actor: human, command: { type: 'attestation.issue', id: commandId('command-7'), at: 1_600,
        missionId: mission, contractId: contract, artifactHash: output, verdict: 'accepted',
        labels: { confidentiality: 2, integrity: 3 }, expiresAt: 4_000 } },
      { actor: human, command: { type: 'budget.reserve', id: commandId('command-8'), at: 1_700,
        missionId: mission, contractId: contract, amount: 40 } },
      { actor: human, command: { type: 'budget.settle', id: commandId('command-9'), at: 1_800,
        reservationId: 'reservation-event-8', outcome: 'unknown', usage: { inputTokens: 12, outputTokens: 4 } } },
      { actor: human, command: { type: 'capability.issue', id: commandId('command-10'), at: 1_900, capability } },
      { actor: human, command: { type: 'capability.revoke', id: commandId('command-11'), at: 2_000,
        capabilityId: capability.id, epoch: 1 } },
    ]
    const journal = new InMemoryJournal()
    const expected: CceSnapshot[] = []
    for (const { command, actor } of commands) {
      await journal.append(command, actor)
      expected.push(journal.snapshot())
    }
    const events = journal.events()
    let projected = emptySnapshot()
    for (let index = 0; index < events.length; index += 1) {
      const input = projected
      const before = structuredClone(input)
      projected = applyCceEvent(input, events[index])
      assert.deepEqual(input, before, 'Projection never mutates the authorized snapshot it received')
      assert.deepEqual(projected, expected[index], `Projection diverges from journal after ${events[index].type}`)
    }
  })

  test('CCE-PROJECTION: gaps, broken links, envelope mismatches, and stale actor epochs fail closed', async () => {
    const journal = new InMemoryJournal()
    const human = principalId('human')
    await journal.append({ type: 'principal.register', id: commandId('command-1'), at: 1_000,
      principal: { id: human, kind: 'human', displayName: 'Operator', epoch: 0 } }, human)
    await journal.append({ type: 'principal.register', id: commandId('command-2'), at: 1_100,
      principal: { id: human, kind: 'human', displayName: 'Duplicate', epoch: 0 } }, human)
    const [first, second] = journal.events()
    assert.throws(() => applyCceEvent(emptySnapshot(), second), (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'journal-corrupt')
      return true
    })
    assert.throws(() => applyCceEvent(emptySnapshot(), { ...first, previousHash: artifactHash('sha256-wrong') }), (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'journal-corrupt')
      return true
    })
    assert.throws(() => applyCceEvent(emptySnapshot(), { ...first, commandId: commandId('command-mismatch') }), (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'journal-corrupt')
      return true
    })
    const staleEpoch = { ...emptySnapshot(), principals: { [human]: { id: human, kind: 'human' as const, displayName: 'Operator', epoch: 1 } } }
    assert.throws(() => applyCceEvent(staleEpoch, first), (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'epoch-stale')
      return true
    })
  })

  test('CCE-VIEW: renders four localized read-only partitions without interpreting agent text', async () => {
    await harness.render(<CceView snapshot={fixture()} loading={false} stale={false} t={key => `[${key}]`} />)
    for (const key of ['mission', 'contract', 'evidence', 'budget'] as const) {
      assert.ok(document.querySelector(`section[aria-label="[${key}]"]`), `Missing ${key} partition`)
    }
    const text = document.body.textContent!
    assert.match(text, /Deliver <img src=x> safely/)
    assert.match(text, /All checks pass/)
    assert.match(text, /No network writes/)
    assert.match(text, /\[missionExecuting\]/)
    assert.match(text, /contract-1/)
    assert.match(text, /Inspect evidence/)
    assert.match(text, /\[contractLeased\]/)
    assert.match(text, /worker/)
    assert.match(text, /sha256-output/)
    assert.match(text, /sha256-input/)
    assert.match(text, /\[confidentiality\] 2/)
    assert.match(text, /\[integrity\] 3/)
    assert.match(text, /\[verdictAccepted\]/)
    assert.match(text, /\[budgetUnknown\]/)
    assert.match(text, /12/)
    assert.match(text, /\[unknown\]/)
    assert.doesNotMatch(text, /undefined/)
    assert.equal(document.querySelector('img'), null)
    assert.equal(document.querySelectorAll('input, select, textarea').length, 0)
    assert.equal(document.querySelectorAll('button').length, 0, 'A settled read-only view exposes no mutation controls')
  })

  test('CCE-VIEW: loading, empty, stale, error/retry and permission-denied are distinct accessible states', async () => {
    await harness.render(<CceView loading stale={false} t={key => `[${key}]`} />)
    assert.match(document.querySelector('[role="status"]')!.textContent!, /\[loading\]/)
    assert.equal(document.querySelectorAll('section').length, 0)

    await harness.render(<CceView loading={false} stale={false} t={key => `[${key}]`} />)
    assert.match(document.querySelector('[role="status"]')!.textContent!, /\[empty\]/)

    await harness.render(<CceView snapshot={fixture('Last authorized objective')} loading={false} stale t={key => `[${key}]`} />)
    const stale = document.querySelector('[data-cce-banner="stale"]')!
    assert.equal(stale.getAttribute('role'), 'status')
    assert.match(stale.textContent!, /\[stale\]/, 'Stale state has a text channel, not only a color')
    assert.match(document.body.textContent!, /Last authorized objective/)

    let retries = 0
    await harness.render(<CceView loading={false} stale={false} error="Observer unavailable" onRetry={() => { retries++ }} t={key => `[${key}]`} />)
    const alert = document.querySelector('[role="alert"]')!
    assert.match(alert.textContent!, /\[error\]/)
    assert.match(alert.textContent!, /Observer unavailable/)
    const retry = alert.querySelector('button')!
    assert.equal(retry.getAttribute('type'), 'button')
    assert.equal(retry.getAttribute('data-dsh-button'), 'true', 'Retry uses the DSH Button primitive')
    assert.equal(retry.textContent, '[retry]')
    assert.equal(retry.tabIndex, 0)
    retry.focus()
    assert.equal(document.activeElement, retry, 'Retry is reachable by native keyboard focus')
    await act(async () => { retry.click() })
    assert.equal(retries, 1)

    await harness.render(<CceView snapshot={fixture('Must not remain visible')} loading={false} stale error="Label denied" permissionDenied t={key => `[${key}]`} />)
    assert.match(document.querySelector('[role="alert"]')!.textContent!, /\[permissionDenied\]/)
    assert.doesNotMatch(document.body.textContent!, /Must not remain visible/)
    assert.equal(document.querySelectorAll('section').length, 0, 'Permission denial never renders a retained snapshot')

    await harness.render(<CceView snapshot={fixture('Hidden by error code')} loading={false} stale error="permission-denied" t={key => `[${key}]`} />)
    assert.match(document.querySelector('[role="alert"]')!.textContent!, /\[permissionDenied\]/)
    assert.doesNotMatch(document.body.textContent!, /Hidden by error code/)

    await harness.render(<CceView snapshot={fixture('Disconnected snapshot')} loading={false} stale error="Connection lost" t={key => `[${key}]`} />)
    assert.equal(document.querySelector('[role="status"]')!.textContent!.includes('[error]'), true)
    assert.match(document.body.textContent!, /Disconnected snapshot/)
    assert.match(document.querySelector('style')!.textContent!, /prefers-reduced-motion/)
    assert.equal([...document.querySelectorAll<HTMLElement>('[style]')].some(element => /animation|transition/i.test(element.getAttribute('style') ?? '')), false)
  })

  test('CCE-STORE: one shared read is reference-counted, push updates win, and late aborted responses are ignored', async () => {
    const calls: { signal: AbortSignal; value: ReturnType<typeof deferred<CceSnapshot | undefined>> }[] = []
    const store = createCceStore(signal => {
      const value = deferred<CceSnapshot | undefined>()
      calls.push({ signal, value })
      return value.promise
    })
    const releaseFirst = store.acquire()
    const releaseSecond = store.acquire()
    assert.equal(calls.length, 1, 'Header and sidebar share one in-flight read')
    assert.equal(store.getState().loading, true)

    calls[0].value.resolve(fixture('Read objective'))
    await flush()
    assert.equal(store.getState().snapshot?.missions[missionId('mission-1')]?.objective, 'Read objective')
    assert.equal(store.getState().loading, false)

    store.markStale()
    assert.equal(store.getState().stale, true)
    store.applySnapshot(fixture('Push objective'))
    assert.equal(store.getState().snapshot?.missions[missionId('mission-1')]?.objective, 'Push objective')
    assert.equal(store.getState().stale, false)

    store.retry()
    assert.equal(calls.length, 2)
    releaseFirst()
    assert.equal(calls[1].signal.aborted, false, 'One remaining consumer keeps the shared read alive')
    releaseSecond()
    assert.equal(calls[1].signal.aborted, true)
    calls[1].value.resolve(fixture('Late objective'))
    await flush()
    assert.equal(store.getState().snapshot?.missions[missionId('mission-1')]?.objective, 'Push objective')
    assert.equal(store.getState().loading, false)
    store.dispose()
  })

  test('CCE-STORE: failures retain a stale snapshot, retry recovers, and permission denial drops retained data', async () => {
    let genericCalls = 0
    const generic = createCceStore(async () => {
      if (genericCalls++ === 0) return fixture('Before failure')
      if (genericCalls === 2) throw new Error('Connection lost')
      return fixture('Recovered objective')
    })
    const releaseGeneric = generic.acquire()
    await flush()
    generic.retry()
    await flush()
    assert.equal(generic.getState().error, 'Connection lost')
    assert.equal(generic.getState().stale, true)
    assert.equal(generic.getState().snapshot?.missions[missionId('mission-1')]?.objective, 'Before failure')
    generic.retry()
    await flush()
    assert.equal(generic.getState().error, undefined)
    assert.equal(generic.getState().stale, false)
    assert.equal(generic.getState().snapshot?.missions[missionId('mission-1')]?.objective, 'Recovered objective')
    releaseGeneric()
    generic.dispose()

    let deniedCalls = 0
    const denied = createCceStore(async () => {
      if (deniedCalls++ === 0) throw Object.assign(new Error('Observe denied'), { code: 'label-denied' })
      return fixture('Authorized after retry')
    })
    const releaseDenied = denied.acquire()
    await flush()
    assert.equal(denied.getState().permissionDenied, true)
    assert.equal(denied.getState().error, 'Observe denied')
    assert.equal(denied.getState().snapshot, undefined)
    denied.retry()
    await flush()
    assert.equal(denied.getState().permissionDenied, false)
    assert.equal(denied.getState().snapshot?.missions[missionId('mission-1')]?.objective, 'Authorized after retry')
    releaseDenied()
    denied.dispose()

    const notLive = createCceStore(async () => { throw Object.assign(new Error('Principal not live'), { code: 'not-live-principal' }) })
    const releaseNotLive = notLive.acquire()
    await flush()
    assert.equal(notLive.getState().permissionDenied, true)
    assert.equal(notLive.getState().snapshot, undefined)
    releaseNotLive()
    notLive.dispose()
  })

  test('CCE-STORE-INCREMENTAL: applies cursor events after the first snapshot and shares one poll across consumers', async () => {
    const { initial, event } = await incrementalFixture()
    const eventCalls: { cursor: number; signal: AbortSignal }[] = []
    let snapshotCalls = 0
    const store = createCceStore(async () => { snapshotCalls++; return initial }, async (cursor, signal) => {
      eventCalls.push({ cursor, signal })
      return [event]
    })
    const releaseFirst = store.acquire()
    const releaseSecond = store.acquire()
    await flush()
    await flush()
    assert.equal(snapshotCalls, 1)
    assert.equal(eventCalls.length, 1, 'Header and sidebar share one incremental read')
    assert.equal(eventCalls[0].cursor, initial.eventCount)
    assert.equal(store.getState().snapshot?.missions[missionId('mission-incremental')]?.objective, 'Incremental objective')
    assert.equal(store.getState().error, undefined)
    releaseFirst()
    releaseSecond()
    store.dispose()
  })

  test('CCE-STORE-INCREMENTAL: undefined and empty snapshots poll from cursor zero until missions appear', async () => {
    const journal = new InMemoryJournal()
    const actor = principalId('human')
    await journal.append({ type: 'principal.register', id: commandId('empty-command-1'), at: 1_000,
      principal: { id: actor, kind: 'human', displayName: 'Operator', epoch: 0 } }, actor)
    await journal.append({ type: 'mission.create', id: commandId('empty-command-2'), at: 1_100,
      missionId: missionId('mission-after-empty'), objective: 'Mission after empty snapshot', successCriteria: 'Pass',
      constraints: 'Read only', budget: 10, deadlineAt: 5_000, contracts: [] }, actor)
    const events = journal.events()
    const t = (key: keyof typeof cceZh) => cceZh[key]
    for (const initial of [undefined, emptySnapshot()]) {
      const calls: { cursor: number; signal: AbortSignal }[] = []
      const store = createCceStore(async () => initial, async (cursor, signal) => {
        calls.push({ cursor, signal })
        return events
      })
      await harness.render(<CceStoreView store={store} active t={t} />)
      await act(async () => { await flush(); await flush() })
      assert.equal(calls.length, 1, 'An empty projection still starts incremental reads')
      assert.equal(calls[0].cursor, 0)
      assert.match(document.body.textContent!, /Mission after empty snapshot/)
      await harness.render(null)
      assert.equal(calls[0].signal.aborted, true)
      store.dispose()
    }
  })

  test('CCE-STORE-INCREMENTAL: a gap or conflict discards the batch and reloads a fresh snapshot', async () => {
    const { initial, event, latest } = await incrementalFixture()
    let snapshotCalls = 0
    let eventCalls = 0
    const store = createCceStore(async () => ++snapshotCalls === 1 ? initial : latest, async () => {
      eventCalls++
      return [{ ...event, id: eventId('event-4') }]
    })
    const release = store.acquire()
    await flush()
    await flush()
    await flush()
    assert.equal(eventCalls, 1)
    assert.equal(snapshotCalls, 2, 'A non-contiguous event batch triggers snapshot reconciliation')
    assert.deepEqual(store.getState().snapshot, latest)
    assert.equal(store.getState().error, undefined)
    release()
    store.dispose()
  })

  test('CCE-STORE-INCREMENTAL: permission denial clears retained data and hidden consumers abort late events', async () => {
    const deniedFixture = await incrementalFixture()
    const denied = createCceStore(async () => deniedFixture.initial, async () => {
      throw Object.assign(new Error('Observe denied'), { code: 'label-denied' })
    })
    const releaseDenied = denied.acquire()
    await flush()
    await flush()
    assert.equal(denied.getState().permissionDenied, true)
    assert.equal(denied.getState().snapshot, undefined)
    assert.equal(denied.getState().stale, false)
    releaseDenied()
    denied.dispose()

    const { initial, event } = await incrementalFixture()
    const pending = deferred<readonly CceEvent[]>()
    let signal!: AbortSignal
    const visible = createCceStore(async () => initial, async (_cursor, current) => {
      signal = current
      return pending.promise
    })
    const releaseVisible = visible.acquire()
    await flush()
    assert.equal(visible.getState().snapshot, initial)
    releaseVisible()
    assert.equal(signal.aborted, true)
    pending.resolve([event])
    await flush()
    assert.equal(visible.getState().snapshot, initial, 'A late event cannot mutate a hidden store')
    visible.dispose()
  })

  test('CCE-STORE-VIEW: first active render is loading rather than a premature empty state', () => {
    const store = createCceStore(async () => undefined)
    const html = renderToString(<CceStoreView store={store} active t={key => `[${key}]`} />)
    assert.match(html, /\[loading\]/)
    assert.doesNotMatch(html, /\[empty\]/)
    store.dispose()
  })

  test('CCE-STORE-VIEW: retry preserves keyboard focus while the shared read is pending', async () => {
    const calls: { signal: AbortSignal; value: ReturnType<typeof deferred<CceSnapshot | undefined>> }[] = []
    const store = createCceStore(signal => {
      const value = deferred<CceSnapshot | undefined>()
      calls.push({ signal, value })
      return value.promise
    })
    const t = (key: keyof typeof cceZh) => cceZh[key]
    await harness.render(<CceStoreView store={store} active t={t} />)
    await act(async () => { calls[0].value.reject(new Error('Offline')) })
    const retry = document.querySelector<HTMLButtonElement>('[data-cce-banner="error"] button')!
    retry.focus()
    await act(async () => { retry.click() })
    assert.equal(document.activeElement, retry, 'Retry remains mounted and focused during the pending read')
    assert.ok(document.querySelector('[data-cce-banner="loading"]'))
    await harness.render(null)
    store.dispose()
  })

  test('CCE-STORE-VIEW: inactive consumers do not read and multiple active views share one abortable request', async () => {
    const calls: { signal: AbortSignal; value: ReturnType<typeof deferred<CceSnapshot | undefined>> }[] = []
    const store = createCceStore(signal => {
      const value = deferred<CceSnapshot | undefined>()
      calls.push({ signal, value })
      return value.promise
    })
    const t = (key: keyof typeof cceZh) => cceZh[key]
    await harness.render(<><CceStoreView store={store} active={false} t={t} /><CceStoreView store={store} active={false} t={t} /></>)
    assert.equal(calls.length, 0)
    await harness.render(<><CceStoreView store={store} active t={t} /><CceStoreView store={store} active t={t} /></>)
    assert.equal(calls.length, 1)
    assert.equal(document.querySelectorAll('.cce-view').length, 2)
    calls[0].value.resolve(fixture('Shared sidebar objective'))
    await act(async () => { await flush() })
    assert.equal(document.querySelectorAll('.cce-view').length, 2)
    assert.match(document.body.textContent!, /Shared sidebar objective/)
    await harness.render(null)
    assert.equal(calls[0].signal.aborted, true)
    store.dispose()
  })
}
