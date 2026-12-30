import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const readJson = async relative => JSON.parse(await readFile(join(root, relative), 'utf8'))
const FIXED_DSH_VERSION = '0.4.1-alpha.1'
const FIXED_SIDEBAR_VERSION = '0.37.0'

const project = await readJson('package.json')
const dshDevDependencies = Object.keys(project.devDependencies ?? {})
  .filter(name => name.startsWith('@deepseek-ai/dsh-'))

test('manifest follows the fixed latest DSH source package version', () => {
  const stale = dshDevDependencies.filter(name => project.devDependencies[name] !== FIXED_DSH_VERSION)
  assert.deepEqual(stale, [], `stale DSH pins remain at ${project.devDependencies[stale[0]] ?? 'unknown'}, expected ${FIXED_DSH_VERSION}`)
})

test('manifest follows the fixed latest Sidebar source version', () => {
  assert.equal(project.peerDependencies?.['dsh-better-sidebar'], FIXED_SIDEBAR_VERSION)
})

test('CI checks both reviewed Sidebar providers', async () => {
  const ci = await readFile(join(root, '.github/workflows/ci.yml'), 'utf8')
  assert.equal(ci.match(/dsh-better-sidebar@([\d.]+)/)?.[1], FIXED_SIDEBAR_VERSION)
  assert.match(ci, /repository: omdsh-dev\/DSH-better-sidebar\s+ref: ede7f7dc2fe9ea822af932f53b7f925e0de3c03d\b/)
})

test('CI runs both required platforms and reports the upstream probes independently', async () => {
  const ci = await readFile(join(root, '.github/workflows/ci.yml'), 'utf8')
  const job = name => ci.split(`\n  ${name}:`)[1]?.split(/\n  \S/)[0] ?? ''
  const verify = job('verify')
  assert.match(verify, /fail-fast: false/)
  assert.match(verify, /os: \[ubuntu-latest, windows-latest\]/)
  assert.match(verify, /run: npm test\s/)
  assert.doesNotMatch(verify, /continue-on-error: true/)
  const probes = job('upstream-host-probes')
  assert.match(probes, /runs-on: ubuntu-latest/)
  assert.match(probes, /continue-on-error: true/)
  assert.match(probes, /run: npm run test:host-probes/)
  assert.ok(project.scripts['test:host-probes'])
})

test('package and lockfile agree on release version and license', async () => {
  const lock = await readJson('package-lock.json')
  assert.equal(lock.version, project.version)
  assert.equal(lock.packages[''].version, project.version)
  assert.equal(project.license, 'LicenseRef-MITNC-1.1')
  assert.equal(lock.packages[''].license, project.license)
})

test('root and isolated host lockfiles select the same native DSH generation', async () => {
  assert.equal(project.engines.dsh, '0.4.0-rc.2 || >=0.4.1-alpha.1 <0.5.0')
  assert.equal(project.engines.node, '^24.22.3 || >=26.13.1')
  assert.equal(project.dependencies['@deepseek-ai/schemastery'], undefined)
  assert.equal(project.peerDependencies['@deepseek-ai/schemastery'], '3.21.0 || 3.21.1-alpha.1')
  assert.equal(project.devDependencies['@deepseek-ai/schemastery'], '3.21.1-alpha.1')
  for (const [key, range] of Object.entries(project.peerDependencies)) {
    if (key.startsWith('@deepseek-ai/dsh-')) assert.equal(range, project.engines.dsh, key)
  }
  for (const prefix of ['', 'tests/integration/mesh/']) {
    const lock = await readJson(prefix + 'package-lock.json')
    const pins = prefix ? lock.packages[''].dependencies : project.devDependencies
    assert.equal(pins['@deepseek-ai/cordis'], '4.3.1-alpha.1')
    for (const key of Object.keys(pins).filter(key => key.startsWith('@deepseek-ai/dsh-'))) {
      assert.equal(pins[key], FIXED_DSH_VERSION, key)
      assert.equal(lock.packages['node_modules/' + key].version, FIXED_DSH_VERSION, key)
    }
  }
})

test('ATN augments the exported LLM types module', async () => {
  const messages = await readFile(join(root, 'src/messages.ts'), 'utf8')
  assert.ok(messages.includes("declare module '@deepseek-ai/dsh-llm/types'"))
  assert.ok(!messages.includes("declare module '@deepseek-ai/dsh-llm'"))
})
