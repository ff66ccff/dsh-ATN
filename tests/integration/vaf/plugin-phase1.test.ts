/**
 * Phase 1 VAF service assembly tests on the real Harness kernel.
 *
 * Recovery, capability issuance, Remote ownership, and terminal retry are
 * exercised without running an autonomous model-backed Contract.
 *
 * @module dsh-atn/tests/integration/vaf/plugin-phase1
 */
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Context, Service } from '@deepseek-ai/cordis'
import TeamService from '@deepseek-ai/dsh-agent-team'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { SessionId } from '@deepseek-ai/dsh-session'
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import * as SpawnInProcess from '@deepseek-ai/dsh-subagent-spawn-in-process'
import WorkingDirectoryService from '@deepseek-ai/dsh-working-directory'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import type { RemoteAccessBinding } from '@deepseek-ai/dsh-api-remote-access'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { HistoryController } from '@deepseek-ai/dsh-api-session-controller/src/history/controller.ts'
import type { SessionEventFrame, SessionEventsPage, SessionObserveEventRequest, SessionPageRequest } from '@deepseek-ai/dsh-api-session-controller'
import { bindTypertRemote, Remote, remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import { FileArtifactStore, hashArtifactBytes } from '../../../src/vaf/artifact-store.ts'
import { FileJournal } from '../../../src/vaf/journal.ts'
import { StaticPriceBook } from '../../../src/vaf/price-book.ts'
import type { VafRuntime } from '../../../src/vaf/runtime.ts'
import {
  VafError,
  commandId,
  contractId,
  missionId,
  principalId,
  type Action,
  type PrincipalId,
  type VafCommand,
  type VafEvent,
} from '../../../src/vaf/protocol.ts'
import { VafPlugin, type VafServiceOptions } from '../../../src/vaf/plugin.ts'
import CcePlugin from '../../../src/cce/plugin.ts'
import { bootKernel, createHostAgent, type Kernel } from '../../fixtures/kernel.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    'vaf-plugin-guest': { readonly kind: 'vaf-plugin-guest'; readonly id: string }
  }
}

const host = principalId('vaf-host')
const seededMission = missionId('mission-seeded')
const seededContract = contractId('contract-seeded')
const budgetDomain = defineDomain({
  name: 'dsh_atn_vaf', version: 1,
  tables: { budgets: domainTable(z.object({ serialized: z.string(), hardStopped: z.boolean() }).strict()) },
})

class FakeSidebar extends Service {
  readonly tabs = new Map<string, unknown>()
  constructor(ctx: Context) { super(ctx, 'betterSidebar') }
  registerTab(descriptor: { id: string }): () => void {
    this.tabs.set(descriptor.id, descriptor)
    return () => { this.tabs.delete(descriptor.id) }
  }
}

class HistoryTestSessionQuery extends SessionQueryEngine {
  async searchSessions(): Promise<never> { throw new Error('Session search is not used by the history security test') }
  async searchEvents(): Promise<never> { throw new Error('Session search is not used by the history security test') }
}

class SessionHistoryProbe extends Service {
  static inject = ['sessionQuery']
  readonly typertRemote = bindTypertRemote(this, 'sessionHistoryProbe', { namespace: 'session' })
  private readonly history = new HistoryController(this.ctx)

  constructor(ctx: Context) {
    super(ctx, 'sessionHistoryProbe')
  }

  @Remote({ resources: { session: (request: SessionPageRequest) => request.address.kind === 'session' ? request.address.sessionId : request.address.childSessionId } })
  events(request: SessionPageRequest, signal: AbortSignal): Promise<SessionEventsPage> {
    return this.history.events(request, signal)
  }

  @Remote({ mode: 'stream', resources: { session: (request: SessionObserveEventRequest) => request.address.kind === 'session' ? request.address.sessionId : request.address.childSessionId } })
  observeEvent(request: SessionObserveEventRequest, signal: AbortSignal): AsyncIterable<SessionEventFrame> {
    return this.history.observeEvent(request, signal)
  }
}

async function loadCollaboration(kernel: Kernel): Promise<void> {
  await kernel.ctx.plugin(LocalFileSystem, { cwd: kernel.scratch })
  await kernel.ctx.plugin(WorkingDirectoryService, { defaultDirectory: kernel.scratch })
  await kernel.ctx.plugin(SubagentRuntime)
  await kernel.ctx.plugin(SpawnInProcess)
  await kernel.ctx.plugin(TeamService)
}

function options(scratch: string): VafServiceOptions {
  return { dataDir: join(scratch, 'vaf-data'), now: () => 100, hostPrincipal: host }
}

function stateDirectory(scratch: string, sessionId: string, dataDir = 'vaf-data'): string {
  const key = createHash('sha256').update(sessionId).digest('hex')
  return join(scratch, dataDir, key)
}

function hasCode(code: string): (error: unknown) => boolean {
  return error => error instanceof Error && 'code' in error && error.code === code
}

function toolCapabilityId(principal: PrincipalId, action: Action, resource: string, caveats: readonly string[]): string {
  return 'vaf:tool-cap:' + createHash('sha256').update(JSON.stringify([principal, action, resource, ...caveats])).digest('hex')
}

async function replaceStoredBudget(kernel: Kernel, sessionId: string, record: { serialized: string; hardStopped: boolean }): Promise<void> {
  const key = createHash('sha256').update(sessionId).digest('hex')
  const domain = await kernel.ctx.storageDomain.open(budgetDomain)
  try {
    await domain.table('budgets').put(key, record)
  } finally {
    await domain.close()
  }
}

async function seedState(
  scratch: string,
  sessionId: string,
  settings: { hostKind?: 'service' | 'agent'; settle?: boolean; budget?: number; priorSettled?: number } = {},
) {
  const directory = stateDirectory(scratch, sessionId)
  const journal = new FileJournal(join(directory, 'journal.jsonl'))
  const artifacts = new FileArtifactStore(join(directory, 'artifacts'))
  await journal.append({
    type: 'principal.register', id: commandId('seed-host'), at: 0,
    principal: { id: host, kind: settings.hostKind ?? 'service', displayName: 'VAF Host', epoch: 0 },
  }, host)
  await journal.append({
    type: 'principal.register', id: commandId('seed-root'), at: 0,
    principal: { id: principalId(sessionId), kind: 'agent', displayName: 'VAF Root', epoch: 0 },
  }, host)
  await journal.append({
    type: 'mission.create', id: commandId('seed-mission'), at: 100,
    missionId: seededMission, objective: 'Recover durable state', successCriteria: 'State is intact',
    constraints: 'No autonomous work', budget: settings.budget ?? 1, deadlineAt: 10_000,
    contracts: [{ id: seededContract, description: 'Seeded evidence Contract', budget: settings.budget ?? 1, deadlineAt: 10_000 }],
  }, host)
  await journal.append({
    type: 'contract.claim', id: commandId('seed-claim'), at: 100,
    missionId: seededMission, contractId: seededContract, leaseMs: 1_000,
  }, principalId(sessionId))
  const content = 'durable Phase 1 evidence'
  const bytes = new TextEncoder().encode(content)
  const hash = hashArtifactBytes(bytes)
  await artifacts.put(hash, bytes, { hash, labels: { confidentiality: 0, integrity: 0 }, producer: principalId(sessionId), status: 'admitted' })
  await journal.append({
    type: 'artifact.publish', id: commandId('seed-artifact'), at: 100,
    missionId: seededMission, contractId: seededContract, artifactHash: hash,
    labels: { confidentiality: 0, integrity: 0 }, inputs: [],
  }, principalId(sessionId))
  const reservation = await journal.append({
    type: 'budget.reserve', id: commandId('seed-reserve'), at: 100,
    missionId: seededMission, contractId: seededContract, amount: 0.25,
  }, host)
  await journal.append({
    type: 'budget.settle', id: commandId('seed-settle'), at: 100,
    reservationId: 'reservation-' + reservation.id, outcome: 'completed', actualUsd: 0.125,
    usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 },
  }, host)
  if (settings.priorSettled !== undefined) {
    const priorMission = missionId('mission-prior-settled')
    const priorContract = contractId('contract-prior-settled')
    await journal.append({
      type: 'mission.create', id: commandId('seed-prior-mission'), at: 100,
      missionId: priorMission, objective: 'Prior settled allocation', successCriteria: 'Budget retained',
      constraints: 'No actors', budget: settings.priorSettled, deadlineAt: 10_000,
      contracts: [{ id: priorContract, description: 'Prior settled Contract', budget: settings.priorSettled, deadlineAt: 10_000 }],
    }, host)
    const priorReservation = await journal.append({
      type: 'budget.reserve', id: commandId('seed-prior-reserve'), at: 100,
      missionId: priorMission, contractId: priorContract, amount: settings.priorSettled,
    }, host)
    await journal.append({
      type: 'budget.settle', id: commandId('seed-prior-settle'), at: 100,
      reservationId: 'reservation-' + priorReservation.id, outcome: 'completed', actualUsd: settings.priorSettled,
      usage: { amount: settings.priorSettled },
    }, host)
  }
  if (settings.settle === true) {
    await journal.append({
      type: 'contract.submit', id: commandId('seed-submit'), at: 100,
      missionId: seededMission, contractId: seededContract, artifactHash: hash,
    }, principalId(sessionId))
    await journal.append({
      type: 'attestation.issue', id: commandId('seed-attestation'), at: 100,
      missionId: seededMission, contractId: seededContract, artifactHash: hash,
      verdict: 'accepted', labels: { confidentiality: 0, integrity: 100 }, expiresAt: 10_000,
    }, host)
  }
  return { bytes, hash }
}

async function seedDerivedArtifact(scratch: string, sessionId: string, baseHash: string) {
  const directory = stateDirectory(scratch, sessionId)
  const journal = new FileJournal(join(directory, 'journal.jsonl'))
  const artifacts = new FileArtifactStore(join(directory, 'artifacts'))
  const bytes = new TextEncoder().encode('legacy derived Phase 1 evidence')
  const hash = hashArtifactBytes(bytes)
  await artifacts.put(hash, bytes, {
    hash, labels: { confidentiality: 0, integrity: 0 }, producer: principalId(sessionId), status: 'admitted',
  })
  await journal.append({
    type: 'artifact.publish', id: commandId('seed-derived-artifact'), at: 100,
    missionId: seededMission, contractId: seededContract, artifactHash: hash,
    labels: { confidentiality: 0, integrity: 0 }, inputs: [baseHash as ReturnType<typeof hashArtifactBytes>],
  }, principalId(sessionId))
  return { bytes, hash }
}

function projectedHash(event: unknown): string | undefined {
  const candidate = event as { type?: string; data?: { version?: unknown; hash?: unknown } }
  if (candidate.type !== 'plugin:vaf/mirror' || candidate.data?.version !== 1 || typeof candidate.data.hash !== 'string') return undefined
  return candidate.data.hash
}

function projectedHashes(session: { snapshotEvents(): readonly unknown[] }): string[] {
  return session.snapshotEvents().map(projectedHash).filter((hash): hash is string => hash !== undefined)
}

test('hydrates journal, artifacts, budget, and outbox before accepting new writes', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-recovery-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  await kernel.ctx.plugin(FakeSidebar)
  const root = await createHostAgent(kernel, 'vaf-phase1-recovery-root')
  const seeded = await seedState(scratch, root.id)

  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  let service = kernel.ctx.vaf
  assert.ok((kernel.ctx.get('betterSidebar') as FakeSidebar).tabs.has('vaf'))
  await service.ensureAgent(root)
  const events = service.runtime(root.session).events()
  const snapshot = service.snapshot(root.session)
  const serializedBudget = service.runtime(root.session).serializeBudget()
  const sessionSeq = root.session.seq
  assert.equal(snapshot.missions[seededMission]?.status, 'executing')
  assert.equal(Object.keys(snapshot.budget).length, 1)
  assert.equal(Object.values(snapshot.budget)[0]?.state, 'settled')
  assert.deepEqual(await service.runtime(root.session).artifacts.get(seeded.hash), seeded.bytes)
  assert.deepEqual(projectedHashes(root.session), events.map(event => event.hash))

  await fiber.dispose()
  const recoveredJournal = new FileJournal(join(stateDirectory(scratch, root.id), 'journal.jsonl'))
  const pending = await recoveredJournal.append({
    type: 'principal.register', id: commandId('seed-pending'), at: 100,
    principal: { id: principalId('pending-principal'), kind: 'agent', displayName: 'Pending', epoch: 0 },
  }, host)
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  service = kernel.ctx.vaf
  await service.ensureAgent(root)
  assert.deepEqual(service.runtime(root.session).events(), [...events, pending])
  assert.deepEqual(service.snapshot(root.session).budget, snapshot.budget)
  assert.equal(service.runtime(root.session).serializeBudget(), serializedBudget)
  assert.deepEqual(await service.runtime(root.session).artifacts.get(seeded.hash), seeded.bytes)
  assert.equal(root.session.seq, sessionSeq + 1, 'startup must replay exactly the undelivered outbox event')
  assert.deepEqual(projectedHashes(root.session), [...events, pending].map(event => event.hash))
  const beforeWrite = service.runtime(root.session).events()

  await service.createMission(root.id, {
    missionId: 'mission-after-recovery', objective: 'Write after recovery', successCriteria: 'Prefix preserved',
    constraints: 'No actors', budget: 1, deadlineAt: 10_000, contracts: [],
  }, new AbortController().signal)
  const recoveredEvents = service.runtime(root.session).events()
  assert.deepEqual(recoveredEvents.slice(0, -2), beforeWrite)
  assert.equal(recoveredEvents.at(-2)?.payload.type, 'capability.issue')
  assert.equal(recoveredEvents.at(-1)?.payload.type, 'mission.create')
  assert.equal(new Set(recoveredEvents.map(event => event.commandId)).size, recoveredEvents.length)
  assert.deepEqual(service.runtime(root.session).outbox().map(entry => entry.cursor), recoveredEvents.map((_, index) => index))
  assert.deepEqual(projectedHashes(root.session), recoveredEvents.map(event => event.hash))
})

test('rebuilds budget reservations when the domain ledger lags committed journal events', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-budget-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-budget-root')
  await seedState(scratch, root.id)
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  await kernel.ctx.vaf.ensureAgent(root)
  await fiber.dispose()

  const journal = new FileJournal(join(stateDirectory(scratch, root.id), 'journal.jsonl'))
  const pending = await journal.append({
    type: 'budget.reserve', id: commandId('pending-reserve'), at: 100,
    missionId: seededMission, contractId: seededContract, amount: 0.5,
  }, host)
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  assert.equal(service.runtime(root.session).events().at(-1)?.id, pending.id)
  assert.equal(service.runtime(root.session).budget.snapshot(seededMission).reserved, 0.5)
  assert.equal(Object.values(service.snapshot(root.session).budget).filter(row => row.state === 'reserved').length, 1)
})

test('rejects a Session mirror mismatch before writing a new journal', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-prefix-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-prefix-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  await kernel.ctx.vaf.ensureAgent(root)
  const sessionSeq = root.session.seq
  await fiber.dispose()

  const otherOptions = { ...options(scratch), dataDir: join(scratch, 'other-vaf-data') }
  fiber = await kernel.ctx.plugin(VafPlugin, otherOptions)
  await assert.rejects(kernel.ctx.vaf.ensureAgent(root), hasCode('journal-corrupt'))
  assert.equal(new FileJournal(join(stateDirectory(scratch, root.id, 'other-vaf-data'), 'journal.jsonl')).events().length, 0)
  assert.equal(root.session.seq, sessionSeq, 'failed assembly must not mirror or append Session records')
})

test('surfaces legacy mirror migration errors before service recovery writes', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-legacy-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-legacy-root')
  await seedState(scratch, root.id)
  const journalPath = join(stateDirectory(scratch, root.id), 'journal.jsonl')
  const before = new FileJournal(journalPath).events()
  appendPluginRecord(root.session, 'plugin:vaf/event', before[0])
  const sessionSeq = root.session.seq
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))

  await assert.rejects(kernel.ctx.vaf.ensureAgent(root), (error: unknown) => {
    assert.equal(error instanceof VafError, true)
    const failure = error as VafError
    assert.equal(failure.code, 'journal-corrupt')
    assert.deepEqual(failure.details, { reason: 'legacy-plaintext', migrationRequired: true })
    return true
  })
  assert.deepEqual(new FileJournal(journalPath).events(), before)
  assert.equal(root.session.seq, sessionSeq)
})

test('issues tool capabilities only from the service host and rejects Agent self-grants', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-capabilities-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-capability-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  const rootPrincipal = await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const before = runtime.snapshot()
  await assert.rejects(runtime.commit({
    type: 'capability.issue', id: commandId('self-grant'), at: 100,
    capability: {
      id: 'self-grant', issuer: rootPrincipal, principal: rootPrincipal, action: 'mission.create',
      resource: 'mission-self', labels: { confidentiality: 0, integrity: 100 },
      expiresAt: 10_000, epoch: 0, caveats: [],
    },
  }, rootPrincipal), hasCode('invalid-request'))
  assert.deepEqual(runtime.snapshot(), before)

  await service.startMission(root, {
    type: 'mission.create', id: commandId('tool-mission'), at: 100,
    missionId: missionId('mission-tool'), objective: 'Host-issued capability', successCriteria: 'Admitted',
    constraints: 'No actors', budget: 1, deadlineAt: 10_000, contracts: [],
  })
  const capability = Object.values(runtime.view().capabilities).find(candidate => (
    candidate.principal === rootPrincipal && candidate.action === 'mission.create' && candidate.resource === 'mission-tool'
  ))
  assert.ok(capability)
  assert.equal(capability.issuer, host)
  assert.equal(capability.principal, rootPrincipal)
  assert.equal(runtime.view().principals[host]?.kind, 'service')

  await service.startMission(root, {
    type: 'mission.create', id: commandId('tool-mission-second'), at: 100,
    missionId: missionId('mission-tool-second'), objective: 'Second scope', successCriteria: 'Scoped capability',
    constraints: 'No actors', budget: 1, deadlineAt: 10_000, contracts: [],
  })
  const firstStatus = await service.modelStatus(root, 'mission-tool')
  const secondStatus = await service.modelStatus(root, 'mission-tool-second')
  assert.deepEqual(Object.keys(firstStatus.missions), ['mission-tool'])
  assert.deepEqual(Object.keys(secondStatus.missions), ['mission-tool-second'])
})

test('service search issues scoped capabilities atomically and preserves exact retry', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-service-search-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-service-search-root')
  const seeded = await seedState(scratch, root.id)
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  const rootPrincipal = await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const command: Extract<VafCommand, { type: 'artifact.search' }> = {
    type: 'artifact.search', id: commandId('service-search'), at: 100,
    missionId: seededMission, query: 'durable', limit: 20,
  }
  const beforeDenial = runtime.snapshot()
  const eventsBeforeDenial = runtime.events()
  await assert.rejects(runtime.searchArtifacts(command, rootPrincipal), hasCode('capability-missing'))
  assert.deepEqual(runtime.snapshot(), beforeDenial)
  assert.deepEqual(runtime.events(), eventsBeforeDenial)

  const admitBatch = runtime.admitBatch.bind(runtime)
  const admittedBatches: VafCommand[][] = []
  runtime.admitBatch = async requests => {
    admittedBatches.push(requests.map(request => request.command))
    return admitBatch(requests)
  }
  const hits = await service.searchArtifacts(root, command)
  assert.equal(hits.length, 1)
  assert.equal(hits[0]?.artifact.hash, seeded.hash)
  assert.deepEqual(admittedBatches.map(batch => batch.map(item => item.type)), [
    ['capability.issue', 'capability.issue', 'artifact.search'],
  ])
  const issued = Object.values(runtime.view().capabilities).filter(capability => capability.principal === rootPrincipal)
  const searchCapability = issued.find(capability => capability.action === 'artifact.search')
  const readCapability = issued.find(capability => capability.action === 'artifact.read')
  assert.ok(searchCapability)
  assert.ok(readCapability)
  assert.equal(searchCapability.issuer, host)
  assert.equal(searchCapability.resource, seededMission)
  assert.deepEqual(searchCapability.caveats, ['mission:' + seededMission])
  assert.equal(readCapability.issuer, host)
  assert.equal(readCapability.resource, seeded.hash)
  assert.deepEqual(readCapability.caveats, ['mission:' + seededMission])

  const laterBytes = new TextEncoder().encode('later evidence outside the committed search')
  const laterHash = hashArtifactBytes(laterBytes)
  await service.publishArtifact(root, {
    type: 'artifact.publish', id: commandId('service-search-later-artifact'), at: 100,
    missionId: seededMission, contractId: seededContract, artifactHash: laterHash,
    labels: { confidentiality: 0, integrity: 0 }, inputs: [],
  }, laterBytes)
  const otherMission = missionId('mission-search-other')
  await service.startMission(root, {
    type: 'mission.create', id: commandId('service-search-other-mission'), at: 100,
    missionId: otherMission, objective: 'Other search scope', successCriteria: 'No cross-scope replay',
    constraints: 'No actors', budget: 1, deadlineAt: 10_000, contracts: [],
  })

  const originalGet = runtime.artifacts.get.bind(runtime.artifacts)
  let evidenceReads = 0
  runtime.artifacts.get = async (hash, signal) => {
    evidenceReads += 1
    return originalGet(hash, signal)
  }
  const beforeChangedAt = runtime.snapshot()
  const eventsBeforeChangedAt = runtime.events()
  evidenceReads = 0
  await assert.rejects(service.searchArtifacts(root, { ...command, at: 101 }), hasCode('idempotency-conflict'))
  assert.equal(evidenceReads, 0, 'a changed-at retry must conflict before reading current evidence')
  assert.deepEqual(runtime.snapshot(), beforeChangedAt)
  assert.deepEqual(runtime.events(), eventsBeforeChangedAt)

  await runtime.commit({
    type: 'capability.revoke', id: commandId('service-search-revoke'), at: 100,
    capabilityId: searchCapability.id, epoch: searchCapability.epoch,
  }, host)
  const beforeRetry = runtime.snapshot()
  const eventsBeforeRetry = runtime.events()
  const batchesBeforeRetry = admittedBatches.length
  service.now = () => 2_000
  assert.deepEqual(await service.searchArtifacts(root, command), hits)
  assert.deepEqual(runtime.snapshot(), beforeRetry)
  assert.deepEqual(runtime.events(), eventsBeforeRetry)
  assert.equal(admittedBatches.length, batchesBeforeRetry, 'an exact search retry must replay without a fresh grant batch')
  assert.equal(Object.values(runtime.view().capabilities).some(capability => (
    capability.action === 'artifact.read' && capability.resource === laterHash
  )), false, 'an exact search retry cannot grant access to later Artifacts')

  evidenceReads = 0
  await assert.rejects(service.searchArtifacts(root, { ...command, at: 101 }), hasCode('capability-revoked'))
  assert.equal(evidenceReads, 0, 'a revoked changed-at retry remains policy-gated before evidence access')
  assert.deepEqual(runtime.snapshot(), beforeRetry)
  assert.deepEqual(runtime.events(), eventsBeforeRetry)

  const beforeDifferentMission = runtime.snapshot()
  const eventsBeforeDifferentMission = runtime.events()
  const batchesBeforeDifferentMission = admittedBatches.length
  evidenceReads = 0
  await assert.rejects(service.searchArtifacts(root, {
    ...command, missionId: otherMission,
  }), hasCode('idempotency-conflict'))
  assert.equal(evidenceReads, 0, 'a different-Mission payload must conflict before evidence access')
  assert.equal(admittedBatches.length, batchesBeforeDifferentMission, 'a conflicting payload cannot durably issue grants')
  assert.equal(Object.values(runtime.view().capabilities).some(capability => (
    capability.principal === rootPrincipal && capability.action === 'artifact.search' && capability.resource === otherMission
  )), false)
  assert.deepEqual(runtime.snapshot(), beforeDifferentMission)
  assert.deepEqual(runtime.events(), eventsBeforeDifferentMission)

  await assert.rejects(service.searchArtifacts(root, {
    ...command, id: commandId('service-search-new-after-revoke'),
  }), hasCode('capability-revoked'))
  assert.deepEqual(runtime.snapshot(), beforeRetry)
  assert.deepEqual(runtime.events(), eventsBeforeRetry)
})

test('rejects a persisted non-service host principal before recovery writes', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-host-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-host-root')
  await seedState(scratch, root.id, { hostKind: 'agent' })
  const sessionSeq = root.session.seq
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  await assert.rejects(kernel.ctx.vaf.ensureAgent(root), hasCode('invalid-request'))
  assert.equal(root.session.seq, sessionSeq, 'an invalid host identity must be rejected before outbox replay')
})

test('keeps Remote observation and control owner-only even with a resource grant', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-remote-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-remote-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const serviceInternals = service as unknown as { assertRemoteOwner(session: typeof root.session): void }
  const assertRemoteOwner = serviceInternals.assertRemoteOwner
  let ownerChecks = 0
  serviceInternals.assertRemoteOwner = function (session) {
    ownerChecks += 1
    assertRemoteOwner.call(this, session)
  }
  const owner = new Peer(kernel.ctx, { principal: { kind: 'owner' } })
  const guest = new Peer(kernel.ctx, { principal: { kind: 'vaf-plugin-guest', id: 'guest' } })
  const resource = { kind: 'vaf-observation' as const, id: 'vaf-observation:' + root.id }
  const guestPrincipal = { kind: 'vaf-plugin-guest' as const, id: 'guest' }
  assert.equal(kernel.ctx.remoteAccess.decide({
    principal: guestPrincipal, action: 'vaf/snapshot', resources: [resource],
  }).kind, 'deny')
  kernel.ctx.remoteAccess.registerPolicy('vaf-plugin-guest', {
    bindings: () => [{
      role: { name: 'vaf-observer', resource: 'vaf-observation', actions: ['vaf/snapshot'] },
      resource,
    }] as RemoteAccessBinding[],
  })
  assert.equal(kernel.ctx.remoteAccess.decide({
    principal: guestPrincipal, action: 'vaf/snapshot', resources: [resource],
  }).kind, 'allow')
  const invoke = (peer: Peer, method: string, args: Record<string, unknown>) => kernel.ctx.typertGateway.invoke({
    peer, namespace: 'vaf', method, args, signal: new AbortController().signal,
  })
  const before = service.snapshot(root.session)
  assert.deepEqual(await invoke(owner, 'snapshot', { sessionId: root.id }), before)
  await assert.rejects(invoke(guest, 'snapshot', { sessionId: root.id }), hasCode('unknown-resource'))
  assert.equal(ownerChecks, 2, 'owner and denied guest invocations both reach the service owner check')
  await assert.rejects(invoke(guest, 'create-mission', {
    sessionId: root.id,
    mission: { missionId: 'mission-guest', objective: 'x', successCriteria: 'x', constraints: 'x', budget: 1, deadlineAt: 10_000, contracts: [] },
  }), hasCode('remote-access/denied'))
  assert.deepEqual(service.snapshot(root.session), before)
  assert.equal(remoteMethods(service).find(method => method.method === 'snapshot')?.resources?.['vaf-observation']?.(root.id), resource.id)
})

test('keeps VAF out of ordinary Session outlets without changing the real CCE projection', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-projection-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-projection-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  await kernel.ctx.cce.ensureAgent(root)
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)

  const owner = new Peer(kernel.ctx, { principal: { kind: 'owner' } })
  const guestPrincipal = { kind: 'vaf-plugin-guest' as const, id: 'session-reader' }
  const guest = new Peer(kernel.ctx, { principal: guestPrincipal })
  const sessionResource = { kind: 'session' as const, id: root.id }
  kernel.ctx.remoteAccess.registerPolicy('vaf-plugin-guest', {
    bindings: () => [
      {
        role: { name: 'session-list', resource: 'global', actions: ['session/list'] },
        resource: { kind: 'global' },
      },
      {
        role: { name: 'session-reader', resource: 'session', actions: ['session/projections', 'session/control'] },
        resource: sessionResource,
      },
    ] as RemoteAccessBinding[],
  })
  assert.equal(kernel.ctx.remoteAccess.decide({
    principal: guestPrincipal, action: 'session/list', resources: [{ kind: 'global' }],
  }).kind, 'allow')
  assert.equal(kernel.ctx.remoteAccess.decide({
    principal: guestPrincipal, action: 'session/projections', resources: [sessionResource],
  }).kind, 'allow')
  assert.equal(kernel.ctx.remoteAccess.decide({
    principal: guestPrincipal, action: 'session/control', resources: [sessionResource],
  }).kind, 'allow')

  const invoke = (peer: Peer, method: string, args: Record<string, unknown>) => kernel.ctx.typertGateway.invoke({
    peer, namespace: 'vaf', method, args, signal: new AbortController().signal,
  })
  assert.deepEqual(await invoke(owner, 'snapshot', { sessionId: root.id }), service.snapshot(root.session))

  const values = kernel.ctx.sessionProjections.snapshot(root.session).values
  assert.equal(Object.hasOwn(values, 'vaf'), false, 'ordinary Session readers must not receive VAF state')
  assert.deepEqual(values.cce, kernel.ctx.cce.snapshot(root.session), 'the real CCE projection remains independent')
  const summaryKeys = kernel.ctx.sessionProjections.summaryKeys()
  assert.equal((summaryKeys as ReadonlySet<string>).has('vaf'), false, 'Session summaries must not receive VAF state')
  assert.equal(summaryKeys.has('cce'), true, 'the real CCE summary projection remains available')
})

test('guest Session history receives only opaque VAF mirror commitments and ordinary events unchanged', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-history-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  await kernel.ctx.plugin(HistoryTestSessionQuery)
  await kernel.ctx.plugin(SessionHistoryProbe)
  const root = await createHostAgent(kernel, 'vaf-phase1-history-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const derivedBefore = root.session.deriveMessages()
  const objective = 'OWNER-ONLY-VAF-OBJECTIVE-DO-NOT-DISCLOSE'
  const mission = missionId('mission-history-secret')
  await service.startMission(root, {
    type: 'mission.create', id: commandId('history-secret-mission'), at: 100,
    missionId: mission, objective, successCriteria: 'Confidential', constraints: 'Owner only', budget: 1, deadlineAt: 10_000,
    contracts: [],
  })
  const ordinary = root.session.append('turn/start', { turn: 1 })
  const expected = service.runtime(root.session).events().map(event => ({ version: 1, hash: event.hash }))
  assert.deepEqual(projectedHashes(root.session), expected.map(record => record.hash))
  assert.equal(root.session.snapshotEvents().some(event => (event as { type?: string }).type === 'plugin:vaf/event'), false)
  assert.deepEqual(root.session.deriveMessages(), derivedBefore, 'VAF mirror records must not alter ordinary model history')

  const guestPrincipal = { kind: 'vaf-plugin-guest' as const, id: 'history-reader' }
  const guest = new Peer(kernel.ctx, { principal: guestPrincipal })
  const sessionResource = { kind: 'session' as const, id: root.id }
  kernel.ctx.remoteAccess.registerPolicy('vaf-plugin-guest', {
    bindings: () => [{
      role: { name: 'session-history-reader', resource: 'session', actions: ['session/events', 'session/observeEvent'] },
      resource: sessionResource,
    }] as RemoteAccessBinding[],
  })
  assert.equal(kernel.ctx.remoteAccess.decide({
    principal: guestPrincipal, action: 'session/events', resources: [sessionResource],
  }).kind, 'allow')
  const page = await kernel.ctx.typertGateway.invoke({
    peer: guest, namespace: 'session', method: 'events',
    args: { request: { address: { kind: 'session', sessionId: root.id }, maxMessages: 1000 } },
    signal: new AbortController().signal,
  }) as SessionEventsPage
  const mirrors = page.records.filter(record => record.event.type === 'plugin:vaf/mirror')
  assert.ok(mirrors.length > 0, 'the guest must still receive ordinary Session history continuity')
  assert.deepEqual(mirrors.map(record => record.event.data), expected)
  assert.equal(page.records.some(record => record.event.type === 'plugin:vaf/event'), false)
  const serialized = JSON.stringify(page)
  assert.equal(serialized.includes(objective), false)
  assert.equal(serialized.includes('payload'), false)
  assert.equal(serialized.includes('actor'), false)
  assert.equal(serialized.includes(mission), false)
  assert.deepEqual(page.records.find(record => record.event.seq === ordinary.seq)?.event, ordinary,
    'non-VAF Session events must remain byte-for-byte visible to an authorized guest')
})

test('keeps real CCE independent when VAF attaches before CCE', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-cce-order-'))
  const kernel = await bootKernel(scratch)
  let vafFiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await vafFiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await kernel.ctx.plugin(TypertRegistry)
  await kernel.ctx.plugin(RemoteAccess)
  await kernel.ctx.plugin(TypertGateway)
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-cce-order-root')
  vafFiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  await kernel.ctx.vaf.ensureAgent(root)

  await kernel.ctx.plugin(CcePlugin, { now: () => 100 })
  await kernel.ctx.cce.ensureAgent(root)
  const values = kernel.ctx.sessionProjections.snapshot(root.session).values
  assert.equal(Object.hasOwn(values, 'vaf'), false)
  assert.deepEqual(values.cce, kernel.ctx.cce.snapshot(root.session))
  assert.equal((kernel.ctx.sessionProjections.summaryKeys() as ReadonlySet<string>).has('cce'), true)
})

test('Remote create-mission bootstraps a fresh root Session only for its owner', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-remote-bootstrap-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-remote-bootstrap-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  const serviceInternals = service as unknown as { assertRemoteOwner(session: typeof root.session): void }
  const assertRemoteOwner = serviceInternals.assertRemoteOwner
  let ownerChecks = 0
  serviceInternals.assertRemoteOwner = function (session) {
    ownerChecks += 1
    assertRemoteOwner.call(this, session)
  }
  const owner = new Peer(kernel.ctx, { principal: { kind: 'owner' } })
  const guestPrincipal = { kind: 'vaf-plugin-guest' as const, id: 'guest' }
  const guest = new Peer(kernel.ctx, { principal: guestPrincipal })
  const resource = { kind: 'vaf-observation' as const, id: 'vaf-observation:' + root.id }
  kernel.ctx.remoteAccess.registerPolicy('vaf-plugin-guest', {
    bindings: () => [{
      role: { name: 'vaf-mission-creator', resource: 'vaf-observation', actions: ['vaf/create-mission'] },
      resource,
    }] as RemoteAccessBinding[],
  })
  assert.equal(kernel.ctx.remoteAccess.decide({
    principal: guestPrincipal, action: 'vaf/create-mission', resources: [resource],
  }).kind, 'allow')
  const invoke = (peer: Peer, input: Record<string, unknown>) => kernel.ctx.typertGateway.invoke({
    peer, namespace: 'vaf', method: 'create-mission', args: { sessionId: root.id, mission: input },
    signal: new AbortController().signal,
  })
  const input = {
    missionId: 'mission-remote-bootstrap', objective: 'Bootstrap through the owner path',
    successCriteria: 'Fresh root Session is attached', constraints: 'No actors', budget: 1, deadlineAt: 10_000, contracts: [],
  }
  const sessionSeq = root.session.seq
  await assert.rejects(invoke(guest, input), hasCode('unknown-resource'))
  assert.equal(ownerChecks, 1, 'the granted guest reaches the service owner check')
  assert.equal(root.session.seq, sessionSeq, 'a denied guest must not bootstrap or mirror the Session')
  assert.equal(new FileJournal(join(stateDirectory(scratch, root.id), 'journal.jsonl')).events().length, 0)

  await assert.rejects(invoke(owner, {
    ...input, contracts: [
      { id: 'duplicate-contract', description: 'First', budget: 0.5, deadlineAt: 10_000 },
      { id: 'duplicate-contract', description: 'Duplicate', budget: 0.5, deadlineAt: 10_000 },
    ],
  }), hasCode('invalid-request'))
  assert.equal(root.session.seq, sessionSeq, 'a semantically rejected owner request must not bootstrap the Session')
  assert.equal(new FileJournal(join(stateDirectory(scratch, root.id), 'journal.jsonl')).events().length, 0)
  await assert.rejects(invoke(owner, {
    ...input, contracts: [{ id: 'over-budget-contract', description: 'Over budget', budget: 2, deadlineAt: 10_000 }],
  }), hasCode('budget-exceeded'))
  assert.equal(root.session.seq, sessionSeq)
  assert.equal(new FileJournal(join(stateDirectory(scratch, root.id), 'journal.jsonl')).events().length, 0)

  const created = await invoke(owner, input) as VafEvent
  assert.equal(ownerChecks, 4)
  assert.equal(created.payload.type, 'mission.create')
  const runtime = service.runtime(root.session)
  assert.equal(runtime.snapshot().missions['mission-remote-bootstrap']?.status, 'planning')
  assert.equal(runtime.events().filter(event => event.payload.type === 'mission.create').length, 1)
  assert.equal(runtime.events().filter(event => event.payload.type === 'capability.issue').length, 1)
  assert.deepEqual(projectedHashes(root.session), runtime.events().map(event => event.hash))
  assert.deepEqual(await invoke(owner, input), created, 'an exact Remote retry replays the bootstrapped command')
  assert.equal(runtime.events().filter(event => event.payload.type === 'mission.create').length, 1)
})

test('keeps retry explicit and side-effect free for a settled Mission', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-retry-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-retry-root')
  await seedState(scratch, root.id, { settle: true })
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const before = service.snapshot(root.session)
  const eventsBefore = service.runtime(root.session).events()
  const sessionSeq = root.session.seq
  assert.equal(before.missions[seededMission]?.status, 'settled')
  await assert.rejects(service.retry(root.id, seededMission, new AbortController().signal), hasCode('invalid-transition'))
  assert.deepEqual(service.snapshot(root.session), before)
  assert.deepEqual(service.runtime(root.session).events(), eventsBefore)
  assert.equal(root.session.seq, sessionSeq)
})

test('restores a persisted hard stop while rebuilding a lagging budget from the journal', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-hard-stop-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-hard-stop-root')
  await seedState(scratch, root.id)
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const staleBudget = runtime.serializeBudget()
  const committed = await runtime.journal.append({
    type: 'budget.reserve', id: commandId('crash-before-on-event-reserve'), at: 200,
    missionId: seededMission, contractId: seededContract, amount: 0.5,
  }, host)
  await fiber.dispose()
  fiber = undefined
  await replaceStoredBudget(kernel, root.id, { serialized: staleBudget, hardStopped: true })

  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const recovered = kernel.ctx.vaf
  await recovered.ensureAgent(root)
  const recoveredRuntime = recovered.runtime(root.session)
  assert.equal(recoveredRuntime.budget.hardStopped, true, 'the non-journal hard-stop latch survives recovery')
  assert.equal(recoveredRuntime.budget.snapshot(seededMission).reserved, 0.5, 'the committed journal reservation is authoritative')
  assert.equal(Object.values(recoveredRuntime.view().budget).find(row => row.id === 'reservation-' + committed.id)?.state, 'reserved')
  assert.deepEqual(projectedHashes(root.session), recoveredRuntime.events().map(event => event.hash), 'the crash-window event is mirrored during recovery')
})

test('a rejected tool operation leaves no persistent capability grant', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-rejected-tool-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-rejected-tool-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const before = runtime.snapshot()
  const eventsBefore = runtime.events()
  await assert.rejects(service.startMission(root, {
    type: 'mission.create', id: commandId('rejected-tool-mission'), at: 100,
    missionId: missionId('mission-rejected-tool'), objective: 'Reject atomically', successCriteria: 'No grant',
    constraints: 'No actors', budget: 1, deadlineAt: 10_000,
    contracts: [
      { id: contractId('duplicate-contract'), description: 'First', budget: 0.5, deadlineAt: 10_000 },
      { id: contractId('duplicate-contract'), description: 'Duplicate', budget: 0.5, deadlineAt: 10_000 },
    ],
  }), hasCode('invalid-request'))
  assert.deepEqual(runtime.snapshot(), before)
  assert.deepEqual(runtime.events(), eventsBefore)
  assert.equal(Object.keys(runtime.view().capabilities).length, 0)
})

test('a rejected Remote operation leaves no persistent capability grant', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-rejected-remote-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-rejected-remote-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const before = runtime.snapshot()
  const eventsBefore = runtime.events()
  await assert.rejects(service.createMission(root.id, {
    missionId: 'mission-rejected-remote', objective: 'Reject atomically', successCriteria: 'No grant',
    constraints: 'No actors', budget: 1, deadlineAt: 10_000,
    contracts: [{ id: 'over-budget-contract', description: 'Over budget', budget: 2, deadlineAt: 10_000 }],
  }, new AbortController().signal), hasCode('budget-exceeded'))
  assert.deepEqual(runtime.snapshot(), before)
  assert.deepEqual(runtime.events(), eventsBefore)
  assert.equal(Object.keys(runtime.view().capabilities).length, 0)
})

test('rejected evidence operations leave no persistent capability grants', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-rejected-evidence-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-rejected-evidence-root')
  const seeded = await seedState(scratch, root.id)
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const before = runtime.snapshot()
  const eventsBefore = runtime.events()
  const bytes = new TextEncoder().encode('rejected evidence')
  const hash = hashArtifactBytes(bytes)
  const missing = hashArtifactBytes(new TextEncoder().encode('missing'))
  await assert.rejects(service.publishArtifact(root, {
    type: 'artifact.publish', id: commandId('rejected-publish'), at: 100,
    missionId: seededMission, contractId: seededContract, artifactHash: hash,
    labels: { confidentiality: 0, integrity: 0 }, inputs: [missing],
  }, bytes), hasCode('label-denied'))
  assert.deepEqual(runtime.snapshot(), before)
  assert.deepEqual(runtime.events(), eventsBefore)
  await assert.rejects(service.readArtifact(root, {
    type: 'artifact.read', id: commandId('rejected-read'), at: 100,
    missionId: seededMission, artifactHash: missing,
  }), hasCode('label-denied'))
  assert.deepEqual(runtime.snapshot(), before)
  assert.deepEqual(runtime.events(), eventsBefore)
  service.now = () => 2_000
  await assert.rejects(service.submitArtifact(root, {
    type: 'contract.submit', id: commandId('rejected-submit'), at: 2_000,
    missionId: seededMission, contractId: seededContract, artifactHash: seeded.hash,
  }), hasCode('lease-expired'))
  assert.deepEqual(runtime.snapshot(), before)
  assert.deepEqual(runtime.events(), eventsBefore)
  assert.equal(Object.keys(runtime.view().capabilities).length, 0)
})

test('capability identities distinguish both Mission and Contract scope', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-scoped-caps-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-scoped-caps-root')
  await seedState(scratch, root.id)
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  const rootPrincipal = await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const bytes = new TextEncoder().encode('scoped Phase 1 evidence')
  const hash = hashArtifactBytes(bytes)
  await service.publishArtifact(root, {
    type: 'artifact.publish', id: commandId('scoped-publish'), at: 100,
    missionId: seededMission, contractId: seededContract, artifactHash: hash,
    labels: { confidentiality: 0, integrity: 0 }, inputs: [],
  }, bytes)
  await service.submitArtifact(root, {
    type: 'contract.submit', id: commandId('scoped-submit'), at: 100,
    missionId: seededMission, contractId: seededContract, artifactHash: hash,
  })
  await service.startMission(root, {
    type: 'mission.create', id: commandId('scoped-second-mission'), at: 100,
    missionId: missionId('mission-scoped-second'), objective: 'Second scope', successCriteria: 'Scoped observation',
    constraints: 'No actors', budget: 1, deadlineAt: 10_000, contracts: [],
  })
  await service.modelStatus(root, seededMission)
  await service.modelStatus(root, 'mission-scoped-second')

  const capabilities = Object.values(service.runtime(root.session).view().capabilities).filter(capability => capability.principal === rootPrincipal)
  const observers = capabilities.filter(capability => capability.action === 'observe')
  assert.equal(observers.length, 2)
  assert.notEqual(observers[0]?.id, observers[1]?.id)
  assert.deepEqual(observers.map(capability => capability.caveats).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))), [
    ['mission:mission-scoped-second'],
    ['mission:mission-seeded'],
  ])
  for (const action of ['artifact.publish', 'contract.submit'] as const) {
    const capability = capabilities.find(candidate => candidate.action === action)
    assert.ok(capability)
    assert.deepEqual(capability.caveats, ['mission:mission-seeded', 'contract:contract-seeded'])
    assert.equal(capability.id, 'vaf:tool-cap:' + createHash('sha256').update(JSON.stringify([rootPrincipal, action, capability.resource, ...capability.caveats])).digest('hex'))
  }
})

test('deterministic Remote retries reuse committed payloads and timestamps', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-stable-retry-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-stable-retry-root')
  let now = 100
  fiber = await kernel.ctx.plugin(VafPlugin, { ...options(scratch), now: () => now })
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const signal = new AbortController().signal
  const input = {
    missionId: 'mission-stable-retry', objective: 'Retry deterministically', successCriteria: 'One commit',
    constraints: 'No actors', budget: 1, deadlineAt: 10_000, contracts: [],
  }
  const created = await service.createMission(root.id, input, signal)
  now = 200
  assert.deepEqual(await service.createMission(root.id, input, signal), created)
  await service.pause(root.id, input.missionId, signal)
  now = 300
  await service.pause(root.id, input.missionId, signal)
  await service.cancel(root.id, input.missionId, signal)
  now = 400
  await service.cancel(root.id, input.missionId, signal)
  const events = service.runtime(root.session).events()
  assert.equal(events.filter(event => event.payload.type === 'mission.create').length, 1)
  assert.equal(events.filter(event => event.payload.type === 'mission.pause').length, 1)
  assert.equal(events.filter(event => event.payload.type === 'mission.cancel').length, 1)
  assert.equal(events.find(event => event.payload.type === 'mission.create')?.at, 100)
  assert.equal(events.find(event => event.payload.type === 'mission.pause')?.at, 200)
  assert.equal(events.find(event => event.payload.type === 'mission.cancel')?.at, 300)
})

test('an idempotent grant retry re-drives committed-unknown mirror delivery', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-grant-replay-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-grant-replay-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const adapter = service.adapter(root.session) as unknown as { mirror(event: VafEvent): Promise<void> }
  const mirror = adapter.mirror.bind(adapter)
  let failGrantMirror = true
  adapter.mirror = async event => {
    if (failGrantMirror && event.payload.type === 'capability.issue') {
      failGrantMirror = false
      throw new Error('injected grant mirror failure')
    }
    await mirror(event)
  }
  const command: Parameters<typeof service.startMission>[1] = {
    type: 'mission.create', id: commandId('grant-replay-mission'), at: 100,
    missionId: missionId('mission-grant-replay'), objective: 'Replay grant', successCriteria: 'Mirror caught up',
    constraints: 'No actors', budget: 1, deadlineAt: 10_000, contracts: [],
  }
  await assert.rejects(service.startMission(root, command), hasCode('committed-unknown'))
  assert.equal(runtime.events().filter(event => event.payload.type === 'capability.issue').length, 1)
  assert.ok(projectedHashes(root.session).length < runtime.events().length)

  await service.startMission(root, command)
  assert.deepEqual(projectedHashes(root.session), runtime.events().map(event => event.hash))
})

test('service exact retries replay committed commands after capability revocation', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-revoked-retry-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-revoked-retry-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  const rootPrincipal = await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const command: Parameters<typeof service.startMission>[1] = {
    type: 'mission.create', id: commandId('revoked-retry-mission'), at: 100,
    missionId: missionId('mission-revoked-retry'), objective: 'Replay after revocation', successCriteria: 'One commit',
    constraints: 'No actors', budget: 1, deadlineAt: 10_000, contracts: [],
  }
  const created = await service.startMission(root, command)
  const capability = Object.values(runtime.view().capabilities).find(candidate => (
    candidate.principal === rootPrincipal && candidate.action === 'mission.create' && candidate.resource === command.missionId
  ))
  assert.ok(capability)
  await runtime.commit({
    type: 'capability.revoke', id: commandId('revoked-retry-capability'), at: 100,
    capabilityId: capability.id, epoch: capability.epoch,
  }, host)
  const before = runtime.snapshot()
  const eventsBefore = runtime.events()

  assert.deepEqual(await service.startMission(root, command), created)
  assert.deepEqual(runtime.snapshot(), before)
  assert.deepEqual(runtime.events(), eventsBefore)
  await assert.rejects(service.startMission(root, {
    ...command, id: commandId('revoked-retry-new-command'),
  }), hasCode('capability-revoked'))
  assert.deepEqual(runtime.snapshot(), before, 'a new command using the revoked capability remains side-effect free')
  assert.deepEqual(runtime.events(), eventsBefore)
})

test('cleanup disposes the adapter even when another shutdown hook fails', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-cleanup-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose().catch(() => {})
    await kernel.ctx.fiber.dispose().catch(() => {})
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  await kernel.ctx.plugin(FakeSidebar)
  const root = await createHostAgent(kernel, 'vaf-phase1-cleanup-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const adapter = service.adapter(root.session)
  let adapterDisposed = false
  const disposeAdapter = adapter.dispose.bind(adapter)
  adapter.dispose = async () => {
    adapterDisposed = true
    await disposeAdapter()
  }
  const internals = service as unknown as { sidebarDispose?: () => void }
  const sidebarDispose = internals.sidebarDispose
  internals.sidebarDispose = () => {
    sidebarDispose?.()
    throw new Error('injected shutdown failure')
  }
  await assert.rejects(service.dispose(), error => (
    error instanceof AggregateError && error.errors.some(reason => reason instanceof Error && reason.message === 'injected shutdown failure')
  ))
  assert.equal(adapterDisposed, true)
  assert.equal(Object.hasOwn(kernel.ctx.sessionProjections.snapshot(root.session).values, 'vaf'), false)
})

test('failed service disposal retries Sidebar cleanup after other resources are gone', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-sidebar-disposal-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose().catch(() => {})
    await kernel.ctx.fiber.dispose().catch(() => {})
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  await kernel.ctx.plugin(FakeSidebar)
  const sidebar = kernel.ctx.get('betterSidebar') as FakeSidebar
  const root = await createHostAgent(kernel, 'vaf-phase1-sidebar-disposal-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const internals = service as unknown as { sidebarDispose?: () => void }
  const sidebarDispose = internals.sidebarDispose
  assert.ok(sidebarDispose)
  const sidebarFailure = new Error('injected Sidebar disposal failure')
  let attempts = 0
  internals.sidebarDispose = () => {
    attempts += 1
    if (attempts === 1) throw sidebarFailure
    sidebarDispose()
  }
  const failuresOf = (error: unknown): unknown[] => error instanceof AggregateError ? error.errors : [error]

  await assert.rejects(service.dispose(), error => {
    assert.deepEqual(failuresOf(error), [sidebarFailure])
    return true
  })
  assert.equal(attempts, 1)
  assert.equal(typeof internals.sidebarDispose, 'function', 'a failed Sidebar cleanup must retain its disposer')

  await service.dispose()
  assert.equal(attempts, 2, 'Sidebar cleanup must remain retryable without other resource handles')
  assert.equal(internals.sidebarDispose, undefined, 'a successful Sidebar cleanup must clear its disposer')
  assert.equal(sidebar.tabs.has('vaf'), false)
})

test('failed service disposal preserves terminal and Sidebar failure ordering across retry', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-sidebar-order-disposal-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose().catch(() => {})
    await kernel.ctx.fiber.dispose().catch(() => {})
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  await kernel.ctx.plugin(FakeSidebar)
  const sidebar = kernel.ctx.get('betterSidebar') as FakeSidebar
  const root = await createHostAgent(kernel, 'vaf-phase1-sidebar-order-disposal-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const terminalFailure = new Error('injected terminal adapter disposal failure')
  service.adapter(root.session).dispose = async () => { throw terminalFailure }
  const internals = service as unknown as { sidebarDispose?: () => void }
  const sidebarDispose = internals.sidebarDispose
  assert.ok(sidebarDispose)
  const sidebarFailure = new Error('injected Sidebar disposal failure')
  let attempts = 0
  internals.sidebarDispose = () => {
    attempts += 1
    if (attempts === 1) throw sidebarFailure
    sidebarDispose()
  }
  const failuresOf = (error: unknown): unknown[] => error instanceof AggregateError ? error.errors : [error]

  await assert.rejects(service.dispose(), error => {
    assert.deepEqual(failuresOf(error), [terminalFailure, sidebarFailure], 'Sidebar failure must follow the terminal adapter failure')
    return true
  })
  await assert.rejects(service.dispose(), error => {
    assert.deepEqual(failuresOf(error), [terminalFailure], 'Sidebar retry must not reorder or mask the terminal adapter failure')
    return true
  })
  assert.equal(attempts, 2)
  assert.equal(internals.sidebarDispose, undefined)
  assert.equal(sidebar.tabs.has('vaf'), false)
})

test('failed service disposal retries unregister after contexts are removed', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-unregister-disposal-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose().catch(() => {})
    await kernel.ctx.fiber.dispose().catch(() => {})
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-unregister-disposal-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const internals = service as unknown as {
    contexts: Map<unknown, unknown>
    unregister: () => void | Promise<void>
  }
  const unregister = internals.unregister
  let attempts = 0
  internals.unregister = async () => {
    attempts += 1
    if (attempts === 1) throw new Error('injected unregister disposal failure')
    await unregister()
  }

  const first = await service.dispose().then(() => 'resolved', () => 'rejected')
  assert.equal(first, 'rejected')
  assert.equal(internals.contexts.size, 0, 'the first attempt completes context teardown before failing')
  const second = await service.dispose().then(() => 'resolved', () => 'rejected')
  assert.equal(second, 'resolved', 'a restored unregister must remain retryable without contexts')
  assert.equal(attempts, 2)
})

test('failed service disposal retries domain close after contexts are removed', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-domain-disposal-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose().catch(() => {})
    await kernel.ctx.fiber.dispose().catch(() => {})
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-domain-disposal-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const internals = service as unknown as {
    contexts: Map<unknown, unknown>
    domainReady?: Promise<{ close(): Promise<void> }>
  }
  assert.ok(internals.domainReady)
  const domain = await internals.domainReady
  const closeDomain = domain.close.bind(domain)
  let attempts = 0
  domain.close = async () => {
    attempts += 1
    if (attempts === 1) throw new Error('injected domain close disposal failure')
    await closeDomain()
  }

  const first = await service.dispose().then(() => 'resolved', () => 'rejected')
  assert.equal(first, 'rejected')
  assert.equal(internals.contexts.size, 0, 'the first attempt completes context teardown before failing')
  assert.ok(internals.domainReady, 'a failed domain close must retain the retry handle')
  const second = await service.dispose().then(() => 'resolved', () => 'rejected')
  assert.equal(second, 'resolved', 'a retained domain must remain retryable without contexts')
  assert.equal(attempts, 2)
  assert.equal(internals.domainReady, undefined)
})

test('failed service disposal retries independent cleanup without masking a terminal adapter failure', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-independent-disposal-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose().catch(() => {})
    await kernel.ctx.fiber.dispose().catch(() => {})
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-independent-disposal-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const adapter = service.adapter(root.session)
  const adapterFailure = new Error('injected terminal adapter disposal failure')
  adapter.dispose = async () => { throw adapterFailure }
  const internals = service as unknown as {
    contexts: Map<unknown, unknown>
    domainReady?: Promise<{ close(): Promise<void> }>
    unregister: () => void | Promise<void>
  }
  const unregister = internals.unregister
  let unregisterAttempts = 0
  internals.unregister = async () => {
    unregisterAttempts += 1
    if (unregisterAttempts === 1) throw new Error('injected simultaneous unregister failure')
    await unregister()
  }
  assert.ok(internals.domainReady)
  const domain = await internals.domainReady
  const closeDomain = domain.close.bind(domain)
  let domainAttempts = 0
  domain.close = async () => {
    domainAttempts += 1
    if (domainAttempts === 1) throw new Error('injected simultaneous domain close failure')
    await closeDomain()
  }
  const failuresOf = (error: unknown): unknown[] => error instanceof AggregateError ? error.errors : [error]

  await assert.rejects(service.dispose(), error => {
    const failures = failuresOf(error)
    assert.ok(failures.includes(adapterFailure), 'the first attempt must surface the terminal adapter failure')
    assert.ok(failures.some(failure => failure instanceof Error && failure.message === 'injected simultaneous unregister failure'))
    assert.ok(failures.some(failure => failure instanceof Error && failure.message === 'injected simultaneous domain close failure'))
    return true
  })
  assert.equal(internals.contexts.size, 0, 'the terminal adapter failure must not retain a settled context')

  await assert.rejects(service.dispose(), error => {
    assert.deepEqual(failuresOf(error), [adapterFailure], 'independent cleanup retries must preserve only the terminal adapter failure')
    return true
  })
  assert.equal(unregisterAttempts, 2, 'a later dispose must retry the independent unregister phase')
  assert.equal(domainAttempts, 2, 'a later dispose must retry the independent domain close phase')
  assert.equal(internals.domainReady, undefined)
})

test('terminal adapter failures stay ordered while another context retries disposal', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-per-context-disposal-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose().catch(() => {})
    await kernel.ctx.fiber.dispose().catch(() => {})
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const terminalRoots = [
    await createHostAgent(kernel, 'vaf-phase1-per-context-terminal-a'),
    await createHostAgent(kernel, 'vaf-phase1-per-context-terminal-b'),
  ]
  const retryableRoot = await createHostAgent(kernel, 'vaf-phase1-per-context-retryable')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  for (const root of [...terminalRoots, retryableRoot]) await service.ensureAgent(root)
  const terminalFailures = [
    new Error('injected terminal adapter failure A'),
    new Error('injected terminal adapter failure B'),
  ]
  for (const [index, root] of terminalRoots.entries()) {
    const adapter = service.adapter(root.session)
    const failure = terminalFailures[index]!
    adapter.dispose = async () => { throw failure }
  }
  const retryableAdapter = service.adapter(retryableRoot.session)
  const retryableFailure = new Error('injected retryable adapter failure')
  let retainedSettlement = true
  let retryableAttempts = 0
  Object.defineProperty(retryableAdapter, 'hasRetainedSettlement', {
    configurable: true,
    get: () => retainedSettlement,
  })
  retryableAdapter.dispose = async () => {
    retryableAttempts += 1
    if (retryableAttempts === 1) throw retryableFailure
    retainedSettlement = false
  }
  const internals = service as unknown as {
    contexts: Map<unknown, unknown>
    domainReady?: Promise<{ close(): Promise<void> }>
  }
  const failuresOf = (error: unknown): unknown[] => error instanceof AggregateError ? error.errors : [error]

  await assert.rejects(service.dispose(), error => {
    assert.deepEqual(failuresOf(error), [...terminalFailures, retryableFailure], 'the first attempt must preserve per-context failure order')
    return true
  })
  assert.equal(retryableAttempts, 1)
  assert.equal(internals.contexts.size, 1, 'only the retryable context may remain after the first attempt')
  assert.equal(internals.contexts.has(retryableRoot.session), true)
  for (const root of terminalRoots) assert.equal(internals.contexts.has(root.session), false)

  await assert.rejects(service.dispose(), error => {
    assert.deepEqual(failuresOf(error), terminalFailures, 'terminal failures must remain ordered after another context retries')
    return true
  })
  assert.equal(retryableAttempts, 2, 'a terminal failure in one context must not block another context retry')
  assert.equal(internals.contexts.size, 0)
  assert.equal(internals.domainReady, undefined)
})

test('service disposal waits for direct runtime exclusive work before teardown', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-close-exclusive-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose().catch(() => {})
    await kernel.ctx.fiber.dispose().catch(() => {})
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-close-exclusive-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const adapter = service.adapter(root.session)
  let adapterDisposals = 0
  const disposeAdapter = adapter.dispose.bind(adapter)
  adapter.dispose = async () => {
    adapterDisposals += 1
    await disposeAdapter()
  }
  const closeRuntime = runtime.close.bind(runtime)
  let notifyClose!: () => void
  const closeStarted = new Promise<void>(resolve => { notifyClose = resolve })
  runtime.close = () => {
    notifyClose()
    return closeRuntime()
  }
  const command: Extract<VafCommand, { type: 'principal.register' }> = {
    type: 'principal.register', id: commandId('close-exclusive-principal'), at: 100,
    principal: { id: principalId('vaf-phase1-after-close'), kind: 'agent', displayName: 'After close', epoch: 0 },
  }
  let release!: () => void
  let entered!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { entered = resolve })
  const section = runtime.exclusive(async () => {
    entered()
    await gate
    return runtime.commit(command, host)
  })
  await started
  const disposing = service.dispose()
  await closeStarted
  const disposalsBeforeRelease = adapterDisposals
  release()
  const outcome = await section.then(
    () => ({ ok: true as const }),
    error => ({ ok: false as const, error }),
  )
  await disposing

  assert.equal(disposalsBeforeRelease, 0, 'adapter teardown must wait for direct runtime work')
  assert.equal(adapterDisposals, 1)
  assert.equal(outcome.ok, false, 'a commit started after close must be rejected')
  assert.ok(hasCode('invalid-request')(outcome.error))
  assert.equal(runtime.journal.lookup(command.id), undefined)
  await assert.rejects(runtime.commit(command, host), hasCode('invalid-request'))
})

test('failed service disposal retains the only actor context for settlement retry', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-disposal-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose().catch(() => {})
    await kernel.ctx.fiber.dispose().catch(() => {})
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-disposal-root')
  await seedState(scratch, root.id)
  fiber = await kernel.ctx.plugin(VafPlugin, {
    ...options(scratch),
    priceBook: new StaticPriceBook([{
      provider: 'atn-script', model: 'deterministic',
      inputUsdPerMillionTokens: 1, outputUsdPerMillionTokens: 2,
      cacheReadUsdPerMillionTokens: 0, cacheWriteUsdPerMillionTokens: 0,
    }]),
  })
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const adapter = service.adapter(root.session)
  const actorId = 'vaf-phase1-disposal-child'
  const actor = principalId(actorId)
  await runtime.commit({
    type: 'principal.register', id: commandId('plugin-disposal-register-child'), at: 100,
    principal: { id: actor, kind: 'agent', displayName: 'disposal-child', epoch: 0 },
  }, host)
  await runtime.commit({
    type: 'capability.issue', id: commandId('plugin-disposal-reserve-cap'), at: 100,
    capability: {
      id: 'plugin-disposal-reserve-cap', issuer: host, principal: actor, action: 'budget.reserve', resource: seededContract,
      labels: { confidentiality: 0, integrity: 100 }, expiresAt: 10_000, epoch: 0, caveats: [],
    },
  }, host)
  await adapter.start({
    actorId, missionId: seededMission, contractId: seededContract, principal: actor,
    payload: {
      kind: 'vaf.contract.context', version: 1, missionId: seededMission, contractId: seededContract,
      attempt: 1, parentId: root.id,
      context: {
        text: 'Retain disposal ownership.', tokenCount: 4, truncated: false,
        included: [], omitted: [], labels: { confidentiality: 0, integrity: 0 },
      },
      agentOptions: { provider: 'atn-script', model: 'deterministic', maxTokens: 64 },
    },
  })
  const child = kernel.ctx.agents.get(SessionId(actorId))
  assert.ok(child)
  await child.whenIdle()
  const settleReservation = runtime.settleReservation.bind(runtime)
  const requests: Parameters<VafRuntime['settleReservation']>[0][] = []
  let failSettlement = true
  runtime.settleReservation = async (request, principal) => {
    requests.push(structuredClone(request))
    if (failSettlement) {
      failSettlement = false
      throw new Error('plugin disposal settlement temporarily unavailable')
    }
    return settleReservation(request, principal)
  }

  await assert.rejects(service.dispose(), error => {
    const failures = error instanceof AggregateError ? error.errors : [error]
    return failures.some(failure => failure instanceof Error && failure.message === 'plugin disposal settlement temporarily unavailable')
  })
  assert.equal(requests.length, 1)
  await assert.rejects(runtime.commit({
    type: 'principal.register', id: commandId('plugin-disposal-after-close'), at: 100,
    principal: { id: principalId('plugin-disposal-after-close'), kind: 'agent', displayName: 'After close', epoch: 0 },
  }, host), hasCode('invalid-request'))
  await service.dispose()

  assert.equal(requests.length, 2, 'service disposal retry must revisit the retained actor context')
  assert.deepEqual(requests[1], requests[0], 'service disposal retry must preserve the exact settlement request')
  assert.equal(Object.values(runtime.snapshot().budget).some(row => row.state === 'reserved'), false)
  assert.equal(Object.hasOwn(kernel.ctx.sessionProjections.snapshot(root.session).values, 'vaf'), false)
})

test('failed service disposal cannot mask an unrepaired Session mirror', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-mirror-disposal-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose().catch(() => {})
    await kernel.ctx.fiber.dispose().catch(() => {})
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-mirror-disposal-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const adapter = service.adapter(root.session) as unknown as { mirror(event: VafEvent): Promise<void> }
  adapter.mirror = async () => { throw new Error('injected disposal mirror failure') }
  await assert.rejects(runtime.commit({
    type: 'principal.register', id: commandId('mirror-disposal-principal'), at: 100,
    principal: { id: principalId('mirror-disposal-principal'), kind: 'agent', displayName: 'Mirror failure', epoch: 0 },
  }, host), hasCode('committed-unknown'))
  const mirrorFailure = (error: unknown) => {
    const failures = error instanceof AggregateError ? error.errors : [error]
    return failures.some(hasCode('committed-unknown'))
  }

  await assert.rejects(service.dispose(), mirrorFailure)
  await assert.rejects(service.dispose(), mirrorFailure, 'retry must not report success for an unrepaired mirror')
})

test('failed budget persistence remains retryable during service disposal', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-persistence-disposal-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose().catch(() => {})
    await kernel.ctx.fiber.dispose().catch(() => {})
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-persistence-disposal-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const internals = service as unknown as {
    domainReady?: Promise<{ table(name: 'budgets'): { put(key: string, value: unknown): Promise<void> } }>
  }
  assert.ok(internals.domainReady)
  const domain = await internals.domainReady
  const budgets = domain.table('budgets')
  const put = budgets.put.bind(budgets)
  let attempts = 0
  budgets.put = async (key, value) => {
    attempts += 1
    if (attempts === 1) throw new Error('injected budget persistence failure')
    return put(key, value)
  }
  const persistenceFailure = (error: unknown) => {
    const failures = error instanceof AggregateError ? error.errors : [error]
    return failures.some(failure => failure instanceof Error && failure.message === 'injected budget persistence failure')
  }

  await assert.rejects(service.dispose(), persistenceFailure)
  assert.equal(attempts, 1)
  await service.dispose()

  assert.equal(attempts, 2, 'disposal retry must retain the context and domain needed to persist again')
  assert.equal(Object.hasOwn(kernel.ctx.sessionProjections.snapshot(root.session).values, 'vaf'), false)
})

test('a post-grant business or artifact failure cannot orphan capabilities', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-post-grant-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-post-grant-root')
  const seeded = await seedState(scratch, root.id)
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const before = runtime.snapshot()
  const eventsBefore = runtime.events()
  const journal = runtime.journal as typeof runtime.journal & {
    appendBatch?: (commands: readonly VafCommand[], actors: readonly PrincipalId[]) => Promise<readonly VafEvent[]>
  }
  const append = journal.append.bind(journal)
  journal.append = async (command, actor) => {
    if (command.type === 'mission.create') throw new Error('injected business commit failure')
    return append(command, actor)
  }
  if (journal.appendBatch !== undefined) {
    const appendBatch = journal.appendBatch.bind(journal)
    journal.appendBatch = async (commands, actors) => {
      if (commands.some(command => command.type === 'mission.create')) throw new Error('injected business commit failure')
      return appendBatch(commands, actors)
    }
  }
  await assert.rejects(service.startMission(root, {
    type: 'mission.create', id: commandId('post-grant-mission'), at: 100,
    missionId: missionId('mission-post-grant'), objective: 'Fail after grant', successCriteria: 'No orphan grant',
    constraints: 'No actors', budget: 1, deadlineAt: 10_000, contracts: [],
  }), /injected business commit failure/)
  assert.deepEqual(runtime.snapshot(), before)
  assert.deepEqual(runtime.events(), eventsBefore)

  const put = runtime.artifacts.put.bind(runtime.artifacts)
  runtime.artifacts.put = async () => { throw new Error('injected artifact failure') }
  const bytes = new TextEncoder().encode('post-grant artifact')
  await assert.rejects(service.publishArtifact(root, {
    type: 'artifact.publish', id: commandId('post-grant-publish'), at: 100,
    missionId: seededMission, contractId: seededContract, artifactHash: hashArtifactBytes(bytes),
    labels: { confidentiality: 0, integrity: 0 }, inputs: [],
  }, bytes), /injected artifact failure/)
  assert.deepEqual(runtime.snapshot(), before)
  assert.deepEqual(runtime.events(), eventsBefore)
  assert.equal(Object.keys(runtime.view().capabilities).length, 0)
})

test('service artifact publication persists provenance-joined byte and projected metadata', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-labels-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-labels-root')
  await seedState(scratch, root.id)
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const metadata: unknown[] = []
  const put = runtime.artifacts.put.bind(runtime.artifacts)
  runtime.artifacts.put = async (hash, bytes, meta) => {
    metadata.push(meta)
    await put(hash, bytes, meta)
  }
  const baseBytes = new TextEncoder().encode('service label base')
  const baseHash = hashArtifactBytes(baseBytes)
  await service.publishArtifact(root, {
    type: 'artifact.publish', id: commandId('service-label-base'), at: 100,
    missionId: seededMission, contractId: seededContract, artifactHash: baseHash,
    labels: { confidentiality: 2, integrity: 3 }, inputs: [],
  }, baseBytes)
  const derivedBytes = new TextEncoder().encode('service label derived')
  const derivedHash = hashArtifactBytes(derivedBytes)
  await service.publishArtifact(root, {
    type: 'artifact.publish', id: commandId('service-label-derived'), at: 100,
    missionId: seededMission, contractId: seededContract, artifactHash: derivedHash,
    labels: { confidentiality: 0, integrity: 0 }, inputs: [baseHash],
  }, derivedBytes)
  assert.deepEqual(runtime.snapshot().artifacts[derivedHash]?.labels, { confidentiality: 2, integrity: 0 })
  assert.deepEqual(metadata.at(-1), {
    hash: derivedHash, labels: { confidentiality: 2, integrity: 0 }, producer: root.id, status: 'admitted',
  })
})

test('service publication authorizes the full transitive provenance closure', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-closure-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-closure-root')
  const seeded = await seedState(scratch, root.id)
  const derived = await seedDerivedArtifact(scratch, root.id, seeded.hash)
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const finalBytes = new TextEncoder().encode('service transitive final')

  await service.publishArtifact(root, {
    type: 'artifact.publish', id: commandId('service-closure-final'), at: 100,
    missionId: seededMission, contractId: seededContract, artifactHash: hashArtifactBytes(finalBytes),
    labels: { confidentiality: 0, integrity: 0 }, inputs: [derived.hash],
  }, finalBytes)
  const readResources = Object.values(runtime.view().capabilities)
    .filter(capability => capability.principal === principalId(root.id) && capability.action === 'artifact.read')
    .map(capability => capability.resource)
    .sort()
  assert.deepEqual(readResources, [seeded.hash, derived.hash].sort())
})

test('service publication rejects missing transitive bytes without grants or journal effects', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-closure-missing-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-closure-missing-root')
  const seeded = await seedState(scratch, root.id)
  const derived = await seedDerivedArtifact(scratch, root.id, seeded.hash)
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  await runtime.artifacts.gc(new Set([derived.hash]))
  const before = runtime.snapshot()
  const eventsBefore = runtime.events()
  const budgetBefore = runtime.serializeBudget()
  const finalBytes = new TextEncoder().encode('service missing closure final')

  await assert.rejects(service.publishArtifact(root, {
    type: 'artifact.publish', id: commandId('service-closure-missing-final'), at: 100,
    missionId: seededMission, contractId: seededContract, artifactHash: hashArtifactBytes(finalBytes),
    labels: { confidentiality: 0, integrity: 0 }, inputs: [derived.hash],
  }, finalBytes), hasCode('artifact-missing'))
  assert.deepEqual(runtime.snapshot(), before)
  assert.deepEqual(runtime.events(), eventsBefore)
  assert.equal(runtime.serializeBudget(), budgetBefore)
  assert.equal(Object.values(runtime.view().capabilities).some(capability => capability.principal === principalId(root.id)), false)
})

test('service publication preauthorizes artifact and transitive input-read metadata oracles', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-preauth-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-preauth-root')
  const seeded = await seedState(scratch, root.id)
  const derived = await seedDerivedArtifact(scratch, root.id, seeded.hash)
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const principal = principalId(root.id)

  const foreignMission = missionId('mission-preauth-foreign')
  const foreignContract = contractId('contract-preauth-foreign')
  await service.startMission(root, {
    type: 'mission.create', id: commandId('preauth-foreign-mission'), at: 100,
    missionId: foreignMission, objective: 'Foreign provenance', successCriteria: 'No disclosure',
    constraints: 'No autonomous work', budget: 1, deadlineAt: 10_000,
    contracts: [{ id: foreignContract, description: 'Foreign Contract', budget: 1, deadlineAt: 10_000 }],
  })

  const missingHash = hashArtifactBytes(new TextEncoder().encode('preauth missing input'))
  const provenanceLessHash = hashArtifactBytes(new TextEncoder().encode('preauth provenance-less input'))
  const crossMissionHash = hashArtifactBytes(new TextEncoder().encode('preauth cross-mission input'))
  const cases = [
    { name: 'missing', input: missingHash, labels: { confidentiality: 0, integrity: 0 } },
    { name: 'provenance-less', input: provenanceLessHash, labels: { confidentiality: 0, integrity: 0 } },
    { name: 'cross-mission', input: crossMissionHash, labels: { confidentiality: 0, integrity: 0 } },
    { name: 'valid-closure', input: seeded.hash, labels: { confidentiality: 0, integrity: 0 } },
    { name: 'high-label-valid-closure', input: seeded.hash, labels: { confidentiality: 7, integrity: 9 } },
  ] as const
  const outputBytes = new TextEncoder().encode('preauth denied output')
  const outputHash = hashArtifactBytes(outputBytes)
  const caveats = ['mission:' + seededMission, 'contract:' + seededContract]
  const deniedCapabilityId = toolCapabilityId(principal, 'artifact.publish', outputHash, caveats)
  await runtime.commit({
    type: 'capability.issue', id: commandId('preauth-revoked-capability'), at: 100,
    capability: {
      id: deniedCapabilityId,
      issuer: host, principal, action: 'artifact.publish', resource: outputHash,
      labels: { confidentiality: 0, integrity: 100 }, expiresAt: Number.MAX_SAFE_INTEGER, epoch: 0, caveats,
    },
  }, host)
  await runtime.commit({
    type: 'capability.revoke', id: commandId('preauth-revoke'), at: 100,
    capabilityId: deniedCapabilityId, epoch: 0,
  }, host)

  const originalView = runtime.view.bind(runtime)
  const seededView = originalView()
  const artifacts = {
    ...seededView.artifacts,
    [provenanceLessHash]: { hash: provenanceLessHash, labels: { confidentiality: 0, integrity: 0 }, producer: principal, status: 'admitted' as const },
    [crossMissionHash]: { hash: crossMissionHash, labels: { confidentiality: 0, integrity: 0 }, producer: principal, status: 'admitted' as const },
  }
  const provenance = {
    ...seededView.provenance,
    [crossMissionHash]: [{
      artifactHash: crossMissionHash, inputArtifactHashes: [], contractId: foreignContract, producer: principal, at: 100,
    }],
  }
  const observedHashes = new Set<string>([missingHash, provenanceLessHash, crossMissionHash, seeded.hash, derived.hash])
  let metadataReads = 0
  let provenanceReads = 0
  runtime.view = () => {
    const snapshot = originalView()
    return {
      ...snapshot,
      artifacts: new Proxy(artifacts, {
        get(target, property, receiver) {
          if (typeof property === 'string' && observedHashes.has(property)) metadataReads += 1
          return Reflect.get(target, property, receiver)
        },
      }),
      provenance: new Proxy(provenance, {
        get(target, property, receiver) {
          if (typeof property === 'string' && observedHashes.has(property)) provenanceReads += 1
          return Reflect.get(target, property, receiver)
        },
      }),
    }
  }
  const put = runtime.artifacts.put.bind(runtime.artifacts)
  let artifactWrites = 0
  runtime.artifacts.put = async (hash, bytes, meta) => {
    artifactWrites += 1
    return put(hash, bytes, meta)
  }

  const before = runtime.snapshot()
  const eventsBefore = runtime.events()
  const budgetBefore = runtime.serializeBudget()
  const denialCodes: string[] = []
  for (const item of cases) {
    await assert.rejects(service.publishArtifact(root, {
      type: 'artifact.publish', id: commandId('preauth-denied:' + item.name), at: 100,
      missionId: seededMission, contractId: seededContract, artifactHash: outputHash,
      labels: item.labels, inputs: [item.input],
    }, outputBytes), error => {
      denialCodes.push(error instanceof Error && 'code' in error ? String(error.code) : 'unknown')
      return true
    })
  }
  assert.deepEqual(denialCodes, cases.map(() => 'capability-revoked'))
  assert.equal(metadataReads, 0, 'structural denial must precede input metadata reads')
  assert.equal(provenanceReads, 0, 'structural denial must precede provenance closure reads')
  assert.equal(artifactWrites, 0, 'structural denial must precede artifact byte writes')
  assert.deepEqual(runtime.snapshot(), before)
  assert.deepEqual(runtime.events(), eventsBefore)
  assert.equal(runtime.serializeBudget(), budgetBefore)

  const readDeniedOutputBytes = new TextEncoder().encode('preauth read-denied output')
  const readDeniedOutputHash = hashArtifactBytes(readDeniedOutputBytes)
  const transitiveInput = seeded.hash
  const transitiveCapabilityId = toolCapabilityId(principal, 'artifact.read', transitiveInput, ['mission:' + seededMission])
  await runtime.commit({
    type: 'capability.issue', id: commandId('preauth-transitive-read-capability'), at: 100,
    capability: {
      id: transitiveCapabilityId, issuer: host, principal, action: 'artifact.read', resource: transitiveInput,
      labels: { confidentiality: 0, integrity: 100 }, expiresAt: Number.MAX_SAFE_INTEGER, epoch: 0,
      caveats: ['mission:' + seededMission],
    },
  }, host)
  await runtime.commit({
    type: 'capability.revoke', id: commandId('preauth-transitive-read-revoke'), at: 100,
    capabilityId: transitiveCapabilityId, epoch: 0,
  }, host)
  const readDeniedCases = [
    cases[0], cases[1], cases[2],
    { name: 'valid-transitive-closure', input: derived.hash, labels: { confidentiality: 0, integrity: 0 } },
    { name: 'high-label-valid-transitive-closure', input: derived.hash, labels: { confidentiality: 7, integrity: 9 } },
  ] as const
  const beforeReadDenial = runtime.snapshot()
  const eventsBeforeReadDenial = runtime.events()
  const budgetBeforeReadDenial = runtime.serializeBudget()
  const readDenialCodes: string[] = []
  for (const item of readDeniedCases) {
    await assert.rejects(service.publishArtifact(root, {
      type: 'artifact.publish', id: commandId('preauth-read-denied:' + item.name), at: 100,
      missionId: seededMission, contractId: seededContract, artifactHash: readDeniedOutputHash,
      labels: item.labels, inputs: [item.input],
    }, readDeniedOutputBytes), error => {
      readDenialCodes.push(error instanceof Error && 'code' in error ? String(error.code) : 'unknown')
      return true
    })
  }
  assert.deepEqual(readDenialCodes, readDeniedCases.map(() => 'capability-revoked'))
  assert.ok(metadataReads > 0, 'transitive members are discovered only after direct-input authorization')
  assert.ok(provenanceReads > 0, 'transitive closure is computed only after direct-input authorization')
  assert.equal(artifactWrites, 0, 'transitive read denial must precede artifact byte writes')
  assert.deepEqual(runtime.snapshot(), beforeReadDenial)
  assert.deepEqual(runtime.events(), eventsBeforeReadDenial)
  assert.equal(runtime.serializeBudget(), budgetBeforeReadDenial)

})

test('service publication preserves low-label exact retry after capability revocation', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-preauth-retry-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-preauth-retry-root')
  const seeded = await seedState(scratch, root.id)
  const derived = await seedDerivedArtifact(scratch, root.id, seeded.hash)
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const principal = principalId(root.id)
  const unrelatedBytes = new TextEncoder().encode('preauth unrelated revoked-read artifact')
  const unrelatedHash = hashArtifactBytes(unrelatedBytes)
  await service.publishArtifact(root, {
    type: 'artifact.publish', id: commandId('preauth-unrelated-artifact'), at: 100,
    missionId: seededMission, contractId: seededContract, artifactHash: unrelatedHash,
    labels: { confidentiality: 0, integrity: 0 }, inputs: [],
  }, unrelatedBytes)
  const unrelatedReadId = toolCapabilityId(principal, 'artifact.read', unrelatedHash, ['mission:' + seededMission])
  await runtime.commit({
    type: 'capability.issue', id: commandId('preauth-unrelated-read-capability'), at: 100,
    capability: {
      id: unrelatedReadId, issuer: host, principal, action: 'artifact.read', resource: unrelatedHash,
      labels: { confidentiality: 0, integrity: 100 }, expiresAt: Number.MAX_SAFE_INTEGER, epoch: 0,
      caveats: ['mission:' + seededMission],
    },
  }, host)
  await runtime.commit({
    type: 'capability.revoke', id: commandId('preauth-unrelated-read-revoke'), at: 100,
    capabilityId: unrelatedReadId, epoch: 0,
  }, host)
  const bytes = new TextEncoder().encode('preauth authorized low-label output')
  const hash = hashArtifactBytes(bytes)
  const command: Extract<VafCommand, { type: 'artifact.publish' }> = {
    type: 'artifact.publish', id: commandId('preauth-authorized-low-label'), at: 100,
    missionId: seededMission, contractId: seededContract, artifactHash: hash,
    labels: { confidentiality: 0, integrity: 0 }, inputs: [derived.hash],
  }
  const published = await service.publishArtifact(root, command, bytes)
  assert.deepEqual(await service.publishArtifact(root, command, bytes), published)
  assert.equal(runtime.events().filter(event => event.commandId === command.id).length, 1)
  assert.deepEqual(runtime.snapshot().artifacts[hash]?.labels, { confidentiality: 0, integrity: 0 })

  const capability = Object.values(runtime.view().capabilities).find(candidate => (
    candidate.principal === principal && candidate.action === 'artifact.publish' && candidate.resource === hash
  ))
  assert.ok(capability)
  await runtime.commit({
    type: 'capability.revoke', id: commandId('preauth-authorized-revoke'), at: 100,
    capabilityId: capability.id, epoch: capability.epoch,
  }, host)
  const beforeRevokedRetry = runtime.snapshot()
  const eventsBeforeRevokedRetry = runtime.events()
  assert.deepEqual(await service.publishArtifact(root, command, bytes), published)
  assert.deepEqual(runtime.snapshot(), beforeRevokedRetry)
  assert.deepEqual(runtime.events(), eventsBeforeRevokedRetry)
  await assert.rejects(service.publishArtifact(root, {
    ...command, id: commandId('preauth-authorized-low-label-new-command'),
  }, bytes), hasCode('capability-revoked'))
  assert.deepEqual(runtime.snapshot(), beforeRevokedRetry)
  assert.deepEqual(runtime.events(), eventsBeforeRevokedRetry)

  service.now = () => 2_000
  const expiredBytes = new TextEncoder().encode('preauth unrelated read with expired lease')
  await assert.rejects(service.publishArtifact(root, {
    type: 'artifact.publish', id: commandId('preauth-unrelated-read-business-failure'), at: 100,
    missionId: seededMission, contractId: seededContract, artifactHash: hashArtifactBytes(expiredBytes),
    labels: { confidentiality: 0, integrity: 0 }, inputs: [derived.hash],
  }, expiredBytes), hasCode('lease-expired'))
})

test('service publication preflight honors an artifact-caveated capability', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-artifact-caveat-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-artifact-caveat-root')
  await seedState(scratch, root.id)
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const principal = principalId(root.id)
  const bytes = new TextEncoder().encode('preauth artifact-caveated publication')
  const hash = hashArtifactBytes(bytes)
  const caveats = ['mission:' + seededMission, 'contract:' + seededContract]
  const deterministicCapabilityId = toolCapabilityId(principal, 'artifact.publish', hash, caveats)
  await runtime.commit({
    type: 'capability.issue', id: commandId('vaf:tool-grant:' + deterministicCapabilityId), at: 100,
    capability: {
      id: deterministicCapabilityId, issuer: host, principal, action: 'artifact.publish', resource: hash,
      labels: { confidentiality: 0, integrity: 100 }, expiresAt: Number.MAX_SAFE_INTEGER, epoch: 0, caveats,
    },
  }, host)
  await runtime.commit({
    type: 'capability.revoke', id: commandId('preauth-artifact-caveat-tool-revoke'), at: 100,
    capabilityId: deterministicCapabilityId, epoch: 0,
  }, host)
  await runtime.commit({
    type: 'capability.issue', id: commandId('preauth-artifact-caveated-capability'), at: 100,
    capability: {
      id: 'preauth-artifact-caveated-capability', issuer: host, principal, action: 'artifact.publish', resource: hash,
      labels: { confidentiality: 0, integrity: 100 }, expiresAt: Number.MAX_SAFE_INTEGER, epoch: 0,
      caveats: ['artifact:' + hash],
    },
  }, host)
  const event = await service.publishArtifact(root, {
    type: 'artifact.publish', id: commandId('preauth-artifact-caveated-publish'), at: 100,
    missionId: seededMission, contractId: seededContract, artifactHash: hash,
    labels: { confidentiality: 0, integrity: 0 }, inputs: [],
  }, bytes)
  assert.equal(event.payload.type, 'artifact.publish')
  assert.deepEqual(runtime.snapshot().artifacts[hash]?.labels, { confidentiality: 0, integrity: 0 })
})

test('concurrent runtime revocation waits for the whole publication critical section', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-preauth-race-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-preauth-race-root')
  await seedState(scratch, root.id)
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const principal = principalId(root.id)
  const bytes = new TextEncoder().encode('preauth concurrent publication')
  const hash = hashArtifactBytes(bytes)
  const caveats = ['mission:' + seededMission, 'contract:' + seededContract]
  const capabilityId = toolCapabilityId(principal, 'artifact.publish', hash, caveats)
  await runtime.commit({
    type: 'capability.issue', id: commandId('vaf:tool-grant:' + capabilityId), at: 100,
    capability: {
      id: capabilityId, issuer: host, principal, action: 'artifact.publish', resource: hash,
      labels: { confidentiality: 0, integrity: 100 }, expiresAt: Number.MAX_SAFE_INTEGER, epoch: 0, caveats,
    },
  }, host)

  let release!: () => void
  let entered!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { entered = resolve })
  t.after(() => release())
  const put = runtime.artifacts.put.bind(runtime.artifacts)
  let blockFirstPut = true
  runtime.artifacts.put = async (artifactHash, content, meta) => {
    if (blockFirstPut) {
      blockFirstPut = false
      entered()
      await gate
    }
    return put(artifactHash, content, meta)
  }
  const command: Extract<VafCommand, { type: 'artifact.publish' }> = {
    type: 'artifact.publish', id: commandId('preauth-concurrent-publish'), at: 100,
    missionId: seededMission, contractId: seededContract, artifactHash: hash,
    labels: { confidentiality: 0, integrity: 0 }, inputs: [],
  }
  const publishing = service.publishArtifact(root, command, bytes)
  await started
  let revokeSettled = false
  const revoking = runtime.commit({
    type: 'capability.revoke', id: commandId('preauth-concurrent-publish-revoke'), at: 100,
    capabilityId, epoch: 0,
  }, host).then(event => {
    revokeSettled = true
    return event
  })
  await Promise.resolve()
  assert.equal(revokeSettled, false, 'revocation must wait for publication metadata and admission')
  release()
  const published = await publishing
  const revoked = await revoking
  const eventIds = runtime.events().map(event => event.commandId)
  assert.ok(eventIds.indexOf(published.commandId) < eventIds.indexOf(revoked.commandId))
})

test('concurrent runtime revocation waits for the whole status critical section', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-status-race-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-status-race-root')
  await seedState(scratch, root.id)
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const principal = principalId(root.id)
  const resource = 'session:' + root.session.id
  const caveats = ['mission:' + seededMission]
  const capabilityId = toolCapabilityId(principal, 'observe', resource, caveats)
  await runtime.commit({
    type: 'capability.issue', id: commandId('vaf:tool-grant:' + capabilityId), at: 100,
    capability: {
      id: capabilityId, issuer: host, principal, action: 'observe', resource,
      labels: { confidentiality: 0, integrity: 100 }, expiresAt: Number.MAX_SAFE_INTEGER, epoch: 0, caveats,
    },
  }, host)

  let release!: () => void
  let entered!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { entered = resolve })
  t.after(() => release())
  const adapter = service.adapter(root.session)
  const attachRoot = adapter.attachRoot.bind(adapter)
  let attachCalls = 0
  adapter.attachRoot = async agent => {
    attachCalls += 1
    if (attachCalls === 2) {
      entered()
      await gate
    }
    return attachRoot(agent)
  }
  const status = service.modelStatus(root, undefined, seededContract)
  const observing = status.then(result => ({ result }))
  await started
  let revokeSettled = false
  const revoking = runtime.commit({
    type: 'capability.revoke', id: commandId('preauth-concurrent-status-revoke'), at: 100,
    capabilityId, epoch: 0,
  }, host).then(event => {
    revokeSettled = true
    return event
  })
  await Promise.resolve()
  assert.equal(revokeSettled, false, 'revocation must wait for status lookup and observation')
  release()
  const { result } = await observing
  await revoking
  assert.deepEqual(Object.keys(result.contracts), [seededContract])
  assert.equal(runtime.view().revokedCapabilities[capabilityId], 0)
})

test('retry re-drives a partially mirrored committed-unknown resume batch', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-retry-replay-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-retry-replay-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  await service.startMission(root, {
    type: 'mission.create', id: commandId('retry-replay-mission'), at: 100,
    missionId: missionId('mission-retry-replay'), objective: 'Replay resume', successCriteria: 'Mirror caught up',
    constraints: 'No actors', budget: 1, deadlineAt: 10_000, contracts: [],
  })
  const signal = new AbortController().signal
  await service.pause(root.id, 'mission-retry-replay', signal)
  const adapter = service.adapter(root.session) as unknown as {
    mirror(event: VafEvent): Promise<void>
    attachRoot(agent: typeof root): Promise<void>
  }
  const mirror = adapter.mirror.bind(adapter)
  let failResumeMirror = true
  adapter.mirror = async event => {
    if (failResumeMirror && event.payload.type === 'mission.resume') {
      failResumeMirror = false
      throw new Error('injected resume mirror failure')
    }
    await mirror(event)
  }
  await assert.rejects(service.retry(root.id, 'mission-retry-replay', signal), hasCode('committed-unknown'))
  assert.notEqual(service.snapshot(root.session).missions['mission-retry-replay']?.status, 'paused')
  assert.ok(projectedHashes(root.session).length < service.runtime(root.session).events().length)

  const attachRoot = adapter.attachRoot.bind(adapter)
  let activeCatchUps = 0
  let maxActiveCatchUps = 0
  adapter.attachRoot = async agent => {
    activeCatchUps += 1
    maxActiveCatchUps = Math.max(maxActiveCatchUps, activeCatchUps)
    try {
      await attachRoot(agent)
    } finally {
      activeCatchUps -= 1
    }
  }
  await Promise.all([
    service.retry(root.id, 'mission-retry-replay', signal),
    service.retry(root.id, 'mission-retry-replay', signal),
  ])
  assert.equal(maxActiveCatchUps, 1, 'concurrent retries serialize mirror catch-up')
  assert.deepEqual(projectedHashes(root.session), service.runtime(root.session).events().map(event => event.hash))
})

test('restart restores detached uncertain service batches before exact retry', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-uncertain-restart-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-uncertain-restart-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const command: Parameters<typeof service.startMission>[1] = {
    type: 'mission.create', id: commandId('uncertain-restart-mission'), at: 100,
    missionId: missionId('mission-uncertain-restart'), objective: 'Restore detached uncertainty', successCriteria: 'Exact retry resolves',
    constraints: 'No actors', budget: 1, deadlineAt: 10_000, contracts: [],
  }
  const appendBatch = runtime.journal.appendBatch.bind(runtime.journal)
  let injected = false
  runtime.journal.appendBatch = async (commands, actors) => {
    if (!injected && commands.some(candidate => candidate.id === command.id)) {
      injected = true
      throw new VafError('committed-unknown', 'injected detached service batch outcome', { commandId: command.id })
    }
    return appendBatch(commands, actors)
  }
  await assert.rejects(service.startMission(root, command), hasCode('committed-unknown'))
  assert.equal(runtime.journal.lookup(command.id), undefined)
  assert.equal(JSON.parse(runtime.serializeBudget()).uncertainCommands.length, 2, 'the grant and business command are detached together')
  await fiber.dispose()
  fiber = undefined

  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const recovered = kernel.ctx.vaf
  await recovered.ensureAgent(root)
  recovered.now = () => 200
  const recoveredRuntime = recovered.runtime(root.session)
  const blocked = commandId('blocked-while-uncertain-after-restart')
  await assert.rejects(recoveredRuntime.commit({
    type: 'principal.register', id: blocked, at: 100,
    principal: { id: principalId('blocked-while-uncertain'), kind: 'agent', displayName: 'Blocked', epoch: 0 },
  }, host), hasCode('committed-unknown'))
  assert.equal(recoveredRuntime.journal.lookup(blocked), undefined, 'restored uncertainty blocks new writes after restart')
  await assert.rejects(recovered.startMission(root, {
    ...command, objective: 'Conflicting retry',
  }), hasCode('idempotency-conflict'))
  assert.equal(JSON.parse(recoveredRuntime.serializeBudget()).uncertainCommands.length, 2, 'a conflicting retry cannot discard uncertainty')

  const replayed = await recovered.startMission(root, command)
  assert.equal(replayed.commandId, command.id)
  assert.equal(replayed.at, 100, 'an uncertain exact retry keeps its committed timestamp after the clock advances')
  assert.equal(recoveredRuntime.events().filter(event => event.payload.type === 'mission.create').length, 1)
  assert.equal(recoveredRuntime.events().filter(event => event.payload.type === 'capability.issue').length, 1)
  assert.equal(recoveredRuntime.journal.lookup(blocked), undefined)
  assert.equal(JSON.parse(recoveredRuntime.serializeBudget()).uncertainCommands, undefined)
  await assert.rejects(recovered.startMission(root, {
    ...command, objective: 'Conflicting retry after resolution',
  }), hasCode('idempotency-conflict'))
  assert.deepEqual(projectedHashes(root.session), recoveredRuntime.events().map(event => event.hash))

  await recoveredRuntime.commit({
    type: 'capability.issue', id: commandId('uncertain-approve-propose-cap'), at: 200,
    capability: {
      id: 'uncertain-approve-propose-cap', issuer: host, principal: host, action: 'workflow.propose', resource: command.missionId,
      labels: { confidentiality: 0, integrity: 100 }, expiresAt: 10_000, epoch: 0, caveats: ['mission:' + command.missionId],
    },
  }, host)
  await recoveredRuntime.commit({
    type: 'workflow.propose', id: commandId('uncertain-approve-propose'), at: 200, missionId: command.missionId,
    payload: { proposalId: 'proposal-uncertain-approve', change: 'test' },
  }, host)
  const appendApprovalBatch = recoveredRuntime.journal.appendBatch.bind(recoveredRuntime.journal)
  let approvalInjected = false
  recoveredRuntime.journal.appendBatch = async (commands, actors) => {
    if (!approvalInjected && commands.some(candidate => candidate.type === 'workflow.approve')) {
      approvalInjected = true
      throw new VafError('committed-unknown', 'injected detached approval outcome', { commandId: commands[0]!.id })
    }
    return appendApprovalBatch(commands, actors)
  }
  const signal = new AbortController().signal
  await assert.rejects(recovered.approve(root.id, command.missionId, 'proposal-uncertain-approve', signal), hasCode('committed-unknown'))
  await fiber.dispose()
  fiber = undefined

  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const recoveredApproval = kernel.ctx.vaf
  await recoveredApproval.ensureAgent(root)
  recoveredApproval.now = () => 300
  const approved = await recoveredApproval.approve(root.id, command.missionId, 'proposal-uncertain-approve', signal)
  assert.equal(approved.at, 200, 'an uncertain approval retry also keeps its original timestamp')
  assert.equal(recoveredApproval.runtime(root.session).events().filter(event => event.payload.type === 'workflow.approve').length, 1)
  assert.equal(JSON.parse(recoveredApproval.runtime(root.session).serializeBudget()).uncertainCommands, undefined)
})

test('restart replays the original durable uncertain batch instead of a grant-only preview', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-durable-uncertain-restart-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-durable-uncertain-restart-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const command: Parameters<typeof service.startMission>[1] = {
    type: 'mission.create', id: commandId('durable-uncertain-restart-mission'), at: 100,
    missionId: missionId('mission-durable-uncertain-restart'), objective: 'Recover durable batch identity',
    successCriteria: 'Exact retry replays the original batch', constraints: 'No actors', budget: 1,
    deadlineAt: 10_000, contracts: [],
  }
  const journalPath = join(stateDirectory(scratch, root.id), 'journal.jsonl')
  const appendBatch = runtime.journal.appendBatch.bind(runtime.journal)
  let injected = false
  runtime.journal.appendBatch = async (commands, actors) => {
    if (!injected && commands.some(candidate => candidate.id === command.id)) {
      injected = true
      // Commit through a separate handle, then fail before the live journal can
      // publish its in-memory event log or command index.
      await new FileJournal(journalPath).appendBatch(commands, actors)
      throw new VafError('committed-unknown', 'injected post-write service batch outcome', { commandId: command.id })
    }
    return appendBatch(commands, actors)
  }
  await assert.rejects(service.startMission(root, command), hasCode('committed-unknown'))
  assert.equal(runtime.journal.lookup(command.id), undefined, 'the live index remains stale after the uncertain commit')
  assert.ok(new FileJournal(journalPath).lookup(command.id), 'the original batch is durable before restart')
  assert.equal(JSON.parse(runtime.serializeBudget()).uncertainCommands.length, 2)
  await fiber.dispose()
  fiber = undefined

  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const recovered = kernel.ctx.vaf
  await recovered.ensureAgent(root)
  recovered.now = () => 200
  const recoveredRuntime = recovered.runtime(root.session)
  const admittedBatches: VafCommand[][] = []
  const admitBatch = recoveredRuntime.admitBatch.bind(recoveredRuntime)
  recoveredRuntime.admitBatch = async requests => {
    admittedBatches.push(requests.map(request => request.command))
    return admitBatch(requests)
  }
  const beforeRejectedRetry = recoveredRuntime.events()
  await assert.rejects(recovered.startMission(root, {
    ...command, id: commandId('durable-uncertain-blocked'), missionId: missionId('mission-durable-uncertain-blocked'),
  }), hasCode('committed-unknown'))
  assert.deepEqual(recoveredRuntime.events(), beforeRejectedRetry, 'a new operation cannot consume the uncertain batch')
  assert.equal(JSON.parse(recoveredRuntime.serializeBudget()).uncertainCommands.length, 2)

  const replayed = await recovered.startMission(root, command)
  assert.equal(replayed.commandId, command.id)
  assert.equal(replayed.at, 100)
  assert.deepEqual(admittedBatches.map(batch => batch.map(item => item.type)), [
    ['capability.issue', 'mission.create'],
  ])
  assert.equal(recoveredRuntime.events().filter(event => event.payload.type === 'mission.create').length, 1)
  assert.equal(recoveredRuntime.events().filter(event => event.payload.type === 'capability.issue').length, 1)
  assert.equal(JSON.parse(recoveredRuntime.serializeBudget()).uncertainCommands, undefined)
  assert.deepEqual(projectedHashes(root.session), recoveredRuntime.events().map(event => event.hash))
})

test('a rejected over-cap settlement durably latches hardStopped without an event', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-latch-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-latch-root')
  await seedState(scratch, root.id, { budget: 30, priorSettled: 1 })
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  await runtime.commit({
    type: 'capability.issue', id: commandId('latch-reserve-cap'), at: 100,
    capability: {
      id: 'latch-reserve-cap', issuer: host, principal: host, action: 'budget.reserve', resource: seededContract,
      labels: { confidentiality: 0, integrity: 100 }, expiresAt: 10_000, epoch: 0,
      caveats: ['mission:' + seededMission, 'contract:' + seededContract],
    },
  }, host)
  const reservation = await runtime.commit({
    type: 'budget.reserve', id: commandId('latch-reserve'), at: 100,
    missionId: seededMission, contractId: seededContract, amount: 0.1,
  }, host)
  const reservationId = 'reservation-' + reservation.id
  await runtime.commit({
    type: 'capability.issue', id: commandId('latch-settle-cap'), at: 100,
    capability: {
      id: 'latch-settle-cap', issuer: host, principal: host, action: 'budget.settle', resource: reservationId,
      labels: { confidentiality: 0, integrity: 100 }, expiresAt: 10_000, epoch: 0, caveats: [],
    },
  }, host)
  await assert.rejects(runtime.settleReservation({
    id: commandId('latch-over-cap-settle'), reservationId, outcome: 'completed', actualUsd: 29.875,
  }, host), hasCode('budget-hard-stop'))
  assert.equal(runtime.budget.hardStopped, true)
  const domain = kernel.ctx.storageDomain.get('dsh_atn_vaf') as unknown as {
    table(name: 'budgets'): { get(key: string): { hardStopped: boolean } | undefined }
  } | undefined
  assert.ok(domain)
  const key = createHash('sha256').update(root.id).digest('hex')
  assert.equal(domain.table('budgets').get(key)?.hardStopped, true, 'the rejected settlement latch is durable before disposal')
})

test('workflow and approval identities are injective for delimiter-bearing ids', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-composite-ids-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-composite-ids-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const pairs = [['a:b', 'c'], ['a', 'b:c']] as const
  for (const [index, [mission, proposal]] of pairs.entries()) {
    await service.startMission(root, {
      type: 'mission.create', id: commandId('composite-mission-' + index), at: 100,
      missionId: missionId(mission), objective: 'Composite identity', successCriteria: 'No collision',
      constraints: 'No actors', budget: 1, deadlineAt: 10_000, contracts: [],
    })
    await runtime.commit({
      type: 'capability.issue', id: commandId('composite-propose-cap-' + index), at: 100,
      capability: {
        id: 'composite-propose-cap-' + index, issuer: host, principal: host, action: 'workflow.propose', resource: mission,
        labels: { confidentiality: 0, integrity: 100 }, expiresAt: 10_000, epoch: 0, caveats: ['mission:' + mission],
      },
    }, host)
    await runtime.commit({
      type: 'workflow.propose', id: commandId('composite-propose-' + index), at: 100,
      missionId: missionId(mission), payload: { proposalId: proposal, change: 'test' },
    }, host)
  }
  assert.deepEqual(service.workflows(root.session).map(view => [view.missionId, view.proposalId]), [...pairs])
  const signal = new AbortController().signal
  const first = await service.approve(root.id, pairs[0][0], pairs[0][1], signal)
  const second = await service.approve(root.id, pairs[1][0], pairs[1][1], signal)
  assert.notEqual(first.commandId, second.commandId)
  assert.deepEqual(service.workflows(root.session).map(view => [view.missionId, view.proposalId, view.status]), [
    ['a:b', 'c', 'approved'], ['a', 'b:c', 'approved'],
  ])
})

test('reopen command identities are injective for delimiter-bearing scope ids', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-reopen-ids-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-reopen-ids-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const pairs = [['a:b', 'c'], ['a', 'b:c']] as const
  for (const [index, [mission, contract]] of pairs.entries()) {
    await service.startMission(root, {
      type: 'mission.create', id: commandId('reopen-id-mission-' + index), at: 100,
      missionId: missionId(mission), objective: 'Composite reopen identity', successCriteria: 'No collision',
      constraints: 'No actors', budget: 1, deadlineAt: 10_000,
      contracts: [{ id: contractId(contract), description: 'Reopen me', budget: 1, deadlineAt: 10_000 }],
    })
    await runtime.commit({
      type: 'capability.issue', id: commandId('reopen-id-fail-cap-' + index), at: 100,
      capability: {
        id: 'reopen-id-fail-cap-' + index, issuer: host, principal: host, action: 'contract.fail', resource: contract,
        labels: { confidentiality: 0, integrity: 100 }, expiresAt: 10_000, epoch: 0,
        caveats: ['mission:' + mission, 'contract:' + contract],
      },
    }, host)
    await runtime.commit({
      type: 'contract.fail', id: commandId('reopen-id-fail-' + index), at: 100,
      missionId: missionId(mission), contractId: contractId(contract), reason: 'test',
    }, host)
  }
  const signal = new AbortController().signal
  await service.retry(root.id, pairs[0][0], signal)
  await service.retry(root.id, pairs[1][0], signal)
  const reopens = runtime.events().filter(event => event.payload.type === 'contract.reopen')
  assert.equal(reopens.length, 2)
  assert.notEqual(reopens[0]?.commandId, reopens[1]?.commandId)
  assert.equal(runtime.view().contracts['c']?.status, 'open')
  assert.equal(runtime.view().contracts['b:c']?.status, 'open')
})

test('pause and resume commands advance across repeated lifecycle cycles', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-lifecycle-cycles-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-lifecycle-cycles-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  await service.startMission(root, {
    type: 'mission.create', id: commandId('lifecycle-cycle-mission'), at: 100,
    missionId: missionId('mission-lifecycle-cycles'), objective: 'Repeat lifecycle', successCriteria: 'Two cycles',
    constraints: 'No actors', budget: 1, deadlineAt: 10_000, contracts: [],
  })
  const signal = new AbortController().signal
  await service.pause(root.id, 'mission-lifecycle-cycles', signal)
  await service.retry(root.id, 'mission-lifecycle-cycles', signal)
  await service.pause(root.id, 'mission-lifecycle-cycles', signal)
  await service.retry(root.id, 'mission-lifecycle-cycles', signal)
  const events = service.runtime(root.session).events()
  assert.equal(events.filter(event => event.payload.type === 'mission.pause').length, 2)
  assert.equal(events.filter(event => event.payload.type === 'mission.resume').length, 2)
  assert.equal(service.snapshot(root.session).missions['mission-lifecycle-cycles']?.status, 'executing')
})

test('reopen commands advance across repeated rejection cycles', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-reopen-cycles-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-reopen-cycles-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  await service.startMission(root, {
    type: 'mission.create', id: commandId('reopen-cycle-mission'), at: 100,
    missionId: missionId('mission-reopen-cycles'), objective: 'Repeat rejection', successCriteria: 'Two reopens',
    constraints: 'No actors', budget: 1, deadlineAt: 10_000,
    contracts: [{ id: contractId('contract-reopen-cycles'), description: 'Reject twice', budget: 1, deadlineAt: 10_000 }],
  })
  await runtime.commit({
    type: 'capability.issue', id: commandId('reopen-cycle-fail-cap'), at: 100,
    capability: {
      id: 'reopen-cycle-fail-cap', issuer: host, principal: host, action: 'contract.fail', resource: 'contract-reopen-cycles',
      labels: { confidentiality: 0, integrity: 100 }, expiresAt: 10_000, epoch: 0,
      caveats: ['mission:mission-reopen-cycles', 'contract:contract-reopen-cycles'],
    },
  }, host)
  const signal = new AbortController().signal
  for (let cycle = 0; cycle < 2; cycle += 1) {
    await runtime.commit({
      type: 'contract.fail', id: commandId('reopen-cycle-fail-' + cycle), at: 100,
      missionId: missionId('mission-reopen-cycles'), contractId: contractId('contract-reopen-cycles'), reason: 'test',
    }, host)
    await service.retry(root.id, 'mission-reopen-cycles', signal)
  }
  const reopens = runtime.events().filter(event => event.payload.type === 'contract.reopen')
  assert.equal(reopens.length, 2)
  assert.notEqual(reopens[0]?.commandId, reopens[1]?.commandId)
  assert.equal(runtime.view().contracts['contract-reopen-cycles']?.status, 'open')
})

test('concurrent identical Remote commands reuse one committed timestamp', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-concurrent-remote-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-concurrent-remote-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  await service.ensureAgent(root)
  let clock = 100
  service.now = () => ++clock
  const signal = new AbortController().signal
  const input = {
    missionId: 'mission-concurrent-remote', objective: 'Concurrent retry', successCriteria: 'One commit',
    constraints: 'No actors', budget: 1, deadlineAt: 10_000, contracts: [],
  }
  const [first, second] = await Promise.all([
    service.createMission(root.id, input, signal),
    service.createMission(root.id, input, signal),
  ])
  assert.deepEqual(first, second)
  await Promise.all([
    service.pause(root.id, input.missionId, signal),
    service.pause(root.id, input.missionId, signal),
  ])
  await Promise.all([
    service.retry(root.id, input.missionId, signal),
    service.retry(root.id, input.missionId, signal),
  ])
  const events = service.runtime(root.session).events()
  assert.equal(events.filter(event => event.payload.type === 'mission.create').length, 1)
  assert.equal(events.filter(event => event.payload.type === 'mission.pause').length, 1)
  assert.equal(events.filter(event => event.payload.type === 'mission.resume').length, 1)
})

test('concurrent first-time ensureAgent calls share one registration timestamp', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-concurrent-identity-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  const root = await createHostAgent(kernel, 'vaf-phase1-concurrent-identity-root')
  fiber = await kernel.ctx.plugin(VafPlugin, options(scratch))
  const service = kernel.ctx.vaf
  let clock = 100
  service.now = () => ++clock
  const [first, second] = await Promise.all([service.ensureAgent(root), service.ensureAgent(root)])
  assert.equal(first, second)
  const registrations = service.runtime(root.session).events().filter(event => (
    event.payload.type === 'principal.register' && event.payload.principal.id === first
  ))
  assert.equal(registrations.length, 1)
})

test('the Phase 1 service omits Phase 2 controls and autonomous options', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-phase1-surface-'))
  const kernel = await bootKernel(scratch, { presets: true })
  let fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>> | undefined
  t.after(async () => {
    await fiber?.dispose()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  await kernel.ctx.plugin(FakeSidebar)
  const phase2Options = {
    verifiers: [], agentOptions: { provider: 'phase2', model: 'phase2' }, leaseMs: 1,
    maxAttempts: 1, contextTokenBudget: 1, agentPreset: 'phase2',
  } as unknown as VafServiceOptions
  fiber = await kernel.ctx.plugin(VafPlugin, { ...options(scratch), ...phase2Options })
  const service = kernel.ctx.vaf
  assert.equal('runUntilIdle' in service, false)
  assert.equal('killSwitch' in service, false)
  assert.equal(remoteMethods(service).some(method => method.method === 'killSwitch'), false)
  assert.equal(remoteMethods(service).some(method => method.method === 'createMission'), true)
})

function phase2OptionsMustNotTypecheck(): readonly VafServiceOptions[] {
  // @ts-expect-error Phase 1 does not accept verifier cascades.
  const verifiers: VafServiceOptions = { verifiers: [] }
  // @ts-expect-error Phase 1 does not accept autonomous model options.
  const agentOptions: VafServiceOptions = { agentOptions: { provider: 'phase2', model: 'phase2' } }
  // @ts-expect-error Phase 1 does not accept autonomous lease tuning.
  const leaseMs: VafServiceOptions = { leaseMs: 1 }
  // @ts-expect-error Phase 1 does not accept autonomous attempt tuning.
  const maxAttempts: VafServiceOptions = { maxAttempts: 1 }
  // @ts-expect-error Phase 1 does not accept autonomous context tuning.
  const contextTokenBudget: VafServiceOptions = { contextTokenBudget: 1 }
  // @ts-expect-error Phase 1 does not accept an autonomous Agent preset.
  const agentPreset: VafServiceOptions = { agentPreset: 'phase2' }
  return [verifiers, agentOptions, leaseMs, maxAttempts, contextTokenBudget, agentPreset]
}
void phase2OptionsMustNotTypecheck
