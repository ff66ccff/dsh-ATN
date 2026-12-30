/**
 * DSH Session adapter for the CCE runtime. Accepted CCE events are mirrored to
 * the live subagent tree's root Session and replayed into the client projection.
 *
 * @module dsh-atn/cce/dsh-adapter
 */
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition, ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import { InMemoryJournal, cloneSnapshot } from './journal.ts'
import {
  CceError,
  eventSchema,
  principalId,
  snapshotSchema,
  type CceCommand,
  type CceEvent,
  type CceSnapshot,
  type ModelUsage,
  type Principal,
  type PrincipalId,
} from './protocol.ts'
import type { Admission, BootstrapCommand, CceRuntime } from './runtime.ts'

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** Complete accepted CCE event mirrored onto the root Session log. */
    'plugin:cce/event': CceEvent
  }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** CCE state replayed from the root Session's plugin:cce/event records. */
    cce: CceSnapshot
  }
}

type SettleCommand = Extract<CceCommand, { type: 'budget.settle' }>

interface TokenMeterLike {
  measure(session: Session): { readonly totalTokens: number }
}

const providerUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative().optional(),
  cacheWriteTokens: z.number().int().nonnegative().optional(),
}).strict()

type ProviderUsage = z.infer<typeof providerUsageSchema>

interface ProjectionHandles {
  readonly cce: ProjectionHandle<CceEvent[]>
  readonly usage: ProjectionHandle<ProviderUsage | null>
}

interface MirrorState {
  readonly commandHashes: Map<string, string>
  eventCount: number
  runtimeEventCount: number
  runtimeLastHash: string | null
}

const runtimeSessions = new WeakMap<CceRuntime, string>()

function assertRuntimeSession(runtime: CceRuntime, sessionId: string): void {
  const bound = runtimeSessions.get(runtime)
  if (bound !== undefined && bound !== sessionId) {
    throw new CceError('invalid-request', 'CCE runtime is attached to another root Session')
  }
}

function assertContinuousPrefix(sessionEvents: readonly CceEvent[], runtimeEvents: readonly CceEvent[]): void {
  if (sessionEvents.length > runtimeEvents.length
    || sessionEvents.some((event, index) => !isDeepStrictEqual(event, runtimeEvents[index]))) {
    throw new CceError('journal-corrupt', 'Root Session CCE events are not a continuous runtime prefix')
  }
}

const cceEventsSchema = z.custom<CceEvent[]>((value) => (
  Array.isArray(value) && value.every((event) => eventSchema.safeParse(event).success)
))

const cceProjectionDefinition = {
  key: 'cce',
  stateVersion: 1,
  stateSchema: cceEventsSchema,
  init: (): CceEvent[] => [],
  apply(state: CceEvent[], event: SessionEvent): CceEvent[] {
    const record = pluginRecordOf(event)
    if (record?.type !== 'plugin:cce/event') return state
    const parsed = eventSchema.safeParse(record.data)
    if (!parsed.success) throw new CceError('journal-corrupt', 'Invalid cce/event payload')
    return [...state, parsed.data]
  },
  wire: {
    viewSchema: snapshotSchema,
    view: (events: CceEvent[]) => new InMemoryJournal().replay(events),
  },
} satisfies ProjectionDefinition<'cce', CceEvent[]>

const providerUsageProjectionDefinition = {
  key: 'cceProviderUsage',
  stateVersion: 1,
  stateSchema: providerUsageSchema.nullable(),
  init: (): ProviderUsage | null => null,
  apply(state: ProviderUsage | null, event: SessionEvent): ProviderUsage | null {
    if (event.type !== 'assistant/message' || event.data.usage === undefined) return state
    return modelUsage(event.data.usage)
  },
} satisfies ProjectionDefinition<'cceProviderUsage', ProviderUsage | null>

function invalidRequest(message: string): never {
  throw new CceError('invalid-request', message)
}

function modelUsage(usage: TokenUsage): ProviderUsage {
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    ...usage.cacheReadTokens === undefined ? {} : { cacheReadTokens: usage.cacheReadTokens },
    ...usage.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: usage.cacheWriteTokens },
  }
}

/** Adapts live DSH Agents and root Sessions to the CCE broker and read model. */
export class CceDshAdapter {
  private projectionReady: Promise<ProjectionHandles> | undefined
  private projections: ProjectionHandles | undefined
  private projectionEpoch = 0
  private readonly mirrored = new WeakMap<Session, MirrorState>()
  private replayed: {
    readonly sessionId: string
    readonly count: number
    readonly lastHash: string | null
    readonly snapshot: CceSnapshot
  } | undefined

  constructor(
    private readonly ctx: Context,
    readonly runtime: CceRuntime,
  ) {}

  /** Register the cce projection and mirror any already-accepted runtime events. */
  async attachSession(session: Session): Promise<void> {
    this.assertHostInvocation()
    this.assertRootSession(session)
    assertRuntimeSession(this.runtime, session.id)
    const projections = await this.ensureProjection()
    if (this.projections !== projections) invalidRequest('Adapter was disposed during Session attachment')
    assertRuntimeSession(this.runtime, session.id)
    const events = projections.cce.stateOf(session)
    let runtimeEvents = this.runtime.eventsSince(0)
    if (runtimeEvents.length === 0) {
      this.runtime.restore(events)
      runtimeEvents = this.runtime.eventsSince(0)
    } else {
      assertContinuousPrefix(events, runtimeEvents)
    }
    runtimeSessions.set(this.runtime, session.id)
    const commandHashes = new Map(events.map((event) => [event.commandId, event.hash]))
    this.mirror(session, runtimeEvents.slice(events.length), commandHashes)
    this.mirrored.set(session, {
      commandHashes,
      eventCount: projections.cce.stateOf(session).length,
      runtimeEventCount: runtimeEvents.length,
      runtimeLastHash: runtimeEvents.at(-1)?.hash ?? null,
    })
  }

  /**
   * Rebuild the CCE snapshot from one attached root Session's complete log.
   *
   * A repeated read of an unchanged log reuses the last validated replay and
   * returns a defensive copy of it, so polling does not re-validate and
   * re-project every event on each call.
   */
  snapshot(session: Session): CceSnapshot {
    this.assertHostInvocation()
    this.reconcile(session)
    const events = this.requireProjections().cce.stateOf(session)
    const lastHash = events.at(-1)?.hash ?? null
    if (this.replayed !== undefined && this.replayed.sessionId === session.id
      && this.replayed.count === events.length && this.replayed.lastHash === lastHash) {
      return cloneSnapshot(this.replayed.snapshot)
    }
    const snapshot = new InMemoryJournal().replay(events)
    this.replayed = { sessionId: session.id, count: events.length, lastHash, snapshot }
    return cloneSnapshot(snapshot)
  }

  /**
   * Read the cached projection without copying it.
   *
   * The result is stable and must be treated as read-only. Observation paths use
   * this because they serialize immediately instead of mutating the snapshot.
   */
  readonlySnapshot(session: Session): CceSnapshot {
    this.assertHostInvocation()
    this.reconcile(session)
    const events = this.requireProjections().cce.stateOf(session)
    const lastHash = events.at(-1)?.hash ?? null
    if (this.replayed !== undefined && this.replayed.sessionId === session.id
      && this.replayed.count === events.length && this.replayed.lastHash === lastHash) {
      return this.replayed.snapshot
    }
    const snapshot = new InMemoryJournal().replay(events)
    this.replayed = { sessionId: session.id, count: events.length, lastHash, snapshot }
    return snapshot
  }

  /** Read CCE events after a zero-based CCE event cursor. */
  events(session: Session, cursor: number): readonly CceEvent[] {
    this.assertHostInvocation()
    if (!Number.isInteger(cursor) || cursor < 0) invalidRequest('Invalid event cursor')
    this.reconcile(session)
    return this.requireProjections().cce.stateOf(session).slice(cursor)
  }

  /** Resolve the exact live Agent to its host-derived CCE principal. */
  principalOf(agent: Agent): Principal {
    const live = this.requireLiveAgent(agent)
    const subagents = this.ctx.get('subagents')
    return {
      id: principalId(live.id),
      kind: 'agent',
      displayName: subagents?.namesOf(live).self ?? live.id,
      epoch: 0,
    }
  }

  /** Admit one command as the exact live Agent and mirror it to the tree root. */
  async admitFromAgent(
    agent: Agent,
    command: CceCommand,
    bootstrap: readonly BootstrapCommand[] = [],
  ): Promise<Admission> {
    this.assertHostInvocation()
    const live = this.requireLiveAgent(agent)
    const principal = this.principalOf(live)
    const root = this.rootSession(live)
    try {
      const admission = await this.runtime.admitWithBootstrap(
        command,
        principal.id,
        bootstrap,
        () => { this.requireLiveAgent(live) },
      )
      await this.mirrorCommitted(root, live, admission.event.id)
      return admission
    } catch (error) {
      await this.mirrorUnknownCommit(root, error)
      throw error
    }
  }

  /** Publish bytes as the exact live Agent and mirror accepted events to the root. */
  async publishArtifactFromAgent(
    agent: Agent,
    command: Extract<CceCommand, { type: 'artifact.publish' }>,
    bytes: Uint8Array,
    bootstrap: readonly BootstrapCommand[] = [],
  ): Promise<Admission> {
    this.assertHostInvocation()
    const live = this.requireLiveAgent(agent)
    const principal = this.principalOf(live)
    const root = this.rootSession(live)
    try {
      const admission = await this.runtime.publishArtifactWithBootstrap(
        command,
        principal.id,
        bytes,
        bootstrap,
        () => { this.requireLiveAgent(live) },
      )
      await this.mirrorCommitted(root, live, admission.event.id)
      return admission
    } catch (error) {
      await this.mirrorUnknownCommit(root, error)
      throw error
    }
  }

  /** Return current token-meter pressure without changing CCE budget state. */
  estimateTokens(session: Session): number | undefined {
    const meter: TokenMeterLike | undefined = this.ctx.get('tokenMeter')
    return meter?.measure(session).totalTokens
  }

  /** Return the latest provider-reported token usage, never a token-meter estimate. */
  providerUsage(session: Session): ModelUsage | undefined {
    return this.requireProjections().usage.stateOf(session) ?? undefined
  }

  /**
   * Settle only from explicitly supplied provider usage. A non-unknown outcome
   * without an amount becomes unknown; Session history is never billing input.
   */
  async settleFromAgent(
    agent: Agent,
    command: SettleCommand,
    actor: PrincipalId,
    bootstrap: readonly BootstrapCommand[] = [],
  ): Promise<Admission> {
    this.assertHostInvocation()
    const live = this.requireLiveAgent(agent)
    await this.ensureProjection()
    this.requireLiveAgent(live)
    const usage = command.usage
    const outcome = command.outcome !== 'unknown' && usage?.amount === undefined
      ? 'unknown'
      : command.outcome
    const root = this.rootSession(live)
    try {
      const admission = await this.runtime.admitWithBootstrap({
        ...command,
        outcome,
        ...usage === undefined ? {} : { usage },
      }, actor, bootstrap, () => { this.requireLiveAgent(live) })
      await this.mirrorCommitted(root, live, admission.event.id)
      return admission
    } catch (error) {
      await this.mirrorUnknownCommit(root, error)
      throw error
    }
  }

  /** Mirror bootstrap events when a later failure is explicitly uncertain. */
  private async mirrorUnknownCommit(root: Session, error: unknown): Promise<void> {
    if (!(error instanceof CceError) || error.code !== 'committed-unknown') return
    const eventId = error.details?.eventId
    if (typeof eventId !== 'string') return
    try {
      await this.mirrorAdmission(root)
    } catch (mirrorError) {
      throw new CceError('committed-unknown', 'CCE bootstrap committed but its Session mirror is unavailable', {
        eventId,
        reason: mirrorError instanceof Error ? mirrorError.message : String(mirrorError),
        originalReason: error.message,
      })
    }
  }

  /** Report a committed command whose Session mirror or caller liveness is no longer trustworthy. */
  private async mirrorCommitted(root: Session, live: Agent, eventId: string): Promise<void> {
    try {
      await this.mirrorAdmission(root)
    } catch (error: unknown) {
      throw new CceError('committed-unknown', 'CCE command committed but could not be mirrored to its root Session', {
        eventId,
        reason: error instanceof Error ? error.message : String(error),
      })
    }
    this.requireCommittedLive(live)
  }

  /** Release the projection registrations owned by this adapter. */
  async dispose(): Promise<void> {
    this.projectionEpoch += 1
    const ready = this.projectionReady
    this.projectionReady = undefined
    this.projections = undefined
    this.replayed = undefined
    if (ready === undefined) return
    const projections = await ready.catch(() => undefined)
    if (projections !== undefined) await Promise.all([projections.cce.dispose(), projections.usage.dispose()])
  }

  private ensureProjection(): Promise<ProjectionHandles> {
    if (this.projectionReady === undefined) {
      const epoch = this.projectionEpoch
      const ready = this.registerProjections(epoch)
      this.projectionReady = ready
      void ready.catch(() => {
        if (this.projectionReady === ready) this.projectionReady = undefined
      })
    }
    return this.projectionReady
  }

  private async registerProjections(epoch: number): Promise<ProjectionHandles> {
    const disposers: (() => Promise<void>)[] = []
    try {
      const cce = await this.ctx.sessionProjections.register(cceProjectionDefinition)
      disposers.push(() => cce.dispose())
      const usage = await this.ctx.sessionProjections.register(providerUsageProjectionDefinition)
      disposers.push(() => usage.dispose())
      if (epoch !== this.projectionEpoch) {
        throw new CceError('invalid-request', 'Adapter was disposed during projection registration')
      }
      const projections = { cce, usage }
      this.projections = projections
      return projections
    } catch (error) {
      await Promise.allSettled(disposers.map((dispose) => dispose()))
      throw error
    }
  }

  private requireProjections(): ProjectionHandles {
    if (this.projections === undefined) invalidRequest('attachSession must complete before reading CCE state')
    return this.projections
  }

  private requireLiveAgent(agent: Agent): Agent {
    if (this.ctx.agents.get(agent.id) !== agent) {
      throw new CceError('not-live-principal', 'Agent is not the exact live host Agent')
    }
    return agent
  }

  private requireCommittedLive(agent: Agent): void {
    try {
      this.requireLiveAgent(agent)
    } catch {
      throw new CceError('committed-unknown', 'Command committed but the Agent is no longer live')
    }
  }

  private rootSession(agent: Agent): Session {
    const subagents = this.ctx.get('subagents')
    return subagents === undefined ? agent.session : subagents.rootOf(agent).session
  }

  private async mirrorAdmission(session: Session): Promise<void> {
    this.assertHostInvocation()
    this.assertRootSession(session)
    await this.ensureProjection()
    if (!this.mirrored.has(session)) {
      await this.attachSession(session)
      return
    }
    this.reconcile(session)
  }

  private reconcile(session: Session): void {
    const mirrored = this.requireAttachedSession(session)
    const projections = this.requireProjections()
    const projected = projections.cce.stateOf(session)
    if (projected.length < mirrored.eventCount) {
      throw new CceError('journal-corrupt', 'Root Session CCE projection shrank')
    }
    const runtimeEvents = this.runtime.eventsSince(0)
    assertContinuousPrefix(projected, runtimeEvents)
    mirrored.commandHashes.clear()
    for (const event of projected) mirrored.commandHashes.set(event.commandId, event.hash)
    mirrored.eventCount = projected.length
    const pending = runtimeEvents.slice(mirrored.runtimeEventCount)
    if (pending[0] !== undefined && pending[0].previousHash !== mirrored.runtimeLastHash) {
      throw new CceError('journal-corrupt', 'Runtime journal no longer continues the mirrored root Session')
    }
    this.mirror(session, pending, mirrored.commandHashes)
    mirrored.runtimeEventCount += pending.length
    if (pending.length > 0) mirrored.runtimeLastHash = pending.at(-1)?.hash ?? mirrored.runtimeLastHash
    mirrored.eventCount = projections.cce.stateOf(session).length
  }

  private assertHostInvocation(): void {
    const invocation = this.ctx.invocation
    if (invocation !== undefined && invocation.peer.principal.kind !== 'owner') {
      throw new CceError('capability-missing', 'CCE Session access requires the host owner principal')
    }
  }

  private assertRootSession(session: Session): void {
    if (session.header.origin === 'subagent') {
      invalidRequest('CCE Session access requires a root Session')
    }
  }

  private requireAttachedSession(session: Session): MirrorState {
    this.assertRootSession(session)
    const mirrored = this.mirrored.get(session)
    if (mirrored === undefined) invalidRequest('Session is not attached for CCE reads')
    return mirrored
  }

  private mirror(session: Session, events: readonly CceEvent[], commandHashes: Map<string, string>): void {
    for (const event of events) {
      const prior = commandHashes.get(event.commandId)
      if (prior !== undefined) {
        if (prior !== event.hash) {
          throw new CceError('idempotency-conflict', 'Root Session contains a different CCE event')
        }
        continue
      }
      appendPluginRecord(session, 'plugin:cce/event', event)
      commandHashes.set(event.commandId, event.hash)
    }
  }
}
