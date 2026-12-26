import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import { boot, loader, manifest, type FixtureScope } from './kernel.ts'
import { A, B, body, play, pointer } from './peer-kernel.ts'
import { tree } from './tree-kernel.ts'

function sequence(events: readonly SessionEvent[], session = 'root') {
  return events.map(({ seq, type }) => ({ session, seq, type }))
}

// Observe the published queue path, including disk *before* the first response chunk.
// A snapshot() here would itself force a flush and invalidate the checkpoint observation.
async function turn(t: FixtureScope, owned: boolean) {
  const k = await boot(t)
  await k.ctx.plugin(await import('@deepseek-ai/dsh-session-checkpoint-policy'))
  const agent = k.ctx.agents.get(SessionId('root'))!
  k.enqueue()
  await k.run({ call: { name: 'mesh_look', args: { view: 'materials' } } },
    { call: { name: 'mesh_open', args: { ref: owned ? loader : manifest } } })
  k.enqueue()
  const before = await k.snapshot()
  assert.deepEqual(before.operations.reads, [owned ? 'loader@1' : 'manifest@1'])
  assert.equal(before.inbox.turn.length, 1)
  const paths = Object.keys(before.files)
  assert.equal(paths.length, 1)
  const statuses: string[] = []
  let claims = 0
  k.ctx.on('agent/status', ({ status }) => { statuses.push(status) })
  k.ctx.on('agent/inbox/claimed', () => { claims++ })
  let providerDiskSeq: number | undefined
  k.model.respond = async () => {
    assert.equal(providerDiskSeq, undefined)
    const log = await readFile(paths[0], 'utf8')
    providerDiskSeq = JSON.parse(log.trimEnd().split('\n').at(-1)!).seq
    return {
      text: ['Check ', '[source:load', 'er@1]'],
      call: { name: 'fixture_deliver', args: { text: 'release', refs: [loader] } },
    }
  }
  await k.run()
  const after = await k.snapshot()
  assert.deepEqual(k.errors, [])
  assert.equal(after.requests - before.requests, 1)
  assert.ok(Number.isSafeInteger(providerDiskSeq))
  const durable = after.files[paths[0]].trimEnd().split('\n').slice(1).map(line => JSON.parse(line))
  assert.deepEqual(durable, after.history)
  const events = sequence(after.history.slice(before.history.length))
  return {
    events, beforeSeq: before.history.at(-1)!.seq, providerDiskSeq,
    statusChanges: statuses.length, running: statuses.includes('running'), claims,
    steps: after.steps - before.steps, pending: after.inbox.turn.length,
    rawChunks: after.stream - before.stream, frames: after.frames - before.frames,
    deliveries: after.operations.deliveries.length, dispatches: k.dispatches.length,
    explicitAtomicApi: 'runAtomicTurn' in agent && typeof agent.runAtomicTurn === 'function',
  }
}

async function admission(t: FixtureScope) {
  const control = await turn(t, true)
  assert.equal(control.dispatches, 1)
  assert.equal(control.deliveries, 1)
  assert.equal(control.steps, 1)
  assert.ok(control.events.some(e => e.type === 'turn/end'))
  const { events, ...negative } = await turn(t, false)
  return { events, evidence: { ...negative, ownedDeliveries: control.deliveries } }
}

async function peers(t: FixtureScope, scenario: 'race' | 'history' | 'idempotency') {
  const k = await play(t, { scenario, cold: scenario === 'race' })
  const recipientSession = k.starts.find(s => s.name === A)!.id
  if (scenario === 'history') {
    const events = k.events.filter(e => e.session === recipientSession)
      .map(({ session, seq, type }) => ({ session, seq, type }))
    const read = k.results.find(r => r.name === A && !r.error && r.value.includes(body))
    assert.ok(k.revoked && k.revokedAt && read)
    const attempts = k.historyAttempts.filter(r => r.name === A)
    const exposed = attempts.filter(r => r.input.includes(body))
    const provider = k.requests.filter(r => r.name === A && r.at > k.revokedAt!)
    return { events, evidence: {
      revokedAt: k.revokedAt, readSeq: read.seq, attempts: attempts.length, middlewareBodies: exposed.length,
      blockedAttempts: attempts.filter(r => r.blocked).length, blockedBodies: exposed.filter(r => r.blocked).length,
      providerRequests: provider.length, providerBodies: provider.filter(r => r.input.includes(body)).length,
    } }
  }
  const sender = k.starts.find(s => s.name === B)!.id
  // Count Session writes independently of live notifications. A missing notification cannot hide a write.
  const insertions = k.insertions.filter(i => i.session === recipientSession && i.sender === sender)
  const notices = k.direct.filter(m => m.from === B && m.to === A)
  const receiptsMatch = isDeepStrictEqual(insertions.map(i => i.id), notices.map(m => m.id))
  const events = k.events.filter(e => e.session === recipientSession || e.session === sender)
    .map(({ session, seq, type }) => {
      const insertion = insertions.find(i => i.session === session && i.seq === seq)
      return insertion ? { session, seq, type, acceptedFrom: insertion.sender } : { session, seq, type }
    })
  const delivery = { recipientSession, acceptedSeq: insertions[0]?.seq ?? null, notifications: notices.length, receiptsMatch }
  if (scenario === 'race') {
    const starts = k.starts.filter(s => s.name === A)
    assert.equal(starts.length, 2)
    assert.equal(starts[0].id, starts[1].id)
    assert.notEqual(starts[0].run, starts[1].run)
    assert.ok(k.revoked && k.revokedAt && k.results.some(r => r.name === B && r.value.includes(body)))
    assert.ok([...insertions, ...notices].every(m => m.at > k.revokedAt!))
    return { events, evidence: {
      ...delivery, revokedAt: k.revokedAt, activations: starts.length,
      acceptedAfterRevoke: insertions.length, firstAcceptedAt: insertions[0]?.at ?? 0,
    } }
  }
  const calls = k.emitted.filter(c => c.name === 'mesh_send' && JSON.parse(c.argumentsDelta).key === 'same-key')
  assert.equal(calls.length, 3)
  const results = calls.map(c => {
    const matches = k.results.filter(r => r.name === B && r.callId === c.id)
    assert.equal(matches.length, 1)
    return matches[0]
  })
  return { events, evidence: {
    ...delivery, attempts: calls.length, deliveries: insertions.length,
    sameReceipt: insertions.length > 0 && results.slice(0, 2).every(r =>
      !r.error && isDeepStrictEqual(r.meta, { kind: 'accepted', messageId: insertions[0].id })),
    originalOnly: notices.length > 0 && notices.every(m => m.content.includes(pointer)),
    conflict: results[2].error && results[2].value.includes('idempotency-conflict'),
  } }
}

async function capacity(t: FixtureScope) {
  const k = await tree(t)
  const race = await Promise.allSettled([k.root, k.peer].map((agent, i) =>
    k.invite(agent, 'request-2/' + i, 'Inspect the loader.')))
  const occupied = k.running()
  const children = k.ctx.agents.list().filter(agent => agent.id !== k.root.id)
  const limitRefusals = race.filter(r => r.status === 'rejected' && r.reason instanceof Error &&
    r.reason.message === 'limit reached').length
  await k.settle()
  const { starts, requests } = k.effects()
  const childrenIds = new Set(children.map(child => child.id))
  const dispatched = k.model.requests.map(r => r.sessionId)
  const childRequests = dispatched.filter(id => id && childrenIds.has(id))
  const rootRequests = dispatched.filter(id => id === k.root.id).length
  const rootStepSeqs = (await k.root.session.readEvents()).filter(e => e.type === 'step/start').map(e => e.seq)
  const events = (await Promise.all(children.map(async agent =>
    sequence(await agent.session.readEvents(), agent.id)))).flat()
  return { events, evidence: {
    contenders: race.length, admitted: race.filter(r => r.status === 'fulfilled').length, limitRefusals,
    peak: k.peak(), occupied, starts, requests, completed: k.completed(),
    servedChildren: new Set(childRequests).size, childRequests: childRequests.length, rootRequests, rootStepSeqs,
  } }
}

async function lateWake(t: FixtureScope) {
  const k = await tree(t)
  k.stop.abort()
  assert.equal(await k.settle(), 'aborted')
  assert.equal(await k.mesh.drainResult, 'drained')
  assert.equal(k.running(), 0)
  assert.equal(k.root.inbox.nextTurn.length, 0)
  assert.equal(k.root.inbox.nextStep.length, 1)
  assert.equal(k.root.inbox.nextStep[0].source.kind, 'subagent-settled')
  const offset = k.root.session.seq
  const requests = k.model.requests.length
  k.root.wake()
  await k.root.whenIdle()
  await k.ctx.sessionPersistence.flush()
  const events = sequence(await k.root.session.readEvents(offset))
  return { events, evidence: { beforeSeq: offset - 1, drained: true, lateRequests: k.model.requests.length - requests } }
}

async function receipt(t: FixtureScope) {
  const k = await boot(t)
  const root = k.ctx.agents.get(SessionId('root'))!
  await k.ctx.agentTeams.setEnabled(root, true)
  let injections = 0
  const remove = k.ctx.on('session/flush', () => { injections++; throw new Error('fixture flush failure') })
  const offset = root.session.seq
  const [result] = await Promise.allSettled([k.ctx.agentTeams.createTask(root, {
    subject: 'Receipt probe', description: 'Synthetic operation',
  })])
  remove()
  assert.ok(injections > 0)
  const visible = k.ctx.agentTeams.listTasks(root).length
  const unconfirmed = result.status === 'rejected' && result.reason?.code === 'TEAM_TASK_PERSISTENCE_UNCONFIRMED'
  if (result.status === 'rejected' && !unconfirmed) throw result.reason
  const snapshot = await k.snapshot()
  const events = sequence(snapshot.history.slice(offset))
  const persisted = Object.values(snapshot.files)[0].trimEnd().split('\n').slice(1)
    .filter(line => JSON.parse(line).type === 'team/task').length
  return { events, evidence: { injections, unconfirmed, visible, persisted } }
}

const probes = {
  H01: admission, H02: admission,
  H03: async (t: FixtureScope) => (await import('./host-observation.ts')).workspaces(t),
  H04: (t: FixtureScope) => peers(t, 'race'),
  H05: (t: FixtureScope) => peers(t, 'history'),
  H06: capacity, H07: lateWake,
  H08: async (t: FixtureScope) => (await import('./host-observation.ts')).authentication(t),
  H09: async (t: FixtureScope) => (await import('./host-observation.ts')).history(t),
  H10: (t: FixtureScope) => peers(t, 'idempotency'),
  H11: receipt,
}

export async function probe(id: keyof typeof probes) {
  const cleanup: (() => Promise<void>)[] = []
  try {
    return await probes[id]({ after(fn) { cleanup.unshift(fn) } })
  } finally {
    await Promise.all(cleanup.map(fn => fn()))
  }
}
