import { parseArgs } from 'node:util'
import { generate } from '../corpus/generate.ts'
import { blackboard, direct, simulate, star, type Scenario } from './simulator.ts'

const { values } = parseArgs({ options: { table: { type: 'boolean' } } })

const pair = { id: 'one', fact: 'probe@r2', at: 0, to: 'B' }
const base: Scenario = {
  nodes: ['R', 'A', 'B', 'C'], root: 'R',
  facts: [{ id: pair.fact, source: 'A', content: '测🟢' }],
  requests: [pair],
}
const verified = { ...pair, verify: true }
const fail = { at: 1, node: 'B', kind: 'fail' } as const

// Public synthetic material sizes and release times only. No oracle or scoring.
const demo = generate('counterexample', 'topology-public-demo')
if (demo.family !== 'counterexample') throw new Error('Expected counterexample fixture')
const facts = demo.materials.map(({ ref, body }) => ({
  id: ref.id + '@' + ref.version, source: 'A', content: JSON.stringify(body),
}))
const cases: Record<string, Scenario> = {
  pair: base,
  fanout: {
    ...base, requests: [
      verified, { ...verified, id: 'peer', to: 'C' }, { ...verified, at: 1 },
      { ...verified, id: 'again', at: 4 },
    ],
  },
  outage: { ...base, requests: [verified], changes: [fail] },
  reconnect: { ...base, requests: [verified], changes: [fail, { at: 4, node: 'B', kind: 'reconnect' }] },
  revoke: { ...base, requests: [verified], changes: [{ at: 2, node: 'B', kind: 'revoke', fact: pair.fact }] },
  'root-offline': { ...base, changes: [{ at: 0, node: 'R', kind: 'fail' }] },
  counterexample: {
    ...base, facts,
    requests: facts.map(({ id }, i) => ({
      ...verified, id: 'probe-' + i, fact: id,
      at: demo.materials[i].ref.version === demo.injection.version ? demo.injection.atMs : 0,
    })),
  },
}

const rows = Object.entries(cases).flatMap(([scenario, input]) => [star, direct, blackboard].map(strategy => {
  const result = simulate(input, strategy)
  const counts = { delivered: 0, blocked: 0, denied: 0, unreachable: 0 }
  for (const o of result.outcomes) counts[o.status]++
  return { scenario, ...counts, ...result }
}))

if (values.table) {
  const columns = [
    'scenario', 'strategy', 'delivered', 'blocked', 'denied', 'unreachable', 'maxLatency',
    'messages', 'retellings', 'repeatMessages', 'writes', 'reads', 'readBytes',
    'repeatReadBytes', 'duplicates', 'losses',
  ] as const
  console.log(columns.join('\t'))
  for (const row of rows) console.log(columns.map(key => row[key] ?? '-').join('\t'))
} else {
  console.log(JSON.stringify({ kind: 'abstract-topology-v1', unit: 'tick', rows }))
}
