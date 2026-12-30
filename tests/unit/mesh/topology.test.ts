import assert from 'node:assert/strict'
import test from 'node:test'
import {
  blackboard, direct, simulate, star, type Scenario, type Strategy,
} from '../../../experiments/mesh/topology/simulator.ts'

const fact = { id: 'probe@r2', source: 'A', content: '测🟢' }
const r = { id: 'r', at: 0, fact: fact.id, to: 'B' }
const base: Scenario = { root: 'R', nodes: ['R', 'A', 'B', 'C'], facts: [fact], requests: [r] }
const run = (strategy: Strategy, patch: Partial<Scenario> = {}) => simulate({ ...base, ...patch }, strategy)

test('star pays for forwarding, direct sends once, board needs a published locator and an actual read', () => {
  const cost = (s: Strategy) => {
    const x = run(s, { ticks: { send: 3, publish: 2, read: 5 } })
    return [x.maxLatency, x.messages, x.retellings, x.writes, x.reads, x.readBytes]
  }
  assert.deepEqual(cost(direct), [3, 1, 0, 0, 0, 0])
  assert.deepEqual(cost(star), [6, 2, 1, 0, 0, 0])
  assert.deepEqual(cost(blackboard), [7, 0, 0, 1, 1, 7])
  assert.equal(run(star, { requests: [{ ...r, to: 'R' }] }).messages, 1)
  assert.equal(run(star, { root: 'A' }).messages, 1)
  assert.equal(run(direct, { requests: [] }).maxLatency, null)
})

test('independent search over informed sets agrees with path_minimum and shortcut, including d=0', () => {
  for (let d = 0; d <= 7; d++) {
    const path = Array.from({ length: d + 1 }, (_, i) => String(i))
    const edges = path.slice(1).flatMap((b, i) => [[path[i], b], [b, path[i]]] as const)
    const relay: Strategy = { name: 'line', via: () => path.slice(1, -1) }
    const s = {
      root: '0', nodes: path, facts: [{ ...fact, source: '0' }],
      requests: [{ ...r, to: String(d) }], links: edges,
    }
    // A legal unicast can add only its receiver, even with branching or useless sends.
    let states = new Set([1])
    for (let n = 0; n < d; n++) {
      const next = new Set(states)
      for (const mask of states) {
        assert.equal(mask & (1 << d), 0)
        for (const [a, b] of edges) if (mask & (1 << +a)) next.add(mask | (1 << +b))
      }
      states = next
    }
    assert.ok([...states].some(mask => mask & (1 << d)))
    const x = simulate(s, relay)
    assert.equal(x.messages, d)
    assert.equal(x.outcomes[0].status, 'delivered')
    assert.deepEqual(x.attempts.map(a => [a.from, a.to]), path.slice(1).map((v, i) => [path[i], v]))
    if (d < 2) continue
    const illegal = simulate(s, direct)
    assert.equal(illegal.messages, 0)
    assert.equal(illegal.outcomes[0].status, 'unreachable')
    const legal = simulate({ ...s, links: [...edges, ['0', String(d)]] }, direct)
    assert.equal(legal.messages, 1)
    assert.equal(legal.outcomes[0].status, 'delivered')
  }
})

test('vector_bound and vector_attained: independent bits require k different successful pulls', () => {
  for (let k = 0; k <= 6; k++) {
    for (let world = 0; world < 2 ** k; world++) {
      const facts = Array.from({ length: k }, (_, i) => ({
        id: String(i), source: 'A', content: String((world >> i) & 1),
      }))
      const x = run(blackboard, { facts, requests: facts.map(f => ({ ...r, id: f.id, fact: f.id })) })
      const reads = x.attempts.filter(a => a.kind === 'read' && a.result === 'ok')
      assert.equal(x.reads, k)
      assert.equal(x.readBytes, k)
      assert.deepEqual(reads.map(a => a.fact).sort(), facts.map(f => f.id))
      // Flipping an omitted coordinate would preserve all observations but change the answer.
      const observed = (w: number) => reads.map(a => (w >> +a.fact) & 1)
      for (let i = 0; i < k; i++) assert.notDeepEqual(observed(world), observed(world ^ (1 << i)))
    }
  }
})

test('fan-out shares a publication, replay is free, fresh repeats are charged per reader', () => {
  const requests = [r, { ...r, id: 'c', to: 'C' }, { ...r, at: 1 }, { ...r, id: 'again', at: 3 }]
  const x = run(blackboard, { requests })
  assert.deepEqual([x.writes, x.reads, x.readBytes, x.repeatReadBytes, x.duplicates], [1, 3, 21, 7, 1])
  assert.deepEqual(x.outcomes.map(o => o.latency), [2, 2, 1])
  const y = run(star, { requests: requests.map(q => ({ ...q, verify: true })) })
  assert.deepEqual([y.messages, y.retellings, y.reads, y.readBytes, y.maxLatency], [6, 3, 3, 21, 3])
  assert.throws(() => run(direct, { requests: [r, { ...r, to: 'C' }] }), /conflict/i)
})

test('a relay must be authorized, denied destinations cause no writes, sends or reads', () => {
  const facts = [{ ...fact, allowed: ['A', 'B'] }]
  assert.equal(run(direct, { facts }).outcomes[0].status, 'delivered')
  assert.equal(run(star, { facts }).outcomes[0].status, 'denied')
  for (const strategy of [direct, star, blackboard]) {
    const x = run(strategy, { facts: [{ ...fact, allowed: ['A'] }] })
    assert.deepEqual(x.outcomes, [{ id: 'r', status: 'denied', latency: null }])
    assert.deepEqual(x.attempts, [])
  }
})

test('an outage stalls only dependent work, missing reconnect never implies success', () => {
  const changes = [{ kind: 'fail', node: 'B', at: 0 }] as const
  const requests = [r, { ...r, id: 'other', to: 'C' }]
  const x = run(direct, { changes, requests })
  assert.deepEqual(x.outcomes, [
    { id: 'r', status: 'blocked', latency: null },
    { id: 'other', status: 'delivered', latency: 1 },
  ])
  assert.equal(x.messages, 1)
  for (const strategy of [direct, star, blackboard]) {
    const paused = run(strategy, { changes: [{ at: 0, node: 'R', kind: 'fail' }] })
    assert.equal(paused.maxLatency, null)
    assert.deepEqual(paused.attempts, [])
  }
})

test('outage inside a hop invalidates the old attempt even after reconnect, without replaying hop one', () => {
  const changes = [
    { kind: 'reconnect', node: 'B', at: 5 }, { kind: 'fail', node: 'B', at: 4 },
  ] as const
  const x = run(star, { changes, ticks: { send: 3 } })
  assert.deepEqual(x.attempts.map(a => [a.at, a.end, a.result]), [[0, 3, 'ok'], [3, 6, 'lost'], [6, 9, 'ok']])
  assert.deepEqual([x.messages, x.losses, x.maxLatency, x.retellings], [3, 1, 9, 2])
  const y = run(blackboard, { changes, ticks: { read: 5 } })
  assert.deepEqual([y.writes, y.losses, y.reads, y.readBytes, y.maxLatency], [1, 1, 1, 7, 11])
})

test('same-tick revoke wins over completion, is scoped to a version, and survives reconnect', () => {
  const other = { ...fact, id: 'probe@r1' }
  for (const strategy of [star, direct, blackboard]) {
    const x = run(strategy, {
      facts: [fact, other], requests: [
        { ...r, verify: true }, { ...r, id: 'retry', at: 7 }, { ...r, id: 'old', at: 7, fact: other.id, verify: true },
      ],
      changes: [
        { kind: 'revoke', node: 'B', fact: fact.id, at: 2 },
        { kind: 'fail', node: 'B', at: 4 }, { kind: 'reconnect', node: 'B', at: 5 },
      ],
    })
    assert.deepEqual(x.outcomes.map(o => o.status), ['denied', 'denied', 'delivered'])
    assert.equal(x.attempts.filter(a => a.result === 'denied').length, 1)
    assert.equal(x.readBytes, 7)
  }
})

test('deterministic trace under overlapping fan-out and independent runs, without mutating input', () => {
  const s: Scenario = {
    ...base, requests: [{ ...r, id: 'late', at: 8 }, r, { ...r, id: 'peer', to: 'C' }],
    changes: [{ at: 1, kind: 'fail', node: 'A' }, { at: 3, kind: 'reconnect', node: 'A' }],
  }
  const before = structuredClone(s)
  const x = simulate(s, blackboard)
  assert.deepEqual(x.attempts.map(a => a.at), [0, 3, 4, 4, 8])
  assert.deepEqual(x.outcomes.map(o => o.id), ['r', 'peer', 'late'])
  assert.equal(JSON.stringify(x), JSON.stringify(simulate(structuredClone(s), blackboard)))
  assert.deepEqual(s, before)
})

test('malformed clocks, references, routes and ambiguous facts cannot produce a plausible report', () => {
  for (const at of [-1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => run(direct, { requests: [{ ...r, at }] }))
  }
  assert.throws(() => run(star, { ticks: { send: 0 } }))
  assert.throws(() => run(direct, { facts: [fact, fact] }))
  assert.throws(() => run(direct, { requests: [{ ...r, to: 'unknown' }] }))
  assert.throws(() => run({ name: 'loop', via: () => ['R', 'A'] }))
})

test('losing an in-flight transfer is still counted if the request is subsequently denied', () => {
  for (const strategy of [direct, blackboard]) {
    const x = run(strategy, {
      ticks: { send: 4, read: 3 },
      changes: [
        { at: 2, node: 'B', kind: 'fail' },
        { at: 3, node: 'B', kind: 'revoke', fact: fact.id },
        { at: 5, node: 'B', kind: 'reconnect' },
      ],
    })
    assert.deepEqual(x.outcomes, [{ id: 'r', status: 'denied', latency: null }])
    assert.equal(x.losses, 1)
    assert.equal(x.attempts.at(-1)?.result, 'lost')
    assert.equal(x.readBytes, 0)
  }
})

test('zero hops require no messages, but a request cannot complete on an offline node', () => {
  for (const node of ['A', 'R']) {
    const x = run(direct, {
      requests: [{ ...r, to: 'A' }],
      changes: [{ at: 0, node, kind: 'fail' }, { at: 5, node, kind: 'reconnect' }],
    })
    assert.equal(x.messages, 0)
    assert.equal(x.maxLatency, 5)
  }
})

test('malformed runtime grants, events and payloads cannot silently grant access or zero the cost', () => {
  for (const patch of [
    { facts: [{ ...fact, allowed: null }] }, { facts: [{ ...fact, allowed: 'AB' }] },
    { facts: [{ ...fact, content: undefined }] }, { changes: [{ at: 0, node: 'B', kind: 'revkoe' }] },
    { requests: [{ ...r, verify: 'false' }] }, { links: null },
  ]) {
    assert.throws(() => run(blackboard, patch as unknown as Partial<Scenario>))
  }
})

test('every proper subset of k reads leaves two worlds indistinguishable even with repeated reads', () => {
  for (let k = 1; k <= 6; k++) {
    const all = (1 << k) - 1
    for (let subset = 0; subset < all; subset++) {
      const missing = Math.floor(Math.log2(all ^ subset))
      const observe = (world: number) => {
        const facts = Array.from({ length: k }, (_, i) => ({
          id: String(i), source: 'A', content: String((world >> i) & 1),
        }))
        const requests = facts.filter((_, i) => subset & (1 << i)).flatMap(f =>
          [0, 1].map(copy => ({ ...r, id: f.id + '-' + copy, fact: f.id })))
        const x = run(blackboard, { facts, requests })
        const values = x.attempts.filter(a => a.kind === 'read' && a.result === 'ok')
          .map(a => facts[Number(a.fact)].content)
        return { trace: x, values, target: facts.map(f => f.content) }
      }
      const left = observe(0), right = observe(1 << missing)
      assert.notDeepEqual(left.target, right.target)
      assert.deepEqual(left.trace, right.trace)
      assert.deepEqual(left.values, right.values)
    }
  }
})
