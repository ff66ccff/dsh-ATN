/**
 * VAF Cordis service, durable per-root-Session assembly, and owner-only Remote
 * control/observation endpoints.
 *
 * @module dsh-atn/vaf/plugin
 */

import { createHash } from 'node:crypto'
import { resolve, join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId, type Session } from '@deepseek-ai/dsh-session'
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'
import {
  bindTypertRemote, Remote, type InvocationDescriptor, type TypertDisposer, type TypertResource,
} from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import { FileArtifactStore, type ArtifactStore } from './artifact-store.ts'
import { BudgetStore } from './budget.ts'
import { VafDshAdapter } from './dsh-adapter.ts'
import { FileJournal, InMemoryJournal, canonicalJson } from './journal.ts'
import { artifactPublishProvenance } from './projection.ts'
import { Policy, resourceMatches } from './policy.ts'
import type { PriceBook } from './price-book.ts'
import {
  VafError,
  artifactPublishLabels,
  commandId,
  eventSchema,
  principalId,
  snapshotSchema,
  type Action,
  type ArtifactHash,
  type Capability,
  type CommandId,
  type ContractId,
  type MissionId,
  type PrincipalId,
  type VafCommand,
  type VafEvent,
  type VafSnapshot,
} from './protocol.ts'
import { VafRuntime, type VafBatchRequest } from './runtime.ts'

declare module '@deepseek-ai/cordis' {
  interface Context { vaf: VafService }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertResourceMap {
    'vaf-observation': TypertResource<string>
  }
}

export interface VafServiceOptions {
  readonly dataDir?: string
  readonly now?: () => number
  readonly priceBook?: PriceBook
  readonly hostPrincipal?: PrincipalId
  readonly budgetSerialized?: string
  readonly hardStopped?: boolean
}

interface SessionContext {
  readonly session: Session
  readonly root: Agent
  readonly runtime: VafRuntime
  readonly adapter: VafDshAdapter
  readonly budgetKey: string
  tail: Promise<void>
}

interface CapabilityRequest {
  readonly action: Action
  readonly resource: string
  readonly missionId?: string
  readonly contractId?: string
  readonly artifactHash?: string
}

type RetryCommand = Extract<VafCommand, { type: 'mission.resume' | 'contract.reopen' }>

export interface VafWorkflowView {
  readonly missionId: string
  readonly proposalId: string
  readonly status: 'pending' | 'approved'
  readonly payload: Readonly<Record<string, unknown>>
}

interface SidebarLike {
  registerTab(descriptor: { id: string; title: string; description: string; order: number; single: boolean; component: () => string }): () => void
}

const sessionIdSchema = z.string().min(1).max(4096)
const missionIdSchema = z.string().min(1).max(4096)
const contractInputSchema = z.object({
  id: z.string().min(1), description: z.string(), dependsOn: z.array(z.string()).optional(),
  budget: z.number().nonnegative(), deadlineAt: z.number().int().nonnegative(),
}).strict()
const missionInputSchema = z.object({
  missionId: z.string().min(1), objective: z.string(), successCriteria: z.string(), constraints: z.string(),
  budget: z.number().nonnegative(), deadlineAt: z.number().int().nonnegative(), contracts: z.array(contractInputSchema),
}).strict()
function validateMissionInput(input: z.infer<typeof missionInputSchema>): void {
  if (input.budget > 30) throw new VafError('invalid-request', 'Mission budget exceeds the global hard cap')
  const contracts = new Map<string, typeof input.contracts[number]>()
  for (const contract of input.contracts) {
    if (contracts.has(contract.id)) throw new VafError('invalid-request', 'Contract ids must be unique')
    contracts.set(contract.id, contract)
  }
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (id: string): void => {
    if (visiting.has(id)) throw new VafError('invalid-request', 'Contract dependencies must be acyclic')
    if (visited.has(id)) return
    visiting.add(id)
    for (const dependency of contracts.get(id)?.dependsOn ?? []) {
      if (!contracts.has(dependency)) throw new VafError('invalid-request', 'Contract dependency is outside the Mission')
      visit(dependency)
    }
    visiting.delete(id)
    visited.add(id)
  }
  for (const id of contracts.keys()) visit(id)
  if (input.contracts.reduce((total, contract) => total + contract.budget, 0) > input.budget) {
    throw new VafError('budget-exceeded', 'Contract budgets exceed the Mission budget')
  }
}

const workflowViewSchema = z.object({
  missionId: z.string(), proposalId: z.string(), status: z.enum(['pending', 'approved']), payload: z.record(z.string(), z.unknown()),
}).strict()
const cursorSchema = z.number().int().nonnegative()
const eventsSchema = z.array(eventSchema)
const nullSchema = z.null()
const budgetRecordSchema = z.object({ serialized: z.string(), hardStopped: z.boolean() }).strict()
const vafBudgetDomain = defineDomain({
  name: 'dsh_atn_vaf', version: 1,
  tables: { budgets: domainTable(budgetRecordSchema) },
})

function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

const authorizationDenialCodes = new Set<string>([
  'not-live-principal', 'epoch-stale', 'capability-revoked', 'capability-expired',
  'invalid-request', 'label-denied', 'capability-missing', 'idempotency-conflict',
])

function isAuthorizationDenial(error: unknown): error is VafError {
  return error instanceof VafError && authorizationDenialCodes.has(error.code)
}

function scopedId(prefix: string, parts: readonly string[]): CommandId {
  return commandId(prefix + createHash('sha256').update(JSON.stringify(parts)).digest('hex'))
}

/** In-memory byte overlay used to preflight a capability-gated operation. */
function previewArtifacts(source: ArtifactStore): ArtifactStore {
  const pending = new Map<ArtifactHash, Uint8Array>()
  return {
    async put(hash, bytes) { pending.set(hash, new Uint8Array(bytes)) },
    async get(hash, signal) { return pending.get(hash) ?? source.get(hash, signal) },
    verify(hash, bytes) { return source.verify(hash, bytes) },
    async gc() { return 0 },
  }
}

/** Compare durable accounting without host-wall-clock reservation timestamps. */
function budgetRecoveryState(serialized: string): { accounting: string; uncertain: boolean } {
  const parsed: unknown = JSON.parse(serialized)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { accounting: canonicalJson(parsed), uncertain: false }
  }
  const record = parsed as Record<string, unknown>
  const reservations = Array.isArray(record.reservations)
    ? record.reservations.map(value => {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return value
      const { createdAt: _createdAt, settledAt: _settledAt, ...reservation } = value as Record<string, unknown>
      return reservation
    })
    : record.reservations
  return {
    accounting: canonicalJson({
      version: record.version,
      missionBudgetUnits: record.missionBudgetUnits,
      reservations,
      hardStopped: record.hardStopped,
    }),
    uncertain: Array.isArray(record.uncertainCommands) && record.uncertainCommands.length > 0,
  }
}

function uncertainCommandAt(serialized: string, id: CommandId): number | undefined {
  const parsed: unknown = JSON.parse(serialized)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
  const commands = (parsed as Record<string, unknown>).uncertainCommands
  if (!Array.isArray(commands)) return undefined
  for (const value of commands) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
    const command = (value as Record<string, unknown>).command
    if (typeof command !== 'object' || command === null || Array.isArray(command)) continue
    const candidate = command as Record<string, unknown>
    if (candidate.id === id && typeof candidate.at === 'number') return candidate.at
  }
  return undefined
}

/** Let only the isolated preview replay batch members; the real runtime keeps batchKey enforcement. */
function previewBudgetSerialized(serialized: string): string {
  const parsed: unknown = JSON.parse(serialized)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return serialized
  const record = parsed as Record<string, unknown>
  if (!Array.isArray(record.uncertainCommands)) return serialized
  return JSON.stringify({
    ...record,
    uncertainCommands: record.uncertainCommands.map(value => {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return value
      const { batchKey: _batchKey, ...command } = value as Record<string, unknown>
      return command
    }),
  })
}

function descriptor(
  method: string,
  parameters: InvocationDescriptor['parameters'],
  resultSchema: z.ZodType,
  symbol: string,
): InvocationDescriptor {
  return {
    id: 'dsh-atn-vaf#vaf/' + method,
    service: 'vaf', namespace: 'vaf', method,
    invocation: { kind: 'direct' },
    parameters,
    cancellation: { parameter: 'signal' },
    result: { mode: 'strict', typeSymbol: 'dsh-atn-vaf#' + symbol, create: () => resultSchema, decode: value => resultSchema.parse(value) },
  }
}

const jsonParameter = (name: string, schema: z.ZodType, symbol: string) => ({
  name, wire: name, source: 'json' as const,
  codec: { mode: 'strict' as const, typeSymbol: 'dsh-atn-vaf#' + symbol, create: () => schema },
})

const snapshotDescriptor = descriptor('snapshot', [jsonParameter('sessionId', sessionIdSchema, 'SessionId')], snapshotSchema, 'Snapshot')
const eventsDescriptor = descriptor('events', [jsonParameter('sessionId', sessionIdSchema, 'SessionId'), jsonParameter('cursor', cursorSchema, 'Cursor')], eventsSchema, 'Events')
const pauseDescriptor = descriptor('pause', [jsonParameter('sessionId', sessionIdSchema, 'SessionId'), jsonParameter('missionId', missionIdSchema, 'MissionId')], nullSchema, 'Null')
const cancelDescriptor = descriptor('cancel', [jsonParameter('sessionId', sessionIdSchema, 'SessionId'), jsonParameter('missionId', missionIdSchema, 'MissionId')], nullSchema, 'Null')
const createMissionDescriptor = {
  ...descriptor('create-mission', [jsonParameter('sessionId', sessionIdSchema, 'SessionId'), jsonParameter('mission', missionInputSchema, 'MissionInput')], eventSchema, 'Event'),
  implementation: 'createMission',
}
const retryDescriptor = descriptor('retry', [jsonParameter('sessionId', sessionIdSchema, 'SessionId'), jsonParameter('missionId', missionIdSchema, 'MissionId')], nullSchema, 'Null')
const approveDescriptor = descriptor('approve', [jsonParameter('sessionId', sessionIdSchema, 'SessionId'), jsonParameter('missionId', missionIdSchema, 'MissionId'), jsonParameter('proposalId', z.string().min(1), 'ProposalId')], eventSchema, 'Event')
const workflowsDescriptor = descriptor('workflows', [jsonParameter('sessionId', sessionIdSchema, 'SessionId')], z.array(workflowViewSchema), 'Workflows')

/** Host assembly for durable VAF runtimes and owner-only control endpoints. */
export class VafService extends Service {
  static inject = ['agents', 'sessions', 'sessionProjections', 'storageDomain', 'typert', 'subagents']

  readonly typertRemote = bindTypertRemote(this, 'vaf')

  private readonly clock: () => number
  private readonly dataDir: string
  private readonly priceBook: PriceBook | undefined
  private readonly hostPrincipal: PrincipalId
  private readonly initialBudgetSerialized: string | undefined
  private readonly initialHardStopped: boolean | undefined
  private readonly contexts = new Map<Session, SessionContext>()
  private readonly attaching = new Map<Session, Promise<SessionContext>>()
  private readonly active = new Set<Promise<unknown>>()
  private domainReady: Promise<Domain<typeof vafBudgetDomain>> | undefined
  private unregister: TypertDisposer
  private readonly unregisterDisposed = async () => {}
  private sidebarDispose: (() => void) | undefined
  private disposing = false
  // Report terminal failures without retaining disposed Session context graphs.
  private readonly terminalAdapterContexts = new WeakSet<SessionContext>()
  private readonly terminalAdapterFailures: unknown[] = []
  private disposal: Promise<void> | undefined

  constructor(ctx: Context, options: VafServiceOptions = {}) {
    super(ctx, 'vaf')
    this.clock = options.now ?? Date.now
    this.dataDir = resolve(options.dataDir ?? '.artifacts/vaf')
    this.priceBook = options.priceBook
    this.hostPrincipal = options.hostPrincipal ?? principalId('vaf-host')
    this.initialBudgetSerialized = options.budgetSerialized
    this.initialHardStopped = options.hardStopped
    this.unregister = ctx.typert.register({
      package: 'dsh-atn-vaf', face: 'host', schemas: [], model: { services: [], events: [], objects: [] },
      invocations: [snapshotDescriptor, eventsDescriptor, pauseDescriptor, cancelDescriptor, createMissionDescriptor, retryDescriptor, approveDescriptor, workflowsDescriptor],
    })
    ctx.effect(() => () => this.dispose(), 'vaf')
    ctx.inject(['betterSidebar'], inner => {
      const sidebar = (inner as Context & { betterSidebar?: SidebarLike }).betterSidebar
      if (sidebar === undefined) return
      this.sidebarDispose = sidebar.registerTab({
        id: 'vaf', title: 'VAF', description: 'Agent Commonwealth Missions, evidence, and budget', order: 60, single: true,
        component: () => 'VAF Missions, evidence, budget, and workflow approvals are available through the VAF Remote API.'
      })
    })
  }

  now(): number {
    const value = this.clock()
    if (!Number.isInteger(value) || value < 0) throw new VafError('invalid-request', 'Invalid host time')
    return value
  }

  ensureAgent(agent: Agent): Promise<PrincipalId> {
    return this.run(async () => {
      this.requireLive(agent)
      const initiator = this.ctx.agents.currentInitiator()
      if (initiator !== undefined && initiator !== agent) throw new VafError('not-live-principal', 'Tool caller is not the current initiator')
      const { context, principal } = await this.ensureAgentContext(agent)
      return principal.id
    })
  }

  startMission(agent: Agent, command: Extract<VafCommand, { type: 'mission.create' }>): Promise<VafEvent> {
    return this.run(async () => {
      const { context, principal } = await this.ensureAgentContext(agent)
      return this.authorizeOperation(context, principal.id, [{
        action: 'mission.create', resource: command.missionId, missionId: command.missionId,
      }], runtime => runtime.commit(command, principal.id))
    })
  }

  publishArtifact(agent: Agent, command: Extract<VafCommand, { type: 'artifact.publish' }>, bytes: Uint8Array): Promise<VafEvent> {
    return this.run(async () => {
      const { context, principal } = await this.ensureAgentContext(agent)
      return context.runtime.exclusive(async () => {
        const request: CapabilityRequest = {
          action: 'artifact.publish', resource: command.artifactHash, missionId: command.missionId, contractId: command.contractId, artifactHash: command.artifactHash,
        }
        const exactRetry = this.isExactRetry(context, command, principal.id)
        let readDenial: VafError | undefined
        let directRequests: CapabilityRequest[] = []
        let existingReadRequests: CapabilityRequest[] = []
        if (!exactRetry) {
          const directInputs = [...new Set(command.inputs ?? [])].sort()
          directRequests = [
            request,
            ...directInputs.map(resource => ({ action: 'artifact.read' as const, resource, artifactHash: resource, missionId: command.missionId })),
          ]
          await this.preauthorizeLocked(context, principal.id, directRequests)
          if (directInputs.length > 0) {
            // Remember transitive read denials without blocking unrelated valid
            // closures; if validation fails, the denial masks provenance details.
            const existingReads = [...new Set(Object.values(context.runtime.view().capabilities)
              .filter(capability => capability.principal === principal.id && capability.action === 'artifact.read'
                && capability.caveats.includes('mission:' + command.missionId) && /^[0-9a-f]{64}$/.test(capability.resource))
              .map(capability => capability.resource))].sort()
            existingReadRequests = existingReads.map(resource => ({
              action: 'artifact.read', resource, artifactHash: resource, missionId: command.missionId,
            }))
            if (existingReadRequests.length > 0) {
              try {
                await this.preauthorizeLocked(context, principal.id, existingReadRequests)
              } catch (error) {
                if (!isAuthorizationDenial(error)) throw error
                readDenial = error
              }
            }
          }
        }
        let labels: ReturnType<typeof artifactPublishLabels>
        let closure: ReturnType<typeof artifactPublishProvenance>
        try {
          const snapshot = context.runtime.view()
          labels = artifactPublishLabels(snapshot, command)
          closure = artifactPublishProvenance(snapshot, command)
        } catch (error) {
          if (readDenial !== undefined) throw readDenial
          if (!exactRetry) {
            await this.preauthorizeLocked(context, principal.id, directRequests)
            if (existingReadRequests.length > 0) {
              try {
                await this.preauthorizeLocked(context, principal.id, existingReadRequests)
              } catch (denial) {
                if (!isAuthorizationDenial(denial)) throw denial
                readDenial = denial
              }
            }
          }
          if (readDenial !== undefined) throw readDenial
          throw error
        }
        if (!exactRetry && closure.length > 0) {
          try {
            await this.preauthorizeLocked(context, principal.id, closure.map(input => ({
              action: 'artifact.read', resource: input, artifactHash: input, missionId: command.missionId,
            })))
          } catch (error) {
            if (readDenial !== undefined) throw readDenial
            throw error
          }
        }
        // Bytes may be orphaned by a later refusal, but a failed byte write must
        // happen before any capability event can be committed.
        await context.runtime.artifacts.put(command.artifactHash, bytes, {
          hash: command.artifactHash, labels, producer: principal.id, status: 'admitted',
        })
        try {
          return await this.authorizeOperationLocked(context, principal.id, [
            request,
            ...closure.map(input => ({ action: 'artifact.read' as const, resource: input, artifactHash: input, missionId: command.missionId })),
          ], runtime => runtime.publishArtifact(command, principal.id, bytes))
        } catch (error) {
          if (readDenial !== undefined && isAuthorizationDenial(error)) throw readDenial
          throw error
        }
      })
    })
  }

  readArtifact(agent: Agent, command: Extract<VafCommand, { type: 'artifact.read' }>) {
    return this.run(async () => {
      const { context, principal } = await this.ensureAgentContext(agent)
      const read = await this.authorizeOperation(context, principal.id, [{
        action: 'artifact.read', resource: command.artifactHash, missionId: command.missionId,
      }], runtime => runtime.readArtifact(command, principal.id))
      return {
        artifact: read.root.artifact,
        content: new TextDecoder().decode(read.root.bytes),
        closure: read.closure.map(item => ({ artifact: item.artifact, content: new TextDecoder().decode(item.bytes) })),
        provenance: read.provenance,
      }
    })
  }

  submitArtifact(agent: Agent, command: Extract<VafCommand, { type: 'contract.submit' }>): Promise<VafEvent> {
    return this.run(async () => {
      const { context, principal } = await this.ensureAgentContext(agent)
      return this.authorizeOperation(context, principal.id, [{
        action: 'contract.submit', resource: command.contractId, missionId: command.missionId, contractId: command.contractId,
      }], runtime => runtime.commit(command, principal.id))
    })
  }

  searchArtifacts(agent: Agent, command: Extract<VafCommand, { type: 'artifact.search' }>) {
    return this.run(async () => {
      const { context, principal } = await this.ensureAgentContext(agent)
      const committed = context.runtime.journal.lookup(command.id)
      // Replay historical evidence without granting reads to Artifacts published
      // after the original committed search.
      const exactRetry = committed !== undefined && committed.actor === principal.id
        && canonicalJson(committed.payload) === canonicalJson(command)
      const view = context.runtime.view()
      const readHashes = exactRetry ? [] : Object.entries(view.provenance)
        .filter(([, edges]) => edges.some(edge => own(view.contracts, edge.contractId)?.missionId === command.missionId))
        .map(([hash]) => hash)
        .sort()
      return this.authorizeOperation(context, principal.id, [
        ...(exactRetry ? [] : [{ action: 'artifact.search' as const, resource: command.missionId, missionId: command.missionId }]),
        ...readHashes.map(hash => ({ action: 'artifact.read' as const, resource: hash, missionId: command.missionId })),
      ], runtime => runtime.searchArtifacts(command, principal.id))
    })
  }

  modelStatus(agent: Agent, missionId?: string, contractId?: string) {
    return this.run(async () => {
      const { context, principal } = await this.ensureAgentContext(agent)
      return context.runtime.exclusive(async () => {
        const resource = 'session:' + context.session.id
        const request: CapabilityRequest = {
          action: 'observe', resource,
          ...(missionId === undefined ? {} : { missionId }),
        }
        const hasScopedObservation = missionId === undefined
          && Object.values(context.runtime.view().capabilities).some(capability => (
            capability.principal === principal.id && capability.action === 'observe' && resourceMatches(capability.resource, resource)
            && capability.caveats.some(caveat => caveat.startsWith('mission:'))
          ))
        let broadDenied = false
        let broadDenial: VafError | undefined
        try {
          await this.preauthorizeLocked(context, principal.id, [request])
        } catch (error) {
          if (missionId !== undefined || !hasScopedObservation || !isAuthorizationDenial(error)) throw error
          broadDenied = true
          broadDenial = error
        }
        const view = context.runtime.view()
        const contract = contractId === undefined ? undefined : own(view.contracts, contractId)
        if (contractId !== undefined && contract === undefined) {
          if (!hasScopedObservation) await this.preauthorizeLocked(context, principal.id, [request])
          throw new VafError('unknown-resource', 'Unknown contract')
        }
        if (contract !== undefined && missionId !== undefined && contract.missionId !== missionId) {
          // A denied resolved scope is indistinguishable from a missing Contract.
          const scopedRequest: CapabilityRequest = { action: 'observe', resource, missionId: contract.missionId }
          if (broadDenied && !this.hasExistingAuthorization(context, principal.id, scopedRequest)) {
            throw new VafError('unknown-resource', 'Unknown contract')
          }
          try {
            await this.preauthorizeLocked(context, principal.id, [scopedRequest])
          } catch (error) {
            if (isAuthorizationDenial(error)) throw new VafError('unknown-resource', 'Unknown contract')
            throw error
          }
          await this.preauthorizeLocked(context, principal.id, [request, scopedRequest])
          throw new VafError('invalid-request', 'Contract belongs to another Mission')
        }
        const leased = Object.values(view.contracts).find(candidate => candidate.lease?.principal === principal.id)
        const scope = missionId ?? contract?.missionId ?? leased?.missionId
        if (broadDenied) {
          if (scope === undefined) throw broadDenial
          if (!this.hasExistingAuthorization(context, principal.id, { action: 'observe', resource, missionId: scope })) {
            if (contractId !== undefined) throw new VafError('unknown-resource', 'Unknown contract')
            throw broadDenial
          }
        }
        let snapshot: VafSnapshot
        try {
          snapshot = await this.authorizeOperationLocked(context, principal.id, [{
            action: 'observe', resource, missionId: scope,
          }], runtime => runtime.observe(principal.id, resource, scope as MissionId | undefined))
        } catch (error) {
          if (contractId !== undefined && isAuthorizationDenial(error)) throw new VafError('unknown-resource', 'Unknown contract')
          throw error
        }
        const missions = Object.fromEntries(Object.entries(snapshot.missions).filter(([id]) => scope === undefined || id === scope))
        const contracts = Object.fromEntries(Object.entries(snapshot.contracts).filter(([, candidate]) => (
          (scope === undefined || candidate.missionId === scope) && (contractId === undefined || candidate.id === contractId)
        )))
        const allowedContracts = new Set<string>(Object.values(contracts).map(candidate => candidate.id))
        const allowedHashes = new Set<string>(Object.values(snapshot.provenance).flatMap(edges => edges.filter(edge => allowedContracts.has(edge.contractId)).map(edge => edge.artifactHash)))
        const artifacts = Object.fromEntries(Object.entries(snapshot.artifacts).filter(([hash]) => allowedHashes.has(hash)))
        const budget = Object.fromEntries(Object.entries(snapshot.budget).filter(([, reservation]) => (
          (scope === undefined || reservation.missionId === scope) && (contractId === undefined || reservation.contractId === contractId)
        )))
        return { missions, contracts, artifacts, budget }
      })
    })
  }

  beforeTool(agent: Agent, toolStep?: unknown): Promise<void> {
    return this.run(async () => {
      const context = await this.ensureContext(this.rootSession(agent))
      this.requireLive(agent)
      await this.exclusive(context, async () => {
        await this.catchUp(context)
        await context.adapter.beforeTool(agent, toolStep)
      })
    })
  }

  runtime(session: Session): VafRuntime {
    this.assertActive()
    return this.requireContext(session).runtime
  }

  adapter(session: Session): VafDshAdapter {
    this.assertActive()
    return this.requireContext(session).adapter
  }

  /** Sole client snapshot contract; ordinary Session projections intentionally omit VAF. */
  snapshot(session: Session): VafSnapshot
  snapshot(sessionId: string, signal: AbortSignal): VafSnapshot
  @Remote({ resources: { 'vaf-observation': (session: Session | string) => 'vaf-observation:' + (typeof session === 'string' ? session : session.id) } })
  snapshot(sessionOrId: Session | string, signal?: AbortSignal): VafSnapshot {
    this.assertActive()
    if (typeof sessionOrId === 'string') {
      sessionIdSchema.parse(sessionOrId)
      signal?.throwIfAborted()
      const session = this.ctx.sessions.get(SessionId(sessionOrId))
      if (session === undefined) throw new VafError('unknown-resource', 'Session is not available')
      this.assertRemoteOwner(session)
      return this.requireContext(session).runtime.snapshot()
    }
    return this.requireContext(sessionOrId).runtime.snapshot()
  }

  events(session: Session, cursor: number): readonly VafEvent[]
  events(sessionId: string, cursor: number, signal: AbortSignal): readonly VafEvent[]
  @Remote({ resources: { 'vaf-observation': (session: Session | string) => 'vaf-observation:' + (typeof session === 'string' ? session : session.id) } })
  events(sessionOrId: Session | string, cursorOrSignal: number | AbortSignal, signal?: AbortSignal): readonly VafEvent[] {
    this.assertActive()
    if (typeof sessionOrId === 'string') {
      sessionIdSchema.parse(sessionOrId)
      const cursor = cursorSchema.parse(cursorOrSignal)
      signal?.throwIfAborted()
      const session = this.ctx.sessions.get(SessionId(sessionOrId))
      if (session === undefined) throw new VafError('unknown-resource', 'Session is not available')
      this.assertRemoteOwner(session)
      return this.requireContext(session).runtime.eventsSince(cursor)
    }
    return this.requireContext(sessionOrId).runtime.eventsSince(cursorSchema.parse(cursorOrSignal))
  }

  @Remote({ resources: { 'vaf-observation': (session: Session | string) => 'vaf-observation:' + (typeof session === 'string' ? session : session.id) } })
  async pause(sessionId: string, missionId: string, signal: AbortSignal): Promise<null> {
    return this.control(sessionId, missionId, signal, async (context, id) => {
      const mission = own(context.runtime.view().missions, id)
      const pauses = context.runtime.events().filter(event => event.actor === this.hostPrincipal && event.payload.type === 'mission.pause' && event.payload.missionId === id)
      const prior = pauses.at(-1)
      const pauseId = mission?.status === 'paused' && prior !== undefined
        ? prior.commandId
        : scopedId('vaf:pause:', [id, String(pauses.length + 1)])
      const command: Extract<VafCommand, { type: 'mission.pause' }> = {
        type: 'mission.pause', id: pauseId, at: this.commandAt(context, pauseId), missionId: id,
      }
      await this.authorizeOperationLocked(context, this.hostPrincipal, [{
        action: 'mission.pause', resource: id, missionId: id,
      }], runtime => runtime.commit(command, this.hostPrincipal))
    })
  }

  @Remote({ resources: { 'vaf-observation': (session: Session | string) => 'vaf-observation:' + (typeof session === 'string' ? session : session.id) } })
  async cancel(sessionId: string, missionId: string, signal: AbortSignal): Promise<null> {
    return this.control(sessionId, missionId, signal, async (context, id) => {
      const command: Extract<VafCommand, { type: 'mission.cancel' }> = {
        type: 'mission.cancel', id: commandId('vaf:cancel:' + id),
        at: this.commandAt(context, commandId('vaf:cancel:' + id)), missionId: id,
      }
      await this.authorizeOperationLocked(context, this.hostPrincipal, [{
        action: 'mission.cancel', resource: id, missionId: id,
      }], runtime => runtime.commit(command, this.hostPrincipal))
    })
  }

  @Remote({ resources: { 'vaf-observation': (session: Session | string) => 'vaf-observation:' + (typeof session === 'string' ? session : session.id) } })
  async createMission(sessionId: string, mission: unknown, signal: AbortSignal): Promise<VafEvent> {
    return this.run(async () => {
      sessionIdSchema.parse(sessionId)
      signal?.throwIfAborted()
      const session = this.ctx.sessions.get(SessionId(sessionId))
      if (session === undefined) throw new VafError('unknown-resource', 'Session is not available')
      this.assertRemoteOwner(session)
      const input = missionInputSchema.parse(mission)
      // Fresh-Session rejection must precede durable host bootstrap. The runtime
      // repeats these checks against authoritative state before admission.
      validateMissionInput(input)
      const id = missionIdSchema.parse(input.missionId) as MissionId
      const context = await this.ensureContext(session)
      return this.exclusive(context, async () => {
        const remoteId = commandId('vaf:remote-create:' + sessionId + ':' + createHash('sha256').update(JSON.stringify(input)).digest('hex'))
        const command: Extract<VafCommand, { type: 'mission.create' }> = {
          type: 'mission.create', id: remoteId, at: this.commandAt(context, remoteId),
          missionId: id, objective: input.objective, successCriteria: input.successCriteria,
          constraints: input.constraints, budget: input.budget, deadlineAt: input.deadlineAt,
          contracts: input.contracts.map(contract => ({
            id: contract.id as ContractId, description: contract.description,
            ...(contract.dependsOn === undefined ? {} : { dependsOn: contract.dependsOn.map(value => value as ContractId) }),
            budget: contract.budget, deadlineAt: contract.deadlineAt,
          })),
        }
        return this.authorizeOperationLocked(context, this.hostPrincipal, [{
          action: 'mission.create', resource: id, missionId: id,
        }], runtime => runtime.commit(command, this.hostPrincipal))
      })
    })
  }

  @Remote({ resources: { 'vaf-observation': (session: Session | string) => 'vaf-observation:' + (typeof session === 'string' ? session : session.id) } })
  async retry(sessionId: string, missionId: string, signal: AbortSignal): Promise<null> {
    return this.run(async () => {
      const context = this.remoteContext(sessionId, signal)
      return this.exclusive(context, async () => {
        await this.catchUp(context)
        const id = missionIdSchema.parse(missionId) as MissionId
        const mission = own(context.runtime.view().missions, id)
        if (mission === undefined) throw new VafError('unknown-resource', 'Unknown Mission')
        if (mission.status === 'cancelled' || mission.status === 'settled') throw new VafError('invalid-transition', 'Mission is terminal')
        const events = context.runtime.events()
        const commands: RetryCommand[] = []
        if (mission.status === 'paused' || mission.status === 'failed') {
          const cycle = events.filter(event => event.actor === this.hostPrincipal && event.payload.type === 'mission.resume' && event.payload.missionId === id).length + 1
          const resumeId = scopedId('vaf:resume:', [id, String(cycle)])
          commands.push({ type: 'mission.resume', id: resumeId, at: this.commandAt(context, resumeId), missionId: id })
        }
        for (const contract of Object.values(context.runtime.view().contracts).filter(contract => contract.missionId === id && contract.status === 'rejected')) {
          const cycle = events.filter(event => (
            event.actor === this.hostPrincipal && event.payload.type === 'contract.reopen'
            && event.payload.missionId === id && event.payload.contractId === contract.id
          )).length + 1
          const reopenId = scopedId('vaf:reopen:', [id, contract.id, String(cycle)])
          commands.push({ type: 'contract.reopen', id: reopenId, at: this.commandAt(context, reopenId), missionId: id, contractId: contract.id })
        }
        if (commands.length > 0) {
          const requests: CapabilityRequest[] = commands.map(command => (
            command.type === 'mission.resume'
              ? { action: 'mission.resume', resource: id, missionId: id }
              : { action: 'contract.reopen', resource: command.contractId, missionId: id, contractId: command.contractId }
          ))
          await this.authorizeOperationLocked(context, this.hostPrincipal, requests, async runtime => {
            for (const command of commands) await runtime.commit(command, this.hostPrincipal)
          })
        }
        return null
      })
    })
  }

  @Remote({ resources: { 'vaf-observation': (session: Session | string) => 'vaf-observation:' + (typeof session === 'string' ? session : session.id) } })
  async approve(sessionId: string, missionId: string, proposalId: string, signal: AbortSignal): Promise<VafEvent> {
    return this.run(async () => {
      const context = this.remoteContext(sessionId, signal)
      const id = missionIdSchema.parse(missionId) as MissionId
      const proposal = z.string().min(1).parse(proposalId)
      return this.exclusive(context, async () => {
        const approveId = scopedId('vaf:workflow:approve:', [id, proposal])
        const prior = context.runtime.journal.lookup(approveId) ?? context.runtime.events().find(event => (
          event.payload.type === 'workflow.approve' && event.payload.missionId === id
          && event.payload.payload.proposalId === proposal
        ))
        if (prior === undefined && !this.workflowViews(context).some(view => view.missionId === id && view.proposalId === proposal && view.status === 'pending')) {
          throw new VafError('invalid-transition', 'Only a pending workflow proposal can be approved')
        }
        const approvalCommandId = prior?.commandId ?? approveId
        const command: Extract<VafCommand, { type: 'workflow.approve' }> = {
          type: 'workflow.approve', id: approvalCommandId,
          at: prior?.at ?? this.commandAt(context, approvalCommandId),
          missionId: id, payload: { proposalId: proposal },
        }
        return this.authorizeOperationLocked(context, this.hostPrincipal, [{
          action: 'workflow.approve', resource: id, missionId: id,
        }], runtime => runtime.commit(command, this.hostPrincipal))
      })
    })
  }

  workflows(session: Session): readonly VafWorkflowView[]
  workflows(sessionId: string, signal: AbortSignal): readonly VafWorkflowView[]
  @Remote({ resources: { 'vaf-observation': (session: Session | string) => 'vaf-observation:' + (typeof session === 'string' ? session : session.id) } })
  workflows(sessionOrId: Session | string, signal?: AbortSignal): readonly VafWorkflowView[] {
    this.assertActive()
    if (typeof sessionOrId === 'string') return this.workflowViews(this.remoteContext(sessionOrId, signal ?? new AbortController().signal))
    return this.workflowViews(this.requireContext(sessionOrId))
  }

  dispose(): Promise<void> {
    if (this.disposal !== undefined) return this.disposal
    this.disposing = true
    const disposal = this.disposeExclusive().catch(error => {
      if (this.disposal === disposal && (
        this.contexts.size > 0 || this.domainReady !== undefined || this.unregister !== this.unregisterDisposed
        || this.sidebarDispose !== undefined
      )) this.disposal = undefined
      throw error
    })
    this.disposal = disposal
    return disposal
  }

  private async disposeExclusive(): Promise<void> {
    await Promise.allSettled([...this.active, ...this.attaching.values()])
    this.attaching.clear()
    const contexts = [...this.contexts.values()]
    const completed = new Set<SessionContext>()
    const failures = [...this.terminalAdapterFailures]
    await Promise.all(contexts.map(context => context.runtime.close()))
    const pending = contexts.filter(context => !this.terminalAdapterContexts.has(context))
    const results = await Promise.allSettled(pending.map(async context => {
      await context.runtime.duringClose(() => context.adapter.dispose())
      completed.add(context)
    }))
    for (const [index, result] of results.entries()) {
      if (result.status === 'rejected') {
        const context = pending[index]!
        // Only unsettled StepState can make adapter disposal retryable. Keep
        // other failures with their context so independent phases can retry.
        if (!context.adapter.hasRetainedSettlement) {
          this.terminalAdapterContexts.add(context)
          this.terminalAdapterFailures.push(result.reason)
        }
        failures.push(result.reason)
      }
    }

    const unregister = this.unregister
    this.unregister = this.unregisterDisposed
    try { await unregister() } catch (error) {
      this.unregister = unregister
      failures.push(error)
    }
    try {
      const dispose = this.sidebarDispose
      dispose?.()
      this.sidebarDispose = undefined
    } catch (error) {
      failures.push(error)
    }

    const domain = await this.domainReady?.catch(() => undefined)
    let persisted = domain === undefined
    if (domain !== undefined) {
      const results = await Promise.allSettled(contexts.map(context => domain.table('budgets').put(context.budgetKey, {
        serialized: context.runtime.serializeBudget(), hardStopped: context.runtime.budget.hardStopped,
      })))
      const persistenceFailures = results.filter(result => result.status === 'rejected')
      failures.push(...persistenceFailures.map(result => result.reason))
      persisted = persistenceFailures.length === 0
    }
    if (persisted) {
      for (const context of contexts) {
        if (completed.has(context) || !context.adapter.hasRetainedSettlement) {
          if (this.contexts.get(context.session) === context) this.contexts.delete(context.session)
        }
      }
      // Retained contexts still need the domain for settlement mirror persistence.
      if (this.contexts.size === 0 && domain !== undefined) {
        try {
          await domain.close()
          this.domainReady = undefined
        } catch (error) {
          failures.push(error)
        }
      }
    }
    if (failures.length > 0) throw new AggregateError(failures, 'VAF disposal failed')
  }

  private remoteContext(sessionId: string, signal: AbortSignal): SessionContext {
    sessionIdSchema.parse(sessionId)
    signal?.throwIfAborted()
    const session = this.ctx.sessions.get(SessionId(sessionId))
    if (session === undefined) throw new VafError('unknown-resource', 'Session is not available')
    this.assertRemoteOwner(session)
    return this.requireContext(session)
  }

  private workflowViews(context: SessionContext): readonly VafWorkflowView[] {
    const views = new Map<string, VafWorkflowView>()
    for (const event of context.runtime.events()) {
      const command = event.payload
      if (command.type !== 'workflow.propose' && command.type !== 'workflow.approve') continue
      const proposalId = command.payload.proposalId
      if (typeof proposalId !== 'string') continue
      const key = JSON.stringify([command.missionId, proposalId])
      views.set(key, {
        missionId: command.missionId, proposalId,
        status: command.type === 'workflow.approve' ? 'approved' : 'pending',
        payload: command.type === 'workflow.propose' ? command.payload : views.get(key)?.payload ?? { proposalId },
      })
    }
    return [...views.values()]
  }

  private control(sessionId: string, missionId: string, signal: AbortSignal, operation: (context: SessionContext, id: MissionId) => Promise<void>): Promise<null> {
    return this.run(async () => {
      sessionIdSchema.parse(sessionId)
      const id = missionIdSchema.parse(missionId) as MissionId
      signal?.throwIfAborted()
      const session = this.ctx.sessions.get(SessionId(sessionId))
      if (session === undefined) throw new VafError('unknown-resource', 'Session is not available')
      this.assertRemoteOwner(session)
      const context = this.requireContext(session)
      await this.exclusive(context, () => operation(context, id))
      return null
    })
  }

  private async ensureAgentContext(agent: Agent): Promise<{ context: SessionContext; principal: import('./protocol.ts').Principal }> {
    this.requireLive(agent)
    const context = await this.ensureContext(this.rootSession(agent))
    return this.exclusive(context, async () => {
      await this.catchUp(context)
      this.requireLive(agent)
      const principal = context.adapter.principalOf(agent)
      const registered = own(context.runtime.view().principals, principal.id)
      if (registered === undefined) {
        await context.runtime.commit({
          type: 'principal.register', id: commandId('vaf:register:' + principal.id), at: this.now(),
          principal,
        }, this.hostPrincipal)
      } else if (registered.kind !== principal.kind || registered.epoch !== principal.epoch) {
        throw new VafError('not-live-principal', 'Live Agent principal conflicts with its registered identity')
      } else if (registered.displayName !== principal.displayName) {
        await context.runtime.commit({
          type: 'principal.register', id: commandId('vaf:refresh:' + principal.id + ':' + principal.displayName), at: this.now(),
          principal,
        }, this.hostPrincipal)
      }
      return { context, principal }
    })
  }

  private capability(context: SessionContext, principal: PrincipalId, request: CapabilityRequest): Capability {
    const registered = own(context.runtime.view().principals, principal)
    if (registered === undefined) throw new VafError('not-live-principal', 'Capability target is not registered')
    const caveats = [
      ...(request.missionId === undefined ? [] : ['mission:' + request.missionId]),
      ...(request.contractId === undefined ? [] : ['contract:' + request.contractId]),
    ]
    return {
      id: scopedId('vaf:tool-cap:', [principal, request.action, request.resource, ...caveats]),
      issuer: this.hostPrincipal, principal, action: request.action, resource: request.resource,
      labels: { confidentiality: 0, integrity: 100 }, expiresAt: Number.MAX_SAFE_INTEGER, epoch: registered.epoch,
      caveats,
    }
  }

  private grantCommand(context: SessionContext, capability: Capability): Extract<VafCommand, { type: 'capability.issue' }> {
    const id = commandId('vaf:tool-grant:' + capability.id)
    return { type: 'capability.issue', id, at: this.commandAt(context, id), capability }
  }

  private toolCapabilities(context: SessionContext, principal: PrincipalId, requests: readonly CapabilityRequest[]) {
    const entries = [...new Map(requests.map(request => {
      const capability = this.capability(context, principal, request)
      return [capability.id, { request, capability }] as const
    })).values()]
    const existing = entries.map(({ capability }) => own(context.runtime.view().capabilities, capability.id))
    for (const [index, { capability }] of entries.entries()) {
      const prior = existing[index]
      if (prior !== undefined && canonicalJson(prior) !== canonicalJson(capability)) {
        throw new VafError('idempotency-conflict', 'VAF tool capability identity conflicts')
      }
    }
    return { entries, existing }
  }

  /** Decide structural authorization without reading operation-specific state or persisting grants. */
  private async preauthorizeLocked(context: SessionContext, principal: PrincipalId, requests: readonly CapabilityRequest[]): Promise<void> {
    await this.catchUp(context)
    const { entries, existing } = this.toolCapabilities(context, principal, requests)
    const snapshot = context.runtime.view()
    for (const [index, { request, capability }] of entries.entries()) {
      const capabilities = { ...snapshot.capabilities }
      if (existing[index] === undefined) capabilities[capability.id] = capability
      // Evaluate each request in isolation so a synthetic broader grant cannot
      // mask a revoked or conflicting narrower grant.
      const policy = new Policy({ ...snapshot, capabilities }, this.now())
      // The schema-valid lattice top makes canFlow structural: every permitted
      // source label flows to it, so effective labels remain a later decision.
      const receipt = policy.decide({
        commandId: commandId('vaf:preauthorize:' + capability.id),
        principal, action: request.action, resource: request.resource,
        labels: { confidentiality: Number.MAX_SAFE_INTEGER, integrity: 0 },
        ...(request.missionId === undefined ? {} : { missionId: request.missionId }),
        ...(request.contractId === undefined ? {} : { contractId: request.contractId }),
        ...(request.artifactHash === undefined ? {} : { artifactHash: request.artifactHash }),
      })
      if (!receipt.allowed) {
        throw new VafError(receipt.reasonCode ?? 'capability-missing', 'VAF operation denied by policy', {
          action: request.action, resource: request.resource, principal,
        })
      }
    }
  }

  private hasExistingAuthorization(context: SessionContext, principal: PrincipalId, request: CapabilityRequest): boolean {
    const receipt = new Policy(context.runtime.view(), this.now()).decide({
      commandId: commandId('vaf:existing-authorization:' + request.action + ':' + request.resource),
      principal, action: request.action, resource: request.resource,
      labels: { confidentiality: Number.MAX_SAFE_INTEGER, integrity: 0 },
      ...(request.missionId === undefined ? {} : { missionId: request.missionId }),
      ...(request.contractId === undefined ? {} : { contractId: request.contractId }),
      ...(request.artifactHash === undefined ? {} : { artifactHash: request.artifactHash }),
    })
    return receipt.allowed
  }

  /**
   * Translate the operation into ordered commands on isolated state, then admit
   * its grants and business commands in one durable batch. Existing grants are
   * included so exact retries re-drive committed-unknown mirror delivery.
   */
  private authorizeOperation<T>(
    context: SessionContext,
    principal: PrincipalId,
    requests: readonly CapabilityRequest[],
    operation: (runtime: VafRuntime) => T | Promise<T>,
  ): Promise<T> {
    return this.exclusive(context, () => this.authorizeOperationLocked(context, principal, requests, operation))
  }

  private async authorizeOperationLocked<T>(
    context: SessionContext,
    principal: PrincipalId,
    requests: readonly CapabilityRequest[],
    operation: (runtime: VafRuntime) => T | Promise<T>,
  ): Promise<T> {
    await this.catchUp(context)
    const { entries, existing } = this.toolCapabilities(context, principal, requests)
    const capabilities = entries.map(({ capability }) => capability)

    const eventCount = context.runtime.events().length
    const preview = new VafRuntime(
      new InMemoryJournal(context.runtime.events()),
      previewArtifacts(context.runtime.artifacts),
      {
        now: () => this.now(), priceBook: this.priceBook, hardStopped: context.runtime.budget.hardStopped,
        budgetSerialized: previewBudgetSerialized(context.runtime.serializeBudget()),
      },
    )
    const previewCommands: CommandId[] = []
    const stopPreviewCommits = preview.onCommit(event => { previewCommands.push(event.commandId) })
    for (const [index, capability] of capabilities.entries()) {
      if (existing[index] === undefined) await preview.commit(this.grantCommand(context, capability), this.hostPrincipal)
    }
    await operation(preview)
    stopPreviewCommits()
    const business = preview.events().slice(eventCount).filter(event => event.payload.type !== 'capability.issue')
    const requestedBatch: VafBatchRequest[] = [
      ...capabilities.map(capability => ({ command: this.grantCommand(context, capability), actor: this.hostPrincipal })),
      ...business.map(event => ({ command: event.payload, actor: event.actor })),
    ]
    const uncertainBatch = context.runtime.uncertainBatchFor(previewCommands)
    const batch = uncertainBatch !== undefined && requestedBatch.every(request => uncertainBatch.some(candidate => (
      candidate.actor === request.actor && canonicalJson(candidate.command) === canonicalJson(request.command)
    ))) ? uncertainBatch : requestedBatch
    if (batch.length > 0) await context.runtime.admitBatch(batch)
    try {
      return await operation(context.runtime)
    } catch (error) {
      if (error instanceof VafError && error.code === 'committed-unknown') throw error
      throw new VafError('committed-unknown', 'VAF batch committed but operation replay failed', {
        cause: error instanceof Error ? error.message : String(error),
      })
    }
  }

  private catchUp(context: SessionContext): Promise<void> {
    return context.adapter.attachRoot(context.root)
  }

  private isExactRetry(context: SessionContext, command: VafCommand, actor: PrincipalId): boolean {
    const committed = context.runtime.journal.lookup(command.id)
    if (committed !== undefined) return committed.actor === actor && canonicalJson(committed.payload) === canonicalJson(command)
    const uncertain = context.runtime.uncertainBatchFor([command.id])?.find(request => request.command.id === command.id)
    return uncertain !== undefined && uncertain.actor === actor && canonicalJson(uncertain.command) === canonicalJson(command)
  }

  private commandAt(context: SessionContext, id: CommandId): number {
    const committed = context.runtime.journal.lookup(id)
    if (committed !== undefined) return committed.at
    return uncertainCommandAt(context.runtime.serializeBudget(), id) ?? this.now()
  }

  private exclusive<T>(context: SessionContext, operation: () => Promise<T>): Promise<T> {
    const run = context.tail.then(operation, operation)
    context.tail = run.then(() => undefined, () => undefined)
    return run
  }

  private ensureContext(session: Session): Promise<SessionContext> {
    this.assertActive()
    this.assertRootSession(session)
    const existing = this.contexts.get(session)
    if (existing !== undefined) return Promise.resolve(existing)
    const pending = this.attaching.get(session)
    if (pending !== undefined) return pending
    const ready = this.createContext(session)
    this.attaching.set(session, ready)
    void ready.then(
      () => { if (this.attaching.get(session) === ready) this.attaching.delete(session) },
      () => { if (this.attaching.get(session) === ready) this.attaching.delete(session) },
    )
    return ready
  }

  private async createContext(session: Session): Promise<SessionContext> {
    const root = this.ctx.agents.get(SessionId(session.id))
    if (root === undefined) throw new VafError('not-live-principal', 'Root Agent is not live')
    this.requireLive(root)
    const key = createHash('sha256').update(session.id).digest('hex')
    const directory = join(this.dataDir, key)
    const journal = new FileJournal(join(directory, 'journal.jsonl'))
    const registeredHost = own(journal.view().principals, this.hostPrincipal)
    if (registeredHost !== undefined && registeredHost.kind !== 'service') {
      throw new VafError('invalid-request', 'VAF host principal must be a service')
    }
    const domain = await this.ensureDomain()
    const stored = domain.table('budgets').get(key)
    const artifacts = new FileArtifactStore(join(directory, 'artifacts'))
    const budgetSerialized = stored?.serialized ?? this.initialBudgetSerialized
    // The journal is authoritative for every visible reservation. The domain also
    // retains detached uncertain commands and the non-journal hard-stop latch.
    const hardStopped = stored?.hardStopped ?? this.initialHardStopped ?? false
    const persistBudget = (snapshot: { serialized: string; hardStopped: boolean }) => domain.table('budgets').put(key, snapshot)
    const runtime = new VafRuntime(journal, artifacts, {
      now: () => this.now(), priceBook: this.priceBook, budgetSerialized, hardStopped, persistBudget,
    })
    const adapter = new VafDshAdapter(this.ctx, runtime, {
      root, hostPrincipal: this.hostPrincipal, now: () => this.now(), priceBook: this.priceBook,
      onEvent: async () => {
        await persistBudget({ serialized: runtime.serializeBudget(), hardStopped: runtime.budget.hardStopped })
      },
    })
    const context: SessionContext = { session, root, runtime, adapter, budgetKey: key, tail: Promise.resolve() }
    try {
      // Rebuild lagging visible journal accounting before mirroring. A current
      // ledger keeps its deterministic serialized form; detached uncertainty
      // cannot be replayed away and stays authoritative until exact batch retry.
      const recovered = budgetRecoveryState(runtime.serializeBudget())
      const journalBudget = BudgetStore.fromSnapshot(journal.snapshot(), { hardStopped })
      if (!recovered.uncertain && recovered.accounting !== budgetRecoveryState(journalBudget.serialize()).accounting) {
        await runtime.replayBudget({ hardStopped })
      }
      // Validate and replay the persisted Session prefix before bootstrapping
      // authority; a mirror mismatch must not leave a new journal write behind.
      await adapter.attachRoot(root)
      if (registeredHost === undefined) {
        await journal.append({
          type: 'principal.register', id: commandId('vaf:host-register'), at: 0,
          principal: { id: this.hostPrincipal, kind: 'service', displayName: 'VAF Host', epoch: 0 },
        }, this.hostPrincipal)
        // attachRoot is idempotent and delivers from the validated prefix, so
        // the bootstrap event is mirrored before callers can submit writes.
        await adapter.attachRoot(root)
      }
      this.contexts.set(session, context)
      return context
    } catch (error) {
      const cleanup = await Promise.allSettled([adapter.dispose()])
      const failure = cleanup.find(result => result.status === 'rejected')
      // Legacy plaintext is a migration boundary, not a recoverable mirror gap.
      // Keep its stable journal-corrupt contract even though teardown also reports
      // the deliberately unmirrored committed events.
      if (error instanceof VafError && error.code === 'journal-corrupt' && error.details?.reason === 'legacy-plaintext') throw error
      if (failure !== undefined) throw new AggregateError([error, failure.reason], 'VAF context assembly and cleanup failed')
      throw error
    }
  }

  private ensureDomain(): Promise<Domain<typeof vafBudgetDomain>> {
    this.domainReady ??= this.ctx.storageDomain.open(vafBudgetDomain).catch(error => { this.domainReady = undefined; throw error })
    return this.domainReady
  }

  private requireContext(session: Session): SessionContext {
    this.assertActive()
    this.assertRootSession(session)
    const context = this.contexts.get(session)
    if (context === undefined) throw new VafError('unknown-resource', 'Session is not attached to VAF')
    return context
  }

  private rootSession(agent: Agent): Session {
    const subagents = this.ctx.get('subagents')
    return subagents === undefined ? agent.session : subagents.rootOf(agent).session
  }

  private requireLive(agent: Agent): void {
    if (this.ctx.agents.get(agent.id) !== agent) throw new VafError('not-live-principal', 'Agent is not the exact live host Agent')
  }

  private assertRootSession(session: Session): void {
    if (session.header.origin === 'subagent') throw new VafError('invalid-request', 'VAF requires a root Session')
  }

  private assertRemoteOwner(session: Session): void {
    const invocation = this.ctx.invocation
    if (invocation !== undefined && invocation.peer.principal.kind !== 'owner') throw new VafError('unknown-resource', 'Session is not available')
    this.assertRootSession(session)
  }

  private assertActive(): void {
    if (this.disposing) throw new VafError('invalid-request', 'VAF service is disposed')
  }

  private run<T>(operation: () => Promise<T>): Promise<T> {
    this.assertActive()
    const pending = Promise.resolve().then(operation).finally(() => { this.active.delete(pending) })
    this.active.add(pending)
    return pending
  }
}

/** Cordis plugin entry; the named service remains available to host callers. */
export class VafPlugin extends VafService {}
export default VafPlugin
