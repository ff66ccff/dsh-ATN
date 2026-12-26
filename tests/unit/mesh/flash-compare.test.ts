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
  verifyFlashCompareCatalog,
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
  const badCatalog = { ...catalog(), status: 'unavailable' }
  writeFileSync(catalogFile, JSON.stringify(badCatalog) + '\n')
  assert.throws(() => freezeFlashCompare({ recipe: FLASH_COMPARE_RECIPE, bank, bankSha256, catalogFile }))
  const good = catalog()
  Object.assign(good.catalog.models[0], { id: 'other-model' })
  writeFileSync(catalogFile, JSON.stringify(good) + '\n')
  assert.throws(() => freezeFlashCompare({ recipe: FLASH_COMPARE_RECIPE, bank, bankSha256, catalogFile }))
  writeFileSync(catalogFile, JSON.stringify(catalog()) + '\n')
  const frozen = freezeFlashCompare({ recipe: FLASH_COMPARE_RECIPE, bank, bankSha256, catalogFile })
  const changed = structuredClone(frozen.manifest)
  changed.cells[0].questionId = changed.questions[1].id
  assert.throws(() => validateFlashCompareManifest(changed))
})

test('rejects duplicated JSON keys, stale catalog bytes and any model-requesting offline arm', t => {
  const { bank, bankSha256, catalogFile } = workspace(t)
  writeFileSync(catalogFile, '{"status":"available","status":"unavailable"}\n')
  assert.throws(() => freezeFlashCompare({ recipe: FLASH_COMPARE_RECIPE, bank, bankSha256, catalogFile }))
  writeFileSync(catalogFile, JSON.stringify(catalog()) + '\n')
  const frozen = freezeFlashCompare({ recipe: FLASH_COMPARE_RECIPE, bank, bankSha256, catalogFile })
  const stale = structuredClone(frozen.manifest)
  writeFileSync(catalogFile, JSON.stringify({ ...catalog(), checkedAt: '2026-12-26T00:02:00.000Z' }) + '\n')
  assert.throws(() => verifyFlashCompareCatalog(stale, catalogFile))
  stale.catalogSha256 = sha('stale')
  assert.throws(() => validateFlashCompareManifest(stale))
  const invalidRecipe = structuredClone(FLASH_COMPARE_RECIPE)
  Object.assign(invalidRecipe.arms['M/C3'], { execution: 'live-model' })
  assert.throws(() => freezeFlashCompare({ recipe: invalidRecipe, bank, bankSha256, catalogFile }))
})

test('rejects extra nested fields, relabelled questions and altered rate bounds', t => {
  const { bank, bankSha256, catalogFile } = workspace(t)
  const { manifest } = freezeFlashCompare({ recipe: FLASH_COMPARE_RECIPE, bank, bankSha256, catalogFile })
  const extra = structuredClone(manifest)
  Object.assign(extra.armBindings.N, { oracle: 'hidden' })
  assert.throws(() => validateFlashCompareManifest(extra))
  const renamed = structuredClone(manifest)
  const first = renamed.questions[0]
  for (const cell of renamed.cells) if (cell.questionId === first.id) cell.questionId = 'private-brief'
  first.id = 'private-brief'
  assert.throws(() => validateFlashCompareManifest(renamed))
  const changed = structuredClone(manifest)
  changed.price.tokenRateUpperBoundMicroUsdPerRequest = 0
  assert.throws(() => validateFlashCompareManifest(changed))
})

test('offline CLI round-trips exact registered bytes and publishes no private input', t => {
  const { root, bank, bankSha256, catalogFile } = workspace(t)
  const base = 'experiments/mesh/flash-compare/'
  function cli(...args: string[]) {
    return spawnSync(process.execPath, ['--import', 'tsx/esm', base + 'cli.ts', ...args], { encoding: 'utf8' })
  }
  const schema = cli('--schema')
  assert.equal(schema.status, 0, schema.stderr)
  assert.ok(JSON.parse(schema.stdout).recipe)
  const out = join(root, 'out')
  const args = ['--freeze', '--recipe', base + 'protocol.example.json', '--bank', bank,
    '--bank-sha256', bankSha256, '--catalog', catalogFile, '--out', out]
  const snapshot = catalog()
  snapshot.catalog.models[0].name = 'private-brief-sentinel'
  writeFileSync(catalogFile, JSON.stringify(snapshot))
  const run = cli(...args)
  assert.equal(run.status, 0, run.stderr)
  const { sha256, issuedRequests } = JSON.parse(run.stdout)
  assert.equal(issuedRequests, 0)
  const raw = readFileSync(join(out, 'manifest.json'), 'utf8')
  assert.equal(sha(raw), sha256)
  assert.equal(readFileSync(join(out, 'manifest.sha256'), 'utf8').trim(), sha256)
  const visible = raw + readFileSync(join(out, 'summary.json'), 'utf8') + run.stdout
  assert.ok(!visible.includes('private-brief-sentinel') && !visible.includes('b'.repeat(64)))
  const fixtures = JSON.parse(readFileSync(join(bank, 'private', 'fixtures.json'), 'utf8'))
  for (const f of fixtures) {
    assert.ok(!visible.includes(f.brief.task))
    for (const m of f.materials) assert.ok(!visible.includes(m.ref.id))
  }
  const verify = ['--verify', out, '--sha256', sha256, '--catalog', catalogFile]
  assert.equal(cli(...verify).status, 0)
  assert.equal(cli(...args).status, 2)
  assert.equal(cli(...verify, '--sha256', sha256).status, 2)
  writeFileSync(join(out, 'manifest.json'), raw + ' ')
  assert.equal(cli(...verify).status, 2)
})

test('a mixed catalog can register exactly one Flash row without publishing unrelated entries', t => {
  const { bank, bankSha256, catalogFile } = workspace(t)
  const record = catalog()
  const target = record.catalog.models[0]
  const config = { recipe: FLASH_COMPARE_RECIPE, bank, bankSha256, catalogFile }
  writeFileSync(catalogFile, JSON.stringify(record).replace('"version":1', '"version":1,"version":1'))
  assert.throws(() => freezeFlashCompare(config))
  record.catalog.models.push(target)
  writeFileSync(catalogFile, JSON.stringify(record))
  assert.throws(() => freezeFlashCompare(config))
  record.catalog.models.pop()
  const other = { ...target, id: 'unrelated-model', name: 'unrelated-name' }
  writeFileSync(catalogFile, JSON.stringify({ ...record, catalog: { ...record.catalog, models: [other, target] } }))
  assert.ok(!JSON.stringify(freezeFlashCompare(config)).includes('unrelated'))
})
