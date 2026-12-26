import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { parseJson } from '../../../src/mesh/protocol/json.ts'
import {
  FLASH_COMPARE_RECIPE,
  catalogRecordSchema,
  flashCompareRecipeSchema,
  freezeFlashCompare,
  loadFlashCompareManifest,
  verifyFlashCompareCatalog,
} from './protocol.ts'

const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n'

function readRecipe(path?: string) {
  if (!path) return FLASH_COMPARE_RECIPE
  return flashCompareRecipeSchema.parse(parseJson(readFileSync(path, 'utf8')))
}

function main() {
  const { values, tokens } = parseArgs({
    tokens: true,
    options: {
      schema: { type: 'boolean' }, freeze: { type: 'boolean' }, verify: { type: 'string' },
      recipe: { type: 'string' }, bank: { type: 'string' }, 'bank-sha256': { type: 'string' },
      catalog: { type: 'string' }, out: { type: 'string' }, sha256: { type: 'string' },
    },
  })
  if (tokens.length !== Object.keys(values).length) throw new Error('invalid-arguments')
  if (values.schema) {
    if (Object.keys(values).length !== 1) throw new Error('invalid-arguments')
    console.log(JSON.stringify({
      recipe: z.toJSONSchema(flashCompareRecipeSchema),
      catalog: z.toJSONSchema(catalogRecordSchema),
    }, null, 2))
    return
  }
  if (values.freeze) {
    if (!values.bank || !values['bank-sha256'] || !values.catalog || !values.out || values.verify || values.sha256) {
      throw new Error('invalid-arguments')
    }
    const frozen = freezeFlashCompare({
      recipe: readRecipe(values.recipe),
      bank: values.bank,
      bankSha256: values['bank-sha256'],
      catalogFile: values.catalog,
    })
    mkdirSync(values.out, { recursive: false, mode: 0o700 })
    const encoded = JSON.stringify(frozen.manifest)
    writeFileSync(join(values.out, 'manifest.json'), encoded, { flag: 'wx', mode: 0o600 })
    writeFileSync(join(values.out, 'manifest.sha256'), frozen.sha256 + '\n', { flag: 'wx', mode: 0o600 })
    writeFileSync(join(values.out, 'summary.json'), json(frozen.summary), { flag: 'wx', mode: 0o600 })
    console.log(JSON.stringify({ ...frozen.summary, sha256: frozen.sha256, issuedRequests: 0 }))
    return
  }
  if (values.verify) {
    if (!values.sha256 || !values.catalog || Object.keys(values).length !== 3) throw new Error('invalid-arguments')
    const manifest = loadFlashCompareManifest(join(values.verify, 'manifest.json'), values.sha256)
    verifyFlashCompareCatalog(manifest, values.catalog)
    console.log(JSON.stringify({
      sha256: values.sha256,
      questions: manifest.questions.length,
      cells: manifest.cells.length,
      issuedRequests: 0,
      costClaimsAllowed: false,
    }))
    return
  }
  throw new Error('invalid-arguments')
}

try {
  main()
} catch {
  console.error(JSON.stringify({ error: 'invalid-flash-compare', issuedRequests: 0 }))
  process.exitCode = 2
}
