import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { meterContext } from '../../../src/mesh/context-meter.ts'
import { SotaMeshKernel } from '../../../src/mesh/kernel/index.ts'
import {
  bestChunks, cachedCost, chooseEdge, cutoffs, dinkelbach, runBenchmark, renderMarkdown, summarize,
  type Row, type Scenario, type Arm,
} from '../../../experiments/mesh/sota-v3-vs-all-benchmark.ts'
import { assertCutoffs, assertRouting } from '../../../conformance/mesh/v3.mjs'

const arms = ['solo-strong', 'dsh-native-team', 'swarm-broadcast', 'dsh-atn-mesh-v2', 'dsh-atn-clean-slate-v3'] as const
const [solo, team, swarm, v2, v3] = arms
const scenarios = ['atomic', 'parallel', 'contention', 'unverified', 'revocation', 'faults', 'fleet'] as const
const seed = 20261230
const runs = new Map<number, Row[]>()
function row(samples: number, scenario: Scenario, arm: Arm) {
  const cell = runs.get(samples)!.find(r => r.scenario === scenario && r.arm === arm)
  assert.ok(cell)
  return cell
}

before(() => {
  for (const samples of [8, 512]) {
    const inputs = new Map<string, string>()
    let count = 0
    const rows = runBenchmark({ seed, samples, audit(r, trace) {
      count++
      const { total } = meterContext(trace)
      assert.equal(total.contextBytes, r.inputBytes)
      assert.equal(total.schemaBytes, r.schemaBytes)
      assert.equal(total.toolCalls, r.calls)
      const prompts = trace.events.filter(e => e.kind === 'prompt' && e.op === 'work')
      for (const e of prompts) {
        for (const [fixture] of e.text!.matchAll(/\{"id":"t\d+","path":"[^"]+","blockedBy":\[[^\]]*\],"examples":\[.*?\]\]\}/g)) {
          const job = JSON.parse(fixture)
          assert.equal(job.examples.length, samples)
          const key = r.scenario + job.id
          if (inputs.has(key)) assert.equal(inputs.get(key), fixture)
          else inputs.set(key, fixture)
        }
      }
      if (r.arm === v3) {
        let bytes = 0
        let tokens = 0
        for (const e of trace.events) {
          bytes += Buffer.byteLength(e.text ?? '')
          if (e.kind === 'call') {
            tokens += Math.ceil(bytes / 4)
            bytes = 0
          }
        }
        assert.equal(tokens + r.outputTokens, r.tokens)
        for (let i = 1; i <= r.units; i++) {
          const fixture = inputs.get(r.scenario + 't' + i)
          assert.ok(fixture && prompts.some(e => e.text!.includes(fixture)))
        }
      }
    } })
    assert.equal(inputs.size, 18)
    assert.equal(count, 30)
    runs.set(samples, rows)
  }
})

test('paired corpora, separate ledgers, all cells and transparent ratio of totals', () => {
  for (const [samples, rows] of runs) {
    assert.equal(rows.length, 35)
    const markdown = renderMarkdown(rows)
    assert.match(markdown, /deterministic offline architectural & mechanism benchmark/i)
    assert.match(markdown, /not a live paid LLM T6 benchmark/i)
    for (const [i, scenario] of scenarios.entries()) for (const arm of arms) {
      const r = row(samples, scenario, arm)
      assert.equal(r.seed, seed + i)
      assert.ok(markdown.includes('| ' + scenario + ' | ' + arm + ' |'))
      assert.equal(r.yPerM, 1e6 * r.accepted / r.tokens)
      assert.equal(r.yPerMEq, 1e6 * r.accepted / r.teq)
      if (scenario === 'fleet') continue
      assert.ok(r.spanMs > 0 && r.tokens > 0 && r.teq > 0)
      assert.equal(r.teq, r.cost)
      if (arm === v3) {
        assert.equal(r.accepted, r.units)
        assert.equal(r.verified, r.units)
        assert.equal(r.schemaBytes + r.toolBytes + r.polls + r.wakeTokens, 0)
        assert.equal(r.teq, r.tokens - 0.75 * r.cachedTokens)
        assert.ok(r.calls > 0)
      }
    }
    for (const total of summarize(rows)) {
      const cells = rows.filter(r => r.arm === total.arm && r.scenario !== 'fleet')
      assert.equal(total.tokens, cells.reduce((n, r) => n + r.tokens, 0))
      assert.equal(total.teq, cells.reduce((n, r) => n + r.teq, 0))
      assert.equal(total.accepted, cells.reduce((n, r) => n + r.accepted, 0))
      assert.equal(total.yPerM, 1e6 * total.accepted / total.tokens)
      assert.equal(total.yPerMEq, 1e6 * total.accepted / total.teq)
    }
  }
})

test('repeats a full run through the historical v2 kernel and changes the corpus with the seed', t => {
  const route = t.mock.method(SotaMeshKernel.prototype, 'route')
  assert.deepEqual(runBenchmark({ seed, samples: 8 }), runs.get(8))
  assert.equal(route.mock.callCount(), 6)
  const other = runBenchmark({ seed: seed + 1, samples: 512, scenarios: ['atomic'] })
  assert.equal(other.length, 5)
  assert.notEqual(other[0].inputBytes, row(512, 'atomic', solo).inputBytes)
  assert.throws(() => runBenchmark({ samples: 0 }))
  assert.throws(() => runBenchmark({ seed: NaN }))
})

test('short solo batching and long partitioning retain the v2 counterexample and all four results', () => {
  for (const [samples, soloT, v2T] of [[8, 580, 5367], [512, 17978, 12329]]) {
    assert.equal(row(samples, 'parallel', solo).tokens, soloT)
    assert.equal(row(samples, 'parallel', v2).tokens, v2T)
    const clean = row(samples, 'parallel', v3)
    assert.equal(clean.accepted, 4)
    assert.equal(clean.mode, samples === 8 ? 'solo' : 'mesh')
    assert.deepEqual(clean.chunks, samples === 8 ? [4] : [1, 1, 1, 1])
    assert.equal(clean.calls, clean.chunks.length)
    assert.equal(clean.integrated, 4)
    assert.ok(clean.worktrees > 0 && clean.merges > 0 && clean.staleRejected)
    assert.equal(row(samples, 'atomic', v3).mode, 'solo')
    if (samples === 512) assert.ok(clean.spanMs < row(samples, 'parallel', solo).spanMs)
    for (const arm of [solo, team, swarm, v2]) {
      const baseline = row(samples, 'parallel', arm)
      assert.ok(clean.yPerM > baseline.yPerM && clean.yPerMEq > baseline.yPerMEq)
    }
  }
})

test('write, forgery, revocation and fault probes exercise both positive and negative controls', () => {
  for (const samples of runs.keys()) {
    const writes = row(samples, 'contention', v3)
    assert.ok(writes.lockDenials && writes.writeDenials && writes.logicalDenials)
    assert.equal(writes.conflicts + writes.reworkTokens, 0)
    assert.equal(writes.integrated, 4)
    assert.ok(writes.staleRejected)
    assert.equal(row(samples, 'contention', team).conflicts, 2)
    const claim = row(samples, 'unverified', v3)
    assert.equal(claim.unownedRejected, 1)
    assert.equal(claim.selfRejected, 1)
    assert.equal(claim.premature + claim.corrupt, 0)
    assert.ok(claim.pushes > 0 && claim.refs > 0)
    assert.equal(row(samples, 'unverified', solo).accepted, 1)
    const scope = row(samples, 'revocation', v3)
    assert.ok(scope.visibleBefore && scope.wakes)
    assert.equal(scope.leaks + scope.revokedWakes, 0)
    assert.ok(row(samples, 'revocation', swarm).leaks)
    const f = row(samples, 'faults', v3)
    assert.ok(f.stalls && f.deadlocks && f.barriers)
    assert.equal(f.deniedSteps, 1)
    assert.equal(f.overshoot, 0)
    assert.equal(f.tokens - f.workTokens, 1600)
    assert.equal(row(samples, 'faults', solo).overshoot, 800)
  }
})

test('Dinkelbach uses fleet margins and exact integer products, including ties', () => {
  const option = (id: string, value: number, tokens: number) => ({ id, value, tokens })
  for (let x = 1; x < 10; x++) {
    const a = [option('L', 1, 1), option('H', x, 4)]
    const b = [option('L', 0, 1), option('H', 1, 4)]
    const best = dinkelbach([a, b])
    for (const i of a) for (const j of b) {
      assert.ok((i.value + j.value) * best.tokens <= best.value * (i.tokens + j.tokens))
    }
    if (x === 3) assert.deepEqual(best, { route: ['H', 'L'], value: 3, tokens: 5 })
  }
  const n = 2 ** 28
  assert.equal(dinkelbach([[option('a', n + 1, n), option('b', n, n - 1)]]).route[0], 'b')
  assert.throws(() => dinkelbach([[]]))
  assert.throws(() => dinkelbach([[option('bad', 1, 0)]]))
  for (const samples of runs.keys()) {
    const fleet = row(samples, 'fleet', v3)
    assert.ok(fleet.greedyRate !== null)
    assertRouting({ route: fleet.mode.split(''), Y: fleet.accepted,
      T: fleet.tokens, rho: fleet.accepted / fleet.tokens, greedyRate: fleet.greedyRate })
    assert.equal(fleet.mode, 'HL')
    assert.equal(row(samples, 'fleet', solo).accepted, 4 / 3)
    assert.equal(row(samples, 'fleet', v2).accepted, 1 / 3)
  }
})

test('bestChunks matches enumeration for cold, warm and free hits with nontrivial optima', () => {
  const cost = (k: number) => 8 + cachedCost(k, 10, 4, 1, 1)
  assert.deepEqual(bestChunks(4, cost), { chunks: [2, 2], cost: 64 })
  assert.equal(cachedCost(5, 10, 8, 1, 0), 42)
  assert.equal(cachedCost(5, 10, 8, 1, 1), 130)
  for (const hit of [0, 1, 4]) {
    const price = (k: number) => 8 + cachedCost(k, 10, 4, 4, hit)
    function enumerate(n: number): number {
      if (!n) return 0
      return Math.min(...Array.from({ length: n }, (_, i) => price(i + 1) + enumerate(n - i - 1)))
    }
    for (let n = 0; n <= 8; n++) {
      const best = bestChunks(n, price)
      assert.equal(best.cost, enumerate(n))
      assert.equal(best.chunks.reduce((a, b) => a + b, 0), n)
      assert.equal(best.chunks.reduce((a, b) => a + price(b), 0), best.cost)
    }
  }
  assert.deepEqual(bestChunks(4, k => k), { chunks: [4], cost: 4 })
})

test('edge costs include repeated reads, encoding and conditional fetch, cutoff ties stay ties', () => {
  const edge = { full: 60, reads: 1, ref: 4, refReads: 2, probability: 0.5, slice: 8, extra: 4, encoding: 1 }
  assert.deepEqual(chooseEdge(edge), { mode: 'ref', tokens: 15 })
  assert.deepEqual(chooseEdge({ ...edge, full: 15 }), { mode: 'push', tokens: 15 })
  assert.deepEqual(chooseEdge({ ...edge, full: 3, reads: 2 }), { mode: 'push', tokens: 6 })
  assertCutoffs(cutoffs())
})

test('independent trace totals cover historical outputs and unmeasured probes stay absent', () => {
  const rows = runBenchmark({ samples: 8, scenarios: ['atomic', 'faults'], audit(r, trace) {
    let input = 0, bytes = 0
    for (const e of trace.events) {
      bytes += Buffer.byteLength(e.text ?? '')
      if (e.kind === 'call') {
        input += Math.ceil(bytes / 4)
        bytes = 0
      }
    }
    assert.equal(r.outputTokens, r.tokens - input)
    assert.equal(r.workTokens, r.tokens - (r.scenario === 'faults' ? (3 - r.deniedSteps) * 800 : 0))
    assert.equal(r.logicalDenials, null)
    assert.equal(r.staleRejected, null)
  } })
  assert.deepEqual(summarize(rows.filter(r => r.scenario === 'fleet')), [])
  assert.deepEqual(summarize(rows.filter(r => r.arm === solo)).map(r => r.arm), [solo])
})
