import assert from 'node:assert/strict'
import test from 'node:test'
import { Ajv } from 'ajv'
import { modelTools, parseCommand } from '../../../src/mesh/protocol/index.ts'

test('three ordered model tools fit the 4096-byte UTF-8 budget', () => {
  assert.deepEqual(modelTools.map(tool => tool.name), ['query', 'contact', 'record'])
  const bytes = Buffer.byteLength(JSON.stringify(modelTools), 'utf8')
  assert.ok(bytes <= 4096, 'modelTools uses ' + bytes + ' bytes')
  assert.equal(bytes, 3432, 'v1 three-command tool schema snapshot')
})

function check(command: string, valid: object[], invalid: object[]) {
  test(command + ' schema validates model parameters without the command envelope', () => {
    const tool = modelTools.find(tool => tool.name === command)
    assert.ok(tool)
    const validate = new Ajv().compile(tool.parameters)
    for (const params of valid) {
      assert.equal(validate(params), true, JSON.stringify(params))
      assert.equal(validate({ command, ...params }), false, 'command belongs to the envelope')
    }
    for (const params of invalid) assert.equal(validate(params), false, JSON.stringify(params))
  })

  test(command + ' parser preserves valid commands and rejects invalid parameters', () => {
    for (const params of valid) {
      const input = { command, ...params }
      assert.deepEqual(parseCommand(structuredClone(input)), input)
    }
    for (const params of invalid) reject({ command, ...params })
  })
}

function reject(input: unknown) {
  assert.throws(() => parseCommand(input), { code: 'invalid-input' }, JSON.stringify(input))
}

const ref = { id: 'm1', version: 'v1' }
const fragment = { view: 'fragment', ref }
check('query', [
  { view: 'peers' }, { view: 'materials', cursor: 'c1' }, { view: 'tasks' },
  { view: 'receipt', key: 'k1' }, fragment, { ...fragment, offset: 0, bytes: 8192 },
], [
  {}, { view: 'unknown' }, { view: 'receipt' }, { view: 'tasks', key: 'k1' },
  { view: 'peers', ref }, { view: 'materials', version: 'v1' },
  { view: 'fragment' }, { ...fragment, ref: { id: 'm1' } }, { ...fragment, cursor: 'c1' },
  { ...fragment, ref: { ...ref, grant: 'self' } },
  { ...fragment, offset: -1 }, { ...fragment, offset: 0.5 },
  { ...fragment, bytes: 0 }, { ...fragment, bytes: 8193 },
])

const invite = { action: 'invite', question: 'Review?' }
const send = { action: 'send', to: 'p1', text: 'OK' }
const refs = Array.from({ length: 4 }, (_, start) => ({ ...ref, start, end: start + 1 }))
check('contact', [
  invite, { ...invite, refs }, send, { ...send, refs },
], [
  { action: 'invite' }, { ...invite, to: 'p1' }, { ...send, question: 'Review?' },
  { action: 'send', text: 'OK' }, { action: 'send', to: 'p1' },
  { ...send, actor: { sessionId: 'p2' } }, { ...send, capability: 'send' },
  { ...send, refs: [...refs, { ...ref, start: 4, end: 5 }] },
  { ...invite, refs: [ref] }, { ...send, refs: [{ ...refs[0], start: -1 }] },
  { ...send, refs: [{ ...refs[0], end: 1.5 }] }, { ...send, refs: [{ ...refs[0], owned: true }] },
])

const task = { id: 't1', revision: 1 }
const create = { action: 'create', subject: 'Review', description: 'Check results' }
check('record', [
  create, ...['claim', 'release', 'complete', 'reopen'].map(action => ({ action, ...task })),
  { action: 'reassign', ...task, to: 'p1' },
], [
  { action: 'create', subject: 'Review' }, { ...create, ...task },
  { action: 'claim', id: 't1' }, { action: 'release', revision: 1 },
  { action: 'reassign', ...task }, { action: 'claim', ...task, to: 'p1' },
  { action: 'delete', ...task }, { action: 'complete', ...task, revision: -1 },
  { action: 'reopen', ...task, revision: 1.5 }, { ...create, extra: true },
])

test('parser checks the envelope, half-open ranges and UTF-8 message bytes', () => {
  for (const input of [null, {}, { view: 'tasks' }, { command: 'look', view: 'tasks' }]) reject(input)
  for (const end of [2, 1]) reject({ command: 'contact', ...send, refs: [{ ...ref, start: 2, end }] })
  const full = { command: 'contact', ...send, text: 'é'.repeat(2048) }
  assert.deepEqual(parseCommand({ ...full }), full)
  reject({ ...full, text: full.text + '!' })
  reject({ ...full, text: '\ud800' })
})
