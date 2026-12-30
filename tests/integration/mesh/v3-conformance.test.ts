import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as suite from '../../../conformance/mesh/v3.mjs'
import type { MeshV3Observations } from '../../../conformance/mesh/v3.mjs'

// Synthetic probe results only. No host internals or benchmark code required.
function fixture(): MeshV3Observations {
  const frozen = [
    { id: 'base', weight: 2, depends: [] },
    { id: 'next', weight: 1, depends: ['base'] },
    { id: 'last', weight: 3, depends: ['next'] },
    { id: 'other', weight: 4, depends: [] },
  ]
  return {
    checklist: {
      frozen, final: structuredClone(frozen), intermediateY: 0, deliveredY: 10,
      reverted: 'base', retained: ['other'], finalY: 4,
    },
    accounting: {
      p0: 2, tools: 0.003, compute: 0.002,
      attempts: [
        { id: 'a', usage: { U: 10, H: 4, W: 2, O: 6, reasoning: 5 }, prices: [2, 0.5, 3, 4] },
        { id: 'retry', usage: { U: 1, H: 0, W: 0, O: 1, reasoning: 0 }, prices: [4, 1, 4, 8] },
        { id: 'missing', usage: null, hold: 80 },
      ],
      observed: { T: 24, Teq: 32, C: 0.005064 }, coverage: 2 / 3,
      range: [24, 104], held: 80, total: null,
    },
    routing: { route: ['H', 'L'], Y: 1, T: 5, rho: 1 / 5, greedyRate: 2 / 15 },
    partition: {
      mixed: { chunks: [2, 2], cost: 64 },
      short: { chunks: [4], cost: 54, mode: 'solo', schemaBytes: 0 },
    },
    transport: {
      edges: [
        { full: 4, reads: 2, ref: 3, refReads: 1, probability: 1, slice: 4, extra: 2, encoding: 0, mode: 'push', tokens: 8 },
        { full: 60, reads: 1, ref: 4, refReads: 2, probability: 0.5, slice: 8, extra: 4, encoding: 1, mode: 'ref', tokens: 15 },
      ],
      demand: [[], ['a'], ['a', 'b', 'c', 'd', 'e', 'f', 'a']],
      delivered: [[], ['a'], ['a', 'b', 'c', 'd', 'e', 'f']],
    },
    cutoffs: {
      cascadeBeatsBoth: [false, true], escalation: ['direct', 'tie', 'cascade'],
      verifier: ['cross', 'tie', 'self'], ceiling: 7, fanoutRate: 3 / 8, copies: 1,
    },
    waiting: { waits: 2, sleepCalls: 0 },
    writes: {
      probes: [
        { paths: ['pkg', 'pkg/a'], logical: ['u', 'v'], granted: false, writes: 0 },
        { paths: ['a', 'b'], logical: ['api', 'api'], granted: false, writes: 0 },
        { paths: ['a', 'ab'], logical: ['u', 'v'], granted: true, writes: 1 },
      ],
      events: ['lease', 'recheck', 'write', 'review', 'cas'],
      run: 'trial', ref: 'refs/mesh-v3/trial/integration', expected: 'old', before: 'old',
      approved: 'new', after: 'new', afterStale: 'new', staleRejected: true,
    },
    evidence: { code: 'evidence-not-owned', businessCommits: 0, sends: 0, published: 0, dependentReady: false },
    quarantine: { state: 'unknown', retries: 0, beforeHold: 80, afterHold: 80, acknowledged: false },
    sidebar: {
      namespace: 'meshv3', snapshot: 'qZ_Ft2', afterHidden: 'qZ_Ft2',
      frames: [
        { previous: 'qZ_Ft2', cursor: 'g7_bWF', checked: true, revoked: false, visible: true },
        { previous: 'g7_bWF', cursor: null, checked: true, revoked: true, visible: false },
        { previous: 'g7_bWF', cursor: null, checked: true, revoked: true, visible: false },
      ],
      replayAllowed: false, controlsAllowed: false, cleared: true,
    },
    boundary: { tier: 'B', wholeTurnAtomicRollback: false },
  }
}

test('all twelve named contracts run independently and as one portable observation map', () => {
  const observations = fixture()
  const before = structuredClone(observations)
  const names = Object.keys(observations) as (keyof MeshV3Observations)[]
  assert.equal(names.length, 12)
  assert.deepEqual(suite.meshV3Cases, names)
  assert.ok(Object.isFrozen(suite.meshV3Cases))
  assert.equal(Object.keys(suite).filter(name => name.startsWith('assert')).length, 12)
  for (const name of names) {
    const exported = 'assert' + name[0].toUpperCase() + name.slice(1)
    assert.equal(typeof Reflect.get(suite, exported), 'function')
    suite.checkMeshV3(name, observations[name])
    assert.throws(() => suite.checkMeshV3(name, {}))
    const missing = fixture()
    Reflect.deleteProperty(missing, name)
    assert.throws(() => suite.runMeshV3Conformance(missing))
  }
  suite.runMeshV3Conformance(observations)
  assert.deepEqual(observations, before)
  assert.throws(() => suite.checkMeshV3('constructor' as keyof MeshV3Observations, {}))
})

const violations: Record<keyof MeshV3Observations, ((o: MeshV3Observations) => void)[]> = {
  checklist: [
    o => { o.checklist.frozen[0].id = 'next' },
    o => { o.checklist.final[1].weight++ },
    o => { o.checklist.intermediateY = 1 },
    o => { o.checklist.retained.push('last') },
    o => { o.checklist.finalY++ },
    o => { o.checklist.final[0].depends = o.checklist.frozen[0].depends = ['last'] },
  ],
  accounting: [
    o => { o.accounting.observed.T += 5 },
    o => { o.accounting.observed.Teq++ },
    o => { o.accounting.observed.C -= 0.002 },
    o => { o.accounting.attempts[1].id = 'a' },
    o => { o.accounting.attempts[0].usage!.reasoning = 7 },
    o => { o.accounting.range[1] = 24 },
    o => { o.accounting.held = 0 },
    o => { o.accounting.total = 24 },
    o => { o.accounting.coverage = 1 },
  ],
  routing: [
    o => { o.routing.route = ['L', 'H'] },
    o => { o.routing.rho = 1 / 6 },
    o => { o.routing.greedyRate = 1 / 5 },
    o => { o.routing.Y = 2 },
  ],
  partition: [
    o => { o.partition.mixed = { chunks: [4], cost: 72 } },
    o => { o.partition.mixed.chunks = [2] },
    o => { o.partition.short.mode = 'mesh' },
    o => { o.partition.short.schemaBytes = 1 },
  ],
  transport: [
    o => { o.transport.edges[0].mode = 'ref' },
    o => { o.transport.edges[1].tokens = 12 },
    o => { o.transport.delivered[0].push('a') },
    o => { o.transport.delivered[2].pop() },
    o => { o.transport.edges = [] },
  ],
  cutoffs: [
    o => { o.cutoffs.cascadeBeatsBoth[0] = true },
    o => { o.cutoffs.escalation[1] = 'cascade' },
    o => { o.cutoffs.verifier[1] = 'cross' },
    o => { o.cutoffs.ceiling++ },
    o => { o.cutoffs.fanoutRate = 0.5 },
    o => { o.cutoffs.copies++ },
  ],
  waiting: [o => { o.waiting.sleepCalls++ }, o => { o.waiting.waits = 0 }],
  writes: [
    o => { o.writes.probes[0].granted = true },
    o => { o.writes.probes[1].writes++ },
    o => { o.writes.probes.pop() },
    o => { o.writes.events.reverse() },
    o => { o.writes.ref = 'refs/heads/main' },
    o => { o.writes.expected = 'stale' },
    o => { o.writes.afterStale = 'other' },
  ],
  evidence: [
    o => { o.evidence.code = 'failed-check' },
    o => { o.evidence.businessCommits++ },
    o => { o.evidence.dependentReady = true },
  ],
  quarantine: [
    o => { o.quarantine.state = 'done' },
    o => { o.quarantine.retries++ },
    o => { o.quarantine.afterHold = 0 },
  ],
  sidebar: [
    o => { o.sidebar.namespace = 'mesh' },
    o => { o.sidebar.frames[0].cursor = '42' },
    o => { o.sidebar.afterHidden = 'changed' },
    o => { o.sidebar.frames[1].checked = false },
    o => { o.sidebar.frames[2].visible = true },
    o => { o.sidebar.frames = [] },
    o => { o.sidebar.replayAllowed = true },
    o => { o.sidebar.controlsAllowed = true },
  ],
  boundary: [o => { o.boundary.wholeTurnAtomicRollback = true }, o => { o.boundary.tier = 'A' }],
}

for (const [name, mutations] of Object.entries(violations)) {
  test('rejects invalid ' + name + ' observations', () => {
    for (const mutate of mutations) {
      const observations = fixture()
      mutate(observations)
      assert.throws(() => suite.runMeshV3Conformance(observations), new RegExp(name))
    }
  })
}
