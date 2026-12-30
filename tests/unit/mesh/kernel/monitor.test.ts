import test from 'node:test'
import assert from 'node:assert/strict'
import { MeshMonitor } from '../../../../src/mesh/kernel/monitor.ts'
import { ResourceLedger } from '../../../../src/mesh/ledger/index.ts'

test('deadline events distinguish stalled, orphaned, cyclic and externally waiting work with cooldown', () => {
  const monitor = new MeshMonitor({ cooldownMs: 20, ackMs: 10, stallMs: 20 })
  const workers = [{ id: 'a', state: 'working', lastProgressMs: 0 }, { id: 'b', state: 'waiting', lastProgressMs: 0 }]
  assert.deepEqual(monitor.observe({ now: 19, workers }), [])
  const input = {
    now: 20, workers,
    tasks: [{ id: 't', state: 'pending', blockedBy: ['gone'] },
      { id: 'held', state: 'claimed', blockedBy: [], leaseUntil: 20 }],
    waits: [{ from: 'x', to: 'y' }, { from: 'y', to: 'x' }, { from: 'z', to: 'z', external: true }],
    pending: [{ key: 'handoff', since: 10 }],
  }
  const alerts = monitor.observe(input)
  assert.deepEqual(alerts.map(a => [a.kind, a.subject]).sort(), [
    ['nudge', 'a'], ['nudge', 'handoff'], ['reassign', 'held'], ['reassign', 't'], ['escalate', 'x'],
  ].sort())
  assert.deepEqual(monitor.observe({ ...input, now: 21 }), [])
  assert.equal(monitor.observe({ ...input, now: 40 }).length, alerts.length)
  assert.deepEqual(monitor.observe({ now: 60, waits: [
    { from: 'x', to: 'y' }, { from: 'y', to: 'x' }, { from: 'y', to: 'user', external: true },
  ] }), [])
})

test('retry storms and runaway burn suggest a switch, held plus spent enforces hard stop', () => {
  const monitor = new MeshMonitor({ failureLimit: 3, windowMs: 10, cooldownMs: 30, maxTokensPerSecond: 10 })
  const limits = { tokens: 100, requests: 10, derivations: 1, childSlots: 1, externalCost: 1 }
  const ledger = new ResourceLedger({ limits })
  const reserve = (operationId: string, tokens: number) => ledger.reserve({
    scope: { treeId: 'root', runId: 'r', actorId: 'a' }, operationId, kind: 'model.request',
    payload: {}, upperBound: { ...limits, tokens, requests: 1, derivations: 0, childSlots: 0, externalCost: 0 },
  })
  assert.deepEqual(monitor.observe({ now: 0, failure: 'a', ledger }), [])
  assert.deepEqual(monitor.observe({ now: 1, failure: 'a' }), [])
  assert.equal(monitor.observe({ now: 2, failure: 'a' })[0].kind, 'switch-model')
  assert.deepEqual(monitor.observe({ now: 3, failure: 'a' }), [])
  const first = reserve('first', 30)
  assert.ok(first.accepted)
  ledger.settle(first.key, { outcome: 'success', usage: first.record.upperBound })
  assert.equal(monitor.observe({ now: 1000, ledger })[0].kind, 'switch-model')
  reserve('next', 70)
  assert.deepEqual(monitor.observe({ now: 1001, ledger }).map(a => a.kind), ['stop-barrier'])
  assert.deepEqual(monitor.observe({ now: 1002, ledger }), [])
})
