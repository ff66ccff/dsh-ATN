import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'
import { generate } from '../../../experiments/mesh/corpus/index.ts'
import { blackboard, direct, simulate, star, type Scenario } from '../../../experiments/mesh/topology/simulator.ts'

const cli = (...args: string[]) => execFileSync(process.execPath, ['tests/unit/mesh/topology-preview.ts', ...args], { encoding: 'utf8' })

test('JSON compares the same synthetic workloads, preserves unsuccessful outcomes and replays byte for byte', () => {
  const json = cli()
  assert.equal(json, cli())
  const report = JSON.parse(json)
  assert.equal(report.kind, 'abstract-topology-v1')
  assert.equal(report.unit, 'tick')
  const scenarios = ['pair', 'fanout', 'outage', 'reconnect', 'revoke', 'root-offline', 'counterexample']
  assert.equal(report.rows.length, scenarios.length * 3)
  for (const scenario of scenarios) {
    const rows = report.rows.filter((x: { scenario: string }) => x.scenario === scenario)
    assert.deepEqual(rows.map((x: { strategy: string }) => x.strategy), ['star', 'direct', 'blackboard'])
    for (const x of rows) {
      assert.equal(x.delivered + x.blocked + x.denied + x.unreachable, x.outcomes.length)
      if (scenario === 'outage') assert.equal(x.blocked, 1)
      if (scenario === 'reconnect') assert.ok(x.delivered && x.maxLatency > 3)
      if (scenario === 'revoke') assert.equal(x.denied, 1)
      if (scenario === 'root-offline') assert.equal(x.maxLatency, null)
    }
  }
  const fixture = generate('counterexample', 'topology-public-demo')
  const bytes = fixture.materials.reduce((n, m) => n + Buffer.byteLength(JSON.stringify(m.body)), 0)
  for (const row of report.rows) {
    if (row.scenario !== 'counterexample') continue
    assert.equal(row.readBytes, bytes)
    assert.equal(row.reads, 3)
    assert.equal(row.attempts.filter((a: { at: number }) => a.at === 60_000).length, 2)
    assert.doesNotMatch(json, /oracle|renderCount|verdict/)
  }
})

test('table uses the same rows and leaves missing latency distinct from zero', () => {
  const [header, ...rows] = cli('--table').trim().split(/\r?\n/)
  const fields = header.split('\t')
  assert.deepEqual(fields.slice(0, 3), ['scenario', 'strategy', 'delivered'])
  const report = JSON.parse(cli())
  assert.equal(rows.length, report.rows.length)
  for (const [i, row] of rows.entries()) {
    assert.deepEqual(row.split('\t'), fields.map(field => String(report.rows[i][field] ?? '-')))
  }
  assert.throws(() => cli('--holdout'))
})

test('trace distinguishes duplicate deliveries from relays and associates retries with requests', () => {
  const r = { id: 'first', at: 0, fact: 'f', to: 'B' }
  const s: Scenario = {
    root: 'R', nodes: ['A', 'B', 'R', 'C'], facts: [{ id: 'f', source: 'A', content: 'x' }],
    requests: [r, { ...r, id: 'second', to: 'C' }, { ...r, id: 'third', at: 3 }],
    changes: [{ at: 1, node: 'B', kind: 'fail' }, { at: 2, node: 'B', kind: 'reconnect' }],
  }
  const x = simulate(s, direct)
  assert.deepEqual(x.attempts.map(a => Reflect.get(a, 'requestId')), ['first', 'second', 'first', 'third'])
  assert.equal(Reflect.get(x, 'repeatMessages'), 1)
  assert.equal(Reflect.get(simulate(s, star), 'repeatMessages'), 3)
  assert.equal(Reflect.get(simulate(s, blackboard), 'repeatMessages'), 0)
})

test('short-circuit OR can require fewer reads than a vector of the same width', () => {
  for (const a of [0, 1]) for (const b of [0, 1]) {
    const facts = [a, b].map((bit, i) => ({ id: String(i), source: 'A', content: String(bit) }))
    const read = (i: number) => {
      const x = simulate({
        root: 'A', nodes: ['A', 'B'], facts, requests: [{ id: 'one', at: 0, fact: String(i), to: 'B' }],
      }, blackboard)
      const result = x.attempts.find(step => step.kind === 'read' && step.result === 'ok')!
      return Number(facts[Number(result.fact)].content)
    }
    let reads = 0
    const fetch = (i: number) => { reads++; return read(i) }
    assert.equal(fetch(0) || fetch(1), a | b)
    assert.equal(reads, a ? 1 : 2)
  }
})
