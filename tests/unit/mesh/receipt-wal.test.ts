import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { ReceiptWal, type WalIO } from '../../../src/mesh/receipt-wal.ts'
import type { Operation } from '../../../src/mesh/receipts.ts'

const allow = () => true
const scope = { workspaceId: '工作区🌱' }
const op = { ...scope, rootId: 'root', runId: 'run', actorId: 'A', requestId: 'r1', batchIndex: 0 }
const other = { ...op, requestId: 'r2' }
const payload = { op: 'send', to: 'B', text: 'private message' }
const accepted = { type: 'durable', effectId: 'm1' } as const

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(process.cwd(), '.receipt-wal-'))
  const path = join(directory, 'receipts.wal')
  const handles: ReceiptWal[] = []
  t.after(async () => {
    for (const wal of handles) await wal.close()
    await rm(directory, { recursive: true, force: true })
  })
  async function open(io: Partial<WalIO> = {}, policy: (current: Operation) => boolean = allow) {
    const wal = await ReceiptWal.open(path, policy, io)
    handles.push(wal)
    return wal
  }
  const wal = await ReceiptWal.create(path, allow)
  handles.push(wal)
  return { path, wal, open }
}

test('claims and confirmations extend the durable prefix, and retries never rewrite it', async t => {
  const { path, wal, open } = await fixture(t)
  const empty = await readFile(path)
  const first = await wal.begin(op, payload)
  assert.equal(first.dispatch, true)
  const pending = await readFile(path)
  const row = await wal.transition(first.receipt, accepted)
  const confirmed = await readFile(path)
  assert.deepEqual(pending.subarray(0, empty.length), empty)
  assert.deepEqual(confirmed.subarray(0, pending.length), pending)
  assert.equal(confirmed.includes(payload.text), false)
  assert.equal(confirmed.at(-1), 10)
  await wal.close()
  await assert.rejects(ReceiptWal.create(path, allow))
  const restarted = await open()
  assert.deepEqual(await restarted.begin(op, payload), { dispatch: false, receipt: row })
  await assert.rejects(restarted.begin(op, { ...payload, to: 'X' }), /operation-conflict/)
  assert.deepEqual(await restarted.transition(row, accepted), row)
  assert.deepEqual(await readFile(path), confirmed)
})

test('a crash after a durable claim and before confirmation cannot reissue a permit', async t => {
  const { path, wal, open } = await fixture(t)
  await wal.close()
  const moduleUrl = new URL('../../../src/mesh/receipt-wal.ts', import.meta.url)
  const writer = `
    import { ReceiptWal } from ${JSON.stringify(moduleUrl.href)}
    import { writeSync } from 'node:fs'
    const wal = await ReceiptWal.open(${JSON.stringify(path)}, () => true)
    const claim = await wal.begin(${JSON.stringify(op)}, ${JSON.stringify(payload)})
    if (claim.dispatch) writeSync(1, claim.receipt.key)
    process.exit(23)
  `
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', writer], { encoding: 'utf8', timeout: 15000 })
  assert.equal(child.status, 23, child.error?.message ?? child.stderr)
  const restarted = await open()
  const result = await restarted.begin(op, payload)
  assert.equal(result.receipt.key, child.stdout)
  assert.equal(result.dispatch, false)
  assert.equal(result.receipt.state, 'unknown')
  await restarted.transition(result.receipt, accepted)
  await restarted.close()
  const again = await open()
  assert.equal((await again.begin(op, payload)).receipt.state, 'accepted')
  assert.equal((await again.begin(op, payload)).dispatch, false)
})

test('duplicate evidence cannot flush a different recovered key or downgrade a confirmed key', async t => {
  const { path, wal, open } = await fixture(t)
  const first = await wal.begin(op, payload)
  const confirmed = await wal.transition(first.receipt, accepted)
  await wal.begin(other, payload)
  await wal.close()
  const prefix = await readFile(path)
  const restarted = await open({ async sync() { throw new Error('unexpected sync') } })
  assert.deepEqual(await restarted.transition(first.receipt, accepted), confirmed)
  assert.equal(restarted.status, 'ready')
  assert.deepEqual(await readFile(path), prefix)
  const [, unresolved] = await restarted.query(scope)
  assert.equal(unresolved.state, 'unknown')
  const second = { type: 'durable', effectId: 'm2' } as const
  assert.equal((await restarted.transition(unresolved, second)).state, 'unknown')
  assert.equal(restarted.status, 'write-unknown')
  assert.deepEqual((await restarted.query(scope)).map(row => row.state), ['accepted', 'unknown'])
  await restarted.close()
  const again = await open()
  assert.deepEqual((await again.query(scope)).map(row => row.state), ['accepted', 'accepted'])
  assert.equal((await again.begin(other, payload)).dispatch, false)
})

test('a torn confirmation retains the old accepted receipt and quarantines the uncertain tail', async t => {
  const { path, wal, open } = await fixture(t)
  await wal.transition((await wal.begin(op, payload)).receipt, accepted)
  const pending = await wal.begin(other, payload)
  const before = await readFile(path)
  await wal.transition(pending.receipt, { type: 'durable', effectId: 'm2' })
  await wal.close()
  const complete = await readFile(path)
  const emoji = complete.indexOf('🌱', before.length)
  assert.ok(emoji > before.length)
  for (let cut = before.length + 1; cut < complete.length; cut++) {
    const torn = complete.subarray(0, cut)
    await writeFile(path, torn)
    const broken = await open()
    assert.equal(broken.status, 'partial-tail')
    assert.deepEqual((await broken.query(scope)).map(r => r.state), ['accepted', 'unknown'])
    await assert.rejects(broken.begin(op, payload), /wal-unavailable/)
    await assert.rejects(broken.transition(pending.receipt, accepted), /wal-unavailable/)
    await broken.close()
    assert.deepEqual(await readFile(path), torn)
  }
})

test('no missing, empty or incomplete first record can be opened as a fresh journal', async t => {
  const { path, wal, open } = await fixture(t)
  await wal.close()
  await assert.rejects(ReceiptWal.open(path + '.missing', allow))
  for (const data of ['', '{', '{"version":1}', '\n']) {
    await writeFile(path, data)
    await assert.rejects(open())
    assert.equal(await readFile(path, 'utf8'), data)
  }
})

test('bad versions, checksum corruption, dropped and duplicated frames never fall back to a prior state', async t => {
  const { path, wal, open } = await fixture(t)
  const first = await wal.begin(op, payload)
  await wal.transition(first.receipt, accepted)
  await wal.begin(other, payload)
  await wal.close()
  const source = await readFile(path, 'utf8')
  const lines = source.trimEnd().split('\n')
  assert.equal(lines.length, 4)
  const [header, claim, confirmation, tail] = lines
  for (const broken of [
    source.replace('"version":1', '"version":2'), source.replace('"m1"', '"m9"'),
    source.replace(/"checksum":"[a-f0-9]/, '"checksum":"z'),
    [header, claim, tail, ''].join('\n'), [header, claim, confirmation, confirmation, tail, ''].join('\n'),
    [header, claim.slice(0, -3), confirmation, tail, ''].join('\n'), source + '{}\n',
  ]) {
    assert.notEqual(broken, source)
    await writeFile(path, broken)
    await assert.rejects(open(), /invalid-wal/)
    assert.equal(await readFile(path, 'utf8'), broken)
  }
})

test('recovery checks each cumulative checksum and rejects a correctly hashed impossible transition', async t => {
  const { path, wal, open } = await fixture(t)
  const claim = await wal.begin(op, payload)
  await wal.transition(claim.receipt, accepted)
  await wal.begin(other, payload)
  await wal.close()
  const [header, first, middle, last] = (await readFile(path, 'utf8')).trimEnd().split('\n')
  const entries = JSON.parse(first).entries
  const delta = JSON.parse(middle).entries
  const digest = (rows: unknown[]) => createHash('sha256').update(JSON.stringify(rows)).digest('hex')
  assert.equal(JSON.parse(middle).checksum, digest([...entries, ...delta]))
  const localOnly = JSON.stringify({ version: 1, entries: delta, checksum: digest(delta) })
  const illegal = [[claim.receipt.key, { type: 'adopted' }]]
  const impossible = JSON.stringify({ version: 1, entries: illegal, checksum: digest([...entries, ...illegal]) })
  for (const lines of [[header, first, localOnly, last], [header, first, impossible]]) {
    const bytes = lines.join('\n') + '\n'
    await writeFile(path, bytes)
    await assert.rejects(open(), /invalid-wal/)
    assert.equal(await readFile(path, 'utf8'), bytes)
  }
})

test('short writes must complete and fsync must return before a permit is visible', { timeout: 15000 }, async t => {
  const { wal, open } = await fixture(t)
  await wal.close()
  let unblock!: () => void
  let reached!: () => void
  const blocked = new Promise<void>(resolve => { unblock = resolve })
  const syncing = new Promise<void>(resolve => { reached = resolve })
  let writes = 0
  const writer = await open({
    async write(file, bytes, position) {
      writes++
      return (await file.write(bytes, 0, Math.min(17, bytes.length), position)).bytesWritten
    },
    async sync(file) { reached(); await blocked; await file.sync() },
  })
  let returned = false
  const claim = writer.begin(op, payload).then(result => { returned = true; return result })
  await syncing
  assert.equal(returned, false)
  unblock()
  assert.equal((await claim).dispatch, true)
  assert.ok(writes > 1)
  await writer.close()
  const restarted = await open()
  assert.equal((await restarted.begin(op, payload)).dispatch, false)
})

test('revocation during fsync withholds the permit, and the stored claim is never reissued', async t => {
  const { wal, open } = await fixture(t)
  await wal.close()
  let allowed = true
  const writer = await open({ async sync(file) { await file.sync(); allowed = false } }, () => allowed)
  await assert.rejects(writer.begin(op, payload), /unavailable/)
  assert.deepEqual(await writer.query(scope), [])
  allowed = true
  const same = await writer.begin(op, payload)
  assert.equal(same.dispatch, false)
  assert.equal(same.receipt.state, 'unknown')
  assert.deepEqual(await writer.query(scope), [same.receipt])
  await writer.close()
  const again = await open()
  const retry = await again.begin(op, payload)
  assert.equal(retry.dispatch, false)
  assert.equal(retry.receipt.state, 'unknown')
})

test('admission and post-sync authorization both see only the stable identity', async t => {
  const { wal, open } = await fixture(t)
  await wal.close()
  const seen: Operation[] = []
  const writer = await open({}, current => { seen.push(current); return true })
  const request = { ...op, generation: 'g1', callId: 'live-only' }
  const attempt = writer.begin(request, payload)
  request.actorId = 'B'
  assert.equal((await attempt).dispatch, true)
  assert.deepEqual(seen, [op, op])
})

test('a failed policy check after sync withholds the permit even if access later returns', async t => {
  const { wal, open } = await fixture(t)
  await wal.close()
  let failed = false
  const writer = await open({ async sync(file) { await file.sync(); failed = true } }, () => {
    if (failed) throw new Error('policy unavailable')
    return true
  })
  await assert.rejects(writer.begin(op, payload), /unavailable/)
  failed = false
  const retry = await writer.begin(op, payload)
  assert.equal(retry.dispatch, false)
  assert.equal(retry.receipt.state, 'unknown')
})

test('queued queries retain inherited actor filters', async t => {
  const { wal } = await fixture(t)
  const first = await wal.begin(op, payload)
  await wal.begin({ ...other, actorId: 'B' }, payload)
  class Filter {
    workspaceId = scope.workspaceId
    get actorId() { return op.actorId }
  }
  assert.deepEqual(await wal.query(new Filter()), [first.receipt])
})

test('queued lost evidence keeps a live ID supplied by a getter and rules out contradictory facts', async t => {
  const { wal, open } = await fixture(t)
  const first = await wal.begin(op, payload)
  class Lost {
    readonly type = 'lost'
    get effectId() { return 'live-1' }
  }
  const observed = await wal.transition(first.receipt, new Lost())
  assert.equal(observed.effectId, 'live-1')
  await wal.close()
  const restarted = await open()
  assert.deepEqual(await restarted.query(scope), [observed])
  await assert.rejects(restarted.transition(observed, { type: 'not-applied' }), /invalid-transition/)
  await assert.rejects(restarted.transition(observed, accepted), /invalid-transition/)
})

test('queuing a request cannot silently discard invalid payload fields', async t => {
  const { path, wal } = await fixture(t)
  const initial = await readFile(path)
  for (const value of [{ x: undefined }, new Date(0), new Array(1), { get x() { return 1 } }]) {
    await assert.rejects(wal.begin(op, value), /invalid-payload/)
  }
  assert.deepEqual(await readFile(path), initial)
})

test('zero progress and write errors yield unknown, never dispatch, and preserve earlier bytes', async t => {
  const { path, wal, open } = await fixture(t)
  await wal.transition((await wal.begin(op, payload)).receipt, accepted)
  await wal.close()
  const before = await readFile(path)
  for (const write of [async () => 0, async () => { throw new Error('private IO detail') }]) {
    const writer = await open({ write })
    const result = await writer.begin(other, payload)
    assert.equal(result.dispatch, false)
    assert.equal(result.receipt.state, 'unknown')
    assert.equal(writer.status, 'write-unknown')
    assert.deepEqual((await writer.query(scope)).map(r => r.state), ['accepted', 'unknown'])
    await assert.rejects(writer.begin(other, payload), /wal-unavailable/)
    await writer.close()
    assert.deepEqual(await readFile(path), before)
  }
})

test('a mid-write error leaves a readable committed prefix and never exposes tentative acceptance', async t => {
  const { path, wal, open } = await fixture(t)
  const pending = await wal.begin(op, payload)
  await wal.close()
  const before = await readFile(path)
  const writer = await open({
    async write(file, bytes, position) {
      await file.write(bytes, 0, 13, position)
      throw new Error('no space')
    },
  })
  const retry = await writer.begin(op, payload)
  assert.equal(retry.receipt.key, pending.receipt.key)
  const outcome = await writer.transition(retry.receipt, accepted)
  assert.equal(outcome.state, 'unknown')
  assert.equal((await writer.query(scope))[0].state, 'unknown')
  await writer.close()
  assert.deepEqual((await readFile(path)).subarray(0, before.length), before)
  const recovered = await open()
  assert.equal(recovered.status, 'partial-tail')
  assert.equal((await recovered.query(scope))[0].state, 'unknown')
})

test('a lost fsync acknowledgement never authorizes a send or leaks an unconfirmed state', async t => {
  const { wal, open } = await fixture(t)
  await wal.close()
  const fault = { async sync() { throw new Error('flush interrupted') } }
  const writer = await open(fault)
  const uncertain = await writer.begin(op, payload)
  assert.equal(uncertain.dispatch, false)
  assert.equal(uncertain.receipt.state, 'unknown')
  await writer.close()
  const second = await open(fault)
  const replay = await second.begin(op, payload)
  assert.equal(replay.dispatch, false)
  const observed = await second.transition(replay.receipt, accepted)
  assert.equal(observed.state, 'unknown')
  assert.equal((await second.query(scope))[0].state, 'unknown')
  await second.close()
  const recovered = await open()
  const confirmed = await recovered.begin(op, payload)
  assert.equal(confirmed.dispatch, false)
  assert.equal(confirmed.receipt.state, 'accepted')
})

for (const type of ['opened', 'adopted'] as const) {
  test(`uncertain ${type} hides prior confirmation until verified recovery`, async t => {
    const { path, wal, open } = await fixture(t)
    const row = await wal.transition((await wal.begin(op, payload)).receipt, accepted)
    const prior = type === 'opened' ? row : await wal.transition(row, { type: 'opened' })
    await wal.close()
    const prefix = await readFile(path)
    for (const failure of ['zero', 'torn', 'sync']) {
      await writeFile(path, prefix)
      const writer = await open({
        async write(file, bytes, position) {
          if (failure === 'zero') return 0
          if (failure === 'torn') {
            await file.write(bytes, 0, 13, position)
            throw new Error('interrupted write')
          }
          return (await file.write(bytes, 0, bytes.length, position)).bytesWritten
        },
        async sync() { throw new Error('interrupted flush') },
      })
      const result = await writer.transition(prior, { type })
      assert.equal(writer.status, 'write-unknown')
      assert.equal(result.state, 'unknown')
      assert.deepEqual(await writer.query(scope), [result])
      const bytes = await readFile(path)
      assert.deepEqual(bytes.subarray(0, prefix.length), prefix)
      await assert.rejects(writer.transition(prior, { type }), /wal-unavailable/)
      await assert.rejects(writer.begin(other, payload), /wal-unavailable/)
      await writer.close()

      const recovered = await open()
      assert.equal(recovered.status, failure === 'torn' ? 'partial-tail' : 'ready')
      const [current] = await recovered.query(scope)
      assert.deepEqual(current, failure === 'sync' ? { ...prior, state: type } : prior)
      if (failure === 'torn') {
        await assert.rejects(recovered.begin(other, payload), /wal-unavailable/)
        await assert.rejects(recovered.transition(prior, { type }), /wal-unavailable/)
      } else {
        assert.deepEqual(await recovered.begin(op, payload), { dispatch: false, receipt: current })
      }
      await recovered.close()
      assert.deepEqual(await readFile(path), bytes)
    }
  })
}

test('a failed flush fences already queued writes and close drains only admitted work', async t => {
  const { wal, open } = await fixture(t)
  await wal.close()
  const writer = await open({ async sync() { throw new Error('flush failed') } })
  const claim = writer.begin(op, payload)
  const blocked = assert.rejects(writer.begin(other, payload), /wal-unavailable/)
  const query = writer.query(scope)
  const closing = writer.close()
  assert.equal(writer.close(), closing)
  await assert.rejects(writer.query(scope), /wal-unavailable/)
  const result = await claim
  assert.equal(result.dispatch, false)
  assert.equal(result.receipt.state, 'unknown')
  await blocked
  assert.deepEqual(await query, [result.receipt])
  await closing
  assert.equal(writer.status, 'closed')
  const again = await open()
  assert.deepEqual(await again.query(scope), [result.receipt])
  assert.equal((await again.begin(op, payload)).dispatch, false)
})

test('concurrent opens cannot claim a newly created file before its header is ready', async t => {
  const { path } = await fixture(t)
  const fresh = path + '.new'
  const creation = ReceiptWal.create(fresh, allow)
  const attempts = Array.from({ length: 8 }, () => ReceiptWal.open(fresh, allow))
  const results = await Promise.allSettled([creation, ...attempts])
  for (const result of results) if (result.status === 'fulfilled') await result.value.close()
  assert.equal(results[0].status, 'fulfilled')
  for (const result of results.slice(1)) {
    assert.equal(result.status, 'rejected')
    assert.equal(result.reason.message, 'wal-busy')
  }
  const ready = await ReceiptWal.open(fresh, allow)
  await ready.close()
})

test('a close error after the descriptor was released does not strand the writer lease', async t => {
  const { path } = await fixture(t)
  const fresh = path + '.close'
  const writer = await ReceiptWal.create(fresh, allow, {
    async sync(file) {
      await file.sync()
      const close = file.close.bind(file)
      t.mock.method(file, 'close', async () => {
        await close()
        throw new Error('close acknowledgement lost')
      })
    },
  })
  await assert.rejects(writer.close(), /close acknowledgement lost/)
  await assert.rejects(writer.begin(op, payload), /wal-unavailable/)
  const again = await ReceiptWal.open(fresh, allow)
  await again.close()
})

test('one writer, concurrent claims, immediate input capture, and reauthorization after restart', async t => {
  const { path, wal, open } = await fixture(t)
  await assert.rejects(open(), /wal-busy/)
  const original = structuredClone(payload)
  const promises = Array.from({ length: 24 }, () => wal.begin(op, original))
  original.text = 'changed'
  const attempts = await Promise.all(promises)
  assert.equal(attempts.filter(r => r.dispatch).length, 1)
  const row = attempts[0].receipt
  await Promise.all([wal.transition(row, accepted), wal.begin(other, payload)])
  await wal.close()
  await assert.rejects(wal.begin(other, payload), /wal-unavailable/)
  const bytes = await readFile(path)
  const denied = await open({}, () => false)
  assert.deepEqual(await denied.query(scope), [])
  await assert.rejects(denied.begin(op, payload), /unavailable/)
  await assert.rejects(denied.begin(op, { ...payload, to: 'C' }), { message: 'unavailable' })
  await assert.rejects(denied.begin({ ...op, requestId: 'new' }, payload), { message: 'unavailable' })
  await denied.close()
  assert.deepEqual(await readFile(path), bytes)
  const restarted = await open()
  assert.deepEqual((await restarted.query(scope)).map(r => r.state), ['accepted', 'unknown'])
  assert.equal((await restarted.begin(op, payload)).dispatch, false)
})
