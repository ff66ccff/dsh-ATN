// Single pair preview of the existing public API, before introducing the comparison CLI.
import { blackboard, direct, simulate, star } from '../../../experiments/mesh/topology/simulator.ts'

console.log(JSON.stringify([star, direct, blackboard].map(strategy => simulate({
  root: 'R', nodes: ['R', 'A', 'B'], facts: [{ id: 'f', source: 'A', content: 'x' }],
  requests: [{ id: 'pair', at: 0, fact: 'f', to: 'B' }],
}, strategy))))
