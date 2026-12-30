import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { freezePilot } from '../../../experiments/mesh/astra-pilot/protocol.ts'
import { checkResults } from '../../../experiments/mesh/astra-pilot/results.ts'
import { runPilot, type PilotSend } from '../../../experiments/mesh/astra-pilot/run.ts'
import { generate } from '../../../experiments/mesh/corpus/index.ts'

const cli = 'experiments/mesh/astra-pilot/run.ts'
const config = JSON.parse(readFileSync('experiments/mesh/astra-pilot/pilot.json', 'utf8'))
const seeds = [1, 2, 3, 4].map(n => String(n).repeat(64))
const frozen = freezePilot(config, seeds)
const sha = (value: string) => createHash('sha256').update(value).digest('hex')
function setup(t: TestContext, plan = frozen) {
  const dir = mkdtempSync(join(tmpdir(), 'astra-pilot-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const pilot = join(dir, 'plan')
  mkdirSync(pilot)
  writeFileSync(join(pilot, 'private-seeds.json'), JSON.stringify(seeds))
  writeFileSync(join(pilot, 'manifest.json'), JSON.stringify(plan.manifest) + '\n')
  return { pilot, sha256: plan.sha256, out: join(dir, 'out'), arm: 'solo-one' as const }
}

function clock() {
  let ms = 0
  return {
    now: () => ms,
    setTimer(delay: number, fire: () => void) {
      if (delay !== 60_000) return () => {}
      const job = setImmediate(() => { ms += delay; fire() })
      return () => clearImmediate(job)
    },
  }
}

const ok = (op: object) => ({
  status: 'ok' as const, text: JSON.stringify(op), usage: { inputTokens: 12, outputTokens: 4, reasoningTokens: 2 },
  costMicroUsd: null,
})

test('dry run verifies registration without loading a transport or claiming a cell, rejects unsupported labels and drift', t => {
  const opts = setup(t)
  const invoke = (...args: string[]) => spawnSync(process.execPath,
    ['--import', 'tsx/esm', cli, '--dry-run', '--pilot', opts.pilot, '--sha256', opts.sha256, ...args], { encoding: 'utf8' })
  const check = invoke()
  assert.equal(check.status, 0, check.stderr)
  const report = JSON.parse(check.stdout)
  assert.equal(report.issuedRequests, 0)
  assert.equal(report.concurrency, 8)
  assert.equal(report.maxRequests, 96)
  assert.equal(report.maxTokens, 786432)
  assert.equal(report.costMicroUsd, null)
  assert.equal(report.model, 'ccs-pirte-copy/gpt-6.3-astra')
  assert.equal(report.reasoning, 'max')
  assert.equal(report.arm, 'solo-one')
  const v2 = invoke('--profile', 'v2', '--waiver', 'unpriced-unlimited')
  assert.equal(v2.status, 0, v2.stderr)
  const v2Report = JSON.parse(v2.stdout)
  assert.equal(v2Report.profile, 'v2')
  assert.equal(v2Report.concurrency, 8)
  assert.equal(v2Report.runs, 12)
  assert.equal(v2Report.maxRequests, 384)
  assert.equal(v2Report.maxTokens, null)
  assert.equal(v2Report.requestMs, 300_000)
  assert.equal(v2Report.cellMs, 900_000)
  assert.equal(v2Report.costMicroUsd, null)
  const rawV1 = invoke('--transport', 'raw')
  assert.equal(rawV1.status, 0, rawV1.stderr)
  assert.equal(JSON.parse(rawV1.stdout).maxRequests, 96)
  const rawV2 = invoke('--profile', 'v2', '--transport', 'raw', '--waiver', 'unpriced-unlimited')
  assert.equal(rawV2.status, 0, rawV2.stderr)
  const rawReport = JSON.parse(rawV2.stdout)
  assert.equal(rawReport.transport, 'raw')
  assert.equal(rawReport.planSha256, v2Report.planSha256)
  assert.equal(rawReport.maxRequests, 384)
  assert.equal(invoke('--profile', 'v2').status, 2)
  assert.equal(invoke('--profile', 'v3').status, 2)
  const batch = invoke('--arm', 'solo-batch', '--waiver', 'unpriced-unlimited')
  assert.equal(batch.status, 0, batch.stderr)
  assert.deepEqual(JSON.parse(batch.stdout), {
    ...report, arm: 'solo-batch', waiver: 'unpriced-unlimited', maxTokens: null, runs: 12,
    maxRequests: 96, cellMs: 600_000, requestMs: 120_000, planSha256: frozen.sha256,
  })
  assert.equal(invoke('--arm', 'both').status, 2)
  assert.equal(invoke('--arm', 'N').status, 2)
  assert.equal(invoke('--live').status, 2)
  writeFileSync(join(opts.pilot, 'manifest.json'), 'private-never-echo')
  const failed = invoke()
  assert.equal(failed.status, 2)
  assert.ok(!(failed.stdout + failed.stderr).includes('private-never-echo'))
  assert.equal(readdirSync(opts.pilot).length, 2)
})

test('offline full waves use only the registered prompts, ordered reads and blind r2, with a bounded one-shot journal', async t => {
  const opts = { ...setup(t), arm: 'both' as const }
  const calls: Parameters<PilotSend>[0][] = []
  let active = 0, peak = 0
  const send: PilotSend = async request => {
    calls.push(request)
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    active--
    const [system, input] = request.prompt.split('\n')
    const { index, reads, last } = JSON.parse(input)
    const pending = index.filter((r: any) => !reads.some((m: any) => m.ref.id === r.id))
    if (pending.length) {
      const width = system === frozen.manifest.prompts['solo-one'] ? 1 : 6
      return ok({ action: 'read', refs: pending.slice(0, width) })
    }
    const current = reads.at(-1).body.releases?.find((r: any) => r.state === 'current')
    if (current) return ok({ action: 'submit', answer: {
      endpoint: current.endpoint, version: current.version, sources: reads.map((r: any) => r.ref),
    } })
    const prior = reads[0]
    const probe = reads.slice(1).find((r: any) => r.body.target && r.body.target === prior.body.target)
    if (probe) return ok({ action: 'submit', answer: {
      supersedes: prior.ref, source: probe.ref, loader: probe.body.loader,
      dependencies: probe.body.dependencies, mounted: false, verdict: 'failure',
    } })
    return ok({ action: 'submit', answer: { last, placeholder: 'private-never-echo' } })
  }
  const report = await runPilot({ ...opts, send, clock })
  assert.equal(report.mode, 'offline-fake')
  assert.equal(report.issuedRequests, 0)
  assert.equal(report.costMicroUsd, null)
  assert.ok(peak > 1 && peak <= 8)
  assert.equal(new Set(calls.map(c => c.idempotencyKey)).size, calls.length)
  for (const req of calls) {
    assert.equal(req.model, 'ccs-pirte-copy/gpt-6.3-astra')
    assert.equal(req.reasoning, 'max')
    assert.equal(req.attempt, 1)
    assert.equal(req.maxInputTokens, 4096)
    assert.equal(req.maxOutputTokens, 4096)
    assert.ok(Object.values(frozen.manifest.prompts).includes(req.prompt.split('\n')[0]))
    assert.doesNotMatch(req.prompt, /oracle|sha256|grade|clusterId|corrected/)
    for (const seed of seeds) assert.ok(!req.prompt.includes(seed))
  }
  const read = (file: string) => readFileSync(join(opts.out, file), 'utf8')
  const rows = JSON.parse(read('rows.json'))
  assert.deepEqual(checkResults(frozen, rows), { missing: 0, overruns: 0 })
  assert.equal(rows.rows.filter((r: any) => r.outcome === 'success').length, 18)
  const traces = read('traces.jsonl').trim().split('\n')
  assert.equal(traces.length, 24)
  const hashes = new Set(traces.map(sha))
  for (const row of rows.rows) {
    assert.ok(hashes.has(row.traceSha256))
    assert.ok(row.calls.every((c: any) => c.reasoningTokens === 2 && c.costMicroUsd === null))
    if (row.injection) assert.equal(row.injection.visibleAtMs, 60_000)
    if (row.questionId.startsWith('parallel')) assert.equal(row.calls.length, row.arm === 'solo-one' ? 7 : 2)
  }
  assert.deepEqual(JSON.parse(read('report.json')), report)
  const archive = readdirSync(opts.out).map(read).join('')
  assert.doesNotMatch(archive, /private-never-echo|oracle|endpoint|读取用|renderCount/)
  for (const seed of seeds) assert.ok(!archive.includes(seed))
  const count = calls.length
  await assert.rejects(runPilot({ ...opts, send, clock, out: opts.out + '-again' }))
  assert.equal(calls.length, count)
})

test('solo-one schedules all registered cells through one global pool of eight', async t => {
  const opts = setup(t)
  let active = 0, peak = 0
  const send: PilotSend = async request => {
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setTimeout(resolve, 5))
    active--
    const { index, reads, last } = JSON.parse(request.prompt.split('\n')[1])
    const pending = index.filter((r: any) => !reads.some((m: any) => m.ref.id === r.id))
    if (pending.length) return ok({ action: 'read', refs: pending.slice(0, 1) })
    const current = reads.at(-1).body.releases?.find((r: any) => r.state === 'current')
    if (current) return ok({ action: 'submit', answer: {
      endpoint: current.endpoint, version: current.version, sources: reads.map((r: any) => r.ref),
    } })
    const prior = reads[0]
    const probe = reads.slice(1).find((r: any) => r.body.target && r.body.target === prior.body.target)
    if (probe) return ok({ action: 'submit', answer: {
      supersedes: prior.ref, source: probe.ref, loader: probe.body.loader,
      dependencies: probe.body.dependencies, mounted: false, verdict: 'failure',
    } })
    return ok({ action: 'submit', answer: { last, placeholder: 'private-never-echo' } })
  }

  const report = await runPilot({ ...opts, send, clock })
  assert.equal(report.runs, 12)
  assert.equal(peak, 8)
})

test('v2 keeps requests after eight, accepts 300 second calls and stops at 32', async t => {
  const opts = { ...setup(t), profile: 'v2' as const, waiver: 'unpriced-unlimited' as const }
  let totalCalls = 0
  let maxTimeout = 0
  const send: PilotSend = async request => {
    maxTimeout = Math.max(maxTimeout, request.timeoutMs)
    totalCalls++
    const { index } = JSON.parse(request.prompt.split('\n')[1])
    return ok({ action: 'read', refs: [index[0]] })
  }

  const report = await runPilot({ ...opts, send, clock })
  const data = JSON.parse(readFileSync(join(opts.out, 'rows.json'), 'utf8'))
  assert.equal(report.profile, 'v2')
  assert.equal(report.requestMs, 300_000)
  assert.equal(report.cellMs, 900_000)
  assert.equal(report.maxRequests, 384)
  assert.equal(report.attempts, 384)
  assert.equal(totalCalls, 384)
  assert.equal(report.tokens, 384 * 16)
  assert.equal(report.costMicroUsd, null)
  assert.equal(maxTimeout, 300_000)
  const activeRows = data.rows.filter((row: any) => row.arm === 'solo-one')
  assert.equal(activeRows.length, 12)
  assert.ok(activeRows.every((row: any) => row.calls.length > 8))
  assert.ok(activeRows.every((row: any) => row.calls.length === 32))
  assert.equal(data.rows.filter((row: any) => row.outcome === 'over-budget').length, 12)
  assert.equal(data.rows.filter((row: any) => row.reason === 'not-run').length, 12)
  assert.equal(data.rows.some((row: any) => row.outcome === 'timeout'), false)
})

test('raw transport is recorded offline while default v1 keeps its codex-compatible binding', async t => {
  const opts = setup(t)
  const rawOpts = setup(t)
  const send: PilotSend = async () => ok({ action: 'submit', answer: {} })
  const v1 = await runPilot({ ...opts, send, clock })
  const raw = await runPilot({ ...rawOpts, profile: 'v2', transport: 'raw', waiver: 'unpriced-unlimited', send, clock })
  const v1Binding = JSON.parse(readFileSync(join(opts.out, 'binding.json'), 'utf8'))
  const rawBinding = JSON.parse(readFileSync(join(rawOpts.out, 'binding.json'), 'utf8'))
  assert.equal(v1.transport, undefined)
  assert.equal(v1Binding.transport, undefined)
  assert.equal(raw.transport, 'raw')
  assert.equal(rawBinding.transport, 'raw')
  assert.equal(raw.planSha256, v1.planSha256)
  assert.equal(raw.requestMs, 300_000)
  assert.equal(raw.cellMs, 900_000)
  assert.equal(raw.costMicroUsd, null)
})

test('solo-one never retries, preserves missing placeholders and rejects over-limit replies before grading', async t => {
  const opts = setup(t)
  let i = 0
  const send: PilotSend = async req => {
    i++
    const { index } = JSON.parse(req.prompt.split('\n')[1])
    if (index.length === 6) return { ...ok({}), status: 'retryable' }
    if (req.prompt.includes('current')) return { ...ok({}), usage: { inputTokens: 4097, outputTokens: 1 } }
    return { ...ok({}), text: 'private-never-echo' }
  }
  await runPilot({ ...opts, send, clock })
  const data = JSON.parse(readFileSync(join(opts.out, 'rows.json'), 'utf8'))
  checkResults(frozen, data)
  assert.equal(data.rows.filter((r: any) => r.reason === 'not-run').length, 12)
  assert.equal(data.rows.filter((r: any) => r.outcome === 'over-budget').length, 3)
  assert.equal(data.rows.filter((r: any) => r.reason === 'transport').length, 3)
  assert.equal(i, 12)
})

test('solo-batch shares the frozen registration once, with eight slots, ordered reads and blind r2', async t => {
  const plan = freezePilot({ ...config, pricingMode: 'unlimited-unpriced' }, seeds)
  const opts = { ...setup(t, plan), waiver: 'unpriced-unlimited' as const, clock }
  const submit = ok({ action: 'submit', answer: {} })
  const one = await runPilot({ ...opts, send: async () => submit })
  const batch = { ...opts, arm: 'solo-batch' as const, out: opts.out + '-batch' }
  const requests: Parameters<PilotSend>[0][] = []
  let active = 0, peak = 0
  const send: PilotSend = async req => {
    requests.push(req)
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setImmediate(resolve))
    active--
    const { task, index, reads, last } = JSON.parse(req.prompt.split('\n')[1])
    if (task.includes('current')) return ok({ action: 'read', refs: [index[0]] })
    if (index.length === 6) {
      if (reads.length) return { ...submit, status: 'retryable' }
      const [a, b, c, d, , f] = index
      return ok({ action: 'read', refs: [f, b, { ...c, version: 'r2' }, b, d, a] })
    }
    return last === 'update' ? ok({ action: 'read', refs: index }) : submit
  }
  const report = await runPilot({ ...batch, send })
  assert.equal(report.planSha256, one.planSha256)
  assert.equal(report.runs, 12)
  assert.equal(peak, 8)
  assert.equal(requests.length, 3 * 8 + 3 * 2 + 6 * 3)
  assert.equal(report.tokens, requests.length * 16)
  const { materials } = generate('parallel', seeds[1])
  const [a, b, , d, , f] = materials
  const charged = [f, b, b, d, a].reduce((n, m) => n + Buffer.byteLength(JSON.stringify(m.body)), 0)
  for (const req of requests) {
    const [prompt, input] = req.prompt.split('\n')
    assert.equal(prompt, plan.manifest.prompts['solo-batch'])
    assert.equal(req.attempt, 1)
    assert.equal(req.timeoutMs, 120_000)
    assert.equal(req.maxInputTokens, Number.MAX_SAFE_INTEGER)
    const { index, reads, results, last } = JSON.parse(input)
    if (last === null) assert.ok(index.every((r: any) => r.version === 'r1'))
    if (index.length === 6 && reads.length) {
      assert.deepEqual(results, [f.ref, b.ref, null, b.ref, d.ref, a.ref])
      assert.deepEqual(reads, [f, b, d, a])
    }
  }
  const data = JSON.parse(readFileSync(join(batch.out, 'rows.json'), 'utf8'))
  assert.deepEqual(checkResults(plan, data, opts.waiver), { missing: 15, overruns: 0 })
  for (const row of data.rows) {
    if (row.arm === 'solo-one') assert.equal(row.reason, 'not-run')
    else if (row.injection) {
      assert.equal(row.injection.visibleAtMs, 60_000)
      assert.equal(row.injection.received, true)
    } else if (row.questionId.startsWith('parallel')) {
      assert.equal(row.readBytes, charged)
      assert.equal(row.reason, 'transport')
      assert.equal(row.calls.length, 2)
    } else assert.equal(row.calls.length, 8)
  }
  assert.equal(sha(readFileSync(join(opts.out, 'rows.json'), 'utf8')), one.resultSha256)
  for (const arm of ['solo-one', 'solo-batch', 'both'] as const) {
    await assert.rejects(runPilot({ ...opts, arm, out: opts.out + '-again-' + arm, send }))
  }
  assert.equal(requests.length, report.attempts)
})

test('verified taskbank binds the first serial, parallel and two distinct counterexamples, with no repeat after failure', async t => {
  const { pilot, out } = setup(t)
  const bank = pilot + '-bank'
  const file = pilot + '-seed'
  writeFileSync(file, seeds[0])
  const make = spawnSync(process.execPath, ['experiments/mesh/corpus/index.ts', 'generate', '--out', bank,
    '--seed-file', file, '--per-family', '2'], { encoding: 'utf8' })
  assert.equal(make.status, 0)
  const sha256 = JSON.parse(make.stdout).sha256
  const questions = JSON.parse(readFileSync(join(bank, 'private/manifest.json'), 'utf8')).questions
  let count = 0
  const send: PilotSend = async () => { count++; throw new Error('private-never-echo') }
  const opts = { bank, sha256, send, clock, out, arm: 'solo-one' as const }
  await assert.rejects(runPilot({ ...opts, sha256: '0'.repeat(64) }))
  assert.equal(count, 0)
  await runPilot(opts)
  const data = JSON.parse(readFileSync(join(out, 'rows.json'), 'utf8'))
  assert.equal(count, 12)
  assert.ok(!JSON.stringify(data).includes('private-never-echo'))
  assert.deepEqual(new Set(data.rows.map((r: any) => r.questionId)), new Set([0, 1, 2, 5].map(i => questions[i].id)))
  assert.equal(data.rows.filter((r: any) => r.reason === 'transport').length, 12)
  await assert.rejects(runPilot({ ...opts, out: out + '-again' }))
  assert.equal(count, 12)
})

test('explicit unlimited unpriced policy accepts 8438+ measured input tokens, still stops after eight requests', async t => {
  const opts = setup(t)
  const send: PilotSend = async req => {
    const { index } = JSON.parse(req.prompt.split('\n')[1])
    const op = req.prompt.includes('current') ? { action: 'read', refs: [index[0]] } : { action: 'submit', answer: {} }
    return { ...ok(op), usage: { inputTokens: 8438, outputTokens: 5000, cacheReadTokens: 30, reasoningTokens: 4000 } }
  }
  const report = await runPilot({ ...opts, send, clock, waiver: 'unpriced-unlimited' })
  const data = JSON.parse(readFileSync(join(opts.out, 'rows.json'), 'utf8'))
  assert.equal(report.waiver, 'unpriced-unlimited')
  assert.equal(report.tokens, (3 * 8 + 3 + 6 * 2) * 13438)
  assert.equal(report.costMicroUsd, null)
  assert.equal(data.rows.filter((r: any) => r.outcome === 'over-budget' && r.calls.length === 8).length, 3)
  assert.equal(data.rows.filter((r: any) => r.outcome === 'failure').length, 9)
  assert.equal(data.rows.filter((r: any) => r.reason === 'not-run').length, 12)
  assert.throws(() => checkResults(frozen, data))
  assert.deepEqual(checkResults(frozen, data, 'unpriced-unlimited'), { missing: 12, overruns: 0 })
})
