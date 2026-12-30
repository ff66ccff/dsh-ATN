import { createHash, randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ReasoningEffortId, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { createCustodyGuard, type Claim } from '../custody/guard.ts'
import { ResourceLedger, type ResourceUsage } from '../ledger/index.ts'
import { ReceiptWal } from '../receipt-wal.ts'
import { ReceiptDispatch, SotaMeshKernel, type ControlAction, type Handoff, type Intervention, type KernelOptions,
  type ModelRoute, type MonitorEvent, type TaskEstimate, type TaskPolicy, type Review } from '../kernel/index.ts'
import { boundedEstimate, selectSurface, type MeshSettings } from '../preset.ts'
import { NativeTeam, type TaskAction } from './native-team.ts'
import type { NativeMesh } from './native-wiring.ts'

export interface RunOptions {
  workspaceId?: string
  runId?: string
  walPath?: string
  directory?: string
  estimate?: TaskEstimate
  write?: boolean
  now?: () => number
  waits?: () => MonitorEvent['waits']
  materials?: ReadonlyMap<string, string>
  readAllowed?: (actor: string, ref: Claim) => boolean
  authorize?: KernelOptions['authorize']
  verify?: TaskPolicy['verify']
  verifyRead?: (exec: ToolExecution, result: ToolExecutionResult) => Claim | undefined
}

const empty = { tokens: 0, requests: 0, externalCost: 0, childSlots: 0, derivations: 0 }
const versions = z.strictObject({ id: z.string().min(1), version: z.string().min(1),
  start: z.int().nonnegative().optional(), end: z.int().positive().optional() })
const alias = z.string().min(1).max(128)
const actions = z.enum(['claim', 'start', 'renew', 'submit', 'verify'])
const denied = 'evidence-not-owned'
const requireLive = (ok: unknown) => { if (!ok) throw new Error('forbidden') }
const text = (message: string) => [{ type: 'text' as const, text: message }]
const claimKey = (ref: Claim) => JSON.stringify([ref.id, ref.version, ref.start, ref.end])
export function parseAlias(input: string): Claim {
  const [id, version, ...extra] = input.split('@')
  if (!id || !version || extra.length) throw new Error(denied)
  return { id, version }
}

export class NativeRun {
  readonly scope: { workspaceId: string, rootId: string, runId: string }
  readonly ledger: ResourceLedger
  readonly cwd: string
  readonly preset: string
  readonly kernel: SotaMeshKernel
  readonly team: NativeTeam
  readonly alerts: (Intervention & { at: string })[] = []
  private readonly postTimes = new Map<string, string>()
  private readonly leasedPaths = new Map<string, string[]>()
  private readonly merges = new Map<string, 'merged' | 'aborted'>()
  private readonly refusals: { code: string, channel: string, actorId: string, at: string, detail: string }[] = []
  readonly members = new Map<string, { id: string, cwd: string }>()
  readonly wal: ReceiptWal
  readonly dispatch: ReceiptDispatch
  private readonly receipts = new Map<string, Map<string, Claim>>()
  private readonly taskLeases = new Map<string, string>()
  private readonly permits = new Map<string, string>()
  private readonly tools = new Map<symbol, string>()
  private readonly lifetime = new AbortController()
  private readonly settings: MeshSettings
  private readonly estimate: TaskEstimate
  private readonly initial: ModelRoute
  private readonly provider: string
  private readonly ctx: Context
  private sequence = 0
  private steps = 0
  private closed = false
  private preference: 'auto' | 'mesh' | 'solo' = 'auto'
  stopBarrierActive = false
  lastDenial?: string

  private constructor(readonly host: NativeMesh, readonly root: Agent, readonly options: RunOptions,
    scope: NativeRun['scope'], directory: string, wal: ReceiptWal, ledger: ResourceLedger, dispatch: ReceiptDispatch) {
    this.scope = scope
    this.wal = wal
    this.ledger = ledger
    this.dispatch = dispatch
    this.settings = host.settings
    this.ctx = host.ctx
    this.preset = this.ctx.agentPresets.presetForSession(root.session)!
    this.cwd = host.directory(root)
    this.members.set(root.id, { id: 'lead', cwd: this.cwd })
    const model = root.model.current()
    if (!model) throw new Error('model-required')
    this.provider = model.provider
    this.initial = { model: model.model, effort: z.enum(['low', 'medium', 'high', 'max']).catch('medium').parse(model.reasoningEffort) }
    this.estimate = options.estimate ?? this.settings.estimate ?? { subtasks: [] }
    const policy: TaskPolicy = { owns: (actor, ref) => this.owns(actor, ref), now: options.now,
      verify: options.verify ?? (() => false) }
    this.team = new NativeTeam(root, () => host.bridge.agentTeams, id => this.members.get(id)?.id, policy)
    this.kernel = new SotaMeshKernel({
      ...policy, bridge: this.team, dispatch, ledger, ceiling: this.settings.degreeCeiling,
      workspace: { repo: this.cwd, directory, run: scope.runId },
      allowRoute: (_, route) => this.allowedRoute(route),
      authorize: (scope, permission, target) => {
        if (!this.live(this.root) || scope.sessionId !== this.root.id || scope.epoch !== this.scope.runId) return false
        if (scope.actorId === 'projection' && permission !== 'snapshot') return false
        if (!['snapshot', 'member', 'task', 'topic', 'budget', 'workspace', 'evidence'].includes(permission)
          && scope.actorId !== 'lead') return false
        return !options.authorize || options.authorize(scope, permission, target) === true
      },
      canRead: (actor, topic) => actor !== 'projection' && this.permitted(actor, 'topic', topic),
      canWake: actor => !this.stopBarrierActive && this.permitted(actor, 'wake', actor),
    })
    this.kernel.roster.spawn('lead', root.id, this.initial)
    this.kernel.roster.start('lead')
    this.kernel.workspaces!.createWorkspace('lead', 'inherit')
    this.kernel.board.define('team', ['lead'])
  }

  static async create(host: NativeMesh, root: Agent, options: RunOptions) {
    const scope = { workspaceId: options.workspaceId ?? randomUUID(), rootId: String(root.id), runId: options.runId ?? randomUUID() }
    const dir = options.walPath ? dirname(options.walPath) : await mkdtemp(join(tmpdir(), 'dsh-mesh-'))
    const wal = await ReceiptWal.create(options.walPath ?? join(dir, 'receipts.wal'), op =>
      op.workspaceId === scope.workspaceId && op.rootId === scope.rootId && op.runId === scope.runId)
    try {
      const { maxTokens, maxCostMicros } = host.settings
      const ledger = new ResourceLedger({ limits: { tokens: maxTokens, externalCost: maxCostMicros,
        requests: Number.MAX_SAFE_INTEGER, derivations: Number.MAX_SAFE_INTEGER, childSlots: 0 } })
      let run: NativeRun
      const dispatch = await ReceiptDispatch.connect({ scope, wal, ledger, now: options.now,
        deliver: message => run.deliver(message), canReceive: actor => !!run.session(actor) && !run.stopBarrierActive })
      run = new NativeRun(host, root, options, scope, options.directory ?? join(dir, 'trees'), wal, ledger, dispatch)
      return run
    } catch (error) { await wal.close(); throw error }
  }

  private allowedRoute(route: ModelRoute) {
    const allowed = this.settings.models
    return (allowed.length ? allowed.includes(route.model) : route.model === this.initial.model)
      && ['low', 'medium', 'high', 'max'].includes(route.effort)
  }
  private actorScope(actorId: string) {
    return { actorId, sessionId: this.root.id, preset: 'sota-mesh-v2', epoch: this.scope.runId }
  }
  private permitted(actor: string, name: Parameters<KernelOptions['authorize']>[1], target?: string) {
    return !this.options.authorize || this.options.authorize(this.actorScope(actor), name, target) === true
  }
  private session(actor: string) {
    return [...this.members].find(([, member]) => member.id === actor)?.[0]
  }
  live(agent: Agent): boolean {
    try {
      const member = this.members.get(agent.id)
      return !this.closed && !!member && this.host.selected(agent) === this.preset && member.cwd === this.host.directory(agent)
        && (agent === this.root || (this.live(this.root) && this.host.bridge.subagents?.rootOf(agent) === this.root))
    } catch { return false }
  }
  actor(agent: Agent) {
    if (this.stopBarrierActive || !this.live(agent)) throw new Error('forbidden')
    const actor = this.members.get(agent.id)!.id
    const worker = this.kernel.roster.get(actor)
    requireLive(worker.state === 'working' && this.permitted(actor, 'member', actor))
    return actor
  }
  private remaining(): TaskEstimate {
    const remaining = this.ledger.snapshot().available
    const input = this.estimate
    return { ...input,
      remainingTokens: Math.min(input.remainingTokens ?? remaining.tokens, remaining.tokens),
      remainingMicros: Math.min(input.remainingMicros ?? remaining.externalCost, remaining.externalCost) }
  }
  surface(agent: Agent) {
    const actor = this.actor(agent)
    return selectSurface(this.settings, this.remaining(), !!this.host.bridge.agentTeams?.isEnabled(this.root),
      this.options.write === true && this.permitted(actor, 'workspace', actor), this.preference)
  }
  private view(actor: string) {
    requireLive(this.live(this.root))
    this.kernel.tasks.reconcile()
    return this.kernel.getMissionControlSnapshot(this.actorScope(actor))
  }

  snapshot(actor = 'lead', reviews?: Map<string, Review>) {
    const view = this.view(actor)
    const now = new Date((this.options.now ?? Date.now)()).toISOString()
    const choice = this.kernel.route(boundedEstimate(this.settings, this.remaining()))
    const { tierA, tierB } = this.host.bridge.capabilities
    const roster = view.roster.map(worker => {
      const live = this.kernel.roster.get(worker.id)
      const task = view.tasks.find(t => t.id === live.task)
      const budget = view.budget && this.ledger.totalsAt({ treeId: this.root.id, runId: this.scope.runId, actorId: worker.id }).spent
      return { actorId: worker.id, role: worker.id === 'lead' ? 'lead' : 'worker', state: worker.state,
        model: worker.route.model, effort: worker.route.effort,
        workspaceMode: view.workspaces.find(w => w.id === worker.id)?.mode ?? 'inherit' as const,
        tokensUsed: budget?.tokens ?? 0, costUsd: budget ? budget.externalCost / 1e6 : null,
        lastActiveAt: new Date(live.heartbeatMs).toISOString(), ...(task && { activeTaskId: task.id }) }
    })
    const edges = view.peers.map(to => ({ from: actor, to, weight: 1, active: true }))
    const nodes = roster.map(w => ({ id: w.actorId, label: w.actorId, state: w.state,
      degree: edges.filter(e => e.from === w.actorId || e.to === w.actorId).length }))
    const tasks = view.tasks.map(row => {
      const task = this.kernel.tasks.get(row.id)
      return { id: row.id, title: row.id, status: row.state, revision: row.revision,
        ...(row.owner && { assigneeId: row.owner }), blockedBy: [...row.blockedBy],
        evidenceIds: task.evidence.filter(r => this.permitted(actor, 'evidence', r.id)).map(r => r.id + '@' + r.version),
        verifierStatus: task.state === 'done' ? 'passed' as const : task.state === 'rejected' ? 'failed' as const : 'pending' as const,
        ...(task.leaseUntil && { leaseExpiresAt: new Date(task.leaseUntil).toISOString() }) }
    })
    const board = view.board.map(post => ({
      id: post.id, channel: post.topic, authorId: post.author, body: post.text,
      ...(post.parent && { threadId: post.parent }), mentions: Array.from(post.text.matchAll(/(?:^|\s)@([\w-]+)/g), m => m[1]),
      evidenceRefs: post.refs.map(ref => ({ receiptId: ref.id + '@' + ref.version, verified: this.owns(post.author, ref) })),
      createdAt: this.postTimes.get(post.id) ?? '',
    }))
    const workspaces = view.workspaces.map(w => {
      const member = this.members.get(this.session(w.id) ?? '')
      const review = w.mode === 'inherit' ? undefined : this.kernel.workspaces!.inspectDiff(w.id)
      if (review && !review.dirty && !review.conflicts && review.fence && review.paths.length) reviews?.set(w.id, review)
      return { workspaceId: w.id, actorId: w.id, mode: w.mode, path: member?.cwd ?? '',
        writeLeases: w.leaseUntil ? this.leasedPaths.get(w.id) ?? [] : [], dirtyFiles: Number(!!review?.dirty),
        mergeState: review?.conflicts ? 'conflict' as const : review?.dirty ? 'dirty' as const
          : this.merges.get(w.id) ?? (review?.paths.length ? 'pending_review' as const : 'clean' as const),
        conflictFiles: review?.conflicts ? review.paths : [] }
    })
    const alerts = view.budget ? this.alerts.slice(-20).map((a, index) => ({
      id: String(index), kind: a.cause === 'deadlock' ? 'deadlock' as const : a.cause === 'stalled' ? 'stall' as const
        : a.cause === 'unacknowledged' ? 'unacked_handoff' as const : a.cause === 'storm' ? 'retry_storm' as const : 'budget_burn' as const,
      severity: this.stopBarrierActive ? 'critical' as const : 'warn' as const, message: a.cause, suggestedAction: a.kind, at: a.at,
    })) : []
    return { schemaVersion: 'mesh-v2.1' as const, sessionId: String(this.root.id), presetId: this.preset, authorized: true,
      generatedAt: now, route: { mode: choice.mode, reason: choice.reason, degreeCeiling: this.settings.degreeCeiling,
        activeDegree: edges.length, autoRouted: this.preference === 'auto' },
      capabilities: { tierA: { preStep: tierA.preStepRejection, modelStream: tierA.modelStreamInterception,
        preTool: tierA.preToolDenialOrApproval, postTool: tierA.postToolBlockOrReplace, batchAppend: tierA.validatedSessionBatch,
        projections: tierA.sessionProjections, remoteControls: this.host.controls },
        tierB: { wholeTurnAtomicRollback: tierB.wholeTurnAtomicRollback, unsupported: [...tierB.unsupported] } },
      roster, topology: { nodes, edges }, tasks, board, workspaces,
      custody: { activeGuards: ['modelStream', 'preTool', 'postTool'], totalRefusals: view.budget ? this.refusals.length : 0,
        recentRefusals: view.budget ? this.refusals.slice(-10) : [], pendingReceipts: view.budget ? this.dispatch.pending().length : 0,
        ackedReceipts: 0 },
      budget: { tokensUsed: view.budget?.spent.tokens ?? 0, tokenCap: view.budget?.limits.tokens ?? 0,
        stepsUsed: view.budget ? this.steps : 0, stepCap: view.budget ? this.settings.maxSteps : 0,
        costMicroUsd: view.budget?.spent.externalCost ?? null, costCapMicroUsd: view.budget?.limits.externalCost ?? null,
        stopBarrierActive: this.stopBarrierActive },
      monitor: { health: alerts.some(a => a.kind === 'deadlock') ? 'deadlocked' as const :
        alerts.some(a => a.kind === 'stall') ? 'stalled' as const : this.stopBarrierActive ? 'budget_capped' as const :
          alerts.length ? 'degraded' as const : 'healthy' as const, alerts } }
  }

  acquire(actor: string, paths: string[]) {
    const until = this.kernel.workspaces!.acquire(actor, paths)
    this.leasedPaths.set(actor, [...paths])
    return until
  }
  refusal(actorId: string, channel: string, code: string) {
    this.lastDenial = code
    this.refusals.push({ actorId, channel, code, at: new Date((this.options.now ?? Date.now)()).toISOString(), detail: '' })
  }
  owns(actor: string, ref: Claim) {
    return this.receipts.get(actor)?.has(claimKey(ref)) === true &&
      (!this.options.readAllowed || this.options.readAllowed(actor, ref) === true)
  }
  private reserve(actorId: string, kind: 'tool' | 'model.request', upperBound: ResourceUsage) {
    const hold = this.ledger.reserve({ scope: { treeId: this.root.id, runId: this.scope.runId, actorId },
      operationId: String(++this.sequence), kind, upperBound, payload: null })
    if (!hold.accepted) throw new Error('limit-exceeded')
    return hold.key
  }
  step(agent: Agent) {
    const actor = this.actor(agent)
    this.kernel.tasks.reconcile()
    const alerts = this.kernel.inspect({ waits: this.options.waits?.() })
    const at = new Date((this.options.now ?? Date.now)()).toISOString()
    this.alerts.push(...alerts.map(a => ({ ...a, at })))
    const model = agent.model.current()
    if (!model || model.provider !== this.provider || !this.allowedRoute({ model: model.model, effort: 'medium' })) return false
    const { maxSteps, tokensPerStep, costPerStep } = this.settings
    if (this.steps >= maxSteps || alerts.some(a => a.kind === 'stop-barrier' ||
        a.cause === 'deadlock' || a.cause === 'stalled')) this.stopBarrierActive = true
    if (this.stopBarrierActive || this.permits.has(agent.id)) return false
    try {
      const key = this.reserve(actor, 'model.request', { ...empty, requests: 1, tokens: tokensPerStep, externalCost: costPerStep })
      this.permits.set(agent.id, key)
      this.steps++
      this.kernel.roster.heartbeat(actor)
      return true
    } catch { this.stopBarrierActive = true; return false }
  }
  async *stream(agent: Agent, source: () => AsyncIterable<StreamChunk>, signal?: AbortSignal) {
    const actor = this.actor(agent)
    const permit = this.permits.get(agent.id)
    if (!permit) throw new Error('step-permit-required')
    this.permits.delete(agent.id)
    let batch: readonly StreamChunk[] | undefined
    const guard = createCustodyGuard({
      maxBytes: 1024 * 1024, current: () => this.actor(agent) === actor,
      owns: ref => this.owns(actor, ref), resolveAlias: parseAlias,
    })
    const { tokensPerStep, costPerStep } = this.settings
    try {
      await guard.stream(source(), chunks => { batch = chunks }, signal)
    } finally {
      const usage = (batch as readonly StreamChunk[] | undefined)?.findLast(c => c.type === 'usage')?.usage
      // DSH reports uncached input and cache reads/writes as disjoint counts.
      const counts = usage ? [usage.inputTokens, usage.outputTokens, usage.cacheReadTokens ?? 0, usage.cacheWriteTokens ?? 0] : []
      const measured = counts.reduce((sum, count) => sum + count, 0)
      const tokens = usage ? usage.totalTokens ?? measured : tokensPerStep
      // Validate the reasoning breakdown without adding it to output a second time.
      if ([...counts, usage?.reasoningTokens ?? 0].some(n => !Number.isSafeInteger(n) || n < 0) ||
        !Number.isSafeInteger(tokens) || tokens < measured || tokens > tokensPerStep) {
        this.stopBarrierActive = true
        this.ledger.settle(permit, { outcome: 'unknown' })
      } else this.ledger.settle(permit, { outcome: batch ? 'success' : 'failed',
        usage: { ...empty, requests: 1, tokens, externalCost: costPerStep } })
    }
    if (!batch) { this.refusal(actor, 'modelStream', denied); throw new Error(denied) }
    for (const chunk of batch as readonly StreamChunk[]) {
      if (!guard.current('stream')) throw new Error(denied)
      yield chunk
    }
    this.kernel.roster.heartbeat(actor, true)
  }

  private refs(input: unknown): Claim[] {
    if (input === undefined) return []
    if (!Array.isArray(input)) throw new Error(denied)
    return input.map(item => typeof item === 'string' ? parseAlias(item) : versions.parse(item))
  }
  private checkEvidence(actor: string, value: unknown, depth = 0) {
    if (depth > 32) throw new Error(denied)
    if (typeof value === 'string') {
      const decoded = value.replace(/\\u([\da-f]{4})/giu, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      const tags = /\[(?:source|artifact|receipt):([^\s@[\]]+)@([^\s@[\]]+)\]/gu
      for (const [, id, version] of decoded.matchAll(tags)) {
        if (!this.owns(actor, { id, version })) throw new Error(denied)
      }
      if (/\[(?:source|artifact|receipt):/u.test(decoded.replace(tags, ''))) throw new Error(denied)
      if (/^\s*[[{]/.test(value)) {
        let nested
        try { nested = JSON.parse(value) } catch { return }
        this.checkEvidence(actor, nested, depth + 1)
      }
    } else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        this.checkEvidence(actor, key, depth + 1)
        if (key === 'refs' || key === 'evidence') {
          if (!this.refs(child).every(ref => this.owns(actor, ref))) throw new Error(denied)
        }
        this.checkEvidence(actor, child, depth + 1)
      }
    }
  }
  private checkWrite(actor: string, name: string, args: unknown) {
    if (/shell|bash|pwsh|powershell|terminal|exec|command/i.test(name)) throw new Error('write-lease-required')
    if (name === 'mesh_patch' || !/write|edit|patch|rename|move|delete|remove|copy|append|create_file/i.test(name)) return
    if (!this.options.write || !this.permitted(actor, 'workspace', actor)) throw new Error('write-denied')
    const taskId = this.taskLeases.get(actor)
    if (taskId) {
      const service = this.host.bridge.agentTeams
      const task = service?.isEnabled(this.root) && service.listTasks(this.root).find(t => t.id === taskId)
      requireLive(task && task.ownerId === this.session(actor) && task.status === 'in_progress'
        && task.revision === this.kernel.tasks.get(taskId).revision)
    }
    const paths: string[] = []
    function collect(item: unknown) {
      if (!item || typeof item !== 'object') return
      for (const [field, value] of Object.entries(item)) {
        if (/path(s)?$|^(file|files|from|to|source|target|destination|dest|src|filename|uri)$/i.test(field)) {
          for (const path of Array.isArray(value) ? value : [value]) {
            if (typeof path !== 'string') throw new Error('unsafe-path')
            paths.push(path)
          }
        } else if (typeof value === 'object') collect(value)
        else if (/patch/i.test(name) && typeof value === 'string') throw new Error('opaque-patch')
      }
    }
    collect(args)
    if (!paths.length) throw new Error('write-lease-required')
    for (const path of paths) this.kernel.workspaces!.authorizeWrite(actor, path)
  }
  checkTool(exec: ToolExecution) {
    const agent = exec.agent!
    const actor = this.actor(agent)
    const initiator = this.ctx.agents.currentInitiator()
    requireLive(!exec.host && (!initiator || initiator === agent))
    const args = exec.arguments as Record<string, unknown>
    const name = exec.name
    if (name.startsWith('mesh_')) requireLive(this.surface(agent).tools.some(t => t.name === name))
    if (/^(team_|task_update|send_message|spawn_agent|fork_agent|subagent)/i.test(name)) throw new Error('native-bypass')
    this.checkWrite(actor, name, args)
    try {
      this.checkEvidence(actor, args)
      if ((/complete|finish/i.test(name) || args.action === 'submit' || args.action === 'complete' || args.kind === 'claim')
        && !this.refs(args.refs ?? args.evidence).length) throw new Error(denied)
    } catch { throw new Error(denied) }
    return actor
  }
  preTool(exec: ToolExecution) {
    const actor = this.checkTool(exec)
    this.tools.set(exec.token, this.reserve(actor, 'tool', { ...empty, derivations: 1 }))
  }
  async postTool(exec: ToolExecution, result: ToolExecutionResult, unchanged: boolean) {
    const key = this.tools.get(exec.token)
    if (!key) return
    this.tools.delete(exec.token)
    this.ledger.settle(key, { outcome: result.isError ? 'failed' : 'success', usage: { ...empty, derivations: 1 } })
    if (result.isError || !unchanged || exec.signal.aborted) return
    const actor = this.actor(exec.agent!)
    this.kernel.roster.heartbeat(actor, true)
    let ref: Claim | undefined
    if (exec.name === 'mesh_open') {
      const address = (exec.arguments as { ref: string }).ref
      const material = this.options.materials?.get(address)
      if (material === undefined || result.value !== JSON.stringify(material)) throw new Error(denied)
      ref = parseAlias(address)
    } else ref = this.options.verifyRead?.(exec, result)
    if (!ref) return
    const claim = versions.parse(ref)
    requireLive(!this.options.readAllowed || this.options.readAllowed(actor, claim) === true)
    const pointer = 'read:' + createHash('sha256').update(claimKey(claim)).digest('hex')
    const delivery = await this.dispatch.send({ actorId: actor, recipient: actor, operationId: String(exec.callId),
      kind: 'board', pointer })
    if (delivery.state === 'delivered') await this.dispatch.mark(actor, delivery.key, 'read')
    else requireLive(delivery.state === 'read')
    this.actor(exec.agent!)
    if (!this.receipts.has(actor)) this.receipts.set(actor, new Map())
    this.receipts.get(actor)!.set(claimKey(claim), claim)
  }

  async execute(agent: Agent, name: string, raw: unknown, signal: AbortSignal) {
    const actor = this.actor(agent)
    const args = z.record(z.string(), z.unknown()).parse(raw)
    switch (name) {
      case 'mesh_look': {
        const view = this.view(actor)
        switch (args.view) {
          case 'peers': return view.peers
          case 'tasks': return view.tasks.filter(row => !args.key || row.id === args.key)
          case 'topic': return view.board.filter(row => !args.key || row.topic === args.key)
          case 'receipt': return [...this.receipts.get(actor)?.values() ?? []].filter(ref => this.owns(actor, ref))
          case 'materials': return [...this.options.materials?.keys() ?? []].filter(key =>
            !this.options.readAllowed || this.options.readAllowed(actor, parseAlias(key)) === true)
          default: throw new Error('invalid-view')
        }
      }
      case 'mesh_open': {
        const key = alias.parse(args.ref)
        const material = this.options.materials?.get(key)
        const ref = parseAlias(key)
        if (material === undefined || (this.options.readAllowed && !this.options.readAllowed(actor, ref))) throw new Error(denied)
        return material
      }
      case 'mesh_task':
        return this.act(agent, actor, actions.parse(args.action), alias.parse(args.id),
          z.int().nonnegative().parse(args.revision), this.refs(args.refs), signal)
      case 'mesh_patch': {
        const task = this.kernel.tasks.get(alias.parse(args.id))
        requireLive(task.owner === actor && task.state === 'in_progress' && task.revision === args.revision)
        const ref = parseAlias(alias.parse(args.patch))
        return this.kernel.board.post(actor, { topic: 'team', text: 'Patch for ' + task.id, kind: 'claim', refs: [ref] })
      }
      case 'mesh_send': {
        const to = alias.parse(args.to)
        const peer = this.session(to)
        const post = this.kernel.board.post(actor, { topic: peer ? 'team' : to, text: z.string().parse(args.text),
          parent: alias.optional().parse(args.parent), refs: this.refs(args.refs),
          ...(peer && { audience: [actor, to] }) })
        await this.wakeMentions(actor, post.id, peer ? to : undefined)
        return { id: post.id }
      }
      case 'mesh_invite': {
        requireLive(agent === this.root)
        const mode = z.enum(['inherit', 'share', 'branch']).optional().parse(args.mode)
        return { id: (await this.invite('spawn', alias.parse(args.brief), mode)).id }
      }
      default: throw new Error('unavailable')
    }
  }

  private async act(agent: Agent, actor: string, action: TaskAction, id: string, revision: number, refs: Claim[], signal?: AbortSignal) {
    const check = () => {
      this.actor(agent)
      requireLive(this.permitted(actor, 'task', id))
    }
    check()
    const service = this.host.bridge.agentTeams
    const native = service?.isEnabled(this.root) ? service.listTasks(this.root).find(task => task.id === id) : undefined
    if (!native || native.revision !== revision) throw new Error('stale-revision')
    const acquire = action === 'claim' && native.writeScopes.length > 0
    if (acquire) {
      requireLive(this.options.write && this.permitted(actor, 'workspace', actor) && !this.taskLeases.has(actor))
      this.acquire(actor, native.writeScopes)
      this.taskLeases.set(actor, id)
    }
    const release = () => {
      this.taskLeases.delete(actor)
      this.leasedPaths.delete(actor)
      this.kernel.workspaces!.release(actor)
    }
    let row
    try {
      row = await this.team.act(agent, actor, action, id, revision, refs, check, signal)
    } catch (error) {
      if (acquire) release()
      throw error
    }
    if (this.taskLeases.get(actor) === id) {
      if (action === 'submit') release()
      if (action === 'renew') this.kernel.workspaces!.renew(actor)
    }
    this.kernel.tasks.reconcile()
    if (action === 'claim') this.kernel.roster.assign(actor, id)
    if (action === 'verify' && row.owner) this.kernel.roster.assign(row.owner, null)
    this.host.publish(this)
    return { id, revision: row.revision, state: row.state }
  }
  /** Host-only independent reviewer, never taken from tool or Remote arguments. */
  verify(id: string, revision: number, reviewer: string) {
    return this.act(this.root, reviewer, 'verify', id, revision, [])
  }

  async invite(provider: 'spawn' | 'fork', brief: string, mode = this.settings.workspaceMode, route = this.initial) {
    this.actor(this.root)
    const agents = this.host.bridge.subagents
    const choice = this.kernel.route(boundedEstimate(this.settings, this.remaining()))
    const id = 'w' + this.members.size
    if (!agents || !this.allowedRoute(route) || choice.mode !== 'mesh' || this.members.size > choice.workers ||
        this.members.size > this.settings.degreeCeiling) throw new Error('route-denied')
    const childId = SessionId(randomUUID())
    const tree = this.kernel.workspaces!.createWorkspace(id, mode)
    this.members.set(childId, { id, cwd: realpathSync.native(tree.cwd) })
    this.kernel.roster.spawn(id, childId, route)
    this.kernel.roster.start(id)
    this.kernel.board.define('team', [...this.members.values()].map(m => m.id))
    try {
      const activation = await agents.startActivation({
        provider, parent: this.root, childId, name: id, label: id, delivery: 'caller', prompt: text(brief),
        ...(provider === 'spawn' && { agentPreset: this.preset }), cwd: tree.cwd, signal: this.lifetime.signal,
        agentOptions: { provider: this.provider, model: route.model, reasoningEffort: ReasoningEffortId(route.effort) },
      })
      const result = activation.result.finally(() => this.idle(childId))
      return { id, childId, result }
    } catch (error) {
      this.kernel.roster.fail(id)
      this.members.delete(childId)
      this.kernel.workspaces!.disposeWorkspace(id)
      throw error
    }
  }
  idle(session: string) {
    const id = this.members.get(session)?.id
    if (id && id !== 'lead' && this.kernel.roster.get(id).state === 'working') this.kernel.roster.sleep(id)
  }
  private async deliver(message: Readonly<Handoff>) {
    if (this.stopBarrierActive || !this.live(this.root)) return 'failed' as const
    const { actorId, recipient, pointer } = message
    if (actorId === recipient && pointer.startsWith('read:')) return 'delivered' as const
    const sender = this.ctx.agents.get(SessionId(this.session(actorId)!))
    if (!sender || !this.live(sender) || !this.host.bridge.subagents) return 'failed' as const
    await this.host.bridge.subagents.sendMessage(sender, SessionId(this.session(recipient)!),
      text('Open board pointer ' + pointer), { signal: this.lifetime.signal })
    return 'delivered' as const
  }
  private async wakeMentions(actor: string, pointer: string, direct?: string) {
    this.postTimes.set(pointer, new Date((this.options.now ?? Date.now)()).toISOString())
    const targets = new Set(this.kernel.processWakes())
    if (direct && direct !== actor) {
      if (this.kernel.roster.get(direct).state === 'waiting') this.kernel.roster.wake(direct)
      targets.add(direct)
    }
    for (const id of targets) {
      const receipt = await this.kernel.handoff(actor, id, pointer, pointer + '-' + id)
      if (receipt.state !== 'delivered') throw new Error('delivery-unconfirmed')
    }
  }

  async control(action: ControlAction, recheck: () => void) {
    recheck()
    const actor = 'lead'
    const target = 'id' in action ? action.id : action.kind === 'postBoard' ? action.post.topic : undefined
    requireLive(!this.stopBarrierActive && this.permitted(actor, action.kind, target))
    if (action.kind === 'switchModel') {
      const worker = this.kernel.roster.get(action.id)
      requireLive(!['failed', 'retired'].includes(worker.state) && this.allowedRoute(action.route))
      const selection = { provider: this.provider, model: action.route.model, reasoningEffort: ReasoningEffortId(action.route.effort) }
      if (action.id === actor) this.root.model.select(selection)
      else {
        const agents = this.host.bridge.subagents
        if (!agents) throw new Error('unavailable')
        await agents.selectModel(SessionId(worker.conversationId), selection,
          { kind: 'ancestor', agent: this.root }, this.lifetime.signal)
        recheck()
      }
    }
    const result = this.kernel.executeControlAction(this.actorScope(actor), action)
    switch (action.kind) {
      case 'stopAll':
        this.stopBarrierActive = true
        this.lifetime.abort()
        break
      case 'approveMerge': this.merges.set(action.id, 'merged'); break
      case 'abortMerge': this.merges.set(action.id, 'aborted'); break
      case 'overrideRoute': this.preference = action.mode; break
      case 'postBoard': {
        const post = this.kernel.board.read(actor, action.post.topic).at(-1)!
        await this.wakeMentions(actor, post.id)
        break
      }
      case 'wake': {
        const session = this.session(action.id)
        const agents = this.host.bridge.subagents
        if (session === this.root.id) this.root.wake()
        else if (session && agents) await agents.sendMessage(this.root, SessionId(session), text('Resume work.'),
          { signal: this.lifetime.signal })
        break
      }
      case 'retire':
      case 'pause': {
        const session = this.session(action.id)
        if (session && session !== this.root.id) this.host.bridge.subagents?.interrupt(SessionId(session),
          { kind: 'ancestor', agent: this.root })
        break
      }
    }
    this.host.publish(this)
    recheck()
    return result
  }
  async close() {
    this.closed = true
    this.lifetime.abort()
    this.kernel.workspaces?.stop()
    await this.wal.close()
  }
}
