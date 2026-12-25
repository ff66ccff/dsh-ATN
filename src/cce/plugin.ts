/**
 * CCE Cordis service and read-only Typert observation endpoints.
 *
 * @module dsh-atn/cce/plugin
 */

import { isDeepStrictEqual } from 'node:util'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId, type Session } from '@deepseek-ai/dsh-session'
import {
  bindTypertRemote,
  Remote,
  type InvocationDescriptor,
  type TypertDisposer,
  type TypertResource,
} from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import { CceDshAdapter } from './dsh-adapter.ts'
import { cceEvidenceDomain, StorageDomainEvidenceStore, type CceEvidenceDomain, type EvidenceStore } from './evidence.ts'
import { InMemoryJournal, cloneSnapshot, type Journal } from './journal.ts'
import {
  CceError,
  commandId,
  eventSchema,
  principalId,
  snapshotSchema,
  type Action,
  type Capability,
  type CceCommand,
  type CceEvent,
  type CceSnapshot,
  type Mission,
  type Principal,
  type PrincipalId,
} from './protocol.ts'
import { evaluatePolicy } from './policy.ts'
import { CceRuntime, type Admission, type BootstrapCommand } from './runtime.ts'

declare module '@deepseek-ai/cordis' {
  interface Context { cce: CceService }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertResourceMap {
    /** Owner-only observation of one root Session's CCE projection. */
    'cce-observation': TypertResource<string>
  }
}

export interface CceServiceOptions {
  readonly now?: () => number
}

export type CceModelStatus = Pick<CceSnapshot, 'missions' | 'contracts' | 'budget'>

type SettleCommand = Extract<CceCommand, { type: 'budget.settle' }>

interface SessionContext {
  readonly session: Session
  readonly journal: Journal
  readonly evidence: EvidenceStore
  readonly runtime: CceRuntime
  readonly adapter: CceDshAdapter
  snapshot: CceSnapshot
  events: readonly CceEvent[]
}

const sessionIdSchema = z.string().min(1).max(4096)
const cursorSchema = z.number().int().nonnegative()
const eventsSchema = z.array(eventSchema)

const hostPrincipal: Principal = {
  id: principalId('host'),
  kind: 'service',
  displayName: 'CCE Host',
  epoch: 0,
}
const baselineLabels = { confidentiality: 0, integrity: 100 }
const baselineActions = new Set<Action>([
  'mission.create',
  'contract.claim',
  'contract.submit',
  'artifact.publish',
  'artifact.read',
  'budget.reserve',
])

const snapshotDescriptor: InvocationDescriptor = {
  id: 'dsh-atn-cce#cce/snapshot',
  service: 'cce',
  namespace: 'cce',
  method: 'snapshot',
  invocation: { kind: 'direct' },
  parameters: [{
    name: 'sessionId',
    wire: 'sessionId',
    source: 'json',
    codec: {
      mode: 'strict',
      typeSymbol: 'dsh-atn-cce#CceSessionId',
      create: () => sessionIdSchema,
    },
  }],
  cancellation: { parameter: 'signal' },
  result: {
    mode: 'strict',
    typeSymbol: 'dsh-atn-cce#CceSnapshot',
    create: () => snapshotSchema,
    decode: value => snapshotSchema.parse(value),
  },
}

const eventsDescriptor: InvocationDescriptor = {
  id: 'dsh-atn-cce#cce/events',
  service: 'cce',
  namespace: 'cce',
  method: 'events',
  invocation: { kind: 'direct' },
  parameters: [
    {
      name: 'sessionId',
      wire: 'sessionId',
      source: 'json',
      codec: {
        mode: 'strict',
        typeSymbol: 'dsh-atn-cce#CceSessionId',
        create: () => sessionIdSchema,
      },
    },
    {
      name: 'cursor',
      wire: 'cursor',
      source: 'json',
      codec: {
        mode: 'strict',
        typeSymbol: 'dsh-atn-cce#CceCursor',
        create: () => cursorSchema,
      },
    },
  ],
  cancellation: { parameter: 'signal' },
  result: {
    mode: 'strict',
    typeSymbol: 'dsh-atn-cce#CceEvents',
    create: () => eventsSchema,
    decode: value => eventsSchema.parse(value),
  },
}

function invalidRequest(message: string): never {
  throw new CceError('invalid-request', message)
}

function unknownResource(): never {
  throw new CceError('unknown-resource', 'Session is not available')
}

function commandResource(command: CceCommand): string {
  switch (command.type) {
    case 'mission.create':
      return command.missionId
    case 'contract.claim':
    case 'contract.submit':
      return command.contractId
    case 'artifact.publish':
      return command.artifactHash
    case 'budget.reserve':
      return command.contractId ?? command.missionId
    default:
      return command.id
  }
}

/** Host assembly for per-root-Session CCE runtimes and owner-only Remote APIs. */
export class CceService extends Service {
  static inject = ['agents', 'sessions', 'sessionProjections', 'storageDomain', 'typert']

  readonly typertRemote = bindTypertRemote(this, 'cce')

  private readonly now: () => number
  private readonly contexts = new Map<Session, SessionContext>()
  private readonly attaching = new Map<Session, Promise<SessionContext>>()
  private readonly sessionTails = new WeakMap<Session, Promise<void>>()
  private evidenceDomainReady: Promise<CceEvidenceDomain> | undefined
  private readonly unregister: TypertDisposer
  private readonly active = new Set<Promise<unknown>>()
  private disposal: Promise<void> | undefined

  constructor(ctx: Context, options: CceServiceOptions = {}) {
    super(ctx, 'cce')
    this.now = options.now ?? Date.now
    this.unregister = ctx.typert.register({
      package: 'dsh-atn-cce',
      face: 'host',
      schemas: [],
      model: { services: [], events: [], objects: [] },
      invocations: [snapshotDescriptor, eventsDescriptor],
    })
    ctx.effect(() => () => this.dispose(), 'cce')
  }

  /** Attach one root Session, restoring its journal or validating its continuous prefix. */
  attach(session: Session): Promise<void> {
    return this.run(async () => {
      const context = await this.ensureContext(session)
      await context.adapter.attachSession(session)
      this.syncContext(context)
    }, session)
  }

  /** Return whether this service currently owns an attached context for the root Session. */
  hasContext(session: Session): boolean {
    return this.contexts.has(session)
  }

  /** Return the isolated runtime for one attached root Session. */
  runtime(session: Session): CceRuntime {
    this.assertActive()
    return this.requireContext(session).runtime
  }

  /** Return the isolated DSH adapter for one attached root Session. */
  adapter(session: Session): CceDshAdapter {
    this.assertActive()
    return this.requireContext(session).adapter
  }

  /** Return the first non-terminal Mission in one attached root Session. */
  activeMission(session: Session): Mission | undefined {
    const context = this.contexts.get(session)
    if (context === undefined) return undefined
    return Object.values(context.runtime.snapshot().missions).find(mission =>
      mission.status === 'draft' || mission.status === 'open' || mission.status === 'executing' || mission.status === 'verifying')
  }

  /** Register the exact live Agent; baseline exact capabilities are issued on command arrival. */
  ensureAgent(agent: Agent): Promise<Principal> {
    this.requireLiveAgent(agent)
    const session = this.rootSession(agent)
    return this.run(async () => (await this.ensureAgentContext(agent)).principal, session)
  }

  /** Return only the Mission/Contract/Budget summary after explicit observe authorization. */
  modelStatus(agent: Agent): Promise<CceModelStatus> {
    this.requireLiveAgent(agent)
    const session = this.rootSession(agent)
    return this.run(async () => {
      const now = this.now()
      if (!Number.isInteger(now) || now < 0) invalidRequest('Invalid host time')
      const { context, principal } = await this.ensureAgentContext(agent)
      const resource = `session:${context.session.id}`
      const capabilityEventId = await this.ensureBaselineCapability(context, principal, 'observe', resource)
      if (capabilityEventId === undefined) this.syncContext(context)
      else this.syncCommittedContext(context, capabilityEventId)
      const snapshot = context.runtime.view()
      const receipt = evaluatePolicy(snapshot, {
        commandId: commandId(`cce:observe:${principal.id}:${resource}`),
        principal: principal.id,
        action: 'observe',
        resource,
        labels: { confidentiality: 0, integrity: 0 },
      }, now)
      if (!receipt.allowed) throw new CceError(receipt.reasonCode ?? 'invalid-request', 'Model status denied by policy')
      const copy = cloneSnapshot(snapshot)
      return { missions: copy.missions, contracts: copy.contracts, budget: copy.budget }
    }, session)
  }

  /** Read an attached Session directly, or resolve a live Session id for Typert. */
  snapshot(session: Session): CceSnapshot
  snapshot(sessionId: string, signal: AbortSignal): CceSnapshot
  @Remote({ resources: { 'cce-observation': (session: Session | string) => `cce-observation:${typeof session === 'string' ? session : session.id}` } })
  snapshot(sessionOrId: Session | string, signal?: AbortSignal): CceSnapshot {
    this.assertActive()
    if (typeof sessionOrId === 'string') {
      sessionIdSchema.parse(sessionOrId)
      signal?.throwIfAborted()
      const session = this.ctx.sessions.get(SessionId(sessionOrId))
      if (session === undefined) unknownResource()
      return this.snapshotRemote(session, signal)
    }
    const context = this.requireContext(sessionOrId)
    return cloneSnapshot(context.snapshot)
  }

  /** Read mirrored CCE events after a zero-based event cursor. */
  events(session: Session, cursor: number): readonly CceEvent[]
  events(sessionId: string, cursor: number, signal: AbortSignal): readonly CceEvent[]
  @Remote({ resources: { 'cce-observation': (session: Session | string) => `cce-observation:${typeof session === 'string' ? session : session.id}` } })
  events(sessionOrId: Session | string, cursorOrSignal: number | AbortSignal, signal?: AbortSignal): readonly CceEvent[] {
    this.assertActive()
    if (typeof sessionOrId === 'string') {
      sessionIdSchema.parse(sessionOrId)
      const cursor = cursorSchema.parse(cursorOrSignal)
      signal?.throwIfAborted()
      const session = this.ctx.sessions.get(SessionId(sessionOrId))
      if (session === undefined) unknownResource()
      return this.eventsRemote(session, cursor, signal)
    }
    const cursor = cursorSchema.parse(cursorOrSignal)
    const context = this.requireContext(sessionOrId)
    return context.events.slice(cursor)
  }

  /** Admit a command using the exact live Agent's host-derived principal. */
  admit(agent: Agent, command: CceCommand): Promise<Admission> {
    this.requireLiveAgent(agent)
    const session = this.rootSession(agent)
    return this.run(async () => {
      const context = await this.ensureContext(session)
      const principal = context.adapter.principalOf(agent)
      const grants = baselineActions.has(command.type)
        ? [{ action: command.type, resource: commandResource(command) }]
        : []
      const admission = await context.adapter.admitFromAgent(
        agent,
        command,
        this.bootstrapCommands(principal, grants),
      )
      this.syncCommittedContext(context, admission.event.id)
      return admission
    }, session)
  }

  /** Publish bytes after preflighting exact publish/read capabilities and labels. */
  publishArtifact(
    agent: Agent,
    command: Extract<CceCommand, { type: 'artifact.publish' }>,
    bytes: Uint8Array,
  ): Promise<Admission> {
    this.requireLiveAgent(agent)
    const session = this.rootSession(agent)
    return this.run(async () => {
      const context = await this.ensureContext(session)
      const principal = context.adapter.principalOf(agent)
      const grants = [
        { action: 'artifact.publish' as const, resource: command.artifactHash },
        ...(command.inputs ?? []).map(input => ({ action: 'artifact.read' as const, resource: input })),
      ]
      const admission = await context.adapter.publishArtifactFromAgent(
        agent,
        command,
        bytes,
        this.bootstrapCommands(principal, grants),
      )
      this.syncCommittedContext(context, admission.event.id)
      return admission
    }, session)
  }

  /** Settle provider usage under an explicitly registered host principal. */
  settle(agent: Agent, command: SettleCommand, actor: PrincipalId): Promise<Admission> {
    this.requireLiveAgent(agent)
    const session = this.rootSession(agent)
    return this.run(async () => {
      const context = await this.ensureContext(session)
      const actorPrincipal = context.runtime.snapshot().principals[actor]
        ?? (actor === hostPrincipal.id ? hostPrincipal : undefined)
      if (actorPrincipal === undefined) {
        throw new CceError('not-live-principal', 'Settlement actor is not registered in this Session')
      }
      if (actorPrincipal.kind !== 'human' && actorPrincipal.kind !== 'service') {
        invalidRequest('Settlement actor must be a live human or service principal')
      }
      const principal = context.adapter.principalOf(agent)
      const admission = await context.adapter.settleFromAgent(
        agent,
        command,
        actor,
        this.bootstrapCommands(principal, [{
          action: 'budget.settle', resource: command.reservationId, principal: actorPrincipal,
        }]),
      )
      this.syncCommittedContext(context, admission.event.id)
      return admission
    }, session)
  }

  private bootstrapCommands(
    principal: Principal,
    grants: readonly { readonly action: Action; readonly resource: string; readonly principal?: Principal }[],
  ): readonly BootstrapCommand[] {
    const commands: BootstrapCommand[] = [
      {
        command: {
          type: 'principal.register',
          id: commandId('cce:host:register'),
          at: 0,
          principal: hostPrincipal,
        },
        actor: hostPrincipal.id,
      },
      {
        command: {
          type: 'principal.register',
          id: commandId(`cce:agent:register:${principal.id}`),
          at: 0,
          principal,
        },
        actor: hostPrincipal.id,
      },
    ]
    const added = new Set<string>()
    for (const grant of grants) {
      const target = grant.principal ?? principal
      const capability = this.baselineCapability(target, grant.action, grant.resource)
      if (added.has(capability.id)) continue
      added.add(capability.id)
      commands.push({
        command: {
          type: 'capability.issue',
          id: commandId(`cce:baseline:${target.id}:${grant.action}:${grant.resource}`),
          at: 0,
          capability,
        },
        actor: hostPrincipal.id,
      })
    }
    return commands
  }

  private baselineCapability(principal: Principal, action: Action, resource: string): Capability {
    return {
      id: `baseline:${principal.id}:${action}:${resource}`,
      issuer: hostPrincipal.id,
      principal: principal.id,
      action,
      resource,
      labels: baselineLabels,
      expiresAt: Number.MAX_SAFE_INTEGER,
      epoch: principal.epoch,
      caveats: [],
    }
  }

  private async ensureAgentContext(agent: Agent): Promise<{ readonly context: SessionContext; readonly principal: Principal }> {
    this.requireLiveAgent(agent)
    const session = this.rootSession(agent)
    const context = await this.ensureContext(session)
    this.requireLiveAgent(agent)
    const principal = context.adapter.principalOf(agent)
    const registered = context.runtime.snapshot().principals[principal.id]
    if (registered !== undefined && !isDeepStrictEqual(registered, principal)) {
      invalidRequest('Live Agent principal conflicts with its registered Session principal')
    }
    let committedEventId = await this.ensureHost(context)

    if (registered === undefined) {
      const admission = await context.runtime.registerPrincipal({
        type: 'principal.register',
        id: commandId(`cce:agent:register:${principal.id}`),
        at: 0,
        principal,
      }, hostPrincipal.id)
      committedEventId = admission.event.id
    }

    if (committedEventId === undefined) this.syncContext(context)
    else this.syncCommittedContext(context, committedEventId)
    return { context, principal }
  }

  private async ensureBaselineCapability(
    context: SessionContext,
    principal: Principal,
    action: Action,
    resource: string,
  ): Promise<string | undefined> {
    const capability: Capability = {
      id: `baseline:${principal.id}:${action}:${resource}`,
      issuer: hostPrincipal.id,
      principal: principal.id,
      action,
      resource,
      labels: baselineLabels,
      expiresAt: Number.MAX_SAFE_INTEGER,
      epoch: principal.epoch,
      caveats: [],
    }
    const existing = context.runtime.snapshot().capabilities[capability.id]
    if (existing !== undefined) {
      if (!isDeepStrictEqual(existing, capability)) {
        invalidRequest('Baseline capability conflicts with its registered Session capability')
      }
      return undefined
    }
    const admission = await context.runtime.admit({
      type: 'capability.issue',
      id: commandId(`cce:baseline:${principal.id}:${action}:${resource}`),
      at: 0,
      capability,
    }, hostPrincipal.id)
    return admission.event.id
  }

  private syncContext(context: SessionContext): void {
    context.snapshot = context.adapter.snapshot(context.session)
    context.events = context.adapter.events(context.session, 0)
  }

  private syncCommittedContext(context: SessionContext, eventId: string): void {
    try {
      this.syncContext(context)
    } catch (error) {
      throw new CceError('committed-unknown', 'CCE command committed but its Session projection could not be refreshed', {
        eventId,
        reason: error instanceof Error ? error.message : String(error),
      })
    }
  }

  private async ensureHost(context: SessionContext): Promise<string | undefined> {
    const registered = context.runtime.snapshot().principals[hostPrincipal.id]
    if (registered === undefined) {
      const event = await context.journal.append({
        type: 'principal.register',
        id: commandId('cce:host:register'),
        at: 0,
        principal: hostPrincipal,
      }, hostPrincipal.id)
      return event.id
    }
    if ((registered.kind !== 'human' && registered.kind !== 'service') || registered.epoch !== hostPrincipal.epoch) {
      invalidRequest('CCE host principal is not valid for this Session')
    }
    return undefined
  }

  private ensureEvidenceDomain(): Promise<CceEvidenceDomain> {
    this.evidenceDomainReady ??= this.ctx.storageDomain.open(cceEvidenceDomain).catch(error => {
      this.evidenceDomainReady = undefined
      throw error
    })
    return this.evidenceDomainReady
  }

  private ensureContext(session: Session): Promise<SessionContext> {
    this.assertRootSession(session)
    const existing = this.contexts.get(session)
    if (existing !== undefined) return Promise.resolve(existing)
    const pending = this.attaching.get(session)
    if (pending !== undefined) return pending

    const ready = (async () => {
      let adapter: CceDshAdapter | undefined
      try {
        const domain = await this.ensureEvidenceDomain()
        const journal = new InMemoryJournal()
        const evidence = new StorageDomainEvidenceStore(domain, session.id)
        const runtime = new CceRuntime(journal, evidence, { now: this.now })
        adapter = new CceDshAdapter(this.ctx, runtime)
        await adapter.attachSession(session)
        const snapshot = adapter.snapshot(session)
        const events = adapter.events(session, 0)
        await evidence.recover(snapshot)
        const context: SessionContext = { session, journal, evidence, runtime, adapter, snapshot, events }
        this.contexts.set(session, context)
        return context
      } catch (error) {
        await adapter?.dispose()
        throw error
      }
    })()
    this.attaching.set(session, ready)
    void ready.then(
      () => { if (this.attaching.get(session) === ready) this.attaching.delete(session) },
      () => { if (this.attaching.get(session) === ready) this.attaching.delete(session) },
    )
    return ready
  }

  private requireContext(session: Session): SessionContext {
    this.assertRootSession(session)
    const context = this.contexts.get(session)
    if (context === undefined) unknownResource()
    return context
  }

  private snapshotRemote(session: Session, signal?: AbortSignal): CceSnapshot {
    signal?.throwIfAborted()
    this.assertRemoteOwner(session)
    const context = this.contexts.get(session)
    if (session.header.origin === 'subagent' || context === undefined) unknownResource()
    const projected = this.ctx.sessionProjections.snapshot(session, ['cce']).values.cce
    if (projected === undefined) unknownResource()
    this.assertMirroredProjection(context, projected)
    signal?.throwIfAborted()
    return snapshotSchema.parse(projected)
  }

  private eventsRemote(session: Session, cursor: number, signal?: AbortSignal): readonly CceEvent[] {
    signal?.throwIfAborted()
    this.assertRemoteOwner(session)
    const context = this.contexts.get(session)
    if (session.header.origin === 'subagent' || context === undefined) unknownResource()
    const projected = this.ctx.sessionProjections.snapshot(session, ['cce']).values.cce
    if (projected === undefined) unknownResource()
    this.assertMirroredProjection(context, projected)
    signal?.throwIfAborted()
    return context.events.slice(cursor)
  }

  private assertMirroredProjection(context: SessionContext, projected: CceSnapshot): void {
    const mirroredLastHash = context.events.at(-1)?.hash ?? null
    if (projected.eventCount !== context.events.length || projected.lastHash !== mirroredLastHash) {
      throw new CceError('journal-corrupt', 'Session CCE event projection changed outside the service')
    }
  }

  private assertRemoteOwner(session: Session): void {
    const invocation = this.ctx.invocation
    if (invocation !== undefined && invocation.peer.principal.kind !== 'owner') unknownResource()
    if (session.header.origin === 'subagent') unknownResource()
  }

  private requireLiveAgent(agent: Agent): void {
    if (this.ctx.agents.get(agent.id) !== agent) {
      throw new CceError('not-live-principal', 'Agent is not the exact live host Agent')
    }
  }

  private requireHostPrincipal(context: SessionContext, actor: PrincipalId): Principal {
    const principal = context.runtime.snapshot().principals[actor]
    if (principal === undefined) throw new CceError('not-live-principal', 'Settlement actor is not registered in this Session')
    if (principal.kind !== 'human' && principal.kind !== 'service') {
      invalidRequest('Settlement actor must be a live human or service principal')
    }
    return principal
  }

  private rootSession(agent: Agent): Session {
    const subagents = this.ctx.get('subagents')
    return subagents === undefined ? agent.session : subagents.rootOf(agent).session
  }

  private assertRootSession(session: Session): void {
    if (session.header.origin === 'subagent') invalidRequest('CCE Session access requires a root Session')
  }

  private assertActive(): void {
    if (this.disposal !== undefined) invalidRequest('CCE service is disposed')
  }

  private run<T>(operation: () => Promise<T>, session?: Session): Promise<T> {
    if (this.disposal !== undefined) return Promise.reject(new CceError('invalid-request', 'CCE service is disposed'))
    const execute = (): Promise<T> => Promise.resolve().then(operation)
    const prior = session === undefined ? undefined : this.sessionTails.get(session)
    const pending = (prior === undefined ? execute() : prior.then(execute, execute))
      .finally(() => { this.active.delete(pending) })
    this.active.add(pending)
    if (session !== undefined) {
      this.sessionTails.set(session, pending.then(() => undefined, () => undefined))
    }
    return pending
  }

  /** Withdraw Remote contributions and release every Session-owned adapter. */
  dispose(): Promise<void> {
    this.disposal ??= (async () => {
      await Promise.allSettled([...this.active])
      const contexts = [...this.contexts.values()]
      this.contexts.clear()
      this.attaching.clear()
      const results = await Promise.allSettled([
        Promise.resolve().then(() => this.unregister()),
        ...contexts.map(context => Promise.resolve().then(() => context.adapter.dispose())),
        this.evidenceDomainReady?.then(domain => domain.close()) ?? Promise.resolve(),
      ])
      const failures = results.filter(result => result.status === 'rejected')
      if (failures.length > 0) {
        throw new AggregateError(failures.map(failure => failure.reason), 'CCE disposal failed')
      }
    })()
    return this.disposal
  }
}

/** Cordis plugin entry; the named service remains available to host callers. */
export default class CcePlugin extends CceService {}
