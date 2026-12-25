// SIDEBAR_PACKAGE_DIR=<absolute 0.36.0 checkout> node --import tsx/esm --test experiments/sidebar-036/detector.spec.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtempDisposable } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { VERIFIED_SIDEBAR_VERSIONS } from '../../scripts/sidebar-compatibility.mjs'
import { createMeshTab } from '../../src/client/mesh/MeshSidebar.tsx'
import { loadSidebar } from '../../tests/client/mesh/registry.ts'

// Red baseline: apply the existing package policy to the reported service version.
// Replace this binding with the independent detector import in the green change.
const isSidebar036 = service => VERIFIED_SIDEBAR_VERSIONS.includes(service?.version)

const root = new URL('../../', import.meta.url)
const directory = process.env.SIDEBAR_PACKAGE_DIR
assert.ok(directory, 'Set SIDEBAR_PACKAGE_DIR to the absolute 0.36.0 source checkout')

// T5 resolves both its build output and the icon fixture from cwd. Isolate its
// bundle here so a concurrent client suite keeps its own registry untouched.
async function loadRegistry() {
  const cwd = process.cwd()
  await using scratch = await mkdtempDisposable(join(import.meta.dirname, '.registry-'))
  const fixture = 'tests/client/modal-fixture.tsx'
  await mkdir(join(scratch.path, 'tests/client'), { recursive: true })
  await copyFile(new URL(fixture, root), join(scratch.path, fixture))
  try {
    process.chdir(scratch.path)
    return await loadSidebar(directory)
  } finally {
    process.chdir(cwd)
  }
}

const { service } = await loadRegistry()

test('production contract rejects 0.36.0 against the unchanged 0.34.0-alpha.3 allowlist', () => {
  const result = spawnSync(process.execPath, ['scripts/verify-sidebar-contract.mjs'], {
    cwd: root, encoding: 'utf8',
  })
  assert.equal(result.status, 1, result.stderr)
  const match = /^SIDEBAR_CONTRACT_REJECTED (.+)$/m.exec(result.stderr)
  assert.ok(match, result.stderr)
  const rejection = JSON.parse(match[1])
  assert.equal(rejection.package, 'dsh-better-sidebar')
  assert.equal(rejection.installedVersion, '0.36.0')
  assert.equal(rejection.declaredRange, '0.34.0-alpha.3')
  assert.deepEqual(rejection.verifiedVersions, ['0.34.0-alpha.3'])
})

test('real 0.36 registry accepts createMeshTab, rejects duplicates and allows clean remount', () => {
  const unexpected = () => assert.fail('registration must not read or subscribe to Mesh')
  const source = { getSnapshot: unexpected, subscribe: unexpected, snapshot: unexpected }
  const first = createMeshTab(source)
  const next = createMeshTab(source)
  assert.equal(first.id, 'dsh-atn:mesh')
  assert.equal(first.single, true)
  assert.equal(typeof first.component, 'function')
  const dispose = service.registerTab(first)
  assert.throws(() => service.registerTab(next), /already registered/)
  assert.equal(service.getTab(first.id), first)
  dispose()
  assert.equal(service.getTab(first.id), undefined)
  const remove = service.registerTab(next)
  dispose()
  assert.equal(service.getTab(next.id), next)
  remove()
  assert.equal(service.getTab(next.id), undefined)
})

test('detector recognizes the real 0.36.0 client with tab and agent card badge APIs', () => {
  assert.equal(service.version, '0.36.0')
  assert.ok(service.features.includes('agentCardBadges'))
  assert.equal(typeof service.registerAgentCardBadge, 'function')
  assert.equal(isSidebar036(service), true, 'expected the real 0.36.0 client to be recognized')
})

test('detector rejects the allowlisted 0.34.0-alpha.3 even with the new capabilities', () => {
  assert.equal(isSidebar036({ ...service, version: '0.34.0-alpha.3' }), false)
})

test('detector rejects absent clients, missing versions and unreviewed releases', () => {
  assert.equal(isSidebar036(null), false)
  for (const version of [undefined, '0.36.0-rc.1', '0.36.1'])
    assert.equal(isSidebar036({ ...service, version }), false, String(version))
})

test('detector rejects incomplete 0.36 clients even when the version matches', () => {
  for (const key of ['registerTab', 'getTab', 'registerAgentCardBadge'])
    assert.equal(isSidebar036({ ...service, [key]: true }), false, key)
  const withoutBadges = service.features.filter(feature => feature !== 'agentCardBadges')
  for (const features of [undefined, 'agentCardBadges', withoutBadges])
    assert.equal(isSidebar036({ ...service, features }), false, 'missing or malformed feature declaration')
})
