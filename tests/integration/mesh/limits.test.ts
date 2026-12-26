import assert from 'node:assert/strict'
import test from 'node:test'
import { barrier, tree } from './tree-kernel.ts'

test('T3 root and descendant compete for the last slot, then replay after release creates nothing', async t => {
  const k = await tree(t)
  const go = barrier()
  const attempts = [k.root, k.peer].map(async (caller, i) => {
    await go.wait
    return k.invite(caller, 'request-2/' + i, 'Inspect the loader.')
  })
  go.release()
  const race = await Promise.allSettled(attempts)
  const occupied = k.running()
  const peak = k.peak()
  const during = k.effects()
  assert.equal(await k.settle(), 'completed')
  const before = { ...k.effects(), events: k.events() }
  const replay = await k.seed()
  const [collision] = await Promise.allSettled([k.invite(k.root, 'request-1/0', 'Different input.')])
  await k.settle()
  assert.deepEqual({
    outcomes: race.map(r => r.status).sort(), occupied, peak, during,
    sameReceipt: replay === k.name, collision: collision.status, after: { ...k.effects(), events: k.events() },
  }, {
    outcomes: ['fulfilled', 'rejected'], occupied: 2, peak: 2,
    during: { calls: 2, created: 2, starts: 2, prompts: 2, steps: 2, requests: 2 },
    sameReceipt: true, collision: 'rejected', after: before,
  })
  // A released slot is reusable. Rejection and replay spent no starts.
  await k.invite(k.root, 'request-3/0', 'Last start.')
  await k.settle()
  assert.equal(k.effects().starts, 3)
})

test('T3 cumulative starts include descendants and concurrent retries share one activation', async t => {
  const k = await tree(t)
  const retry = () => k.invite(k.peer, 'request-2/0', 'Inspect the loader.')
  const [first, second] = await Promise.all([retry(), retry()])
  await k.settle()
  await k.invite(k.root, 'request-3/0', 'Last start.')
  await k.settle()
  const full = { ...k.effects(), events: k.events() }
  const [over] = await Promise.allSettled([k.invite(k.root, 'request-4/0', 'Over budget.')])
  await k.settle()
  assert.deepEqual({
    same: first === second, starts: full.starts, outcome: over.status, after: { ...k.effects(), events: k.events() },
  }, { same: true, starts: 3, outcome: 'rejected', after: full })
})

test('T3 tree stop rejects a fresh invite signal while the accepted child still settles once', async t => {
  const k = await tree(t)
  const before = k.effects()
  const fresh = new AbortController().signal
  const sending = k.mesh.send(k.peer, 'lead', 'Follow up.', undefined, fresh)
  k.stop.abort()
  const late = await Promise.allSettled([
    k.invite(k.root, 'request-3/0', 'Review the release.'),
    k.mesh.open(k.root, { id: 'peer', version: '1' }, fresh),
    sending,
  ])
  const reason = await k.settle()
  assert.equal(await k.mesh.drainResult, 'drained')
  await assert.rejects(k.seed(), { name: 'AbortError' })
  assert.deepEqual({ outcomes: late.map(r => r.status), reason, effects: k.effects() },
    { outcomes: ['rejected', 'rejected', 'rejected'], reason: 'aborted', effects: before })
})

for (const path of ['caller abort', 'native depth refusal'] as const) {
  test(`T3 ${path} before acceptance costs no slot or start`, async t => {
    const k = await tree(t)
    const before = { ...k.effects(), events: k.events() }
    const controller = new AbortController()
    const maxDepth = path === 'caller abort' ? 2 : 1
    const attempt = k.mesh.invite(k.peer, [{ type: 'text', text: 'Check.' }],
      maxDepth, controller.signal, 'request-2/0')
    if (path === 'caller abort') controller.abort()
    await assert.rejects(attempt, path === 'caller abort' ? { name: 'AbortError' } : { code: 'DEPTH_EXCEEDED' })
    const [collision] = await Promise.allSettled([
      k.mesh.invite(k.peer, [{ type: 'text', text: 'Changed after refusal.' }],
        maxDepth, new AbortController().signal, 'request-2/0'),
    ])
    const after = { ...k.effects(), events: k.events() }
    const [next] = await Promise.allSettled([k.invite(k.peer, 'request-3/0', 'Retry with permission.')])
    await k.settle()
    assert.equal(collision.status, 'rejected')
    // Only the original depth refusal entered DSH. A changed payload must never reach it.
    assert.deepEqual(after, { ...before, calls: before.calls + Number(path === 'native depth refusal') })
    assert.equal(next.status, 'fulfilled')
    await k.invite(k.root, 'request-4/0', 'Last start.')
    await k.settle()
    assert.equal(k.effects().starts, 3)
  })
}

test('T3 the stable key and the native inbox use the same invite snapshot', async t => {
  const k = await tree(t)
  const question = { type: 'text', text: 'Check original.' }
  const first = k.mesh.invite(k.root, [question], 2, new AbortController().signal, 'request-2/0')
  question.text = 'Changed after submission.'
  const name = await first
  await k.settle()
  assert.equal(await k.invite(k.root, 'request-2/0', 'Check original.'), name)
  assert.equal(k.delivered.length, 2)
  assert.match(k.delivered[1], /Check original\./)
  assert.doesNotMatch(k.delivered[1], /Changed after submission/)
})

test('T3 lost receipt after real inbox acceptance never causes a second activation', async t => {
  const k = await tree(t, true)
  const retry = () => k.invite(k.root, 'request-2/0', 'Check once.')
  await assert.rejects(retry(), /receipt lost/)
  await k.settle()
  const before = { ...k.effects(), events: k.events() }
  assert.equal(before.starts, 2)
  assert.equal(before.prompts, 2)
  await assert.rejects(retry())
  assert.deepEqual({ ...k.effects(), events: k.events() }, before)
})
