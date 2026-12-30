import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { meterContext } from '../../../src/mesh/context-meter.ts'
import {
  MeshMonitor, Roster, SharedBoard, SotaMeshKernel, TaskDag, WorkspaceLeases, toolSurface,
} from '../../../src/mesh/kernel/index.ts'
import { ResourceLedger } from '../../../src/mesh/ledger/index.ts'
import {
  runBenchmark, renderMarkdown, type Arm, type Row, type Scenario,
} from '../../../experiments/mesh/sota-v2-benchmark.ts'

const arms = ['solo-strong', 'dsh-native-team', 'swarm-broadcast', 'dsh-atn-sota-mesh-v2'] as const
const cases = ['atomic', 'parallel', 'contention', 'unverified', 'revocation', 'faults'] as const
const [solo, team, swarm, mesh] = arms
const seed = 20261230
let rows: Row[]
function row(scenario: Scenario, arm: Arm) {
  const match = rows.find(r => r.scenario === scenario && r.arm === arm)
  assert.ok(match)
  return match
}

before(() => {
  rows = runBenchmark({ seed })
})

test('all 24 paired cells are reproducible, including live kernel calls and trace accounting', t => {
  const route = t.mock.method(SotaMeshKernel.prototype, 'route')
  const spawn = t.mock.method(Roster.prototype, 'spawn')
  const verify = t.mock.method(TaskDag.prototype, 'verify')
  const merge = t.mock.method(WorkspaceLeases.prototype, 'mergeReviewed')
  const replay = t.mock.method(SharedBoard.prototype, 'replay')
  const observe = t.mock.method(MeshMonitor.prototype, 'observe')
  const reserve = t.mock.method(ResourceLedger.prototype, 'reserve')
  const inputs = new Map<string, string>()
  let audits = 0
  const repeat = runBenchmark({ seed, audit(r, trace) {
    audits++
    const { total } = meterContext(trace)
    assert.equal(total.contextBytes, r.inputBytes)
    assert.equal(total.schemaBytes, r.schemaBytes)
    assert.equal(total.pointerBytes, r.pointerBytes)
    assert.equal(total.copyBytes, r.copyBytes)
    assert.equal(total.toolCalls, r.calls)
    if (r.scenario === 'parallel') {
      const work = trace.events.filter(e => e.op === 'work' && e.kind === 'prompt')
      assert.equal(work.length, 4)
      for (const [i, event] of work.entries()) {
        const id = `t${i + 1}`
        const fixture = event.text!.slice(event.text!.lastIndexOf(`{"id":"${id}"`))
        assert.ok(fixture.includes('"examples":'))
        if (inputs.has(id)) assert.equal(fixture, inputs.get(id))
        else inputs.set(id, fixture)
      }
    }
  } })
  assert.equal(audits, 24)
  assert.deepEqual(repeat, rows)
  assert.equal(route.mock.callCount(), 6)
  for (const hook of [spawn, verify, merge, replay, observe, reserve]) assert.ok(hook.mock.callCount() > 0)
  assert.equal(merge.mock.callCount(), rows.reduce((sum, r) => sum + r.merges, 0))
  assert.equal(rows.length, 24)
  for (const [i, scenario] of cases.entries()) {
    for (const arm of arms) {
      const r = row(scenario, arm)
      assert.equal(r.seed, seed + i)
      assert.equal(r.units, [1, 4, 4, 3, 3, 3][i])
      assert.ok(r.calls > 0 && r.spanMs > 0 && r.outputBytes > 0)
      assert.ok(r.tokens >= (r.inputBytes + r.outputBytes) / 4)
      assert.equal(r.yPerK, Number((1000 * r.accepted / r.tokens).toFixed(3)))
      if (scenario !== 'unverified' || arm === mesh) assert.equal(r.accepted, r.units)
      if (arm === mesh && scenario !== 'atomic') {
        assert.equal(r.mode, 'mesh')
        assert.equal(r.verified, r.units)
        const { tools, guidance } = toolSurface('mesh', true, true)
        const schema = Buffer.byteLength(JSON.stringify(tools))
        assert.equal(r.toolBytes, schema + Buffer.byteLength(guidance))
        assert.equal(r.schemaBytes, schema * r.calls)
        assert.ok(r.pointerBytes > 0)
      }
    }
  }
  const table = renderMarkdown(rows)
  assert.equal(table, renderMarkdown(repeat))
  for (const r of rows) assert.ok(table.includes(`| ${r.scenario} | ${r.arm} |`))
})

test('seed and sample count affect the actual fixture, independently of arm selection', () => {
  const changed = runBenchmark({ seed: seed + 1, scenarios: ['atomic'] })
  const small = runBenchmark({ seed, samples: 8, scenarios: ['atomic'] })
  assert.equal(changed.length, 4)
  assert.notEqual(changed[0].inputBytes, row('atomic', solo).inputBytes)
  assert.ok(small[0].inputBytes < row('atomic', solo).inputBytes)
  assert.throws(() => runBenchmark({ seed: NaN }))
  assert.throws(() => runBenchmark({ samples: 0 }))
})

test('atomic routing adds no model-visible surface or scheduling cost', () => {
  const base = row('atomic', solo)
  const auto = row('atomic', mesh)
  assert.equal(auto.mode, 'solo')
  assert.equal(auto.toolBytes, 0)
  assert.equal(auto.workers, 1)
  for (const key of ['inputBytes', 'outputBytes', 'tokens', 'cost', 'spanMs', 'yPerK', 'calls'] as const) {
    assert.equal(auto[key], base[key])
  }
  for (const arm of [team, swarm]) assert.ok(row('atomic', arm).tokens > auto.tokens)
})

test('independent features pay replay on a single lane and use real reviews on four lanes', () => {
  const base = row('parallel', solo)
  const auto = row('parallel', mesh)
  assert.equal(base.workers, 1)
  assert.equal(base.replays, 4 * 3 / 2)
  assert.equal(auto.replays, 0)
  assert.equal(auto.workers, 4)
  assert.equal(auto.worktrees, 4)
  assert.equal(auto.merges, 4)
  assert.equal(auto.integrated, 4)
  assert.ok(auto.spanMs < base.spanMs)
  assert.ok(auto.yPerK > base.yPerK)
  assert.ok(auto.cachedTokens > 0 && auto.cachedTokens < auto.tokens)
  assert.ok(auto.cost < base.cost)
  assert.deepEqual(Object.keys(auto.modelCalls).sort(), ['deepseek-flash', 'deepseek-reasoner', 'verifier'])
  assert.equal(auto.modelCalls['deepseek-flash'], 4)
  assert.equal(auto.modelCalls.verifier, 4)
  assert.equal(auto.copyBytes, 0)
  assert.ok(row('parallel', swarm).copyBytes > row('parallel', team).copyBytes)
  assert.ok(row('parallel', team).copyBytes > 0)
  assert.equal(Object.keys(row('parallel', swarm).modelCalls).length, 1)
  assert.ok(row('parallel', swarm).polls > 0)
  assert.equal(auto.polls, 0)
  assert.equal(auto.wakes, 4)
  assert.equal(auto.wakeTokens, 0)
})

test('contested writes are denied before tools, then serialized and integrated', () => {
  const auto = row('contention', mesh)
  assert.ok(auto.lockDenials > 0 && auto.writeDenials > 0)
  assert.equal(auto.conflicts, 0)
  assert.equal(auto.reworkTokens, 0)
  assert.equal(auto.integrated, 4)
  assert.equal(auto.merges, 2)
  assert.equal(row('contention', solo).conflicts, 0)
  for (const arm of [team, swarm]) {
    const r = row('contention', arm)
    assert.equal(r.conflicts, 2)
    assert.ok(r.reworkTokens > 0)
    assert.equal(r.lockDenials, 0)
    // Both retries read a refreshed registry. The second must wait for the first.
    assert.ok(r.spanMs >= 3 * 5000 + 300 + 4 * 120)
  }
})

test('fixed surface costs can reverse the yield comparison for small jobs', () => {
  const small = runBenchmark({ seed, samples: 8, scenarios: ['parallel'] })
  const base = small.find(r => r.arm === solo)!
  const auto = small.find(r => r.arm === mesh)!
  assert.equal(auto.accepted, base.accepted)
  assert.ok(auto.yPerK < base.yPerK)
  assert.equal(auto.toolBytes, row('parallel', mesh).toolBytes)
})

test('forged completion and self-review cannot release a dependent task', () => {
  const auto = row('unverified', mesh)
  assert.equal(auto.unownedRejected, 1)
  assert.equal(auto.selfRejected, 1)
  assert.equal(auto.premature, 0)
  assert.equal(auto.corrupt, 0)
  for (const arm of [solo, team, swarm]) {
    const r = row('unverified', arm)
    assert.equal(r.premature, 1)
    assert.equal(r.corrupt, 1)
    assert.equal(r.accepted, 1)
  }
})

test('revocation hides replay and cancels queued mentions, with an authorized positive control', () => {
  const auto = row('revocation', mesh)
  assert.equal(auto.visibleBefore, 1)
  assert.equal(auto.leaks, 0)
  assert.equal(auto.revokedWakes, 0)
  assert.ok(auto.wakes > 0)
  assert.equal(row('revocation', solo).leaks, 0)
  for (const arm of [team, swarm]) assert.ok(row('revocation', arm).leaks > 0)
})

test('monitor responds to stall and closed wait, ledger refuses the next step before spending', () => {
  const auto = row('faults', mesh)
  assert.ok(auto.stalls > 0 && auto.deadlocks > 0)
  assert.equal(auto.barriers, 1)
  assert.equal(auto.deniedSteps, 1)
  assert.equal(auto.overshoot, 0)
  for (const arm of [solo, team, swarm]) {
    const r = row('faults', arm)
    assert.equal(r.barriers, 0)
    assert.equal(r.deniedSteps, 0)
    assert.ok(r.overshoot > 0)
  }
})
