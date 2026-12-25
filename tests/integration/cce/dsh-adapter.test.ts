/**
 * CCE DSH adapter integration tests: live Harness kernel, root Session journal,
 * client projection, subagent/Agent Teams isolation, and conservative usage.
 *
 * @module dsh-atn/tests/integration/cce/dsh-adapter
 */
import { strict as assert } from 'node:assert'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { z } from 'zod'
import type { Agent } from '@deepseek-ai/dsh-agent'
import TeamService from '@deepseek-ai/dsh-agent-team'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import {
  LlmAdapter,
  type GenerateOptions,
  type LlmResolvedModelInfo,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { checkSessionLog, SessionId, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { Session as StoredSession, appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import * as SpawnInProcess from '@deepseek-ai/dsh-subagent-spawn-in-process'
import WorkingDirectoryService from '@deepseek-ai/dsh-working-directory'
import type { PeerId, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import {
  CceError,
  commandId,
  contractId,
  eventSchema,
  missionId,
  principalId,
  type Action,
  type CceCommand,
  type CceErrorCode,
  type LabelSet,
  type ModelUsage,
  type Principal,
} from '../../../src/cce/protocol.ts'
import { InMemoryJournal } from '../../../src/cce/journal.ts'
import { InMemoryEvidenceStore } from '../../../src/cce/evidence.ts'
import { CceRuntime } from '../../../src/cce/runtime.ts'
import { Policy } from '../../../src/cce/policy.ts'
import { CceDshAdapter } from '../../../src/cce/dsh-adapter.ts'
import {
  bootKernel,
  createHostAgent,
  drive,
  type Kernel,
} from '../../fixtures/kernel.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    'cce-test-guest': { readonly kind: 'cce-test-guest' }
  }
}

const host: Principal = { id: principalId('host'), kind: 'human', displayName: 'Host', epoch: 0 }
const permissiveLabels: LabelSet = { confidentiality: 0, integrity: 100 }

function hasErrorCode(code: CceErrorCode): (error: unknown) => boolean {
  return (error) => {
    assert.ok(error instanceof CceError)
    assert.equal(error.code, code)
    return true
  }
}

function registerCommand(principal: Principal, id: string) {
  return { type: 'principal.register' as const, id: commandId(id), at: 0, principal }
}

function makeMission(overrides: Partial<Extract<CceCommand, { type: 'mission.create' }>> = {}) {
  return {
    type: 'mission.create' as const,
    id: commandId('command-mission'),
    at: 0,
    missionId: missionId('mission-1'),
    objective: 'Ship the vertical slice',
    successCriteria: 'Adapter integration tests pass',
    constraints: 'No paid model calls',
    budget: 100,
    deadlineAt: 1_000,
    contracts: [{
      id: contractId('contract-1'),
      description: 'Implement the adapter',
      budget: 100,
      deadlineAt: 1_000,
    }],
    ...overrides,
  }
}

async function setupRuntime() {
  const journal = new InMemoryJournal()
  await journal.append(registerCommand(host, 'seed-host'), host.id)
  const evidence = new InMemoryEvidenceStore()
  const runtime = new CceRuntime(journal, evidence, { now: () => 100 })
  let capabilityCounter = 0
  const grant = async (
    action: Action,
    resource: string,
    principal: Principal,
    labels: LabelSet = permissiveLabels,
  ) => {
    capabilityCounter += 1
    return runtime.admit({
      type: 'capability.issue',
      id: commandId(`command-capability-${capabilityCounter}`),
      at: 0,
      capability: {
        id: `capability-${capabilityCounter}`,
        issuer: host.id,
        principal: principal.id,
        action,
        resource,
        labels,
        expiresAt: 1_000,
        epoch: principal.epoch,
        caveats: [],
      },
    }, host.id)
  }
  return { journal, evidence, runtime, grant }
}

async function persistedClone(kernel: Kernel, session: Session): Promise<StoredSession> {
  await kernel.ctx.sessions.flush(session)
  await using persisted = await kernel.ctx.sessionPersistence.open(session.id, 'read')
  const stored = await persisted.read()
  const restoredData = new ArraySessionData(checkSessionLog(
    session.id,
    persisted.header,
    stored.events,
    persisted.inheritedEventCount,
    stored.eventState,
  ))
  return StoredSession.fromData(restoredData, { mode: 'restore' })
}

async function loadCollaboration(kernel: Kernel): Promise<void> {
  await kernel.ctx.plugin(LocalFileSystem, { cwd: kernel.scratch })
  await kernel.ctx.plugin(WorkingDirectoryService, { defaultDirectory: kernel.scratch })
  await kernel.ctx.plugin(SubagentRuntime)
  await kernel.ctx.plugin(SpawnInProcess)
  await kernel.ctx.plugin(TeamService)
}

class BlockingModel extends LlmAdapter {
  private release!: () => void
  private readonly gate = new Promise<void>((resolve) => { this.release = resolve })

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model })
  }

  unblock(): void {
    this.release()
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    await this.gate
    options.signal?.throwIfAborted()
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'Blocked fixture' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Blocked fixture' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

test('maps a live subagent to its Principal and journals accepted events on the root Session', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-cce-adapter-'))
  const kernel = await bootKernel(scratch)
  const blockingModel = new BlockingModel()
  kernel.ctx.llm.registerAdapter(['atn-block'], blockingModel)
  let adapter: CceDshAdapter | undefined
  t.after(async () => {
    blockingModel.unblock()
    await adapter?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)

  const root = await createHostAgent(kernel, 'root-session')
  const childId = SessionId('child-session')
  const activation = await kernel.ctx.subagents.startActivation({
    provider: 'spawn',
    label: 'Worker',
    name: 'worker',
    childId,
    parent: root,
    prompt: [{ type: 'text', text: 'Work on the CCE slice.' }],
    signal: new AbortController().signal,
    delivery: 'caller',
    agentOptions: { provider: 'atn-block', model: 'deterministic' },
  })
  const child = kernel.ctx.agents.get(childId)
  assert.ok(child)

  const rootPrincipal: Principal = {
    id: principalId(root.id), kind: 'agent', displayName: 'lead', epoch: 0,
  }
  const childPrincipal: Principal = {
    id: principalId(child.id), kind: 'agent', displayName: 'worker', epoch: 0,
  }
  const { journal, runtime, grant } = await setupRuntime()
  await runtime.registerPrincipal(registerCommand(rootPrincipal, 'register-root'), host.id)
  await runtime.registerPrincipal(registerCommand(childPrincipal, 'register-child'), host.id)
  await grant('mission.create', 'mission-1', childPrincipal)
  await grant('budget.reserve', 'mission-1', childPrincipal)
  await grant('mission.create', 'mission-stale', childPrincipal)
  await grant('mission.create', 'mission-overlap', childPrincipal)
  await grant('mission.create', 'mission-guest', childPrincipal)

  await kernel.ctx.agentTeams.setEnabled(root, true)
  await kernel.ctx.agentTeams.createTask(root, { subject: 'Shared task', description: 'Not CCE authority' })
  assert.equal((await kernel.ctx.agentTeams.listTasks(root)).length, 1)

  const rootCceEvents: SessionEvent[] = []
  const childCceEvents: SessionEvent[] = []
  kernel.ctx.on('session/event', (session, event) => {
    if (pluginRecordOf(event)?.type !== 'plugin:cce/event') return
    if (session === root.session) rootCceEvents.push(event)
    if (session === child.session) childCceEvents.push(event)
  })

  const conflictingUsage = await kernel.ctx.sessionProjections.register({
    key: 'cceProviderUsage',
    stateVersion: 999,
    stateSchema: z.null(),
    init: () => null,
    apply: () => null,
  })
  adapter = new CceDshAdapter(kernel.ctx, runtime)
  await assert.rejects(adapter.attachSession(root.session), /stateVersion/)
  assert.equal(kernel.ctx.sessionProjections.snapshot(root.session, ['cce']).values.cce, undefined)
  await conflictingUsage.dispose()
  await adapter.attachSession(root.session)
  assert.deepEqual(adapter.principalOf(child), childPrincipal)
  assert.equal(adapter.providerUsage(root.session), undefined)
  assert.throws(() => adapter?.snapshot(child.session), hasErrorCode('invalid-request'))
  assert.throws(() => adapter?.events(child.session, 0), hasErrorCode('invalid-request'))
  await assert.rejects(adapter.attachSession(child.session), hasErrorCode('invalid-request'))

  const command = makeMission()
  const admission = await adapter.admitFromAgent(child, command)
  assert.equal(admission.event.actor, childPrincipal.id)
  assert.equal(admission.event.at, 100)
  assert.deepEqual(adapter.snapshot(root.session), runtime.snapshot())
  assert.deepEqual(adapter.events(root.session, 0), journal.events())
  assert.deepEqual(adapter.events(root.session, 1), journal.events().slice(1))
  assert.throws(() => adapter?.events(root.session, -1), hasErrorCode('invalid-request'))

  const loggedEvent = rootCceEvents.find((event) => {
    const record = pluginRecordOf(event)
    if (record?.type !== 'plugin:cce/event') return false
    const parsed = eventSchema.safeParse(record.data)
    return parsed.success && parsed.data.commandId === command.id
  })
  assert.ok(loggedEvent)
  const logged = pluginRecordOf(loggedEvent)
  assert.ok(logged)
  assert.deepEqual(logged.data, admission.event)
  assert.equal(loggedEvent.ignorable, true)
  assert.equal('surfaceOp' in loggedEvent, false)
  assert.equal('sourceEventSeqs' in loggedEvent, false)
  assert.equal(childCceEvents.length, 0)

  const projected = kernel.ctx.sessionProjections.snapshot(root.session, ['cce']).values.cce
  assert.deepEqual(projected, runtime.snapshot())
  assert.equal(adapter.events(root.session, 0).length, journal.events().length)

  const externalReserve = await runtime.reserve({
    type: 'budget.reserve',
    id: commandId('command-reserve-external'),
    at: 0,
    missionId: missionId('mission-1'),
    amount: 5,
  }, childPrincipal.id)
  const externalReservationId = `reservation-${externalReserve.event.id}`
  await grant('budget.settle', externalReservationId, host)
  assert.equal(adapter.snapshot(root.session).budget[externalReservationId]?.state, 'reserved')
  assert.deepEqual(adapter.events(root.session, 0), journal.events())

  const beforeRetry = adapter.events(root.session, 0).length
  const retry = await adapter.admitFromAgent(child, { ...command, at: 999 })
  assert.deepEqual(retry, admission)
  assert.equal(adapter.events(root.session, 0).length, beforeRetry)

  const beforeRejection = runtime.snapshot()
  const beforeRejectionSeq = root.session.seq
  await assert.rejects(adapter.admitFromAgent(child, {
    type: 'contract.claim',
    id: commandId('command-claim-denied'),
    at: 0,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    leaseMs: 10,
  }), hasErrorCode('capability-missing'))
  assert.deepEqual(runtime.snapshot(), beforeRejection)
  assert.equal(root.session.seq, beforeRejectionSeq)

  const impostor = Object.create(child) as Agent
  assert.throws(() => adapter?.principalOf(impostor), hasErrorCode('not-live-principal'))
  await assert.rejects(adapter.admitFromAgent(impostor, makeMission({
    id: commandId('command-impostor'),
  })), hasErrorCode('not-live-principal'))
  assert.deepEqual(runtime.snapshot(), beforeRejection)
  assert.equal(root.session.seq, beforeRejectionSeq)

  const guestInvocation: RemoteInvocation = {
    request: { namespace: 'cce', method: 'snapshot', args: {} },
    service: 'cce',
    peer: {
      id: 'cce-test-guest' as PeerId,
      ctx: kernel.ctx,
      principal: { kind: 'cce-test-guest' },
      interactions: 'answer',
      signal: new AbortController().signal,
      dispose: async () => {},
    },
    signal: new AbortController().signal,
    uplink: <In>(): AsyncIterable<In> => ({
      [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }),
    }),
  }
  const guestAdapter = new CceDshAdapter(kernel.ctx.extend({ invocation: guestInvocation }), runtime)
  await assert.rejects(guestAdapter.attachSession(root.session), hasErrorCode('capability-missing'))
  assert.throws(() => guestAdapter.snapshot(root.session), hasErrorCode('capability-missing'))
  assert.throws(() => guestAdapter.events(root.session, 0), hasErrorCode('capability-missing'))
  const beforeGuestSnapshot = runtime.snapshot()
  const beforeGuestSeq = root.session.seq
  await assert.rejects(guestAdapter.admitFromAgent(child, makeMission({
    id: commandId('command-guest'),
    missionId: missionId('mission-guest'),
    contracts: [],
  })), hasErrorCode('capability-missing'))
  await assert.rejects(guestAdapter.settleFromAgent(child, {
    type: 'budget.settle',
    id: commandId('command-guest-settle'),
    at: 0,
    reservationId: externalReservationId,
    outcome: 'unknown',
  }, host.id), hasErrorCode('capability-missing'))
  assert.deepEqual(runtime.snapshot(), beforeGuestSnapshot)
  assert.equal(root.session.seq, beforeGuestSeq)

  const overlapA = new CceDshAdapter(kernel.ctx, runtime)
  const overlapB = new CceDshAdapter(kernel.ctx, runtime)
  try {
    await overlapA.attachSession(root.session)
    await overlapB.attachSession(root.session)
    await overlapA.admitFromAgent(child, makeMission({
      id: commandId('command-overlap'),
      missionId: missionId('mission-overlap'),
      contracts: [],
    }))
    assert.deepEqual(overlapB.snapshot(root.session), runtime.snapshot())
    assert.deepEqual(overlapB.events(root.session, 0), journal.events())
  } finally {
    await overlapB.dispose()
    await overlapA.dispose()
  }

  const staleCommand = makeMission({
    id: commandId('command-stale'),
    missionId: missionId('mission-stale'),
    contracts: [],
  })
  const admit = runtime.admitWithBootstrap.bind(runtime)
  runtime.admitWithBootstrap = async (command, actor, bootstrap, beforeCommit) => {
    const admission = await admit(command, actor, bootstrap, beforeCommit)
    if (command.id === staleCommand.id) {
      blockingModel.unblock()
      await activation.dispose()
    }
    return admission
  }
  await assert.rejects(adapter.admitFromAgent(child, staleCommand), hasErrorCode('committed-unknown'))
  assert.equal(runtime.snapshot().missions['mission-stale'] !== undefined, true)
  assert.equal(rootCceEvents.some((event) => {
    const record = pluginRecordOf(event)
    if (record?.type !== 'plugin:cce/event') return false
    const parsed = eventSchema.safeParse(record.data)
    return parsed.success && parsed.data.commandId === staleCommand.id
  }), true)

  const eventCount = adapter.events(root.session, 0).length
  await adapter.dispose()
  adapter = new CceDshAdapter(kernel.ctx, runtime)
  await adapter.attachSession(root.session)
  assert.equal(adapter.events(root.session, 0).length, eventCount)
  assert.deepEqual(adapter.snapshot(root.session), runtime.snapshot())

  await kernel.ctx.sessions.flush(root.session)
  await using persisted = await kernel.ctx.sessionPersistence.open(root.id, 'read')
  const stored = await persisted.read()
  const restoredData = new ArraySessionData(checkSessionLog(
    root.id,
    persisted.header,
    stored.events,
    persisted.inheritedEventCount,
    stored.eventState,
  ))
  const restored = StoredSession.fromData(restoredData, { mode: 'restore' })
  const restoredAdapter = new CceDshAdapter(kernel.ctx, runtime)
  try {
    await restoredAdapter.attachSession(restored)
    assert.equal(restoredAdapter.events(restored, 0).length, eventCount)
    assert.deepEqual(restoredAdapter.snapshot(restored), runtime.snapshot())
  } finally {
    await restoredAdapter.dispose()
  }
})

test('restores an empty runtime from a persisted root Session and continues its hash chain', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-cce-restart-'))
  const kernel = await bootKernel(scratch)
  t.after(async () => {
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  const root = await createHostAgent(kernel, 'restart-root')
  const rootPrincipal: Principal = {
    id: principalId(root.id), kind: 'agent', displayName: 'lead', epoch: 0,
  }
  const { journal, runtime, grant } = await setupRuntime()
  await runtime.registerPrincipal(registerCommand(rootPrincipal, 'register-root'), host.id)
  await grant('mission.create', 'mission-1', rootPrincipal)
  await grant('mission.create', 'mission-2', rootPrincipal)
  await runtime.createMission(makeMission(), rootPrincipal.id)

  const adapter = new CceDshAdapter(kernel.ctx, runtime)
  const recoveredJournal = new InMemoryJournal()
  const recoveredRuntime = new CceRuntime(recoveredJournal, new InMemoryEvidenceStore(), { now: () => 100 })
  const recoveredAdapter = new CceDshAdapter(kernel.ctx, recoveredRuntime)
  try {
    await adapter.attachSession(root.session)
    const beforeEvents = journal.events()
    const beforeSnapshot = runtime.snapshot()
    const restoredSession = await persistedClone(kernel, root.session)

    await recoveredAdapter.attachSession(restoredSession)
    assert.deepEqual(recoveredRuntime.eventsSince(0), beforeEvents)
    assert.deepEqual(recoveredRuntime.snapshot(), beforeSnapshot)

    const admission = await recoveredAdapter.admitFromAgent(root, makeMission({
      id: commandId('command-mission-2'),
      missionId: missionId('mission-2'),
      contracts: [],
    }))
    assert.equal(admission.event.id, `event-${beforeEvents.length + 1}`)
    assert.equal(admission.event.previousHash, beforeEvents.at(-1)!.hash)
    assert.deepEqual(recoveredAdapter.events(restoredSession, 0), recoveredRuntime.eventsSince(0))
    assert.deepEqual(recoveredAdapter.snapshot(restoredSession), recoveredRuntime.snapshot())
  } finally {
    await recoveredAdapter.dispose()
    await adapter.dispose()
  }
})

test('attach validates a non-empty Session prefix and fails closed on a valid fork', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-cce-prefix-'))
  const kernel = await bootKernel(scratch)
  t.after(async () => {
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  const root = await createHostAgent(kernel, 'prefix-root')
  const { runtime, journal } = await setupRuntime()
  const adapter = new CceDshAdapter(kernel.ctx, runtime)
  t.after(() => adapter.dispose())
  await adapter.attachSession(root.session)

  await runtime.registerPrincipal(registerCommand({
    id: principalId('external'), kind: 'agent', displayName: 'External', epoch: 0,
  }, 'register-external'), host.id)
  await adapter.attachSession(root.session)
  assert.deepEqual(adapter.events(root.session, 0), journal.events())

  const fork = new InMemoryJournal(journal.events())
  const forged = await fork.append(registerCommand({
    id: principalId('forged'), kind: 'agent', displayName: 'Forged', epoch: 0,
  }, 'register-forged'), host.id)
  appendPluginRecord(root.session, 'plugin:cce/event', forged)
  const runtimeBefore = runtime.snapshot()
  const seqBefore = root.session.seq

  await assert.rejects(adapter.attachSession(root.session), hasErrorCode('journal-corrupt'))
  assert.deepEqual(runtime.snapshot(), runtimeBefore)
  assert.equal(root.session.seq, seqBefore)
  assert.throws(() => adapter.snapshot(root.session), hasErrorCode('journal-corrupt'))
})

test('empty runtime restore rejects a corrupt Session log without mutation', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-cce-corrupt-restore-'))
  const kernel = await bootKernel(scratch)
  t.after(async () => {
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  const root = await createHostAgent(kernel, 'corrupt-root')
  const source = new InMemoryJournal()
  await source.append(registerCommand(host, 'seed-host'), host.id)
  await source.append(registerCommand({
    id: principalId('worker'), kind: 'agent', displayName: 'Worker', epoch: 0,
  }, 'register-worker'), host.id)
  appendPluginRecord(root.session, 'plugin:cce/event', source.events()[1]!)

  const runtime = new CceRuntime(new InMemoryJournal(), new InMemoryEvidenceStore(), { now: () => 100 })
  const adapter = new CceDshAdapter(kernel.ctx, runtime)
  try {
    const seqBefore = root.session.seq
    await assert.rejects(adapter.attachSession(root.session), hasErrorCode('journal-corrupt'))
    assert.deepEqual(runtime.eventsSince(0), [])
    assert.equal(root.session.seq, seqBefore)
  } finally {
    await adapter.dispose()
  }
})

test('a runtime bound to one root Session is never mirrored into another', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-cce-session-isolation-'))
  const kernel = await bootKernel(scratch)
  t.after(async () => {
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  const firstRoot = await createHostAgent(kernel, 'first-root')
  const secondRoot = await createHostAgent(kernel, 'second-root')
  const { runtime } = await setupRuntime()
  const adapter = new CceDshAdapter(kernel.ctx, runtime)
  const secondAdapter = new CceDshAdapter(kernel.ctx, runtime)
  try {
    await adapter.attachSession(firstRoot.session)
    const runtimeBefore = runtime.eventsSince(0)
    const secondSeqBefore = secondRoot.session.seq

    await assert.rejects(adapter.attachSession(secondRoot.session), hasErrorCode('invalid-request'))
    await assert.rejects(secondAdapter.attachSession(secondRoot.session), hasErrorCode('invalid-request'))
    assert.deepEqual(runtime.eventsSince(0), runtimeBefore)
    assert.equal(secondRoot.session.seq, secondSeqBefore)
  } finally {
    await secondAdapter.dispose()
    await adapter.dispose()
  }
})

test('rechecks Agent liveness after admission waits in the journal queue', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-cce-precommit-live-'))
  const kernel = await bootKernel(scratch)
  t.after(async () => {
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  const handle = await kernel.ctx.agents.create({
    sessionId: SessionId('precommit-live-session'),
    agentOptions: { provider: 'atn-script', model: 'deterministic' },
    meta: { cwd: scratch },
  })
  const principal: Principal = {
    id: principalId(handle.agent.id), kind: 'agent', displayName: handle.agent.id, epoch: 0,
  }
  const { journal, runtime, grant } = await setupRuntime()
  await runtime.registerPrincipal(registerCommand(principal, 'register-precommit-live'), host.id)
  await grant('mission.create', 'mission-precommit-live', principal)
  const adapter = new CceDshAdapter(kernel.ctx, runtime)
  t.after(() => adapter.dispose())
  await adapter.attachSession(handle.agent.session)

  const before = runtime.snapshot()
  const beforeSeq = handle.agent.session.seq
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const blocker = journal.runExclusive(() => gate)
  const pending = adapter.admitFromAgent(handle.agent, makeMission({
    id: commandId('command-precommit-live'),
    missionId: missionId('mission-precommit-live'),
    contracts: [],
  }))
  await new Promise<void>((resolve) => setImmediate(resolve))
  await handle.dispose()
  release()
  await blocker

  await assert.rejects(pending, hasErrorCode('not-live-principal'))
  assert.deepEqual(runtime.snapshot(), before)
  assert.equal(handle.agent.session.seq, beforeSeq)
})

test('settle rejects a non-live Agent before commit', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-cce-settle-live-'))
  const kernel = await bootKernel(scratch)
  t.after(async () => {
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  const handle = await kernel.ctx.agents.create({
    sessionId: SessionId('settle-live-session'),
    agentOptions: { provider: 'atn-script', model: 'deterministic' },
    meta: { cwd: scratch },
  })
  const principal: Principal = {
    id: principalId(handle.agent.id), kind: 'agent', displayName: handle.agent.id, epoch: 0,
  }
  const { runtime, grant } = await setupRuntime()
  await runtime.registerPrincipal(registerCommand(principal, 'register-settle-agent'), host.id)
  await grant('mission.create', 'mission-1', principal)
  await grant('budget.reserve', 'mission-1', principal)
  await runtime.createMission(makeMission(), principal.id)
  const reserved = await runtime.reserve({
    type: 'budget.reserve',
    id: commandId('command-reserve-live'),
    at: 0,
    missionId: missionId('mission-1'),
    amount: 1,
  }, principal.id)
  const reservationId = `reservation-${reserved.event.id}`
  assert.equal(runtime.snapshot().budget[reservationId]?.state, 'reserved')
  await grant('budget.settle', reservationId, host)
  const settleCapability = Object.values(runtime.snapshot().capabilities).find(capability =>
    capability.action === 'budget.settle' && capability.resource === reservationId && capability.principal === host.id)
  assert.ok(settleCapability, 'settle capability was issued')
  assert.equal(settleCapability.action, 'budget.settle')
  assert.equal(settleCapability.resource, reservationId)
  assert.equal(settleCapability.principal, host.id)

  const adapter = new CceDshAdapter(kernel.ctx, runtime)
  try {
    const before = runtime.snapshot()
    const command = {
      type: 'budget.settle' as const,
      id: commandId('command-settle-live'),
      at: 0,
      reservationId,
      outcome: 'unknown' as const,
    }
    assert.equal(new Policy(runtime.snapshot(), 100).decideCommand(command, host.id).reasonCode, null)
    await handle.dispose()
    await assert.rejects(adapter.settleFromAgent(handle.agent, command, host.id), hasErrorCode('not-live-principal'))
    assert.deepEqual(runtime.snapshot(), before)
  } finally {
    await adapter.dispose()
  }
})

class UsageModel extends LlmAdapter {
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model })
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    options.signal?.throwIfAborted()
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'Usage fixture' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Usage fixture' } }
    yield {
      type: 'usage',
      usage: { inputTokens: 7, outputTokens: 3, cacheReadTokens: 2, cacheWriteTokens: 1 },
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

test('keeps token-meter estimates separate from provider usage and never invents a settlement amount', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-cce-usage-'))
  const kernel = await bootKernel(scratch)
  let adapter: CceDshAdapter | undefined
  t.after(async () => {
    await adapter?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  kernel.ctx.llm.registerAdapter(['atn-usage'], new UsageModel())
  const handle = await kernel.ctx.agents.create({
    sessionId: SessionId('usage-session'),
    agentOptions: { provider: 'atn-usage', model: 'deterministic' },
    meta: { cwd: scratch },
  })
  await drive(handle.agent, 'Report usage.')

  const principal: Principal = {
    id: principalId(handle.agent.id), kind: 'agent', displayName: handle.agent.id, epoch: 0,
  }
  const { runtime, grant } = await setupRuntime()
  await runtime.registerPrincipal(registerCommand(principal, 'register-usage-agent'), host.id)
  await grant('mission.create', 'mission-1', principal)
  await grant('budget.reserve', 'mission-1', principal)
  await runtime.createMission(makeMission(), principal.id)
  const reserved = await runtime.reserve({
    type: 'budget.reserve',
    id: commandId('command-reserve-usage'),
    at: 0,
    missionId: missionId('mission-1'),
    amount: 10,
  }, principal.id)
  const reservationId = `reservation-${reserved.event.id}`
  await grant('budget.settle', reservationId, host)

  adapter = new CceDshAdapter(kernel.ctx, runtime)
  await adapter.attachSession(handle.agent.session)
  assert.equal(adapter.estimateTokens(handle.agent.session), undefined)

  let measureCalls = 0
  const disposeMeter = kernel.ctx.provide('tokenMeter', {
    measure(session: Parameters<CceDshAdapter['estimateTokens']>[0]) {
      measureCalls += 1
      assert.equal(session, handle.agent.session)
      return { totalTokens: 321 }
    },
  })
  try {
    assert.equal(adapter.estimateTokens(handle.agent.session), 321)
  } finally {
    disposeMeter()
  }
  assert.equal(measureCalls, 1)
  assert.equal(runtime.snapshot().budget[reservationId]?.state, 'reserved')

  const expectedUsage: ModelUsage = {
    inputTokens: 7,
    outputTokens: 3,
    cacheReadTokens: 2,
    cacheWriteTokens: 1,
  }
  assert.deepEqual(adapter.providerUsage(handle.agent.session), expectedUsage)

  const settledUnknown = await adapter.settleFromAgent(handle.agent, {
    type: 'budget.settle',
    id: commandId('command-settle-usage'),
    at: 0,
    reservationId,
    outcome: 'completed',
  }, host.id)
  assert.equal(settledUnknown.event.payload.type, 'budget.settle')
  assert.equal(settledUnknown.event.payload.outcome, 'unknown')
  assert.equal(settledUnknown.event.payload.usage, undefined)
  assert.equal(runtime.snapshot().budget[reservationId]?.state, 'unknown')
  assert.equal(runtime.snapshot().budget[reservationId]?.usage?.amount, undefined)
  assert.deepEqual(adapter.snapshot(handle.agent.session), runtime.snapshot())

  const reservedSecond = await runtime.reserve({
    type: 'budget.reserve',
    id: commandId('command-reserve-priced'),
    at: 0,
    missionId: missionId('mission-1'),
    amount: 5,
  }, principal.id)
  const secondReservationId = `reservation-${reservedSecond.event.id}`
  await grant('budget.settle', secondReservationId, host)
  const settle = runtime.admitWithBootstrap.bind(runtime)
  runtime.admitWithBootstrap = async (command, actor, bootstrap, beforeCommit) => {
    const admission = await settle(command, actor, bootstrap, beforeCommit)
    if (command.type === 'budget.settle' && command.reservationId === secondReservationId) {
      await handle.dispose()
    }
    return admission
  }
  await assert.rejects(adapter.settleFromAgent(handle.agent, {
    type: 'budget.settle',
    id: commandId('command-settle-priced'),
    at: 0,
    reservationId: secondReservationId,
    outcome: 'completed',
    usage: { ...expectedUsage, amount: 0.25 },
  }, host.id), hasErrorCode('committed-unknown'))
  assert.equal(runtime.snapshot().budget[secondReservationId]?.state, 'settled')
  assert.equal(runtime.snapshot().budget[secondReservationId]?.usage?.amount, 0.25)
})
