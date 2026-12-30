import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { makePlan } from './plan.ts'

let error = 'invalid-arguments'
try {
  const { values } = parseArgs({
    options: {
      'dry-run': { type: 'boolean' }, plan: { type: 'string' }, sha256: { type: 'string' },
      preflight: { type: 'string' },
    },
  })
  if (!values['dry-run'] || !values.plan) throw new Error()
  error = 'invalid-plan'
  const plan = makePlan(JSON.parse(readFileSync(values.plan, 'utf8')), values.sha256)
  if (values.preflight !== undefined) {
    error = 'invalid-preflight'
    const { preflight } = await import('./preflight.ts')
    const report = preflight(plan, JSON.parse(readFileSync(values.preflight, 'utf8')))
    console.log(JSON.stringify(report))
    if (!report.executable) process.exitCode = 1
  } else {
    console.log(JSON.stringify({
      ...(plan.manifest.version === 2 ? {
        apiVersion: 2,
        counterexampleInjection: plan.manifest.counterexampleInjection,
      } : {}),
      sha256: plan.sha256, ...plan.bounds, issuedRequests: 0,
    }))
  }
} catch {
  // Parser and validation errors can contain file contents or raw command-line values.
  console.error(JSON.stringify({ error, executable: false, issuedRequests: 0 }))
  process.exitCode = 2
}
