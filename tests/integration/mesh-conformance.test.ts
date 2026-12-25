import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { MESH_CONTRACTS, runMeshConformance, type MeshConformanceAdapter, type MeshWorld } from '../../conformance/mesh/index.mjs'
import referenceAdapter from '../../conformance/mesh/reference-adapter.mjs'

function cli(expected: number, ...args: string[]) {
  const child = spawnSync(process.execPath, ['conformance/mesh/cli.mjs', ...args], { encoding: 'utf8' })
  assert.equal(child.status, expected, child.stderr || child.stdout)
  return JSON.parse(child.stdout)
}

test('Mesh package and Node-only CLI run the same contracts', async () => {
  const result = await runMeshConformance(referenceAdapter())
  assert.deepEqual(result.failures, [])
  assert.equal(result.passed, MESH_CONTRACTS.length)
  assert.deepEqual(result.results.map(row => row.contract), MESH_CONTRACTS)
  assert.deepEqual(cli(0, '--list'), MESH_CONTRACTS)
  assert.deepEqual(cli(0, 'conformance/mesh/reference-adapter.mjs'), result)
  const broken = cli(1, 'conformance/mesh/bad-adapter.mjs')
  assert.deepEqual(broken.failures.map((row: { contract: string }) => row.contract), MESH_CONTRACTS)
  assert.match(cli(2).error, /Usage/)
})

test('Mesh reports failed probes and cleanup independently and closes every opened world', async () => {
  let opened = 0
  let closed = 0
  const adapter: MeshConformanceAdapter = {
    async open(seed) {
      const world = await referenceAdapter().open(seed)
      const index = ++opened
      return {
        ...world,
        async close() {
          await world.close()
          closed++
          if (index === 1) throw new Error('cleanup failed')
        },
        command(...args: Parameters<MeshWorld['command']>) {
          if (index === 2) throw new Error('transport failed')
          return world.command(...args)
        },
      }
    },
  }
  const result = await runMeshConformance(adapter)
  assert.equal(opened, closed)
  assert.equal(result.failed, 1)
  assert.deepEqual(result.failures, [
    { contract: 'read.noninterference', message: 'transport failed' },
    { contract: 'read.noninterference:cleanup', message: 'cleanup failed' },
  ])
})
