import assert from 'node:assert/strict'
import test from 'node:test'

import { summarizeChecks, validateReport } from '../../scripts/verify-mesh.mjs'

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
