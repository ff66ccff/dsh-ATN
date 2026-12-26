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

const cli = 'experiments/mesh/astra-pilot/run.ts'
const config = JSON.parse(readFileSync('experiments/mesh/astra-pilot/pilot.json', 'utf8'))
const seeds = [1, 2, 3, 4].map(n => String(n).repeat(64))
const frozen = freezePilot(config, seeds)
const sha = (value: string) => createHash('sha256').update(value).digest('hex')
function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'astra-pilot-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const pilot = join(dir, 'plan')
  mkdirSync(pilot)
  writeFileSync(join(pilot, 'private-seeds.json'), JSON.stringify(seeds))
  writeFileSync(join(pilot, 'manifest.json'), JSON.stringify(frozen.manifest) + '\n')
  return { pilot, sha256: frozen.sha256, out: join(dir, 'out'), arm: 'solo-one' as const }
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
