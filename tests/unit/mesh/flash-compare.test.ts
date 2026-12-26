import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { PROVIDER_ID } from 'dsh-opencode-go'
import {
  FLASH_COMPARE_RECIPE,
  freezeFlashCompare,
  validateFlashCompareManifest,
  type CatalogRecord,
} from '../../../experiments/mesh/flash-compare/protocol.ts'

const sha = (text: string) => createHash('sha256').update(text).digest('hex')

function catalog(): CatalogRecord {
  return {
    version: 1,
    round: 11,
    startedAt: '2026-12-26T00:00:00.000Z',
    checkedAt: '2026-12-26T00:01:00.000Z',
    targetModel: 'deepseek-v4.1-flash',
    provider: PROVIDER_ID,
    status: 'available',
    failure: null,
    readOnly: true,
    issuedModelCalls: 0,
    causalClaim: false,
    limitation: 'read-only catalog fixture',
    catalog: {
      checkedAt: '2026-12-26T00:01:00.000Z',
      provider: PROVIDER_ID,
      models: [{
        id: 'deepseek-v4.1-flash',
        name: 'DeepSeek V4.1 Flash',
        api: 'openai-completions',
        contextWindow: 128_000,
        catalogFree: false,
        referenceCostPerMillion: { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 },
      }],
    },
  }
}

function workspace(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'mesh-flash-compare-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const seedFile = join(root, 'seed.txt')
  writeFileSync(seedFile, 'b'.repeat(64) + '\n')
  const bank = join(root, 'bank')
  const result = spawnSync(process.execPath, [
    '--import', 'tsx/esm', 'experiments/mesh/corpus/index.ts', 'generate',
    '--out', bank, '--seed-file', seedFile, '--per-family', '2',
  ], { cwd: process.cwd(), encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const summary = JSON.parse(result.stdout)
  const catalogFile = join(root, 'catalog.json')
  writeFileSync(catalogFile, JSON.stringify(catalog()) + '\n')
  return { root, bank, bankSha256: summary.sha256, catalogFile }
}

test('freezes the same four questions across solo-one, benchmark-only M/C3 and reserved N', t => {
  const { bank, bankSha256, catalogFile } = workspace(t)
  const frozen = freezeFlashCompare({ recipe: FLASH_COMPARE_RECIPE, bank, bankSha256, catalogFile })
  const manifest = frozen.manifest
  assert.equal(manifest.questions.length, 4)
  assert.deepEqual(manifest.questions.map(q => q.family), ['serial', 'parallel', 'counterexample', 'counterexample'])
  assert.equal(manifest.repeats.length, 3)
  assert.equal(manifest.cells.length, 36)
  assert.equal(manifest.cells.filter(cell => cell.status === 'enabled').length, 12)
  assert.equal(manifest.cells.filter(cell => cell.status === 'benchmark-only').length, 12)
  assert.equal(manifest.cells.filter(cell => cell.status === 'reserved').length, 12)
  assert.ok(manifest.cells.every(cell => cell.questionId && cell.questionSha256 && cell.seed))
  for (const key of manifest.questions.map(q => q.id)) {
    const bindings = manifest.cells.filter(cell => cell.questionId === key)
    assert.equal(new Set(bindings.map(cell => cell.seed + '/' + cell.questionSha256)).size, 3)
    for (const seed of manifest.repeats) {
      const same = bindings.filter(cell => cell.seed === seed)
      assert.deepEqual(same.map(cell => cell.arm).sort(), ['M/C3', 'N', 'solo-one'])
    }
  }
  assert.equal(manifest.armBindings['N'].status, 'reserved')
  assert.equal(manifest.armBindings['M/C3'].layout, 'C3')
  assert.equal(manifest.model.provider, PROVIDER_ID)
  assert.equal(manifest.model.id, 'deepseek-v4.1-flash')
  assert.deepEqual(manifest.price.tokenRates, catalog().catalog.models[0].referenceCostPerMillion)
  assert.equal(manifest.issuedModelCalls, 0)
  assert.equal(manifest.costClaimsAllowed, false)
  assert.match(frozen.sha256, /^[a-f0-9]{64}$/)
  validateFlashCompareManifest(manifest)
})

test('the frozen public manifest does not contain private fixture material or evaluation fields', t => {
  const { bank, bankSha256, catalogFile } = workspace(t)
  const { manifest } = freezeFlashCompare({ recipe: FLASH_COMPARE_RECIPE, bank, bankSha256, catalogFile })
  const publicText = JSON.stringify(manifest)
  for (const forbidden of ['oracle', 'grader', 'materials', 'seed.txt', 'private-seeds', 'brief', 'answer', 'evaluation']) {
    assert.equal(publicText.toLowerCase().includes(forbidden), false, forbidden)
  }
  assert.equal(publicText.includes('b'.repeat(64)), false)
})

test('rejects a non-live catalog, a changed route and a mismatched arm binding', t => {
  const { bank, bankSha256, catalogFile } = workspace(t)
  const badCatalog = catalog()
  badCatalog.status = 'unavailable'
  writeFileSync(catalogFile, JSON.stringify(badCatalog) + '\n')
  assert.throws(() => freezeFlashCompare({ recipe: FLASH_COMPARE_RECIPE, bank, bankSha256, catalogFile }))
  const good = catalog()
  good.catalog.models[0].id = 'other-model'
  writeFileSync(catalogFile, JSON.stringify(good) + '\n')
  assert.throws(() => freezeFlashCompare({ recipe: FLASH_COMPARE_RECIPE, bank, bankSha256, catalogFile }))
  writeFileSync(catalogFile, JSON.stringify(catalog()) + '\n')
  const frozen = freezeFlashCompare({ recipe: FLASH_COMPARE_RECIPE, bank, bankSha256, catalogFile })
  const changed = structuredClone(frozen.manifest)
  changed.cells[0].questionId = changed.cells[1].questionId
  assert.throws(() => validateFlashCompareManifest(changed))
})

test('rejects duplicated JSON keys, stale catalog bytes and any model-requesting offline arm', t => {
  const { bank, bankSha256, catalogFile } = workspace(t)
  writeFileSync(catalogFile, '{"status":"available","status":"unavailable"}\n')
  assert.throws(() => freezeFlashCompare({ recipe: FLASH_COMPARE_RECIPE, bank, bankSha256, catalogFile }))
  writeFileSync(catalogFile, JSON.stringify(catalog()) + '\n')
  const frozen = freezeFlashCompare({ recipe: FLASH_COMPARE_RECIPE, bank, bankSha256, catalogFile })
  const stale = structuredClone(frozen.manifest)
  stale.catalogSha256 = sha('stale')
  assert.throws(() => validateFlashCompareManifest(stale))
  const invalidRecipe = structuredClone(FLASH_COMPARE_RECIPE)
  invalidRecipe.arms['M/C3'].execution = 'live-model'
  assert.throws(() => freezeFlashCompare({ recipe: invalidRecipe, bank, bankSha256, catalogFile }))
})
