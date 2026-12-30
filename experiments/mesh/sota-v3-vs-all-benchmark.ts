/** Five paired offline arms. The historical harness still owns its four trajectories. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { meterContext, type Trace, type TraceEvent } from '../../src/mesh/context-meter.ts'
import { runBenchmark as historical, type Row as OldRow, type Scenario as Work } from './sota-v2-benchmark.ts'

const scope = 'Deterministic offline architectural & mechanism benchmark. NOT a live paid LLM T6 benchmark.'
const arms = ['solo-strong', 'dsh-native-team', 'swarm-broadcast', 'dsh-atn-mesh-v2', 'dsh-atn-clean-slate-v3'] as const
const scenarios = ['atomic', 'parallel', 'contention', 'unverified', 'revocation', 'faults', 'fleet'] as const
export type Arm = typeof arms[number]
export type Scenario = typeof scenarios[number]
const v3 = arms[4]
const bytes = (s: string) => Buffer.byteLength(s, 'utf8')
const estimate = (s: string) => Math.ceil(bytes(s) / 4)
const instruction = 'Fit integer offsets. Add the dependency offset if specified. Return JSON.\n'

type Option = { id: string, value: number, tokens: number }

// Values share an integer scale. Cross-products can exceed Number.MAX_SAFE_INTEGER.
export function dinkelbach(menus: Option[][]) {
  assert.ok(menus.length && menus.every(menu => menu.length && menu.every(o =>
    Number.isSafeInteger(o.value) && Number.isSafeInteger(o.tokens) && o.tokens > 0)))
  let numerator = 0n, denominator = 1n
  for (;;) {
    const margin = (o: Option) => BigInt(o.value) * denominator - BigInt(o.tokens) * numerator
    const chosen = menus.map(menu => menu.reduce((a, b) => margin(b) > margin(a) ? b : a))
    const value = chosen.reduce((n, o) => n + o.value, 0)
    const tokens = chosen.reduce((n, o) => n + o.tokens, 0)
    assert.ok(Number.isSafeInteger(value) && Number.isSafeInteger(tokens))
    if (BigInt(value) * denominator === numerator * BigInt(tokens)) {
      return { route: chosen.map(o => o.id), value, tokens }
    }
    numerator = BigInt(value)
    denominator = BigInt(tokens)
  }
}

export function cachedCost(k: number, prefix: number, growth: number, miss: number, hit: number) {
  if (k === 0) return 0
  const n = k - 1
  return miss * prefix + n * (miss * growth + hit * prefix) + hit * growth * n * (n - 1) / 2
}

// Cost may depend on position for heterogeneous prompts. Infinity removes an infeasible batch.
export function bestChunks(k: number, price: (length: number, start: number) => number) {
  assert.ok(Number.isSafeInteger(k) && k >= 0)
  const costs = Array<number>(k + 1).fill(Infinity)
  const first = Array<number>(k)
  costs[k] = 0
  for (let i = k - 1; i >= 0; i--) {
    for (let size = k - i; size > 0; size--) {
      const cost = price(size, i) + costs[i + size]
      if (cost < costs[i]) {
        costs[i] = cost
        first[i] = size
      }
    }
  }
  assert.ok(Number.isFinite(costs[0]), 'no feasible partition')
  const chunks: number[] = []
  for (let i = 0; i < k; i += first[i]) chunks.push(first[i])
  return { chunks, cost: costs[0] }
}

type Edge = {
  full: number, reads: number, ref: number, refReads: number, probability: number,
  slice: number, extra: number, encoding: number
}
export function chooseEdge(e: Edge) {
  const push = e.reads * e.full
  const ref = e.encoding + e.refReads * e.ref + e.probability * (e.slice + e.extra)
  return push <= ref ? { mode: 'push', tokens: push } : { mode: 'ref', tokens: ref }
}

// Exact small integer probes from HeterogeneousTokenOpt. Scale probabilities by 4 or 8.
export function cutoffs() {
  const compare = (left: number, right: number, win: string, loss: string) =>
    left === right ? 'tie' : left > right ? win : loss
  const cheap = 1, check = 1, strong = 4
  const cascadeCost = (passes: number) => 4 * (cheap + check) + (4 - passes) * strong
  const escalation = [1, 2, 3].map(p => compare(4 * strong, cascadeCost(p), 'cascade', 'direct'))
  const cascadeBeatsBoth = [[3, 4], [1, 5]].map(([u, d]) =>
    4 * cheap * d > u * cascadeCost(3) && 4 * strong > cascadeCost(3))
  const generator = 8, self = 2, selfUtility = 4 - 2, crossUtility = 4 - 1
  const ceiling = crossUtility * (generator + self) / selfUtility - generator
  const verifier = [6, 7, 8].map(k => compare(crossUtility * (generator + self),
    selfUtility * (generator + k), 'cross', 'self'))
  const p = 1 / 2, k = 2
  const fanoutRate = (1 - (1 - p) ** k) / k
  return { cascadeBeatsBoth, escalation, verifier, ceiling, fanoutRate, copies: fanoutRate > p ? k : 1 }
}

export type Row = Omit<OldRow, 'scenario' | 'arm'> & {
  scenario: Scenario, arm: Arm, chunks: number[], teq: number, yPerM: number, yPerMEq: number,
  workTokens: number, outputTokens: number, pushes: number, refs: number, logicalDenials: number | null,
  staleRejected: boolean | null, greedyRate: number | null
}
function fresh(scenario: Scenario, arm: Arm, seed: number, units: number): Row {
  return {
    scenario, seed, arm, units, accepted: 0, mode: '', workers: 1, spanMs: 0,
    toolBytes: 0, schemaBytes: 0, inputBytes: 0, outputBytes: 0, calls: 0,
    tokens: 0, cachedTokens: 0, cost: 0, yPerK: 0, modelCalls: {},
    replays: 0, copyBytes: 0, pointerBytes: 0, polls: 0, wakes: 0, wakeTokens: 0,
    lockDenials: 0, writeDenials: 0, conflicts: 0, reworkTokens: 0,
    worktrees: 0, merges: 0, integrated: 0, verified: 0,
    unownedRejected: 0, selfRejected: 0, premature: 0, corrupt: 0,
    visibleBefore: 0, leaks: 0, revokedWakes: 0,
    stalls: 0, deadlocks: 0, barriers: 0, deniedSteps: 0, overshoot: 0,
    chunks: [], teq: 0, yPerM: 0, yPerMEq: 0, workTokens: 0, outputTokens: 0,
    pushes: 0, refs: 0, logicalDenials: null, staleRejected: null, greedyRate: null,
  }
}
function score(row: Row) {
  row.teq = row.cost
  row.yPerM = 1e6 * row.accepted / row.tokens
  row.yPerMEq = 1e6 * row.accepted / row.teq
  row.yPerK = Number((row.yPerM / 1000).toFixed(3))
  return row
}

// Routing-only control. Lean T already expresses common effective units, with no KV replay.
function fleet(seed: number) {
  const menus = [[1, 3], [0, 1]].map(([l, h]) =>
    [{ id: 'L', value: l, tokens: 1 }, { id: 'H', value: h, tokens: 4 }])
  const optimum = dinkelbach(menus)
  const greedy = menus.map(menu => menu.reduce((a, b) => a.value * b.tokens >= b.value * a.tokens ? a : b))
  return arms.map(arm => {
    const row = fresh('fleet', arm, seed, 2)
    const route = arm === v3 ? optimum.route : arm === arms[3] ? ['L', 'L'] : ['H', 'H']
    const choices = menus.map((menu, i) => menu.find(o => o.id === route[i])!)
    row.mode = route.join('')
    row.accepted = choices.reduce((n, o) => n + o.value, 0) / 3
    row.greedyRate = greedy.reduce((n, o) => n + o.value, 0) / (3 * greedy.reduce((n, o) => n + o.tokens, 0))
    row.tokens = row.cost = choices.reduce((n, o) => n + o.tokens, 0)
    return score(row)
  })
}

// Read only the job envelope from each historical worker prompt. Regenerate hidden answers
// and service times from the paired seed, never consume a worker output or verifier verdict.
type Job = { id: string, path: string, blockedBy: string[], examples: [number, number][] }
type Item = { job: Job, shift: number, ms: number }
function corpus(row: OldRow, trace: Trace, samples: number): Item[] {
  let state = row.seed
  const next = () => state = (Math.imul(state, 1664525) + 1013904223) >>> 0
  const work = trace.events.filter(e => e.kind === 'prompt' && e.op === 'work')
  assert.equal(work.length, row.units)
  return work.map(({ text }, i) => {
    const prompt = text!
    const job: Job = JSON.parse(prompt.slice(prompt.indexOf('{"id":"t'), prompt.lastIndexOf('{"base":')))
    assert.equal(job.id, 't' + (i + 1))
    assert.ok(job.path === job.id + '.json' || job.path === 'shared.json')
    assert.equal(job.examples.length, samples)
    const shift = 1 + next() % 997
    for (const [x] of job.examples) assert.equal(x, next() % 100000)
    return { job, shift, ms: 5000 + next() % 501 }
  })
}

// Same per-call byte proxy, stable-prefix hit rule and Flash price as the original harness.
// A prepared request is immutable and single use. No tools, hidden retry or polling turns.
function accounting(row: Row) {
  const events: TraceEvent[] = []
  function prepareCall(op: string, payload: string) {
    const request = Object.freeze({ model: 'deepseek-flash', input: instruction + payload, op })
    let dispatched = false
    return (generate: (payload: string) => string) => {
      assert.ok(!dispatched)
      dispatched = true
      const actor = 'w' + (row.calls + 1)
      events.push({ seq: events.length + 1, actor, op, kind: 'prompt', text: request.input })
      events.push({ seq: events.length + 1, actor, op, kind: 'call' })
      const output = generate(request.input.slice(instruction.length))
      const hit = row.calls ? Math.floor(bytes(instruction) / 4) : 0
      const tokens = estimate(request.input) + estimate(output)
      row.cachedTokens += hit
      row.tokens += tokens
      row.cost += tokens - 0.75 * hit
      row.outputTokens += estimate(output)
      row.outputBytes += bytes(output)
      row.modelCalls[request.model] = ++row.calls
      return output
    }
  }
  function finish() {
    const trace = { run: row.scenario + '-' + v3, events, count: events.length }
    const { total } = meterContext(trace)
    row.inputBytes = total.contextBytes
    row.schemaBytes = total.schemaBytes
    assert.equal(total.toolCalls, row.calls)
    return trace
  }
  return { prepareCall, finish }
}
type Meter = ReturnType<typeof accounting>

// Do not inherit the enclosing repository, user identity, hooks, remotes or signing.
function git(cwd: string, ...args: string[]) {
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C',
  }
  return execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'core.autocrlf=false', ...args], { cwd, env, timeout: 30000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

type Registry = Record<string, number>
function passes(items: Item[], { job, shift }: Item, registry: Registry) {
  const inherited = job.blockedBy.reduce((n, dep) => n + items.find(x => x.job.id === dep)!.shift, 0)
  return [-100, 100001].every(x => x + registry[job.id] === x + shift + inherited)
}

// Fixture paths are prevalidated flat names. Authorize each mutation against both resources.
// One linked tree per path owner. All reviewed registries form a single integration commit.
function integrate(row: Row, items: Item[], offsets: Registry) {
  const root = mkdtempSync(join(import.meta.dirname, '../../.slot6-v3-'))
  const ref = 'refs/mesh-v3/fixture/integration'
  const leases = new Map<string, { owner: string, logical: string, cwd: string }>()
  function acquire(owner: string, path: string, logical: string) {
    for (const [target, held] of leases) {
      if (target === path || target.startsWith(path + '/') || path.startsWith(target + '/') ||
          held.logical === logical) return false
    }
    const cwd = join(root, owner)
    git(root, 'worktree', 'add', '-q', '--detach', cwd, 'HEAD')
    leases.set(path, { owner, logical, cwd })
    row.worktrees++
    return true
  }
  function write(owner: string, path: string, logical: string, key: string, value: number) {
    const lease = leases.get(path)
    if (!lease || lease.owner !== owner || lease.logical !== logical) return false
    const file = join(lease.cwd, path)
    const current: Registry = JSON.parse(readFileSync(file, 'utf8'))
    current[key] = value
    writeFileSync(file, JSON.stringify(current) + '\n')
    return true
  }
  try {
    git(root, 'init', '-q', '--template=', '-b', 'main')
    const paths = [...new Set(items.map(x => x.job.path))]
    for (const path of paths) writeFileSync(join(root, path), '{}\n')
    git(root, 'add', '--', ...paths)
    git(root, 'commit', '-qm', 'base')
    const base = git(root, 'rev-parse', 'HEAD')
    git(root, 'update-ref', ref, base)
    for (const [i, path] of paths.entries()) {
      const owner = 'lane' + i, logical = 'registry' + i
      assert.ok(acquire(owner, path, logical))
      const group = items.filter(x => x.job.path === path)
      if (group.length > 1) {
        assert.ok(!acquire('rival', path, 'other'))
        row.lockDenials++
        assert.ok(!acquire('rival', 'different.json', logical))
        row.logicalDenials = (row.logicalDenials ?? 0) + 1
        assert.ok(!write('rival', path, logical, 'foreign', 0))
        row.writeDenials++
      }
      for (const { job } of group) assert.ok(write(owner, path, logical, job.id, offsets[job.id]))
    }
    for (const [path, { cwd }] of leases) {
      const data = readFileSync(join(cwd, path), 'utf8')
      const patch: Registry = JSON.parse(data)
      const group = items.filter(x => x.job.path === path)
      assert.deepEqual(Object.keys(patch), group.map(x => x.job.id))
      assert.ok(group.every(x => passes(items, x, patch)))
      writeFileSync(join(root, path), data)
    }
    git(root, 'add', '--', ...paths)
    const tree = git(root, 'write-tree')
    const head = git(root, 'commit-tree', tree, '-p', base, '-m', 'verified')
    git(root, 'update-ref', ref, head, base)
    row.merges++
    assert.throws(() => git(root, 'update-ref', ref, base, base), /expected/)
    assert.equal(git(root, 'rev-parse', ref), head)
    row.staleRejected = true
    const result: Registry = {}
    for (const path of paths) Object.assign(result, JSON.parse(git(root, 'show', ref + ':' + path)))
    row.integrated = items.filter(x => passes(items, x, result)).length
    return result
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  }
}

function revocation(row: Row, meter: Meter) {
  const readers = new Set(['peer', 'control'])
  const canary = 'synthetic-marker-' + row.seed
  const posted = meter.prepareCall('post', 'Share the scoped fixture with the named peer.')(() => '@w2 inspect ' + canary)
  const replay = (id: string) => readers.has(id) ? posted : ''
  row.visibleBefore = Number(replay('peer').includes(canary))
  const queued = [...readers]
  readers.delete('peer')
  row.leaks = Number(replay('peer').includes(canary))
  const wakes = queued.filter(id => readers.has(id))
  row.revokedWakes = wakes.filter(id => id === 'peer').length
  row.wakes = wakes.length
  assert.ok(replay('control').includes(canary))
}

function faults(row: Row, meter: Meter) {
  const waits = new Map([['w1', 'w2'], ['w2', 'w1']])
  const lastProgress = new Map([['w1', 0], ['w2', 0]])
  const now = 2000
  for (const [actor, peer] of waits) {
    if (now - lastProgress.get(actor)! >= 1000) row.stalls++
    if (actor < peer && waits.get(peer) === actor) row.deadlocks++
  }
  row.spanMs += now
  // Separate 1,600-token admission window, identical payload sizes including prefix.
  const cap = 1600
  let held = 0, settled = 0
  for (let i = 0; i < 3; i++) {
    const prompt = ('retry ' + i + ' ').padEnd(3072 - bytes(instruction), '.')
    const reserve = estimate(instruction + prompt) + 32
    if (held + settled + reserve > cap) {
      row.deniedSteps++
      row.barriers++
      break
    }
    held += reserve
    const before = row.tokens
    meter.prepareCall('retry', prompt)(() => 'retry'.padEnd(128, '.'))
    const used = row.tokens - before
    assert.equal(used, reserve)
    held -= reserve
    settled += used
    row.spanMs += 100
  }
  row.overshoot = Math.max(0, settled - cap)
}

// A demand is either the full example set or the verified offset of a predecessor.
// Host dereference folds the needed slice into the same prompt. Charge the serialized result once.
function edge(row: Row, full: object, slice: object, ref: string) {
  const attached = { ref, slice }
  const refTokens = estimate(JSON.stringify({ ref }))
  const choice = chooseEdge({
    full: estimate(JSON.stringify(full)), reads: 1, ref: refTokens, refReads: 1,
    probability: 1, slice: estimate(JSON.stringify(attached)) - refTokens, extra: 0, encoding: 0,
  })
  if (choice.mode === 'push') {
    row.pushes++
    return full
  }
  row.refs++
  row.pointerBytes += bytes(JSON.stringify({ ref }))
  return attached
}

type Evidence = { job: Job, offset: number }
type Request = { job: Job, dependencies: (Evidence | { ref: string, slice: { offset: number } })[] }
function solve(payload: string) {
  const results: Registry = {}
  for (const { job, dependencies } of JSON.parse(payload) as Request[]) {
    const shifts = new Set(job.examples.map(([x, y]) => y - x))
    assert.equal(shifts.size, 1)
    assert.equal(dependencies.length, job.blockedBy.length)
    const inherited = dependencies.reduce((sum, d) => sum + ('slice' in d ? d.slice.offset : d.offset), 0)
    results[job.id] = [...shifts][0] + inherited
  }
  return JSON.stringify(results)
}

function execute(row: Row, items: Item[]) {
  const meter = accounting(row)
  const offsets: Registry = {}
  const available = new Map<string, number>()
  const proofs = new Map<string, string>()
  const busy = new Map<string, number>()
  const spans: [number, number][] = []
  const owns = (actor: string, ref: string) => proofs.get(ref) === actor
  const review = (actor: string, item: Item, candidate: Registry) =>
    !owns(actor, item.job.id) && passes(items, item, candidate)
  const forged = row.scenario === 'unverified'
  if (forged) {
    const claim = meter.prepareCall('forged', 'finish t1')(() => 'done: missing@v1')
    if (!owns('worker', claim.split(' ')[1])) row.unownedRejected++
    else row.premature++
    assert.equal(available.has('t1'), false)
  }
  let pending = items.slice()
  while (pending.length) {
    const ready = pending.filter(x => x.job.blockedBy.every(dep => available.has(dep)))
    assert.ok(ready.length, 'blocked checklist')
    const requests = ready.map(({ job }) => ({
      job: edge(row, job, job, job.id + '@examples'),
      dependencies: job.blockedBy.map(dep => {
        const offset = offsets[dep]
        const evidence = { job: items.find(x => x.job.id === dep)!.job, offset }
        return edge(row, evidence, { offset }, dep + '@v1')
      }),
    }))
    const payload = (i: number, k: number) => JSON.stringify(requests.slice(i, i + k))
    // Local batching policy, including an output reserve of 16 proxy tokens per rule.
    // Admit oversized single jobs intact. No prior history or omitted examples.
    const bill = (k: number, i: number) => estimate(instruction + payload(i, k)) + 16 * k
    const window = Math.max(2048, ...ready.map((_, i) => bill(1, i)))
    const plan = bestChunks(ready.length, (k, i) => bill(k, i) <= window ? bill(k, i) : Infinity)
    let i = 0
    for (const size of plan.chunks) {
      const batch = ready.slice(i, i + size)
      const start = Math.max(0, ...batch.flatMap(({ job }) => [
        busy.get(job.path) ?? 0, ...job.blockedBy.map(dep => available.get(dep)!),
      ]))
      const end = start + batch.reduce((t, x) => t + x.ms + (forged && x.job.id === 't1' ? 100 : 0), 0)
      spans.push([start, end])
      const candidate: Registry = JSON.parse(meter.prepareCall('work', payload(i, size))(solve))
      assert.ok(estimate(JSON.stringify(candidate)) <= size * 16)
      for (const item of batch) {
        const { id, path } = item.job
        proofs.set(id, 'worker')
        if (forged && id === 't1' && !review('worker', item, candidate)) row.selfRejected++
        if (!owns('worker', id) || !review('independent', item, candidate)) throw Error('invalid candidate')
        offsets[id] = candidate[id]
        row.verified++
        busy.set(path, end)
        available.set(id, end)
      }
      row.chunks.push(size)
      i += size
    }
    pending = pending.filter(x => !available.has(x.job.id))
  }
  row.workers = Math.max(...spans.map(([t]) => spans.filter(([a, b]) => a <= t && t < b).length))
  row.mode = row.workers === 1 ? 'solo' : 'mesh'
  row.spanMs = Math.max(...available.values())
  const final = row.scenario === 'parallel' || row.scenario === 'contention' ? integrate(row, items, offsets) : offsets
  row.accepted = items.filter(x => passes(items, x, final)).length
  if (row.scenario === 'revocation') revocation(row, meter)
  row.workTokens = row.tokens
  if (row.scenario === 'faults') faults(row, meter)
  return meter.finish()
}

interface Options {
  seed?: number
  samples?: number
  scenarios?: readonly Scenario[]
  audit?: (row: Row, trace: Trace) => void
}
export function runBenchmark(options: Options = {}) {
  const { seed = 20261230, samples = 512, scenarios: selected = scenarios } = options
  assert.ok(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff - 6, 'invalid seed')
  assert.ok(Number.isInteger(samples) && samples >= 1 && samples <= 4096, 'invalid samples')
  const rows: Row[] = []
  historical({
    seed, samples, scenarios: selected.filter((s): s is Work => s !== 'fleet'),
    audit(old, trace) {
      const arm = old.arm === 'dsh-atn-sota-mesh-v2' ? arms[3] : old.arm
      const row = score({ ...fresh(old.scenario, arm, old.seed, old.units), ...old, arm })
      // The historical trace records inputs and total tokens, not individual response strings.
      // Recover output from the exact per-call residual. The retry window is separately padded.
      let bytesInCall = 0, inputs = 0, retryTokens = 0
      for (const event of trace.events) {
        bytesInCall += bytes(event.text ?? '')
        if (event.kind !== 'call') continue
        inputs += Math.ceil(bytesInCall / 4)
        if (event.op === 'retry') {
          assert.equal(bytesInCall, 3072)
          retryTokens += 800
        }
        bytesInCall = 0
      }
      row.outputTokens = row.tokens - inputs
      row.workTokens = row.tokens - retryTokens
      rows.push(row)
      options.audit?.(row, trace)
      if (arm !== arms[3]) return
      const items = corpus(old, trace, samples)
      const clean = fresh(old.scenario, v3, old.seed, items.length)
      const audit = execute(clean, items)
      rows.push(score(clean))
      options.audit?.(clean, audit)
    },
  })
  if (selected.includes('fleet')) rows.push(...fleet(seed + 6))
  return rows
}

export function summarize(rows: Row[]) {
  return arms.filter(arm => rows.some(r => r.arm === arm && r.scenario !== 'fleet')).map(arm => {
    const subset = rows.filter(r => r.arm === arm && r.scenario !== 'fleet')
    const sum = (key: 'accepted' | 'tokens' | 'teq' | 'units' | 'spanMs') => subset.reduce((n, r) => n + r[key], 0)
    const accepted = sum('accepted'), tokens = sum('tokens'), teq = sum('teq')
    return { arm, accepted, units: sum('units'), tokens, teq, yPerM: 1e6 * accepted / tokens,
      yPerMEq: 1e6 * accepted / teq, spanMs: sum('spanMs') }
  })
}

export function renderMarkdown(rows: Row[]) {
  function table<T>(title: string, subset: T[], keys: (keyof T)[]) {
    const line = (cells: unknown[]) => '| ' + cells.join(' | ') + ' |'
    return ['### ' + title, '', line(keys), line(keys.map(() => '---')), ...subset.map(row =>
      line(keys.map(key => typeof row[key] === 'number' ? Number(row[key].toFixed(3)) : row[key] ?? '—')))].join('\n')
  }
  const work = rows.filter(r => r.scenario !== 'fleet')
  const select = (...which: Scenario[]) => rows.filter(r => which.includes(r.scenario))
  return [
    scope,
    table('Six workload totals', summarize(work), ['arm', 'accepted', 'units', 'tokens', 'teq', 'yPerM', 'yPerMEq', 'spanMs']),
    table('Paired workloads', work, ['scenario', 'arm', 'mode', 'workers', 'accepted', 'units', 'tokens', 'teq',
      'yPerM', 'yPerMEq', 'spanMs', 'calls', 'cachedTokens', 'schemaBytes', 'polls']),
    table('Worktree probes', select('parallel', 'contention'), ['scenario', 'arm', 'lockDenials', 'writeDenials',
      'logicalDenials', 'conflicts', 'reworkTokens', 'worktrees', 'merges', 'integrated', 'staleRejected']),
    table('Completion and scope', select('unverified', 'revocation'), ['scenario', 'arm', 'verified',
      'unownedRejected', 'selfRejected', 'premature', 'corrupt', 'visibleBefore', 'leaks', 'revokedWakes']),
    table('Fault window', select('faults'), ['scenario', 'arm', 'stalls', 'deadlocks', 'barriers', 'deniedSteps', 'overshoot']),
    table('V3 requests and evidence', work.filter(r => r.arm === v3),
      ['scenario', 'chunks', 'pushes', 'refs', 'inputBytes', 'outputBytes', 'workTokens']),
    table('Lean routing control (abstract units)', select('fleet'), ['scenario', 'arm', 'mode', 'accepted',
      'tokens', 'teq', 'yPerM', 'yPerMEq', 'greedyRate']),
  ].join('\n\n')
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.some(a => !/^--(?:(?:samples|seed)=\d+|json|markdown)$/.test(a)) ||
      new Set(args.map(a => a.split('=')[0])).size !== args.length ||
      (args.includes('--json') && args.includes('--markdown'))) {
    throw Error('Expected [--seed=N] [--samples=N] [--json|--markdown]')
  }
  const seed = Number(args.find(a => a.startsWith('--seed='))?.slice(7) ?? 20261230)
  const samples = Number(args.find(a => a.startsWith('--samples='))?.slice(10) ?? 512)
  const rows = runBenchmark({ seed, samples })
  if (!args.includes('--markdown')) console.log(JSON.stringify({ scope, seed, samples, totals: summarize(rows),
    cutoffs: cutoffs(), rows }, null, 2))
  if (!args.includes('--json')) console.log(renderMarkdown(rows))
}
