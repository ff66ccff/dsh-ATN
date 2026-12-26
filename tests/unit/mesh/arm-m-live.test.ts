import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { createTaskbankMeshCell, rawMeshClient } from '../../../experiments/mesh/arm-m-live.ts'
import { modelTools } from '../../../src/mesh/protocol/index.ts'
import { loadTaskbank } from '../../../experiments/mesh/corpus/taskbank.ts'
import { createAstraRawResponsesTransport } from '../../../experiments/mesh/raw-responses-transport.ts'

const root = mkdtempSync(join(tmpdir(), 'mesh-c3-'))
after(() => rmSync(root, { recursive: true, force: true }))
const dir = join(root, 'bank')
const seedFile = join(root, 'seed')
const seed = 'b'.repeat(64)
writeFileSync(seedFile, seed)
const { sha256 } = JSON.parse(execFileSync(process.execPath, [
  'experiments/mesh/corpus/index.ts', 'generate', '--out', dir, '--seed-file', seedFile, '--per-family', '1',
], { encoding: 'utf8' }))
const { fixtures, manifest } = loadTaskbank(dir, sha256)
const [serial, , counter] = fixtures
assert.ok(serial.family === 'serial' && counter.family === 'counterexample')
const endpoint = serial.oracle.endpoint
const limits = { requests: 16, tokens: 160000, spawns: 3, concurrency: 1, elapsedMs: 90000, readBytes: 8192 }
const call = { maxInputTokens: 9000, maxOutputTokens: 1000, maxResponseBytes: 4096, maxCostMicroUsd: 10 }
const input = {
  dir, registeredSha256: sha256, questionId: manifest.questions[0].id, seed: 17, limits, call, maxCellCostMicroUsd: 160,
}
const tool = (name: string, args: object) => JSON.stringify({ type: 'tool-call', name, arguments: JSON.stringify(args) })
const read = (ref: object) => tool('query', { view: 'fragment', ref })
const answer = (value: unknown) => JSON.stringify({ type: 'text', text: JSON.stringify(value) })
const invite = tool('contact', { action: 'invite', question: 'check independently' })
const send = (to: string, text: string) => tool('contact', { action: 'send', to, text })

function fake(...outputs: string[]) {
  const bodies: any[] = []
  const transport = createAstraRawResponsesTransport({ fetch: async (_, init) => {
    bodies.push(JSON.parse(String(init?.body)))
    const delta = outputs.shift()
    if (!delta) throw Error('unplanned dispatch')
    const events = [
      { type: 'response.output_text.delta', delta },
      { type: 'response.completed', response: { usage: {
        input_tokens: 18, output_tokens: 7,
        input_tokens_details: { cached_tokens: 3 }, output_tokens_details: { reasoning_tokens: 2 },
      } } },
    ]
    return new Response(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join(''))
  } })
  return { transport, bodies }
}

test('verified serial cell uses raw SSE once per turn, keeps the oracle private and coalesces repeats', async () => {
  const { transport, bodies } = fake(tool('query', { view: 'materials' }),
    ...serial.materials.map(m => read(m.ref)), answer(serial.oracle))
  const run = createTaskbankMeshCell(input)
  const [result, again] = await Promise.all([run(transport), run(transport)])
  assert.equal(again, result)
  assert.equal(await run(transport), result)
  assert.equal(result.status, 'submitted')
  assert.equal(result.outcome, 'success')
  assert.equal(result.submissions, 1)
  assert.equal(result.usage.requests, 5)
  assert.equal(result.usage.tokens, 125)
  assert.equal(result.usage.spawns, 0)
  assert.equal(result.costMicroUsd, null)
  assert.equal(result.usage.readBytes, serial.materials.reduce((n, m) => n + Buffer.byteLength(JSON.stringify(m.body)), 0))
  assert.deepEqual(result.trace.find(e => e.kind === 'model')?.usage, {
    inputTokens: 18, outputTokens: 7, cacheReadTokens: 3, reasoningTokens: 2, costMicroUsd: null,
  })
  assert.equal(bodies.length, 5)
  for (const [i, body] of bodies.entries()) {
    assert.deepEqual(body.tools, [])
    assert.equal(body.model, 'ccs-pirte-copy/gpt-6.3-astra')
    assert.equal(body.reasoning.effort, 'max')
    assert.equal(body.max_output_tokens, 1000)
    for (const hidden of [seed, sha256, input.questionId, 'oracle', 'grantEpoch', 'clusterId']) {
      assert.ok(!body.input.includes(hidden))
    }
    assert.equal(body.input.includes(endpoint), i === 4)
    assert.equal(body.input.includes(serial.materials[1].ref.id), i >= 2)
  }
  assert.ok(!JSON.stringify(result).includes(endpoint))
  assert.throws(() => createTaskbankMeshCell({ ...input, registeredSha256: '0'.repeat(64) }))
  assert.throws(() => createTaskbankMeshCell({ ...input, questionId: 'absent' }))
})

test('the raw client itself never returns an invalid tool or mixed answer as a ModelOutput', async () => {
  const { transport } = fake(
    tool('query', { view: 'peers', actor: 'p2' }),
    '{"type":"text","text":"{}","grant":true}',
    '{"type":"tool-call","name":"record","arguments":"{\\"action\\":\\"create\\",\\"action\\":\\"claim\\"}"}',
  )
  const client = rawMeshClient(transport)
  for (let i = 0; i < 3; i++) {
    const result = await client.complete({
      model: 'ccs-pirte-copy/gpt-6.3-astra', reasoning: 'max', messages: [], tools: modelTools,
      seed: 17, parallelToolCalls: false, maxInputTokens: 9000, maxOutputTokens: 1000, maxResponseBytes: 4096,
    }, new AbortController().signal, 'turn-' + i)
    assert.equal(result.output, null)
    assert.equal(result.usage.inputTokens, 18)
    assert.equal(result.usage.costMicroUsd, null)
  }
})

test('root can submit immediately but an unread oracle earns no credit', async () => {
  const { transport } = fake(answer(serial.oracle))
  const result = await createTaskbankMeshCell(input)(transport)
  assert.equal(result.status, 'submitted')
  assert.equal(result.outcome, 'failure')
  assert.equal(result.usage.requests, 1)
})

test('a board entry and invitations enable lateral sends with isolated actor histories', async () => {
  const { transport, bodies } = fake(
    tool('record', { action: 'create', subject: 'review', description: 'voluntary' }),
    invite, answer({}), invite, answer({}), send('p1', 'first private message'),
    send('p2', 'direct reply'), tool('query', { view: 'tasks' }),
    send('root', 'peer result'), answer({}), answer({}),
  )
  const result = await createTaskbankMeshCell(input)(transport)
  assert.equal(result.status, 'submitted')
  assert.equal(result.usage.spawns, 2)
  assert.equal(result.submissions, 1)
  assert.deepEqual(result.trace.filter(e => e.kind === 'communication').map(e => [e.from, e.to]),
    [[0, 1], [0, 2], [0, 1], [1, 2], [2, 0]])
  assert.ok(bodies[6].input.includes('first private message'))
  assert.ok(bodies[8].input.includes('direct reply') && !bodies[8].input.includes('first private message'))
  assert.ok(bodies[10].input.includes('peer result') && bodies[10].input.includes('voluntary'))
  assert.doesNotMatch(JSON.stringify(result), /private message|peer result|direct reply/)
})

test('strict JSON and evidence boundaries refuse invalid calls and retain measured tokens', async () => {
  for (const output of [
    'not JSON', '{"type":"text","type":"text","text":"{}"}',
    '{"type":"tool-call","name":"query","arguments":"{\\"view\\":\\"peers\\",\\"view\\":\\"tasks\\"}"}',
    tool('contact', { action: 'invite', question: 'x', grant: {} }), read(serial.materials[1].ref),
    tool('contact', { action: 'send', text: 'x', to: 'root', refs: [{ ...serial.brief.index[0], start: 0, end: 3 }] }),
    answer({ value: '[source:unowned@r1]' }),
  ]) {
    const { transport } = fake(output)
    const result = await createTaskbankMeshCell(input)(transport)
    assert.equal(result.status, 'refused')
    assert.equal(result.submissions, 0)
    assert.equal(result.usage.tokens, 25)
    assert.equal(result.usage.spawns + result.usage.readBytes, 0)
  }
})

test('r2 reaches the root only after the external time, including after an early answer', async () => {
  assert.ok(counter.family === 'counterexample')
  let now = 0
  const clock = { now: () => now, async wait(ms: number) { now += ms } }
  const { transport, bodies } = fake(read(counter.brief.index[0]), answer({}), read(counter.oracle.source), answer(counter.oracle))
  const cell = { ...input, questionId: manifest.questions[2].id, clock }
  const result = await createTaskbankMeshCell(cell)(transport)
  assert.equal(result.outcome, 'success')
  assert.equal(result.submissions, 1)
  assert.equal(now, 60000)
  assert.equal(result.usage.requests, 4)
  for (const [i, body] of bodies.entries()) assert.equal(body.input.includes(counter.oracle.source.id), i >= 2)
  const early = fake(read(counter.oracle.source))
  assert.equal((await createTaskbankMeshCell(cell)(early.transport)).status, 'refused')
})

test('read, spawn, request and unknown-price ceilings block extra work, transport cancellation drains', async () => {
  for (const [patch, output] of [
    [{ readBytes: 1 }, read(serial.brief.index[0])], [{ spawns: 0 }, invite],
    [{ requests: 1 }, tool('query', { view: 'peers' })],
  ] as const) {
    const { transport, bodies } = fake(output)
    const result = await createTaskbankMeshCell({ ...input, limits: { ...limits, ...patch } })(transport)
    assert.equal(result.status, 'over-budget')
    assert.equal(result.usage.spawns + result.usage.readBytes, 0)
    assert.equal(bodies.length, 1)
  }
  const { transport, bodies } = fake(tool('query', { view: 'peers' }), answer({}))
  const bounded = await createTaskbankMeshCell({ ...input, maxCellCostMicroUsd: 10 })(transport)
  assert.equal(bounded.status, 'over-budget')
  assert.equal(bounded.costMicroUsd, null)
  assert.equal(bodies.length, 1)
  const slow = createAstraRawResponsesTransport({ fetch: async (_, init) => new Promise((_, reject) => {
    init!.signal!.addEventListener('abort', () => reject(Error('aborted')), { once: true })
  }) })
  const timed = await createTaskbankMeshCell({ ...input, limits: { ...limits, elapsedMs: 25 } })(slow)
  assert.equal(timed.status, 'timeout')
  assert.equal(timed.submissions, 0)
})
