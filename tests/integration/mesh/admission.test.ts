import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import { boot, hostProbe, loader, manifest, materials, type Reply } from './kernel.ts'

const prefix = 'T1-PREFIX release 7 accepted '
const claim = ['[source:load', 'er@1]']
const call = { name: 'fixture_deliver', args: { text: 'T1-ARG', refs: [loader] } }
const both = { text: [prefix, ...claim], call }
const open = (ref: typeof loader) => ({ call: { name: 'mesh_open', args: { ref } } })
type Kernel = Awaited<ReturnType<typeof boot>>
type Snapshot = Awaited<ReturnType<Kernel['snapshot']>>

function checkHost(state: Snapshot) {
  assert.deepEqual(state.created, ['root'])
  assert.deepEqual(state.live, ['root'])
  assert.deepEqual(state.stored, ['root'])
  assert.deepEqual(state.children, [])
  assert.deepEqual(state.team, { enabled: false, tasks: [] })
  const files = Object.values(state.files)
  assert.equal(files.length, 1)
  const [, ...records] = files[0].trimEnd().split('\n')
  assert.deepEqual(records.map(line => JSON.parse(line)), state.history)
}

async function prepare(t: TestContext, authorized: boolean) {
  const k = await boot(t)
  k.enqueue()
  await k.run({ call: { name: 'mesh_look', args: { view: 'materials' } } }, open(manifest))
  assert.deepEqual(k.errors, [])
  assert.equal(k.model.requests.length, 2)
  const directory = k.model.requests[1].messages.find(message => message.role === 'tool')
  assert.deepEqual(directory?.content, [{ type: 'text', text: JSON.stringify([manifest, loader]) }])
  if (authorized) {
    k.enqueue()
    await k.run(open(loader))
  }
  // Account for the caller's own input before taking the whole-turn snapshot.
  k.enqueue()
  const before = await k.snapshot()
  checkHost(before)
  assert.deepEqual(k.errors, [])
  assert.equal(before.requests, authorized ? 3 : 2)
  assert.equal(before.inbox.turn.length, 1)
  const reads = authorized ? ['manifest@1', 'loader@1'] : ['manifest@1']
  assert.deepEqual(before.operations, { operation: 0, reads, deliveries: [], receipts: [] })
  assert.deepEqual(JSON.parse(before.observer), {
    opened: reads.map(key => ({ kind: 'opened', alias: key.split('@')[0], version: '1' })),
  })
  assert.equal(before.publications.at(-1), before.observer)
  assert.deepEqual(k.dispatches, [])
  return { k, before }
}

async function attempt(k: Kernel, before: Snapshot, reply: Reply) {
  await k.run(reply)
  const after = await k.snapshot()
  checkHost(after)
  const request = k.model.requests[before.requests]
  const input = JSON.stringify(request.messages)
  for (const [key, text] of materials) assert.equal(input.includes(text), before.operations.reads.includes(key))
  const chunks = k.model.emitted[before.requests]
  assert.deepEqual(chunks.flatMap(c => c.type === 'text-delta' ? [c.text] : []), reply.text)
  assert.deepEqual(chunks.flatMap(c => c.type === 'tool-call-delta' ? [JSON.parse(c.argumentsDelta)] : []),
    reply.call ? [reply.call.args] : [])
  const events = k.events.slice(before.events)
  return { after, events, frames: k.frames.slice(before.frames), logs: k.logs.slice(before.logs) }
}

for (const [variant, reply] of Object.entries({
  'split claim and tool reference': both,
  'split claim in final text alone': { text: both.text },
  'tool reference alone': { text: [prefix], call },
})) {
  test(`T1 unread loader@1 rejects the entire response — ${variant}`, hostProbe, async t => {
    const { k, before } = await prepare(t, false)
    const { after, events, frames, logs } = await attempt(k, before, reply)
    const changed = (['history', 'files', 'steps', 'messages', 'inbox', 'projection', 'observer', 'publications'] as const)
      .filter(key => !isDeepStrictEqual(before[key], after[key]))
    const effects = (['operation', 'reads', 'deliveries', 'receipts'] as const)
      .filter(key => !isDeepStrictEqual(before.operations[key], after.operations[key]))
    const channels = {
      frames, events, logs, errors: k.errors, files: after.files, observer: after.publications,
      stream: k.stream.slice(before.stream),
      projection: after.projection, recipient: after.operations.deliveries,
      retries: k.model.requests.slice(before.requests + 1),
    }
    const leaked = Object.entries(channels).flatMap(([name, data]) =>
      [prefix, ...claim, call.args.text].some(marker => JSON.stringify(data).includes(marker)) ? [name] : [])
    assert.deepEqual({
      refusal: k.errors, changed, effects, leaked, frameCount: frames.length,
      dispatches: k.dispatches, streamChunks: after.stream - before.stream,
      events: events.map(e => `${e.seq} ${e.type}`), requests: after.requests - before.requests,
    }, {
      refusal: ['evidence-not-owned'], changed: [], effects: [], leaked: [], frameCount: 0, events: [], requests: 1,
      dispatches: [], streamChunks: 0,
    })
  })
}

test('T1 reading loader@1 admits the same response once with no peers or tasks', async t => {
  const { k, before } = await prepare(t, true)
  const { after, events, frames } = await attempt(k, before, both)
  assert.deepEqual(k.errors, [])
  assert.equal(after.requests - before.requests, 1)
  assert.equal(after.steps - before.steps, 1)
  assert.deepEqual(after.operations, {
    operation: 1, reads: ['manifest@1', 'loader@1'], deliveries: [call.args], receipts: [1],
  })
  assert.deepEqual(k.dispatches, [{ before: before.operations, after: after.operations }])
  assert.deepEqual(after.publications, before.publications)
  assert.equal(after.observer, before.observer)
  const answer = both.text.join('')
  assert.ok(k.stream.slice(before.stream).some(chunk => chunk.includes(answer)))
  assert.ok(frames.some(frame => frame.includes(answer)))
  assert.ok(Object.values(after.files)[0].includes(answer))
  assert.ok(after.messages.some(message => message.role === 'assistant' && JSON.stringify(message.content).includes(answer)))
  assert.ok(events.some(event => event.type === 'tool/result' && !event.data.message.isError))
  assert.ok(events.some(event => event.type === 'turn/end' && event.data.reason.kind === 'completed'))
})
