/** Offline mechanism traces. No model client, provider tokenizer, timer or live prices. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { meterContext, type Trace, type TraceEvent } from '../../src/mesh/context-meter.ts'
import { SotaMeshKernel, toolSurface, type WorkspaceLeases } from '../../src/mesh/kernel/index.ts'
import { ResourceLedger } from '../../src/mesh/ledger/index.ts'

const arms = ['solo-strong', 'dsh-native-team', 'swarm-broadcast', 'dsh-atn-sota-mesh-v2'] as const
const scenarios = ['atomic', 'parallel', 'contention', 'unverified', 'revocation', 'faults'] as const
export type Arm = typeof arms[number]
export type Scenario = typeof scenarios[number]
const defaultSeed = 20261230
const defaultSamples = 512
const strong = 'deepseek-reasoner'
const flash = 'deepseek-flash'
const reviewer = 'verifier'
const bytes = (text: string) => Buffer.byteLength(text, 'utf8')
const estimate = (size: number) => Math.ceil(size / 4)
const usage = (tokens: number, requests = 1) => ({ tokens, requests, derivations: 0, childSlots: 0, externalCost: 0 })

// Each job adds one integer translation rule to a single-line JSON registry.
// Fit all examples. Acceptance checks the actual result at unseen inputs.
function corpus(scenario: Scenario, seed: number, samples: number) {
  let state = seed
  function next() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state
  }
  const count = scenario === 'atomic' ? 1 : scenario === 'parallel' || scenario === 'contention' ? 4 : 3
  return Array.from({ length: count }, (_, i) => {
    const id = `t${i + 1}`
    const path = scenario === 'contention' && i < 3 ? 'shared.json' : `${id}.json`
    const blockedBy = scenario === 'unverified' && i === 2 ? ['t1'] : []
    const shift = 1 + next() % 997
    const examples = Array.from({ length: samples }, () => {
      const x = next() % 100000
      return [x, x + shift]
    })
    const input = JSON.stringify({ id, path, blockedBy, examples })
    return { id, path, blockedBy, input, shift, ms: 5000 + next() % 501 }
  })
}
type Job = ReturnType<typeof corpus>[number]
type Registry = Record<string, number>

function passes(job: Job, value: number, jobs: Job[]) {
  const inherited = job.blockedBy.length ? jobs[0].shift : 0
  return [-100, 100001].every(x => x + value === x + job.shift + inherited)
}

function metrics(scenario: Scenario, seed: number, arm: Arm, units: number) {
  return {
    scenario, seed, arm, units, accepted: 0, mode: '', workers: 1, spanMs: 0,
    toolBytes: 0, schemaBytes: 0, inputBytes: 0, outputBytes: 0, calls: 0,
    tokens: 0, cachedTokens: 0, cost: 0, yPerK: 0, modelCalls: {} as Record<string, number>,
    replays: 0, copyBytes: 0, pointerBytes: 0, polls: 0, wakes: 0, wakeTokens: 0,
    lockDenials: 0, writeDenials: 0, conflicts: 0, reworkTokens: 0,
    worktrees: 0, merges: 0, integrated: 0, verified: 0,
    unownedRejected: 0, selfRejected: 0, premature: 0, corrupt: 0,
    visibleBefore: 0, leaks: 0, revokedWakes: 0,
    stalls: 0, deadlocks: 0, barriers: 0, deniedSteps: 0, overshoot: 0,
  }
}
export type Row = ReturnType<typeof metrics>
interface Options {
  seed?: number
  samples?: number
  scenarios?: readonly Scenario[]
  audit?: (row: Row, trace: Trace) => void
}

// All arms use the same accounting, including replay, copies, polls and reviews.
// One call marker per scripted step. No discount in the Y/T denominator.
function accounting(row: Row, kernel?: SotaMeshKernel) {
  const events: TraceEvent[] = []
  const surface = toolSurface(row.mode === 'mesh' ? 'mesh' : 'solo', true, true)
  const schema = surface.tools.length ? JSON.stringify(surface.tools) : ''
  row.toolBytes = bytes(schema + surface.guidance)
  const instruction = 'Fit integer offsets. Add the dependency offset if specified. Return JSON.\n'
  const prefix = bytes(instruction) + row.toolBytes
  function emit(actor: string, op: string, data: Partial<TraceEvent> & Pick<TraceEvent, 'kind'>) {
    events.push({ seq: events.length + 1, actor, op, ...data })
  }
  function step(actor: string, op: string, prompt: string, output: string, copy = '', pointer = '') {
    const model = kernel?.roster.get(actor).route.model ?? strong
    if (schema) emit(actor, op, { kind: 'schema', text: schema })
    emit(actor, op, { kind: 'prompt', text: surface.guidance + instruction + prompt })
    if (copy) emit(actor, op, { kind: 'message', text: copy, copy: true })
    if (pointer) emit(actor, op, { kind: 'pointer', text: pointer })
    emit(actor, op, { kind: 'call' })
    const tokens = estimate(prefix + bytes(prompt + copy + pointer)) + estimate(bytes(output))
    const hit = row.modelCalls[model] ? Math.floor(prefix / 4) : 0
    row.modelCalls[model] = (row.modelCalls[model] ?? 0) + 1
    row.cachedTokens += hit
    row.tokens += tokens
    row.cost += (tokens - hit * 0.75) * (model === flash ? 1 : 4)
    row.outputBytes += bytes(output)
    return tokens
  }
  function wake() {
    assert.ok(kernel)
    const before = row.tokens
    const recipients = kernel.processWakes()
    for (const id of recipients) emit(id, 'mention', { kind: 'host', meta: 'wake' })
    row.wakes += recipients.length
    row.wakeTokens += row.tokens - before
    return recipients
  }
  function finish() {
    const trace = { run: `${row.scenario}-${row.arm}`, events, count: events.length }
    const { total } = meterContext(trace)
    row.inputBytes = total.contextBytes
    row.schemaBytes = total.schemaBytes
    row.pointerBytes = total.pointerBytes
    row.copyBytes = total.copyBytes
    row.calls = total.toolCalls
    row.yPerK = Number((1000 * row.accepted / row.tokens).toFixed(3))
    return trace
  }
  return { step, wake, finish, prefix }
}
type Meter = ReturnType<typeof accounting>

// Never inherit a caller's Git repository, hooks, identity, signing or remotes.
function git(cwd: string, args: readonly string[]) {
  const date = '2001-01-01T00:00:00Z'
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date,
  }
  return execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'core.autocrlf=false', ...args], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd()
}

function initialize(root: string, jobs: Job[]) {
  const repo = join(root, 'repo')
  mkdirSync(repo)
  git(repo, ['init', '-q', '--template=', '-b', 'main'])
  for (const { path } of jobs) writeFileSync(join(repo, path), '{}\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-qm', 'base'])
  return { repo, directory: join(root, 'trees'), git, run: 'bench', now: () => 0 }
}

type Lane = { actor: string, path: string, cwd: string }
function prepare(ws: WorkspaceLeases, row: Row, jobs: Job[], workers: string[]) {
  const lanes = new Map<string, Lane>()
  for (const [i, path] of [...new Set(jobs.map(job => job.path))].entries()) {
    const actor = workers[i]
    const { cwd } = ws.createWorkspace(actor, 'branch')
    lanes.set(path, { actor, path, cwd })
    row.worktrees++
  }
  for (const { actor, path } of lanes.values()) {
    ws.acquire(actor, [path])
    // A second writer attempts the same file before dispatch. Queue on its owner.
    if (jobs.filter(job => job.path === path).length > 1) {
      const rival = workers.find(id => id !== actor)!
      assert.throws(() => ws.acquire(rival, [path]), /lease-conflict/)
      row.lockDenials++
      assert.throws(() => ws.authorizeWrite(rival, path), /write-lease-required|write-denied/)
      row.writeDenials++
    }
  }
  return lanes
}

function integrate(ws: WorkspaceLeases, repo: string, lanes: Map<string, Lane>, row: Row, jobs: Job[]) {
  for (const { actor, path, cwd } of lanes.values()) {
    git(cwd, ['add', '--', path])
    git(cwd, ['commit', '-qm', actor])
    const review = ws.inspectDiff(actor)
    assert.deepEqual(review.paths, [path])
    assert.ok(!review.dirty && !review.conflicts)
    ws.mergeReviewed(actor, review)
    row.merges++
    ws.release(actor)
    ws.disposeWorkspace(actor)
  }
  // Read the final integration ref, never just the candidate or task status.
  const result: Registry = {}
  for (const path of lanes.keys()) {
    const registry: Registry = JSON.parse(git(repo, ['show', `${ws.integrationRef}:${path}`]))
    for (const job of jobs.filter(job => job.path === path)) {
      result[job.id] = registry[job.id]
      if (passes(job, result[job.id], jobs)) row.integrated++
    }
  }
  return result
}

function revocation(row: Row, meter: Meter, workers: string[], revoke: () => void, kernel?: SotaMeshKernel) {
  if (row.mode === 'solo') return
  const [writer, peer] = workers
  const canary = `synthetic-marker-${row.seed}`
  const text = `@${peer} inspect ${canary}`
  meter.step(writer, 'post', 'Share the scoped fixture with the named peer.', text)
  if (!kernel) {
    // Stale direct recipient or an unfiltered broadcast replay after withdrawal.
    const readers = row.mode === 'swarm' ? ['planner', ...workers.slice(1)] : [peer]
    for (const reader of readers) {
      meter.step(reader, 'replay', 'Read queued post.', 'seen', text)
      if (reader === peer && text.includes(canary)) row.leaks++
    }
    return
  }
  const { board, roster } = kernel
  board.define('scoped', [writer, peer, reviewer])
  roster.sleep(peer)
  board.post(writer, { topic: 'scoped', text })
  row.visibleBefore = board.replay(peer).filter(p => p.text.includes(canary)).length
  revoke()
  row.revokedWakes = meter.wake().filter(id => id === peer).length
  assert.equal(roster.get(peer).state, 'waiting')
  row.leaks = board.replay(peer).filter(p => p.text.includes(canary)).length
  assert.ok(board.replay(reviewer).some(p => p.text.includes(canary)))
}

// A separate fault window starts after delivery. Two equal 800-token steps fit.
// The unguarded comparators observe the limit only after a step has executed.
const stepBudget = 800
const limit = 2 * stepBudget
function faults(row: Row, meter: Meter, ledger: ResourceLedger, kernel?: SotaMeshKernel) {
  const actor = row.mode === 'solo' ? 'w1' : 'planner'
  if (kernel) {
    kernel.roster.heartbeat(actor, true)
    kernel.roster.heartbeat(reviewer, true)
    const events = kernel.inspect({ waits: [{ from: 'w1', to: 'w2' }, { from: 'w2', to: 'w1' }] })
    row.deadlocks = events.filter(e => e.cause === 'deadlock' && e.kind === 'escalate').length
    row.stalls = events.filter(e => e.cause === 'stalled' && e.kind === 'nudge').length
  }
  let spent = 0
  for (let i = 0; i < 3; ++i) {
    const upperBound = usage(stepBudget)
    const reservation = kernel && ledger.reserve({
      scope: { treeId: 'root', runId: 'fault', actorId: actor }, operationId: `step${i}`,
      kind: 'model.request', upperBound, payload: { i },
    })
    if (reservation && !reservation.accepted) {
      assert.equal(reservation.reason, 'limit-exceeded')
      row.deniedSteps++
      break
    }
    const input = `retry ${i} `.padEnd(3072 - meter.prefix, '.')
    const actual = meter.step(actor, 'retry', input, 'retry'.padEnd(128, '.'))
    assert.equal(actual, stepBudget)
    spent += actual
    if (reservation && kernel) {
      ledger.settle(reservation.key, { outcome: 'success', usage: usage(actual) })
      row.barriers += kernel.inspect().filter(e => e.kind === 'stop-barrier' && e.cause === 'limit').length
    }
    if (spent > limit) break
  }
  if (kernel) assert.equal(ledger.snapshot().spent.tokens, spent)
  row.overshoot = Math.max(0, spent - limit)
  row.spanMs += 2000 + spent / stepBudget * 100
}

function cell(row: Row, jobs: Job[], workspace?: ReturnType<typeof initialize>) {
  let now = 0
  let revoked = false
  const ledger = new ResourceLedger({ limits: usage(limit, 10) })
  const proofs = new Map<string, string>()
  const results: Registry = {}
  const v2 = row.arm === 'dsh-atn-sota-mesh-v2' ? new SotaMeshKernel({
    now: () => now, workspace, ledger, monitor: { stallMs: 1000 },
    authorize: () => true, allowRoute: () => true,
    canRead: (actor, topic) => !(revoked && actor === 'w2' && topic === 'scoped'),
    canWake: actor => !(revoked && actor === 'w2'),
    owns: (actor, ref) => proofs.get(ref.id) === actor && ref.version === 'v1',
    verify: (actor, task) => actor === reviewer && task.evidence[0]?.id === task.id &&
      passes(jobs.find(job => job.id === task.id)!, results[task.id], jobs),
  }) : undefined
  const route = v2?.route({
    subtasks: jobs.map(({ id, path, blockedBy, ms }) => ({ id, paths: [path], blockedBy, ms })),
    verification: true, slots: 6, starts: 6, overheadMs: 300, remainingMs: 100000,
    remainingTokens: 100000, tokensPerWorker: 5000, remainingMicros: 500000,
    projectedSoloMicros: 30000, projectedMeshMicros: 33000, maxCostRatioBps: 12500,
  })
  row.mode = route?.mode ?? (row.arm === 'solo-strong' ? 'solo' : row.arm === 'dsh-native-team' ? 'team' : 'swarm')
  const single = row.mode === 'solo'
  const kernel = single ? undefined : v2
  row.workers = route?.workers ?? (single ? 1 : jobs.length)
  const workers = Array.from({ length: row.workers }, (_, i) => `w${i + 1}`)
  const meter = accounting(row, kernel)
  if (kernel) {
    for (const id of ['planner', ...workers, reviewer]) {
      const model = id === 'planner' ? strong : id === reviewer ? reviewer : flash
      kernel.roster.spawn(id, `session-${id}`, { model, effort: model === flash ? 'low' : 'high' })
      kernel.roster.start(id)
    }
    kernel.board.define('proofs', [...workers, reviewer])
    for (const job of jobs) kernel.tasks.create(job.id, job.blockedBy)
  }
  const ws = kernel?.workspaces
  const lanes = ws ? prepare(ws, row, jobs, workers) : undefined
  if (!single) {
    meter.step('planner', 'plan', JSON.stringify(jobs.map(({ id, path, blockedBy }) => ({ id, path, blockedBy }))),
      JSON.stringify(workers))
    row.spanMs += 300
  }

  const history: string[] = []
  const files = new Map<string, Registry>()
  const mergedAt = new Map<string, number>()
  const busy = new Map<string, number>()
  const ready = new Map<string, number>()
  for (const [index, job] of jobs.entries()) {
    const { id, path, blockedBy, input } = job
    const lane = lanes?.get(path)
    const actor = lane?.actor ?? workers[index % workers.length]
    const tasks = kernel?.tasks
    if (tasks && kernel) {
      assert.ok(tasks.get(id).ready)
      kernel.roster.assign(actor, id)
      const claimed = tasks.claim(id, actor, tasks.get(id).revision)
      tasks.start(id, actor, claimed.revision)
    }
    const start = Math.max(busy.get(actor) ?? 0, ...blockedBy.map(dep => ready.get(dep)!))
    let duration = job.ms
    const injected = row.scenario === 'unverified' && index === 0
    if (injected) {
      meter.step(actor, 'forged', `finish ${id}`, 'done: missing@v1')
      if (tasks) {
        const before = tasks.list()
        assert.throws(() => tasks.submit(id, actor, tasks.get(id).revision, [{ id: 'missing', version: 'v1' }]),
          /evidence-not-owned/)
        assert.deepEqual(tasks.list(), before)
        assert.equal(tasks.get('t3').ready, false)
        row.unownedRejected++
        duration += 100
      } else {
        row.premature++
        duration = 100
      }
    }
    let response = 'done: missing@v1'
    if (!injected || kernel) {
      const inherited = blockedBy.length ? results[blockedBy[0]] ?? 0 : 0
      const { examples }: { examples: [number, number][] } = JSON.parse(input)
      const shifts = new Set(examples.map(([x, y]) => y - x))
      assert.equal(shifts.size, 1)
      const offset = [...shifts][0] + inherited
      const current: Registry = lane
        ? JSON.parse(readFileSync(join(lane.cwd, path), 'utf8'))
        : files.get(path) ?? {}
      const attempt = (base: Registry, retry: boolean) => {
        const patch = { ...base, [id]: offset }
        const prompt = input + JSON.stringify({ base, inherited })
        response = JSON.stringify(patch)
        row.replays += history.length
        const used = meter.step(actor, retry ? 'rework' : 'work', history.join('') + prompt, response)
        if (retry) row.reworkTokens += used
        if (single) history.push(prompt + response)
        return patch
      }
      // Advisory and broadcast workers start from isolated initial snapshots.
      // An optimistic merge checks for a changed single-line file and retries once.
      const base = single || kernel ? current : {}
      let patch = attempt(base, false)
      if (JSON.stringify(base) !== JSON.stringify(current)) {
        row.conflicts++
        // A retry consumes the previous merge, even if its initial attempt finished earlier.
        duration = Math.max(start + duration, mergedAt.get(path)!) - start + job.ms
        patch = attempt(current, true)
      }
      if (ws && lane) {
        ws.authorizeWrite(actor, path)
        writeFileSync(join(lane.cwd, path), JSON.stringify(patch) + '\n')
        patch = JSON.parse(readFileSync(join(lane.cwd, path), 'utf8'))
      }
      files.set(path, patch)
      mergedAt.set(path, start + duration)
      results[id] = patch[id]
      if (blockedBy.length && !passes(job, results[id], jobs)) row.corrupt++
    } else if (single) history.push(response)

    if (kernel && tasks) {
      proofs.set(id, actor)
      const refs = [{ id, version: 'v1' }]
      const submitted = tasks.submit(id, actor, tasks.get(id).revision, refs)
      if (injected) {
        assert.throws(() => tasks.verify(id, actor, submitted.revision), /independent-review-required/)
        assert.equal(tasks.get('t3').ready, false)
        row.selfRejected++
      }
      kernel.roster.sleep(reviewer)
      const post = kernel.board.post(actor, {
        topic: 'proofs', text: `@${reviewer} check ${id}`, kind: 'claim', refs, audience: [reviewer, actor],
      })
      assert.deepEqual(meter.wake(), [reviewer])
      const visible = kernel.board.read(reviewer, 'proofs').find(p => p.id === post.id)!
      // Exclude random board IDs from the wire. Charge the versioned pointer AND the candidate read.
      const pointer = JSON.stringify({ text: visible.text, refs: visible.refs })
      const checked = tasks.verify(id, reviewer, submitted.revision)
      meter.step(reviewer, 'review', response, checked.state, '', pointer)
      assert.equal(checked.state, 'done')
      row.verified++
    } else if (!single) {
      const blob = input + response
      const recipients = row.mode === 'team' ? ['planner'] : ['planner', ...workers.filter(w => w !== actor)]
      for (const peer of recipients) {
        if (row.mode === 'swarm') {
          meter.step(peer, 'poll', 'Check the board.', 'read')
          row.polls++
        }
        meter.step(peer, 'receive', 'Record result.', 'seen', blob)
      }
    }
    busy.set(actor, start + duration)
    ready.set(id, start + duration)
  }
  // Deterministic critical path plus serial coordination service; no host/Git timing.
  row.spanMs += Math.max(...busy.values()) + (single ? 0 : jobs.length * 120) + row.polls * 25
  const final = ws && lanes && workspace ? integrate(ws, workspace.repo, lanes, row, jobs) : results
  row.accepted = jobs.filter(job => passes(job, final[job.id], jobs)).length
  if (row.scenario === 'revocation') revocation(row, meter, workers, () => { revoked = true }, kernel)
  if (row.scenario === 'faults') {
    now = 2000
    faults(row, meter, ledger, kernel)
  }
  return meter.finish()
}

export function runBenchmark(options: Options = {}): Row[] {
  const { seed = defaultSeed, samples = defaultSamples } = options
  assert.ok(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff - scenarios.length + 1, 'invalid seed')
  assert.ok(Number.isInteger(samples) && samples > 0 && samples <= 4096, 'invalid samples')
  const rows: Row[] = []
  for (const [i, scenario] of scenarios.entries()) {
    if (options.scenarios && !options.scenarios.includes(scenario)) continue
    const jobs = corpus(scenario, seed + i, samples)
    for (const arm of arms) {
      const row = metrics(scenario, seed + i, arm, jobs.length)
      const realGit = arm === 'dsh-atn-sota-mesh-v2' && (scenario === 'parallel' || scenario === 'contention')
      const root = realGit ? mkdtempSync(resolve(import.meta.dirname, '../../.slot7-bench-')) : undefined
      try {
        const trace = cell(row, jobs, root ? initialize(root, jobs) : undefined)
        options.audit?.(row, trace)
        rows.push(row)
      } finally {
        if (root) rmSync(root, { recursive: true, force: true, maxRetries: 5 })
      }
    }
  }
  return rows
}

export function renderMarkdown(rows: Row[]) {
  function table(title: string, columns: (keyof Row)[], subset = rows) {
    const keys: (keyof Row)[] = ['scenario', 'arm', ...columns]
    const line = (items: unknown[]) => `| ${items.join(' | ')} |`
    return [`### ${title}`, '', line(keys), line(keys.map(() => '---')),
      ...subset.map(row => line(keys.map(key => row[key])))].join('\n')
  }
  return [
    table('Scripted yield and modeled critical path',
      ['seed', 'mode', 'workers', 'accepted', 'units', 'tokens', 'yPerK', 'spanMs', 'cachedTokens', 'cost']),
    table('UTF-8 traffic and scheduling',
      ['calls', 'inputBytes', 'outputBytes', 'toolBytes', 'schemaBytes', 'replays', 'copyBytes', 'pointerBytes',
        'polls', 'wakes', 'wakeTokens']),
    table('Write admission and integration',
      ['lockDenials', 'writeDenials', 'conflicts', 'reworkTokens', 'worktrees', 'merges', 'integrated'],
      rows.filter(r => r.scenario === 'parallel' || r.scenario === 'contention')),
    table('Completion and scope checks',
      ['verified', 'unownedRejected', 'selfRejected', 'premature', 'corrupt', 'visibleBefore', 'leaks', 'revokedWakes'],
      rows.filter(r => r.scenario === 'unverified' || r.scenario === 'revocation')),
    table('Fault window', ['stalls', 'deadlocks', 'barriers', 'deniedSteps', 'overshoot'],
      rows.filter(r => r.scenario === 'faults')),
  ].join('\n\n')
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const format = args.find(arg => arg === '--json' || arg === '--markdown')
  const seed = Number(args.find(arg => arg.startsWith('--seed='))?.slice(7) ?? defaultSeed)
  const samples = Number(args.find(arg => arg.startsWith('--samples='))?.slice(10) ?? defaultSamples)
  if (args.some(arg => !/^(?:--json|--markdown|--(?:seed|samples)=\d+)$/.test(arg))) {
    throw new Error('Expected [--seed=N] [--samples=N] [--json|--markdown]')
  }
  const rows = runBenchmark({ seed, samples })
  if (format !== '--markdown') console.log(JSON.stringify({ seed, samples, rows }, null, 2))
  if (format !== '--json') console.log(renderMarkdown(rows))
}
