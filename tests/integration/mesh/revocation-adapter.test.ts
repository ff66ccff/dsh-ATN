import assert from 'node:assert/strict'
import test from 'node:test'
import { A, B, body, play, pointer } from './peer-kernel.ts'

test('adapter cancels a pending send when the recipient grant expires on resume', async t => {
  const options = { scenario: 'race' as const, cold: true, bindGrant: true }
  const trace = await play(t, options)
  const runs = trace.starts.filter(s => s.name === A)
  assert.equal(runs.length, 2)
  assert.equal(runs[0].id, runs[1].id)
  assert.notEqual(runs[0].run, runs[1].run)
  assert.ok(trace.revoked)
  assert.ok(trace.emitted.some(c => c.name === 'mesh_send' && c.argumentsDelta.includes(pointer)))
  const results = trace.results.filter(r => r.name === B)
  assert.equal(results.length, 2)
  assert.ok(results[0].value.includes(body))
  assert.deepEqual(trace.direct.filter(m => m.from === B), [])
  assert.equal(trace.requests.filter(r => r.name === A).length, 1)
  assert.ok(results[1].error)
  assert.match(results[1].value, /operation was aborted/)
  assert.equal(results[1].meta, undefined)
})

test('adapter keeps the accepted message id when the grant expires after insertion', async t => {
  const options = { scenario: 'revoke' as const, bindGrant: true }
  const trace = await play(t, options)
  assert.ok(trace.revoked)
  const sent = trace.direct.filter(m => m.from === B && m.to === A)
  assert.equal(sent.length, 1)
  assert.ok(sent[0].content.includes(pointer))
  const receipt = trace.results.filter(r => r.name === B && r.value.includes(sent[0].id))
  assert.equal(receipt.length, 1)
  assert.deepEqual(receipt[0].meta, { kind: 'accepted', messageId: sent[0].id })
  assert.ok(trace.results.some(r => r.name === A && r.error && r.value.includes('unavailable')))
})

test('adapter alone stops a pending send revoked during inbox dispatch validation', async t => {
  const trace = await play(t, { scenario: 'dispatch', bindGrant: true })
  assert.ok(trace.revoked)
  const results = trace.results.filter(r => r.name === B)
  assert.ok(results[0].value.includes(body))
  const delivered = trace.direct.filter(m => m.from === B && m.to === A)
  const receipts = results.filter(r => delivered.some(m => r.value.includes(m.id)))
  assert.deepEqual({ inserted: delivered.length, receipts: receipts.length }, { inserted: 0, receipts: 0 })
  assert.equal(results.length, 2)
  assert.ok(results[1].error)
  assert.equal(results[1].meta, undefined)
})
