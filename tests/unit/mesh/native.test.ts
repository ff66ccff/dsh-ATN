import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import test from 'node:test'

const script = resolve(import.meta.dirname, '../../../experiments/mesh/native.mjs')
const model = 'ccs-pirte-copy/gpt-6.3-astra'

function probe(source: string, ...args: string[]) {
  const child = spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8', timeout: 120_000, windowsHide: true,
    env: { ...process.env, DSH_SOURCE: source },
  })
  assert.equal(child.error, undefined)
  assert.ok(child.stdout.startsWith('{'), 'expected a single safe JSON report')
  assert.equal(child.stderr.length, 0)
  return { code: child.status, report: JSON.parse(child.stdout) }
}

test('native probe refuses missing pinned host and never falls back to global DSH', () => {
  const { code, report } = probe('', '--offline')
  assert.equal(code, 2)
  assert.equal(report.status, 'blocked')
  assert.equal(report.reason, 'missing-source')
  assert.equal(report.issuedRequests, 0)
})

test('native probe has no live option and never echoes untrusted input', () => {
  const { code, report } = probe('private-path-fixture', '--live', 'private-argument-fixture')
  assert.equal(code, 2)
  assert.equal(report.reason, 'offline-only')
  assert.equal(report.issuedRequests, 0)
  assert.doesNotMatch(JSON.stringify(report), /private-/)
})

test('pinned standard Profile sends N and P through Responses max with no child or real model', {
  skip: !process.env.DSH_SOURCE && 'set DSH_SOURCE to the pinned, built checkout',
}, () => {
  const { code, report } = probe(process.env.DSH_SOURCE!, '--offline')
  assert.equal(code, 1, JSON.stringify(report))
  assert.equal(report.status, 'blocked')
  assert.equal(report.mode, 'native-profile/fake-responses')
  assert.equal(report.issuedRequests, 0)
  assert.equal(report.benchmarkRuns, 0)
  assert.ok(report.blockers.includes('host-atomicity'))
  assert.ok(report.blockers.includes('live-provider-unverified'))
  assert.equal(report.dshVersion, '0.4.0-alpha.1')
  assert.deepEqual(report.arms.map((arm: { arm: string }) => arm.arm), ['N', 'P'])
  assert.equal(report.limits.concurrency, 4)
  for (const arm of report.arms) {
    assert.equal(arm.preset, 'standard')
    assert.equal(arm.team, arm.arm === 'N')
    assert.equal(arm.maxDepth, 1)
    assert.equal(arm.maxActiveSubagents, 8)
    assert.equal(arm.spawns, 0)
    assert.equal(arm.peakRequests, 1)
    assert.deepEqual(arm.communication, [])
    assert.equal(arm.calls.length, 1)
    const [call] = arm.calls
    assert.equal(call.member, 'root')
    assert.equal(call.permission, 'read-only')
    assert.equal(call.model, model)
    assert.equal(call.effort, 'max')
    assert.equal(call.childDefaultsMatch, true)
    assert.deepEqual([call.usage.inputTokens, call.usage.outputTokens, call.usage.totalTokens], [3, 1, 4])
    assert.equal(call.teamPolicy, arm.team)
    assert.equal(call.tools.some((name: string) => name.startsWith('mesh_')), false)
    for (const name of ['subagent', 'subagent_fork', 'list_agents', 'send_message', 'wait_agent']) {
      assert.ok(call.tools.includes(name), name)
    }
    assert.deepEqual(call.tools.filter((name: string) => name.startsWith('team_task_')).sort(),
      arm.team ? ['team_task_create', 'team_task_get', 'team_task_list', 'team_task_update'] : [])
  }
  assert.doesNotMatch(JSON.stringify(report), /authorization|bearer |apiKey|instructions|messages|"input":/i)
})
