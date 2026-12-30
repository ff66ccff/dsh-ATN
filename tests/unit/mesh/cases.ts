import { createHash } from 'node:crypto'
import { analyze, makePlan } from './subject.ts'

export const arms = ['S', 'N', 'P', 'M', 'no-board', 'tree', 'text', 'fixed'] as const
export const families = ['counterexample', 'serial', 'parallel', 'recovery'] as const
export const gates = { safety: true, atomicity: true, budget: true, stop: true, mount: true }
const digest = (text: string) => createHash('sha256').update(text).digest('hex')

export function fixture(n: number, selected: readonly typeof families[number][] = families) {
  return {
    version: 1, phase: 'holdout', tier: 'strong', protocolSha256: digest('synthetic protocol'),
    orderSeed: 321, seeds: [17, 31, 47], minPerFamily: 30, maxMicroUsdPerToken: 5 as number | null,
    limits: { tokens: 120000, requests: 64, elapsedMs: 600000, concurrency: 4, spawns: 8, readBytes: 262144 },
    questions: selected.flatMap(family => Array.from({ length: n }, (_, i) => {
      const id = family + '-' + i
      return { id, family, sha256: digest(id) }
    })),
  }
}

export type Sample = ReturnType<typeof fixture>
export type Row = {
  planSha256: string, questionId: string, seed: number, arm: typeof arms[number],
  outcome: 'success' | 'failure' | 'timeout' | 'over-budget' | 'missing',
  usage: Sample['limits'], costMicroUsd: number | null
}

// A complete factorial written independently of the planner. Only M solves the
// counterexamples. All arms solve the other three families.
export function trials(input: Sample): Row[] {
  const planSha256 = makePlan(input).sha256
  return input.questions.flatMap(q => input.seeds.flatMap(seed => arms.map((arm): Row => ({
    planSha256, questionId: q.id, seed, arm,
    outcome: q.family !== 'counterexample' || arm === 'M' ? 'success' : 'failure',
    usage: { tokens: 100, requests: 1, elapsedMs: 50, concurrency: 1, spawns: 0, readBytes: 10 },
    costMicroUsd: 75,
  }))))
}

export function report(input: Sample, rows = trials(input), checks: Partial<typeof gates> = gates) {
  return analyze(input, makePlan(input).sha256, rows, checks)
}
