import { createHash, randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import { Remote, TypertRemoteService, type PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  ArtifactRef, BudgetVector, FrozenChecklist, MeshV3ControlResult, RoutePriceCard, checkBudgetVector,
  computeAcceptedYield, computeThreeLedgers, parseCandidateOutput, type AttemptUsage, type Criterion,
  type CriterionVerdict, MESH_V3_REMOTE_NAMESPACE, MeshV3WireCommand, MeshV3WireFrame, MeshV3WireSnapshot, type Operation, type Summary,
} from './contracts.ts'
import {
  decide, Rat, solveDinkelbachOptimal, solveOptimalContextChunks,
  type ChunkInput, type DecisionSnapshot, type Plan,
} from './decide.ts'
import { AttemptError, dispatchReasoning, type AllowedRoute, type DriverOptions, type Usage } from './dsh.ts'
import type { Attempt, AuthorityStore, Run } from './store.ts'
import {
  applyControlledEdit, commitReviewedIntegration, computeMergeCandidate, createCandidateWorktree,
  disposeCandidateWorktree, resolveWorkspace, runFrozenChecks,
  type CandidateOptions, type CandidateWorktree, type MergeCandidate,
} from './workspace.ts'

export const meshV3Boundary = Object.freeze({ tier: 'B', wholeTurnAtomicRollback: false } as const)

export interface MeshV3Route {
  tier: 'flash' | 'pro'
  route: AllowedRoute
  price: RoutePriceCard
  max: BudgetVector
  pass: Rat
  missRisk: Rat
  tokens: number
}

/** All fields are supplied by the local host. No RPC may choose a path, verifier or price. */
export interface MeshV3Options {
  workspaceId: string
  directory: string
  session: DriverOptions['session']
  budget: BudgetVector
  deadlineMs: number
  policyVersion: string
  minPass: Rat
  maxMissRisk: Rat
  calibrationPairs: number
  kind: DecisionSnapshot['kind']
  replay: Omit<ChunkInput, 'k'>
  routes: readonly MeshV3Route[]
  targets: CandidateOptions['targets']
  checks: CandidateOptions['checks']
  criteria: readonly (Pick<Criterion, 'criterionId' | 'effectId' | 'checkId' | 'dependsOn'> & {
    mandatory?: boolean
  })[]
  materials: DriverOptions['request']['materials']
  owned(): ReadonlyMap<string, ArtifactRef>
  onEvent?(event: 'lease' | 'recheck' | 'write' | 'review' | 'cas'): void
}

const empty = { tokens: 0, microUsd: 0, requests: 0 }
const exact = ({ tokens, microUsd, requests }: BudgetVector) =>
  ({ tokens: BigInt(tokens), microUSD: BigInt(microUsd), requests: BigInt(requests) })
const decimal = (r: Rat) => Number(r.n) / Number(r.d)
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function weightRat(weight: number) {
  const [mantissa, exp = '0'] = weight.toString().split('e')
  const [whole, fraction = ''] = mantissa.split('.')
  const shift = Number(exp) - fraction.length
  return new Rat(BigInt(whole + fraction) * 10n ** BigInt(Math.max(0, shift)), 10n ** BigInt(Math.max(0, -shift)))
}
function requireTrue(condition: unknown, code = 'invalid'): asserts condition {
  if (!condition) throw new Error(code)
}

function selectPlan(options: MeshV3Options, checklist: readonly Criterion[], allowed: string[], run: Run) {
  const { deadlineMs: deadline, replay, kind, policyVersion, calibrationPairs } = options
  const { chunks, cost } = solveOptimalContextChunks({ ...replay, k: checklist.length })
  const eligible = options.routes.filter(x => allowed.includes(x.tier) && !x.route.hiddenRetries &&
    x.pass.cmp(options.minPass) >= 0 && x.missRisk.cmp(options.maxMissRisk) <= 0 &&
    checkBudgetVector(run.settled, run.held, x.max, empty, run.budget) &&
    (calibrationPairs >= 30 || x.tier === (kind === 'public-mechanical' ? 'flash' : 'pro')))
  requireTrue(eligible.length, 'unavailable')
  const weight = checklist.reduce((v, c) => v.add(weightRat(c.weight)), new Rat(0))
  const menu = eligible.map(x => ({ id: x.tier, Y: weight.mul(x.pass), T: new Rat(BigInt(x.tokens) + cost) }))
  const { policy, shadowPrice } = solveDinkelbachOptimal([menu])
  const caps = exact(run.budget)
  const plan = decide({
    actions: eligible.map(x => ({
      id: x.tier, workKey: 'edit', tier: x.tier, stage: 'execute', authorized: true, evidenceReady: true,
      writes: Object.values(options.targets), logical: [], deadline, criticalPath: 0, newMax: exact(x.max),
    })),
    baseline: policy, forecast(ids) {
      const route = eligible.find(x => x.tier === ids[0])!
      return { pass: route.pass, missRisk: route.missRisk, costMicros: new Rat(route.max.microUsd),
        criticalPath: 0, unheldMandatoryTail: exact(empty) }
    },
    settled: exact(run.settled), held: exact(run.held), now: Date.now(), taskClass: kind, risk: 'edit',
    kind, calibrationPairs, availableSlots: 1,
  }, {
    maxTokens: caps.tokens, maxMicros: caps.microUSD, maxRequests: caps.requests, deadline,
    minPassByClass: { [kind]: options.minPass }, maxMissByRisk: { edit: options.maxMissRisk },
    allowedRoutes: eligible.map(x => x.tier), maxParallel: 1, policyVersion, rho: shadowPrice,
  })
  const selected = eligible.find(x => x.tier === plan.ids[0])
  requireTrue(selected && plan.ids.length === 1, 'unavailable')
  return { selected, plan, chunks }
}

function measuredUsage(u: Usage, reasoningTokens?: number): AttemptUsage | undefined {
  if (u.usageCoverage === 'missing') return
  if (u.usageCoverage === 'total_only') return { totalTokens: u.totalTokens }
  return { uncachedInput: u.U, cacheRead: u.H, cacheWrite: u.W, output: u.O, totalTokens: u.totalTokens,
    ...(reasoningTokens !== undefined && { reasoningTokens }) }
}

type Access = () => boolean
type ReadReview = { id: string, rev: number, expectedRev: number, epoch: number }
type OperationRecord = { binding: string, answer: Promise<MeshV3ControlResult> }

/** One ephemeral edit and one joint acceptance per root. The SQLite authority is shared by all roots. */
export class MeshV3Controller {
  readonly id = randomUUID()
  private readonly options: MeshV3Options
  private readonly abort = new AbortController()
  private readonly listeners = new Set<() => void>()
  private readonly operations = new Map<string, OperationRecord>()
  private readonly workspace: ReturnType<typeof resolveWorkspace>
  private checklist: readonly Criterion[] = []
  private verdicts: CriterionVerdict[] = []
  private attempt?: Attempt
  private route?: MeshV3Route
  private plan?: Plan
  private chunks?: number[]
  private usage?: AttemptUsage
  private tree?: CandidateWorktree
  private review?: MergeCandidate
  private reviewId?: string
  private allowed: string[]
  private activeAuth?: Access
  private evidence?: string
  private started = false
  private failed = false
  private staleRejects = 0
  private leaseConflicts = 0
  private sleepCalls = 0
  private revision = 0
  private closed = false

  constructor(readonly ctx: Context, readonly root: Agent, readonly cwd: string,
    private readonly store: AuthorityStore, options: MeshV3Options) {
    requireTrue(options.session !== root.session && ctx.sessions.get(options.session.id) === options.session)
    this.workspace = resolveWorkspace(cwd)
    this.allowed = options.routes.map(x => x.tier)
    requireTrue(this.allowed.length > 0 && new Set(this.allowed).size === this.allowed.length &&
      options.criteria.length === new Set(options.criteria.map(x => x.criterionId)).size &&
      Object.keys(options.targets).length && options.checks.files.length &&
      options.deadlineMs > Date.now() && options.materials.length)
    this.options = {
      ...options, targets: { ...options.targets }, replay: { ...options.replay },
      materials: structuredClone(options.materials), criteria: structuredClone(options.criteria),
      checks: { ...options.checks, files: [...options.checks.files] }, budget: BudgetVector.parse(options.budget),
      routes: options.routes.map(x => {
        requireTrue(x.price.routeId === x.tier && Number.isSafeInteger(x.tokens) && x.tokens > 0 &&
          x.max.requests === 1 && x.max.tokens >= x.route.maxOutputTokens && !x.route.hiddenRetries)
        return { ...x, route: { ...x.route }, price: RoutePriceCard.parse(x.price), max: BudgetVector.parse(x.max) }
      }),
    }
  }

  private get run() { return this.store.getRun(this.id) }
  get epoch() { return this.started ? this.run.epoch : 1 }
  get rev() { return this.revision }
  get live() { return !this.closed }
  get workspaceId() { return this.options.workspaceId }

  watch(notify: () => void) {
    this.listeners.add(notify)
    return () => { this.listeners.delete(notify) }
  }

  private changed() {
    this.revision++
    for (const notify of this.listeners) notify()
  }

  private checkEvidence() {
    const owned = this.options.owned()
    const refs = this.options.materials.map(m => {
      const ref = ArtifactRef.safeParse(owned.get(m.id)).data
      requireTrue(ref && ref.version === m.version && ref.scope === this.workspaceId, 'evidence-not-owned')
      return ref
    })
    const fingerprint = digest(refs)
    requireTrue(!this.evidence || this.evidence === fingerprint, 'evidence-not-owned')
    this.evidence = fingerprint
    return owned
  }

  canRead() {
    if (!this.live) return false
    if (!this.started) return true
    try { this.checkEvidence(); return true } catch { return false }
  }

  private guard() {
    requireTrue(this.live && this.activeAuth?.() && !this.abort.signal.aborted, 'forbidden')
    this.checkEvidence()
    const attempt = this.attempt!
    this.store.assertLease(attempt.attemptId, attempt.fence)
  }

  private meter(y: number) {
    const route = this.route
    const attempts = this.attempt && route && this.attempt.state !== 'released' ? [{
      attemptId: this.attempt.attemptId, routeId: route.price.routeId,
      priceVersion: route.price.priceVersion, usage: this.usage,
    }] : []
    return computeThreeLedgers([{ runId: this.id, acceptedYield: y, toolMicroUsd: 0, computeMicroUsd: 0,
      attempts }], route ? [route.price] : [])
  }

  private state() {
    if (!this.started) return 'idle'
    const state = this.run.state
    if (state !== 'active') return state
    if (this.attempt?.state === 'unknown') return 'unresolved'
    if (this.failed) return 'blocked'
    return this.review ? 'waiting' : 'running'
  }

  private actions(): Operation[] {
    const state = this.state()
    if (state === 'idle') return ['start']
    if (state === 'completed' || state === 'stopped' || state === 'stopping') return []
    if (state === 'unresolved' || state === 'blocked') return this.run.state === 'active' ? ['stop'] : []
    const actions: Operation[] = ['stop', 'abort']
    if (this.allowed.length > 1) actions.push('restrictRoute')
    if (state === 'paused') actions.push('resume')
    else if (this.review) actions.push('pause', 'approve')
    return actions
  }

  view(): Pick<MeshV3WireSnapshot, 'summary' | 'items'> {
    const state = this.state()
    const now = Date.now()
    const acceptedWeight = this.checklist.length ? computeAcceptedYield(this.checklist, this.verdicts, now) : 0
    const eligibleWeight = this.checklist.reduce((v, c) => v + c.weight, 0)
    const reverted = new Set(this.verdicts.filter(v => v.revertedAtMs !== undefined).map(v => v.criterionId))
    const valid = new Map<string, boolean>()
    const retained = (id: string): boolean => {
      if (!valid.has(id)) valid.set(id, !reverted.has(id) &&
        this.checklist.find(c => c.criterionId === id)!.dependsOn.every(retained))
      return valid.get(id)!
    }
    const items = this.checklist.map(c => {
      const dependenciesValid = c.dependsOn.every(retained)
      const status = reverted.has(c.criterionId) ? 'reverted' : !dependenciesValid ? 'blocked' :
        state === 'completed' ? 'accepted' : this.failed ? 'failed' : 'pending'
      return { id: c.criterionId, weight: c.weight, depends: [...c.dependsOn], dependenciesValid,
        revertWindow: 'none' as const, status }
    })
    const meter = this.meter(acceptedWeight)
    const u = this.usage && 'uncachedInput' in this.usage ? this.usage : undefined
    const inputs = u && u.uncachedInput + u.cacheRead + u.cacheWrite
    const heldBudget = this.started ? this.run.held : empty
    const p = this.plan
    const summary: Summary = {
      runId: this.started ? this.id : '', state, partial: false, actions: this.actions(), allowedRoutes: [...this.allowed],
      acceptedWeight, eligibleWeight, revertedWeight: reverted.size ? eligibleWeight - acceptedWeight : 0,
      failedCount: items.filter(x => x.status === 'failed').length, blockedCount: items.filter(x => x.status === 'blocked').length,
      attempts: Number(!!this.attempt && this.attempt.state !== 'released'), unknownCount: Number(this.attempt?.state === 'unknown'),
      readyCount: 0, activeCount: Number(state === 'running'), sleepCalls: this.sleepCalls, staleRejects: this.staleRejects,
      leaseConflicts: this.leaseConflicts, boundary: meshV3Boundary,
      reviewOutcome: this.review ? 'pending' : this.failed ? 'failed' : state === 'completed' ? 'passed' : 'none',
      heldBudget, held: heldBudget.tokens, uncached: u?.uncachedInput ?? null, read: u?.cacheRead ?? null,
      write: u?.cacheWrite ?? null, output: u?.output ?? null, reasoningTokens: u?.reasoningTokens,
      total: meter.rawTokens, usageCoverage: meter.usageCoverage, costCoverage: meter.totalMicroUsd === null ? 0 : 1,
      ...(meter.rawTokens === null && { totalRange: [0, heldBudget.tokens] as [number, number] }),
      equivalentTokens: meter.equivalentTokens, observedCost: meter.totalMicroUsd === null ? null : meter.totalMicroUsd / 1e6,
      priceVersion: this.route?.price.priceVersion, hitShare: inputs ? u!.cacheRead / inputs : null,
      ...(p && { tier: p.tier === 'flash' ? 1 : 2, modelVersion: this.route?.route.model, stage: p.stage,
        policyVersion: p.policyVersion, reason: p.reason, rho: decimal(p.shadowPrice), chunks: this.chunks,
        predictedDeltaY: decimal(p.predictedDeltaY), predictedDeltaT: decimal(p.predictedDeltaT), scoreLCB: decimal(p.scoreLCB) }),
      ...(this.review && { review: { id: this.reviewId!, rev: this.rev, checksVersion: this.review.checksVersion,
        changeSummary: '已通过联合检查 · ' + this.review.paths.length + ' 项受控修改 · ' + this.review.tree } }),
    }
    return { summary, items }
  }

  revert(criterionId: string) {
    const verdict = this.verdicts.find(v => v.criterionId === criterionId)
    requireTrue(verdict && this.state() === 'completed')
    if (verdict.revertedAtMs === undefined) {
      verdict.revertedAtMs = Date.now()
      this.changed()
    }
  }

  private async start(command: Extract<MeshV3WireCommand, { type: 'start' }>, access: Access) {
    const o = this.options
    this.checkEvidence()
    const { base, repoKey } = this.workspace
    const selectedIds = new Set(command.args.criteria.map(c => c.id))
    requireTrue(o.criteria.every(c => !c.mandatory || selectedIds.has(c.criterionId)))
    this.checklist = FrozenChecklist.parse(command.args.criteria.map(({ id, weight }) => {
      const c = o.criteria.find(item => item.criterionId === id)
      requireTrue(c)
      return { criterionId: id, effectId: c.effectId, checkId: c.checkId, dependsOn: c.dependsOn,
        weight, targetVersion: base, criteriaVersion: o.checks.version,
        deadlineMs: o.deadlineMs, revertWindowMs: 0 }
    }))
    requireTrue(access(), 'forbidden')
    const run = this.store.createRun({
      runId: this.id, repoKey, baseline: base, target: 'refs/mesh-v3/' + this.id + '/integration',
      policyVersion: o.policyVersion, budget: o.budget,
      criteria: this.checklist.map(c => ({ criterionId: c.criterionId, weight: c.weight, checks: [c.checkId] })),
    })
    this.started = true
    this.activeAuth = access
    try {
      const { selected, plan, chunks } = selectPlan(o, this.checklist, this.allowed, run)
      this.plan = plan
      this.chunks = chunks
      this.route = selected
      const { route, price, max } = selected
      const workId = 'edit'
      this.store.addWork(this.id, { workId, scope: o.workspaceId, deadline: o.deadlineMs,
        writes: Object.values(o.targets).map(path => ({ path })) }, run.rev, run.epoch)
      let offset = 0
      const groups = chunks.map(size => this.checklist.slice(offset, offset += size)
        .map(c => ({ criterion: c.criterionId, check: c.checkId, weight: c.weight })))
      const attemptId = randomUUID()
      const request: DriverOptions['request'] = {
        attemptId, opId: randomUUID(), reservationId: randomUUID(),
        provider: route.provider, model: route.model, maxOutputTokens: route.maxOutputTokens,
        materials: [...o.materials, { id: 'checklist', version: 'v1', family: route.family, visibility: 'public',
          text: JSON.stringify({ groups, targets: Object.keys(o.targets) }) }],
      }
      requireTrue(access(), 'forbidden')
      this.attempt = this.store.admitPlan(this.id, {
        attemptId, audience: o.workspaceId, payloadDigest: digest(request), route: selected.tier,
        priceVersion: price.priceVersion, outputLimit: request.maxOutputTokens, expiry: o.deadlineMs,
        max, unheldMandatoryTail: empty, work: [{ workId, rev: 1 }],
      }, this.run.rev, run.epoch, request.opId)
      o.onEvent?.('lease')
      this.changed()
      this.guard()
      const response = await dispatchReasoning(this.ctx, {
        session: o.session, allowedRoutes: [route], request, signal: this.abort.signal,
        recheckAuth: (_, phase) => {
          this.guard()
          requireTrue(this.allowed.includes(selected.tier), 'forbidden')
          if (phase === 'stream') {
            requireTrue(this.state() === 'running', 'forbidden')
            this.store.markDispatching(attemptId)
            this.attempt = this.store.getAttempt(attemptId)
          }
          return true
        },
        onDispatch: () => {
          if (this.state() === 'waiting') this.sleepCalls++
        },
      })
      this.usage = measuredUsage(response.usage, response.reasoningTokens)
      const candidate = response.candidate
      this.guard()
      const owned = this.checkEvidence()
      const local = new Map(o.materials.map(m => [m.id, owned.get(m.id)!]))
      if ('type' in candidate && 'evidence' in candidate) {
        for (const key of candidate.evidence) requireTrue(local.has(key), 'evidence-not-owned')
      }
      // Check every D1 reference, even for outputs that cannot cause an edit.
      const edit = parseCandidateOutput('kind' in candidate ? candidate : candidate.type === 'edit' ? {
        kind: 'edit', targetAlias: candidate.target, range: { start: candidate.start, end: candidate.end },
        baseObject: candidate.baseObject, text: candidate.text,
      } : undefined, local)
      requireTrue(edit.kind === 'edit' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(edit.baseObject) &&
        Object.hasOwn(o.targets, edit.targetAlias))
      this.settle(true)
      this.guard()
      const { fence, epoch } = this.attempt
      this.tree = createCandidateWorktree({
        repo: this.cwd, directory: o.directory, runId: this.id, epoch, workRev: 1, fence, base,
        targets: o.targets, checks: o.checks,
        verifyLease: probe => {
          this.guard()
          const tree = this.tree
          return !!tree && tree.repoKey === repoKey && tree.root === probe.root && probe.runId === this.id &&
            probe.epoch === epoch && probe.workRev === 1 && probe.fence === fence &&
            Object.values(o.targets).includes(probe.target)
        },
      })
      o.onEvent?.('recheck')
      applyControlledEdit(this.tree, { type: 'edit', target: edit.targetAlias, baseObject: edit.baseObject,
        ...edit.range, text: edit.text })
      o.onEvent?.('write')
      const review = computeMergeCandidate(this.tree)
      this.guard()
      this.store.stageEdit(attemptId, { artifactId: attemptId, version: 1, workId,
        digest: digest(review), tree: review.tree })
      try { runFrozenChecks(this.tree, review) }
      catch (err) {
        this.verdict(err instanceof Error && err.message === 'failed-check' ? 'failed_check' : 'check_unavailable')
        throw err
      }
      this.guard()
      this.verdict('checked')
      this.review = review
      this.reviewId = randomUUID()
      o.onEvent?.('review')
    } catch (error) {
      this.failed = true
      if (error instanceof Error && error.message === 'lease-conflict') this.leaseConflicts++
      if (error instanceof AttemptError) this.usage = measuredUsage(error.usage)
      if (this.attempt) {
        const { attemptId } = this.attempt
        const state = this.store.getAttempt(attemptId).state
        if (state === 'reserved' && !(error instanceof Error && error.message === 'durable-flush-unconfirmed')) {
          this.store.releaseHold(attemptId)
        } else if (state === 'reserved' || state === 'dispatching') {
          try { this.settle(false) } catch { this.store.markUnknown(attemptId) }
        }
        this.attempt = this.store.getAttempt(attemptId)
        this.drain()
      }
      throw error
    } finally {
      this.activeAuth = undefined
      this.changed()
    }
  }

  private settle(retainLease: boolean) {
    const meter = this.meter(0)
    requireTrue(this.usage && meter.rawTokens !== null && meter.totalMicroUsd !== null, 'unavailable')
    this.attempt = this.store.settleAttempt(this.attempt!.attemptId, {
      tokens: meter.rawTokens, microUsd: meter.totalMicroUsd, requests: 1,
    }, [], { usage: this.usage, price: this.route!.price, retainLease })
  }

  private verdict(status: Parameters<AuthorityStore['recordVerdict']>[1]['status']) {
    const { rev, epoch } = this.run
    this.store.recordVerdict(this.id, { artifactId: this.attempt!.attemptId, version: 1, status }, rev, epoch)
  }

  private drain() {
    if (!this.attempt) return
    const a = this.store.getAttempt(this.attempt.attemptId)
    if (a.drainState === 'released') return
    if (a.state === 'settled') this.store.finishEdit(a.attemptId)
    else if (a.state === 'quarantined') this.store.confirmDrained(a.attemptId)
  }

  private approve(opId: string, access: Access) {
    const review = this.review!
    const tree = this.tree!
    const { attemptId } = this.attempt!
    this.activeAuth = access
    try {
      this.guard()
      const evidence = this.store.getArtifact(this.id, attemptId, 1)
      requireTrue(evidence.status === 'checked' && !evidence.invalidated && evidence.digest === digest(review) &&
        evidence.tree === review.tree && digest(computeMergeCandidate(tree)) === evidence.digest, 'conflict')
      this.store.recordPublication(attemptId, opId, review.target)
      const commit = commitReviewedIntegration(tree, review)
      this.store.recordPublication(attemptId, opId, review.target, commit)
      const deliveredAtMs = Date.now()
      this.verdict('integrated')
      this.verdict('accepted')
      this.drain()
      const { rev, epoch } = this.run
      this.store.setRunState(this.id, 'completed', rev, epoch)
      this.verdicts = this.checklist.map(({ criterionId, criteriaVersion, targetVersion, checkId }) =>
        ({ criterionId, criteriaVersion, targetVersion, checkId, deliveredAtMs, accepted: true }))
      this.options.onEvent?.('cas')
      disposeCandidateWorktree(tree)
    } catch (error) {
      this.failed = true
      if (error instanceof Error && ['stale-review', 'integration-cas-failed', 'stale-target', 'merge-conflict', 'empty-merge'].includes(error.message)) {
        throw new Error('conflict')
      }
      throw error
    } finally {
      this.review = undefined
      this.activeAuth = undefined
      this.changed()
    }
  }

  private stop() {
    if (!this.started || !['active', 'paused'].includes(this.run.state)) return
    const { rev, epoch } = this.run
    this.store.advanceEpochAndStop(this.id, rev, epoch)
    this.abort.abort()
    this.review = undefined
    this.drain()
    this.changed()
  }

  close() {
    this.closed = true
    // A disappearing preset cannot wait for the adapter to acknowledge cancellation.
    // Freeze its dispatch before the root's store authorization is detached.
    if (this.attempt && this.store.getAttempt(this.attempt.attemptId).state === 'dispatching') {
      this.store.markUnknown(this.attempt.attemptId)
    }
    this.stop()
    for (const notify of this.listeners) notify()
  }

  control(command: MeshV3WireCommand, access: Access, viewer: string, read?: ReadReview) {
    const { opId, sessionId } = command
    const binding = digest([viewer, command])
    const result = (code?: string): MeshV3ControlResult => MeshV3ControlResult.parse({
      sessionId, opId, runId: this.started ? this.id : null, epoch: this.epoch, rev: this.rev,
      ok: !code, ...(code && { code }), ...(code === 'conflict' && { status: 409 }),
    })
    const prior = this.operations.get(opId)
    if (!access() || sessionId !== this.root.id) return Promise.resolve(result('forbidden'))
    if (prior) return prior.binding === binding ? prior.answer : Promise.resolve(result('conflict'))
    const execute = async () => {
      try {
        const { type, expectedRev, epoch, runId } = command
        requireTrue(access(), 'forbidden')
        requireTrue(epoch === this.epoch && expectedRev === this.rev && runId === (this.started ? this.id : ''), 'conflict')
        requireTrue(this.actions().includes(type), type === 'approve' ? 'conflict' : 'invalid')
        switch (command.type) {
          case 'start': await this.start(command, access); break
          case 'stop': case 'abort': this.stop(); break
          case 'pause': case 'resume':
            this.store.setRunState(this.id, type === 'pause' ? 'paused' : 'active', this.run.rev, epoch)
            this.changed()
            break
          case 'restrictRoute': {
            const routes = command.args.allowedRoutes
            requireTrue(routes.length < this.allowed.length && routes.every(x => this.allowed.includes(x)))
            this.allowed = routes
            this.changed()
            break
          }
          case 'approve':
            requireTrue(read && read.id === command.args.reviewId && read.rev === command.args.reviewRev &&
              read.expectedRev === expectedRev && read.epoch === epoch && this.reviewId === read.id &&
              read.rev === this.rev, 'conflict')
            this.approve(opId, access)
            break
        }
        return result()
      } catch (error) {
        const code = error instanceof Error ? error.message : ''
        if (code === 'conflict') this.staleRejects++
        return result(['conflict', 'forbidden', 'evidence-not-owned', 'invalid'].includes(code) ? code : 'unavailable')
      }
    }
    const answer = Promise.resolve().then(execute)
    this.operations.set(opId, { binding, answer })
    return answer
  }
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

interface Viewer {
  run: MeshV3Controller
  binding: string
  scopeId: string
  cursorEpoch: number
  cursors: Map<number, string>
  read?: { id: string, rev: number, expectedRev: number, epoch: number }
}

export class MeshV3Controls extends TypertRemoteService {
  static inject = ['meshV3', 'sessions', 'remoteAccess']
  private readonly viewers = new WeakMap<PeerScope, Map<string, Viewer>>()
  constructor(ctx: Context) { super(ctx, 'meshV3Controls', { namespace: MESH_V3_REMOTE_NAMESPACE }) }

  private access(sessionId: string) {
    const call = this.ctx.invocation
    if (!call || call.service !== 'meshV3Controls' || call.signal.aborted || call.peer.signal.aborted ||
      call.peer.principal.kind !== 'owner') throw new Error('forbidden')
    const { peer, signal } = call
    const source = this.ctx.get('meshV3Authority')
    const grant = source?.connectionOf(peer)
    const current = source?.currentEpochs(peer)
    const run = this.ctx.meshV3.find(sessionId)
    const session = this.ctx.sessions.get(SessionId(sessionId))
    const map = this.viewers.get(peer) ?? new Map<string, Viewer>()
    this.viewers.set(peer, map)
    if (!run || !run.canRead() || !source || !session || run.root.session !== session || !grant?.subjectId || !current ||
      !this.ctx.remoteAccess.allows({ kind: 'session', id: session.id }) ||
      grant.origin !== 'local' || !grant.sessions.has(sessionId) || grant.workspaceId !== run.workspaceId ||
      grant.cwd !== run.cwd || ![grant.loginEpoch, grant.grantEpoch].every(x => Number.isSafeInteger(x) && x >= 0) ||
      grant.loginEpoch !== current.loginEpoch || grant.grantEpoch !== current.grantEpoch) {
      map.delete(sessionId)
      throw new Error('forbidden')
    }
    const binding = JSON.stringify([grant.subjectId, grant.loginEpoch, grant.grantEpoch])
    let viewer = map.get(sessionId)
    if (viewer?.run !== run || viewer.binding !== binding) {
      viewer = { run, binding, scopeId: randomUUID(), cursorEpoch: run.epoch, cursors: new Map() }
      map.set(sessionId, viewer)
    }
    const recheck = () => {
      try { return this.access(sessionId).viewer === viewer }
      catch { return false }
    }
    return { run, viewer, recheck, signal, peer, source }
  }

  private project(viewer: Viewer) {
    const { run, scopeId, cursors } = viewer
    const { rev, epoch } = run
    if (viewer.cursorEpoch !== epoch) {
      viewer.cursorEpoch = epoch
      viewer.read = undefined
      cursors.clear()
    }
    const cursor = cursors.get(rev) ?? randomUUID()
    cursors.set(rev, cursor)
    return MeshV3WireSnapshot.parse({ scopeId, cursor, rev, epoch, ...run.view() })
  }

  @Remote({ resources: { session: sessionId => SessionId(sessionId) } })
  snapshot(sessionId: string) {
    try {
      const { viewer, recheck } = this.access(sessionId)
      const view = this.project(viewer)
      if (!recheck()) return null
      const review = view.summary.review
      viewer.read = review && view.summary.actions.includes('approve') ?
        { id: review.id, rev: review.rev, expectedRev: view.rev, epoch: view.epoch } : undefined
      return view
    } catch { return null }
  }

  @Remote({ resources: { session: sessionId => SessionId(sessionId) } })
  async control(sessionId: string, runId: string, expectedRev: number, epoch: number, opId: string,
    type: Operation, args: MeshV3WireCommand['args']) {
    try {
      const { run, viewer, recheck } = this.access(sessionId)
      const command = MeshV3WireCommand.safeParse({ sessionId, runId, expectedRev, epoch, opId, type, args })
      if (!command.success) return MeshV3ControlResult.parse({ ok: false, sessionId, opId,
        runId: runId || null, rev: run.rev, epoch: run.epoch, code: 'invalid' })
      const result = await run.control(command.data, recheck, viewer.scopeId, viewer.read)
      return recheck() ? result : null
    } catch { return null }
  }

  @Remote({ mode: 'stream', resources: { session: sessionId => SessionId(sessionId) } })
  async *subscribe(sessionId: string, cursor: string) {
    try {
      const { run, viewer, recheck, signal, peer, source } = this.access(sessionId)
      const start = [...viewer.cursors].find(([, value]) => value === cursor)
      if (!start || viewer.cursorEpoch !== run.epoch) return
      let [last] = start
      let pending = deferred()
      const wake = () => pending.resolve()
      const remove = run.watch(wake)
      const revoke = source.watch(peer, wake)
      signal.addEventListener('abort', wake)
      peer.signal.addEventListener('abort', wake)
      try {
        while (recheck()) {
          if (run.rev !== last) {
            const view = this.project(viewer)
            const frame = MeshV3WireFrame.parse({ ...view, prevCursor: cursor })
            if (!recheck()) return
            last = view.rev
            cursor = view.cursor
            yield frame
            continue
          }
          await pending.promise
          pending = deferred()
        }
      } finally {
        signal.removeEventListener('abort', wake)
        peer.signal.removeEventListener('abort', wake)
        remove()
        revoke()
      }
    } catch { return }
  }
}
