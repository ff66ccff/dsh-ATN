import test from 'node:test'
import assert from 'node:assert/strict'
import { routeTask } from '../../../../src/mesh/kernel/auto-router.ts'
import { TaskDag, type TeamTaskBridgePort, type TeamSnapshot } from '../../../../src/mesh/kernel/task-dag.ts'

const subtasks = ['a', 'b', 'c', 'd'].map(id => ({ id, paths: [id + '/**'], ms: 100 }))
const estimate = {
  subtasks, slots: 4, starts: 4, overheadMs: 10, remainingMs: 500, remainingTokens: 500,
  tokensPerWorker: 100, remainingMicros: 100, projectedSoloMicros: 50, projectedMeshMicros: 60,
  maxCostRatioBps: 12000,
}

test('independent work respects affordable width, verifier capacity and bounded degree', () => {
  const mesh = routeTask(estimate)
  assert.equal(mesh.mode, 'mesh')
  assert.equal(mesh.workers, 4)
  assert.equal(mesh.degree, 3)
  assert.equal(mesh.workspace, 'share')
  const review = routeTask({ ...estimate, verification: true, ceiling: 2 })
  assert.equal(review.workspace, 'branch')
  assert.equal(review.degree, 2)
  assert.equal(review.workers, 3)
  assert.equal(routeTask({ ...estimate, remainingTokens: 201 }).workers, 2)
  assert.equal(routeTask({ ...estimate, subtasks: subtasks.map(s => ({ ...s, paths: [] })) }).workspace, 'inherit')
})

test('serial, overlapping, unknown or unaffordable work stays solo even with a mesh preference', () => {
  const chain = subtasks.map((s, i) => ({ ...s, blockedBy: i ? [subtasks[i - 1].id] : [] }))
  for (const patch of [
    { subtasks: chain }, { subtasks: subtasks.slice(0, 1) },
    { subtasks: subtasks.map(s => ({ ...s, paths: ['src/**', 'src/' + s.id] })) },
    { remainingTokens: 99 }, { remainingMicros: 59 }, { projectedSoloMicros: 0 },
    { maxCostRatioBps: 11999 }, { remainingMs: 20 }, { slots: 1 }, { verification: true, starts: 2 },
  ]) {
    const result = routeTask({ ...estimate, ...patch }, 'mesh')
    assert.deepEqual([result.mode, result.workers, result.workspace], ['solo', 1, 'inherit'])
  }
  assert.equal(routeTask({ subtasks }).mode, 'solo')
  assert.equal(routeTask({ ...estimate, overheadMs: 221 }).mode, 'solo')
  assert.equal(routeTask(estimate, 'solo').mode, 'solo')
  const deep = subtasks.map((s, i) => ({ ...s, blockedBy: i >= 2 ? [subtasks[i - 1].id] : [] }))
  assert.equal(routeTask({ ...estimate, subtasks: deep, overheadMs: 30 }).mode, 'solo')
})

const refs = [{ id: 'build', version: 'v1' }]
const owns = (actor: string, ref: typeof refs[number]) => actor === 'a' && ref.id === 'build' && ref.version === 'v1'
const policy = { owns, verify: (actor: string) => actor === 'reviewer' }

test('dependency edits are cycle-free, atomic and revision-checked with reverse edges', () => {
  const dag = new TaskDag(policy)
  dag.create('one')
  dag.create('two', ['one'])
  dag.create('three', ['two'])
  const before = dag.list()
  assert.deepEqual(dag.get('one').blocks, ['two'])
  assert.throws(() => dag.edit('one', 0, ['three']), /cycle/)
  assert.throws(() => dag.create('other', ['missing']), /missing/)
  assert.throws(() => dag.claim('two', 'b', 0), /blocked/)
  assert.deepEqual(dag.list(), before)
  dag.edit('two', 0, [])
  assert.deepEqual(dag.get('one').blocks, [])
  assert.throws(() => dag.edit('two', 0, []), /revision/)
})

test('one CAS winner, owner-only renewals, expiry at the exact deadline fences the previous owner', async () => {
  let now = 0
  const dag = new TaskDag({ ...policy, now: () => now, ttlMs: 10 })
  dag.create('one')
  const results = await Promise.allSettled(['a', 'b'].map(async actor => dag.claim('one', actor, 0)))
  assert.equal(results.filter(row => row.status === 'fulfilled').length, 1)
  assert.equal(dag.get('one').owner, 'a')
  now = 8
  assert.throws(() => dag.heartbeat('one', 'b', 1))
  assert.equal(dag.heartbeat('one', 'a', 1).leaseUntil, 18)
  now = 10
  assert.throws(() => dag.claim('one', 'b', 2))
  now = 18
  assert.throws(() => dag.start('one', 'a', 2), /expired/)
  assert.equal(dag.claim('one', 'b', 2).revision, 3)
  assert.throws(() => dag.start('one', 'a', 2), /revision/)
})

test('no empty or unowned submissions, recheck custody at independent verification and unblock only once', () => {
  let current = true
  const ready: string[] = []
  const dag = new TaskDag({ ...policy, owns: (a, r) => current && owns(a, r), onReady: id => ready.push(id) })
  dag.create('one')
  dag.create('two', ['one'])
  dag.claim('one', 'a', 0)
  dag.start('one', 'a', 1)
  const before = dag.list()
  for (const evidence of [[], [...refs, { id: 'other', version: 'v1' }]]) {
    assert.throws(() => dag.submit('one', 'a', 2, evidence), /evidence-not-owned/)
    assert.deepEqual(dag.list(), before)
  }
  const proof = structuredClone(refs)
  assert.equal(dag.submit('one', 'a', 2, proof).state, 'verifying')
  proof[0].id = 'changed'
  assert.throws(() => dag.verify('one', 'a', 3), /independent/)
  assert.equal(dag.get('two').ready, false)
  current = false
  const frozen = dag.list()
  assert.throws(() => dag.verify('one', 'reviewer', 3), /evidence-not-owned/)
  assert.deepEqual(dag.list(), frozen)
  current = true
  assert.equal(dag.verify('one', 'reviewer', 3).state, 'done')
  assert.equal(dag.get('two').ready, true)
  assert.throws(() => dag.verify('one', 'reviewer', 3))
  assert.deepEqual(ready, ['two'])
})

test('a failed gate keeps children blocked and requires a new claim and proof', () => {
  const dag = new TaskDag(policy)
  dag.create('one')
  dag.create('two', ['one'])
  dag.claim('one', 'a', 0)
  dag.start('one', 'a', 1)
  dag.submit('one', 'a', 2, refs)
  assert.equal(dag.verify('one', 'other', 3).state, 'rejected')
  assert.equal(dag.get('two').ready, false)
  assert.deepEqual(dag.claim('one', 'b', 4).evidence, [])
})

test('native Team bridge reconciles snapshots and stale graph commits never mutate local state', () => {
  let native: TeamSnapshot = { revision: 0, tasks: [] }
  const bridge: TeamTaskBridgePort = {
    read: () => native,
    compareAndSwap(expected, next) {
      if (native.revision !== expected) return false
      native = next
      return true
    },
  }
  const a = new TaskDag({ ...policy, bridge })
  const b = new TaskDag({ ...policy, bridge })
  a.create('one')
  b.reconcile()
  b.claim('one', 'b', 0)
  assert.throws(() => a.claim('one', 'a', 0), /revision/)
  assert.equal(a.get('one').owner, null)
  a.reconcile()
  assert.deepEqual(a.list(), b.list())
  native = { revision: 3, tasks: native.tasks.map(row => ({ ...row, blockedBy: ['one'] })) }
  assert.throws(() => a.reconcile(), /cycle/)
  assert.deepEqual(a.list(), b.list())
})

test('reconciliation refuses impossible host state and a reentrant verifier cannot overwrite a newer revision', () => {
  let native: TeamSnapshot = { revision: 0, tasks: [] }
  const bridge: TeamTaskBridgePort = {
    read: () => native,
    compareAndSwap(_, next) { native = next; return true },
  }
  const dag = new TaskDag({ owns, bridge, verify: actor => {
    if (actor === 'slow') dag.verify('one', 'other', 3)
    return actor === 'slow'
  } })
  dag.create('one')
  const clean = native
  native = { revision: 2, tasks: native.tasks.map(t => ({ ...t, state: 'claimed', owner: null })) }
  assert.throws(() => dag.reconcile(), /invalid-task/)
  native = clean
  dag.claim('one', 'a', 0)
  dag.start('one', 'a', 1)
  dag.submit('one', 'a', 2, refs)
  assert.throws(() => dag.verify('one', 'slow', 3), /revision/)
  assert.equal(dag.get('one').state, 'rejected')
  assert.equal(dag.get('one').verifier, 'other')
})
