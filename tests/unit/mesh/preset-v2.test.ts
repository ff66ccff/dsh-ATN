import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Config } from '../../../src/config.ts'
import { meshSettings, selectSurface, type TaskEstimate } from '../../../src/mesh/preset.ts'
import { checkMeshV2, meshV2Cases } from '../../../conformance/mesh/v2.mjs'

const outline: TaskEstimate = {
  subtasks: ['a', 'b'].map(id => ({ id, paths: [id], ms: 100 })),
  slots: 3, starts: 3, verification: true, remainingTokens: 5000, tokensPerWorker: 100,
  remainingMicros: 1000, projectedSoloMicros: 100, projectedMeshMicros: 110,
  maxCostRatioBps: 15000, overheadMs: 20, remainingMs: 200,
}

test('native mesh is opt-in, bounded and independently packaged', () => {
  assert.equal(Config({} as Config).enableMeshV2, false)
  const settings = meshSettings({})
  assert.equal(settings.workspaceMode, 'branch')
  for (const invalid of [{ degreeCeiling: 9 }, { maxSteps: -1 }, { tokensPerStep: 0 }, { costPerStep: -1 },
    { maxTokens: 2.5 }, { workspaceMode: 'shared' }, { models: [''] }, { maxCostRatioBps: -1 }]) {
    assert.throws(() => meshSettings(invalid))
  }
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  assert.equal(pkg.exports['./mesh'].import, './lib/mesh/preset.js')
  assert.equal(pkg.exports['./conformance/mesh/v2'].import, './conformance/mesh/v2.mjs')
  assert.match(readFileSync('cordis.patch.yml', 'utf8'), /enableMeshV2: false/)
})

test('route follows live capacity, costs and the exact serialized UTF-8 budget', () => {
  const settings = meshSettings({})
  for (const [team, write, count, bytes] of [
    [false, true, 4, 1397], [true, false, 5, 1836], [true, true, 6, 2163],
  ] as const) {
    const { tools, guidance } = selectSurface(settings, outline, team, write)
    assert.equal(tools.length, count)
    assert.equal(Buffer.byteLength(JSON.stringify(tools)) + Buffer.byteLength(guidance), bytes)
    assert.equal(new Set(tools.map(t => t.name)).size, count)
  }
  for (const estimate of [{ ...outline, slots: 2 }, { ...outline, overheadMs: 80 }, { subtasks: [] }]) {
    assert.deepEqual(selectSurface(settings, estimate, true, true), { tools: [], guidance: '' })
  }
  assert.equal(selectSurface(meshSettings({ maxCostRatioBps: 10000 }), outline, true, true).tools.length, 0)
})

test('independent shipped conformance rejects missing observations and optimistic assertions', () => {
  assert.equal(meshV2Cases.length, 9)
  assert.equal(new Set(meshV2Cases).size, 9)
  for (const name of meshV2Cases) {
    assert.throws(() => checkMeshV2(name, {}))
    assert.throws(() => checkMeshV2(name, { passed: true }))
  }
  assert.throws(() => checkMeshV2('capabilities', { tierA: { preStepRejection: true }, tierB: { wholeTurnAtomicRollback: true } }))
  assert.doesNotMatch(readFileSync('conformance/mesh/v2.mjs', 'utf8'), /(?:src|lib|tests)\//)
})
