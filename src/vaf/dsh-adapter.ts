/**
 * DSH host adapter for VAF. The FileJournal and ArtifactStore remain
 * authoritative; Session records and Agent Teams tasks are mirrors only.
 *
 * @module dsh-atn/vaf/dsh-adapter
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions } from '@deepseek-ai/dsh-agent'
import type { ContentBlock as HostContentBlock, TokenUsage } from '@deepseek-ai/dsh-llm'
import { SessionId, type Session } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition, ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import type { SubagentActivation } from '@deepseek-ai/dsh-subagent'
import { z } from 'zod'
import type { AgentHandleLike, AgentPort, AgentStartSpec, ContentBlock, InterruptAuthority } from './actor.ts'
import { budgetKey } from './budget.ts'
import { priceUsage, type PriceBook } from './price-book.ts'
import {
  VafError,
  artifactHashSchema,
  commandId,
  principalId,
  type Capability,
  type ContractId,
  type MissionId,
  type ModelUsage,
  type Principal,
  type PrincipalId,
  type VafEvent,
} from './protocol.ts'
import { estimateTokens } from './context.ts'
import type { ReserveEstimatedRequest, ReserveEstimatedResult, SettleReservationRequest, VafRuntime } from './runtime.ts'

export interface VafMirrorRecord {
  readonly version: 1
  readonly hash: VafEvent['hash']
}

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** Legacy plaintext mirror. Attach fails closed until the Session history is migrated. */
    'plugin:vaf/event': VafEvent
    /** Non-replayable delivery commitment; contains no VAF command or event payload. */
    'plugin:vaf/mirror': VafMirrorRecord
  }
}

export interface VafAgentOptions {
  readonly provider?: string
  readonly model?: string
  readonly reasoningEffort?: string
  readonly maxTokens?: number
}

export interface VafDshAdapterOptions {
  readonly root?: Agent
  readonly hostPrincipal?: PrincipalId
  readonly now?: () => number
  readonly priceBook?: PriceBook
  readonly agentPreset?: string
  /** Idempotent, replayable derived-state hook; failures surface committed-unknown and may be replayed. */
  readonly onEvent?: (event: VafEvent) => void | Promise<void>
}

interface StepState {
  readonly sessionId: string
  readonly principal: PrincipalId
  readonly missionId: MissionId
  readonly contractId?: ContractId
  readonly provider: string
  readonly model: string
  readonly maxOutputTokens: number
  readonly prompt: string
  agent?: Agent
  session?: Session
  reservation?: ReserveEstimatedResult
  pendingReservation?: { readonly request: ReserveEstimatedRequest; readonly promise: Promise<ReserveEstimatedResult>; active: boolean }
  settlement?: { readonly request: SettleReservationRequest; readonly cursor: number; readonly promise: Promise<void>; active: boolean }
  usageCursor: number
  turnTail: Promise<void>
  sequence: number
  lastCompletedStep?: unknown
}

interface DeliveryJob {
  readonly event: VafEvent
  promise: Promise<void>
  resolve: () => void
  reject: (error: unknown) => void
}

interface ActivationState {
  readonly activation: SubagentActivation
  readonly controller: AbortController
}

const mirrorStateSchema = z.custom<string[]>(value => Array.isArray(value) && value.every(hash => artifactHashSchema.safeParse(hash).success))
const mirrorRecordSchema = z.object({ version: z.literal(1), hash: artifactHashSchema }).strict()
const contextSchema = z.object({
  kind: z.literal('vaf.contract.context'),
  version: z.literal(1),
  missionId: z.string().min(1),
  contractId: z.string().min(1),
  attempt: z.number().int().positive(),
  parentId: z.string().min(1),
  agentOptions: z.record(z.string(), z.unknown()).optional(),
  context: z.object({
    text: z.string(), tokenCount: z.number().int().nonnegative(), truncated: z.boolean(),
    included: z.array(z.string()), omitted: z.array(z.string()),
    labels: z.object({ confidentiality: z.number().int().nonnegative(), integrity: z.number().int().nonnegative() }),
  }),
})

const vafProjectionDefinition = {
  key: 'vaf', stateVersion: 2, stateSchema: mirrorStateSchema, init: (): string[] => [],
  apply(state: string[], event): string[] {
    const record = pluginRecordOf(event)
    if (record?.type === 'plugin:vaf/event') {
      throw new VafError('journal-corrupt', 'Legacy plugin:vaf/event plaintext requires Session history migration', {
        reason: 'legacy-plaintext', migrationRequired: true,
      })
    }
    if (record?.type !== 'plugin:vaf/mirror') return state
    const parsed = mirrorRecordSchema.safeParse(record.data)
    if (!parsed.success) throw new VafError('journal-corrupt', 'Invalid plugin:vaf/mirror payload')
    return [...state, parsed.data.hash]
  },
  // Host-only commitment fold: Session projection/summary outlets have no per-viewer
  // authorization hook, so VAF snapshots must leave only through owner-only Remote.
} satisfies ProjectionDefinition<'vaf', string[]>

function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

function estimateNextTurnInput(session: Session, content: readonly ContentBlock[] = []): number {
  const messages = session.deriveMessages()
  return estimateTokens(JSON.stringify(content.length === 0 ? messages : [...messages, { role: 'user', content }]))
}

function usageOf(events: readonly unknown[]): ModelUsage | undefined {
  const totals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
  let found = false
  let complete = true
  for (const candidate of events) {
    const event = candidate as { type?: string; data?: { usage?: TokenUsage } }
    if (event.type !== 'assistant/message' || event.data?.usage === undefined) continue
    found = true
    const usage = event.data.usage
    if (usage.inputTokens === undefined || usage.outputTokens === undefined) {
      complete = false
      continue
    }
    totals.inputTokens += usage.inputTokens
    totals.outputTokens += usage.outputTokens
    if (usage.cacheReadTokens === undefined || usage.cacheWriteTokens === undefined) complete = false
    else {
      totals.cacheReadTokens += usage.cacheReadTokens
      totals.cacheWriteTokens += usage.cacheWriteTokens
    }
  }
  return found && complete ? totals : found ? { inputTokens: totals.inputTokens, outputTokens: totals.outputTokens } : undefined
}

/** Adapts exact live DSH Agents and subagent trees to the VAF broker. */
export class VafDshAdapter implements AgentPort {
  private rootAgent: Agent | undefined
  private readonly now: () => number
  private readonly hostPrincipal: PrincipalId
  private readonly priceBook: PriceBook | undefined
  private readonly agentPreset: string | undefined
  private readonly onEvent: ((event: VafEvent) => void | Promise<void>) | undefined
  private projectionReady: Promise<ProjectionHandles> | undefined
  private projections: ProjectionHandles | undefined
  private unsubscribe: (() => void) | undefined
  private deliveryTail: Promise<void> = Promise.resolve()
  private pumping = false
  private deliveryBlocked = false
  private readonly deliveries: DeliveryJob[] = []
  private deliveryFailure: unknown
  private attachment: Promise<void> | undefined
  private readonly operations = new Set<Promise<unknown>>()
  private readonly backgroundFailures: unknown[] = []
  private mirrorAttached = false
  private disposal: Promise<void> | undefined
  private mirroredCommands = new Map<string, string>()
  private readonly deliveredCommands = new Set<string>()
  private readonly activations = new Map<string, ActivationState>()
  private readonly steps = new Map<string, StepState>()
  private disposed = false

  constructor(private readonly ctx: Context, private readonly runtime: VafRuntime, options: VafDshAdapterOptions = {}) {
    this.rootAgent = options.root
    this.now = options.now ?? Date.now
    this.hostPrincipal = options.hostPrincipal ?? principalId('vaf-host')
    this.priceBook = options.priceBook
    this.agentPreset = options.agentPreset
    this.onEvent = options.onEvent
  }

  async attachRoot(root: Agent): Promise<void> {
    const previous = this.attachment ?? Promise.resolve()
    const attaching = previous.catch(() => {}).then(() => this.attachRootExclusive(root)).finally(() => {
      if (this.attachment === attaching) this.attachment = undefined
    })
    this.attachment = attaching
    return attaching
  }

  private async attachRootExclusive(root: Agent): Promise<void> {
    this.assertActive()
    this.requireLive(root)
    if (root.session.header.origin === 'subagent') throw new VafError('invalid-request', 'VAF requires a root Session')
    if (this.rootAgent !== undefined && this.rootAgent !== root) throw new VafError('invalid-request', 'Adapter is attached to another root')
    const projections = await this.ensureProjections()
    this.assertActive()
    this.requireLive(root)
    if (this.rootAgent !== undefined && this.rootAgent !== root) throw new VafError('invalid-request', 'Adapter is attached to another root')
    let unsubscribe: (() => void) | undefined
    let installed = false
    try {
      // Subscribe before inspecting/catching up so a concurrent commit cannot fall
      // between the outbox snapshot and subscription installation.
      const existing = this.unsubscribe
      unsubscribe = existing ?? this.runtime.onCommit(event => this.mirrorExclusive(event))
      installed = existing === undefined
      const projected = projections.vaf.stateOf(root.session)
      const runtimeEvents = this.runtime.events()
      if (projected.length > runtimeEvents.length || projected.some((hash, index) => hash !== runtimeEvents[index]?.hash)) {
        throw new VafError('journal-corrupt', 'Session VAF mirror is not a continuous FileJournal prefix')
      }
      for (const entry of this.runtime.outboxSince(projected.length)) {
        const event = runtimeEvents[entry.cursor]
        if (event === undefined || event.id !== entry.eventId || event.commandId !== entry.commandId) {
          throw new VafError('journal-corrupt', 'Committed outbox no longer matches the FileJournal')
        }
      }
      const mirrored = runtimeEvents.slice(0, projected.length)
      this.rootAgent = root
      if (installed) this.unsubscribe = unsubscribe
      this.mirrorAttached = true
      this.mirroredCommands = new Map(mirrored.map(event => [event.commandId, event.hash]))
      this.deliveredCommands.clear()
      for (const event of mirrored) this.deliveredCommands.add(event.commandId)
      await this.catchUp()
    } catch (error) {
      // A failed re-attach must not tear down an earlier successful attachment.
      if (installed) {
        if (this.rootAgent === root) {
          this.rootAgent = undefined
          this.mirrorAttached = false
          if (this.unsubscribe === unsubscribe) this.unsubscribe = undefined
        }
        unsubscribe?.()
      }
      throw error
    }
  }

  principalOf(agent: Agent): Principal {
    const live = this.requireOwned(liveAgent(this.ctx, agent))
    const subagents = this.ctx.get('subagents')
    return {
      id: principalId(live.id), kind: 'agent',
      displayName: subagents?.namesOf(live).self ?? live.id, epoch: 0,
    }
  }

  start(spec: AgentStartSpec): Promise<AgentHandleLike> {
    return this.track(this.startExclusive(spec))
  }

  private async startExclusive(spec: AgentStartSpec): Promise<AgentHandleLike> {
    this.assertActive()
    const root = this.requireRoot()
    const parsed = contextSchema.safeParse(spec.payload)
    if (!parsed.success) throw new VafError('invalid-request', 'Invalid typed VAF Contract context')
    const payload = parsed.data
    if (payload.parentId !== root.id) throw new VafError('not-live-principal', 'VAF Actor parent is not the exact live root')
    this.requireLive(root)
    if (spec.principal !== principalId(spec.actorId)) throw new VafError('not-live-principal', 'Actor principal must match its host Session id')
    const agentOptions = this.validateAgentOptions(payload.agentOptions)
    if (agentOptions.provider === undefined) throw new VafError('invalid-request', 'VAF Actor provider is required')
    const candidate: StepState = {
      sessionId: spec.actorId, principal: spec.principal, missionId: spec.missionId,
      ...(spec.contractId === undefined ? {} : { contractId: spec.contractId }),
      provider: agentOptions.provider, model: agentOptions.model ?? 'default',
      maxOutputTokens: agentOptions.maxTokens ?? 4_096, prompt: payload.context.text,
      usageCursor: 0, sequence: 0, turnTail: Promise.resolve(),
    }
    const prior = this.steps.get(spec.actorId)
    if (prior !== undefined && (
      prior.principal !== candidate.principal || prior.missionId !== candidate.missionId
      || prior.contractId !== candidate.contractId || prior.provider !== candidate.provider
      || prior.model !== candidate.model || prior.maxOutputTokens !== candidate.maxOutputTokens
      || prior.prompt !== candidate.prompt
    )) {
      throw new VafError('invalid-request', 'VAF Actor retry changed its reserved step identity')
    }
    const state = prior ?? candidate
    if (prior === undefined) this.steps.set(spec.actorId, state)
    return this.enqueueTurn(state, async () => {
      this.assertActive()
      let reusable: Agent | undefined
      if (state.agent !== undefined) {
        const live = this.ctx.agents.get(SessionId(spec.actorId))
        const owned = this.activations.get(spec.actorId)
        if (live === state.agent && state.session === live?.session && owned !== undefined) {
          reusable = live
        } else {
          if (owned !== undefined) {
            owned.controller.abort()
            await owned.activation.dispose()
            this.activations.delete(spec.actorId)
          }
          if (live !== undefined) throw new VafError('not-live-principal', 'VAF Actor restart found a different live child Session')
          state.agent = undefined
          state.session = undefined
        }
      }
      if (state.reservation !== undefined) await this.settleStep(state, 'failed')
      let controller: AbortController | undefined
      let activation: SubagentActivation | undefined
      try {
        this.assertActive()
        if (reusable !== undefined) {
          this.requireManagedLive(state, reusable)
          state.agent = reusable
          state.session = reusable.session
          return { id: reusable.id, sessionId: spec.actorId }
        }
        await this.reserveNext(state)
        this.assertActive()
        controller = new AbortController()
        activation = await this.ctx.subagents.startActivation({
          provider: 'spawn', label: 'VAF ' + payload.contractId, name: payload.contractId,
          childId: SessionId(spec.actorId), parent: root,
          prompt: [{ type: 'text', text: payload.context.text }], signal: controller.signal,
          delivery: 'caller', agentOptions: agentOptions as AgentOptions,
          ...(this.agentPreset === undefined ? {} : { agentPreset: this.agentPreset }),
        })
        this.assertActive()
        const child = this.ctx.agents.get(SessionId(spec.actorId))
        if (child === undefined) throw new VafError('host-unavailable', 'VAF child Agent was not published')
        this.requireLive(child)
        state.agent = child
        state.session = child.session
        this.activations.set(spec.actorId, { activation, controller })
        activation = undefined // ownership transferred to disposal
        return { id: child.id, sessionId: spec.actorId }
      } catch (error) {
        const failures: unknown[] = [error]
        state.session ??= state.agent?.session ?? this.ctx.agents.get(SessionId(spec.actorId))?.session
        if (activation !== undefined && controller !== undefined) {
          try {
            controller.abort()
            await activation.dispose()
          } catch (cleanupError) {
            failures.push(cleanupError)
          }
        }
        try {
          await this.settleStep(state, 'failed')
        } catch (settlementError) {
          failures.push(settlementError)
        }
        if (state.sequence === 0 && this.steps.get(spec.actorId) === state) this.steps.delete(spec.actorId)
        throw combinedFailure(failures, 'VAF Actor start failed')
      }
    })
  }

  send(sender: AgentHandleLike, target: string, content: ContentBlock[], signal: AbortSignal): Promise<string> {
    return this.track(this.sendExclusive(sender, target, content, signal))
  }

  private async sendExclusive(sender: AgentHandleLike, target: string, content: ContentBlock[], signal: AbortSignal): Promise<string> {
    this.assertActive()
    const root = this.requireRoot()
    const live = this.requireOwned(this.ctx.agents.get(SessionId(target)))
    if (live.id !== sender.id) throw new VafError('not-live-principal', 'VAF message sender is not the target Actor')
    const state = this.steps.get(target)
    if (state === undefined) throw new VafError('not-live-principal', 'VAF message target is not an exact managed Actor Session')
    this.requireManagedLive(state, live)
    try {
      return await this.enqueueTurn(state, async () => {
        this.requireManagedLive(state, live)
        if (live.status === 'idle') await this.settleStep(state, 'completed')
        this.assertActive()
        if (state.reservation === undefined) await this.reserveNext(state, content, live.session)
        this.assertActive()
        this.requireManagedLive(state, live)
        if (state.reservation === undefined || state.settlement !== undefined || state.pendingReservation?.active === true) {
          throw new VafError('invalid-transition', 'VAF Actor has no stable reservation for host dispatch')
        }
        const message = await this.ctx.subagents.sendMessage(root, SessionId(target), content as unknown as HostContentBlock[], { signal })
        this.assertActive()
        return message
      })
    } catch (error) {
      const failures: unknown[] = [error]
      try { await this.enqueueTurn(state, () => this.settleStep(state, 'failed')) } catch (settlementError) { failures.push(settlementError) }
      throw combinedFailure(failures, 'VAF message send failed')
    }
  }

  interrupt(target: string, authority: InterruptAuthority): void {
    this.assertActive()
    const root = this.requireRoot()
    const live = this.requireOwned(this.ctx.agents.get(SessionId(target)))
    const state = this.steps.get(target)
    if (state !== undefined) this.requireManagedLive(state, live)
    this.ctx.subagents.interrupt(SessionId(target), { kind: 'ancestor', agent: root })
    if (state !== undefined) this.settleInBackground(state)
    void authority
  }

  drain(roots: readonly AgentHandleLike[]): Promise<void> {
    return this.track(this.drainExclusive(roots))
  }

  private async drainExclusive(roots: readonly AgentHandleLike[]): Promise<void> {
    this.assertActive()
    const live = roots.map(root => this.requireOwned(this.ctx.agents.get(SessionId(root.sessionId))))
    const barriers: { state: StepState; target: string | undefined }[] = []
    for (const root of live) {
      const state = this.steps.get(root.id)
      if (state !== undefined) {
        this.requireManagedLive(state, root)
        barriers.push({ state, target: this.settlementTarget(state) })
      }
    }
    await this.ctx.subagents.drainDescendants(live)
    this.assertActive()
    for (const { state, target } of barriers) await this.enqueueTurn(state, async () => {
      this.assertActive()
      this.requireUnreplacedState(state)
      await this.settleTarget(state, target, 'failed')
    })
  }

  wait(root: AgentHandleLike): Promise<boolean> {
    return this.track(this.waitExclusive(root))
  }

  private async waitExclusive(root: AgentHandleLike): Promise<boolean> {
    this.assertActive()
    const treeRoot = this.requireRoot()
    const live = this.requireOwned(this.ctx.agents.get(SessionId(root.sessionId)))
    const state = this.steps.get(root.sessionId)
    if (state !== undefined) this.requireManagedLive(state, live)
    const target = state === undefined ? undefined : this.settlementTarget(state)
    const waited = await this.ctx.subagents.waitForTreeWork(treeRoot)
    this.assertActive()
    if (!waited || treeRoot.status === 'running') return false
    if (state !== undefined) await this.enqueueTurn(state, async () => {
      this.assertActive()
      this.requireUnreplacedState(state)
      await this.settleTarget(state, target, 'completed')
    })
    return true
  }

  /** Settle the model step that produced a tool call and reserve its successor. */
  beforeTool(agent: Agent, toolStep?: unknown): Promise<void> {
    return this.track(this.beforeToolExclusive(agent, toolStep))
  }

  private async beforeToolExclusive(agent: Agent, toolStep?: unknown): Promise<void> {
    this.assertActive()
    const live = this.requireOwned(agent)
    const state = this.steps.get(agent.id)
    if (state === undefined) return
    if (state.agent !== live || state.session !== live.session) {
      throw new VafError('not-live-principal', 'VAF tool caller is not the exact live Actor Session')
    }
    await this.enqueueTurn(state, async () => {
      this.assertActive()
      this.requireOwned(live)
      if (state.agent !== live || state.session !== live.session) {
        throw new VafError('not-live-principal', 'VAF tool caller Session changed')
      }
      if (toolStep !== undefined && state.lastCompletedStep === toolStep) return
      if (state.reservation !== undefined) await this.settleStep(state, 'completed')
      await this.reserveNext(state, [], live.session)
      // A failed reserve leaves the step eligible for an exact retry.
      if (toolStep !== undefined) state.lastCompletedStep = toolStep
    })
  }

  dispose(): Promise<void> {
    if (this.disposal !== undefined) return this.disposal
    const disposal = this.disposeExclusive().catch(error => {
      if (this.disposal === disposal && this.hasRetainedSettlement) this.disposal = undefined
      throw error
    })
    this.disposal = disposal
    return disposal
  }

  get hasRetainedSettlement(): boolean {
    return [...this.steps.values()].some(state => state.reservation !== undefined || state.settlement !== undefined)
  }

  private async disposeExclusive(): Promise<void> {
    this.disposed = true
    const failures: unknown[] = []
    const activations = [...this.activations.values()]
    this.activations.clear()
    const activationDrain = Promise.allSettled(activations.map(async ({ activation, controller }) => {
      try {
        controller.abort()
        await activation.dispose()
      } catch (error) {
        failures.push(error)
      }
    }))
    await this.attachment?.catch(() => {})
    await Promise.allSettled([...this.operations])
    await activationDrain
    failures.push(...this.backgroundFailures.splice(0))
    await this.deliveryTail
    let retainedSettlement = false
    for (const [id, state] of this.steps) {
      try {
        if (state.reservation !== undefined) await this.settleStep(state, 'failed')
        if (state.reservation === undefined && state.settlement === undefined) this.steps.delete(id)
        else retainedSettlement = true
      } catch (error) {
        retainedSettlement = true
        failures.push(error)
      }
    }
    if (this.deliveryFailure !== undefined) failures.push(this.deliveryFailure)
    if (retainedSettlement) {
      if (this.deliveries.length > 0) failures.push(this.deliveryFailure ?? new VafError('committed-unknown', 'VAF mirror disposal is incomplete'))
      const mirrorFailure = failures.find(error => error instanceof VafError && error.code === 'committed-unknown')
      if (mirrorFailure !== undefined) throw mirrorFailure
      const failure = combinedFailure(failures, 'VAF adapter disposal failed')
      if (failure !== undefined) throw failure
      return
    }
    if (this.deliveries.length > 0) failures.push(this.deliveryFailure ?? new VafError('committed-unknown', 'VAF mirror disposal is incomplete'))
    const runtimeEvents = this.runtime.events()
    if (runtimeEvents.length > 0) {
      try {
        const projected = this.rootAgent === undefined || this.projections === undefined
          ? [] : this.projections.vaf.stateOf(this.rootAgent.session)
        if (!this.mirrorAttached || projected.length !== runtimeEvents.length
          || projected.some((hash, index) => hash !== runtimeEvents[index]?.hash)) {
          throw new VafError('committed-unknown', 'VAF disposal found committed events without a complete Session mirror')
        }
      } catch (error) {
        failures.push(error)
      }
    }
    const unsubscribe = this.unsubscribe
    this.unsubscribe = undefined
    this.mirrorAttached = false
    unsubscribe?.()
    const projections = this.projections
    this.projections = undefined
    this.projectionReady = undefined
    if (projections !== undefined) {
      try { await projections.vaf.dispose() }
      catch (error) { failures.push(error) }
    }
    const mirrorFailure = failures.find(error => error instanceof VafError && error.code === 'committed-unknown')
    if (mirrorFailure !== undefined) throw mirrorFailure
    const failure = combinedFailure(failures, 'VAF adapter disposal failed')
    if (failure !== undefined) throw failure
  }

  private settleInBackground(state: StepState): void {
    this.track(this.enqueueTurn(state, () => this.settleStep(state, 'failed'))).catch(error => { this.backgroundFailures.push(error) })
  }

  private track<T>(operation: Promise<T>): Promise<T> {
    this.operations.add(operation)
    void operation.finally(() => { this.operations.delete(operation) }).catch(() => {})
    return operation
  }

  private enqueueTurn<T>(state: StepState, operation: () => Promise<T>): Promise<T> {
    const run = state.turnTail.then(operation, operation)
    state.turnTail = run.then(() => undefined, () => undefined)
    return run
  }

  private async reserveNext(state: StepState, content: readonly ContentBlock[] = [], session?: Session): Promise<void> {
    this.assertActive()
    if (state.reservation !== undefined) return
    if (this.priceBook === undefined) throw new VafError('usage-unknown', 'VAF Agent calls require a verified price book')
    const prior = state.pendingReservation
    if (prior?.active) return prior.promise.then(() => undefined)
    let request = prior?.request
    if (request === undefined) {
      state.sequence += 1
      request = {
      id: commandId('vaf:reserve:' + state.sessionId + ':' + state.sequence),
      missionId: state.missionId,
      ...(state.contractId === undefined ? {} : { contractId: state.contractId }),
      provider: state.provider, model: state.model,
      estimate: {
        inputTokens: session === undefined ? estimateTokens(state.prompt) : estimateNextTurnInput(session, content),
        cacheReadTokens: 0, cacheWriteTokens: 0, maxOutputTokens: state.maxOutputTokens,
      },
      }
    }
    const pending: { request: ReserveEstimatedRequest; promise: Promise<ReserveEstimatedResult>; active: boolean } = {
      request, promise: Promise.resolve(undefined as unknown as ReserveEstimatedResult), active: true,
    }
    const recordReservation = (reservation: ReserveEstimatedResult): ReserveEstimatedResult => {
      state.reservation = reservation
      state.pendingReservation = undefined
      const live = this.ctx.agents.get(SessionId(state.sessionId))
      const current = session ?? live?.session
      state.usageCursor = current?.snapshotEvents().length ?? state.usageCursor
      return reservation
    }
    pending.promise = this.runtime.reserveEstimated(request, state.principal).then(reservation => {
      recordReservation(reservation)
      this.assertActive()
      return reservation
    }).catch(error => {
      if (error instanceof VafError && error.code === 'committed-unknown') {
        const event = this.runtime.journal.lookup(request.id)
        if (event?.payload.type === 'budget.reserve' && event.actor === state.principal
          && event.payload.missionId === request.missionId && event.payload.contractId === request.contractId) {
          const reservationId = 'reservation-' + event.id
          // The journal is authoritative even when mirror delivery rejected the
          // reserve result. Retain ownership so start failure/disposal can settle it.
          recordReservation({
            event, reservationId, key: budgetKey(request.missionId, reservationId), estimateUsd: event.payload.amount,
          })
        }
      }
      throw error
    }).finally(() => { pending.active = false })
    state.pendingReservation = pending
    // On failure keep the exact request (including command id and estimate) for retry.
    await pending.promise
  }

  private settlementTarget(state: StepState): string | undefined {
    // Quiescence cannot claim a pending/successor send's undispatched reservation.
    return state.reservation?.event.commandId
  }

  private async settleTarget(state: StepState, target: string | undefined, outcome: 'completed' | 'failed'): Promise<void> {
    if (target === undefined || state.reservation?.event.commandId !== target) return
    await this.settleStep(state, outcome)
  }

  private async settleStep(state: StepState, outcome: 'completed' | 'failed'): Promise<void> {
    const reservation = state.reservation
    if (reservation === undefined) return
    const prior = state.settlement
    if (prior?.active === true) return prior.promise
    const cursor = prior?.cursor ?? state.usageCursor
    let request = prior?.request
    if (request === undefined) {
      const events = state.session?.snapshotEvents() ?? []
      const usage = usageOf(events.slice(cursor))
      let actualUsd: number | undefined
      if (usage?.amount !== undefined) actualUsd = usage.amount
      else if (usage !== undefined && this.priceBook !== undefined) {
        actualUsd = priceUsage(await this.priceBook.resolve(state.provider, state.model), usage)
      }
      const host = own(this.runtime.view().principals, this.hostPrincipal)
      if (host === undefined) throw new VafError('not-live-principal', 'VAF settlement host is not registered')
      await this.ensureHostCapability('budget.settle', reservation.reservationId)
      request = {
        id: commandId('vaf:settle:' + state.sessionId + ':' + reservation.reservationId),
        reservationId: reservation.reservationId,
        outcome: actualUsd === undefined ? 'unknown' : outcome,
        provider: state.provider, model: state.model,
        ...(actualUsd === undefined ? {} : { actualUsd }),
        ...(usage === undefined ? {} : { usage }),
      }
    }
    const settlement: { request: SettleReservationRequest; cursor: number; promise: Promise<void>; active: boolean } = {
      request, cursor, promise: Promise.resolve(), active: true,
    }
    settlement.promise = this.runtime.settleReservation(request, this.hostPrincipal).then(() => {
      state.usageCursor = cursor
      state.reservation = undefined
      if (state.settlement === settlement) state.settlement = undefined
    }).catch(error => {
      // Keep the exact payload and cursor after committed-unknown so a later
      // session append or price change cannot turn retry into a conflict.
      settlement.active = false
      throw error
    })
    state.settlement = settlement
    await settlement.promise
  }

  private async ensureHostCapability(action: Capability['action'], resource: string): Promise<void> {
    const capability: Capability = {
      id: 'vaf:host-cap:' + action + ':' + resource, issuer: this.hostPrincipal, principal: this.hostPrincipal,
      action, resource, labels: { confidentiality: 0, integrity: 100 },
      expiresAt: Number.MAX_SAFE_INTEGER, epoch: 0, caveats: [],
    }
    const existing = own(this.runtime.view().capabilities, capability.id)
    if (existing !== undefined) return
    await this.runtime.commit({ type: 'capability.issue', id: commandId('vaf:host-grant:' + capability.id), at: this.hostTime(), capability }, this.hostPrincipal)
  }

  private validateAgentOptions(value: Record<string, unknown> | undefined): VafAgentOptions {
    const input = value ?? {}
    for (const key of Object.keys(input)) {
      if (!['provider', 'model', 'reasoningEffort', 'maxTokens'].includes(key)) throw new VafError('invalid-request', 'Unsupported VAF agentOptions field')
    }
    if (input.provider !== undefined && (typeof input.provider !== 'string' || input.provider.length === 0)) throw new VafError('invalid-request', 'Invalid provider')
    if (input.model !== undefined && (typeof input.model !== 'string' || input.model.length === 0)) throw new VafError('invalid-request', 'Invalid model')
    if (input.reasoningEffort !== undefined && typeof input.reasoningEffort !== 'string') throw new VafError('invalid-request', 'Invalid reasoningEffort')
    if (input.maxTokens !== undefined && (!Number.isInteger(input.maxTokens) || (input.maxTokens as number) <= 0)) throw new VafError('invalid-request', 'Invalid maxTokens')
    return input as VafAgentOptions
  }

  private requireRoot(): Agent {
    this.assertActive()
    if (this.rootAgent === undefined) throw new VafError('invalid-request', 'VAF adapter has no root Session')
    return this.requireLive(this.rootAgent)
  }

  private requireLive(agent: Agent): Agent {
    if (this.ctx.agents.get(agent.id) !== agent) throw new VafError('not-live-principal', 'Agent is not the exact live host Agent')
    return agent
  }

  private requireOwned(agent: Agent | undefined): Agent {
    if (agent === undefined) throw new VafError('not-live-principal', 'VAF Agent is not live')
    this.requireLive(agent)
    const root = this.requireRoot()
    const subagents = this.ctx.get('subagents')
    if (subagents !== undefined && subagents.rootOf(agent) !== root) throw new VafError('not-live-principal', 'VAF Agent belongs to another live parent tree')
    return agent
  }

  private requireManagedLive(state: StepState, live: Agent): void {
    this.requireOwned(live)
    if (state.agent !== live || state.session !== live.session) {
      throw new VafError('not-live-principal', 'VAF Actor Session changed after admission')
    }
  }

  private requireUnreplacedState(state: StepState): void {
    const live = this.ctx.agents.get(SessionId(state.sessionId))
    if (state.agent !== undefined && live !== undefined && (state.agent !== live || state.session !== live.session)) {
      throw new VafError('not-live-principal', 'VAF Actor Session changed before settlement')
    }
  }

  private enqueueDelivery(event: VafEvent): Promise<void> {
    const existing = this.deliveries.find(job => job.event.id === event.id)
    if (existing !== undefined) {
      if (!this.deliveryBlocked) return existing.promise
      for (const job of this.deliveries) {
        job.promise = new Promise<void>((done, fail) => { job.resolve = done; job.reject = fail })
        void job.promise.catch(() => {})
      }
      this.pumpDeliveries()
      return this.deliveryTail
    }
    let resolve!: () => void
    let reject!: (error: unknown) => void
    const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail })
    void promise.catch(() => {})
    this.deliveries.push({ event, promise, resolve, reject })
    if (this.deliveryBlocked) {
      const gap = this.deliveries[0].event
      const error = new VafError('committed-unknown', 'VAF event committed but an earlier Session mirror delivery is missing', {
        eventId: event.id, gapEventId: gap.id, reason: 'Replay the missing event before later delivery',
      })
      this.deliveryFailure = error
      reject(error)
    } else {
      this.pumpDeliveries()
    }
    return promise
  }

  private pumpDeliveries(): void {
    if (this.pumping) return
    this.pumping = true
    this.deliveryBlocked = false
    const run = (async () => {
      while (this.deliveries.length > 0) {
        const job = this.deliveries[0]
        try {
          await this.mirror(job.event)
          this.deliveries.shift()
          job.resolve()
        } catch (error) {
          this.deliveryBlocked = true
          job.reject(error)
          for (const blocked of this.deliveries.slice(1)) blocked.reject(error)
          break
        }
      }
    })().finally(() => {
      this.pumping = false
      this.deliveryTail = run.then(() => undefined, () => undefined)
    })
    this.deliveryTail = run.then(() => undefined, () => undefined)
  }

  /** Replay the committed outbox in order through the same serialized mirror queue. */
  private async catchUp(): Promise<void> {
    const events = this.runtime.events()
    for (let cursor = 0; cursor < events.length; cursor += 1) {
      const entry = this.runtime.outbox()[cursor]
      const event = events[cursor]
      if (entry?.eventId !== event.id || entry.commandId !== event.commandId) {
        throw new VafError('journal-corrupt', 'Committed outbox no longer matches the FileJournal')
      }
      this.enqueueDelivery(event)
    }
    await this.deliveryTail
    if (this.deliveries.length > 0) throw this.deliveryFailure ?? new VafError('committed-unknown', 'VAF mirror catch-up is incomplete')
  }

  private mirrorExclusive(event: VafEvent): Promise<void> {
    return this.enqueueDelivery(event)
  }

  private async mirror(event: VafEvent): Promise<void> {
    const fail = (message: string, details: Readonly<Record<string, unknown>>): never => {
      const error = new VafError('committed-unknown', message, { eventId: event.id, ...details })
      this.deliveryFailure = error
      throw error
    }
    const root = this.rootAgent
    if (root === undefined || !this.mirrorAttached) {
      return fail('VAF event committed but its Session mirror failed', { reason: 'Adapter is not attached' })
    }
    const prior = this.mirroredCommands.get(event.commandId)
    if (prior !== undefined && prior !== event.hash) {
      throw new VafError('idempotency-conflict', 'Session mirror contains a different VAF event')
    }
    try {
      if (!this.deliveredCommands.has(event.commandId)) {
        await this.onEvent?.(event)
        this.deliveredCommands.add(event.commandId)
      }
      if (prior === undefined) {
        appendPluginRecord(root.session, 'plugin:vaf/mirror', { version: 1, hash: event.hash })
        this.mirroredCommands.set(event.commandId, event.hash)
      }
      this.deliveryFailure = undefined
    } catch (error) {
      fail('VAF event committed but its Session mirror failed', {
        reason: error instanceof Error ? error.message : String(error),
      })
    }
  }

  private ensureProjections(): Promise<ProjectionHandles> {
    this.projectionReady ??= this.registerProjections().catch(error => { this.projectionReady = undefined; throw error })
    return this.projectionReady
  }

  private async registerProjections(): Promise<ProjectionHandles> {
    const vaf = await this.ctx.sessionProjections.register(vafProjectionDefinition)
    this.projections = { vaf }
    return this.projections
  }

  private hostTime(): number {
    const now = this.now()
    if (!Number.isInteger(now) || now < 0) throw new VafError('invalid-request', 'Invalid host time')
    return now
  }

  private assertActive(): void {
    if (this.disposed) throw new VafError('invalid-request', 'VAF adapter is disposed')
  }
}

interface ProjectionHandles {
  readonly vaf: ProjectionHandle<string[]>
}

function combinedFailure(failures: readonly unknown[], message: string): unknown {
  const unique = failures.filter((error, index) => failures.indexOf(error) === index)
  if (unique.length === 0) return undefined
  if (unique.length === 1) return unique[0]
  return new AggregateError(unique, message + ': ' + unique.map(error => error instanceof Error ? error.message : String(error)).join('; '))
}

function liveAgent(ctx: Context, agent: Agent): Agent {
  if (ctx.agents.get(agent.id) !== agent) throw new VafError('not-live-principal', 'Agent is not the exact live host Agent')
  return agent
}
