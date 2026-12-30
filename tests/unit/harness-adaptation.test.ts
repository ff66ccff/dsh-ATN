/** Minimum host compatibility and reproducible 0.4.1-alpha.1 development baseline. */
import { strict as assert } from 'node:assert'
import test from 'node:test'
import { readFileSync } from 'node:fs'

const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))

test('HARNESS-01: host peers accept the verified 0.4 line while development pins the tested baseline', () => {
  for (const [name, version] of Object.entries(manifest.peerDependencies)) {
    if (name.startsWith('@deepseek-ai/dsh-')) assert.equal(version, '0.4.0-rc.2 || >=0.4.1-alpha.1 <0.5.0', name)
  }
  for (const section of [manifest.devDependencies, manifest.overrides['dsh-opencode-go']]) {
    for (const [name, version] of Object.entries(section)) {
      if (!name.startsWith('@deepseek-ai/dsh-')) continue
      const resolved = version === '$' + name ? manifest.devDependencies[name] : version
      assert.equal(resolved, '0.4.1-alpha.1', name)
    }
  }
  assert.equal(manifest.engines.node, '^24.22.3 || >=26.13.1')
  assert.equal(manifest.engines.dsh, '0.4.0-rc.2 || >=0.4.1-alpha.1 <0.5.0')
  assert.equal(manifest.peerDependencies['@deepseek-ai/cordis'], '4.3.0 || 4.3.1-alpha.1')
  assert.equal(manifest.dependencies['@deepseek-ai/schemastery'], undefined)
  assert.equal(manifest.peerDependencies['@deepseek-ai/schemastery'], '3.21.0 || 3.21.1-alpha.1')
  assert.equal(manifest.devDependencies['@deepseek-ai/schemastery'], '3.21.1-alpha.1')
  assert.equal(manifest.devDependencies['@deepseek-ai/cordis-plugin-include'], '1.3.1-alpha.1')
  assert.equal(manifest.devDependencies['@deepseek-ai/cordis-plugin-loader'], '1.3.1-alpha.1')
  assert.equal(manifest.peerDependencies['@deepseek-ai/dsh-util-values'], '0.4.0-rc.2 || >=0.4.1-alpha.1 <0.5.0')
  assert.equal(manifest.devDependencies['@deepseek-ai/dsh-util-values'], '0.4.1-alpha.1')
  for (const file of ['package.json', 'package-lock.json']) {
    assert.doesNotMatch(readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8'),
      /0\.2\.1-(?:alpha\.|rc\.[12]\b)|4\.0\.5-alpha\.|3\.18\.5-alpha\.|1\.0\.(6|10)-alpha\./)
  }
})

test('HARNESS-02: removed invariants and unresolved cwd templates are absent', () => {
  assert.equal(manifest.devDependencies['@deepseek-ai/dsh-invariants'], undefined)
  assert.doesNotMatch(readFileSync(new URL('../../cordis.patch.yml', import.meta.url), 'utf8'), /\{\{cwd\}\}/)
})
