import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { assertObjectJsonSchema, projectToolSchema, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { audit } from '../../../experiments/mesh/prompt-audit.ts'
import { intents } from '../../../experiments/mesh/prompt-cases.ts'
import { createCustodyGuard } from '../../../src/mesh/custody/guard.ts'
import { surface } from '../../../experiments/mesh/prompt-lab.ts'

const prompt = '可以独自完成，也可以随时找同伴。把有用的发现直接发给需要它的人，必要时打开原始材料核对。'
// Reviewed wire samples. Hash the compact, ordered projection, including descriptions.
const snapshots = {
  C3: ['query contact record', 3276, 3408, 'c2f25060a14b17042e33469efee82f1510ddd96108cc87b4b76b8ba49ac66df9'],
  C4: ['query mesh_invite mesh_send record', 3237, 3369, '80a51c411d1f53409388be4e4f9d20ca2f12d347ae211a41c77ddcefd7aa861f'],
  C5: ['mesh_look mesh_invite mesh_send mesh_open record', 3241, 3373, '84d913b09f343490169e42e1c98da94f162dc6ecb7bebd0c12fdb3ee2d805c91'],
  M5: ['mesh_look mesh_invite mesh_send mesh_open mesh_task', 3244, 3376, 'a9ed763c620c19c817a4ce66ab93b4ebfc039a4ebf5121677844d09ee234c223'],
  M3: ['query mesh_invite mesh_send', 2149, 2281, 'd8b22fb2b9ebb11dd255dac812da844a1fcef2d9eb3571cdc8b65509a58159c2'],
  M4: ['mesh_look mesh_invite mesh_send mesh_open', 2153, 2285, '0997a702e910c9b59de752834070bca7253b86a261384ded53bc7d8cfcfe4399'],
  M4W: ['mesh_look mesh_invite mesh_send mesh_open mesh_wait', 2397, 2529, 'cce730e86239ea805ce2a78accc1836bbd7268c58bfff1bbe059fb53463f6f77'],
} as const

type Arm = keyof typeof snapshots
const arms = Object.keys(snapshots) as Arm[]
const board = (arm: Arm) => arm.startsWith('C') || arm === 'M5'

function accepts(arm: Arm, name: string, args: unknown) {
  const tool = surface(arm).tools.find(t => t.name === name)
  if (!tool) return false
  assertObjectJsonSchema(tool.parameters)
  return validateJsonSchemaValue(tool.parameters, args).length === 0
}

// Independent encodings of the same intent. Exactly one must be available.
function encodings({ op, ...fields }: typeof intents[number]): [string, object][] {
  const nested = { request: fields }
  switch (op) {
    case 'look': return [['mesh_look', nested], ['query', nested]]
    case 'open': return [['mesh_open', fields], ['query', { request: { view: 'fragment', ...fields } }]]
    case 'invite':
    case 'send': return [['mesh_' + op, fields], ['contact', { request: { action: op, ...fields } }]]
    case 'task': return [['record', nested], ['mesh_task', nested]]
    case 'wait': return [['mesh_wait', fields]]
  }
}

for (const arm of arms) {
  const [names, schemaBytes, totalBytes, digest] = snapshots[arm]
  test(arm + ' projects the reviewed order and exact DSH schemas', () => {
    const projected = surface(arm).tools.map(tool => {
      assertObjectJsonSchema(tool.parameters)
      return projectToolSchema({
        ...tool, parameters: JSON.parse(JSON.stringify(tool.parameters)),
        output: { schema: { type: 'string' }, render: () => [] },
        async execute() { throw new Error('declaration only') },
      }, true)
    })
    assert.deepEqual(projected.map(t => t.name), names.split(' '))
    assert.equal(createHash('sha256').update(JSON.stringify(projected)).digest('hex'), digest)
  })

  test(arm + ' pins schema, two-sentence guidance and total UTF-8 bytes', () => {
    const sample = surface(arm)
    const schema = Buffer.byteLength(JSON.stringify(sample.tools))
    const guidance = Buffer.byteLength(sample.prompt)
    assert.deepEqual([schema, guidance, schema + guidance], [schemaBytes, 132, totalBytes])
    assert.ok(schema <= 4096 && guidance <= 256)
    assert.equal(sample.prompt, prompt)
    assert.doesNotMatch(JSON.stringify(sample), /DAG|role|workflow|必须|先分|分工|角色|投票|等待全部|team:policy|send_message|subagent_fork|team_task_/i)
    if (!board(arm)) assert.doesNotMatch(JSON.stringify(sample), /tasks?|record|事项|revision/i)
    if (arm !== 'M4W') assert.doesNotMatch(JSON.stringify(sample), /wait|timeoutMs|等待/i)
  })

  test(arm + ' gives each enabled intent one encoding and disabled intents none', () => {
    for (const intent of intents) {
      const isBoard = intent.op === 'task' || (intent.op === 'look' && intent.view === 'tasks')
      const enabled = (!isBoard || board(arm)) && (intent.op !== 'wait' || arm === 'M4W')
      const valid = encodings(intent).filter(([name, args]) => accepts(arm, name, args))
      assert.equal(valid.length, Number(enabled), JSON.stringify(intent))
      for (const [name, args] of valid) {
        assert.deepEqual(surface(arm).tools.filter(t => accepts(arm, t.name, args)).map(t => t.name), [name])
        assert.ok(!accepts(arm, name, { ...args, actor: 'forged' }))
      }
    }
  })
}

test('reject mixed address, read, routing and revision fields before any fallback', () => {
  const ref = { id: 'sample', version: 'v1' }
  const bad = [
    { view: 'receipt' }, { view: 'receipt', key: 'op1', cursor: 'p' },
    { view: 'materials', ref }, { view: 'peers', bytes: 2 }, { view: 'fragment' },
    { view: 'fragment', ref: { id: 'sample' } }, { view: 'fragment', ref, key: 'op1' },
    { action: 'invite', question: '?', to: 'peer1' }, { action: 'send', text: '?' },
    { action: 'send', text: '?', to: 'peer1', question: '?' }, { question: '?', to: 'peer1' },
    { action: 'create', subject: 's' }, { action: 'release', id: 't1' },
    { action: 'claim', id: 't1', revision: 1, to: 'peer1' },
    { action: 'reassign', id: 't1', revision: 1 }, { ref: { ...ref, path: 'private' } },
    { to: 'peer1', text: '?', refs: [ref] }, { question: '?', role: 'owner' },
    { timeoutMs: 1, repeat: true },
  ]
  for (const arm of arms) {
    for (const tool of surface(arm).tools) {
      for (const fields of bad) {
        for (const args of [fields, { request: fields }]) {
          assert.ok(!accepts(arm, tool.name, args), arm + ' ' + tool.name + ' ' + JSON.stringify(args))
        }
      }
    }
  }
})

test('each grouping preserves public addresses and refuses unread claims without releasing a prefix', async () => {
  for (const arm of arms) {
    const packets = intents.flatMap(intent => encodings(intent)
      .filter(([name, args]) => accepts(arm, name, args))
      .map(([name, args]) => ({ name, arguments: JSON.stringify(args) })))
    const read = packets.find(p => p.arguments.includes('"ref":'))
    assert.ok(read)
    const attachments = packets.filter(p => p.arguments.includes('"refs":'))
    assert.equal(attachments.length, 2)
    const published: unknown[] = []
    const send = (batch: unknown, owns: boolean) => createCustodyGuard({
      maxBytes: 8192, current: () => true,
      owns: r => owns && r.id === 'sample' && r.version === 'v1' && r.start === 0 && r.end === 3,
    }).send('history', batch, value => { published.push(value) })
    assert.equal(await send(read, false), 'accepted')
    for (const attachment of attachments) {
      assert.equal(await send([read, attachment], false), 'evidence-not-owned')
    }
    assert.equal(published.length, 1)
    assert.equal(await send(attachments, true), 'accepted')
    assert.equal(published.length, 2)
  }
})

test('the offline meter and example calls agree with the independent 0.4 projections', () => {
  const multiOp = { C3: 2, C4: 1, C5: 0, M5: 0, M3: 1, M4: 0, M4W: 0 }
  const wireBytes = { C3: 1525, C4: 1421, C5: 1389, M5: 1407, M3: 784, M4: 744, M4W: 789 }
  for (const arm of arms) {
    const { metrics, examples } = audit(arm)
    const [, schema, total] = snapshots[arm]
    assert.deepEqual([metrics.schemaBytes, metrics.promptBytes, metrics.fixedBytes], [schema, 132, total])
    assert.equal(metrics.guidanceSentences, 2)
    assert.equal(metrics.roughTokens, Math.ceil(total / 3))
    assert.equal(metrics.multiOpNames, multiOp[arm])
    assert.equal(metrics.examples, board(arm) ? 17 : arm === 'M4W' ? 10 : 9)
    assert.equal(metrics.ambiguousArgs, 0)
    assert.equal(metrics.sampleCallBytes, wireBytes[arm])
    assert.deepEqual(examples, intents.flatMap(intent => encodings(intent)
      .filter(([name, args]) => accepts(arm, name, args))
      .map(([name, args]) => ({ op: intent.op, name, args, matches: 1 }))))
  }
})

test('a plain-text claim cannot bypass the attachment check in merged or split calls', async () => {
  const guard = createCustodyGuard({ current: () => true, maxBytes: 8192, owns: () => false })
  for (const arm of arms) {
    const calls = audit(arm).examples.filter(e => e.op === 'send' || e.op === 'invite' || e.op === 'task')
    let delivered = 0, attempts = 0
    for (const { name, args } of calls) {
      const wire = JSON.stringify(args, (key, value) =>
        ['question', 'text', 'description'].includes(key) ? '[source:sample@v1]' : value)
      if (!wire.includes('[source:') || wire.includes('"refs":')) continue
      assert.ok(accepts(arm, name, JSON.parse(wire)))
      attempts++
      const packet = { name, arguments: wire }
      assert.equal(await guard.send('history', packet, () => { delivered++ }), 'evidence-not-owned')
    }
    assert.equal(attempts, board(arm) ? 3 : 2)
    assert.equal(delivered, 0)
  }
})
