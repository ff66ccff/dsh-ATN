import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { generate, register } from './corpus/index.ts'
import { simulate } from './driver.ts'
import { scriptDrivers } from './stubs.ts'

const { values } = parseArgs({
  options: {
    'dry-run': { type: 'boolean' }, out: { type: 'string' },
    plan: { type: 'string' }, corpus: { type: 'string' }, sha256: { type: 'string' },
  },
})
const { plan, corpus, sha256, out } = values
if (!values['dry-run'] || !out) throw new Error('Expected --dry-run --out NEW_DIRECTORY')

function inputs() {
  if (plan !== undefined || corpus !== undefined || sha256 !== undefined) {
    if (!plan || !corpus || !sha256) throw new Error('Expected --plan FILE --corpus FILE --sha256 DIGEST together')
    return {
      manifest: JSON.parse(readFileSync(plan, 'utf8')),
      fixtures: JSON.parse(readFileSync(corpus, 'utf8')),
      registeredSha256: sha256,
    }
  }
  const families = ['counterexample', 'serial', 'parallel'] as const
  const fixtures = families.map(family => generate(family, 'mesh-public-demo'))
  const manifest = {
    version: 2, phase: 'pilot', tier: 'strong',
    protocolSha256: createHash('sha256').update('mesh-script-stub-v1').digest('hex'),
    orderSeed: 321, seeds: [17, 31, 47], minPerFamily: 30, maxMicroUsdPerToken: 5,
    limits: { tokens: 120000, requests: 64, elapsedMs: 600000, concurrency: 4, spawns: 8, readBytes: 262144 },
    questions: fixtures.map(register),
    counterexampleInjection: { mode: 'external-time', atMs: 60_000 },
  }
  return {
    manifest, fixtures,
    registeredSha256: '36f13a7ed9d23bc85d6251a3a1a77b6eebd1f53349220dcba9f404280e801a88',
  }
}

const result = simulate({ ...inputs(), drivers: scriptDrivers })
mkdirSync(dirname(out), { recursive: true })
mkdirSync(out)
writeFileSync(join(out, 'result.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' })
const { mode, notice, issuedRequests, actualCostMicroUsd, report, rows } = result
console.log(JSON.stringify({
  mode, notice, sha256: result.plan.sha256, ...result.plan.bounds, issuedRequests, actualCostMicroUsd,
  simulatedRequests: rows.reduce((sum, r) => sum + r.usage.requests, 0),
  simulatedCostMicroUsd: rows.some(r => r.costMicroUsd === null) ? null : rows.reduce((sum, r) => sum + r.costMicroUsd!, 0),
  decision: report.decision, reason: report.reason,
}))
