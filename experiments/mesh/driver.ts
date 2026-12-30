import { isDeepStrictEqual } from 'node:util'
import { register, start, type Fixture, type Ref } from './corpus/index.ts'
import { arms, integer, makePlan, type Arm, type Plan, type Usage } from './plan.ts'
import { preflight } from './preflight.ts'
import { analyze, type Run } from './stats.ts'

type Message = { from: number, to: number, via: 'native' | 'ref' | 'text' }
type Trial = ReturnType<typeof start>
type BoundFixture = { fixture: Fixture, entry: ReturnType<typeof register> }

// Trusted, synchronous simulation scripts. A fresh closure per cell retains
// participant state across turns. The grader, clock and upcoming update stay private.
export interface ArmHost {
  spawn(count: number): void
  batch(tokens: readonly number[], elapsedMs: number): void
  read(ref: Ref, member?: number): ReturnType<Trial['read']>
  send(from: number, to: number, via: Message['via']): void
  submit(answer: unknown): void
  missing(): never
}

export type ArmDriver = (context: { arm: Arm, seed: number, brief: Fixture['brief'] }) =>
  (host: ArmHost, update: { index: Ref[] } | null) => void

interface Simulation {
  manifest: unknown
  registeredSha256: string
  fixtures: readonly Fixture[]
  drivers: Readonly<Record<Arm, ArmDriver>>
  checks?: Parameters<typeof analyze>[3]
  preflight?: unknown
}

export class PreflightError extends Error {
  readonly report?: ReturnType<typeof preflight>

  constructor(report?: ReturnType<typeof preflight>) {
    super(report ? 'preflight-blocked' : 'invalid-preflight')
    this.report = freeze(report)
  }
}

function checkBudget(plan: Plan, input: Simulation) {
  // Only omission selects the original unchecked simulation.
  if (!Object.hasOwn(input, 'preflight')) return
  let report
  try {
    report = preflight(plan, input.preflight)
  } catch {
    // Validation errors can include raw input, including rejected secret fields.
    throw new PreflightError()
  }
  if (!report.executable) throw new PreflightError(report)
  return report
}

export function checkInjection(fixture: Fixture, schedule: Plan['manifest']['counterexampleInjection']) {
  if (fixture.family !== 'counterexample') {
    if (fixture.injection !== null) throw new Error('Unexpected injection')
    return
  }
  const event = fixture.injection
  if (!event || event.mode !== 'external-time' || event.atMs !== 60_000 || event.version !== 'r2' || !schedule ||
      (schedule.mode === 'external-time' ? schedule.atMs !== event.atMs : schedule.version !== event.version)) {
    throw new Error('Injection schedule mismatch')
  }
  const { supersedes, source } = fixture.oracle
  const available = (ref: Ref) => fixture.materials.some(m => isDeepStrictEqual(m.ref, ref))
  if (!isDeepStrictEqual(fixture.brief.index, [supersedes]) || supersedes.version !== 'r1' || !available(supersedes) ||
      !Array.isArray(event.index) || event.index.length !== 2 || event.index[0].id === event.index[1].id ||
      !event.index.some(ref => isDeepStrictEqual(ref, source)) ||
      event.index.some(ref => ref.version !== 'r2' || !available(ref))) {
    throw new Error('Invalid blind injection index')
  }
}

function bind(plan: Plan, fixtures: readonly Fixture[]) {
  const { version, phase, questions, counterexampleInjection } = plan.manifest
  if (version !== 2 || phase !== 'pilot') throw new Error('Expected a v2 pilot')
  const byId = new Map<string, BoundFixture>()
  for (const fixture of structuredClone(fixtures)) {
    const entry = register(fixture)
    if (byId.has(entry.id)) throw new Error('Duplicate fixture')
    byId.set(entry.id, { fixture, entry })
  }
  if (questions.length !== byId.size) throw new Error('Fixture count mismatch')
  for (const question of questions) {
    const bound = byId.get(question.id)
    if (!bound || bound.fixture.format !== 'mesh-corpus-v1' || question.family === 'recovery' ||
        !isDeepStrictEqual(bound.entry, question)) throw new Error('Fixture registration mismatch')
    checkInjection(bound.fixture, counterexampleInjection)
  }
  return byId
}

type Timing = {
  plannedAtMs: number
  openedAtMs: number | null
  rootAtMs: number | null
  visibleAtMs: number | null
}

function runCell(plan: Plan, { fixture, entry }: BoundFixture, seed: number, arm: Arm, driver: ArmDriver) {
  const { limits, maxMicroUsdPerToken } = plan.manifest
  const { id: questionId, sha256 } = entry
  const usage: Usage = { tokens: 0, requests: 0, elapsedMs: 0, concurrency: 0, spawns: 0, readBytes: 0 }
  const event = fixture.injection
  const injection: Timing | null = event && {
    plannedAtMs: event.atMs, openedAtMs: null, rootAtMs: null, visibleAtMs: null,
  }
  let update: { index: Ref[] } | null = null
  let stopped: Run['outcome'] | undefined
  let closed = false
  const halt = Symbol()
  const interrupt = Symbol()
  function active() {
    if (closed) throw new Error('Cell closed')
    if (stopped) throw halt
    if (update && injection?.visibleAtMs === null) throw interrupt
  }
  function stop(reason: Run['outcome']): never {
    stopped ??= reason
    throw halt
  }

  const trial = start(fixture, sha256, bytes => {
    if (bytes > limits.readBytes - usage.readBytes) stop('over-budget')
    usage.readBytes += bytes
    return true
  })
  // Delivery is tied to virtual time, never to a particular read or answer.
  // A running batch finishes before the root can act on its queued update.
  function advance(ms: number) {
    const remaining = limits.elapsedMs - usage.elapsedMs
    usage.elapsedMs += Math.min(ms, remaining)
    if (event && injection && !update && usage.elapsedMs >= event.atMs) {
      update = trial.inject(event.atMs, event.version)
      if (!update) stop('missing')
      injection.openedAtMs = injection.rootAtMs = event.atMs
    }
    if (ms > remaining) stop('timeout')
  }

  let reads = 0
  const seen = new Set<string>()
  const readsByMember = [0]
  const messages: Message[] = []
  const host: ArmHost = {
    spawn(count) {
      active()
      if (integer(count, 1) > limits.spawns - usage.spawns) stop('over-budget')
      usage.spawns += count
    },
    batch(tokens, elapsedMs) {
      active()
      const width = integer(tokens.length, 1)
      const total = tokens.reduce((sum, n) => sum + integer(n), 0)
      integer(elapsedMs)
      if (width > limits.concurrency || width > limits.requests - usage.requests ||
          total > limits.tokens - usage.tokens) stop('over-budget')
      usage.concurrency = Math.max(width, usage.concurrency)
      usage.requests += width
      usage.tokens += total
      advance(elapsedMs)
      active() // preempt the old turn at the first boundary after release
    },
    read(ref, member = 0) {
      active()
      integer(member, 0, usage.spawns)
      const body = trial.read(ref)
      if (body) {
        reads++
        readsByMember[member] = (readsByMember[member] ?? 0) + 1
        seen.add(ref.id + '/' + ref.version)
      }
      return body
    },
    send(from, to, via) {
      active()
      integer(from, 0, usage.spawns)
      integer(to, 0, usage.spawns)
      host.batch([24], 10)
      messages.push({ from, to, via })
    },
    submit(answer) {
      active()
      trial.submit(answer)
    },
    missing() {
      active()
      return stop('missing')
    },
  }

  try {
    const turn = driver({ arm, seed, brief: trial.brief })
    try {
      turn(host, null)
    } catch (error) {
      if (error !== interrupt) throw error
    }
    if (injection && !stopped) {
      advance(Math.max(0, injection.plannedAtMs - usage.elapsedMs))
      injection.visibleAtMs = usage.elapsedMs
      turn(host, update)
    }
  } catch (error) {
    if (error !== halt) stopped ??= 'failure'
  }
  closed = true
  const grade = trial.finish()
  const row: Run = {
    planSha256: plan.sha256, questionId, seed, arm, usage: { ...usage }, outcome: stopped ?? grade.outcome,
    costMicroUsd: maxMicroUsdPerToken === null ? null : usage.tokens * maxMicroUsdPerToken,
  }
  const trace = { questionId, seed, arm, reads, readsByMember, repeatReads: reads - seen.size, messages, injection, grade }
  return { row, trace }
}

function freeze<T>(value: T): Readonly<T> {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}

export function simulate(input: Simulation) {
  if (typeof input.registeredSha256 !== 'string') throw new Error('Missing registered SHA-256')
  const plan = makePlan(input.manifest, input.registeredSha256)
  const fixtures = bind(plan, input.fixtures)
  const budget = checkBudget(plan, input)
  const drivers = { ...input.drivers }
  for (const arm of arms) if (typeof drivers[arm] !== 'function') throw new Error('Missing driver for ' + arm)
  const checks = { ...input.checks }
  const rows: Run[] = []
  const traces: ReturnType<typeof runCell>['trace'][] = []
  for (const { questionId, seed, order } of plan.blocks) {
    const bound = fixtures.get(questionId)!
    for (const arm of order) {
      const { row, trace } = runCell(plan, bound, seed, arm, drivers[arm])
      rows.push(row)
      traces.push(trace)
    }
  }
  const report = analyze(plan.manifest, plan.sha256, rows, checks)
  if (!('v2' in report)) throw new Error('Expected v2 statistics')
  const mode = 'stub/simulation'
  const notice = '仅用于验证离线流程，脚本模拟不能证明模型性能。'
  return freeze({
    mode, notice, issuedRequests: 0, actualCostMicroUsd: 0, plan, checks, rows, traces, report,
    ...(budget && { preflight: budget }),
  })
}
