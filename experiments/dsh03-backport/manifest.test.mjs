import assert from 'node:assert/strict'
import test from 'node:test'
import root from '../../package.json' with { type: 'json' }

test('the private rc.5 candidate pins a separate publish surface without changing the root', async () => {
  const { candidateManifest } = await import('./manifest.mjs')
  const original = structuredClone(root)
  const pkg = candidateManifest(root)
  assert.deepEqual(root, original)
  assert.equal(root.engines.dsh, '>=0.4.0-alpha.2')
  assert.equal(pkg.name, 'dsh-atn')
  assert.equal(pkg.private, true)
  assert.notEqual(pkg.version, root.version)
  assert.equal(pkg.publishConfig, undefined)
  assert.equal(pkg.overrides, undefined)
  assert.deepEqual(pkg.engines, { node: '^24.22.3 || >=26.13.1', dsh: '0.3.0-rc.5' })
  assert.deepEqual(pkg.exports, root.exports)
  assert.deepEqual(pkg.dsh, root.dsh)
  assert.equal(pkg.dependencies['@deepseek-ai/schemastery'], '3.20.1')
  assert.equal(pkg.devDependencies['@deepseek-ai/dsh-client-store'], '0.3.0-rc.5')
  assert.equal(pkg.peerDependencies['@deepseek-ai/cordis'], '4.2.1')
  assert.equal(pkg.peerDependencies['dsh-better-sidebar'], '0.36.0')
  assert.equal(pkg.peerDependenciesMeta['dsh-better-sidebar'].optional, true)
  for (const name of Object.keys(root.peerDependencies)) {
    if (name.startsWith('@deepseek-ai/dsh-') && name !== '@deepseek-ai/dsh-session-search') {
      assert.equal(pkg.peerDependencies[name], '0.3.0-rc.5', name)
    }
  }
  for (const deps of [pkg.peerDependencies, pkg.devDependencies, pkg.dependencies]) {
    assert.equal(deps['@deepseek-ai/dsh-session-search'], undefined)
    for (const [name, range] of Object.entries(deps)) {
      if (name.startsWith('@deepseek-ai/dsh')) assert.equal(range, '0.3.0-rc.5', name)
    }
  }
})
