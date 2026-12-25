import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { makePlan } from './plan.ts'

const { values } = parseArgs({
  options: { 'dry-run': { type: 'boolean' }, plan: { type: 'string' }, sha256: { type: 'string' } },
})
if (!values['dry-run'] || !values.plan) throw new Error('Expected --plan FILE --dry-run [--sha256 DIGEST]')
const plan = makePlan(JSON.parse(readFileSync(values.plan, 'utf8')), values.sha256)
console.log(JSON.stringify({
  ...(plan.manifest.version === 2 ? {
    apiVersion: 2,
    counterexampleInjection: plan.manifest.counterexampleInjection,
  } : {}),
  sha256: plan.sha256, ...plan.bounds, issuedRequests: 0,
}))
