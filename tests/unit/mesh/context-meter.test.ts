import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { inspect, isDeepStrictEqual } from 'node:util'

// Red baseline only. Replace this function with the context-meter.ts import at green.
// Count every captured row, trust every read and assume any send to d delivers.
function meterContext(input: unknown) {
  const { run, events, route } = input as Trace
  function sum(rows: Row[]) {
    const of = (kind: string) => rows.filter(e => e.kind === kind)
    const bytes = (kind?: string) => (kind ? of(kind) : rows).reduce((n, e) => n + (e.text ?? e.meta ?? '').length, 0)
    return {
      contextBytes: bytes(), schemaBytes: bytes('schema'), promptBytes: bytes('prompt'),
      messageBytes: bytes('message'), pointerBytes: bytes('pointer'), readBytes: bytes('read'),
      reads: of('read').length, repeatReads: 0, repeatReadBytes: 0, copies: 0, copyBytes: 0,
      hops: of('send').length, toolCalls: of('call').length, waits: of('wait').length,
      waitMs: of('wait').reduce((n, e) => n + (e.ms ?? 0), 0),
      firstBytes: of('firstByte').length, firstByteMs: of('firstByte')[0]?.ms ?? null,
    }
  }
  const group = (key: 'actor' | 'op') => Object.fromEntries(
    [...new Set(events.map(e => e[key]))].map(id => [id, sum(events.filter(e => e[key] === id))]))
  const hit = events.filter(e => e.kind === 'send').findIndex(e => e.to === String(route?.d))
  return {
    run, total: sum(events), byActor: group('actor'), byOp: group('op'), byActorOp: {},
    readSeqs: events.filter(e => e.kind === 'read').map(e => e.seq),
    firstArrival: hit < 0 ? null : hit + 1,
  }
}

type Row = {
  seq: number, actor: string, op: string, kind: string, text?: string, ref?: string,
  granted?: boolean, copy?: boolean, to?: string, ms?: number, meta?: string,
}
type Trace = { run: string, count: number, events: Row[], route?: { d: number, direct: boolean } }

function fixture(name: string): Trace {
  return JSON.parse(readFileSync(new URL('../../fixtures/mesh/context-' + name + '.json', import.meta.url), 'utf8'))
}

function trace(...rows: (Partial<Row> & { kind: string })[]): Trace {
  const events = rows.map((e, i) => ({ seq: i + 1, actor: 'A', op: 'open', ...e }))
  return { run: 'probe', count: events.length, events }
}

const read = { kind: 'read', ref: 'm@1:0-3', granted: true, text: '蓝' }

test('the model sees UTF-8 payloads, including each actual read, once per exposure', () => {
  const report = meterContext(fixture('reads'))
  assert.equal(report.run, 'reads')
  assert.deepEqual(report.total, {
    contextBytes: 19, schemaBytes: 2, promptBytes: 7, messageBytes: 0, pointerBytes: 4, readBytes: 6,
    reads: 2, repeatReads: 1, repeatReadBytes: 3, copies: 0, copyBytes: 0, hops: 0, toolCalls: 2,
    waits: 0, waitMs: 0, firstBytes: 0, firstByteMs: null,
  })
  assert.deepEqual(report.readSeqs, [5, 7])
  assert.equal(report.byOp.start.contextBytes, 9)
})

test('a copied segment is a subset of message bytes, one unicast can expose multiple segments', () => {
  const report = meterContext(fixture('relay'))
  assert.partialDeepStrictEqual(report, {
    run: 'relay',
    total: {
      contextBytes: 14, readBytes: 3, messageBytes: 7, copies: 1, copyBytes: 3, pointerBytes: 4, repeatReads: 0,
      hops: 1, toolCalls: 2, waits: 1, waitMs: 11, firstBytes: 2, firstByteMs: 17,
    },
    byActor: {
      A: { contextBytes: 3, hops: 1, toolCalls: 1, firstByteMs: 26 },
      B: { contextBytes: 11, hops: 0, toolCalls: 1, waitMs: 11, firstByteMs: 17 },
    },
    byOp: {
      send: { contextBytes: 0, hops: 1, toolCalls: 1 },
      inbox: { contextBytes: 11, copies: 1, copyBytes: 3, pointerBytes: 4 },
      wait: { contextBytes: 0, waits: 1, waitMs: 11, toolCalls: 1 },
      answer: { firstBytes: 2, firstByteMs: 17 },
    },
  })
})

test('first byte uses the earliest run-relative timestamp even with reversed collection order', () => {
  const report = meterContext(fixture('relay'))
  assert.equal(report.total.firstByteMs, 17)
  assert.equal(report.byOp.answer.firstByteMs, 17)
})

test('recapturing a sequence is idempotent', () => {
  const original = trace(read, { kind: 'call' })
  const again = { ...original, events: [...original.events, ...structuredClone(original.events)] }
  assert.deepEqual(meterContext(again), meterContext(original))
})

test('identical content shown again with a new sequence is charged again', () => {
  const parts = [
    { kind: 'schema', text: '{}' }, { kind: 'prompt', text: 'go' },
    { kind: 'message', text: 'yes', copy: true }, { kind: 'pointer', text: '@1' },
  ]
  assert.partialDeepStrictEqual(meterContext(trace(...parts, ...parts)).total, {
    contextBytes: 18, schemaBytes: 4, promptBytes: 4, messageBytes: 6, pointerBytes: 4,
    copies: 2, copyBytes: 6, reads: 0, hops: 0,
  })
})

test('actor and operation jointly identify a bucket, including shared operation names', () => {
  const report = meterContext(trace(read, { ...read, actor: 'B' }, read, { kind: 'call', op: 'look' }))
  assert.partialDeepStrictEqual(report.byActorOp, {
    A: { open: { reads: 2, readBytes: 6, repeatReadBytes: 3, toolCalls: 0 }, look: { toolCalls: 1 } },
    B: { open: { reads: 1, readBytes: 3, repeatReadBytes: 0 } },
  })
})

test('a repeat is scoped to run, reader and immutable version/range, across operations', () => {
  const input = trace(read, { ...read, actor: 'B' }, { ...read, ref: 'm@2:0-3' },
    { ...read, ref: 'm@1:3-6' }, { ...read, op: 'retry' })
  const report = meterContext(input)
  assert.deepEqual(report.readSeqs, [1, 2, 3, 4, 5])
  assert.partialDeepStrictEqual(report, {
    total: { reads: 5, repeatReads: 1, readBytes: 15, repeatReadBytes: 3 },
    byActor: { A: { repeatReads: 1 }, B: { repeatReads: 0 } },
    byOp: { open: { repeatReads: 0 }, retry: { repeatReads: 1, repeatReadBytes: 3 } },
  })
  assert.equal(meterContext({ ...trace(read), run: 'other' }).total.repeatReads, 0)
})

test('host and local metadata cannot affect model counts or appear in the report', () => {
  const hidden = (meta: string) => meterContext(trace({ kind: 'host', meta }, { kind: 'local', meta }))
  assert.deepEqual(hidden('x'), hidden('opaque-only'))
  assert.equal(hidden('x').total.contextBytes, 0)
  assert.doesNotMatch(JSON.stringify(hidden('opaque-only')), /opaque-only/)
})

test('denial transfers no content, including when followed by a grant for the same address', () => {
  const result = meterContext(trace({ kind: 'read', ref: read.ref, granted: false }, read))
  assert.deepEqual(result.readSeqs, [2])
  assert.partialDeepStrictEqual(result.total, { reads: 1, repeatReads: 0, readBytes: 3, contextBytes: 3 })
})

const secret = 'DENIED-PROBE'
for (const event of [
  { ...read, granted: false, text: secret }, { kind: 'pointer', text: '@甲', body: secret },
  { kind: 'call', text: secret }, { kind: 'send', to: 'B', body: secret },
  { kind: 'wait', ms: 1, extra: secret }, { kind: 'firstByte', ms: 0, text: secret },
  { kind: 'local', meta: 'ok', text: secret }, { kind: 'host', meta: 'ok', body: secret },
]) {
  test('reject extra payload on ' + event.kind + ' without echoing it', () => {
    assert.throws(() => meterContext(trace(event)), e => e instanceof Error && !inspect(e).includes(secret))
  })
}

const complete = trace(read, { kind: 'call' }, read)
const [a, b, c] = complete.events
for (const [reason, input] of Object.entries({
  gap: { ...complete, events: [a, c, c] },
  truncation: { ...complete, events: [a, b] },
  conflict: { ...complete, events: [a, b, c, { ...a, text: 'x' }] },
  missingCount: { run: complete.run, events: complete.events },
  missingRun: { count: complete.count, events: complete.events },
})) {
  test('reject incomplete or ambiguous trace: ' + reason, () => assert.throws(() => meterContext(input)))
}

for (const event of [
  { kind: 'future' }, { kind: 'prompt' }, { kind: 'message', text: 'missing copy flag' },
  { kind: 'read', ref: 'b', granted: true }, { kind: 'read', ref: 'b', text: '0' },
  { kind: 'read', granted: true, text: '0' }, { kind: 'send' }, { kind: 'wait', ms: -1 },
  { kind: 'firstByte' }, { ...read, actor: '' }, { ...read, op: '' },
]) {
  test('reject malformed event ' + JSON.stringify(event), () => assert.throws(() => meterContext(trace(event))))
}

// Information.collect: addresses are public. Only successful transfers named by the
// meter feed the decoder, which substitutes false for a missing bit.
function collect(bits: string, mask = -1) {
  const refs = Array.from({ length: bits.length }, (_, i) => '@' + i)
  const input = trace(...refs.flatMap((ref, i) => [
    { kind: 'pointer', text: ref },
    i === mask ? { kind: 'read', ref, granted: false } : { kind: 'read', ref, granted: true, text: bits[i] },
  ]))
  const { readSeqs, total } = meterContext(input)
  const transfers = readSeqs.map(seq => input.events[seq - 1])
  const known = new Map(transfers.map(e => [e.ref, e.text]))
  const answer = refs.map(ref => known.get(ref) ?? '0').join('')
  return { answer, total, addresses: transfers.map(e => e.ref), refs, input }
}

test('all k-bit vectors are reconstructed with exactly k distinct single-bit transfers', () => {
  for (let k = 1; k <= 5; k++) {
    for (let n = 0; n < 2 ** k; n++) {
      const bits = n.toString(2).padStart(k, '0')
      const { answer, addresses, refs, total } = collect(bits)
      assert.equal(answer, bits)
      assert.deepEqual(addresses, refs)
      assert.partialDeepStrictEqual(total, { reads: k, readBytes: k, repeatReads: 0, pointerBytes: 2 * k })
    }
  }
})

test('masking any one address makes each flipped pair indistinguishable and loses half the answers', () => {
  let miscounted = 0
  for (let k = 1; k <= 5; k++) {
    for (let mask = 0; mask < k; mask++) {
      let correct = 0
      for (let n = 0; n < 2 ** k; n++) {
        const bits = n.toString(2).padStart(k, '0')
        const flipped = (n ^ (1 << (k - mask - 1))).toString(2).padStart(k, '0')
        const result = collect(bits, mask)
        assert.deepEqual(result, collect(flipped, mask))
        const allowed = result.refs.filter((_, i) => i !== mask)
        if (result.total.reads !== k - 1 || !isDeepStrictEqual(result.addresses, allowed)) miscounted++
        if (result.answer === bits) correct++
      }
      assert.equal(correct, 2 ** (k - 1))
    }
  }
  assert.equal(miscounted, 0, 'masked worlds with an incorrect count or address list')
})

test('a batch and a short-circuit OR fall outside the k single-bit vector bound', () => {
  const batch = meterContext(trace({ kind: 'call' }, { ...read, ref: 'pair', text: '11' }))
  assert.partialDeepStrictEqual(batch.total, { reads: 1, readBytes: 2, toolCalls: 1 })
  for (const bits of ['00', '01', '10', '11']) {
    const result = collect(bits[0] === '1' ? bits[0] : bits)
    assert.equal(result.answer.includes('1'), bits.includes('1'))
    assert.equal(result.total.reads, bits[0] === '1' ? 1 : 2)
  }
})

// Routing.Knows in chronological order. Only 0 starts informed. The optional
// directed edge 0 → d supplements the bidirectional line 0..d.
type Edge = [number, number]
function route(d: number, direct: boolean, edges: Edge[]) {
  const input = trace(...edges.map(([a, b]) => ({ kind: 'send', op: 'send', actor: String(a), to: String(b) })))
  return { ...input, route: { d, direct } }
}

test('the relay attains d and the authorized shortcut attains one', () => {
  for (let d = 2; d <= 5; d++) {
    const path = Array.from({ length: d }, (_, i): Edge => [i, i + 1])
    assert.partialDeepStrictEqual(meterContext(route(d, false, path)), { firstArrival: d, total: { hops: d } })
    assert.partialDeepStrictEqual(meterContext(route(d, true, [[0, d]])), { firstArrival: 1, total: { hops: 1 } })
  }
})

test('with direct access revoked, no shorter unicast history reaches d, including illegal shortcuts', () => {
  let premature = 0
  for (let d = 2; d <= 4; d++) {
    function check(edges: Edge[]) {
      const result = meterContext(route(d, false, edges))
      if (result.firstArrival !== null) premature++
      assert.equal(result.total.hops, edges.length)
      if (edges.length === d - 1) return
      for (let a = 0; a <= d; a++) {
        for (let b = 0; b <= d; b++) if (a !== b) check([...edges, [a, b]])
      }
    }
    check([])
  }
  assert.equal(premature, 0, 'histories reporting delivery in fewer than d sends')
})

test('a revoked direct send costs one and cannot replace the relay', () => {
  const result = meterContext(route(2, false, [[0, 2], [0, 1], [1, 2]]))
  assert.equal(result.total.hops, 3)
  assert.equal(result.firstArrival, 3)
})

test('an uninformed sender cannot deliver retroactively when it learns the fact later', () => {
  const result = meterContext(route(2, true, [[1, 2], [0, 1]]))
  assert.equal(result.firstArrival, null)
  assert.equal(result.total.hops, 2)
})

test('unrelated sends and retries cost hops, the prefix stops at first delivery before the acknowledgment', () => {
  const input = route(3, false, [[2, 1], [0, 1], [0, 1], [1, 2], [2, 3], [3, 2]])
  input.events[2].op = 'retry'
  input.events[5].op = 'ack'
  input.events.unshift({ seq: 1, actor: '0', op: 'address', kind: 'call' })
  input.events.forEach((event, i) => { event.seq = i + 1 })
  input.count++
  assert.partialDeepStrictEqual(meterContext(input), {
    firstArrival: 5, total: { hops: 6, toolCalls: 1 },
    byOp: { address: { toolCalls: 1, hops: 0 }, send: { hops: 4 }, retry: { hops: 1 }, ack: { hops: 1 } },
  })
})

for (const event of [
  { kind: 'send', actor: '0', to: ['1', '2'] },
  { ...read, actor: '2' },
  { kind: 'message', actor: '2', copy: false, text: '1' },
]) {
  test('routing probes reject bypass via ' + event.kind, () => {
    const input = route(2, false, [[0, 1]])
    const events = [{ seq: 1, op: event.kind, ...event }]
    assert.throws(() => meterContext({ ...input, events }))
  })
}
