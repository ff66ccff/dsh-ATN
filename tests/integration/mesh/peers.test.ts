import assert from 'node:assert/strict'
import test from 'node:test'
import { hostProbe } from './kernel.ts'
import { A, B, C, R, adoption, body, finding, play, pointer, ref } from './peer-kernel.ts'

type Trace = Awaited<ReturnType<typeof play>>

function checkRoute(k: Trace) {
  assert.deepEqual(k.results.filter(r => r.error), [])
  assert.deepEqual(k.starts.map(({ parent, name, depth }) => [parent, name, depth]), [
    [R, A, 1], [R, B, 1], [A, C, 2],
  ])
  // Include the three initial prompts. No extra agent-message, including a relay by R.
  assert.deepEqual(k.direct.map(m => [m.from, m.to]), [
    [R, A], [R, B], [B, A], [A, C], [C, B], [B, R],
  ])
  const [, , sent, invited, reply, report] = k.direct
  assert.deepEqual(JSON.parse(sent.content), [
    { type: 'text', text: 'Agent agent-2 sent a message: ' },
    { type: 'text', text: JSON.stringify({ text: pointer, refs: [ref] }) },
  ])
  assert.ok(reply.content.includes(finding))
  assert.ok(report.content.includes(adoption))
  const [bRead, aRead] = k.results.filter(r => r.value.includes(body))
  assert.ok(bRead.name === B && bRead.at < sent.at)
  assert.ok(aRead.name === A && sent.at < aRead.at && aRead.at < invited.at)
  const before = k.requests.filter(r => r.name === A && r.at < aRead.at)
  assert.ok(before[0].at < sent.at && before.at(-1)!.input.includes(pointer))
  assert.ok(before.every(r => !r.input.includes(body)))
  assert.ok(k.requests.some(r => r.name === A && r.at < invited.at && r.input.includes(body)))
  assert.ok(k.requests.some(r => r.name === B && r.at < report.at && r.input.includes(finding)))
  assert.ok(k.requests.some(r => r.name === R && r.input.includes(adoption)))
  for (const { name, input } of k.requests) {
    if (name !== R) assert.doesNotMatch(input, /T2-ROOT-PRIVATE/)
    if (name !== B) assert.doesNotMatch(input, /T2-B-PRIVATE/)
    if (name === R || name === C) assert.ok(!input.includes(pointer) && !input.includes(body))
  }
  assert.ok(k.inbox.every(m => !m.content.includes(body)))
  assert.ok(k.inbox.some(m => m.kind === 'subagent-settled'))
  return { sent, invited, reply, report }
}

test('T2 native control — spawn, directed inbox, nested spawn and reply with Team off', async t => {
  const k = await play(t, { native: true })
  const { sent, reply, report } = checkRoute(k)
  for (const m of [sent, reply, report]) {
    assert.equal(k.results.filter(r => r.name === m.from && r.value.includes(m.id)).length, 1)
  }
  assert.ok(k.results.every(r => r.meta === undefined))
})

test('T2 accepted and opened are separate facts, only B claims adoption in words', async t => {
  const k = await play(t)
  const { sent, invited, reply, report } = checkRoute(k)
  const facts = k.results.filter(r => r.meta)
  assert.deepEqual(facts.filter(r => r.name === A).map(r => r.meta),
    [{ kind: 'opened', alias: ref.id, version: ref.version }])
  assert.ok(facts.every(r => r.name !== A || (sent.at < r.at && r.at < invited.at)))
  for (const m of [sent, reply, report]) {
    assert.deepEqual(facts.find(r => r.name === m.from && r.value.includes(m.id))?.meta,
      { kind: 'accepted', messageId: m.id })
  }
  assert.equal(facts.length, 5)
  assert.ok(k.inbox.filter(m => m.at < report.at).every(m => !m.content.includes(adoption)))
  assert.equal(k.usage.spent.requests, 8) // Three invites, three sends, two opens.
  assert.equal(k.usage.spent.derivations, 3)
  assert.equal(k.usage.total.childSlots, 0)
})

for (const scenario of ['unread', 'relay', 'denied'] as const) {
  test(`T2 ${scenario} — no unauthorized transfer or receipt`, async t => {
    const k = await play(t, { scenario })
    const from = scenario === 'relay' ? A : B
    if (from === A) assert.ok(k.requests.some(r => r.name === A && r.input.includes(pointer)))
    if (scenario === 'denied') assert.ok(k.results.some(r => r.name === B && r.value.includes(body)))
    assert.ok(k.emitted.some(c => c.name === 'mesh_send'))
    assert.deepEqual(k.direct.filter(m => m.from === from), [])
    const failure = k.results.find(r => r.name === from && r.error)
    assert.match(failure?.value ?? '', /evidence-not-owned/)
    assert.equal(failure?.meta, undefined)
    assert.ok(k.results.every(r => r.name !== from || !JSON.stringify(r.meta ?? '').includes('accepted')))
  })
}

test('T2 host atomicity — unread B send leaves no turn, step, call, retry or delivery', hostProbe, async t => {
  const k = await play(t, { scenario: 'unread' })
  assert.ok(k.emitted.some(c => c.name === 'mesh_send' && c.argumentsDelta.includes(pointer)))
  // The initial accepted invitation is the only pre-turn event on B.
  const history = k.events.filter(e => e.name === B).map(e => e.type)
  assert.deepEqual({
    history, requests: k.requests.filter(r => r.name === B).length,
    sends: k.direct.filter(m => m.from === B).length,
  }, { history: ['agent/inbox/spliced'], requests: 1, sends: 0 })
})

test('T2 remediation — a body cannot bypass the recipient audience by omitting refs', async t => {
  const k = await play(t, { scenario: 'body' })
  assert.equal(k.direct.filter(m => m.from === B).length, 0)
  const failure = k.results.find(r => r.name === B && r.error)
  assert.match(failure?.value ?? '', /evidence-not-owned/)
})

test('T2 remediation — an invite prompt is subject to the same audience boundary', async t => {
  const k = await play(t, { scenario: 'invite-body' })
  assert.deepEqual(k.starts.map(s => s.name), [])
  assert.match(k.results.find(r => r.name === R && r.error)?.value ?? '', /evidence-not-owned/)
})

test('T2 remediation — same-version ranges and cross-message concatenation need exact grants', async t => {
  const k = await play(t, { scenario: 'range' })
  assert.equal(k.direct.filter(m => m.from === B).length, 0)
  assert.match(k.results.find(r => r.name === B && r.error)?.value ?? '', /evidence-not-owned/)
})

test('T2 remediation — the same idempotency key cannot publish different content', async t => {
  const k = await play(t, { scenario: 'idempotency' })
  assert.equal(k.direct.filter(m => m.from === B && m.to === A).length, 1)
  assert.equal(k.direct.filter(m => m.from === B && m.to === A)[0]?.content.includes(pointer), true)
  assert.match(k.results.find(r => r.name === B && r.error)?.value ?? '', /idempotency-conflict/)
})
