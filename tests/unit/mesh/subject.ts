// Executable red control. Use unadjusted trial counts and the repository's existing
// independent binary-pair estimator until the experiment has its own public entry.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { pairedRiskDifference } from '../../../experiments/simplification-statistics.ts'

const arms = ['S', 'N', 'P', 'M', 'no-board', 'tree', 'text', 'fixed']
export const cli = 'tests/unit/mesh/subject.ts'

export function makePlan(manifest: any, _pin?: string) {
  const sha256 = createHash('sha256').update(JSON.stringify(manifest)).digest('hex')
  const blocks = manifest.questions.flatMap(({ id }: { id: string }) =>
    manifest.seeds.map((seed: number) => ({ questionId: id, seed, order: arms })))
  return { sha256, manifest, blocks }
}

export function analyze(_manifest: unknown, _pin: string, rows: any[], _gates: unknown): any {
  const byArm: any = {}
  for (const arm of arms) {
    const observed = rows.filter(row => row.arm === arm && row.outcome !== 'missing')
    const successes = observed.filter(row => row.outcome === 'success').length
    const total = observed.reduce((sum, row) => sum + row.costMicroUsd, 0)
    byArm[arm] = { successes, rate: successes / observed.length, costPerSuccess: total / successes }
  }
  const primary: any = {}
  for (const control of ['N', 'S']) {
    const pairs = rows.filter(row => row.arm === 'M').flatMap(m => {
      const c = rows.find(r => r.arm === control && r.questionId === m.questionId && r.seed === m.seed)
      return c ? [Number(m.outcome === 'success') - Number(c.outcome === 'success')] : []
    })
    const result = pairedRiskDifference(pairs.length, pairs.filter(x => x > 0).length, pairs.filter(x => x < 0).length)
    primary[control] = { estimatePp: 100 * Number(result.estimate),
      lowerPp: 100 * result.interval.lower, upperPp: 100 * result.interval.upper }
  }
  const improved = primary.N.estimatePp > 0 && primary.S.estimatePp > 0
  return { byArm, primary, decision: improved ? 'retain' : 'reject', canClaimFivePoints: improved }
}

if (import.meta.main) {
  const { blocks, manifest } = makePlan(JSON.parse(readFileSync(process.argv[process.argv.indexOf('--plan') + 1], 'utf8')))
  console.log(JSON.stringify({ runs: blocks.length * arms.length, limits: manifest.limits }))
}
