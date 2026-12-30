import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { ReceiptJournal, type Operation, type ReceiptEvent, type ReceiptState } from '../../../src/mesh/receipts.ts'

const allow = () => true
const op = {
  workspaceId: 'ws', rootId: 'root', runId: 'run', actorId: 'A', requestId: 'request', batchIndex: 0,
}
const payload = { op: 'send', to: 'B', text: 'private body', refs: [{ version: 'v1', start: 0, end: 3 }] }
const durable = { type: 'durable', effectId: 'inbox-1' } as const
const lost = { type: 'lost' } as const
const failed = { type: 'not-applied' } as const
const restored = async (journal: ReceiptJournal) => ReceiptJournal.restore(await journal.snapshot(), allow)

test('one send, one durable receipt, one explicit open, one explicit adoption', async () => {
  const journal = new ReceiptJournal(allow)
  const { receipt, dispatch } = await journal.begin(op, payload)
  assert.equal(dispatch, true)
  assert.equal(receipt.state, 'pending')
  const accepted = journal.transition(receipt, durable)
  assert.equal(accepted.state, 'accepted')
  const opened = journal.transition(accepted, { type: 'opened' })
  assert.equal(opened.state, 'opened')
  const adopted = journal.transition(opened, { type: 'adopted' })
  assert.deepEqual(adopted, { ...receipt, state: 'adopted', effectId: 'inbox-1' })
  assert.deepEqual((await restored(journal)).query({ workspaceId: 'ws' }), [adopted])
  assert.deepEqual(await journal.begin(op, payload), { dispatch: false, receipt: adopted })
})

test('simultaneous attempts admit just one effect, even when the response is lost', async () => {
  const journal = new ReceiptJournal(allow)
  const inbox: string[] = []
  const attempts = await Promise.all(Array.from({ length: 32 }, async () => {
    const attempt = await journal.begin(op, payload)
    if (attempt.dispatch) inbox.push(attempt.receipt.key)
    return attempt
  }))
  assert.equal(inbox.length, 1)
  const first = attempts.find(result => result.dispatch)!.receipt
  assert.ok(attempts.every(result => result.receipt.key === first.key))
  const unknown = journal.transition(first, lost)
  const restarted = await restored(journal)
  const replay = await restarted.begin(op, payload)
  if (replay.dispatch) inbox.push(replay.receipt.key)
  assert.equal(inbox.length, 1)
  assert.deepEqual(replay, { dispatch: false, receipt: unknown })
  assert.equal(unknown.state, 'unknown')
  assert.equal(restarted.transition(unknown, durable).state, 'accepted')
  assert.equal((await restarted.begin(op, payload)).dispatch, false)
})

test('a crash with a pending ticket has identical recovery before and after the external effect', async () => {
  for (const applied of [false, true]) {
    const journal = new ReceiptJournal(allow)
    const { receipt } = await journal.begin(op, payload)
    const checkpoint = await journal.snapshot()
    const effects = applied ? [receipt.key] : []
    const restarted = await ReceiptJournal.restore(checkpoint, allow)
    const replay = await restarted.begin(op, payload)
    if (replay.dispatch) effects.push(replay.receipt.key)
    assert.deepEqual(effects, applied ? [receipt.key] : [])
    assert.deepEqual(replay, { dispatch: false, receipt: { ...receipt, state: 'unknown' } })
    const next = restarted.transition(replay.receipt, applied ? durable : failed)
    assert.equal(next.state, applied ? 'accepted' : 'failed')
    assert.deepEqual(await (await restored(restarted)).begin(op, payload), { dispatch: false, receipt: next })
  }
})

test('an exited writer cannot cause a second dispatch after handing off its pending checkpoint', async () => {
  const moduleUrl = new URL('../../../src/mesh/receipts.ts', import.meta.url)
  const writer = `
    import { writeSync } from 'node:fs'
    import { ReceiptJournal } from ${JSON.stringify(moduleUrl.href)}
    const journal = new ReceiptJournal(() => true)
    const result = await journal.begin(${JSON.stringify(op)}, ${JSON.stringify(payload)})
    writeSync(1, await journal.snapshot())
    if (result.dispatch) writeSync(2, result.receipt.key)
    process.exit(23)
  `
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', writer], { encoding: 'utf8', timeout: 15000 })
  assert.equal(child.status, 23, child.error?.message ?? child.stderr)
  const journal = await ReceiptJournal.restore(child.stdout, allow)
  const replay = await journal.begin(op, payload)
  assert.equal(child.stderr, replay.receipt.key)
  assert.equal(replay.dispatch, false)
  assert.equal(replay.receipt.state, 'unknown')
})

test('a live inbox id survives recovery without proving durability or allowing contradictory evidence', async () => {
  const journal = new ReceiptJournal(allow)
  const { receipt } = await journal.begin(op, payload)
  const observed = journal.transition(receipt, { type: 'lost', effectId: 'inbox-1' })
  assert.deepEqual(observed, { ...receipt, state: 'unknown', effectId: 'inbox-1' })
  const recovered = await restored(journal)
  assert.deepEqual(recovered.query({ workspaceId: 'ws' }), [observed])
  const before = await recovered.snapshot()
  assert.throws(() => recovered.transition(observed, failed))
  assert.throws(() => recovered.transition(observed, { ...durable, effectId: 'another' }))
  assert.throws(() => recovered.transition(observed, { type: 'opened' }))
  assert.equal(await recovered.snapshot(), before)
  assert.equal(recovered.transition(observed, durable).state, 'accepted')
})

test('competing transitions use the observed state and bind key and fingerprint', async () => {
  const journal = new ReceiptJournal(allow)
  const { receipt } = await journal.begin(op, payload)
  const before = await journal.snapshot()
  for (const event of [{ type: 'opened' }, { type: 'adopted' }, { type: 'durable', effectId: '' }] as const) {
    assert.throws(() => journal.transition(receipt, event))
  }
  assert.throws(() => journal.transition({ ...receipt, key: 'missing' }, durable))
  assert.throws(() => journal.transition({ ...receipt, fingerprint: '0'.repeat(64) }, durable))
  assert.equal(await journal.snapshot(), before)
  const unknown = journal.transition(receipt, lost)
  assert.throws(() => journal.transition(receipt, durable)) // lost won the race
  const accepted = journal.transition(unknown, durable)
  const after = await journal.snapshot()
  assert.deepEqual(journal.transition(unknown, durable), accepted)
  assert.throws(() => journal.transition(unknown, failed))
  assert.throws(() => journal.transition(accepted, { type: 'adopted' }))
  assert.throws(() => journal.transition(accepted, lost))
  assert.equal(await journal.snapshot(), after)
})

test('adding an observed id invalidates an earlier unknown ticket even though its state name is unchanged', async () => {
  const journal = new ReceiptJournal(allow)
  const { receipt } = await journal.begin(op, payload)
  const unknown = journal.transition(receipt, lost)
  const observed = journal.transition(unknown, { type: 'lost', effectId: durable.effectId })
  const before = await journal.snapshot()
  assert.throws(() => journal.transition(unknown, durable), /stale-receipt/)
  assert.equal(await journal.snapshot(), before)
  assert.equal(journal.transition(observed, durable).state, 'accepted')
})

test('a proven pre-effect failure retains the key and cannot become a success', async () => {
  const journal = new ReceiptJournal(allow)
  const first = await journal.begin(op, payload)
  const refused = journal.transition(first.receipt, failed)
  assert.equal(refused.state, 'failed')
  const restarted = await restored(journal)
  assert.deepEqual(await restarted.begin(op, payload), { dispatch: false, receipt: refused })
  await assert.rejects(restarted.begin(op, { ...payload, text: 'changed' }))
  assert.throws(() => restarted.transition(refused, durable))
  assert.equal((await restarted.begin({ ...op, batchIndex: 1 }, payload)).dispatch, true)
})

test('stable tuple ignores activation and call ids, separates every identity dimension and escape boundary', async () => {
  const journal = new ReceiptJournal(allow)
  const first = { ...op, generation: 'g1', callId: 'same' }
  const replay = { ...op, generation: 'g2', callId: 'other' }
  const { receipt } = await journal.begin(first, payload)
  assert.equal((await journal.begin(replay, payload)).dispatch, false)
  const keys = new Set([receipt.key])
  for (const change of [
    { workspaceId: 'other' }, { rootId: 'other' }, { actorId: 'B' }, { runId: 'other' },
    { requestId: 'other' }, { batchIndex: 1 }, { workspaceId: 'a:b', rootId: 'c' },
    { workspaceId: 'a', rootId: 'b:c' },
  ]) {
    const next = await journal.begin({ ...first, ...change }, payload)
    assert.equal(next.dispatch, true)
    keys.add(next.receipt.key)
  }
  assert.equal(keys.size, 9)
  assert.equal(receipt.key, '["ws","root","run","A","request",0]')
})

test('canonical SHA-256 is independent of member order, binds all bytes and keeps plaintext out of the journal', async () => {
  const journal = new ReceiptJournal(allow)
  const original = structuredClone(payload)
  const submit = journal.begin(op, original)
  original.text = 'mutated after submission'
  const { receipt } = await submit
  const again = await journal.begin(op, {
    refs: [{ end: 3, start: 0, version: 'v1' }], text: 'private body', to: 'B', op: 'send',
  })
  assert.deepEqual(again, { dispatch: false, receipt })
  const before = await journal.snapshot()
  for (const change of [{ text: 'private body ' }, { to: 'C' }, { op: 'invite' }, { refs: [3, 0] }]) {
    await assert.rejects(journal.begin(op, { ...payload, ...change }))
  }
  assert.equal(await journal.snapshot(), before)
  assert.equal(before.includes('private body'), false)
  assert.match(receipt.fingerprint, /^[a-f0-9]{64}$/)
  const empty = await journal.begin({ ...op, batchIndex: 1 }, {})
  assert.equal(empty.receipt.fingerprint, '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a')
})

test('invalid identities and ambiguous encodings never allocate a dispatch or receipt', async () => {
  const journal = new ReceiptJournal(allow)
  const before = await journal.snapshot()
  for (const patch of [
    { requestId: '' }, { batchIndex: -1 }, { batchIndex: 0.5 }, { batchIndex: 2 ** 53 },
    { actorId: '' }, { workspaceId: '' }, { runId: '' }, { rootId: '' },
  ]) await assert.rejects(journal.begin({ ...op, ...patch }, payload))
  const cycle: unknown[] = []
  cycle.push(cycle)
  for (const value of [cycle, new Date(0), new Array(1), { x: undefined }, NaN, Infinity, 1n]) {
    await assert.rejects(journal.begin(op, value))
  }
  assert.equal(await journal.snapshot(), before)
})

test('raw JSON cannot alias a regular field named rawJSON', async () => {
  const journal = new ReceiptJournal(allow)
  const raw = (JSON as JSON & { rawJSON(text: string): unknown }).rawJSON('123')
  const regular = { rawJSON: '123' }
  assert.notEqual(JSON.stringify(raw), JSON.stringify(regular))
  await journal.begin(op, { value: regular })
  await assert.rejects(journal.begin(op, { value: raw }), /invalid-payload/)
})

test('an array subclass with inherited serialization cannot share a fingerprint with a plain array', async () => {
  class CustomArray extends Array<string> {
    toJSON() { return ['different'] }
  }
  const journal = new ReceiptJournal(allow)
  await journal.begin(op, ['first'])
  await assert.rejects(journal.begin(op, new CustomArray('first')), /invalid-payload/)
})

test('workspace, run, root and actor filters intersect and access is rechecked before replay', async () => {
  let authorized = true
  const journal = new ReceiptJournal(current => current.actorId !== 'A' || authorized)
  for (const change of [{}, { runId: 'run2' }, { rootId: 'root2' }, { actorId: 'B' }, { workspaceId: 'ws2' }]) {
    await journal.begin({ ...op, ...change }, payload)
  }
  const workspace = { workspaceId: 'ws' }
  const actor = { ...workspace, actorId: 'A' }
  assert.equal(journal.query(workspace).length, 4)
  assert.equal(journal.query(actor).length, 3)
  assert.equal(journal.query({ ...actor, runId: 'run' }).length, 2)
  assert.equal(journal.query({ ...actor, runId: 'run', rootId: 'root' }).length, 1)
  const before = await journal.snapshot()
  authorized = false
  assert.equal(journal.query(workspace).length, 1)
  await assert.rejects(journal.begin(op, payload))
  await assert.rejects(journal.begin({ ...op, batchIndex: 1 }, payload))
  assert.equal(await journal.snapshot(), before)
})

test('restored policy denies both collision probes and new requests without exposing stored state', async () => {
  const journal = new ReceiptJournal(allow)
  await journal.begin(op, payload)
  const restarted = await ReceiptJournal.restore(await journal.snapshot(), () => false)
  const before = await restarted.snapshot()
  assert.deepEqual(restarted.query({ workspaceId: 'ws' }), [])
  for (const operation of [op, { ...op, requestId: 'missing' }]) {
    for (const value of [payload, { ...payload, to: 'other' }]) {
      await assert.rejects(restarted.begin(operation, value), { message: 'unavailable' })
    }
  }
  assert.equal(await restarted.snapshot(), before)
})

test('a valid checksum cannot make a duplicate claim or an impossible sequence recoverable', async () => {
  const journal = new ReceiptJournal(allow)
  const { receipt } = await journal.begin(op, payload)
  const claim = [receipt.key, receipt.fingerprint]
  const accept = [receipt.key, durable]
  for (const entries of [
    [claim, claim], [accept], [claim, [receipt.key, { type: 'adopted' }]],
    [claim, accept, accept], [claim, accept, [receipt.key, failed]],
  ]) {
    const checksum = createHash('sha256').update(JSON.stringify(entries)).digest('hex')
    const frame = JSON.stringify({ version: 1, entries, checksum })
    await assert.rejects(ReceiptJournal.restore(frame, allow), /invalid-snapshot/)
  }
})

test('every truncated snapshot fails closed, including a partial final operation and a valid JSON splice', async () => {
  const journal = new ReceiptJournal(allow)
  const { receipt } = await journal.begin(op, payload)
  journal.transition(receipt, durable)
  const prefix = await journal.snapshot()
  await journal.begin({ ...op, requestId: 'tail-operation' }, payload)
  const data = await journal.snapshot()
  for (let cut = 0; cut < data.length; cut++) {
    await assert.rejects(ReceiptJournal.restore(data.slice(0, cut), allow))
  }
  for (const broken of [data + prefix, data.replaceAll('tail-operation', 'torn-operation'), data.replace('inbox-1', 'inbox-2')]) {
    assert.notEqual(broken, data)
    await assert.rejects(ReceiptJournal.restore(broken, allow))
  }
  assert.equal(await journal.snapshot(), data)
  assert.deepEqual((await ReceiptJournal.restore(data, allow)).query({ workspaceId: 'ws' }).map(r => r.state),
    ['accepted', 'unknown'])
})

test('the call captures its identity before yielding and checks current authority at admission', async () => {
  let authorized = true
  const journal = new ReceiptJournal(() => authorized)
  const mutable = { ...op }
  const attempt = journal.begin(mutable, payload)
  mutable.actorId = 'other'
  authorized = false
  await assert.rejects(attempt)
  authorized = true
  assert.deepEqual(journal.query({ workspaceId: 'ws' }), [])
  const retry = journal.begin(mutable, payload)
  mutable.actorId = 'A'
  const { receipt } = await retry
  assert.deepEqual(journal.query({ workspaceId: 'ws', actorId: 'other' }), [receipt])
  assert.throws(() => Object.assign(receipt, { state: 'accepted' }))
  assert.deepEqual(journal.query({ workspaceId: 'ws', actorId: 'A' }), [])
})

test('seeded retries, competing outcomes and restarts agree with an independent transition table', async () => {
  let seed = 0x51ed270b
  const pick = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor(seed / 2 ** 32 * n)
  }
  const events: ReceiptEvent[] = [lost, durable, failed, { type: 'opened' }, { type: 'adopted' }]
  const allowed: Record<ReceiptState, Partial<Record<ReceiptEvent['type'], ReceiptState>>> = {
    pending: { lost: 'unknown', durable: 'accepted', 'not-applied': 'failed' },
    unknown: { lost: 'unknown', durable: 'accepted', 'not-applied': 'failed' },
    accepted: { durable: 'accepted', opened: 'opened' },
    opened: { opened: 'opened', adopted: 'adopted' },
    adopted: { adopted: 'adopted' },
    failed: { 'not-applied': 'failed' },
  }
  let journal = new ReceiptJournal(allow)
  const states = new Map<number, ReceiptState>()
  const effects = new Set<number>()
  for (let step = 0; step < 600; step++) {
    if (pick(11) === 0) {
      journal = await restored(journal)
      for (const [id, state] of states) if (state === 'pending') states.set(id, 'unknown')
    }
    const id = pick(45)
    const key: Operation = { ...op, batchIndex: id, actorId: id % 2 ? 'B' : 'A' }
    const result = await journal.begin(key, payload)
    assert.equal(result.dispatch, !states.has(id), `step ${step}`)
    if (result.dispatch) {
      assert.equal(effects.has(id), false)
      effects.add(id)
      states.set(id, 'pending')
    }
    const state = states.get(id)!
    assert.equal(result.receipt.state, state)
    const event = events[pick(events.length)]
    const next = allowed[state][event.type]
    if (next) {
      const row = journal.transition(result.receipt, event)
      assert.equal(row.state, next)
      states.set(id, next)
    } else {
      assert.throws(() => journal.transition(result.receipt, event))
    }
    if (pick(5) === 0) await assert.rejects(journal.begin(key, { ...payload, to: 'other' }))
    const rows = journal.query({ workspaceId: 'ws' })
    assert.equal(rows.length, states.size)
    assert.deepEqual(rows.map(r => r.state), [...states.values()])
  }
  assert.equal(effects.size, 45)
})
