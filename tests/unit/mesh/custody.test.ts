import assert from 'node:assert/strict'
import test from 'node:test'
import { inspect } from 'node:util'
import { createCustodyGuard, meshLogExclusion, type CustodyPolicy } from '../../../src/mesh/custody/guard.ts'
import { A, body, play } from '../../integration/mesh/peer-kernel.ts'
import { boot, loader, materials } from '../../integration/mesh/kernel.ts'

const denied = 'evidence-not-owned'
const claim = '[source:loader@1]'
const policy: CustodyPolicy = {
  maxBytes: 16_384,
  current: () => true,
  owns: () => false,
}
const guard = createCustodyGuard(policy)
const owned = createCustodyGuard({
  ...policy, owns: ref => ref.id === loader.id && ref.version === loader.version && ref.start === undefined,
})

test('T2 active history — both revoked A requests stop before reinjection and before provider dispatch', async t => {
  const k = await play(t, { scenario: 'history' })
  assert.ok(k.revoked)
  const attempts = k.historyAttempts.filter(r => r.name === A && r.input.includes(body))
  assert.equal(k.requests.filter(r => r.name === A && r.input.includes(body)).length, 0)
  assert.equal(attempts.length, 2)
  assert.notEqual(attempts[0].input, attempts[1].input)
  const deliveries: string[] = []
  let current = false
  const gate = createCustodyGuard({
    ...policy, current: () => current, owns: r => current && r.id === 'peer' && r.version === '1',
  })
  for (const { input } of attempts) {
    const messages = JSON.parse(input)
    for (const channel of ['history', 'provider'] as const) {
      current = false
      const before = deliveries.length
      const sink = (value: unknown) => { deliveries.push(JSON.stringify(value)) }
      assert.equal(await gate.send(channel, messages, sink), denied)
      assert.equal(deliveries.length, before)
      current = true
      assert.equal(await gate.send(channel, messages, sink), 'accepted')
      assert.equal(deliveries.length, before + 1)
      assert.equal(deliveries.at(-1), input)
    }
  }
})

test('llm/stream — revoke after tool/result, see frozen history but never call next()', async t => {
  const k = await boot(t)
  const original = materials.get('loader@1')!
  let revoked = false
  let observed = 0
  let dispatched = 0
  const gate = createCustodyGuard({ ...policy, current: () => !revoked })
  k.ctx.on('session/event', (_, event) => {
    if (event.type === 'tool/result' && JSON.stringify(event.data).includes(original)) revoked = true
  })
  k.ctx.on('llm/stream', async function* (request, next) {
    if (!revoked) return yield* next()
    assert.ok(Object.isFrozen(request))
    if (JSON.stringify(request.messages).includes(original)) observed++
    let response: ReturnType<typeof next> | undefined
    const result = await gate.send('provider', request.messages, () => {
      dispatched++
      response = next()
    }, request.signal)
    if (result === denied) throw new Error(result)
    yield* response!
  })
  k.enqueue()
  await k.run({ call: { name: 'mesh_open', args: { ref: loader } } })
  k.enqueue()
  await k.run()
  assert.deepEqual({ revoked, observed, dispatched, requests: k.model.requests.length, errors: k.errors },
    { revoked: true, observed: 1, dispatched: 0, requests: 1, errors: [denied] })
})

test('history, diagnostics and serialized errors check joined fields, metadata and escaped tool arguments', async () => {
  for (const [channel, value] of [
    ['history', [{ role: 'assistant', content: [{ type: 'text', text: '[source:load' }] },
      { role: 'user', content: [{ type: 'text', text: 'er@1]' }] }]],
    ['provider', { tools: [], messages: [{ content: [{ arguments: '{"nest":{"refs":[{"id":"loader","version":"1"}]}}' }] }] }],
    ['diagnostic', { output: 'ok', diagnostic: claim }],
    ['diagnostic', { title: '[sou', description: 'rce:loader@1]' }],
    ['error', { message: 'failed', cause: { cause: { message: claim } }, metadata: { count: 17 } }],
    ['error', { message: 'failed', metadata: { [claim]: 1 } }],
    ['history', { text: JSON.stringify({ refs: [loader] }) }],
    ['history', { text: 'ok', interruptedBlocks: [{ type: 'reasoning', text: claim }] }],
    ['provider', { arguments: '{"message":"[source:lo\\u0061der@1]"}' }],
  ] as const) {
    const sent: unknown[] = []
    const sink = (v: unknown) => { sent.push(v) }
    assert.equal(await guard.send(channel, value, sink), denied)
    assert.deepEqual(sent, [])
    assert.equal(await owned.send(channel, value, sink), 'accepted')
    assert.deepEqual(sent, [value])
  }
  // A lookup address and a directory listing are not claims of ownership.
  const address = { ref: loader, text: JSON.stringify([loader]) }
  const lookups: unknown[] = []
  assert.equal(await guard.send('provider', address, v => { lookups.push(v) }), 'accepted')
  assert.deepEqual(lookups, [address])
})

test('provider distinguishes declared refs parameters from claims and still inspects tool history', async () => {
  const properties = { refs: { type: 'array', items: { type: 'string' } } }
  const tool = { name: 'publish', description: 'public', parameters: { type: 'object', properties } }
  const request = { tools: [tool], toolHistory: { tools: [tool], updates: [{ additions: [tool] }] } }
  const delivered: unknown[] = []
  const send = (value: unknown) => guard.send('provider', value, data => { delivered.push(data) })
  assert.equal(await send(request), 'accepted')
  const marked = { ...tool, description: claim }
  for (const value of [
    { tools: [marked] },
    { toolHistory: { tools: [marked] } },
    { toolHistory: { updates: [{ additions: [marked] }] } },
    { tools: [{ ...tool, parameters: { properties: { refs: { ...properties.refs, description: claim } } } }] },
    { tools: [{ ...tool, parameters: { properties: { refs: { ...properties.refs, default: { refs: [loader] } } } } }] },
    { messages: [{ arguments: JSON.stringify({ properties }) }] },
    { messages: [{ refs: [loader] }] },
  ]) assert.equal(await send(value), denied)
  assert.deepEqual(delivered, [request])
})

test('serialized errors parse a common prefix before structured JSON without rejecting ordinary text', async () => {
  const sent: unknown[] = []
  assert.equal(await guard.send<unknown>(
    'error',
    { message: 'Error: {"refs":[{"id":"loader","version":"1"}]}' },
    (value: unknown) => { sent.push(value) },
  ), denied)
  assert.equal(sent.length, 0)

  assert.equal(await guard.send<unknown>(
    'error',
    { message: 'Error: provider unavailable' },
    (value: unknown) => { sent.push(value) },
  ), 'accepted')
  assert.deepEqual(sent, [{ message: 'Error: provider unavailable' }])
})

test('structured JSON validation uses the final value of duplicate keys', async () => {
  const sent: unknown[] = []
  const ordinary = { arguments: '{"message":"[source:loader@1]","message":"public"}' }
  assert.equal(await guard.send('provider', ordinary, value => { sent.push(value) }), 'accepted')
  assert.deepEqual(sent, [ordinary])

  const claimed = { arguments: '{"message":"public","message":"[source:loader@1]"}' }
  assert.equal(await guard.send('provider', claimed, value => { sent.push(value) }), denied)
  assert.deepEqual(sent, [ordinary])
})

test('downstream provider errors preserve their ordinary error category', async () => {
  const providerError = Object.assign(new Error('provider unavailable'), { code: 'PROVIDER_DOWN' })
  await assert.rejects(
    () => guard.send('provider', { text: 'public' }, () => { throw providerError }),
    error => error === providerError && (error as Error & { code?: string }).code === 'PROVIDER_DOWN',
  )

  const causedProviderError = new Error('provider unavailable', { cause: new Error(claim) })
  await assert.rejects(
    () => guard.send('provider', { text: 'public' }, () => { throw causedProviderError }),
    causedProviderError,
  )
})

test('a stale grant blocks unmarked text, including before a retry or an auxiliary request', async () => {
  let valid = true
  const gate = createCustodyGuard({ ...policy, current: () => valid })
  const attempts: unknown[] = []
  for (const purpose of ['loop', 'retry', 'title', 'compaction']) {
    const request = { purpose, messages: [{ text: body }] }
    const result = await gate.send('provider', request, v => { attempts.push(v) })
    assert.equal(result, valid ? 'accepted' : denied)
    valid = false
  }
  assert.deepEqual(attempts, [{ purpose: 'loop', messages: [{ text: body }] }])
})

test('explicit ranges reach the policy intact and cannot become whole-version grants', async () => {
  const fragment = { ...loader, start: 0, end: 4 }
  const partial = createCustodyGuard({
    ...policy, owns: (ref, channel) => channel === 'history' && ref.id === 'loader' && ref.version === '1'
      && ref.start === 0 && ref.end === 4,
  })
  const delivered: unknown[] = []
  const sink = (v: unknown) => { delivered.push(v) }
  for (const ref of [loader, { ...fragment, end: 5 }, { ...fragment, end: undefined }, { ...fragment, hidden: 1 }]) {
    assert.equal(await partial.send('history', { refs: [ref] }, sink), denied)
  }
  assert.equal(await partial.send('provider', { refs: [fragment] }, sink), denied)
  assert.equal(await partial.send('history', { refs: [fragment] }, sink), 'accepted')
  assert.deepEqual(delivered, [{ refs: [fragment] }])
})

test('Error.cause, AggregateError, hostile serialization and policy exceptions never reach the error sink', async () => {
  const nested = Object.assign(new Error(denied, { cause: new AggregateError([new Error(claim)], 'nested') }),
    { metadata: { diagnostic: claim, count: 17 } })
  const cycle = new Error('loop')
  cycle.cause = cycle
  let invoked = 0
  const hostile = { get message() { invoked++; throw nested }, toJSON() { invoked++; return {} } }
  const broken = createCustodyGuard({ ...policy, current: () => { throw nested } })
  const calls: string[] = []
  const sink = (v: unknown) => { calls.push(inspect(v, { depth: null, showHidden: true })) }
  for (const value of [nested, cycle, hostile, { error: nested }]) {
    assert.equal(await guard.send('error', value, sink), denied)
  }
  assert.equal(await broken.send('provider', { text: 'public' }, sink), denied)
  assert.deepEqual({ invoked, calls }, { invoked: 0, calls: [] })
})

test('log contribution exclusion protects Mesh, unknown and failed lookups across purposes', () => {
  const exclude = meshLogExclusion(id => {
    if (id === 'fault') throw new Error(claim)
    return id === 'unknown' ? undefined : id === 'mesh'
  })
  for (const purpose of [undefined, 'compaction', 'title']) {
    for (const sessionId of ['mesh', 'unknown', 'fault', 'ordinary']) {
      const request = { sessionId, purpose }
      assert.equal(exclude(request), sessionId !== 'ordinary')
    }
  }
})
