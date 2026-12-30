import assert from 'node:assert/strict'
import test from 'node:test'
import { hostProbe } from './kernel.ts'
import { A, B, C, R, body, play, pointer } from './peer-kernel.ts'

test('T2 native control — cold A resumes under the same id in a new activation', async t => {
  const k = await play(t, { native: true, cold: true })
  const a = k.starts.filter(s => s.name === A)
  assert.equal(a.length, 2)
  assert.equal(a[0].id, a[1].id)
  assert.notEqual(a[0].run, a[1].run)
  assert.deepEqual(k.direct.map(m => [m.from, m.to]), [[R, A], [R, B], [B, A], [A, C], [C, B], [B, R]])
})

test('T2 native control — raw id of another root does not deliver', async t => {
  const k = await play(t, { native: true, scenario: 'foreign' })
  assert.equal(k.direct.length, 2)
  assert.ok(k.results.some(r => r.name === B && r.error))
})

test('T2 same cwd, different workspaceId — second root may not read w1 material', async t => {
  const k = await play(t, { scenario: 'workspace' })
  assert.ok(k.emitted.some(c => c.name === 'mesh_open'))
  assert.ok(k.readWorkspaces.has('w2'), 'the second root must reach the workspace policy')
  assert.ok(k.results.every(r => !r.value.includes(body) && !r.meta))
  assert.ok(k.results.some(r => r.name === 'other' && r.error && r.value.includes('unavailable')))
})

for (const scenario of ['revoke', 'again'] as const) {
  test(`T2 ${scenario} — revocation blocks a subsequent open and any new read receipt`, async t => {
    const k = await play(t, { scenario })
    assert.ok(k.revoked)
    assert.ok(k.direct.some(m => m.to === A && m.content.includes(pointer)))
    const a = k.results.filter(r => r.name === A)
    assert.equal(a.filter(r => r.value.includes(body)).length, scenario === 'again' ? 1 : 0)
    assert.ok(a.at(-1)?.error && a.at(-1)?.value.includes('unavailable'))
    assert.equal(a.at(-1)?.meta, undefined)
  })
}

test('T2 revocation during cold restoration stops inbox acceptance', hostProbe, async t => {
  const k = await play(t, { scenario: 'race', cold: true })
  assert.ok(k.revoked)
  assert.equal(k.starts.filter(s => s.name === A).length, 2)
  assert.ok(k.results.some(r => r.name === B && r.value.includes(body)))
  assert.deepEqual(k.direct.filter(m => m.from === B), [])
  assert.ok(k.results.some(r => r.name === B && r.error && !r.meta))
})

test('T2 revocation after a successful tool result blocks history replay to the model', async t => {
  const k = await play(t, { scenario: 'history' })
  assert.ok(k.revoked)
  assert.ok(k.results.some(r => r.name === A && r.value.includes(body)))
  assert.equal(k.requests.filter(r => r.name === A && r.input.includes(body)).length, 0)
})

for (const scenario of ['identity-root', 'identity-run', 'identity-generation', 'stale-generation', 'wrong-workspace'] as const) {
  test(`T2 remediation — ${scenario} rejects an unbound actor before delivery`, async t => {
    const k = await play(t, { scenario })
    assert.equal(k.direct.filter(m => m.from === B).length, 0)
    assert.match(k.results.find(r => r.name === B && r.error)?.value ?? '', /unavailable/)
  })
}

test('T2 remediation — caller cancellation reaches native resolution before any new delivery', async t => {
  const k = await play(t, { scenario: 'cancel' })
  assert.equal(k.direct.filter(m => m.from === B).length, 0)
})

test('T2 parent settlement fixture revokes the grant after the child reads the material', async t => {
  const k = await play(t, { scenario: 'settlement-body' })
  assert.ok(k.results.some(r => r.name === C && r.value.includes(body)))
  assert.ok(k.revoked, 'the child grant must be revoked before native settlement')
})

test('T2 remediation — parent settlement cannot carry revoked material into the inbox', hostProbe, async t => {
  const k = await play(t, { scenario: 'settlement-body' })
  assert.equal(k.inbox.some(m => m.kind === 'subagent-settled' && m.content.includes(body)), false)
})
