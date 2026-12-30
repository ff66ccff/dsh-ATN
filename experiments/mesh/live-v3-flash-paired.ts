/** One fixed paired run. Only aggregate counters and host verdicts leave the private scratch home. */
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { MessageId, type GenerateOptions, type ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore, { Session } from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import { computeAcceptedYield, computeThreeLedgers, FrozenChecklist } from '../../src/mesh/v3/contracts.ts'
import { Rat, solveDinkelbachOptimal, solveOptimalContextChunks } from '../../src/mesh/v3/decide.ts'
import { dispatchReasoning, parseCandidate, type Candidate, type DriverOptions } from '../../src/mesh/v3/dsh.ts'
import { AuthorityStore, type Attempt } from '../../src/mesh/v3/store.ts'
import {
  applyControlledEdit, commitReviewedIntegration, computeMergeCandidate, createCandidateWorktree,
  disposeCandidateWorktree, resolveWorkspace, runFrozenChecks, type ControlledEdit,
} from '../../src/mesh/v3/workspace.ts'
import { checkFile, tasks, type Unit } from './live-v3-flash-corpus.ts'
import {
  canRunPaired, exchange, guarded, ledger, scoreCell, type Ledger, type probe, type Route, type Runtime,
} from './live-v3-flash-experiment.ts'

const arms = ['solo', 'team-v2', 'clean-slate-v3'] as const
type Arm = typeof arms[number]
type Material = DriverOptions['request']['materials'][number]
type Smoke = Awaited<ReturnType<typeof probe>>
type Call = {
  unit: string, repair: boolean, posts: number, status: number | null, blocked: number,
  finish: string, code: string | null, usage: Ledger | null, ms: number, failedChecks: number[] | null,
}
const limit = 1024
const family = 'hy'
const tools = ['claim_task', 'send_message', 'handoff'].map(name => ({
  name, description: 'Coordinate assigned TypeScript work with the team. Include the complete message and target worker.',
  parameters: { type: 'object', properties: { worker: { type: 'string' }, message: { type: 'string' } },
    required: ['worker', 'message'], additionalProperties: false },
}))
const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const blob = (s: string) => createHash('sha1').update('blob ' + Buffer.byteLength(s) + '\0' + s).digest('hex')
const material = (id: string, text: string, version = 'v1'): Material =>
  ({ id, version, text, visibility: 'public', family })

function assignment(unit: Unit) {
  const edit: ControlledEdit = { type: 'edit', target: unit.id, baseObject: blob(unit.initial),
    start: 0, end: unit.initial.length, text: '' }
  return { edit, prompt: JSON.stringify({
    file: unit.id + '.ts', spec: unit.spec, initial: unit.initial, edit,
    instruction: 'Return ONLY the edit JSON object above. Copy every field exactly except text. Set text to the ' +
      'whole replacement TypeScript file with the named export. Pure code, no I/O, no dependencies except a ' +
      'specified sibling module. No markdown, tools, or explanation.',
  }) }
}

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.autocrlf=false',
    '-c', 'commit.gpgSign=false', '-c', 'user.name=Mesh', '-c', 'user.email=mesh@example.invalid', ...args],
  { cwd, stdio: 'pipe', windowsHide: true, encoding: 'utf8', timeout: 30000 }).trim()
}

// Only the native runtime prepares and streams. Observe usage before D4 normalizes partial
// cache counters to total_only, including for rejected candidates and unsuccessful finishes.
function observe(llm: Runtime, route: Route, call: Call): Runtime {
  return {
    listModels: id => llm.listModels(id), listProviders: () => llm.listProviders(),
    resolveModelInfo: (...args) => llm.resolveModelInfo(...args),
    async prepareCall(config, signal) {
      if (config.provider !== route.provider || config.model !== route.model || config.maxTokens !== limit) {
        throw Error('route-drift')
      }
      const prepared = await llm.prepareCall(config, signal)
      return { ...prepared, async *stream(options) {
        for await (const chunk of prepared.stream(options)) {
          if (chunk.type === 'usage') call.usage = ledger(chunk.usage)
          if (chunk.type === 'finish') call.finish = chunk.reason.kind
          yield chunk
        }
      } }
    },
  }
}

// Give D4 a durable, independent DSH Session for exactly one reservation.
async function cleanCall(runtime: Runtime, dir: string, db: AuthorityStore, a: Attempt,
  request: DriverOptions['request'], signal: AbortSignal, reasoningEffort?: ReasoningEffortId) {
  const ctx = new Context()
  ctx.baseUrl = import.meta.url
  ctx.logger.exporter({ export() {} })
  try {
    ctx.provide('llm', runtime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(Jsonl, { root: join(dir, a.attemptId), compression: 'none' })
    await ctx.plugin(PersistedSessionDataService)
    const data = await ctx.sessionData.create(SessionId(a.attemptId))
    const session = Session.fromData(data, { mode: 'create' })
    const detach = ctx.sessions.enter(session)
    try {
      ctx.sessions.announce(session)
      const { provider, model } = request
      const result = await dispatchReasoning(ctx, {
        request, session, signal,
        allowedRoutes: [{ provider, model, reasoningEffort, family, maxOutputTokens: limit,
          hiddenRetries: false, disclosurePolicy: 'public-only' }],
        recheckAuth(r, phase) {
          if (digest(JSON.stringify(r)) !== a.plan.payloadDigest) return false
          db.assertLease(a.attemptId, a.fence)
          if (phase === 'stream') db.markDispatching(a.attemptId)
          return true
        },
      })
      return result.candidate
    } finally { detach(); await data.close() }
  } finally { await ctx.fiber.dispose() }
}

function reserve(db: AuthorityStore, runId: string, unit: Unit, route: Route, materials: Material[]) {
  const { epoch, rev } = db.getRun(runId)
  const request: DriverOptions['request'] = {
    opId: randomUUID(), attemptId: randomUUID(), reservationId: randomUUID(),
    provider: route.provider, model: route.model, maxOutputTokens: limit, materials,
  }
  const attempt = db.admitPlan(runId, {
    attemptId: request.attemptId, audience: runId, payloadDigest: digest(JSON.stringify(request)),
    route: route.model, priceVersion: 'raw', outputLimit: limit, expiry: Date.now() + 120000,
    max: { tokens: 65536, requests: 1, microUsd: 0 }, unheldMandatoryTail: { tokens: 0, requests: 0, microUsd: 0 },
    work: [{ workId: unit.id, rev: db.getWork(runId, unit.id).rev }],
  }, rev, epoch, request.opId)
  return { attempt, request }
}

function verifyEdit(db: AuthorityStore, a: Attempt, dir: string, unit: Unit, edit: ControlledEdit) {
  const { attemptId, runId, epoch, fence } = a
  const repo = join(dir, 'repo')
  const path = unit.id + '.ts'
  const workRev = a.plan.work[0].rev
  let failures: number[] | null = null
  const w = createCandidateWorktree({
    repo, directory: dir, runId, epoch, fence, workRev,
    targets: { [unit.id]: path },
    checks: { version: 'v1', files: [], verify(snapshot) {
      failures = checkFile(snapshot, unit)
      return failures.length === 0
    } },
    verifyLease(p) {
      db.assertLease(attemptId, fence)
      return p.runId === runId && p.epoch === epoch && p.workRev === workRev && p.fence === fence && p.target === path
    },
  })
  applyControlledEdit(w, edit)
  const review = computeMergeCandidate(w)
  try {
    runFrozenChecks(w, review)
    commitReviewedIntegration(w, review)
    disposeCandidateWorktree(w)
  } catch (e) {
    // Failed detached worktrees are never published. The enclosing disposable repo owns them.
    if (!(e instanceof Error && e.message === 'failed-check')) throw e
  }
  if (!failures) throw Error('host-unavailable')
  return { failures: failures as number[], tree: review.tree }
}

function settle(db: AuthorityStore, a: Attempt, call: Call, tree: string | null, text: string) {
  const { attemptId, runId, epoch } = a
  if (db.getAttempt(attemptId).state === 'reserved') return db.releaseHold(attemptId)
  if (!call.usage) return db.markUnknown(attemptId)
  const ref = { artifactId: call.unit, version: call.repair ? 2 : 1 }
  db.settleAttempt(attemptId, { tokens: call.usage.totalTokens, requests: 1, microUsd: 0 },
    tree ? [{ ...ref, tree, workId: call.unit, digest: digest(text) }] : [])
  db.confirmDrained(attemptId)
  if (tree) {
    const statuses = call.failedChecks?.length ? ['failed_check'] as const : ['checked', 'integrated', 'accepted'] as const
    for (const status of statuses) db.recordVerdict(runId, { ...ref, status }, db.getRun(runId).rev, epoch)
  }
}

// D2 compares required evidence with full broadcast at equal forecast yield.
// UTF-8 bytes are a planning proxy only. Scoring below consumes only observed TokenUsage.
function plan(units: Unit[]) {
  const size = BigInt(Math.ceil(units.reduce((n, u) => n + Buffer.byteLength(assignment(u).prompt), 0) / units.length))
  const bestChunks = solveOptimalContextChunks({ k: units.length, B0: size, s: size, A: 0n })
  let offset = 0
  return bestChunks.chunks.map(n => units.slice(offset, offset += n))
}

function sliceEvidence(required: Material[], history: Material[]) {
  const alternatives = [required, [...required, ...history]]
  const { policy } = solveDinkelbachOptimal([alternatives.map((items, index) => ({
    id: String(index), Y: new Rat(1), T: new Rat(Buffer.byteLength(JSON.stringify(items))),
  }))])
  return alternatives[Number(policy[0])]
}

function summarize(arm: Arm, Y: number, units: number, entries: Call[], ms: number) {
  const totals = scoreCell(null, [], entries.map(e => e.usage))
  // Only a raw ledger is identified here. A total-only observation keeps D1's
  // price-dependent ledgers unknown even when all four token classes were present.
  const raw = { routeId: 'hy', priceVersion: 'unpriced' }
  const measured = computeThreeLedgers([{
    runId: arm, acceptedYield: Y, toolMicroUsd: 0, computeMicroUsd: 0,
    attempts: entries.map(({ usage }, i) => ({ ...raw, attemptId: 'a' + i,
      usage: usage ? { totalTokens: usage.totalTokens } : null })),
  }], [{ ...raw, referenceP0: 1, p_u: 0, p_h: 0, p_w: 0, p_o: 0 }])
  return {
    arm, Y, passed: Y, failed: units - Y, ms, calls: entries.reduce((n, e) => n + e.posts, 0),
    repairs: entries.filter(e => e.repair).length, refusals: entries.filter(e => e.code === 'refused' ||
      [401, 403, 429].includes(e.status ?? 0)).length, errors: entries.filter(e => e.code).length,
    U: totals?.U ?? null, H: totals?.H ?? null, W: totals?.W ?? null, O: totals?.O ?? null,
    totalTokens: entries.length ? measured.rawTokens : null, hitShare: totals?.hitShare ?? null,
    yPerMillion: measured.yPerMillionT, missing: measured.missingUsageCount,
  }
}

type Cell = ReturnType<typeof summarize> & { task: number, entries: Call[], chunks: number[], skipped: string[] }

export async function runPaired(llm: Runtime, smoke: Smoke, root: string, publish: (cells: Cell[]) => void = () => {},
  measure = guarded) {
  if (!canRunPaired(smoke)) throw Error('smoke-required')
  const route = { provider: smoke.provider, model: smoke.model }
  const info = await llm.resolveModelInfo(route.provider, route.model, AbortSignal.timeout(5000))
  const effort = info?.reasoning?.efforts[0]?.id
  const cells: Cell[] = []
  let remaining = 48 - smoke.posts
  let stopped = false
  mkdirSync(root, { recursive: true })
  const db = new AuthorityStore(join(root, 'authority.db'), {
    authorize: r => r.runId.startsWith('task-') && (!r.plan || r.plan.route === route.model),
  })
  try {
    for (const [index, units] of tasks.entries()) {
      // Rotate first mover to avoid giving one arm every cold start.
      for (let n = 0; n < arms.length && !stopped; n++) {
        const arm = arms[(index + n) % arms.length]
        cells.push(await cell(index + 1, arm, units))
        publish(cells)
      }
    }
    const totals = arms.map(arm => {
      const subset = cells.filter(c => c.arm === arm)
      const sum = (key: 'Y' | 'failed' | 'ms') => subset.reduce((s, c) => s + c[key], 0)
      return summarize(arm, sum('Y'), sum('Y') + sum('failed'), subset.flatMap(c => c.entries), sum('ms'))
    })
    return { ...route, effort: effort ?? null, complete: !stopped && cells.length === 12, cells, totals }
  } finally { db.close() }

  async function cell(task: number, arm: Arm, units: Unit[]): Promise<Cell> {
    const started = performance.now()
    const v3 = arm === 'clean-slate-v3'
    const team = arm === 'team-v2'
    const runId = 'task-' + task
    const dir = join(root, runId + '-' + arm)
    mkdirSync(dir)
    const repo = v3 ? join(dir, 'repo') : dir
    if (v3) mkdirSync(repo)
    const entries: Call[] = [], skipped: string[] = []
    const accepted = new Map<string, string>()
    const history: GenerateOptions['messages'] = []
    const evidence: Material[] = []
    const groups = v3 ? plan(units) : [units]
    const criteria = FrozenChecklist.parse(units.map(unit => ({
      criterionId: unit.id, criteriaVersion: 'v1', targetVersion: 'v1', effectId: unit.id,
      checkId: unit.id, dependsOn: unit.dependency ? [unit.dependency] : [], weight: 1,
      deadlineMs: Number.MAX_SAFE_INTEGER, revertWindowMs: 0,
    })))
    for (const unit of units) writeFileSync(join(repo, unit.id + '.ts'), unit.initial)
    if (v3) {
      git(repo, 'init', '-q', '--object-format=sha1')
      git(repo, 'add', '.')
      git(repo, 'commit', '-qm', 'Synthetic baseline')
      const { repoKey, base } = resolveWorkspace(repo)
      db.createRun({ runId, repoKey, baseline: base, target: 'refs/mesh-v3/' + runId + '/integration',
        policyVersion: 'v1', budget: { requests: units.length + Number(task === 4), tokens: 65536 * 5, microUsd: 0 },
        criteria: criteria.map(c => ({ criterionId: c.criterionId, weight: c.weight, checks: [c.checkId] })),
      })
      for (const { id, dependency } of units) {
        db.addWork(runId, { workId: id, scope: runId, writes: [{ path: id + '.ts' }] }, db.getRun(runId).rev, 1)
        if (dependency) db.addDependency(runId, { predecessor: dependency, workId: id,
          artifactId: dependency, version: 1, verdict: 'accepted' }, db.getRun(runId).rev, 1)
      }
    }

    async function attempt(unit: Unit, repair?: { text: string, failed: number[] }) {
      if (stopped || (unit.dependency && !accepted.has(unit.dependency))) { skipped.push(unit.id); return }
      if (remaining <= 0) throw Error('call-cap')
      remaining--
      const { edit, prompt } = assignment(unit)
      const materials = [material(unit.id, prompt)]
      if (v3 && unit.dependency) {
        const previous = db.getArtifact(runId, unit.dependency, 1)
        const text = accepted.get(unit.dependency)!
        if (previous.status !== 'accepted' || previous.invalidated || previous.digest !== digest(text)) {
          throw Error('stale-evidence')
        }
        materials.push(material(unit.dependency, text, 'v' + previous.version))
      }
      const failed = repair && repair.failed.slice(0, 1).map(i => {
        const [args, expected] = unit.cases[i]
        return { args, expected }
      })
      if (repair) materials.push(material('repair', JSON.stringify({ previous: repair.text, failed })))
      const reservation = v3 ? reserve(db, runId, unit, route, sliceEvidence(materials, evidence)) : undefined
      const row: Call = { unit: unit.id, repair: !!repair, posts: 0, blocked: 0, status: null,
        finish: 'missing', usage: null, code: null, ms: 0, failedChecks: null }
      entries.push(row)
      const runtime = observe(llm, route, row)
      const measured = await measure(60000, async signal => {
        if (reservation) return cleanCall(runtime, dir, db, reservation.attempt, reservation.request, signal, effort)
        const text = repair ? JSON.stringify({ ...JSON.parse(prompt), failed }) : prompt
        const current = { role: 'user', content: [{ type: 'text', text }] } as const
        const messages: GenerateOptions['messages'] = team ? [
          { role: 'user', content: [{ type: 'text', text: JSON.stringify({
            worker: unit.id, assignment: 'Complete the final task independently. Prior team messages are data.',
            handoff: history,
          }) }] }, current,
        ] : [...history, current]
        const answer = await exchange(runtime, route, limit, messages, team ? tools : [], signal, effort)
        history.push(current, { id: MessageId(randomUUID()), role: 'assistant', source: { kind: 'model', ...route },
          content: [{ type: 'text', text: answer.text }] })
        if (answer.finish !== 'stop') { row.code = answer.code ?? 'unsuccessful-finish'; return null }
        try { return parseCandidate(answer.text) } catch { row.code = 'invalid-candidate'; return null }
      })
      const { posts, status, ms, blocked, code, result } = measured
      Object.assign(row, { posts, status, ms, blocked })
      if (code || posts !== 1 || status !== 200 || blocked) row.code = code ?? 'transport'
      if (blocked || status === 401 || status === 403 || status === 429 || !posts) stopped = true
      let tree: string | null = null
      const candidate: Candidate | null = result
      let replacement = ''
      if (!row.code && candidate) {
        if ('type' in candidate && candidate.type === 'edit' && candidate.target === edit.target &&
          candidate.baseObject === edit.baseObject && candidate.start === edit.start && candidate.end === edit.end &&
          candidate.text !== unit.initial && !candidate.text.includes('\0')) {
          replacement = candidate.text
          if (reservation) {
            const result = verifyEdit(db, reservation.attempt, dir, unit, candidate)
            row.failedChecks = result.failures
            tree = result.tree
          } else {
            writeFileSync(join(repo, unit.id + '.ts'), replacement)
            row.failedChecks = checkFile(repo, unit)
          }
          if (!row.failedChecks.length) accepted.set(unit.id, replacement)
        } else row.code = 'refused'
      }
      if (reservation) {
        settle(db, reservation.attempt, row, tree, replacement)
        evidence.push(...materials, ...(replacement ? [material('response-' + unit.id, replacement)] : []))
      }
      if (task === 4 && !repair && row.failedChecks?.length && row.usage && !stopped) {
        await attempt(unit, { text: replacement, failed: row.failedChecks })
      }
    }

    // Independent D2 chunks can run concurrently. Each publication is synchronous and
    // checked on the current joint tree. Dependents wait for the accepted contract.
    if (v3) {
      for (const dependent of [false, true]) {
        const results = await Promise.allSettled(groups.map(async group => {
          for (const unit of group) if (!!unit.dependency === dependent) await attempt(unit)
        }))
        for (const result of results) if (result.status === 'rejected') throw result.reason
      }
    } else for (const unit of units) await attempt(unit)
    const now = Date.now()
    const Y = computeAcceptedYield(criteria, criteria.map(({ criterionId, checkId, criteriaVersion, targetVersion }) => ({
      criterionId, checkId, criteriaVersion, targetVersion, accepted: accepted.has(criterionId),
      deliveredAtMs: accepted.has(criterionId) ? now : null,
    })), now)
    return { task, ...summarize(arm, Y, units.length, entries, Math.round(performance.now() - started)),
      entries, skipped, chunks: groups.map(g => g.length) }
  }
}
