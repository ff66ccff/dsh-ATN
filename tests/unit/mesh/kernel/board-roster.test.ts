import test from 'node:test'
import assert from 'node:assert/strict'
import { SharedBoard, WakeQueue } from '../../../../src/mesh/kernel/shared-board.ts'
import { Roster } from '../../../../src/mesh/kernel/roster-routing.ts'

const refs = [{ id: 'proof', version: '1' }]
const owns = (actor: string, ref: typeof refs[number]) => actor === 'a' && ref.id === 'proof' && ref.version === '1'

test('board refuses unowned structured, inline and empty claims without appending or waking', () => {
  const wakes = new WakeQueue()
  const board = new SharedBoard({ owns, wakes })
  board.define('dev', ['a', 'b'])
  board.subscribe('b', 'dev')
  for (const post of [
    { text: '@b [source:other@1]' }, { text: '@b [source:proof@2]', refs },
    { text: '@b [receipt:other@1]' }, { text: '@b [artifact:other@1]' },
    { text: '@b \\u005bsource:other@1]' }, { text: '@b', kind: 'claim' as const },
    { text: '@b', refs: [...refs, { id: 'other', version: '1' }] },
  ]) assert.throws(() => board.post('a', { topic: 'dev', ...post }), /evidence-not-owned/)
  assert.deepEqual(board.replay('a'), [])
  assert.deepEqual(wakes.take(), [])
  assert.throws(() => board.post('a', { topic: 'dev', text: '界'.repeat(1400) }))
  const post = board.post('a', { topic: 'dev', text: '@b [source:proof@1]', kind: 'claim', refs })
  assert.deepEqual(board.read('b', 'dev'), [post])
  assert.equal(wakes.take().length, 1)
})

test('current topic grants and the original audience constrain reads, replies, wake delivery and replay', () => {
  const wakes = new WakeQueue()
  const board = new SharedBoard({ owns, wakes })
  board.define('dev', ['a', 'b'])
  board.define('ops', ['a'])
  const post = board.post('a', { topic: 'dev', text: '@b check' })
  assert.throws(() => board.post('a', { topic: 'ops', parent: post.id, text: 'reply' }))
  board.define('dev', ['a', 'b', 'c'])
  assert.deepEqual(board.replay('c'), [])
  assert.throws(() => board.post('c', { topic: 'dev', parent: post.id, text: 'reply' }))
  board.post('b', { topic: 'dev', parent: post.id, text: 'ok' })
  assert.deepEqual(board.read('c', 'dev'), [])
  assert.equal(board.replay('a').length, 2)
  board.define('dev', ['a', 'c'])
  assert.deepEqual(board.read('b', 'dev'), [])
  assert.deepEqual(board.replay('b'), [])
  assert.throws(() => board.post('a', { topic: 'dev', text: '@b hidden' }))
  assert.deepEqual(wakes.take(), [])
})

test('mentions ignore quoted examples, coalesce subscriptions and deduplicate by recipient', () => {
  const wakes = new WakeQueue()
  const board = new SharedBoard({ owns, wakes, fanout: 2 })
  board.define('dev', ['a', 'b', 'c', 'd'])
  board.subscribe('c', 'dev')
  assert.throws(() => board.post('a', { topic: 'dev', text: '@b @d' }))
  assert.equal(board.replay('a').length, 0)
  board.post('a', { topic: 'dev', text: '@b @b @c `@d`\n> @d' })
  board.post('a', { topic: 'dev', text: '@b' })
  assert.deepEqual(wakes.take().map(w => w.actorId), ['b', 'c'])
  assert.deepEqual(wakes.take(), [])
})

const route = { model: 'large', effort: 'high' as const }
test('fork has an independent conversation, sleeping has zero calls and route changes preserve continuity', () => {
  const roster = new Roster({ allowRoute: (_, route) => route.model !== 'denied' })
  assert.equal(roster.spawn('a', 'chat-a', route).state, 'spawning')
  roster.start('a')
  roster.assign('a', 'task')
  assert.equal(roster.fork('a', 'b', 'chat-b').task, null)
  roster.sleep('a')
  assert.equal(roster.get('a').state, 'waiting')
  assert.equal(roster.runnable().length, 0)
  assert.equal(roster.wake('a').state, 'working')
  const before = roster.get('a')
  assert.throws(() => roster.switchModel('a', { ...route, model: 'denied' }, 'quota'))
  assert.deepEqual(roster.get('a'), before)
  const next = { model: 'small', effort: 'low' as const }
  roster.switchModel('a', next, 'budget')
  const worker = roster.get('a')
  assert.deepEqual([worker.route, worker.conversationId, worker.task, worker.epoch], [next, 'chat-a', 'task', 1])
  assert.equal(roster.audit()[0].reason, 'budget')
  roster.pause('a')
  assert.throws(() => roster.wake('a'))
  assert.equal(roster.resume('a').state, 'working')
  roster.retire('a')
  assert.throws(() => roster.resume('a'))
  assert.throws(() => roster.spawn('a', 'chat-a', route))
  assert.equal(roster.fail('b').state, 'failed')
  assert.throws(() => roster.start('b'))
})

test('embedded JSON evidence uses the same ownership checks, including decoded tags and invalid ranges', () => {
  const wakes = new WakeQueue()
  const board = new SharedBoard({ owns, wakes })
  board.define('dev', ['a', 'b'])
  board.subscribe('b', 'dev')
  const denied = [{ id: 'absent', version: 'v1' }]
  for (const text of [JSON.stringify({ refs: denied }), JSON.stringify({ arguments: JSON.stringify({ refs: denied }) }),
    JSON.stringify({ refs: [{ ...refs[0], start: 2, end: 1 }] }), '[source:missing]']) {
    assert.throws(() => board.post('a', { topic: 'dev', text }), /evidence-not-owned/)
  }
  assert.deepEqual(board.replay('b'), [])
  assert.deepEqual(wakes.take(), [])
  const post = board.post('a', { topic: 'dev', text: JSON.stringify({ refs }) })
  assert.deepEqual(post.refs, refs)
})

test('quota and capacity pressure use an allowed replacement without losing the task or conversation', () => {
  const roster = new Roster({ allowRoute: (_, r) => r.model !== 'blocked' })
  roster.spawn('a', 'chat', route)
  roster.start('a')
  roster.assign('a', 'one')
  const blocked = { ...route, model: 'blocked' }
  const cheap = { model: 'cheap', effort: 'low' as const }
  assert.throws(() => roster.reroute('a', [blocked], 'capacity'), /route-denied/)
  assert.deepEqual(roster.audit(), [])
  const worker = roster.reroute('a', [blocked, cheap], 'quota')
  assert.deepEqual([worker.route, worker.task, worker.conversationId], [cheap, 'one', 'chat'])
  assert.equal(roster.audit()[0].reason, 'quota')
})

test('extra evidence fields cannot introduce unchecked material into a board projection', () => {
  const wakes = new WakeQueue()
  const board = new SharedBoard({ owns, wakes })
  board.define('dev', ['a', 'b'])
  const extra = [{ ...refs[0], detail: '[source:other@1]' }]
  assert.throws(() => board.post('a', { topic: 'dev', text: '@b', refs: extra }), /evidence-not-owned/)
  assert.deepEqual(board.replay('b'), [])
  assert.deepEqual(wakes.take(), [])
})
