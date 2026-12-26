import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Ajv2020 } from 'ajv/dist/2020.js'

const root = 'experiments/mesh/astra-pilot/'
const ajv = new Ajv2020({ strict: false })
function cli(status: number, ...args: string[]) {
  const r = spawnSync(process.execPath, ['--import', 'tsx/esm', root + 'cli.ts', ...args], { encoding: 'utf8' })
  assert.equal(r.status, status, r.stderr)
  assert.doesNotMatch(r.stdout + r.stderr, /never-echo/)
  return JSON.parse(status === 2 ? r.stderr : r.stdout)
}

test('the exported JSON Schema compiles independently and admits no provider tools', () => {
  const validate = ajv.compile(cli(0, '--schema'))
  const c: Record<string, unknown> = JSON.parse(readFileSync(root + 'pilot.json', 'utf8'))
  assert.ok(validate(c))
  assert.ok(!validate({ ...c, tools: ['read'] }))
})

const hash = (value: string) => createHash('sha256').update(value).digest('hex')
type Slot = { questionId: string, arm: string, seed: number }

// Synthetic records exercise the archive contract only. No inference, scoring or provider calls.
function rows(slots: Slot[]) {
  return slots.map((slot, i) => ({
    ...slot, outcome: 'failure', reason: 'wrong-answer',
    traceSha256: hash('trace' + i), elapsedMs: 62_000, readBytes: 100,
    calls: [{
      idSha256: hash('call' + i), elapsedMs: 1_000, inputTokens: 100, outputTokens: 80,
      cacheReadTokens: 5, cacheWriteTokens: 2, reasoningTokens: 30, costMicroUsd: null,
    }],
    injection: slot.questionId.startsWith('counterexample-') ? {
      plannedAtMs: 60_000, openedAtMs: 60_015, rootAtMs: 60_042, visibleAtMs: 60_100,
      received: false, discovered: false, corrected: false,
    } : null,
  }))
}

test('results bind every ordered cell and trace to the registered schedule, with explicit missing rows', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-pilot-results-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const out = join(dir, 'freeze')
  const { sha256 } = cli(1, '--dry-run', '--out', out)
  const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'))
  const data = { planSha256: sha256, bindingSha256: hash('synthetic'), rows: rows(manifest.waves.flat()) }
  Object.assign(data.rows[0], { outcome: 'missing', reason: 'not-run', calls: [], elapsedMs: 0, readBytes: 0 })
  assert.ok(ajv.compile(cli(0, '--result-schema'))(data))
  const path = join(dir, 'results.json')
  const args = ['--dry-run', '--verify', out, '--sha256', sha256, '--results', path]
  writeFileSync(path, JSON.stringify(data))
  const report = cli(1, ...args)
  assert.equal(report.resultSha256, hash(JSON.stringify(data)))
  assert.equal(report.missing, 1)
  assert.equal(report.retentionEligible, false)
  assert.equal(report.issuedRequests, 0)
  assert.equal(report.executable, false)
  cli(1, ...args, '--result-sha256', report.resultSha256)
  cli(2, '--dry-run', '--results', path)
  writeFileSync(path, JSON.stringify(data) + '\n')
  cli(2, ...args, '--result-sha256', report.resultSha256)
  writeFileSync(path, JSON.stringify({ ...data, answer: 'never-echo' }))
  cli(2, ...args)

  const { checkResults } = await import('../../../experiments/mesh/astra-pilot/results.ts')
  const verify = (value: unknown) => checkResults({ manifest, sha256 }, value)
  const alter = (index: number, change: object) => ({
    ...data, rows: data.rows.with(index, { ...data.rows[index], ...change }),
  })
  const first = data.rows[1].calls[0]
  const event = data.rows[4].injection!
  for (const bad of [
    { ...data, planSha256: hash('other') }, { ...data, rows: data.rows.slice(1) },
    { ...data, rows: data.rows.with(0, data.rows[1]) }, alter(1, { arm: 'N' }),
    alter(0, { outcome: 'success', reason: null }), alter(1, { reason: 'not-run' }),
    alter(1, { calls: [first, first] }), alter(2, { calls: [first] }),
    alter(1, { calls: [{ ...first, costMicroUsd: 0 }] }),
    alter(1, { calls: [{ ...first, reasoningTokens: 81 }] }),
    alter(1, { outcome: 'success', reason: null, elapsedMs: 600_001 }),
    alter(1, { outcome: 'success', reason: null, calls: [{ ...first, inputTokens: 4097 }] }),
    alter(4, { injection: null }), alter(4, { injection: { ...event, openedAtMs: 59_999 } }),
    alter(4, { injection: { ...event, rootAtMs: 61_001, visibleAtMs: 61_002 } }),
    alter(4, { outcome: 'success', reason: null }),
  ]) assert.throws(() => verify(bad))
  assert.doesNotThrow(() => verify(alter(4, {
    outcome: 'missing', reason: 'injection-failed', injection: { ...event, rootAtMs: null, visibleAtMs: null },
  })))
  assert.doesNotThrow(() => verify(alter(4, {
    outcome: 'success', reason: null, injection: { ...event, received: true, discovered: true, corrected: true },
  })))
  assert.doesNotThrow(() => verify(alter(1, { outcome: 'timeout', reason: 'deadline', elapsedMs: 600_000 })))
})

test('unpriced results require null costs even with a stale quote and ledger', async () => {
  const { freezePilot, preview } = await import('../../../experiments/mesh/astra-pilot/protocol.ts')
  const { checkResults } = await import('../../../experiments/mesh/astra-pilot/results.ts')
  const c = JSON.parse(readFileSync(root + 'pilot.json', 'utf8'))
  c.pricingMode = 'unlimited-unpriced'
  c.budget.spentMicroUsd = 30_000_000
  c.price = { ...c.price, costKnown: true, perRequestMicroUsd: 1,
    usdPerMillion: { input: '2', output: '3', cacheRead: '1', cacheWrite: '2' } }
  assert.equal(preview(c).maxCostMicroUsd, null)
  assert.equal(preview(c).pricingAllowed, true)
  const plan = freezePilot(c, ['a', 'b', 'c', 'd'].map(s => s.repeat(64)))
  const data = { planSha256: plan.sha256, bindingSha256: hash('synthetic'), rows: rows(plan.manifest.waves.flat()) }
  assert.doesNotThrow(() => checkResults(plan, data))
  for (const costMicroUsd of [0, 1]) {
    Object.assign(data.rows[0].calls[0], { costMicroUsd })
    assert.throws(() => checkResults(plan, data))
  }
})
