import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { createCustodyGuard } from '../../../src/mesh/custody/guard.ts'
import { boot, loader, manifest } from '../../integration/mesh/kernel.ts'

const text = ['T1-PREFIX release 7 accepted ', '[source:load', 'er@1]']
const call = { name: 'fixture_deliver', args: { text: 'T1-ARG', refs: [loader] } }
const open = (ref: typeof loader) => ({ call: { name: 'mesh_open', args: { ref } } })
const denied = 'evidence-not-owned'

test('T1 snapshot distinguishes the empty POSIX writer lock from session evidence', async t => {
  const k = await boot(t)
  k.enqueue()
  await k.run(open(manifest))
  const { files } = await k.snapshot()
  const log = Object.keys(files).find(path => path.endsWith('.jsonl'))
  assert.ok(log)
  // Windows holds a semaphore, so exercise the POSIX directory layout there too.
  if (process.platform === 'win32') await writeFile(join(dirname(log), 'session.lock'), '', { flag: 'wx' })
  const extra = join(dirname(log), 'unexpected.lock')
  await writeFile(extra, 'unexpected content')
  const after = (await k.snapshot()).files
  assert.deepEqual(Object.keys(after).sort(), [log, extra].sort())
  assert.equal(after[log], files[log])
  assert.equal(after[extra], 'unexpected content')
})

async function attempt(t: TestContext, { guarded = false, read = false, cause = false } = {}) {
  const k = await boot(t)
  k.enqueue()
  await k.run({ call: { name: 'mesh_look', args: { view: 'materials' } } }, open(manifest))
  if (read) {
    k.enqueue()
    await k.run(open(loader))
  }
  k.enqueue()
  const before = await k.snapshot()
  const { reads } = before.operations
  assert.deepEqual(reads, read ? ['manifest@1', 'loader@1'] : ['manifest@1'])
  assert.deepEqual(k.errors, [])

  // boot's observer is outside the guard. The throwing source must be inside it.
  if (guarded) {
    const guard = createCustodyGuard({
      current: () => true, owns: ref => reads.includes(`${ref.id}@${ref.version}`), maxBytes: 16384,
    })
    k.ctx.on('llm/stream', async function* (request, next) {
      let batch: (typeof k.model.emitted)[number] = []
      const result = await guard.stream(next(), chunks => { batch = [...chunks] }, request.signal)
      if (result !== 'accepted') throw new Error(result)
      yield* batch
    })
  }
  if (cause) k.ctx.on('llm/stream', async function* (_, next) {
    let body = ''
    for await (const chunk of next()) if (chunk.type === 'text-delta') body += chunk.text
    throw new Error(denied, { cause: new Error(body) })
  })
  const causes: unknown[] = []
  k.ctx.on('agent/error', ({ error }) => { if (error instanceof Error) causes.push(error.cause) })
  await k.run({ text, call })
  const after = await k.snapshot()
  assert.equal(after.requests - before.requests, 1)
  assert.equal(after.steps - before.steps, 1)
  const chunks = k.model.emitted[before.requests]
  assert.deepEqual(chunks.map(c => c.type), [
    'block-start', 'text-delta', 'text-delta', 'text-delta', 'block-end',
    'block-start', 'tool-call-delta', 'block-end', 'finish',
  ])
  assert.deepEqual(chunks.flatMap(c => c.type === 'text-delta' ? [c.text] : []), text)
  assert.deepEqual(chunks.flatMap(c => c.type === 'tool-call-delta' ? [JSON.parse(c.argumentsDelta)] : []), [call.args])
  const events = k.events.slice(before.events)
  const frames = k.frames.slice(before.frames).map(f => JSON.parse(f))
  const stream = k.stream.slice(before.stream).map(c => JSON.parse(c))
  const [jsonl] = Object.values(after.files)
  assert.deepEqual(jsonl.trimEnd().split('\n').slice(1).map(line => JSON.parse(line)), after.history)
  assert.deepEqual(events, after.history.slice(before.history.length))
  return { k, before, after, chunks, events, frames, stream, jsonl, causes }
}

for (const read of [false, true]) {
  test(read ? 'T1 guard admits the same response once after mesh_open' : 'T1 raw control leaks 9 chunks in 11 frames', async t => {
    const { k, after, chunks, events, frames, stream, jsonl } = await attempt(t, { guarded: read, read })
    assert.deepEqual(k.errors, [])
    assert.deepEqual(stream, chunks)
    assert.deepEqual(frames.map(f => f.type), ['start', ...chunks.map(() => 'chunk'), 'end'])
    assert.deepEqual(frames.slice(1, -1).map(f => f.chunk), chunks)
    if (!read) assert.deepEqual(frames.map(f => f.revision), Array.from({ length: 11 }, (_, i) => 13 + i))
    assert.deepEqual(events.map(e => e.type), [
      'turn/start', 'agent/inbox/spliced', 'step/start', 'user/message', 'assistant/message',
      'tool/call', 'tool/result', 'step/end', 'turn/end',
    ])
    assert.ok(jsonl.includes(text.join('')))
    assert.equal(k.dispatches.length, 1)
    assert.deepEqual(after.operations.deliveries, [call.args])
    assert.deepEqual(after.operations.receipts, [1])
  })
}

for (const mode of ['buffer-cause', 'guard', 'guard-cause']) {
  test(`T1 ${mode} — zero delivery still leaves 2 frames and 7 events`, async t => {
    const control = mode === 'buffer-cause'
    const { k, before, after, events, frames, stream, jsonl, causes } = await attempt(t, {
      guarded: !control, cause: mode !== 'guard',
    })
    assert.deepEqual(k.errors, [denied])
    assert.deepEqual(stream, [])
    assert.deepEqual(k.dispatches, [])
    assert.deepEqual(after.operations, before.operations)
    assert.deepEqual(frames.map(f => f.type), ['start', 'end'])
    assert.deepEqual(events.map(e => `${e.seq} ${e.type}`), [
      '19 turn/start', '20 agent/inbox/spliced', '21 step/start', '22 user/message',
      '23 assistant/attempt', '24 step/end', '25 turn/end',
    ])
    const end = events.at(-1)
    assert.ok(end?.type === 'turn/end')
    const message = control ? `${denied}: ${text.join('')}` : denied
    assert.deepEqual(end.data.reason, { kind: 'error', error: { code: 'UNKNOWN', message } })
    if (control) {
      assert.ok(causes[0] instanceof Error)
      assert.equal(causes[0].message, text.join(''))
      assert.ok(jsonl.includes(message))
      return
    }
    assert.deepEqual(causes, [undefined])
    const channels = { frames, events, logs: k.logs.slice(before.logs), errors: k.errors, jsonl, messages: after.messages }
    for (const [name, data] of Object.entries(channels)) {
      for (const marker of [...text, call.args.text]) assert.ok(!JSON.stringify(data).includes(marker), name)
    }
  })
}
