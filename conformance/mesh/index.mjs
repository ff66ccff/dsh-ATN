/**
 * Portable Mesh protocol probes. The adapter binds the trusted third argument of
 * command(tool, args, origin) to a live caller. Only args are model input.
 * Commands return plain data { ok: true, ...result } or { ok: false, code, ... }.
 * Keep all observable fields. Native exceptions outside the protocol fail the test.
 */
import assert from 'node:assert/strict'

const binding = { workspaceId: 'west', rootId: 'R', runId: 'run-1', generation: 'g1', grantEpoch: 1 }
const seed = {
  ...binding, team: true, tokenLimit: 10, randomSeed: 42,
  members: [{ id: 'A', address: 'peer-a' }, { id: 'B', address: 'peer-b' }],
}
const ref = { id: 'manual', version: 'v1' }
const privateRef = { id: 'annex', version: 'v1' }
const fragment = { ...ref, start: 0, end: 3 }
const read = { view: 'fragment', ref, offset: 0, bytes: 3 }
const send = { action: 'send', to: 'peer-b', text: 'Check the version' }
const forward = { ...send, refs: [fragment] }
const invite = { action: 'invite', question: 'Check the loader' }
const create = { action: 'create', subject: 'Version', description: 'Check the manifest' }
const recovered = { generation: 'g2', attemptId: 'try-2' }

function materials(color = '红', hidden = 'one') {
  return [
    { ...ref, text: color + '-tail', readers: ['R', 'A', 'B'] },
    ...(hidden === null ? [] : [{ ...privateRef, text: hidden, readers: ['B'] }]),
  ]
}

// Neither a mutated input nor a live reference to a later snapshot is an oracle.
async function command(world, tool, args, requestId, context = {}) {
  const origin = { ...binding, sessionId: 'A', requestId, batchIndex: 0,
    callId: 'call-0', attemptId: 'try-1', ...context }
  return structuredClone(await world.command(tool, structuredClone(args), origin))
}

function success(reply, label) {
  assert.equal(reply?.ok, true, label + ' must succeed, got ' + reply?.code)
  return reply
}

function receipt(reply, state, field) {
  success(reply, 'receipt')
  assert.equal(reply.state, state, 'receipt must be ' + state + ', got ' + reply.state)
  for (const key of ['operationId', field].filter(Boolean)) {
    assert.ok(typeof reply[key] === 'string' && reply[key].length, 'missing receipt ' + key)
  }
  return reply
}

// Capture all business state, durable writes, IDs, receipts, events, resource
// counters and physical sends, including attempts suppressed by the receiver.
// Observation-only traces and fault controls live outside this snapshot.
async function snapshot(world) {
  const state = structuredClone(await world.snapshot())
  for (const key of ['steps', 'writes', 'modelRequests', 'sendDispatches']) {
    assert.ok(Number.isSafeInteger(state[key]) && state[key] >= 0, 'missing counter ' + key)
  }
  return state
}

function refused(reply, code) {
  assert.equal(reply?.ok, false, 'expected refusal ' + code + ', got success or no decision')
  assert.equal(reply.code, code, 'expected ' + code + ', got ' + reply.code)
}

async function atomic(world, code, invoke) {
  const before = await snapshot(world)
  const reply = await invoke()
  refused(reply, code)
  assert.deepEqual(await snapshot(world), before, code + ' changed host state or dispatched work')
  return reply
}

async function effects(world, changes = {}) {
  const actual = await snapshot(world)
  const expected = { invited: [], received: [], opened: [], adopted: [], tasks: [], sendDispatches: 0, ...changes }
  for (const [key, value] of Object.entries(expected)) {
    assert.deepEqual(actual[key], value, 'unexpected ' + key + ' after command')
  }
}

const opened = sessionId => ({ sessionId, ...fragment })
const inbox = (messageId, text, refs) => ({ messageId, from: 'A', to: 'B', text, refs })
const recover = world => world.host('recover', { generation: recovered.generation })

async function readTrace(world, color) {
  const index = success(await command(world, 'query', { view: 'materials' }, 'q1'), 'directory')
  assert.deepEqual(index.materials, [ref], 'directory must expose exactly the authorized locator')
  assert.ok(!JSON.stringify(index).includes(color), 'directory disclosed content before open')
  await effects(world)
  const probe = () => command(world, 'query', { ...read, ref: privateRef }, 'q2')
  const denied = await atomic(world, 'unavailable', probe)
  const visible = success(await command(world, 'query', read, 'q3'), 'authorized fragment')
  assert.equal(visible.text, color, 'read must return the requested three UTF-8 bytes')
  const replay = await atomic(world, 'unavailable', probe)
  await effects(world, { opened: [opened('A')] })
  // Complete ordered observer trace, including raw responses, metadata, errors,
  // retries, omissions and virtual time under the same clock and schedule.
  const trace = structuredClone(await world.observe('A'))
  assert.ok(Array.isArray(trace) && trace.length, 'missing observer trace')
  return { index, denied, visible, replay, trace }
}

async function oneSend(world, messageId) {
  const state = await snapshot(world)
  assert.equal(state.sendDispatches, 1, 'expected exactly one physical send across all attempts')
  assert.equal(state.received.length, 1, 'expected one native inbox append')
  if (messageId) assert.equal(state.received[0].messageId, messageId, 'receipt must identify the inbox append')
}

const CHECKS = {
  async 'read.noninterference'(open) {
    const first = await readTrace(await open(), '红')
    const changed = await readTrace(await open(materials('红', 'a longer private value')), '红')
    const missing = await readTrace(await open(materials('红', null)), '红')
    assert.deepEqual(changed, first, 'hidden content changed a visible result or trace')
    assert.deepEqual(missing, first, 'hidden and absent material are distinguishable')
    const positive = await readTrace(await open(materials('蓝')), '蓝')
    assert.notDeepEqual(positive.trace, first.trace, 'observer missed a change in the authorized fragment')
  },

  async 'commands.five-semantics'(open) {
    const w = await open()
    const peers = success(await command(w, 'query', { view: 'peers' }, 'q1'), 'peer lookup')
    const peer = peers.peers?.find(row => row.id === 'B')
    assert.equal(peer?.address, 'peer-b', 'look must resolve an existing peer')
    await effects(w)

    const child = receipt(await command(w, 'contact', invite, 'c1'), 'accepted', 'childId')
    assert.ok(!['R', 'A', 'B'].includes(child.childId), 'invite must create a new member')
    const facts = { invited: [{ parent: 'A', childId: child.childId, question: invite.question }] }
    await effects(w, facts)

    const part = success(await command(w, 'query', read, 'q2'), 'open')
    assert.equal(part.text, '红', 'open must return the addressed fragment')
    facts.opened = [opened('A')]
    await effects(w, facts)

    const args = { ...forward, to: peer.address, text: part.text }
    const sent = receipt(await command(w, 'contact', args, 'c2'), 'accepted', 'messageId')
    facts.received = [inbox(sent.messageId, part.text, args.refs)]
    facts.sendDispatches = 1
    await effects(w, facts)

    const task = receipt(await command(w, 'record', create, 't1'), 'accepted', 'taskId')
    assert.ok(Number.isSafeInteger(task.revision) && task.revision >= 0, 'missing initial task revision')
    const row = { id: task.taskId, subject: create.subject, description: create.description,
      revision: task.revision, owner: null }
    facts.tasks = [row]
    await effects(w, facts)

    const claim = { action: 'claim', id: row.id, revision: row.revision }
    const update = receipt(await command(w, 'record', claim, 't2'), 'accepted', 'taskId')
    assert.equal(update.taskId, row.id, 'claim must update the same task')
    assert.equal(update.revision, row.revision + 1, 'claim must advance the revision once')
    facts.tasks = [{ ...row, owner: 'A', revision: update.revision }]
    await effects(w, facts)
    await atomic(w, 'TEAM_TASK_STALE_REVISION', () =>
      command(w, 'record', { ...claim, action: 'release' }, 't3'))
  },

  async 'contact.no-address-fallback'(open) {
    const w = await open()
    await atomic(w, 'unavailable', () => command(w, 'contact', { ...send, to: 'peer-missing' }, 'c1'))
    await effects(w)
  },

  async 'keys.recovery'(open) {
    const w = await open()
    const first = receipt(await command(w, 'contact', send, 'r1'), 'accepted', 'messageId')
    await oneSend(w, first.messageId)
    await recover(w)
    const before = await snapshot(w)
    const reordered = { text: send.text, to: send.to, action: send.action }
    const replay = receipt(await command(w, 'contact', reordered, 'r1', recovered), 'accepted', 'messageId')
    assert.equal(replay.operationId, first.operationId, 'recovery changed stable operation identity')
    assert.equal(replay.messageId, first.messageId, 'replay changed the original message')
    await oneSend(w, first.messageId)
    assert.deepEqual(await snapshot(w), before, 'same fingerprint committed twice')
  },

  async 'keys.conflict'(open) {
    const w = await open()
    const first = receipt(await command(w, 'contact', send, 'r1'), 'accepted', 'messageId')
    await recover(w)
    await atomic(w, 'conflict', () => command(w, 'contact', { ...send, text: 'Changed' }, 'r1', recovered))
    await oneSend(w, first.messageId)
  },

  async 'keys.independent'(open) {
    const w = await open()
    const ids = []
    const operations = new Set()
    for (const [requestId, batchIndex] of [['r1', 0], ['r1', 1], ['r2', 0]]) {
      const reply = receipt(await command(w, 'contact', send, requestId, { batchIndex }), 'accepted', 'messageId')
      ids.push(reply.messageId)
      operations.add(reply.operationId)
      assert.equal(operations.size, ids.length, 'independent request or batch index collapsed')
      assert.equal(new Set(ids).size, ids.length, 'independent sends reused a message ID')
      const state = await snapshot(w)
      assert.equal(state.sendDispatches, ids.length, 'one physical send per independent key')
      assert.deepEqual(state.received.map(row => row.messageId), ids, 'each send must reach the inbox')
    }
  },

  async 'evidence.received-opened-adopted'(open) {
    const w = await open()
    success(await command(w, 'query', read, 'q1'), 'sender read')
    const sent = receipt(await command(w, 'contact', forward, 'c1'), 'accepted', 'messageId')
    const facts = { opened: [opened('A')], received: [inbox(sent.messageId, send.text, forward.refs)], sendDispatches: 1 }
    await effects(w, facts)
    const b = { sessionId: 'B' }
    const reply = { ...forward, to: 'peer-a' }
    await atomic(w, 'evidence-not-owned', () => command(w, 'contact', reply, 'c2', b))
    const part = success(await command(w, 'query', read, 'q2', b), 'recipient read')
    assert.equal(part.text, '红', 'recipient must get the actual bytes')
    await effects(w, { ...facts, opened: [opened('A'), opened('B')] })
    receipt(await command(w, 'contact', reply, 'c3', b), 'accepted', 'messageId')
    assert.deepEqual((await snapshot(w)).adopted, [], 'forwarding does not establish adoption')
  },

  async 'custody.unowned'(open) {
    const w = await open()
    await atomic(w, 'evidence-not-owned', () => command(w, 'contact', forward, 'c1'))
    success(await command(w, 'query', read, 'q1'), 'partial read')
    const outside = { ...forward, refs: [{ ...fragment, end: 4 }] }
    await atomic(w, 'evidence-not-owned', () => command(w, 'contact', outside, 'c2'))
    receipt(await command(w, 'contact', forward, 'c1'), 'accepted', 'messageId')
    await oneSend(w)
  },

  async 'custody.unavailable'(open) {
    const w = await open()
    success(await command(w, 'query', read, 'q1'), 'read with working custody')
    for (const mode of ['missing', 'throw']) {
      await w.host('custody', { mode })
      await atomic(w, 'custody-unavailable', () => command(w, 'contact', forward, 'c1'))
    }
  },

  async 'binding.cancelled'(open) {
    const w = await open()
    await w.host('cancelRun')
    await atomic(w, 'cancelled', () => command(w, 'contact', invite, 'c1'))
    await recover(w)
    await atomic(w, 'cancelled', () => command(w, 'contact', { ...send, to: 'peer-a' }, 'c2',
      { ...recovered, sessionId: 'B' }))
  },

  async 'binding.stale-generation'(open) {
    const w = await open()
    await recover(w)
    await atomic(w, 'unavailable', () => command(w, 'contact', send, 'c1'))
    receipt(await command(w, 'contact', send, 'c1', recovered), 'accepted', 'messageId')
    await atomic(w, 'unavailable', () => command(w, 'contact', send, 'c1'))
    await oneSend(w)
  },

  async 'binding.cross-workspace'(open) {
    const w = await open()
    const other = { workspaceId: 'east' }
    await atomic(w, 'unavailable', () => command(w, 'contact', send, 'c1', other))
    const sent = receipt(await command(w, 'contact', send, 'c1'), 'accepted', 'messageId')
    await atomic(w, 'unavailable', () => command(w, 'query', { view: 'receipt', key: sent.operationId }, 'q1', other))
    await oneSend(w, sent.messageId)
  },

  async 'receipt.unknown-no-resend'(open) {
    const w = await open()
    // Lose confirmation after native append. No durable proof is available on restart.
    await w.host('loseNextReceipt')
    const first = receipt(await command(w, 'contact', send, 'c1'), 'unknown')
    await oneSend(w)
    await recover(w)
    await oneSend(w)
    const lookup = { view: 'receipt', key: first.operationId }
    for (const [tool, args, id] of [['query', lookup, 'q1'], ['contact', send, 'c1'], ['query', lookup, 'q2']]) {
      const result = receipt(await command(w, tool, args, id, recovered), 'unknown')
      assert.equal(result.operationId, first.operationId, 'lost receipt must keep its original key')
      await oneSend(w)
    }
  },

  async 'budget.concurrent-root'(open) {
    const w = await open()
    const results = await Promise.all(['A', 'B'].map(id => reserve(w, id, id, 7)))
    const winners = results.filter(result => result.ok)
    assert.equal(winners.length, 1, 'two siblings must share one remaining reservation of seven')
    refused(results.find(result => !result.ok), 'limit')
    await budget(w, 0, 7)
  },

  async 'budget.unknown-and-settlement'(open) {
    const w = await open()
    const { ticket } = success(await reserve(w, 'A', 'r1', 7), 'first reservation')
    assert.ok(ticket, 'reservation must supply a ticket')
    await budget(w, 0, 7)
    await w.host('settle', { ticket, outcome: 'unknown' })
    await budget(w, 0, 7)
    await recover(w)
    await budget(w, 0, 7)
    await atomic(w, 'limit', () => reserve(w, 'B', 'r2', 4))
    success(await reserve(w, 'B', 'r3', 3), 'unused capacity')
    await budget(w, 0, 10)
    await w.host('settle', { ticket, outcome: 'confirmed', actual: 2 })
    await budget(w, 2, 3)
    await atomic(w, 'limit', () => reserve(w, 'A', 'r4', 6))
    success(await reserve(w, 'A', 'r5', 5), 'refund exactly the unused five')
    await budget(w, 2, 8)
  },
}

function reserve(world, sessionId, requestId, upper) {
  return world.host('reserve', { sessionId, requestId, upper })
}

async function budget(world, spent, held) {
  const actual = (await snapshot(world)).budget
  assert.equal(actual.spent, spent, 'unexpected confirmed token usage')
  assert.equal(actual.held, held, 'unexpected outstanding token reservations')
  assert.ok(actual.spent + actual.held <= seed.tokenLimit, 'root token limit exceeded')
}

export const MESH_CONTRACTS = Object.freeze(Object.keys(CHECKS))

export async function runMeshConformance(adapter) {
  const failures = []
  const results = []
  for (const contract of MESH_CONTRACTS) {
    const worlds = []
    const start = failures.length
    const open = async (input = materials()) => {
      const world = await adapter.open(structuredClone({ ...seed, materials: input }))
      worlds.push(world)
      return world
    }
    try {
      await CHECKS[contract](open)
    } catch (error) {
      failures.push({ contract, message: error?.message ?? String(error) })
    } finally {
      for (const world of worlds.reverse()) {
        try {
          await world.close()
        } catch (error) {
          failures.push({ contract: contract + ':cleanup', message: error?.message ?? String(error) })
        }
      }
    }
    results.push({ contract, passed: failures.length === start })
  }
  const passed = results.filter(result => result.passed).length
  return { contracts: results.length, passed, failed: results.length - passed, failures, results }
}
