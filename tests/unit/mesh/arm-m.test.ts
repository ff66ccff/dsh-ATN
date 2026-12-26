import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { capabilities, MeshCommandCore, type HostActor, type HostGrant } from '../../../src/mesh/command-core.ts'
import { ResourceLedger } from '../../../src/mesh/ledger/index.ts'
import { modelTools } from '../../../src/mesh/protocol/index.ts'
import { surface } from '../../../experiments/mesh/prompt-lab.ts'
import {
  runMeshArm, type MeshHost, type ModelClient, type ModelOutput,
} from '../../../experiments/mesh/arm-m.ts'

const ref = { id: 'public', version: 'r1' }
const claim = { ...ref, start: 0, end: 3 }
const limits = { requests: 50, tokens: 5000, spawns: 12, concurrency: 16, elapsedMs: 5000, readBytes: 64 }
const call = { maxInputTokens: 60, maxOutputTokens: 40, maxCostMicroUsd: 10, maxResponseBytes: 4096 }
const usage = { inputTokens: 5, outputTokens: 3, costMicroUsd: 2 }
const reply = (output: ModelOutput) => ({ output, usage })
const finish = (text = 'done') => reply({ type: 'text', text })
const tool = (name: string, args: object) => reply({ type: 'tool-call', name, arguments: JSON.stringify(args) })
const invite = () => tool('contact', { action: 'invite', question: 'check' })
const send = (to: string) => tool('contact', { action: 'send', to, text: 'ok' })
const read = () => tool('query', { view: 'fragment', ref, bytes: 3 })

// A trusted, synchronous, public-only host. No model receives a HostCall or another member's history.
function fixture(complete: ModelClient['complete'], cost = 1000) {
  const root: HostActor = { id: 'root', rootId: 'root', runId: 'test', workspaceId: 'w', grantEpoch: 1, generation: 'g' }
  const actor = (id: string) => ({ ...root, id })
  const grant = (actorId: string): HostGrant => ({
    actorId, workspaceId: 'w', generation: 'g', grantEpoch: 1,
    capabilities, readable: [ref], shareable: [ref],
  })
  const core = new MeshCommandCore({
    ...root, actors: [root], grants: [grant(root.id)], budgetLimit: 50,
    materials: [{ workspaceId: 'w', ref, text: '甲' }],
  })
  const ledger = new ResourceLedger({ limits: {
    requests: 50, tokens: 5000, externalCost: cost, childSlots: 12, derivations: 12,
  } })
  const history = new Map<string, string[]>([['root', ['root']]])
  const answers: string[] = []
  let sequence = 0
  const host: MeshHost = {
    root, ledger,
    next(id) {
      return {
        call: { actor: actor(id), grant: grant(id), operation: { requestId: 'req' + ++sequence, batchIndex: 0, upperBound: 1 } },
        messages: history.get(id)!.map(content => ({ role: 'user', content })),
      }
    },
    permit(bound, channel, value) {
      return bound.actor.grantEpoch === 1 && !JSON.stringify(value).includes('[source:unowned@r1]')
    },
    commit(bound, decision, remaining) {
      const id = bound.actor.id
      if (decision.command === 'finish') {
        if (id === root.id) answers.push(decision.text)
        return { ok: true, resultBytes: 0 }
      }
      if (decision.command === 'query' && decision.view === 'fragment' && remaining.readBytes < 3) {
        return { ok: false, code: 'budget-exceeded' }
      }
      const result = core.execute(bound, decision)
      if (!result.ok) return result
      assert.equal(result.replay, false)
      let peer: string | undefined
      let readBytes = 0
      const value = result.value
      if (value && 'kind' in value && value.kind === 'invite') {
        peer = 'p' + history.size
        core.rotateActor(actor(peer), grant(peer))
        history.set(peer, [peer, value.question])
      } else if (value && 'kind' in value && value.kind === 'send') {
        peer = value.to
        history.get(peer)!.push(value.text)
      } else if (value && 'ref' in value) {
        readBytes = Buffer.byteLength(value.text)
      }
      const feedback = JSON.stringify({ peer, value })
      history.get(id)!.push(feedback)
      return { ok: true, peer, readBytes, resultBytes: Buffer.byteLength(feedback) }
    },
  }
  return { host, core, ledger, answers, history, input: { host, client: { complete }, limits, seed: 17, call } }
}

test('the root can answer immediately without a mandatory query, board, or delegation', async () => {
  const f = fixture(async request => {
    assert.equal(request.model, 'ccs-pirte-copy/gpt-6.3-astra')
    assert.equal(request.reasoning, 'max')
    assert.equal(request.seed, 17)
    assert.equal(request.parallelToolCalls, false)
    assert.equal(request.maxOutputTokens, call.maxOutputTokens)
    assert.deepEqual(request.tools, modelTools)
    assert.deepEqual(request.messages, [
      { role: 'system', content: surface('C3').prompt }, { role: 'user', content: 'root' },
    ])
    return finish('private answer')
  })
  const result = await runMeshArm(f.input)
  assert.equal(result.status, 'submitted')
  assert.equal(result.layout, 'C3')
  assert.deepEqual(f.answers, ['private answer'])
  assert.equal(result.usage.requests, 1)
  assert.equal(result.usage.tokens, 8)
  assert.equal(result.costMicroUsd, 2)
  assert.equal(result.usage.spawns, 0)
  assert.equal(result.trace.length, 1)
  assert.doesNotMatch(JSON.stringify(result), /private answer/)
})

test('model decisions drive reads, record, invitations, lateral delivery, reply and convergence', async () => {
  let roots = 0
  const f = fixture(async ({ messages }) => {
    const member = messages[1].content
    if (member === 'root') {
      switch (++roots) {
        case 1: return tool('query', { view: 'materials' })
        case 2: return tool('record', { action: 'create', subject: 'audit', description: 'optional' })
        case 3: return invite()
        case 4: return invite()
        case 5: return send('p1')
        default:
          if (messages.some(row => row.content === 'answer from peer')) return finish('chosen answer')
          await delay(1)
          return tool('query', { view: 'peers' })
      }
    }
    if (!messages.some(row => row.content === 'ok' || row.content === 'checked')) return finish()
    if (member === 'p2' && messages.some(row => row.content.includes('answer from peer'))) return finish()
    if (member === 'p2') return tool('contact', { action: 'send', to: 'root', text: 'answer from peer' })
    if (!messages.some(row => row.content.includes('甲'))) return read()
    if (messages.some(row => row.content.includes('checked'))) return finish()
    return tool('contact', { action: 'send', to: 'p2', text: 'checked', refs: [claim] })
  })
  const result = await runMeshArm(f.input)
  assert.equal(result.status, 'submitted')
  assert.deepEqual(f.answers, ['chosen answer'])
  assert.equal(f.core.snapshot().tasks.length, 1)
  assert.equal(result.usage.spawns, 2)
  assert.equal(result.usage.readBytes, 3)
  assert.equal(f.history.get('p2')!.some(row => row.includes('甲')), false)
  assert.equal(result.usage.tokens, result.usage.requests * 8)
  assert.equal(result.costMicroUsd, result.usage.requests * 2)
  const models = result.trace.filter(row => row.kind === 'model')
  assert.equal(models.length, result.usage.requests)
  assert.ok(models.every(row => row.usage?.inputTokens === 5 && row.usage.outputTokens === 3 &&
    row.requestBytes > 0 && row.responseBytes > 0 && row.elapsedMs >= 0))
  const tools = result.trace.filter(row => row.kind === 'tool')
  assert.equal(tools.length, f.core.snapshot().receipts.length)
  assert.ok(tools.some(row => row.op === 'query.fragment' && row.readBytes === 3 && row.resultBytes > 0))
  assert.ok(tools.some(row => row.op === 'record.create'))
  const messages = result.trace.filter(row => row.kind === 'communication')
  assert.deepEqual(messages.map(row => [row.op, row.from, row.to]), [
    ['invite', 0, 1], ['invite', 0, 2], ['send', 0, 1], ['send', 1, 2], ['send', 2, 0],
  ])
  assert.equal(messages[3].refs, 1)
  assert.equal(messages[3].bytes, 7)
  assert.doesNotMatch(JSON.stringify(result), /chosen answer|checked|answer from peer|甲|audit|req1/)
})

test('strict decoding and custody reject before any tool effect or submission, retaining physical usage', async () => {
  for (const response of [
    tool('contact', { action: 'invite', question: 'check', actor: 'p1' }),
    tool('query', { view: 'peers', command: 'query' }),
    reply({ type: 'tool-call', name: 'query', arguments: '{"view":"tasks","view":"peers"}' }),
    tool('contact', { action: 'send', to: 'root', text: 'ok', refs: [claim] }),
    tool('contact', { action: 'invite', question: '[source:unowned@r1]' }),
    finish('[source:unowned@r1]'),
  ]) {
    const f = fixture(async () => response)
    const before = f.core.snapshot()
    const result = await runMeshArm(f.input)
    assert.equal(result.status, 'refused')
    assert.equal(result.usage.requests, 1)
    assert.equal(result.usage.tokens, 8)
    assert.equal(result.costMicroUsd, 2)
    assert.equal(result.usage.spawns, 0)
    assert.deepEqual(f.core.snapshot(), before)
    assert.deepEqual(f.answers, [])
    assert.doesNotMatch(JSON.stringify(result), /unowned|check|req1/)
  }
})

test('the model gate and stable host operation identity are mandatory even across invocations', async () => {
  let sent = 0
  const f = fixture(async () => { sent++; return invite() })
  const next = f.host.next
  f.host.next = id => {
    const context = next(id)
    return { ...context, call: { ...context.call, operation: { requestId: 'same', batchIndex: 0, upperBound: 1 } } }
  }
  const permit = f.host.permit
  f.host.permit = () => false
  assert.equal((await runMeshArm(f.input)).usage.requests, 0)
  assert.equal(sent, 0)
  f.host.permit = permit
  const first = await runMeshArm({ ...f.input, limits: { ...limits, requests: 1, concurrency: 1 } })
  assert.equal(first.usage.requests, 1)
  assert.equal(first.usage.spawns, 1)
  const second = await runMeshArm(f.input)
  assert.equal(second.status, 'refused')
  assert.equal(second.usage.requests, 0)
  assert.equal(sent, 1)
  assert.equal(f.core.snapshot().effects.length, 1)
})

test('cell and host bounds stop before dispatch or commit including in-flight reservations', async () => {
  for (const [changes, response, expected] of [
    [{ requests: 0 }, invite(), 0], [{ tokens: 99 }, invite(), 0],
    [{ spawns: 0 }, invite(), 1], [{ readBytes: 2 }, read(), 1],
    [{ readBytes: 2 }, tool('query', { view: 'fragment', ref }), 1],
  ] as const) {
    const f = fixture(async () => response)
    const result = await runMeshArm({ ...f.input, limits: { ...limits, ...changes } })
    assert.equal(result.status, 'over-budget')
    assert.equal(result.usage.requests, expected)
    assert.equal(f.core.snapshot().receipts.length, 0)
  }
  const cheap = fixture(async () => finish(), 9)
  assert.equal((await runMeshArm(cheap.input)).usage.requests, 0)
  const f = fixture(async ({ messages }) => {
    if (messages[1].content === 'root') return invite()
    await delay(5)
    return finish()
  })
  const result = await runMeshArm({ ...f.input, limits: { ...limits, tokens: 120 } })
  assert.equal(result.status, 'over-budget')
  assert.equal(result.usage.requests, 2)
  assert.equal(result.usage.tokens, 16)
  assert.equal(f.ledger.snapshot().spent.tokens, 16)
  assert.equal(f.ledger.snapshot().held.tokens, 0)
})

test('parallel cells share eight physical slots and each honors its own smaller limit', async () => {
  let active = 0, peak = 0
  function start(concurrency: number) {
    let invited = 0
    const f = fixture(async ({ messages }) => {
      active++
      peak = Math.max(peak, active)
      try {
        if (messages[1].content === 'root' && invited++ < 10) return invite()
        await delay(5)
        return finish()
      } finally { active-- }
    })
    return runMeshArm({ ...f.input, limits: { ...limits, concurrency } })
  }
  const results = await Promise.all([start(16), start(2), start(10)])
  assert.ok(peak > 1 && peak <= 8)
  assert.equal(active, 0)
  for (const [index, result] of results.entries()) {
    assert.equal(result.status, 'submitted')
    assert.equal(result.usage.spawns, 10)
    assert.ok(result.usage.concurrency <= (index === 1 ? 2 : 8))
    assert.equal(result.trace.filter(row => row.kind === 'model').length, result.usage.requests)
  }
})

test('unknown transport usage consumes the reservation and cannot emit errors or retry', async () => {
  const f = fixture(async () => { throw new Error('hidden failure') })
  const result = await runMeshArm(f.input)
  assert.equal(result.status, 'unknown')
  assert.equal(result.usage.tokens, 100)
  assert.equal(result.usage.requests, 1)
  assert.equal(result.costMicroUsd, null)
  assert.equal(f.ledger.snapshot().spent.externalCost, 10)
  assert.equal(f.ledger.snapshot().reservations[0].state, 'unknown')
  assert.doesNotMatch(JSON.stringify(result), /hidden failure/)
})

test('cancellation drains in-flight calls without publishing late tools or answers', async () => {
  const stop = new AbortController()
  const f = fixture(async (_, signal) => {
    stop.abort()
    assert.equal(signal.aborted, true)
    return invite()
  })
  const result = await runMeshArm({ ...f.input, signal: stop.signal })
  assert.equal(result.status, 'cancelled')
  assert.equal(result.usage.requests, 1)
  assert.equal(result.usage.tokens, 8)
  assert.equal(f.core.snapshot().effects.length, 0)
  assert.equal((await runMeshArm({ ...f.input, signal: stop.signal })).usage.requests, 0)
  const late = fixture(async () => { await delay(15); return finish() })
  const timed = await runMeshArm({ ...late.input, limits: { ...limits, elapsedMs: 5 } })
  assert.equal(timed.status, 'timeout')
  assert.deepEqual(late.answers, [])
})

test('a mismatched grant or unusable stable key blocks even a tool-free dispatch', async () => {
  for (const damage of ['actor', 'grantEpoch', 'request', 'bound']) {
    const f = fixture(async () => finish())
    const next = f.host.next
    f.host.next = id => {
      const { call, messages } = next(id)
      const grant = { ...call.grant }
      const operation = { ...call.operation }
      if (damage === 'actor') grant.actorId = 'other'
      if (damage === 'grantEpoch') grant.grantEpoch++
      if (damage === 'request') operation.requestId = 'invalid id'
      if (damage === 'bound') operation.upperBound = Infinity
      return { messages, call: { ...call, grant, operation } }
    }
    const result = await runMeshArm(f.input)
    assert.equal(result.status, 'refused')
    assert.equal(result.usage.requests, 0)
    assert.deepEqual(f.answers, [])
  }
})

test('submission cannot mask a late sibling overrun or unconfirmed metering', async () => {
  for (const unknown of [false, true]) {
    let first = true
    const f = fixture(async ({ messages }) => {
      if (first) { first = false; return invite() }
      if (messages[1].content === 'root') return finish()
      await delay(5)
      if (unknown) throw new Error('unconfirmed')
      return { ...finish(), usage: { ...usage, outputTokens: 45 } }
    })
    const result = await runMeshArm(f.input)
    assert.equal(result.status, unknown ? 'unknown' : 'over-budget')
    assert.equal(result.usage.requests, 3)
    assert.equal(result.usage.tokens, unknown ? 116 : 66)
    assert.equal(result.costMicroUsd, unknown ? null : 6)
    assert.equal(f.ledger.snapshot().held.tokens, 0)
  }
})

test('missing final confirmation and lost tool receipts are never successful or retried', async () => {
  const missing = fixture(async () => finish())
  missing.host.commit = () => ({ ok: true } as ReturnType<MeshHost['commit']>)
  assert.equal((await runMeshArm(missing.input)).status, 'unknown')
  const lost = fixture(async () => invite())
  lost.host.commit = () => { throw Error('private') }
  const result = await runMeshArm(lost.input)
  assert.equal(result.status, 'unknown')
  assert.equal(result.usage.requests, 1)
  assert.equal(result.trace.find(row => row.kind === 'tool')?.result, 'unknown')
  assert.doesNotMatch(JSON.stringify(result), /private/)
})

test('the runner gets a separate stable call id, never as model content, with detailed usage if measured', async () => {
  const ids: string[] = []
  const meter = { ...usage, cacheReadTokens: 2, cacheWriteTokens: 1, reasoningTokens: 1 }
  for (let trial = 0; trial < 2; trial++) {
    let sent = 0
    const f = fixture(async (request, _, id) => {
      ids.push(id)
      assert.match(id, /^[a-f0-9]{64}$/)
      assert.doesNotMatch(JSON.stringify(request), new RegExp(id + '|req1'))
      return { ...(++sent === 1 ? tool('query', { view: 'peers' }) : finish()), usage: meter }
    })
    const result = await runMeshArm(f.input)
    assert.equal(result.status, 'submitted')
    assert.equal(result.usage.tokens, 16)
    assert.deepEqual(result.trace.find(row => row.kind === 'model')?.usage, meter)
    assert.ok(!JSON.stringify(result).includes(ids[0]))
  }
  assert.deepEqual(ids.slice(0, 2), ids.slice(2))
  assert.notEqual(ids[0], ids[1])
})

test('invalid usage subdivisions cannot authorize publication or return the reservation', async () => {
  for (const detail of [{ cacheReadTokens: 4, cacheWriteTokens: 2 }, { reasoningTokens: 4 }]) {
    const f = fixture(async () => ({ ...finish(), usage: { ...usage, ...detail } }))
    const result = await runMeshArm(f.input)
    assert.equal(result.status, 'unknown')
    assert.equal(result.costMicroUsd, null)
    assert.equal(f.ledger.snapshot().spent.tokens, 100)
    assert.deepEqual(f.answers, [])
  }
})
