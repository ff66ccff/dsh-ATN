import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { parseJson } from '../../../src/mesh/protocol/json.ts'
import { runAstraArmS, type Clock } from '../astra-arm-s.ts'
import { generate, register } from '../corpus/index.ts'
import { loadTaskbank } from '../corpus/taskbank.ts'
import { runPilotAttempt } from '../live-runner.ts'
import { freezePilot, freezeQuestions, protocol } from './protocol.ts'
import { checkResults, resultsSchema } from './results.ts'
import { v2Profile } from './v2-profile.ts'

const route = { model: 'ccs-pirte-copy/gpt-6.3-astra', reasoning: 'max' } as const
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const json = (data: unknown) => JSON.stringify(data) + '\n'
const save = (file: string, data: unknown) => writeFileSync(file, json(data), { flag: 'wx', mode: 0o600, flush: true })
const unlimited = 'unpriced-unlimited'
const transportFile = new URL('../codex-astra-transport.ts', import.meta.url)
const rawTransportFile = new URL('../raw-responses-transport.ts', import.meta.url)
const v2ProfileFile = new URL('./v2-profile.ts', import.meta.url)
type Row = z.infer<typeof resultsSchema>['rows'][number]
type PilotPlan = Parameters<typeof checkResults>[0]
type Input = {
  pilot?: string, bank?: string, sha256: string, arm: Row['arm'] | 'both', waiver?: typeof unlimited,
  profile?: typeof v2Profile.name, transport?: 'raw'
}
type Request = typeof route & {
  kind: 'main', attempt: 1, idempotencyKey: string, prompt: string, signal: AbortSignal,
  timeoutMs: number, maxInputTokens: number, maxOutputTokens: number,
}
const count = z.int().nonnegative()
const meter = z.object({
  inputTokens: count, outputTokens: count, cacheReadTokens: count.nullish(),
  cacheWriteTokens: count.nullish(), reasoningTokens: count.nullish(),
})
export type PilotSend = (request: Request) => Promise<{
  status: 'ok' | 'failed' | 'retryable', text?: string, usage?: z.infer<typeof meter>, costMicroUsd?: number | null
}>

function prepare(input: Input) {
  if (!!input.pilot === !!input.bank || !['solo-one', 'solo-batch', 'both'].includes(input.arm) ||
      (input.waiver !== undefined && input.waiver !== unlimited) ||
      (input.profile !== undefined && input.profile !== v2Profile.name) ||
      (input.profile === v2Profile.name && input.waiver !== unlimited) ||
      (input.transport !== undefined && input.transport !== 'raw')) throw new Error('invalid-pilot')
  const dir = realpathSync(input.pilot ?? input.bank!)
  const config = protocol.parse(parseJson(readFileSync(new URL('pilot.json', import.meta.url), 'utf8')))
  const limits = input.profile === v2Profile.name ? { ...config.limits, ...v2Profile.limits } : config.limits
  const registration = (() => {
    if (input.bank) {
      if (input.waiver) config.pricingMode = 'unlimited-unpriced'
      const bank = loadTaskbank(dir, input.sha256)
      if (bank.manifest.perFamily < 2) throw new Error('insufficient-bank')
      const fixtures = [0, 1, 2, 5].map(i => bank.fixtures[i])
      return { fixtures, plan: freezeQuestions(config, fixtures.map(register)) }
    }
    const seeds = parseJson(readFileSync(join(dir, 'private-seeds.json'), 'utf8')) as string[]
    const content = readFileSync(join(dir, 'manifest.json'), 'utf8')
    const plan = freezePilot(JSON.parse(content).config, seeds)
    if (plan.sha256 !== input.sha256 || json(plan.manifest) !== content) {
      throw new Error('invalid-registration')
    }
    return { plan, fixtures: config.families.map((f, i) => generate(f, seeds[i])) }
  })()
  const runs = input.arm === 'both' ? 24 : 12
  const maxRequests = runs * limits.requests
  const summary = {
    ...route, registrationSha256: input.sha256, planSha256: registration.plan.sha256,
    arm: input.arm, waiver: input.waiver ?? null, runs, concurrency: config.concurrency,
    maxRequests, maxTokens: input.waiver ? null : maxRequests * (limits.maxInputTokens + limits.maxOutputTokens),
    requestMs: limits.requestMs, cellMs: limits.elapsedMs, costMicroUsd: null, retentionEligible: false,
    ...(input.profile ? { profile: input.profile } : {}),
    ...(input.transport ? { transport: input.transport } : {}),
  }
  const validationPlan: PilotPlan = input.profile === v2Profile.name
    ? ({ ...registration.plan, manifest: { ...registration.plan.manifest,
      config: { ...registration.plan.manifest.config, limits: { ...registration.plan.manifest.config.limits, ...v2Profile.limits } } } } as unknown as PilotPlan)
    : registration.plan
  return { ...registration, summary, dir, limits, validationPlan }
}

type Source = ReturnType<typeof prepare>
type Options = Input & { out: string, send: PilotSend, clock?: () => Clock }

async function runCell(source: Source, i: number, options: Options, mode: string) {
  const { plan, fixtures } = source
  const { questions, waves, prompts, config: { injection } } = plan.manifest
  const { limits } = source
  const slot = waves.flat()[i]
  const q = questions.findIndex(question => question.id === slot.questionId)
  const fixture = fixtures[q]
  const calls: Row['calls'] = []
  let error: 'transport' | 'deadline' | 'limit' | undefined
  const bound = options.waiver ? Number.MAX_SAFE_INTEGER : limits.maxInputTokens + limits.maxOutputTokens
  const result = options.arm !== 'both' && slot.arm !== options.arm ? null : await runAstraArmS({
    fixture, registeredSha256: questions[q].sha256, clock: options.clock?.(),
    pilot: { arm: slot.arm, prompt: prompts[slot.arm] },
    limits: {
      requests: limits.requests, elapsedMs: limits.elapsedMs, readBytes: limits.readBytes,
      concurrency: 1, spawns: 0, tokens: options.waiver ? bound : bound * limits.requests,
    },
    client: async (request, signal) => {
      const idempotencyKey = sha(JSON.stringify([plan.sha256, i, calls.length]))
      const timeoutMs = Math.min(request.timeoutMs, limits.requestMs)
      const deadline = AbortSignal.timeout(timeoutMs)
      const stop = AbortSignal.any([signal, deadline])
      const started = performance.now()
      const call: Row['calls'][number] = {
        idSha256: idempotencyKey, elapsedMs: 0, inputTokens: null, outputTokens: null,
        cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, costMicroUsd: null,
      }
      calls.push(call)
      try {
        const reply = await runPilotAttempt(stop, () => options.send({
          ...route, signal: stop, timeoutMs, idempotencyKey, kind: 'main', attempt: 1,
          prompt: request.system + '\n' + request.input,
          maxInputTokens: options.waiver ? bound : limits.maxInputTokens,
          maxOutputTokens: options.waiver ? bound : limits.maxOutputTokens,
        }))
        const usage = meter.parse(reply.usage)
        if ((usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0) > usage.inputTokens ||
            (usage.reasoningTokens ?? 0) > usage.outputTokens || !(usage.inputTokens + usage.outputTokens)) throw new Error()
        Object.assign(call, usage)
        if (!options.waiver && (usage.inputTokens > limits.maxInputTokens || usage.outputTokens > limits.maxOutputTokens)) {
          error = 'limit'
          throw new Error()
        }
        if (reply.status !== 'ok' || typeof reply.text !== 'string' || stop.aborted) throw new Error()
        return { text: reply.text, usage, costMicroUsd: null }
      } catch (e) {
        error ??= stop.aborted || (e instanceof Error && e.message === 'astra-timeout') ? 'deadline' : 'transport'
        throw new Error('request-failed')
      } finally {
        call.elapsedMs = Math.floor(performance.now() - started)
      }
    },
  })
  const elapsedMs = result?.usage.elapsedMs ?? 0
  const readBytes = result?.usage.readBytes ?? 0
  const grade = result?.grade
  const timing: Row['injection'] = fixture.injection ? {
    openedAtMs: null, rootAtMs: null, visibleAtMs: null, ...result?.injection, plannedAtMs: injection.atMs,
    received: !!grade?.received, discovered: !!grade?.discovered, corrected: !!grade?.corrected,
  } : null
  function classify(): Pick<Row, 'outcome' | 'reason'> {
    if (!result) return { outcome: 'missing', reason: 'not-run' }
    if (error === 'deadline' || result.outcome === 'timeout' || elapsedMs > limits.elapsedMs ||
        calls.some(c => c.elapsedMs > limits.requestMs)) return { outcome: 'timeout', reason: 'deadline' }
    if (error === 'limit' || result.outcome === 'over-budget') return { outcome: 'over-budget', reason: 'limit' }
    if (error === 'transport' || !result.usageComplete) return { outcome: 'missing', reason: 'transport' }
    if (timing && (timing.rootAtMs === null || timing.rootAtMs > injection.atMs + injection.maxLatenessMs)) {
      return { outcome: 'missing', reason: 'injection-failed' }
    }
    if (result.outcome === 'success') return { outcome: 'success', reason: null }
    if (result.trajectory.at(-1)?.result === 'invalid-action') return { outcome: 'failure', reason: 'invalid-action' }
    return { outcome: 'failure', reason: timing && !timing.received ? 'unprocessed-update' : 'wrong-answer' }
  }
  const base = { ...slot, ...classify(), elapsedMs, readBytes, calls, injection: timing }
  const trace = JSON.stringify({
    mode, planSha256: plan.sha256, ...base, trajectory: result?.trajectory ?? [], grade: grade ?? null,
  })
  appendFileSync(join(options.out, 'traces.jsonl'), trace + '\n', { flush: true })
  return { ...base, traceSha256: sha(trace) }
}

async function runRegisteredCells(source: Source, options: Options, mode: string) {
  const slots = source.plan.manifest.waves.flat()
  const rows = Array<Row>(slots.length)
  let next = 0
  async function worker() {
    while (true) {
      const i = next++
      if (i >= slots.length) return
      rows[i] = await runCell(source, i, options, mode)
    }
  }
  const width = Math.min(source.plan.manifest.config.concurrency, slots.length)
  await Promise.all(Array.from({ length: width }, worker))
  return rows
}

async function execute(source: Source, options: Options, mode: 'offline-fake' | 'live') {
  const { plan, summary, dir } = source
  const files = [import.meta.url, '../astra-arm-s.ts', '../live-runner.ts', '../corpus/taskbank.ts']
  if (mode === 'live') files.push(transportFile.href)
  if (options.transport === 'raw') files.push(rawTransportFile.href)
  if (options.profile) files.push(v2ProfileFile.href)
  const binding = {
    ...summary, mode, node: process.version,
    sources: files.map(file => sha(readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n'))),
  }
  const bindingSha256 = sha(json(binding))
  mkdirSync(options.out, { mode: 0o700 })
  // Keep the original solo-one claim valid and claim each arm before dispatch.
  const claim = { bindingSha256, planSha256: plan.sha256 }
  if (options.arm !== 'solo-batch') save(dir + '.' + mode + '.started', claim)
  if (options.arm !== 'solo-one') save(dir + '.solo-batch.' + mode + '.started', claim)
  save(join(options.out, 'binding.json'), binding)
  writeFileSync(join(options.out, 'traces.jsonl'), '', { flag: 'wx', mode: 0o600 })
  const rows = await runRegisteredCells(source, options, mode)
  const data = { planSha256: plan.sha256, bindingSha256, rows }
  const checked = checkResults(source.validationPlan, data, options.waiver)
  save(join(options.out, 'rows.json'), data)
  const calls = rows.flatMap(r => r.calls)
  const groups = (subset: Row[]) => ({
    planned: subset.length, success: subset.filter(r => r.outcome === 'success').length,
    missing: subset.filter(r => r.outcome === 'missing').length,
    requests: subset.reduce((n, r) => n + r.calls.length, 0),
    elapsedMs: subset.reduce((n, r) => n + r.elapsedMs, 0),
  })
  const report = {
    ...summary, ...checked, mode, bindingSha256, resultSha256: sha(json(data)),
    issuedRequests: mode === 'live' ? calls.length : 0, attempts: calls.length,
    tokens: calls.reduce((n, c) => n + (c.inputTokens ?? 0) + (c.outputTokens ?? 0), 0),
    unmetered: calls.filter(c => c.inputTokens === null || c.outputTokens === null).length,
    aboveOriginalTokenLimits: calls.filter(c => (c.inputTokens ?? 0) > 4096 || (c.outputTokens ?? 0) > 4096).length,
    byArm: Object.fromEntries(['solo-one', 'solo-batch'].map(arm => {
      const subset = rows.filter(r => r.arm === arm)
      return [arm, { ...groups(subset), byFamily: Object.fromEntries(['serial', 'parallel', 'counterexample'].map(f =>
        [f, groups(subset.filter(r => r.questionId.startsWith(f + '-')))])) }]
    })),
  }
  save(join(options.out, 'report.json'), report)
  return report
}

// Only the CLI can label an archive live. Injected clients always produce offline evidence.
export async function runPilot(options: Options) {
  return execute(prepare(options), options, 'offline-fake')
}

async function main() {
  const { values: v, tokens } = parseArgs({ tokens: true, options: {
    'dry-run': { type: 'boolean' }, live: { type: 'boolean' }, pilot: { type: 'string' },
    bank: { type: 'string' }, sha256: { type: 'string' }, arm: { type: 'string' },
    waiver: { type: 'string' }, profile: { type: 'string' }, transport: { type: 'string' }, out: { type: 'string' },
  } })
  const arm = v.arm ?? 'solo-one'
  if (tokens.length !== Object.keys(v).length || Object.values(v).includes('') ||
      !!v.live === !!v['dry-run'] || !!v.out !== !!v.live || !v.sha256 ||
      arm !== 'solo-one' && arm !== 'solo-batch' || v.waiver && v.waiver !== unlimited ||
      v.live && v.waiver !== unlimited || v.profile && v.profile !== v2Profile.name ||
      v.profile && v.waiver !== unlimited || v.transport && v.transport !== 'raw') throw new Error()
  const input: Input = {
    pilot: v.pilot, bank: v.bank, sha256: v.sha256, arm, waiver: v.waiver ? unlimited : undefined,
    profile: v.profile === v2Profile.name ? v2Profile.name : undefined,
    transport: v.transport === 'raw' ? 'raw' : undefined,
  }
  const source = prepare(input)
  if (!v.live) {
    console.log(JSON.stringify({ ...source.summary, mode: 'dry-run', issuedRequests: 0 }))
    return
  }
  if (source.plan.manifest.config.pricingMode !== 'unlimited-unpriced') throw new Error()
  const bounds = { maxInputTokens: Number.MAX_SAFE_INTEGER, maxOutputTokens: Number.MAX_SAFE_INTEGER }
  let send: PilotSend
  if (v.transport === 'raw') {
    const runner = (await import('../raw-responses-transport.ts')).createAstraRawResponsesTransport({
      concurrency: 8, timeoutMs: source.summary.requestMs,
    }).runner(bounds)
    send = request => runner.send({ ...request, maxCostMicroUsd: null })
  } else {
    const runner = (await import('../codex-astra-transport.ts')).createCodexAstraTransport({
      concurrency: 8, timeoutMs: source.summary.requestMs,
    }).runner(bounds)
    send = request => runner.send(request)
  }
  const report = await execute(source, { ...input, out: v.out!, send }, 'live')
  console.log(JSON.stringify(report))
}

if (import.meta.main) {
  try { await main() } catch {
    console.error(JSON.stringify({ error: 'pilot-run-failed' }))
    process.exitCode = 2
  }
}
