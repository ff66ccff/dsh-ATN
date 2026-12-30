import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PROVIDER_ID } from 'dsh-opencode-go'
import { FLASH_COMPARE_RECIPE, freezeFlashCompare, type CatalogRecord } from '../../experiments/mesh/flash-compare/protocol.ts'

export function catalog(): CatalogRecord {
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

export function prepareFlashFixture(root: string) {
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

export function frozenSoloFixture(root: string) {
  const { bank, bankSha256, catalogFile } = prepareFlashFixture(root)
  const { manifest, sha256 } = freezeFlashCompare({ recipe: FLASH_COMPARE_RECIPE, bank, bankSha256, catalogFile })
  const manifestFile = join(root, 'manifest.json')
  writeFileSync(manifestFile, JSON.stringify(manifest), { flag: 'wx' })
  const cellIndex = manifest.cells.findIndex(cell => cell.arm === 'solo-one' && cell.family === 'serial')
  return { manifestFile, manifestSha256: sha256, bank, catalogFile, cellIndex }
}
