import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import {
  AuthorityStore, type Budget, type StorePlan, type StoreWork, type StoreAuthorization,
} from '../../../../src/mesh/v3/store.ts'

const zero = { tokens: 0, microUsd: 0, requests: 0 }
const cost = { tokens: 4, microUsd: 3, requests: 1 }
const criteria = [{ criterionId: 'quality', weight: 1, checks: ['unit'] }]
const config = {
  runId: 'r', repoKey: 'repo', target: 'delivery', baseline: 'base', policyVersion: 'p1',
  budget: { tokens: 10, microUsd: 10, requests: 3 }, criteria,
}
const viewer = { scopeId: 'view', generation: 1, audiences: ['blue'] }
const candidate = { artifactId: 'patch', version: 1, workId: 'a', digest: 'd1', tree: 'tree1' }

function fixture(t: TestContext, authorize: (request: StoreAuthorization) => boolean = () => true) {
  let now = 100
  const db = new AuthorityStore(':memory:', { authorize, now: () => now })
  t.after(() => db.close())
  db.createRun(config)
  const run = (id = 'r') => db.getRun(id)
  function add(workId: string, extra: Partial<StoreWork> = {}, id = 'r') {
    db.addWork(id, { workId, scope: 'blue', ...extra }, run(id).rev, run(id).epoch)
  }
  function plan(workId: string, attemptId: string, extra: Partial<StorePlan> = {}, id = 'r'): StorePlan {
    return {
      work: [{ workId, rev: db.getWork(id, workId).rev }], attemptId, audience: 'blue',
      payloadDigest: 'payload', route: 'test', priceVersion: 'v1', outputLimit: 2,
      max: cost, unheldMandatoryTail: zero, expiry: 200, ...extra,
    }
  }
  function admit(p: StorePlan, id = 'r') {
    return db.admitPlan(id, p, run(id).rev, run(id).epoch, 'op-' + p.attemptId)
  }
  function edge(workId: string, predecessor: string, version = 1) {
    db.addDependency('r', { workId, predecessor, artifactId: 'patch', version, verdict: 'accepted' },
      run().rev, run().epoch)
  }
  function verdict(status: 'checked' | 'integrated' | 'accepted' | 'check_unavailable' | 'failed_check', version = 1) {
    db.recordVerdict('r', { artifactId: 'patch', version, status }, run().rev, run().epoch)
  }
  return { db, add, plan, admit, run, edge, verdict, expire: () => { now = 200 } }
}

test('admission is authorized, epoch/revision checked, atomic across work and idempotent by operation', t => {
  let allow = false
  const { db, add, plan, run } = fixture(t, req => req.action !== 'admit' || allow)
  add('a')
  add('b')
  const p = plan('a', 'x')
  const { rev, epoch } = run()
  const admit = (input = p, r = rev, e = epoch) => db.admitPlan('r', input, r, e, 'op')
  assert.throws(() => admit(), /unauthorized/)
  allow = true
  assert.throws(() => admit(p, rev - 1), /revision-conflict/)
  assert.throws(() => admit(p, rev, epoch + 1), /epoch-conflict/)
  assert.throws(() => admit({ ...p, work: [...p.work, { workId: 'b', rev: 999 }] }), /work-revision/)
  assert.throws(() => admit({ ...p, audience: 'red' }), /scope/)
  assert.equal(run().rev, rev)
  assert.deepEqual(run().held, zero)
  const first = admit()
  assert.equal(first.state, 'reserved')
  assert.equal(first.receipt, 'initiated')
  assert.deepEqual(admit(), first)
  assert.throws(() => admit({ ...p, payloadDigest: 'changed' }), /op-id-conflict/)
  assert.throws(() => admit({ ...p, max: zero }), /op-id-conflict/)
  assert.throws(() => db.admitPlan('r', plan('a', 'y'), run().rev, epoch, 'other'), /work-not-ready/)
  assert.equal(run().rev, rev + 1)
  assert.deepEqual(run().held, cost)
  db.markDispatching('x')
  assert.equal(admit().state, 'dispatching')
  allow = false
  assert.throws(() => admit(), /unauthorized/)
})

for (const axis of ['tokens', 'microUsd', 'requests'] as const) {
  test('budget includes held, settled and unheld mandatory tail on ' + axis, t => {
    const { db, add, plan, admit, run } = fixture(t)
    add('a')
    add('b')
    admit(plan('a', 'x'))
    const tail: Budget = { ...zero, [axis]: config.budget[axis] - 2 * cost[axis] + 1 }
    const p = plan('b', 'y', { unheldMandatoryTail: tail })
    assert.throws(() => admit(p), /budget-exceeded/)
    assert.throws(() => admit({ ...p, max: { ...cost, [axis]: -1 } }), /invalid-budget/)
    db.markDispatching('x')
    assert.throws(() => db.releaseHold('x'), /not-undispatched/)
    db.settleAttempt('x', cost)
    const after = run()
    db.settleAttempt('x', cost)
    assert.deepEqual(run(), after)
    assert.throws(() => db.settleAttempt('x', zero), /settlement-conflict/)
    assert.deepEqual(run().settled, cost)
    assert.deepEqual(run().held, zero)
    assert.throws(() => admit(p), /budget-exceeded/)
    admit({ ...p, unheldMandatoryTail: { ...tail, [axis]: tail[axis] - 1 } })
    db.releaseHold('y')
    assert.deepEqual(run().held, zero)
    assert.equal(db.getAttempt('y').receipt, 'failed')
  })
}

test('DAG rejects missing nodes and cycles, waits for exact evidence and re-blocks on invalidation', t => {
  let trusted = false
  const { db, add, edge, run, admit, plan, verdict } = fixture(t, req => req.action !== 'verify' || trusted)
  for (const id of ['a', 'b', 'c', 'd']) add(id)
  edge('b', 'a')
  edge('c', 'b')
  edge('d', 'a', 2)
  const before = run()
  assert.throws(() => edge('a', 'missing'), /work-missing/)
  assert.throws(() => edge('a', 'c'), /cycle/)
  assert.throws(() => edge('a', 'a'), /cycle/)
  assert.deepEqual(run(), before)
  const state = (id: string) => db.getWork('r', id).state
  assert.equal(state('b'), 'blocked')
  assert.throws(() => admit(plan('b', 'y')), /work-not-ready/)
  admit(plan('a', 'x'))
  db.markDispatching('x')
  db.settleAttempt('x', cost, [candidate])
  assert.throws(() => verdict('checked'), /unauthorized/)
  trusted = true
  assert.throws(() => verdict('accepted'), /verdict-transition/)
  verdict('check_unavailable')
  verdict('checked')
  assert.equal(state('b'), 'blocked')
  verdict('integrated')
  verdict('accepted')
  assert.equal(state('b'), 'ready')
  assert.equal(state('d'), 'blocked')
  const y = plan('b', 'y')
  admit(y)
  db.invalidateArtifact('r', 'patch', 1, run().rev, run().epoch)
  assert.throws(() => db.markDispatching('y'), /work-|dependency/)
  db.releaseHold('y')
  assert.equal(state('b'), 'blocked')
  assert.equal(db.getArtifact('r', 'patch', 1).invalidated, true)
  assert.equal(admit(y).state, 'released')
  assert.throws(() => admit({ ...y, attemptId: 'fresh' }), /work-/)
})

test('criteria are versioned and frozen, old evidence cannot advance or be overwritten', t => {
  const { db, add, edge, run, admit, plan, verdict } = fixture(t)
  add('a')
  add('b')
  edge('b', 'a')
  admit(plan('a', 'x'))
  db.markDispatching('x')
  db.settleAttempt('x', cost, [candidate])
  verdict('failed_check')
  assert.throws(() => verdict('checked'), /verdict-transition/)
  db.reviseCriteria('r', [{ ...criteria[0], weight: 2 }], run().rev, run().epoch)
  assert.equal(run().criteriaVersion, 2)
  assert.deepEqual(db.getCriteria('r', 1), criteria)
  assert.equal(db.getCriteria('r', 2)[0].weight, 2)
  assert.throws(() => verdict('checked'), /stale-artifact/)
  admit(plan('a', 'y'))
  db.markDispatching('y')
  assert.throws(() => db.settleAttempt('y', cost, [{ ...candidate, digest: 'other' }]), /artifact-conflict/)
  assert.equal(db.getArtifact('r', 'patch', 1).digest, 'd1')
  assert.deepEqual(run().held, cost)
  db.settleAttempt('y', cost, [{ ...candidate, version: 2 }])
  verdict('checked', 2)
  verdict('integrated', 2)
  verdict('accepted', 2)
  assert.equal(db.getWork('r', 'b').state, 'blocked')
})

test('grouped leases span runs, normalize aliases and glob ancestors, require drain and never reuse fences', t => {
  const { db, add, plan, admit, expire } = fixture(t)
  db.createRun({ ...config, runId: 's' })
  add('a', { writes: [{ path: 'Src\\module\\file.ts', aliases: ['linked/file.ts'] }], logical: ['api'] })
  const x = admit(plan('a', 'x'))
  db.assertLease('x', x.fence)
  db.markDispatching('x')
  for (const [id, extra] of Object.entries({
    parent: { writes: [{ path: 'free' }, { path: 'src' }] },
    alias: { writes: [{ path: './LINKED/file.ts' }] },
    glob: { writes: [{ path: 'src/mod*/**' }] },
    exact: { writes: [{ path: 'src/module/file.ts' }] },
    logic: { logical: ['api'] },
  })) {
    add(id, extra, 's')
    assert.throws(() => admit(plan(id, id, {}, 's'), 's'), /lease-conflict/)
  }
  add('free', { writes: [{ path: 'free' }] }, 's')
  admit(plan('free', 'free', {}, 's'), 's')
  db.releaseHold('free')
  expire()
  assert.throws(() => db.assertLease('x', x.fence), /expired/)
  const next = plan('exact', 'next', { expiry: 300 }, 's')
  assert.throws(() => admit(next, 's'), /lease-conflict/)
  db.settleAttempt('x', cost)
  assert.equal(db.getAttempt('x').drainState, 'draining')
  assert.throws(() => admit(next, 's'), /lease-conflict/)
  db.confirmDrained('x')
  const y = admit(next, 's')
  assert.ok(y.fence > x.fence)
  assert.throws(() => db.assertLease('next', x.fence), /stale-fence/)
  db.releaseHold('next')
  const z = admit({ ...next, attemptId: 'third' }, 's')
  assert.ok(z.fence > y.fence)
})

test('pause and live authorization gate dispatch, receipt progression is ordered and idempotent', t => {
  let allow = true
  const { db, add, plan, admit, run } = fixture(t, req => req.action !== 'dispatch' || allow)
  add('a')
  admit(plan('a', 'x'))
  db.setRunState('r', 'paused', run().rev, run().epoch)
  assert.throws(() => db.markDispatching('x'), /run-not-active/)
  db.setRunState('r', 'active', run().rev, run().epoch)
  allow = false
  assert.throws(() => db.markDispatching('x'), /unauthorized/)
  allow = true
  db.markDispatching('x')
  assert.throws(() => db.markDispatching('x'), /not-reserved/)
  assert.throws(() => db.recordReceipt('op-x', 'recipient_read'), /receipt-transition/)
  db.settleAttempt('x', cost)
  assert.equal(db.getAttempt('x').receipt, 'effect_confirmed')
  assert.throws(() => db.recordReceipt('op-x', 'recipient_acked'), /receipt-transition/)
  db.recordReceipt('op-x', 'recipient_read')
  const before = run()
  db.recordReceipt('op-x', 'recipient_read')
  assert.deepEqual(run(), before)
  db.recordReceipt('op-x', 'recipient_acked')
  assert.equal(db.getAttempt('x').receipt, 'recipient_acked')
  assert.throws(() => db.recordReceipt('op-x', 'recipient_read'), /receipt-transition/)
})

test('stop fences effects, accounts late usage, cancels undispatched work and waits for drain', t => {
  const { db, add, plan, admit, run } = fixture(t)
  add('a', { logical: ['index'] })
  add('b')
  admit(plan('a', 'x'))
  admit(plan('b', 'y'))
  db.markDispatching('x')
  const old = run()
  db.advanceEpochAndStop('r', old.rev, old.epoch)
  assert.equal(run().epoch, old.epoch + 1)
  assert.equal(run().state, 'stopping')
  assert.equal(db.getAttempt('y').state, 'released')
  assert.throws(() => db.markDispatching('y'), /epoch-conflict/)
  assert.throws(() => db.recordVerdict('r', { artifactId: 'patch', version: 1, status: 'checked' },
    old.rev, old.epoch), /epoch-conflict/)
  db.settleAttempt('x', cost, [candidate])
  assert.deepEqual(run().settled, cost)
  assert.equal(db.getAttempt('x').state, 'quarantined')
  assert.throws(() => db.getArtifact('r', 'patch', 1), /artifact-missing/)
  assert.equal(run().state, 'stopping')
  db.confirmDrained('x')
  assert.equal(run().state, 'stopped')
  assert.throws(() => db.recordReceipt('op-x', 'recipient_read'), /epoch-conflict/)
})

test('unknown outcome needs authorized reconciliation, cannot release, settle or redispatch directly', t => {
  let operator = false
  const { db, add, admit, plan, run } = fixture(t, req => req.action !== 'reconcile' || operator)
  add('a')
  admit(plan('a', 'x'))
  db.markDispatching('x')
  db.markUnknown('x')
  assert.throws(() => db.releaseHold('x'), /not-undispatched/)
  assert.throws(() => db.settleAttempt('x', cost), /not-dispatching/)
  assert.throws(() => db.markDispatching('x'), /not-reserved/)
  assert.throws(() => admit(plan('a', 'y')), /work-not-ready/)
  db.advanceEpochAndStop('r', run().rev, run().epoch)
  assert.equal(run().state, 'unresolved')
  const resolve = () => db.reconcileUnknown('x', { outcome: 'not_dispatched', evidence: 'audit-1' })
  assert.throws(resolve, /unauthorized/)
  assert.deepEqual(run().held, cost)
  operator = true
  resolve()
  assert.deepEqual(run().held, zero)
  assert.deepEqual(run().settled, zero)
  assert.equal(run().state, 'stopped')
  assert.throws(resolve, /not-unknown/)
  assert.deepEqual(db.readAuthorizedEventsSince('r', viewer).slice(-3).map(e => e.type),
    ['unknown', 'stop', 'reconciled'])
})

test('viewer cursors bind run and authorization generation and expose no hidden sequence or revision gaps', t => {
  let allow = true
  const { db, add } = fixture(t, req => req.action !== 'view' || allow)
  add('a')
  const first = db.readAuthorizedEventsSince('r', viewer)
  const last = first.at(-1)!
  assert.equal(first[0].prevCursor, null)
  assert.equal(first[1].prevCursor, first[0].cursor)
  add('private', { scope: 'red' })
  assert.deepEqual(db.readAuthorizedEventsSince('r', viewer, last.cursor), [])
  add('b')
  const next = db.readAuthorizedEventsSince('r', viewer, last.cursor)
  assert.equal(next.length, 1)
  assert.equal(next[0].rev, last.rev + 1)
  assert.equal(next[0].prevCursor, last.cursor)
  assert.match(next[0].cursor, /^[\w-]{32,}$/)
  assert.deepEqual(Object.keys(next[0]).sort(), ['cursor', 'epoch', 'prevCursor', 'rev', 'type'])
  assert.deepEqual(db.readAuthorizedEventsSince('r', viewer), [...first, ...next])
  for (const changed of [{ generation: 2 }, { audiences: ['red'] }, { scopeId: 'other' }]) {
    assert.throws(() => db.readAuthorizedEventsSince('r', { ...viewer, ...changed }, last.cursor), /invalid-cursor/)
  }
  db.createRun({ ...config, runId: 's' })
  assert.throws(() => db.readAuthorizedEventsSince('s', viewer, last.cursor), /invalid-cursor/)
  allow = false
  assert.throws(() => db.readAuthorizedEventsSince('r', viewer, last.cursor), /unauthorized/)
})

test('invalidation retires derived evidence transitively without disturbing independent work', t => {
  const { db, add, admit, plan, run, edge, verdict } = fixture(t)
  for (const id of ['a', 'b', 'c', 'd', 'independent']) add(id)
  edge('b', 'a', 1)
  edge('c', 'b', 2)
  edge('d', 'c', 3)
  const build = (workId: string, version: number) => {
    admit(plan(workId, workId, { max: { ...cost, tokens: 3 } }))
    db.markDispatching(workId)
    db.settleAttempt(workId, { ...cost, tokens: 3 }, [{ ...candidate, workId, version }])
    verdict('checked', version)
    verdict('integrated', version)
  }
  build('a', 1)
  verdict('accepted', 1)
  build('b', 2)
  verdict('accepted', 2)
  build('c', 3)
  db.invalidateArtifact('r', 'patch', 1, run().rev, run().epoch)
  assert.throws(() => verdict('accepted', 3), /stale-artifact/)
  assert.equal(db.getWork('r', 'b').state, 'blocked')
  assert.equal(db.getWork('r', 'c').state, 'blocked')
  assert.equal(db.getWork('r', 'd').state, 'blocked')
  assert.equal(db.getWork('r', 'independent').state, 'ready')
  assert.equal(db.getArtifact('r', 'patch', 2).status, 'accepted')
  assert.deepEqual(run().settled, { tokens: 9, microUsd: 9, requests: 3 })
})

test('invalidating a historical failed candidate cannot reopen its accepted replacement', t => {
  const { db, add, admit, plan, run, verdict } = fixture(t)
  add('a')
  for (const version of [1, 2]) {
    const attemptId = 'attempt-' + version
    admit(plan('a', attemptId))
    db.markDispatching(attemptId)
    db.settleAttempt(attemptId, cost, [{ ...candidate, version }])
    if (version === 1) verdict('failed_check')
  }
  verdict('checked', 2)
  verdict('integrated', 2)
  verdict('accepted', 2)
  db.invalidateArtifact('r', 'patch', 1, run().rev, run().epoch)
  assert.equal(db.getWork('r', 'a').state, 'accepted')
  db.setRunState('r', 'completed', run().rev, run().epoch)
  assert.equal(run().state, 'completed')
})

test('dispatch authorization can check the persisted operation against the host flush record', t => {
  const { db, add, admit, plan } = fixture(t, req =>
    req.action !== 'dispatch' || ('opId' in req && req.opId === 'op-flushed'))
  add('a')
  add('b')
  admit(plan('a', 'pending'))
  assert.throws(() => db.markDispatching('pending'), /unauthorized/)
  admit(plan('b', 'flushed'))
  db.markDispatching('flushed')
  assert.equal(db.getAttempt('flushed').state, 'dispatching')
})

test('whole work group is reserved together, replay binds the exact digest and versions', t => {
  const { db, add, plan, admit, run } = fixture(t)
  add('a', { writes: [{ path: 'first' }] })
  add('b', { writes: [{ path: 'second' }] })
  const work = ['a', 'b'].map(workId => ({ workId, rev: 1 }))
  const both = plan('a', 'x', { work })
  admit(both)
  assert.equal(db.getWork('r', 'a').claim, 'x')
  assert.equal(db.getWork('r', 'b').claim, 'x')
  assert.throws(() => admit({ ...both, payloadDigest: both.payloadDigest + ' ' }), /op-id-conflict/)
  assert.throws(() => admit({ ...both, work: [work[0]] }), /op-id-conflict/)
  db.releaseHold('x')
  assert.equal(db.getWork('r', 'a').claim, null)
  assert.equal(db.getWork('r', 'b').claim, null)
  assert.deepEqual(run().held, zero)
})
