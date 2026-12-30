import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { ResourceLedger } from '../../../../src/mesh/ledger/index.ts'
import { ReceiptWal } from '../../../../src/mesh/receipt-wal.ts'
import { ReceiptDispatch } from '../../../../src/mesh/kernel/receipt-dispatch.ts'

const scope = { workspaceId: 'ws', runId: 'run', rootId: 'root' }
const limits = { tokens: 10, requests: 2, derivations: 2, childSlots: 1, externalCost: 2 }
const msg = { actorId: 'lead', recipient: 'b', operationId: 'op1', kind: 'assignment' as const, pointer: 'task' }

test('one durable dispatch per operation, recipient-only ordered acknowledgments survive reopen', async t => {
  const dir = mkdtempSync(join(import.meta.dirname, 'wal-'))
  const path = join(dir, 'journal')
  let wal = await ReceiptWal.create(path, () => true)
  t.after(async () => { await wal.close(); rmSync(dir, { recursive: true, force: true }) })
  let calls = 0
  const deliver = () => { calls++; return 'delivered' as const }
  let ledger = new ResourceLedger({ limits })
  let dispatch = await ReceiptDispatch.connect({ scope, wal, ledger, deliver, now: () => 10 })
  const [first, retry] = await Promise.all([dispatch.send(msg), dispatch.send(msg)])
  assert.equal(first.state, 'delivered')
  assert.equal(first.key, retry.key)
  assert.equal(calls, 1)
  assert.equal(ledger.snapshot().spent.requests, 1)
  assert.deepEqual(dispatch.pending(), [{ key: first.key, since: 10 }])
  await assert.rejects(dispatch.send({ ...msg, recipient: 'other' }), /operation-conflict/)
  await assert.rejects(dispatch.mark('lead', first.key, 'read'))
  await assert.rejects(dispatch.mark('b', first.key, 'acknowledged'))
  assert.equal((await dispatch.mark('b', first.key, 'read')).state, 'read')
  await wal.close()
  wal = await ReceiptWal.open(path, () => true)
  ledger = ResourceLedger.fromSnapshot(ledger.snapshot())
  dispatch = await ReceiptDispatch.connect({ scope, wal, ledger, deliver })
  assert.equal((await dispatch.send(msg)).state, 'read')
  assert.equal((await dispatch.mark('b', first.key, 'acknowledged')).state, 'acknowledged')
  assert.deepEqual(dispatch.pending(), [])
  assert.equal((await dispatch.send(msg)).state, 'acknowledged')
  assert.equal(calls, 1)
  assert.equal(ledger.snapshot().reservations.length, 1)
})

test('interruption after WAL claim stays uncertain until host proof, never automatically redelivers', async t => {
  const dir = mkdtempSync(join(import.meta.dirname, 'wal-'))
  const path = join(dir, 'journal')
  let wal = await ReceiptWal.create(path, () => true)
  t.after(async () => { await wal.close(); rmSync(dir, { recursive: true, force: true }) })
  await wal.begin({ ...scope, requestId: msg.operationId, actorId: msg.actorId, batchIndex: 0 }, msg)
  await wal.close()
  wal = await ReceiptWal.open(path, () => true)
  const ledger = new ResourceLedger({ limits })
  let calls = 0
  const dispatch = await ReceiptDispatch.connect({ scope, wal, ledger, deliver: () => { calls++; return 'failed' } })
  const recovered = await dispatch.send(msg)
  assert.equal(recovered.state, 'unknown')
  assert.equal(calls, 0)
  assert.equal(dispatch.pending().length, 1)
  await assert.rejects(dispatch.reconcile({ ...msg, pointer: 'wrong' }, 'delivered'), /operation-conflict/)
  assert.equal((await dispatch.reconcile(msg, 'delivered')).state, 'delivered')
  assert.equal((await dispatch.send(msg)).state, 'delivered')
  const failed = await dispatch.send({ ...msg, operationId: 'op2', kind: 'board' })
  assert.equal(failed.state, 'failed')
  assert.equal(calls, 1)
  await assert.rejects(dispatch.send({ ...msg, operationId: 'op3' }), /limit-exceeded/)
  assert.equal(calls, 1)
  assert.equal((await wal.query(scope)).length, 2)
  assert.equal(ledger.snapshot().spent.requests, 2)
})

test('recipient authorization is refreshed after delivery and before each durable read or acknowledgment', async t => {
  const dir = mkdtempSync(join(import.meta.dirname, 'wal-'))
  const wal = await ReceiptWal.create(join(dir, 'journal'), () => true)
  t.after(async () => { await wal.close(); rmSync(dir, { recursive: true, force: true }) })
  let allowed = true
  const ledger = new ResourceLedger({ limits })
  const dispatch = await ReceiptDispatch.connect({ scope, wal, ledger, deliver: () => 'delivered',
    canReceive: (actor, key) => allowed && actor === 'b' && !!key })
  const { key } = await dispatch.send(msg)
  allowed = false
  await assert.rejects(dispatch.mark('b', key, 'read'), /forbidden/)
  assert.equal((await wal.query(scope))[0].state, 'accepted')
  allowed = true
  await dispatch.mark('b', key, 'read')
  allowed = false
  await assert.rejects(dispatch.mark('b', key, 'acknowledged'), /forbidden/)
  assert.equal((await wal.query(scope))[0].state, 'opened')
})

test('refused admission and pre-delivery failures leave no held budget and cannot enable an uncharged retry', async t => {
  const dir = mkdtempSync(join(import.meta.dirname, 'wal-'))
  let enabled = false
  const wal = await ReceiptWal.create(join(dir, 'journal'), () => enabled)
  t.after(async () => { await wal.close(); rmSync(dir, { recursive: true, force: true }) })
  let calls = 0
  const ledger = new ResourceLedger({ limits })
  const dispatch = await ReceiptDispatch.connect({ scope, wal, ledger, deliver: () => { calls++; return 'delivered' } })
  await assert.rejects(dispatch.send(msg), /unavailable/)
  assert.deepEqual(ledger.snapshot().available, limits)
  enabled = true
  await assert.rejects(dispatch.send(msg), /operation-closed/)
  await assert.rejects(dispatch.send({ ...msg, operationId: 'stale' }, () => { throw new Error('stale') }), /stale/)
  assert.deepEqual(ledger.snapshot().available, limits)
  assert.equal(calls, 0)
  await dispatch.send({ ...msg, operationId: 'fresh' })
  assert.equal(ledger.snapshot().spent.requests, 1)
  assert.equal(calls, 1)
})
