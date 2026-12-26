/**
 * Real-Harness VAF DSH adapter tests: subagents, identity, host-only folds, and usage.
 *
 * @module dsh-atn/tests/integration/vaf/dsh-adapter
 */
import { strict as assert } from 'node:assert'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { defineTool } from '@deepseek-ai/dsh-tools'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import * as SpawnInProcess from '@deepseek-ai/dsh-subagent-spawn-in-process'
import WorkingDirectoryService from '@deepseek-ai/dsh-working-directory'
import { FileArtifactStore, hashArtifactBytes } from '../../../src/vaf/artifact-store.ts'
import type { AgentStartSpec } from '../../../src/vaf/actor.ts'
import { estimateTokens } from '../../../src/vaf/context.ts'
import { VafDshAdapter, type VafAgentOptions, type VafDshAdapterOptions } from '../../../src/vaf/dsh-adapter.ts'
import { FileJournal } from '../../../src/vaf/journal.ts'
import { StaticPriceBook } from '../../../src/vaf/price-book.ts'
import {
  VafError,
  commandId,
  contractId,
  missionId,
  principalId,
  type ArtifactHash,
  type Capability,
  type Principal,
  type VafCommand,
} from '../../../src/vaf/protocol.ts'
import { VafRuntime } from '../../../src/vaf/runtime.ts'
import { bootKernel, createHostAgent, type Kernel } from '../../fixtures/kernel.ts'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

const host: Principal = { id: principalId('vaf-host'), kind: 'service', displayName: 'VAF Host', epoch: 0 }
const childId = 'vaf-agent:mission-adapter:contract-adapter:1'
const childPrincipal = principalId(childId)
const priceBook = new StaticPriceBook([{
  provider: 'atn-script', model: 'deterministic',
  inputUsdPerMillionTokens: 1, outputUsdPerMillionTokens: 2,
  cacheReadUsdPerMillionTokens: 0, cacheWriteUsdPerMillionTokens: 0,
}])

function hasCode(code: VafError['code']) {
  return (error: unknown) => error instanceof VafError && error.code === code
}

function hostCapabilityRevokeCommand(id: string): Extract<VafCommand, { type: 'capability.revoke' }> {
  return { type: 'capability.revoke', id: commandId(id), at: 100, capabilityId: 'cap-1', epoch: 0 }
}

function mirroredHash(event: unknown): string | undefined {
  const candidate = event as { type?: string; data?: { version?: unknown; hash?: unknown } }
  if (candidate.type !== 'plugin:vaf/mirror' || candidate.data?.version !== 1 || typeof candidate.data.hash !== 'string') return undefined
  return candidate.data.hash
}

function mirroredHashes(session: { snapshotEvents(): readonly unknown[] }): string[] {
  return session.snapshotEvents().map(mirroredHash).filter((hash): hash is string => hash !== undefined)
}

function appendMirror(session: Parameters<typeof appendPluginRecord>[0], hash: string): void {
  appendPluginRecord(session, 'plugin:vaf/mirror' as never, { version: 1, hash } as never)
}

async function loadCollaboration(kernel: Kernel): Promise<void> {
  await kernel.ctx.plugin(LocalFileSystem, { cwd: kernel.scratch })
  await kernel.ctx.plugin(WorkingDirectoryService, { defaultDirectory: kernel.scratch })
  await kernel.ctx.plugin(SubagentRuntime)
  await kernel.ctx.plugin(SpawnInProcess)
}

async function fixture(t: test.TestContext, options: Pick<VafDshAdapterOptions, 'onEvent'> & { attach?: boolean } = {}) {
  const { attach = true, ...adapterOptions } = options
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-adapter-'))
  const kernel = await bootKernel(scratch)
  t.after(async () => {
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-adapter-root')
  const journal = new FileJournal(join(scratch, 'vaf', 'journal.jsonl'))
  const artifacts = new FileArtifactStore(join(scratch, 'vaf', 'artifacts'))
  await journal.append({ type: 'principal.register', id: commandId('host'), at: 0, principal: host }, host.id)
  await journal.append({
    type: 'principal.register', id: commandId('root'), at: 0,
    principal: { id: principalId(root.id), kind: 'agent', displayName: 'root', epoch: 0 },
  }, host.id)
  await journal.append({
    type: 'principal.register', id: commandId('child'), at: 0,
    principal: { id: childPrincipal, kind: 'agent', displayName: 'child', epoch: 0 },
  }, host.id)
  const runtime = new VafRuntime(journal, artifacts, { now: () => 100, priceBook })
  let sequence = 0
  const grant = async (action: Capability['action'], resource: string, principal: Principal): Promise<void> => {
    sequence += 1
    await runtime.commit({
      type: 'capability.issue', id: commandId('grant-' + sequence), at: 100,
      capability: {
        id: 'cap-' + sequence, issuer: host.id, principal: principal.id, action, resource,
        labels: { confidentiality: 0, integrity: 100 }, expiresAt: 10_000, epoch: 0, caveats: [],
      },
    }, host.id)
  }
  const rootPrincipal = { id: principalId(root.id), kind: 'agent' as const, displayName: 'root', epoch: 0 }
  await grant('mission.create', 'mission-adapter', rootPrincipal)
  await grant('budget.reserve', 'contract-adapter', { id: childPrincipal, kind: 'agent', displayName: 'child', epoch: 0 })
  const mission: Extract<VafCommand, { type: 'mission.create' }> = {
    type: 'mission.create', id: commandId('mission'), at: 100,
    missionId: missionId('mission-adapter'), objective: 'Adapt VAF', successCriteria: 'Green', constraints: 'Scripted only', budget: 10, deadlineAt: 10_000,
    contracts: [{ id: contractId('contract-adapter'), description: 'Adapt', budget: 10, deadlineAt: 10_000 }],
  }
  await runtime.commit(mission, rootPrincipal.id)
  const adapter = new VafDshAdapter(kernel.ctx, runtime, { root, hostPrincipal: host.id, now: () => 100, priceBook, ...adapterOptions })
  if (attach) await adapter.attachRoot(root)
  const context = {
    text: 'Mission: mission-adapter\nContract: contract-adapter', tokenCount: 8, truncated: false,
    included: [], omitted: [], labels: { confidentiality: 0, integrity: 0 },
  }
  const defaultAgentOptions: VafAgentOptions = { provider: 'atn-script', model: 'deterministic', maxTokens: 64 }
  const spec = (actorId = childId, parentId: string = root.id, agentOptions: VafAgentOptions | Record<string, unknown> = defaultAgentOptions): AgentStartSpec => ({
    actorId, missionId: missionId('mission-adapter'), contractId: contractId('contract-adapter'), principal: principalId(actorId),
    payload: {
      kind: 'vaf.contract.context', version: 1, missionId: 'mission-adapter', contractId: 'contract-adapter', attempt: 1,
      parentId, context, agentOptions,
    },
  })
  return { scratch, kernel, root, journal, artifacts, runtime, adapter, spec }
}

test('keeps VAF snapshot folds host-only across Session projection and summary outlets', async (t) => {
  const f = await fixture(t)
  t.after(() => f.adapter.dispose().catch(() => {}))

  const values = f.kernel.ctx.sessionProjections.snapshot(f.root.session).values
  assert.equal(Object.hasOwn(values, 'vaf'), false, 'ordinary Session projections must not carry VAF state')
  assert.equal(Object.hasOwn(values, 'cce'), false, 'the VAF CCE compatibility alias must not carry VAF state')
  const summaryKeys = f.kernel.ctx.sessionProjections.summaryKeys()
  assert.equal((summaryKeys as ReadonlySet<string>).has('vaf'), false, 'Session summaries must not carry VAF state')
  assert.equal((summaryKeys as ReadonlySet<string>).has('cce'), false, 'Session summaries must not carry the VAF CCE alias')

  const mirrored = mirroredHashes(f.root.session)
  assert.ok(mirrored.length > 0, 'host-only folds must preserve the Session mirror')
  assert.deepEqual(mirrored, f.runtime.events().map(event => event.hash))
  const mirrorRecords = f.root.session.snapshotEvents().filter(event => mirroredHash(event) !== undefined)
  const row = { ver: 2, seq: SessionSeq(mirrorRecords.at(-1)!.seq), val: mirrored }
  const release = f.kernel.ctx.provide('sessionProjectionCache', {
    checkpointRowsForHeader: () => ({ vaf: row, cce: row }),
  })
  t.after(release)
  const checkpoint = f.kernel.ctx.sessionProjections.getProjectionsFromCache(f.root.session.header)
  assert.ok(checkpoint, 'the persisted checkpoint must be decoded')
  assert.equal(checkpoint.meta.vaf?.seq, row.seq, 'the host must have folded the cached VAF row')
  const cached = checkpoint.values
  assert.equal(Object.hasOwn(cached, 'vaf'), false, 'persisted VAF checkpoint rows must not become wire values')
  assert.equal(Object.hasOwn(cached, 'cce'), false, 'persisted VAF alias checkpoint rows must not become wire values')
})

test('runtime retains provenance-joined artifact labels while the Session mirror stays opaque', async (t) => {
  const f = await fixture(t)
  t.after(() => f.adapter.dispose().catch(() => {}))
  await f.runtime.commit({
    type: 'capability.issue', id: commandId('label-claim-cap'), at: 100,
    capability: {
      id: 'label-claim-cap', issuer: host.id, principal: host.id, action: 'contract.claim', resource: 'contract-adapter',
      labels: { confidentiality: 0, integrity: 100 }, expiresAt: 10_000, epoch: 0, caveats: [],
    },
  }, host.id)
  await f.runtime.commit({
    type: 'contract.claim', id: commandId('label-claim'), at: 100,
    missionId: missionId('mission-adapter'), contractId: contractId('contract-adapter'), leaseMs: 1_000,
  }, host.id)
  const publish = async (id: string, labels: { confidentiality: number; integrity: number }, inputs: ArtifactHash[] = []) => {
    const bytes = new TextEncoder().encode(id)
    const hash = hashArtifactBytes(bytes)
    for (const input of inputs) {
      await f.runtime.commit({
        type: 'capability.issue', id: commandId(id + '-read-' + input), at: 100,
        capability: {
          id: id + '-read-' + input, issuer: host.id, principal: host.id, action: 'artifact.read', resource: input,
          labels: { confidentiality: 0, integrity: 100 }, expiresAt: 10_000, epoch: 0, caveats: [],
        },
      }, host.id)
    }
    await f.runtime.commit({
      type: 'capability.issue', id: commandId(id + '-cap'), at: 100,
      capability: {
        id: id + '-cap', issuer: host.id, principal: host.id, action: 'artifact.publish', resource: hash,
        labels: { confidentiality: 0, integrity: 100 }, expiresAt: 10_000, epoch: 0, caveats: [],
      },
    }, host.id)
    await f.runtime.publishArtifact({
      type: 'artifact.publish', id: commandId(id), at: 100,
      missionId: missionId('mission-adapter'), contractId: contractId('contract-adapter'), artifactHash: hash,
      labels, inputs,
    }, host.id, bytes)
    return hash
  }
  const base = await publish('adapter-label-base', { confidentiality: 2, integrity: 3 })
  const derived = await publish('adapter-label-derived', { confidentiality: 0, integrity: 0 }, [base])
  assert.deepEqual(f.runtime.snapshot().artifacts[derived]?.labels, { confidentiality: 2, integrity: 0 })
  assert.deepEqual(mirroredHashes(f.root.session), f.runtime.events().map(event => event.hash))
})

test('uses real subagents, exact identity, host-only folds, and conservative unknown usage', async (t) => {
  const f = await fixture(t)
  t.after(() => f.adapter.dispose().catch(() => {}))
  const handle = await f.adapter.start(f.spec())
  assert.equal(handle.sessionId, childId)
  const child = f.kernel.ctx.agents.get(SessionId(childId as never))
  assert.ok(child)
  assert.deepEqual(f.adapter.principalOf(child), { id: childPrincipal, kind: 'agent', displayName: 'contract-adapter', epoch: 0 })
  assert.equal(await f.adapter.wait(handle), true)
  const reservations = Object.values(f.runtime.snapshot().budget)
  assert.equal(reservations.length, 1)
  assert.ok(reservations.every(row => row.state === 'unknown'))
  assert.ok(f.runtime.budget.snapshot(missionId('mission-adapter')).unknown > 0)

  const projected = f.kernel.ctx.sessionProjections.snapshot(f.root.session).values
  assert.equal(Object.hasOwn(projected, 'vaf'), false)
  assert.equal(Object.hasOwn(projected, 'cce'), false)
  assert.deepEqual(mirroredHashes(f.root.session), f.runtime.events().map(event => event.hash))
  const mirrored = f.root.session.snapshotEvents().filter(event => mirroredHash(event) !== undefined)
  assert.ok(mirrored.length > 0)
  assert.equal(child.session.snapshotEvents().filter(event => mirroredHash(event) !== undefined).length, 0)

  const impostor = Object.create(child) as typeof child
  assert.throws(() => f.adapter.principalOf(impostor), hasCode('not-live-principal'))
  const before = f.runtime.snapshot()
  await assert.rejects(f.adapter.start(f.spec('forged-parent', 'not-the-live-parent')), hasCode('not-live-principal'))
  await assert.rejects(f.adapter.start(f.spec('bad-options', f.root.id, { provider: 'atn-script', model: 'deterministic', extra: true })), hasCode('invalid-request'))
  assert.deepEqual(f.runtime.snapshot(), before)

  await f.adapter.dispose()
  assert.equal(Object.hasOwn(f.kernel.ctx.sessionProjections.snapshot(f.root.session).values, 'vaf'), false)
})

test('surfaces committed-unknown and retries failed onEvent delivery without duplicating the Session mirror', async (t) => {
  const command = hostCapabilityRevokeCommand('callback-retry')
  let attempts = 0
  const f = await fixture(t, {
    onEvent: event => {
      if (event.commandId !== command.id) return
      attempts += 1
      if (attempts === 1) throw new Error('derived state unavailable')
    },
  })
  t.after(() => f.adapter.dispose().catch(() => {}))

  await assert.rejects(f.runtime.commit(command, host.id), hasCode('committed-unknown'))
  assert.equal(attempts, 1)
  const committed = f.runtime.events().at(-1)!
  assert.equal(committed.commandId, command.id)
  assert.equal(f.runtime.outbox().at(-1)?.eventId, committed.id)

  assert.deepEqual(await f.runtime.commit(command, host.id), committed)
  assert.equal(attempts, 2)
  assert.deepEqual(mirroredHashes(f.root.session), f.runtime.events().map(event => event.hash))
  const mirrored = mirroredHashes(f.root.session).filter(hash => hash === committed.hash)
  assert.equal(mirrored.length, 1)
})

test('recreating the adapter catches failed derived state up exactly once from the committed outbox cursor', async (t) => {
  const command = hostCapabilityRevokeCommand('callback-recreate')
  const f = await fixture(t, {
    onEvent: event => {
      if (event.commandId === command.id) throw new Error('derived state unavailable')
    },
  })
  t.after(() => f.adapter.dispose().catch(() => {}))
  await assert.rejects(f.runtime.commit(command, host.id), hasCode('committed-unknown'))
  const committed = f.runtime.events().at(-1)!
  assert.equal(committed.commandId, command.id)
  await assert.rejects(f.adapter.dispose(), hasCode('committed-unknown'))

  const replayed: string[] = []
  const replacement = new VafDshAdapter(f.kernel.ctx, f.runtime, {
    root: f.root, hostPrincipal: host.id, now: () => 100, priceBook,
    onEvent: event => { replayed.push(event.id) },
  })
  t.after(() => replacement.dispose().catch(() => {}))
  await replacement.attachRoot(f.root)
  assert.deepEqual(replayed, [committed.id])
  await replacement.attachRoot(f.root)
  assert.deepEqual(replayed, [committed.id])
  assert.deepEqual(mirroredHashes(f.root.session), f.runtime.events().map(event => event.hash))
  const mirrored = mirroredHashes(f.root.session).filter(hash => hash === committed.hash)
  assert.equal(mirrored.length, 1)
})

test('Session mirror failure after onEvent success keeps visible derived state exactly-once across recreation', async (t) => {
  const command = hostCapabilityRevokeCommand('mirror-recreate')
  const derived = new Set<string>()
  let deliveries = 0
  const onEvent = (event: Parameters<NonNullable<VafDshAdapterOptions['onEvent']>>[0]) => {
    if (event.commandId !== command.id) return
    deliveries += 1
    derived.add(event.commandId)
  }
  const f = await fixture(t, { onEvent })
  t.after(() => f.adapter.dispose().catch(() => {}))
  const session = f.root.session

  try {
    Object.defineProperty(f.root, 'session', { value: Object.create(null), configurable: true })
    await assert.rejects(f.runtime.commit(command, host.id), hasCode('committed-unknown'))
  } finally {
    Object.defineProperty(f.root, 'session', { value: session, configurable: true })
  }

  assert.equal(deliveries, 1)
  assert.deepEqual([...derived], [command.id])
  const committed = f.runtime.events().at(-1)!
  assert.equal(committed.commandId, command.id)
  assert.equal(f.runtime.outbox().at(-1)?.eventId, committed.id)
  await assert.rejects(f.adapter.dispose(), hasCode('committed-unknown'))

  const replacement = new VafDshAdapter(f.kernel.ctx, f.runtime, {
    root: f.root, hostPrincipal: host.id, now: () => 100, priceBook, onEvent,
  })
  t.after(() => replacement.dispose().catch(() => {}))
  await replacement.attachRoot(f.root)
  assert.equal(deliveries, 2, 'callback delivery is at-least-once across adapter recreation')
  assert.deepEqual([...derived], [command.id], 'idempotent derived state contains one visible effect')
  assert.deepEqual(mirroredHashes(f.root.session), f.runtime.events().map(event => event.hash))
  const mirrored = mirroredHashes(f.root.session).filter(hash => hash === committed.hash)
  assert.equal(mirrored.length, 1)
})

test('fails closed when the Session VAF mirror is not a continuous runtime prefix', async (t) => {
  const f = await fixture(t)
  t.after(() => f.adapter.dispose().catch(() => {}))
  await f.adapter.dispose()
  appendMirror(f.root.session, '0'.repeat(64))
  const sessionEvents = f.root.session.snapshotEvents().length
  const outbox = f.runtime.outbox()
  let callbacks = 0

  const replacement = new VafDshAdapter(f.kernel.ctx, f.runtime, {
    root: f.root, hostPrincipal: host.id, now: () => 100, priceBook,
    onEvent: () => { callbacks += 1 },
  })
  t.after(() => replacement.dispose().catch(() => {}))
  await assert.rejects(replacement.attachRoot(f.root), hasCode('journal-corrupt'))
  assert.equal(callbacks, 0)
  assert.equal(f.root.session.snapshotEvents().length, sessionEvents)
  assert.deepEqual(f.runtime.outbox(), outbox)
})

test('fails closed on legacy plaintext Session mirrors before replay or journal writes', async (t) => {
  const f = await fixture(t, { attach: false })
  t.after(() => f.adapter.dispose().catch(() => {}))
  appendPluginRecord(f.root.session, 'plugin:vaf/event', f.runtime.events()[0])
  const sessionEvents = f.root.session.snapshotEvents().length
  const outbox = f.runtime.outbox()
  let callbacks = 0
  const replacement = new VafDshAdapter(f.kernel.ctx, f.runtime, {
    root: f.root, hostPrincipal: host.id, now: () => 100, priceBook,
    onEvent: () => { callbacks += 1 },
  })
  t.after(() => replacement.dispose().catch(() => {}))

  await assert.rejects(replacement.attachRoot(f.root), (error: unknown) => {
    assert.equal(error instanceof VafError, true)
    const failure = error as VafError
    assert.equal(failure.code, 'journal-corrupt')
    assert.deepEqual(failure.details, { reason: 'legacy-plaintext', migrationRequired: true })
    return true
  })
  assert.equal(callbacks, 0)
  assert.equal(f.root.session.snapshotEvents().length, sessionEvents)
  assert.deepEqual(f.runtime.outbox(), outbox)
  assert.deepEqual(mirroredHashes(f.root.session), [])
})

test('recovers a partial hash-only Session mirror exactly once across restart', async (t) => {
  const replayed: string[] = []
  const f = await fixture(t, { attach: false, onEvent: event => { replayed.push(event.id) } })
  t.after(() => f.adapter.dispose().catch(() => {}))
  const initial = f.runtime.events()
  for (const event of initial.slice(0, -1)) appendMirror(f.root.session, event.hash)

  await f.adapter.attachRoot(f.root)
  assert.deepEqual(replayed, [initial.at(-1)!.id])
  assert.deepEqual(mirroredHashes(f.root.session), initial.map(event => event.hash))
  await f.adapter.attachRoot(f.root)
  assert.deepEqual(replayed, [initial.at(-1)!.id], 'an idempotent re-attach must not replay delivered events')

  await f.runtime.commit(hostCapabilityRevokeCommand('hash-restart-new'), host.id)
  assert.deepEqual(mirroredHashes(f.root.session), f.runtime.events().map(event => event.hash))
  await f.adapter.dispose()

  const restartedDeliveries: string[] = []
  const restarted = new VafDshAdapter(f.kernel.ctx, f.runtime, {
    root: f.root, hostPrincipal: host.id, now: () => 100, priceBook,
    onEvent: event => { restartedDeliveries.push(event.id) },
  })
  t.after(() => restarted.dispose().catch(() => {}))
  await restarted.attachRoot(f.root)
  assert.deepEqual(restartedDeliveries, [])
  assert.deepEqual(mirroredHashes(f.root.session), f.runtime.events().map(event => event.hash))
})

test('serializes attach catch-up ahead of normal delivery without losing or duplicating events', async (t) => {
  const command = hostCapabilityRevokeCommand('during-attach')
  const deliveries: string[] = []
  let active = 0
  let maxActive = 0
  let blockFirst = true
  let markEntered!: () => void
  const entered = new Promise<void>(resolve => { markEntered = resolve })
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const f = await fixture(t, {
    attach: false,
    onEvent: async event => {
      active += 1
      maxActive = Math.max(maxActive, active)
      deliveries.push(event.commandId)
      try {
        if (blockFirst) {
          blockFirst = false
          markEntered()
          await gate
        }
      } finally {
        active -= 1
      }
    },
  })
  t.after(() => f.adapter.dispose().catch(() => {}))
  const initial = f.runtime.events()

  const attaching = f.adapter.attachRoot(f.root)
  await entered
  const committing = f.runtime.commit(command, host.id)
  await new Promise<void>(resolve => setImmediate(resolve))
  const deliveredBeforeRelease = deliveries.includes(command.id)
  release()
  const committed = await committing
  await attaching

  assert.equal(committed.commandId, command.id)
  assert.equal(deliveredBeforeRelease, false)
  assert.equal(maxActive, 1)
  assert.deepEqual(deliveries, [...initial.map(event => event.commandId), command.id])
  const mirrored = mirroredHashes(f.root.session)
  assert.deepEqual(mirrored, f.runtime.events().map(event => event.hash))
  assert.equal(new Set(mirrored).size, mirrored.length)
  assert.deepEqual(mirroredHashes(f.root.session), f.runtime.events().map(event => event.hash))
})

test('serializes concurrent attachRoot calls so catch-up replay has no duplicates', async (t) => {
  const deliveries: string[] = []
  let active = 0
  let maxActive = 0
  let blockFirst = true
  let markEntered!: () => void
  const entered = new Promise<void>(resolve => { markEntered = resolve })
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const f = await fixture(t, {
    attach: false,
    onEvent: async event => {
      active += 1
      maxActive = Math.max(maxActive, active)
      deliveries.push(event.commandId)
      try {
        if (blockFirst) {
          blockFirst = false
          markEntered()
          await gate
        }
      } finally {
        active -= 1
      }
    },
  })
  t.after(() => f.adapter.dispose().catch(() => {}))
  const initial = f.runtime.events()

  const first = f.adapter.attachRoot(f.root)
  await entered
  const second = f.adapter.attachRoot(f.root)
  await new Promise<void>(resolve => setImmediate(resolve))
  const deliveredBeforeRelease = deliveries.length
  release()
  await Promise.all([first, second])

  assert.equal(deliveredBeforeRelease, 1)
  assert.equal(maxActive, 1)
  assert.deepEqual(deliveries, initial.map(event => event.commandId))
  const mirrored = mirroredHashes(f.root.session)
  assert.deepEqual(mirrored, initial.map(event => event.hash))
  assert.equal(new Set(mirrored).size, mirrored.length)
  assert.deepEqual(mirroredHashes(f.root.session), f.runtime.events().map(event => event.hash))
})

test('serializes mixed attach outcomes without detaching a successful attachment', async (t) => {
  const f = await fixture(t, { attach: false })
  t.after(() => f.adapter.dispose().catch(() => {}))
  const initial = f.runtime.events()
  for (const event of initial) appendMirror(f.root.session, event.hash)
  const events = f.runtime.events.bind(f.runtime)
  const outboxSince = f.runtime.outboxSince.bind(f.runtime)
  let eventReads = 0
  let outboxReads = 0
  // The first attach validates and catches up; the second validation then sees a
  // corrupt runtime view. This must not clear the first attach's subscription.
  f.runtime.events = () => {
    eventReads += 1
    return eventReads === 3 && outboxReads === 1 ? [] : events()
  }
  f.runtime.outboxSince = cursor => {
    outboxReads += 1
    return outboxSince(cursor)
  }
  const [first, second] = await Promise.allSettled([
    f.adapter.attachRoot(f.root),
    f.adapter.attachRoot(f.root),
  ])
  f.runtime.events = events
  f.runtime.outboxSince = outboxSince

  assert.equal(first.status, 'fulfilled')
  assert.equal(second.status, 'rejected')
  if (second.status === 'rejected') assert.equal(hasCode('journal-corrupt')(second.reason), true)
  const command = hostCapabilityRevokeCommand('after-mixed-attach')
  await f.runtime.commit(command, host.id)
  const mirrored = mirroredHashes(f.root.session)
  assert.deepEqual(mirrored, f.runtime.events().map(event => event.hash))
})

test('refuses later mirror delivery across a failed event until explicit replay catches up', async (t) => {
  const first = hostCapabilityRevokeCommand('gap-first')
  const second = hostCapabilityRevokeCommand('gap-second')
  const deliveries: string[] = []
  let failFirst = true
  const f = await fixture(t, {
    onEvent: event => {
      if (event.commandId !== first.id && event.commandId !== second.id) return
      deliveries.push(event.commandId)
      if (event.commandId === first.id && failFirst) {
        failFirst = false
        throw new Error('transient derived-state failure')
      }
    },
  })
  t.after(() => f.adapter.dispose().catch(() => {}))

  await assert.rejects(f.runtime.commit(first, host.id), hasCode('committed-unknown'))
  await assert.rejects(f.runtime.commit(second, host.id), hasCode('committed-unknown'))
  assert.deepEqual(deliveries, [first.id], 'a later event must not pass an undelivered gap')
  const firstEvent = f.runtime.events().find(event => event.commandId === first.id)!
  const secondEvent = f.runtime.events().find(event => event.commandId === second.id)!
  const beforeReplay = mirroredHashes(f.root.session)
  assert.equal(beforeReplay.includes(firstEvent.hash), false)
  assert.equal(beforeReplay.includes(secondEvent.hash), false)

  await f.runtime.commit(first, host.id)
  await f.runtime.commit(second, host.id)
  assert.deepEqual(deliveries, [first.id, first.id, second.id], 'queue rejection must not poison explicit recovery')
  const replayed = mirroredHashes(f.root.session)
  assert.deepEqual(replayed.slice(-2), [firstEvent.hash, secondEvent.hash])
  assert.equal(new Set(replayed).size, replayed.length)
  assert.deepEqual(mirroredHashes(f.root.session), f.runtime.events().map(event => event.hash))
})

test('dispose waits for queued delivery before releasing the Session mirror', async (t) => {
  const command = hostCapabilityRevokeCommand('dispose-drain')
  let markEntered!: () => void
  const entered = new Promise<void>(resolve => { markEntered = resolve })
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const deliveries: string[] = []
  const f = await fixture(t, {
    onEvent: async event => {
      if (event.commandId !== command.id) return
      deliveries.push(event.commandId)
      markEntered()
      await gate
    },
  })
  t.after(() => f.adapter.dispose().catch(() => {}))

  const committing = f.runtime.commit(command, host.id)
  await entered
  let disposed = false
  const disposing = f.adapter.dispose().then(() => { disposed = true })
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(disposed, false, 'dispose must not complete while delivery is queued')
  release()
  await committing
  await disposing
  assert.deepEqual(deliveries, [command.id])
  assert.equal(mirroredHashes(f.root.session).includes(f.runtime.journal.lookup(command.id)!.hash), true)
})

test('dispose surfaces a queued delivery failure instead of silently succeeding', async (t) => {
  const command = hostCapabilityRevokeCommand('dispose-failure')
  let markEntered!: () => void
  const entered = new Promise<void>(resolve => { markEntered = resolve })
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const f = await fixture(t, {
    onEvent: async event => {
      if (event.commandId !== command.id) return
      markEntered()
      await gate
      throw new Error('derived state unavailable during disposal')
    },
  })
  t.after(() => f.adapter.dispose().catch(() => {}))

  const committing = f.runtime.commit(command, host.id)
  await entered
  const disposal = f.adapter.dispose()
  release()
  await assert.rejects(committing, hasCode('committed-unknown'))
  await assert.rejects(disposal, hasCode('committed-unknown'))
  assert.equal(f.adapter.dispose(), disposal, 'a non-retryable mirror failure must stay memoized')
  assert.equal(mirroredHashes(f.root.session).includes(f.runtime.journal.lookup(command.id)!.hash), false)
})

test('replaying an earlier gap cannot unblock a later undelivered event', async (t) => {
  const first = hostCapabilityRevokeCommand('continuous-first')
  const second = hostCapabilityRevokeCommand('continuous-second')
  const third = hostCapabilityRevokeCommand('continuous-third')
  const deliveries: string[] = []
  let failFirst = true
  const f = await fixture(t, { onEvent: event => {
    if (![first.id, second.id, third.id].includes(event.commandId)) return
    deliveries.push(event.commandId)
    if (event.commandId === first.id && failFirst) {
      failFirst = false
      throw new Error('first gap')
    }
  } })
  t.after(() => f.adapter.dispose().catch(() => {}))
  await assert.rejects(f.runtime.commit(first, host.id), hasCode('committed-unknown'))
  await assert.rejects(f.runtime.commit(second, host.id), hasCode('committed-unknown'))
  await f.runtime.commit(first, host.id)
  assert.deepEqual(deliveries, [first.id, first.id, second.id], 'replaying A must deliver blocked B before any later event')
  await f.runtime.commit(third, host.id)
  assert.deepEqual(deliveries, [first.id, first.id, second.id, third.id])
})

test('dispose serializes with attachRoot and failed attach leaves no usable root', async (t) => {
  const f = await fixture(t, { attach: false })
  t.after(() => f.adapter.dispose().catch(() => {}))
  const attaching = f.adapter.attachRoot(f.root)
  const disposing = f.adapter.dispose()
  await assert.rejects(attaching, hasCode('invalid-request'))
  await assert.rejects(disposing, hasCode('committed-unknown'))
  await assert.rejects(f.adapter.start(f.spec()), hasCode('invalid-request'))

  const corrupt = await fixture(t, { attach: false })
  t.after(() => corrupt.adapter.dispose().catch(() => {}))
  await assert.rejects(corrupt.adapter.dispose(), hasCode('committed-unknown'))
  appendMirror(corrupt.root.session, '0'.repeat(64))
  const replacement = new VafDshAdapter(corrupt.kernel.ctx, corrupt.runtime, {
    root: corrupt.root, hostPrincipal: host.id, now: () => 100, priceBook,
  })
  await assert.rejects(replacement.attachRoot(corrupt.root), hasCode('journal-corrupt'))
  await assert.rejects(replacement.start(corrupt.spec()), hasCode('invalid-request'))
  await assert.rejects(replacement.dispose(), hasCode('committed-unknown'))
})

test('dispose invalidates an in-flight start and cleans its activation', async (t) => {
  const f = await fixture(t)
  t.after(() => f.adapter.dispose().catch(() => {}))
  const gate = deferred()
  const entered = deferred()
  const subagents = f.kernel.ctx.get('subagents')!
  const startActivation = subagents.startActivation.bind(subagents)
  subagents.startActivation = (async options => {
    entered.resolve()
    await gate.promise
    return startActivation(options)
  }) as typeof subagents.startActivation
  const starting = f.adapter.start(f.spec())
  await entered.promise
  const disposing = f.adapter.dispose()
  gate.resolve()
  await assert.rejects(starting, hasCode('invalid-request'))
  await disposing
  assert.equal(f.kernel.ctx.agents.get(SessionId(childId as never)), undefined)
})

test('dispose invalidates an in-flight send host call', async (t) => {
  const f = await fixture(t)
  t.after(() => f.adapter.dispose().catch(() => {}))
  const handle = await f.adapter.start(f.spec())
  const subagents = f.kernel.ctx.get('subagents')!
  const gate = deferred()
  const entered = deferred()
  subagents.sendMessage = async (...args) => {
    entered.resolve()
    await gate.promise
    return 'message-disposed' as never
  }
  const sending = f.adapter.send(handle, childId, [], new AbortController().signal)
  await entered.promise
  const disposing = f.adapter.dispose()
  gate.resolve()
  await assert.rejects(sending, hasCode('invalid-request'))
  await disposing
})

test('dispose invalidates an in-flight drain host call', async (t) => {
  const f = await fixture(t)
  t.after(() => f.adapter.dispose().catch(() => {}))
  const handle = await f.adapter.start(f.spec())
  const subagents = f.kernel.ctx.get('subagents')!
  const drainDescendants = subagents.drainDescendants.bind(subagents)
  const gate = deferred()
  const entered = deferred()
  subagents.drainDescendants = async (...args) => {
    entered.resolve()
    await gate.promise
    return drainDescendants(...args)
  }
  const draining = f.adapter.drain([handle])
  await entered.promise
  const disposing = f.adapter.dispose()
  gate.resolve()
  await assert.rejects(draining, hasCode('invalid-request'))
  await disposing
})

test('settlement retains reservation and cursor across failures and disposal surfaces settlement errors', async (t) => {
  const f = await fixture(t)
  t.after(() => f.adapter.dispose().catch(() => {}))
  await f.adapter.start(f.spec())
  const child = f.kernel.ctx.agents.get(SessionId(childId as never))!
  const settleReservation = f.runtime.settleReservation.bind(f.runtime)
  const requests: string[] = []
  let fail = true
  f.runtime.settleReservation = async (request, actor) => {
    requests.push(request.id)
    if (fail) throw new Error('settlement temporarily unavailable')
    return settleReservation(request, actor)
  }
  const step = { step: 'settlement-retry' }
  await assert.rejects(f.adapter.beforeTool(child, step), /settlement temporarily unavailable/)
  assert.equal(Object.values(f.runtime.snapshot().budget).filter(row => row.state === 'reserved').length, 1)
  fail = false
  await f.adapter.beforeTool(child, step)
  assert.equal(requests.length, 2)
  assert.equal(requests[0], requests[1], 'retry uses the exact settlement command id')
  assert.equal(Object.values(f.runtime.snapshot().budget).filter(row => row.state === 'reserved').length, 1)

  f.runtime.settleReservation = async () => { throw new Error('settlement disposal failure') }
  await assert.rejects(f.adapter.dispose(), /settlement disposal failure/)
})

test('failed disposal retries retained settlement instead of memoizing rejection', async (t) => {
  const f = await fixture(t)
  t.after(() => f.adapter.dispose().catch(() => {}))
  await f.adapter.start(f.spec())
  const settleReservation = f.runtime.settleReservation.bind(f.runtime)
  const requests: Parameters<VafRuntime['settleReservation']>[0][] = []
  let failAfterCommit = true
  f.runtime.settleReservation = async (request, actor) => {
    requests.push(structuredClone(request))
    const event = await settleReservation(request, actor)
    if (failAfterCommit) {
      failAfterCommit = false
      throw new VafError('committed-unknown', 'Injected disposal settlement failure after commit')
    }
    return event
  }

  await assert.rejects(f.adapter.dispose(), /Injected disposal settlement failure/)
  assert.equal(requests.length, 1)
  await f.adapter.dispose()

  assert.equal(requests.length, 2)
  assert.deepEqual(requests[1], requests[0], 'disposal retry must reuse the retained settlement request')
  const settlementEvent = f.runtime.events().find(event => event.commandId === requests[0].id)!
  const settlements = mirroredHashes(f.root.session).filter(hash => hash === settlementEvent.hash)
  assert.equal(settlements.length, 1, 'exact retry must not duplicate the Session mirror')
  assert.equal(Object.values(f.runtime.snapshot().budget).some(row => row.state === 'reserved'), false)
})

test('reserveNext is serialized, dedupes only after success, and retries the exact request', async (t) => {
  const f = await fixture(t)
  t.after(() => f.adapter.dispose().catch(() => {}))
  await f.adapter.start(f.spec())
  const child = f.kernel.ctx.agents.get(SessionId(childId as never))!
  const reserveEstimated = f.runtime.reserveEstimated.bind(f.runtime)
  const requests: Parameters<VafRuntime['reserveEstimated']>[0][] = []
  let active = 0
  let maxActive = 0
  let failFollowup = true
  f.runtime.reserveEstimated = async (request, actor) => {
    requests.push(structuredClone(request))
    active += 1
    maxActive = Math.max(maxActive, active)
    try {
      await new Promise<void>(resolve => setImmediate(resolve))
      if (failFollowup) {
        failFollowup = false
        throw new Error('reservation temporarily unavailable')
      }
      return reserveEstimated(request, actor)
    } finally {
      active -= 1
    }
  }
  const step = { step: 'reservation-retry' }
  await Promise.allSettled([
    f.adapter.beforeTool(child, step),
    f.adapter.beforeTool(child, step),
  ])
  assert.equal(requests.length, 2, 'failed follow-up and serialized exact retry')
  await f.adapter.beforeTool(child, step)
  assert.deepEqual(requests[0], requests[1], 'retry preserves id, estimate, and all request fields')
  assert.equal(maxActive, 1)
  await f.adapter.beforeTool(child, step)
  assert.equal(requests.length, 2, 'successful tool step is deduplicated')
})

test('beforeTool rejects non-live identity and session impostors', async (t) => {
  const f = await fixture(t)
  t.after(() => f.adapter.dispose().catch(() => {}))
  await f.adapter.start(f.spec())
  const child = f.kernel.ctx.agents.get(SessionId(childId as never))!
  const before = f.runtime.events().length
  await assert.rejects(f.adapter.beforeTool(Object.create(child), {}), hasCode('not-live-principal'))
  await assert.rejects(f.adapter.beforeTool({ ...child, session: Object.create(null) }, {}), hasCode('not-live-principal'))
  assert.equal(f.runtime.events().length, before)
})

test('dispose mirrors settlement commits before removing the commit subscription', async (t) => {
  const f = await fixture(t, { attach: false })
  const onCommit = f.runtime.onCommit.bind(f.runtime)
  let checked = false
  f.runtime.onCommit = listener => {
    const unsubscribe = onCommit(listener)
    return () => {
      const settlement = f.runtime.events().find(event => event.commandId.startsWith('vaf:settle:'))
      assert.ok(settlement !== undefined && mirroredHashes(f.root.session).includes(settlement.hash), 'settlement must be mirrored before unsubscribe')
      checked = true
      unsubscribe()
    }
  }
  await f.adapter.attachRoot(f.root)
  await f.adapter.start(f.spec())
  await f.adapter.dispose()
  assert.equal(checked, true)
})

test('failed activation publication surfaces cleanup failures', async (t) => {
  const f = await fixture(t)
  t.after(() => f.adapter.dispose().catch(() => {}))
  const subagents = f.kernel.ctx.get('subagents')!
  subagents.startActivation = async () => ({
    dispose: async () => { throw new Error('activation cleanup failed') },
  }) as never
  await assert.rejects(f.adapter.start(f.spec()), /activation cleanup failed/)
})

test('dispose fails for committed events that never had a mirror subscription', async (t) => {
  const f = await fixture(t, { attach: false })
  await f.adapter.start(f.spec())
  await assert.rejects(f.adapter.dispose(), hasCode('committed-unknown'))
})

test('dispose surfaces background interrupt settlement failures', async (t) => {
  const f = await fixture(t)
  await f.adapter.start(f.spec())
  f.runtime.settleReservation = async () => { throw new Error('background settlement failed') }
  f.adapter.interrupt(childId, { principal: host.id, reason: 'test' })
  await assert.rejects(f.adapter.dispose(), /background settlement failed/)
})

test('failed attach catch-up removes its root and commit subscription', async (t) => {
  let fail = true
  let callbacks = 0
  const f = await fixture(t, { attach: false, onEvent: () => {
    callbacks += 1
    if (fail) throw new Error('attach callback failed')
  } })
  t.after(() => f.adapter.dispose().catch(() => {}))
  await assert.rejects(f.adapter.attachRoot(f.root), hasCode('committed-unknown'))
  await assert.rejects(f.adapter.start(f.spec()), hasCode('invalid-request'))
  fail = false
  const before = callbacks
  await f.runtime.commit(hostCapabilityRevokeCommand('after-failed-attach'), host.id)
  assert.equal(callbacks, before, 'failed attach must not leave an active subscription')
  await assert.rejects(f.adapter.dispose(), hasCode('committed-unknown'))
})

test('failed start retains a failed settlement for disposal retry', async (t) => {
  const f = await fixture(t)
  t.after(() => f.adapter.dispose().catch(() => {}))
  const subagents = f.kernel.ctx.get('subagents')!
  subagents.startActivation = async () => { throw new Error('activation failed') }
  const settleReservation = f.runtime.settleReservation.bind(f.runtime)
  let failSettlement = true
  f.runtime.settleReservation = async (request, actor) => {
    if (failSettlement) throw new Error('start settlement failed')
    return settleReservation(request, actor)
  }
  await assert.rejects(f.adapter.start(f.spec()), /start settlement failed/)
  failSettlement = false
  await f.adapter.dispose()
  assert.equal(Object.values(f.runtime.snapshot().budget).some(row => row.state === 'reserved'), false)
})

test('send rejects an unmanaged live descendant before host dispatch', async (t) => {
  const f = await fixture(t)
  t.after(() => f.adapter.dispose().catch(() => {}))
  const subagents = f.kernel.ctx.get('subagents')!
  const activation = await subagents.startActivation({
    provider: 'spawn', label: 'Unmanaged descendant', name: 'unmanaged-descendant',
    childId: SessionId('vaf-unmanaged-descendant'), parent: f.root,
    prompt: [{ type: 'text', text: 'Unmanaged live descendant.' }],
    signal: new AbortController().signal, delivery: 'caller',
    agentOptions: { provider: 'atn-script', model: 'deterministic', maxTokens: 64 },
  })
  t.after(() => activation.dispose())
  const descendant = f.kernel.ctx.agents.get(SessionId('vaf-unmanaged-descendant'))
  assert.ok(descendant)
  const sendMessage = subagents.sendMessage.bind(subagents)
  let dispatches = 0
  subagents.sendMessage = async (...args) => {
    dispatches += 1
    return sendMessage(...args)
  }
  const before = f.runtime.events().length

  await assert.rejects(f.adapter.send({ id: descendant.id, sessionId: descendant.id }, descendant.id, [], new AbortController().signal), hasCode('not-live-principal'))
  assert.equal(dispatches, 0, 'an unmanaged descendant must never reach host dispatch')
  assert.equal(f.runtime.events().length, before, 'rejection must not invent a reservation')
})

test('failed start retry preserves the prior reservation and usage cursor after settlement failure', async (t) => {
  const f = await fixture(t)
  t.after(() => f.adapter.dispose().catch(() => {}))
  const subagents = f.kernel.ctx.get('subagents')!
  const startActivation = subagents.startActivation.bind(subagents)
  let firstActivation: { dispose(): Promise<void> } | undefined
  let starts = 0
  subagents.startActivation = (async options => {
    starts += 1
    if (starts === 1) {
      firstActivation = await startActivation(options)
      const child = f.kernel.ctx.agents.get(SessionId(childId))
      assert.ok(child)
      child.session.append('assistant/message', {
        turn: 1, step: 1,
        message: {
          id: 'failed-start-usage' as never, role: 'assistant',
          content: [{ type: 'text', text: 'Usage from the failed start.' }],
          source: { kind: 'model', provider: 'atn-script', model: 'deterministic' },
        },
        stream: [],
        usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 },
      }, { surfaceOp: 'append' })
      throw new Error('activation failed after publication')
    }
    throw new Error('retry activation failed')
  }) as typeof subagents.startActivation
  t.after(async () => { await firstActivation?.dispose() })
  const reserveEstimated = f.runtime.reserveEstimated.bind(f.runtime)
  const reservationCommands: string[] = []
  f.runtime.reserveEstimated = async (request, actor) => {
    reservationCommands.push(request.id)
    return reserveEstimated(request, actor)
  }
  const settleReservation = f.runtime.settleReservation.bind(f.runtime)
  const settlements: Parameters<VafRuntime['settleReservation']>[0][] = []
  let failSettlement = true
  f.runtime.settleReservation = async (request, actor) => {
    settlements.push(structuredClone(request))
    if (failSettlement) throw new Error('start settlement failed')
    return settleReservation(request, actor)
  }

  await assert.rejects(f.adapter.start(f.spec()), /start settlement failed/)
  assert.equal(settlements.length, 1)
  assert.deepEqual(settlements[0].usage, { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 })
  failSettlement = false
  await assert.rejects(f.adapter.start(f.spec()), /retry activation failed/)
  await f.adapter.dispose()

  assert.equal(reservationCommands.length, 2)
  assert.notEqual(reservationCommands[0], reservationCommands[1], 'same-actor retry must reserve beyond the retained attempt')
  assert.equal(settlements[1]?.id, settlements[0].id, 'retry must first settle the retained reservation with its original command id')
  assert.deepEqual(settlements[1]?.usage, settlements[0].usage, 'retry must not advance past usage owned by the failed reservation')
  assert.equal(Object.values(f.runtime.snapshot().budget).some(row => row.state === 'reserved'), false)
})

test('committed-unknown during initial reserve retains settlement ownership through disposal', async (t) => {
  let failReservationMirror = true
  const f = await fixture(t, { onEvent: event => {
    if (failReservationMirror && event.payload.type === 'budget.reserve') throw new Error('reservation mirror unavailable')
  } })
  t.after(() => f.adapter.dispose().catch(() => {}))
  const reserveEstimated = f.runtime.reserveEstimated.bind(f.runtime)
  let reserveRequest: Parameters<VafRuntime['reserveEstimated']>[0] | undefined
  f.runtime.reserveEstimated = async (request, actor) => {
    reserveRequest = structuredClone(request)
    return reserveEstimated(request, actor)
  }

  await assert.rejects(f.adapter.start(f.spec()), error => {
    const failures = error instanceof AggregateError ? error.errors : [error]
    return failures.some(failure => hasCode('committed-unknown')(failure))
  })
  assert.ok(reserveRequest)
  assert.equal(Object.values(f.runtime.snapshot().budget).length, 1)

  failReservationMirror = false
  await f.runtime.reserveEstimated(reserveRequest, childPrincipal)
  await f.adapter.dispose()
  assert.equal(f.runtime.events().some(event => event.payload.type === 'budget.settle'), true,
    'disposal must commit settlement for the reservation recovered from committed-unknown')
  assert.equal(Object.values(f.runtime.snapshot().budget).some(row => row.state === 'reserved'), false,
    'disposal must settle the reservation committed before the initial reserve rejected')
})

test('start reuses the host-preserved live activation on supervised restart', async (t) => {
  const f = await fixture(t)
  t.after(() => f.adapter.dispose().catch(() => {}))
  const subagents = f.kernel.ctx.get('subagents')!
  const startActivation = subagents.startActivation.bind(subagents)
  let starts = 0
  subagents.startActivation = (async options => {
    starts += 1
    return startActivation(options)
  }) as typeof subagents.startActivation

  const handle = await f.adapter.start(f.spec())
  const child = f.kernel.ctx.agents.get(SessionId(childId))
  assert.ok(child)
  assert.equal(starts, 1)
  f.adapter.interrupt(childId, { principal: host.id, reason: 'supervised restart' })
  const restarted = await f.adapter.start(f.spec())

  assert.equal(starts, 1, 'restart must reuse the resident activation instead of reserving the child id again')
  assert.equal(restarted.sessionId, childId)
  assert.equal(f.kernel.ctx.agents.get(SessionId(childId)), child)
  assert.equal(handle.sessionId, restarted.sessionId)
})

test('restarted resident actor reserves from current history and next content', async (t) => {
  const f = await fixture(t)
  t.after(() => f.adapter.dispose().catch(() => {}))
  const handle = await f.adapter.start(f.spec())
  const child = f.kernel.ctx.agents.get(SessionId(childId))
  assert.ok(child)
  await f.adapter.send(handle, childId, [{ type: 'text', text: 'Prior resident history.' }], new AbortController().signal)
  await child.whenIdle()
  const reserveEstimated = f.runtime.reserveEstimated.bind(f.runtime)
  const requests: Parameters<VafRuntime['reserveEstimated']>[0][] = []
  f.runtime.reserveEstimated = async (request, actor) => {
    requests.push(structuredClone(request))
    return reserveEstimated(request, actor)
  }

  f.adapter.interrupt(childId, { principal: host.id, reason: 'restart before new paid input' })
  const restarted = await f.adapter.start(f.spec())
  assert.equal(requests.length, 0, 'reusing a resident Actor must not pre-reserve from the original prompt alone')

  f.kernel.ctx.get('subagents')!.sendMessage = async () => 'restart-reserved-message' as never
  const content = [{ type: 'text' as const, text: 'New paid input after restart.' }]
  await f.adapter.send(restarted, childId, content, new AbortController().signal)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].estimate.inputTokens, estimateTokens(JSON.stringify([...child.session.deriveMessages(), { role: 'user', content }])),
    'the dispatch reservation must include resident history and the actual next content')
  await f.adapter.dispose()
})

test('send dispatch keeps its reservation while interrupt settlement is queued', async (t) => {
  const f = await fixture(t)
  t.after(() => f.adapter.dispose().catch(() => {}))
  const handle = await f.adapter.start(f.spec())
  const child = f.kernel.ctx.agents.get(SessionId(childId))
  assert.ok(child)
  await child.whenIdle()
  const subagents = f.kernel.ctx.get('subagents')!
  const settleReservation = f.runtime.settleReservation.bind(f.runtime)
  const dispatchEntered = deferred()
  const releaseDispatch = deferred()
  const settlementEntered = deferred()
  const releaseSettlement = deferred()
  let gateSettlement = false
  f.runtime.settleReservation = async (request, actor) => {
    if (gateSettlement) {
      settlementEntered.resolve()
      await releaseSettlement.promise
    }
    return settleReservation(request, actor)
  }
  subagents.sendMessage = async () => {
    dispatchEntered.resolve()
    await releaseDispatch.promise
    return 'raced-message' as never
  }

  const sending = f.adapter.send(handle, childId, [], new AbortController().signal)
  await dispatchEntered.promise
  const reserved = Object.values(f.runtime.snapshot().budget).find(row => row.state === 'reserved')
  assert.ok(reserved)
  const capabilityId = 'vaf:host-cap:budget.settle:' + reserved.id
  if (!Object.hasOwn(f.runtime.view().capabilities, capabilityId)) {
    await f.runtime.commit({
      type: 'capability.issue', id: commandId('vaf:host-grant:budget.settle:' + reserved.id), at: 100,
      capability: {
        id: capabilityId, issuer: host.id, principal: host.id, action: 'budget.settle', resource: reserved.id,
        labels: { confidentiality: 0, integrity: 100 }, expiresAt: Number.MAX_SAFE_INTEGER, epoch: 0, caveats: [],
      },
    }, host.id)
  }
  gateSettlement = true
  f.adapter.interrupt(childId, { principal: host.id, reason: 'race dispatch settlement' })
  const settlementStartedDuringDispatch = await Promise.race([
    settlementEntered.promise.then(() => true),
    (async () => {
      for (let attempt = 0; attempt < 5; attempt += 1) await new Promise<void>(resolve => setImmediate(resolve))
      return false
    })(),
  ])
  releaseSettlement.resolve()
  releaseDispatch.resolve()
  await sending
  await f.adapter.dispose()
  assert.equal(settlementStartedDuringDispatch, false, 'interrupt settlement must wait for host dispatch serialization')
})

for (const mode of ['wait', 'drain'] as const) {
  test(mode + ' barrier does not settle a successor send reservation', async (t) => {
    const f = await fixture(t)
    t.after(() => f.adapter.dispose().catch(() => {}))
    const handle = await f.adapter.start(f.spec())
    const child = f.kernel.ctx.agents.get(SessionId(childId))
    assert.ok(child)
    await child.whenIdle()
    const subagents = f.kernel.ctx.get('subagents')!
    const entered = deferred()
    const release = deferred()
    if (mode === 'wait') {
      const waitForTreeWork = subagents.waitForTreeWork.bind(subagents)
      subagents.waitForTreeWork = async root => {
        entered.resolve()
        await release.promise
        return waitForTreeWork(root)
      }
    } else {
      const drainDescendants = subagents.drainDescendants.bind(subagents)
      subagents.drainDescendants = async roots => {
        entered.resolve()
        await release.promise
        return drainDescendants(roots)
      }
    }
    subagents.sendMessage = async () => 'successor-message' as never

    const barrier = mode === 'wait' ? f.adapter.wait(handle) : f.adapter.drain([handle])
    await entered.promise
    await f.adapter.send(handle, childId, [], new AbortController().signal)
    release.resolve()
    await barrier

    assert.equal(Object.values(f.runtime.snapshot().budget).some(row => row.state === 'reserved'), true,
      mode + ' must leave the successor reservation owned by its in-flight paid turn')
    await f.adapter.dispose()
  })

  test(mode + ' barrier does not claim a reservation that was still pending', async (t) => {
    const f = await fixture(t)
    t.after(() => f.adapter.dispose().catch(() => {}))
    const handle = await f.adapter.start(f.spec())
    const child = f.kernel.ctx.agents.get(SessionId(childId))
    assert.ok(child)
    await child.whenIdle()
    const reserveEstimated = f.runtime.reserveEstimated.bind(f.runtime)
    const reserveEntered = deferred()
    const releaseReserve = deferred()
    let blockReserve = false
    f.runtime.reserveEstimated = async (request, actor) => {
      if (blockReserve) {
        blockReserve = false
        reserveEntered.resolve()
        await releaseReserve.promise
      }
      return reserveEstimated(request, actor)
    }
    f.kernel.ctx.get('subagents')!.sendMessage = async () => 'pending-successor-message' as never

    blockReserve = true
    const sending = f.adapter.send(handle, childId, [], new AbortController().signal)
    await reserveEntered.promise
    const barrier = mode === 'wait' ? f.adapter.wait(handle) : f.adapter.drain([handle])
    releaseReserve.resolve()
    await Promise.all([sending, barrier])

    assert.equal(Object.values(f.runtime.snapshot().budget).some(row => row.state === 'reserved'), true,
      mode + ' must not treat an undispatched pending reservation as joined host work')
    await f.adapter.dispose()
  })
}

test('queued send revalidates exact managed identity before dispatch', async (t) => {
  const f = await fixture(t)
  t.after(() => f.adapter.dispose().catch(() => {}))
  const handle = await f.adapter.start(f.spec())
  const child = f.kernel.ctx.agents.get(SessionId(childId))
  assert.ok(child)
  await child.whenIdle()
  const agents = f.kernel.ctx.agents
  const get = agents.get.bind(agents)
  const reserveEstimated = f.runtime.reserveEstimated.bind(f.runtime)
  const reserveEntered = deferred()
  const releaseReserve = deferred()
  let blockReserve = false
  f.runtime.reserveEstimated = async (request, actor) => {
    if (blockReserve) {
      blockReserve = false
      reserveEntered.resolve()
      await releaseReserve.promise
    }
    return reserveEstimated(request, actor)
  }
  let dispatches = 0
  f.kernel.ctx.get('subagents')!.sendMessage = async () => {
    dispatches += 1
    return 'replacement-message' as never
  }

  blockReserve = true
  const sending = f.adapter.send(handle, childId, [], new AbortController().signal)
  await reserveEntered.promise
  const replacement = Object.create(child) as typeof child
  Object.defineProperty(replacement, 'session', { value: { snapshotEvents: () => [] } })
  agents.get = ((id: Parameters<typeof get>[0]) => id === childId ? replacement : get(id)) as typeof get
  releaseReserve.resolve()
  try {
    const error = await sending.then(() => undefined, failure => failure)
    assert.ok(error, 'a same-id replacement must invalidate the queued send')
    const failures = error instanceof AggregateError ? error.errors : [error]
    assert.equal(failures.some(failure => hasCode('not-live-principal')(failure)), true)
    assert.equal(dispatches, 0, 'dispatch must not target a replacement Agent or Session')
    await f.adapter.dispose()
    assert.equal(Object.values(f.runtime.snapshot().budget).some(row => row.state === 'reserved'), false,
      'cleanup must settle the committed reservation from the retained Session even while the replacement remains published')
  } finally {
    agents.get = get
  }
})

test('failed settlement retries the exact committed request without repricing changed usage', async (t) => {
  const f = await fixture(t)
  t.after(() => f.adapter.dispose().catch(() => {}))
  const handle = await f.adapter.start(f.spec())
  const child = f.kernel.ctx.agents.get(SessionId(childId))
  assert.ok(child)
  await child.whenIdle()
  f.kernel.ctx.get('subagents')!.sendMessage = async () => 'settlement-retry-message' as never
  const appendUsage = (id: string, inputTokens: number, outputTokens: number) => child.session.append('assistant/message', {
    turn: 1, step: 1,
    message: {
      id: id as never, role: 'assistant', content: [{ type: 'text', text: id }],
      source: { kind: 'model', provider: 'atn-script', model: 'deterministic' },
    },
    stream: [],
    usage: { inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 },
  }, { surfaceOp: 'append' })
  const settleReservation = f.runtime.settleReservation.bind(f.runtime)
  const requests: Parameters<VafRuntime['settleReservation']>[0][] = []
  let committedUnknownFailures = 2
  f.runtime.settleReservation = async (request, actor) => {
    requests.push(structuredClone(request))
    const event = await settleReservation(request, actor)
    if (committedUnknownFailures > 0) {
      committedUnknownFailures -= 1
      throw new VafError('committed-unknown', 'Injected settlement delivery failure after commit')
    }
    return event
  }

  appendUsage('settlement-usage-first', 10, 5)
  await assert.rejects(f.adapter.send(handle, childId, [], new AbortController().signal), error => {
    const failures = error instanceof AggregateError ? error.errors : [error]
    return failures.some(failure => hasCode('committed-unknown')(failure))
  })
  appendUsage('settlement-usage-second', 20, 7)
  await f.adapter.send(handle, childId, [], new AbortController().signal)
  await f.adapter.dispose()

  assert.equal(requests.length, 4)
  assert.deepEqual(requests[1], requests[0], 'the immediate failure retry must reuse the exact settlement payload')
  assert.deepEqual(requests[2], requests[0], 'committed-unknown retry must reuse the exact settlement payload and cursor')
  assert.equal(Object.values(f.runtime.snapshot().budget).some(row => row.state === 'reserved'), false)
})

test('dispose surfaces activation cleanup failures', async (t) => {
  const f = await fixture(t)
  const subagents = f.kernel.ctx.get('subagents')!
  const startActivation = subagents.startActivation.bind(subagents)
  subagents.startActivation = (async options => {
    const activation = await startActivation(options)
    const wrapped = Object.create(activation) as typeof activation
    wrapped.dispose = async () => { throw new Error('dispose activation cleanup failed') }
    return wrapped
  }) as typeof subagents.startActivation
  await f.adapter.start(f.spec())
  await assert.rejects(f.adapter.dispose(), /dispose activation cleanup failed/)
})

test('real tool cycle includes the actual tool-result text at beforeTool and in follow-up history', async (t) => {
  const f = await fixture(t)
  t.after(() => f.adapter.dispose().catch(() => {}))
  const resultText = 'actual host tool result: ledger total is 42'
  let checkedAtBoundary = false
  let estimates: Parameters<VafRuntime['reserveEstimated']>[0]['estimate'][] = []
  const reserveEstimated = f.runtime.reserveEstimated.bind(f.runtime)
  f.runtime.reserveEstimated = async (request, actor) => {
    estimates.push(structuredClone(request.estimate))
    return reserveEstimated(request, actor)
  }
  f.kernel.ctx.tools.register(defineTool({
    name: 'adapter_history_fixture',
    description: 'Return a deterministic history marker.',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
    async execute(_args, exec) {
      const agent = exec.agent!
      await f.adapter.beforeTool(agent, exec.toolStep)
      if (!checkedAtBoundary) {
        const messages = JSON.stringify(agent.session.deriveMessages())
        assert.equal(messages.includes(resultText), false, 'the current result does not exist before its tool executes')
      } else {
        const messages = JSON.stringify(agent.session.deriveMessages())
        assert.equal(messages.includes(resultText), true, 'prior real tool result must be in derived history at beforeTool')
        assert.equal(estimates.at(-1)!.inputTokens, estimateTokens(messages))
      }
      checkedAtBoundary = true
      return resultText
    },
  }))
  const handle = await f.adapter.start(f.spec())
  const child = f.kernel.ctx.agents.get(SessionId(childId as never))!
  f.kernel.model.enqueue(childId, [
    { tool: 'adapter_history_fixture', args: {} },
    { tool: 'adapter_history_fixture', args: {} },
  ])
  await f.adapter.send(handle, childId, [], new AbortController().signal)
  await child.whenIdle()
  assert.equal(checkedAtBoundary, true)
  assert.equal(estimates.length, 3, 'initial, follow-up send, and between-tool-step reservations')
  const history = child.session.deriveMessages()
  const historyText = JSON.stringify(history)
  assert.equal(historyText.includes(resultText), true)
  assert.equal(history.filter(message => JSON.stringify(message).includes(resultText)).length >= 2, true)
  const content = [{ type: 'text' as const, text: 'Follow-up after real tool results.' }]
  const before = history.length
  await f.adapter.send(handle, childId, content, new AbortController().signal)
  assert.equal(estimates.at(-1)!.inputTokens, estimateTokens(JSON.stringify([...history.slice(0, before), { role: 'user', content }])))
})

