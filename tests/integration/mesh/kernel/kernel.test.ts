import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { ResourceLedger } from '../../../../src/mesh/ledger/index.ts'
import { ReceiptWal } from '../../../../src/mesh/receipt-wal.ts'
import { ReceiptDispatch, SotaMeshKernel } from '../../../../src/mesh/kernel/index.ts'

test('real assignment and authorized board pointers flow through the same WAL, ledger and monitor', async t => {
  const dir = mkdtempSync(join(import.meta.dirname, 'dispatch-'))
  const wal = await ReceiptWal.create(join(dir, 'journal'), () => true)
  t.after(async () => { await wal.close(); rmSync(dir, { recursive: true, force: true }) })
  const ledger = new ResourceLedger({ limits: { tokens: 100, requests: 3, childSlots: 2, derivations: 5, externalCost: 10 } })
  let now = 0
  const sent: string[] = []
  const dispatch = await ReceiptDispatch.connect({
    scope: { rootId: 'r', workspaceId: 'ws', runId: 'run' }, ledger, wal, now: () => now,
    deliver: msg => { sent.push(msg.pointer); return 'delivered' },
  })
  const kernel = new SotaMeshKernel({ now: () => now, dispatch, owns: () => false, verify: () => true,
    authorize: () => true, allowRoute: () => true })
  kernel.roster.spawn('b', 'chat', { model: 'small', effort: 'low' })
  kernel.roster.start('b')
  kernel.tasks.create('one')
  const first = await kernel.assign('lead', 'b', 'one', 0, 'assignment')
  assert.equal(kernel.tasks.get('one').owner, 'b')
  assert.equal(kernel.roster.get('b').task, 'one')
  assert.equal(first.state, 'delivered')
  assert.equal((await kernel.assign('lead', 'b', 'one', 0, 'assignment')).key, first.key)
  await assert.rejects(kernel.assign('lead', 'b', 'one', 1, 'assignment'), /operation-conflict/)
  await dispatch.mark('b', first.key, 'read')
  await dispatch.mark('b', first.key, 'acknowledged')
  kernel.board.define('dev', ['lead', 'b'])
  const post = kernel.board.post('lead', { topic: 'dev', text: 'review' })
  const second = await kernel.handoff('lead', 'b', post.id, 'board')
  assert.equal(second.state, 'delivered')
  assert.equal((await kernel.handoff('lead', 'b', post.id, 'board')).key, second.key)
  kernel.board.define('dev', ['lead'])
  await assert.rejects(kernel.handoff('lead', 'b', post.id, 'another'))
  assert.deepEqual(sent, ['one', post.id])
  assert.equal(ledger.snapshot().spent.requests, 2)
  now = 120000
  assert.ok(kernel.inspect().some(a => a.kind === 'nudge' && a.subject === second.key))
})
