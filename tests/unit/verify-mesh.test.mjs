import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { runVerification, summarizeChecks, validateReport } from '../../scripts/verify-mesh.mjs'

const baseCheck = (id, status = 'pass') => ({
  id,
  title: id,
  status,
  command: ['node', id],
  exitCode: status === 'pass' ? 0 : null,
  durationMs: 1,
  reason: 'recorded test result',
  evidence: { stdout: '', stderr: '' },
})

const completeChecks = () => [
  'fixed-context', 'information-boundary', 'mesh-targeted', 'bench-v1', 'bench-v2',
  'eval-corpus', 'lean', 'egress-map', 'custody', 't4-host-redlights',
  'full-tests', 'typecheck', 'build', 'client', 'git-diff', 'poc-patch',
].map(id => baseCheck(id))

function report(checks = completeChecks(), overall = summarizeChecks(checks, { complete: true }).overall) {
  const summary = summarizeChecks(checks, { complete: true })
  return {
    schemaVersion: 1,
    generatedAt: new Date(0).toISOString(),
    commit: 'a'.repeat(40),
    options: { dryRun: false, selected: checks.map(check => check.id), paidModels: false, installDependencies: false },
    checks,
    counts: summary.counts,
    overall,
  }
}

test('verification reports require the complete machine-readable contract', () => {
  const valid = validateReport(report())
  assert.equal(valid.overall, 'pass')
  assert.deepEqual(valid.counts, { pass: 16, fail: 0, 'expected-host-red': 0, blocked: 0, skipped: 0, unverified: 0 })

  const missingEvidence = report()
  delete missingEvidence.checks[0].evidence
  assert.throws(() => validateReport(missingEvidence), /evidence/i)
})

test('blocked, skipped, unverified and expected host red cannot be reported as pass', () => {
  for (const status of ['blocked', 'skipped', 'unverified', 'expected-host-red']) {
    const checks = completeChecks()
    checks[0] = baseCheck('fixed-context', status)
    assert.throws(() => validateReport(report(checks, 'pass')), /overall|pass|status/i, status)
    assert.notEqual(summarizeChecks(checks, { complete: true }).overall, 'pass', status)
  }
})

test('a real failure dominates expected host red and partial selection is unverified', () => {
  const checks = completeChecks()
  checks[0] = baseCheck('fixed-context', 'fail')
  checks[1] = baseCheck('information-boundary', 'expected-host-red')
  assert.equal(summarizeChecks(checks, { complete: true }).overall, 'fail')
  assert.equal(summarizeChecks(completeChecks().slice(0, 1), { complete: false }).overall, 'unverified')
})

test('the dedicated T4 verifier runs the host assertions without TODOs', async t => {
  // The child is its own test runner, not a recursive node:test worker.
  const context = process.env.NODE_TEST_CONTEXT
  delete process.env.NODE_TEST_CONTEXT
  t.after(() => { if (context !== undefined) process.env.NODE_TEST_CONTEXT = context })
  const dir = await mkdtemp(join(tmpdir(), 'mesh-verify-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { report } = await runVerification({
    selected: ['t4-host-redlights'], dryRun: false, out: join(dir, 'report.json'),
  })
  const [check] = report.checks
  assert.match(check.evidence.stdout, /\btodo 0\b/)
})
