import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { parseJson } from '../../../src/mesh/protocol/json.ts'
import { freezePilot, preview, protocol } from './protocol.ts'
import { checkResults, resultsSchema } from './results.ts'

function main() {
  const { values, tokens } = parseArgs({
    tokens: true,
    options: {
      'dry-run': { type: 'boolean' }, schema: { type: 'boolean' }, config: { type: 'string' },
      'pricing-mode': { type: 'string' },
      out: { type: 'string' }, verify: { type: 'string' }, sha256: { type: 'string' },
      'result-schema': { type: 'boolean' }, results: { type: 'string' }, 'result-sha256': { type: 'string' },
    },
  })
  if (tokens.length !== Object.keys(values).length || Object.values(values).includes('')) throw new Error()
  if ((values.schema || values['result-schema']) && tokens.length === 1) {
    console.log(JSON.stringify(z.toJSONSchema(values.schema ? protocol : resultsSchema), null, 2))
    return
  }
  const { config, out, verify, sha256, results, 'result-sha256': expected } = values
  if (!values['dry-run'] || values.schema || values['result-schema'] || (out && verify) ||
      Boolean(verify) !== Boolean(sha256) || (results && !verify) || (expected && !results)) throw new Error()
  const input = protocol.parse(parseJson(readFileSync(config ?? new URL('pilot.json', import.meta.url), 'utf8')))
  const mode = values['pricing-mode']
  if (mode) {
    if (input.pricingMode && input.pricingMode !== mode) throw new Error()
    input.pricingMode = protocol.shape.pricingMode.parse(mode)
  }
  const report = preview(input)
  const dir = out ?? verify
  let digest, archive
  if (dir) {
    const privateFile = join(dir, 'private-seeds.json')
    const publicFile = join(dir, 'manifest.json')
    const seeds = verify ? parseJson(readFileSync(privateFile, 'utf8'))
      : input.families.map(() => randomBytes(32).toString('hex'))
    const frozen = freezePilot(input, seeds)
    const content = JSON.stringify(frozen.manifest) + '\n'
    if (verify) {
      if (sha256 !== frozen.sha256 || readFileSync(publicFile, 'utf8') !== content) throw new Error()
      if (results) {
        const raw = readFileSync(results)
        const resultSha256 = createHash('sha256').update(raw).digest('hex')
        if (expected && expected !== resultSha256) throw new Error()
        archive = { resultSha256, ...checkResults(frozen, parseJson(raw.toString('utf8'))) }
      }
    } else {
      mkdirSync(dir, { mode: 0o700 })
      writeFileSync(privateFile, JSON.stringify(seeds) + '\n', { flag: 'wx', mode: 0o600 })
      writeFileSync(publicFile, content, { flag: 'wx' })
    }
    digest = frozen.sha256
  }
  console.log(JSON.stringify({ ...report, sha256: digest, ...archive }))
  process.exitCode = report.pricingMode === 'unlimited-unpriced' ? 0 : 1
}

try {
  main()
} catch {
  // Validation errors can include arbitrary file contents or argument values.
  console.error(JSON.stringify({ error: 'invalid-pilot', executable: false, issuedRequests: 0 }))
  process.exitCode = 2
}
