import assert from 'node:assert/strict'
import test from 'node:test'
import { MeshLifecycle, type LifecycleActor, type LifecycleEvent } from '../../../src/mesh/lifecycle/index.ts'

const root = { workspaceId: 'w', runId: 'r', rootId: 'R', sessionId: 'R', generation: 'g1' }
const a = { ...root, sessionId: 'A', generation: 'a2' }
const b = { ...root, sessionId: 'B' }
const c = { ...root, sessionId: 'C' }

function tree(maxSlots = 6, maxStarts = 12) {
  return new MeshLifecycle(root, { maxSlots, maxStarts })
}

function rejected(run: MeshLifecycle, ...events: LifecycleEvent[]) {
  const before = run.snapshot()
  for (const event of events) {
    assert.equal(run.apply(event), false, JSON.stringify(event))
    assert.deepEqual(run.snapshot(), before, JSON.stringify(event))
  }
}

test('manual accounting: only a fresh, admitted ticket can start, then only its owner can settle', () => {
  const run = tree(2, 2)
  const job = { actor: root, key: 'first' }
  rejected(run, { type: 'seal', actor: root }, { type: 'admit', ...job }, { type: 'start', ...job })
  assert.ok(run.apply({ type: 'reserve', ...job, child: a }))
  rejected(run, { type: 'start', ...job }, { type: 'settle', ...job },
    { type: 'wake', actor: a, key: 'unborn' }, { type: 'spawn', actor: root, child: a, key: 'dup' })
  assert.ok(run.apply({ type: 'admit', ...job }))
  rejected(run, { type: 'admit', ...job }, { type: 'reserve', ...job })
  assert.ok(run.apply({ type: 'start', ...job }))
  assert.deepEqual(run.snapshot().pending, [{ key: 'first', owner: 'R', child: a, phase: 'started' }])
  rejected(run, { type: 'start', ...job }, { type: 'release', ...job },
    { type: 'settle', actor: a, key: 'first' }, { type: 'spawn', actor: a, key: 'cycle', child: root })
  assert.ok(run.apply({ type: 'reserve', actor: a, key: 'temp', child: b }))
  rejected(run, { type: 'wake', actor: root, key: 'full' }, { type: 'admit', actor: root, key: 'temp' })
  assert.ok(run.apply({ type: 'release', actor: a, key: 'temp' }))
  assert.ok(run.apply({ type: 'settle', ...job }))
  rejected(run, { type: 'reserve', actor: a, key: 'temp' }, { type: 'reserve', ...job },
    { type: 'settle', ...job })
  assert.ok(run.apply({ type: 'spawn', actor: a, key: 'next', child: b }))
  assert.ok(run.apply({ type: 'settle', actor: a, key: 'next' }))
  assert.deepEqual(run.snapshot().effects, ['first', 'next'])
  assert.deepEqual(run.snapshot().pending, [])
  rejected(run, { type: 'reserve', actor: root, key: 'over-lifetime-limit' })
})

test('T3 stop_barrier: discard preparation, keep starts until confirmed, suppress settlement wake', () => {
  const run = tree()
  assert.ok(run.apply({ type: 'wake', actor: root, key: 'turn' }))
  assert.ok(run.apply({ type: 'spawn', actor: root, key: 'invite', child: a }))
  assert.ok(run.apply({ type: 'reserve', actor: root, key: 'prep' }))
  assert.ok(run.apply({ type: 'reserve', actor: a, key: 'ready', child: b }))
  assert.ok(run.apply({ type: 'admit', actor: a, key: 'ready' }))
  assert.ok(run.apply({ type: 'cancel', actor: root }))
  const stopped = run.snapshot()
  assert.deepEqual(stopped.actors.map(m => m.stop), ['requested', 'requested'])
  assert.deepEqual(stopped.effects, ['turn', 'invite'])
  assert.deepEqual(stopped.pending.map(t => t.key), stopped.effects)
  rejected(run, { type: 'cancel', actor: root }, { type: 'seal', actor: root },
    { type: 'reserve', actor: root, key: 'new' }, { type: 'admit', actor: root, key: 'prep' },
    { type: 'start', actor: a, key: 'ready' }, { type: 'spawn', actor: a, key: 'late', child: b },
    { type: 'wake', actor: root, key: 'inject' }, { type: 'wake', actor: a, key: 'cold' })
  assert.ok(run.apply({ type: 'settle', actor: root, key: 'invite' }))
  rejected(run, { type: 'seal', actor: root }, { type: 'wake', actor: root, key: 'subagent-settled' })
  assert.ok(run.apply({ type: 'settle', actor: root, key: 'turn' }))
  assert.ok(run.apply({ type: 'seal', actor: root }))
  assert.deepEqual(run.snapshot().actors.map(m => m.stop), ['settled', 'settled'])
  assert.deepEqual(run.snapshot().effects, stopped.effects)
  assert.deepEqual(run.snapshot().pending, [])
  rejected(run, { type: 'wake', actor: root, key: 'late' }, { type: 'cancel', actor: a },
    { type: 'cancel', actor: root }, { type: 'seal', actor: root },
    { type: 'settle', actor: root, key: 'turn' }, { type: 'spawn', actor: root, child: b, key: 'restart' })
})

test('subtree cancellation covers grandchildren and their incoming activations, never siblings', () => {
  const run = tree()
  assert.ok(run.apply({ type: 'spawn', actor: root, key: 'a', child: a }))
  assert.ok(run.apply({ type: 'spawn', actor: root, key: 'b', child: b }))
  assert.ok(run.apply({ type: 'spawn', actor: a, key: 'c', child: c }))
  assert.ok(run.apply({ type: 'reserve', actor: c, key: 'discard' }))
  assert.ok(run.apply({ type: 'reserve', actor: b, key: 'keep' }))
  assert.ok(run.apply({ type: 'cancel', actor: a }))
  assert.deepEqual(run.snapshot().actors.map(m => [m.sessionId, m.parentId, m.stop]), [
    ['R', null, 'open'], ['A', 'R', 'requested'], ['B', 'R', 'open'], ['C', 'A', 'requested'],
  ])
  assert.deepEqual(run.snapshot().pending.map(t => t.key), ['a', 'b', 'c', 'keep'])
  rejected(run, { type: 'wake', actor: c, key: 'late' }, { type: 'seal', actor: c })
  assert.ok(run.apply({ type: 'admit', actor: b, key: 'keep' }))
  assert.ok(run.apply({ type: 'start', actor: b, key: 'keep' }))
  assert.ok(run.apply({ type: 'settle', actor: root, key: 'a' }))
  rejected(run, { type: 'seal', actor: a })
  assert.ok(run.apply({ type: 'settle', actor: a, key: 'c' }))
  assert.ok(run.apply({ type: 'seal', actor: a }))
  assert.ok(run.apply({ type: 'wake', actor: root, key: 'parent' }))
  assert.ok(run.apply({ type: 'cancel', actor: root }))
  assert.deepEqual(run.snapshot().actors.map(m => m.stop), ['requested', 'settled', 'requested', 'settled'])
  for (const [actor, key] of [[b, 'keep'], [root, 'parent'], [root, 'b']] as const) {
    assert.ok(run.apply({ type: 'settle', actor, key }))
  }
  assert.ok(run.apply({ type: 'seal', actor: root }))
})

test('wrong run, root, workspace, session or generation cannot control a live ticket', () => {
  const run = tree()
  assert.ok(run.apply({ type: 'spawn', actor: root, key: 'a', child: a }))
  assert.ok(run.apply({ type: 'reserve', actor: a, key: 'job' }))
  for (const patch of [{ runId: 'old' }, { rootId: 'other' }, { workspaceId: 'x' },
    { sessionId: 'unknown' }, { generation: 'a1' }]) {
    const actor = { ...a, ...patch }
    rejected(run, { type: 'wake', actor, key: 'late' }, { type: 'cancel', actor },
      { type: 'admit', actor, key: 'job' }, { type: 'release', actor, key: 'job' },
      { type: 'reserve', actor, key: 'new' }, { type: 'spawn', actor, key: 'late', child: c })
  }
  for (const child of [{ ...b, rootId: 'x' }, { ...b, runId: 'other' }, { ...b, workspaceId: 'x' },
    { ...a, generation: 'new' }, { ...b, generation: '' }]) {
    rejected(run, { type: 'spawn', actor: root, key: 'bad', child })
  }
  assert.ok(run.apply({ type: 'admit', actor: a, key: 'job' }))
  assert.ok(run.apply({ type: 'start', actor: a, key: 'job' }))
  rejected(run, { type: 'settle', actor: { ...a, generation: 'a1' }, key: 'job' })
  assert.ok(run.apply({ type: 'settle', actor: a, key: 'job' }))
})

test('invalid limits fail closed, and bindings and snapshots do not alias the caller', () => {
  for (const invalid of [-1, NaN, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => tree(invalid))
    assert.throws(() => tree(1, invalid))
  }
  assert.throws(() => new MeshLifecycle(a, { maxSlots: 1, maxStarts: 1 }))
  rejected(tree(0), { type: 'wake', actor: root, key: 'none' })
  rejected(tree(2, 0), { type: 'reserve', actor: root, key: 'none' })
  const input = { ...root }
  const child = { ...a }
  const run = new MeshLifecycle(input, { maxSlots: 1, maxStarts: 2 })
  input.generation = 'changed'
  assert.ok(run.apply({ type: 'reserve', actor: root, key: 'slot', child }))
  child.generation = 'changed'
  const snapshot = run.snapshot()
  Object.assign(snapshot.actors[0]!, { stop: 'settled' })
  Object.assign(snapshot.pending[0]!.child!, { generation: 'tampered' })
  assert.ok(run.apply({ type: 'admit', actor: root, key: 'slot' }))
  assert.ok(run.apply({ type: 'start', actor: root, key: 'slot' }))
  assert.ok(run.apply({ type: 'settle', actor: root, key: 'slot' }))
  assert.ok(run.apply({ type: 'wake', actor: a, key: 'alive' }))
})

async function race(run: MeshLifecycle, events: LifecycleEvent[]) {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const tasks = events.map(async event => {
    await gate
    return run.apply(event)
  })
  release()
  return Promise.all(tasks)
}

test('stale_snapshot: 32 callers at the last slot and one shared key cannot double-start', async () => {
  const run = tree(2)
  assert.ok(run.apply({ type: 'spawn', actor: root, key: 'a', child: a }))
  const requests = Array.from({ length: 32 }, (_, i) => ({
    type: 'reserve' as const, actor: i % 2 ? root : a, key: 'slot-' + i,
  }))
  const winners = await race(run, requests)
  assert.equal(winners.filter(Boolean).length, 1)
  const ticket = requests[winners.indexOf(true)]!
  for (const type of ['admit', 'start', 'settle'] as const) {
    const accepted = await race(run, Array.from({ length: 16 }, () => ({ ...ticket, type })))
    assert.equal(accepted.filter(Boolean).length, 1)
  }
  assert.deepEqual(run.snapshot().effects, ['a', ticket.key])
  assert.ok(run.apply({ type: 'settle', actor: root, key: 'a' }))
  assert.deepEqual(run.snapshot().pending, [])
})

test('stop wins before each boundary or only the already started work survives', async () => {
  for (const step of ['reserve', 'admit', 'start', 'spawn', 'wake'] as const) {
    for (const stopFirst of [true, false]) {
      const run = tree(1)
      const ticket = { actor: root, key: 'job' }
      if (step === 'admit' || step === 'start') assert.ok(run.apply({ ...ticket, type: 'reserve', child: a }))
      if (step === 'start') assert.ok(run.apply({ ...ticket, type: 'admit' }))
      const stop = { type: 'cancel' as const, actor: root }
      const work: LifecycleEvent = step === 'spawn' || step === 'reserve'
        ? { ...ticket, type: step, child: a }
        : { ...ticket, type: step }
      const results = await race(run, stopFirst ? [stop, work] : [work, stop])
      assert.deepEqual(results, [true, !stopFirst], step)
      const started = !stopFirst && ['start', 'spawn', 'wake'].includes(step)
      assert.equal(run.snapshot().pending.length, Number(started))
      assert.deepEqual(run.snapshot().effects, started ? ['job'] : [])
      if (started) assert.ok(run.apply({ ...ticket, type: 'settle' }))
      assert.ok(run.apply({ type: 'seal', actor: root }))
      assert.deepEqual(run.snapshot().pending, [])
    }
  }
})

test('seeded traces: root_safety, at_most_once, stop_barrier and silent at every prefix', () => {
  let seed = 20261225
  function pick<T>(items: readonly T[]): T {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return items[Math.floor(seed / 2 ** 32 * items.length)]!
  }
  const actors: LifecycleActor[] = [root, a, b, c]
  for (let trial = 0; trial < 64; trial++) {
    const run = tree(4, 10)
    assert.ok(run.apply({ type: 'spawn', actor: root, key: 'init', child: a }))
    for (let i = 0; i < 96; i++) {
      const before = run.snapshot()
      const ticket = pick(before.pending)
      const actor = actors.find(m => m.sessionId === ticket?.owner) ?? root
      const key = ticket?.key ?? 'missing'
      const choices: LifecycleEvent[] = [
        { type: 'spawn', actor: pick(actors), child: pick(actors), key: 'spawn' + i },
        { type: 'reserve', actor: pick([root, a]), key: 'k' + i },
        { type: 'admit', actor, key }, { type: 'start', actor, key }, { type: 'settle', actor, key },
        { type: 'wake', actor: pick(actors), key: 'wake' + (i % 8) },
        { type: 'release', actor, key }, { type: 'seal', actor: root },
        { type: 'cancel', actor: pick([a, b, c]) },
      ]
      const event: LifecycleEvent = i === 48 ? { type: 'cancel', actor: root } : pick(choices)
      const changed = run.apply(event)
      const after = run.snapshot()
      if (!changed || before.actors[0]!.stop === 'settled') assert.deepEqual(after, before)
      const prep = after.pending.filter(t => t.phase !== 'started')
      assert.ok(after.pending.length <= 4)
      assert.ok(after.effects.length + prep.length <= 10)
      assert.equal(new Set(after.effects).size, after.effects.length)
      assert.equal(new Set(after.pending.map(t => t.key)).size, after.pending.length)
      for (const t of after.pending) assert.equal(after.effects.includes(t.key), t.phase === 'started')
      if (before.actors[0]!.stop !== 'open') {
        assert.deepEqual(after.effects, before.effects)
        assert.deepEqual(after.pending, before.pending.filter(t => after.pending.some(u => u.key === t.key)))
      }
      if (i >= 48) {
        assert.equal(prep.length, 0)
        assert.ok(after.actors.every(m => m.stop !== 'open'))
      }
    }
    for (const t of run.snapshot().pending) {
      const actor = actors.find(m => m.sessionId === t.owner)!
      assert.ok(run.apply({ type: 'settle', actor, key: t.key }))
    }
    run.apply({ type: 'seal', actor: root })
    assert.ok(run.snapshot().actors.every(m => m.stop === 'settled'))
    assert.deepEqual(run.snapshot().pending, [])
  }
})

test('cancel a bound child before registration, including a race at the start barrier', async () => {
  for (const stage of ['admitted', 'reserved', 'started'] as const) {
    const run = tree(1, 2)
    const ticket = { actor: root, key: 'prepare' }
    assert.ok(run.apply({ type: 'reserve', ...ticket, child: a }))
    rejected(run, { type: 'cancel', actor: { ...a, generation: 'stale' } },
      { type: 'cancel', actor: { ...a, runId: 'other' } }, { type: 'cancel', actor: b })
    if (stage !== 'reserved') assert.ok(run.apply({ type: 'admit', ...ticket }))
    const stop = { type: 'cancel' as const, actor: a }
    const start = { type: 'start' as const, ...ticket }
    if (stage === 'started') {
      assert.deepEqual(await race(run, [start, stop]), [true, true])
      assert.deepEqual(run.snapshot().effects, ['prepare'])
      assert.ok(run.apply({ type: 'settle', ...ticket }))
    } else {
      assert.deepEqual(await race(run, [stop, start]), [true, false])
      assert.deepEqual(run.snapshot().effects, [])
      assert.equal(run.snapshot().actors.length, 1)
    }
    assert.deepEqual(run.snapshot().pending, [])
    rejected(run, stop, start, { type: 'admit', ...ticket }, { type: 'wake', actor: a, key: 'late' },
      { type: 'spawn', actor: root, child: a, key: 'retry' })
    assert.ok(run.apply({ type: 'spawn', actor: root, key: 'sibling', child: b }))
  }
})

test('cancelling a parent prevents a sibling taking over its pending child identity', () => {
  const run = tree()
  assert.ok(run.apply({ type: 'spawn', actor: root, key: 'a', child: a }))
  assert.ok(run.apply({ type: 'spawn', actor: root, key: 'b', child: b }))
  assert.ok(run.apply({ type: 'reserve', actor: a, key: 'pending', child: c }))
  assert.ok(run.apply({ type: 'cancel', actor: a }))
  rejected(run, { type: 'spawn', actor: b, key: 'takeover', child: c })
  assert.ok(run.apply({ type: 'wake', actor: b, key: 'other' }))
})

test('at_most_once: competing reservations cannot replace the same ticket even with spare slots', async () => {
  const run = tree(40, 40)
  assert.ok(run.apply({ type: 'spawn', actor: root, key: 'a', child: a }))
  const attempts = Array.from({ length: 32 }, (_, i) => ({
    type: 'reserve' as const, actor: i % 2 ? a : root, key: 'same',
  }))
  const winners = await race(run, attempts)
  assert.equal(winners.filter(Boolean).length, 1)
  const winner = attempts[winners.indexOf(true)]!
  assert.ok(run.apply({ ...winner, type: 'admit' }))
  assert.ok(run.apply({ ...winner, type: 'start' }))
  assert.ok(run.apply({ ...winner, type: 'settle' }))
  assert.deepEqual(run.snapshot().effects, ['a', 'same'])
  assert.deepEqual(run.snapshot().pending.map(t => t.key), ['a'])
  rejected(run, ...attempts)
})
