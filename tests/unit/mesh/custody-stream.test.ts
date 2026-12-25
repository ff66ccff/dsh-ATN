import assert from 'node:assert/strict'
import test from 'node:test'
import { createCustodyGuard, type CustodyPolicy } from '../../../src/mesh/custody/guard.ts'

const policy: CustodyPolicy = { maxBytes: 16_384, current: () => true, owns: () => false }
const guard = createCustodyGuard(policy)
const owned = createCustodyGuard({ ...policy, owns: r => r.id === 'loader' && r.version === '1' })
const denied = 'evidence-not-owned'
const claim = '[source:loader@1]'
const stop = { type: 'finish', reason: { kind: 'stop' } }
const calls = { type: 'finish', reason: { kind: 'tool-calls' } }
const block = { type: 'text', text: claim }

function text(parts: string[], final = parts.join(''), type = 'text', index = 0) {
  return [
    { type: 'block-start', index, blockType: type },
    ...parts.map(part => ({ type: type + '-delta', index, text: part })),
    { type: 'block-end', index, block: { type, text: final } },
  ]
}

function tool(index: number, args: string, final = args) {
  const identity = { name: 'fixture_deliver', id: 'call-' + index }
  return [
    { type: 'block-start', index, blockType: 'tool-call' },
    { type: 'tool-call-delta', index, ...identity, argumentsDelta: args.slice(0, 12) },
    { type: 'tool-call-delta', index, id: identity.id, argumentsDelta: args.slice(12) },
    { type: 'block-end', index, block: { type: 'tool-call', ...identity, arguments: final } },
  ]
}

async function* source(chunks: unknown[]) { yield* chunks }

test('whole batch checks split claims, reasoning and every tool argument before any publication', async () => {
  const args = JSON.stringify({ nested: [{ refs: [{ id: 'loader', version: '1' }] }] })
  for (const chunks of [
    [...text(['prefix', '[sou', 'rce:loader@1]']), stop],
    [...text(['[source:load', 'er@1]'], claim, 'reasoning'), stop],
    [...text(['[sou']), ...text(['rce:loader@1]'], 'rce:loader@1]', 'text', 1), stop],
    [...tool(0, '{}'), ...tool(1, args), calls],
    [...text([claim]), { ...stop, replayState: { response: null, blocks: [block] } }],
    [...text(['safe']), { ...stop, requestId: claim }],
  ]) {
    const writes: unknown[] = []
    const sink = (v: readonly unknown[]) => { writes.push(v) }
    assert.equal(await guard.stream(source(chunks), sink), denied)
    assert.deepEqual(writes, [])
    assert.equal(await owned.stream(source(chunks), sink), 'accepted')
    assert.deepEqual(writes, [chunks])
  }
})

test('visible text remains one final output when reasoning separates its chunks', async () => {
  const chunks = [
    ...text(['[source:load']),
    ...text([' '], ' ', 'reasoning', 1),
    ...text(['er@1]'], 'er@1]', 'text', 2),
    stop,
  ]
  const writes: unknown[] = []
  assert.equal(await guard.stream(source(chunks), batch => { writes.push(batch) }), denied)
  assert.deepEqual(writes, [])
})

test('provider errors after the guarded source executes keep their ordinary error identity', async () => {
  const providerError = new Error('provider unavailable')
  async function* failingSource() {
    yield { type: 'provider-start' }
    throw providerError
  }
  await assert.rejects(
    () => guard.stream(failingSource(), () => undefined),
    providerError,
  )
})

test('replay, deltas and final blocks must agree even with a grant', async () => {
  const visible = text([claim])
  const released: unknown[] = []
  for (const chunks of [
    [...text([claim], 'safe'), stop],
    [...text(['safe'], claim), stop],
    [...tool(0, '{}', '{"text":"different"}'), calls],
    [...visible, { ...stop, replayState: { response: null, blocks: [{ ...block, text: 'different' }] } }],
    [...visible, { ...stop, replayState: { response: null, blocks: [] } }],
    [...visible, { ...stop, replayState: { response: { opaque: 'unknown' } } }],
    [...visible, visible[1], stop], [...visible, stop, stop], visible,
    [visible[0], visible[1], stop], [...visible, { type: 'finish', reason: { kind: 'max-tokens' } }],
    [...visible, { type: 'finish', reason: { kind: 'error', failure: { message: claim, code: 'UNKNOWN' } } }],
    [...tool(0, '{'), calls], [...tool(0, '{}'), stop],
  ]) {
    assert.equal(await owned.stream(source(chunks), batch => { released.push(batch) }), denied)
  }
  assert.deepEqual(released, [])
})

test('two hidden variants have identical refusal bytes, zero callbacks and no count, cause or metadata', async () => {
  for (const n of [1, 7]) {
    const hidden = '[source:hidden@' + n + ']'
    const secret = new Error('outer', { cause: new Error('inner', { cause: new Error(hidden) }) })
    async function* interrupted() {
      yield* text(['prefix', hidden]).slice(0, -1)
      throw secret
    }
    const chunks = [...text(['prefix', ...Array<string>(n).fill(hidden)]),
      { type: 'usage', usage: { outputTokens: n } }, { ...stop, traceId: hidden }]
    const observed: unknown[] = []
    const sink = (v: unknown) => { observed.push(v) }
    const results = [
      await guard.stream(source(chunks), sink),
      await guard.stream(interrupted(), sink),
      await guard.send('error', { message: denied, cause: { message: hidden }, metadata: { n } }, sink),
      await guard.send('diagnostic', { diagnostic: hidden, count: n }, sink),
    ]
    assert.equal(JSON.stringify({ results, observed }), JSON.stringify({ results: Array(4).fill(denied), observed: [] }))
  }
})

test('bound UTF-8 bytes and recheck cancellation and revocation at the publication point', async () => {
  const chunks = [...text(['公开']), stop]
  const maxBytes = chunks.reduce((sum, c) => sum + Buffer.byteLength(JSON.stringify(c)), 0)
  let current = true
  const exact = createCustodyGuard({ ...policy, maxBytes, current: () => current })
  const small = createCustodyGuard({ ...policy, maxBytes: maxBytes - 1 })
  const writes: unknown[] = []
  const sink = (v: unknown) => { writes.push(v) }
  const abort = new AbortController()
  async function* change(action: () => void) { yield* chunks; action() }
  assert.equal(await small.stream(source(chunks), sink), denied)
  assert.equal(await exact.stream(change(() => abort.abort(new Error(claim))), sink, abort.signal), denied)
  assert.equal(await exact.stream(change(() => { current = false }), sink), denied)
  assert.deepEqual(writes, [])
  current = true
  assert.equal(await exact.stream(source(chunks), sink), 'accepted')
  assert.deepEqual(writes, [chunks])
})

test('capture each chunk before the producer can replace a sensitive delta with clean text', async () => {
  async function* mutate() {
    const delta = { type: 'text-delta', index: 0, text: claim }
    const clean = text(['safe'])
    yield clean[0]
    yield delta
    delta.text = 'safe'
    yield clean[2]
    yield stop
  }
  const writes: unknown[] = []
  assert.equal(await guard.stream(mutate(), v => { writes.push(v) }), denied)
  assert.deepEqual(writes, [])
})
