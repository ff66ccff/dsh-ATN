import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { load } from 'js-yaml'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const readJson = async relative => JSON.parse(await readFile(join(root, relative), 'utf8'))
const FIXED_DSH_VERSION = '0.4.1-alpha.1'
const FIXED_SIDEBAR_VERSION = '0.37.0'

const project = await readJson('package.json')
const ci = await readFile(join(root, '.github/workflows/ci.yml'), 'utf8')
const { jobs } = load(ci)
const dshDevDependencies = Object.keys(project.devDependencies ?? {})
  .filter(name => name.startsWith('@deepseek-ai/dsh-'))

test('manifest follows the fixed latest DSH source package version', () => {
  const stale = dshDevDependencies.filter(name => project.devDependencies[name] !== FIXED_DSH_VERSION)
  assert.deepEqual(stale, [], `stale DSH pins remain at ${project.devDependencies[stale[0]] ?? 'unknown'}, expected ${FIXED_DSH_VERSION}`)
})

test('manifest follows the fixed latest Sidebar source version', () => {
  assert.equal(project.peerDependencies?.['dsh-better-sidebar'], FIXED_SIDEBAR_VERSION)
})

test('CI checks both reviewed Sidebar providers', () => {
  assert.equal(ci.match(/dsh-better-sidebar@([\d.]+)/)?.[1], FIXED_SIDEBAR_VERSION)
  assert.match(ci, /repository: omdsh-dev\/DSH-better-sidebar\s+ref: ede7f7dc2fe9ea822af932f53b7f925e0de3c03d\b/)
})

test('CI requires verification on both platforms and all Sidebar contracts', () => {
  const { verify } = jobs
  assert.equal(verify.strategy['fail-fast'], false)
  assert.deepEqual(verify.strategy.matrix.os, ['ubuntu-latest', 'windows-latest'])
  assert.ok(verify.steps.some(step => step.run === 'npm test'))
  for (const job of [verify, jobs['sidebar-contract']]) {
    assert.equal(job['continue-on-error'], undefined)
    for (const step of job.steps) assert.equal(step['continue-on-error'], undefined)
  }
})

test('CI requires the tarball upload from the hidden artifacts directory', () => {
  const upload = jobs.verify.steps.find(step => step.uses === 'actions/upload-artifact@v4')
  assert.equal(upload.with.path, '.artifacts/*.tgz')
  assert.equal(upload.with['include-hidden-files'], true)
  assert.equal(upload.with['if-no-files-found'], 'error')
})

test('CI tolerates only the live upstream probe step and reports its raw outcome', () => {
  const job = jobs['upstream-host-probes']
  assert.equal(job['runs-on'], 'ubuntu-latest')
  assert.equal(job['continue-on-error'], undefined)
  const probes = job.steps.find(step => step.id === 'probes')
  assert.equal(probes.if, undefined)
  assert.equal(probes.run, 'npm run test:host-probes')
  assert.deepEqual(job.steps.filter(step => step['continue-on-error'] === true), [probes])
  assert.ok(project.scripts['test:host-probes'])
  const report = job.steps.find(step => step.name === 'Report live host result')
  assert.equal(report.if, 'always()')
  assert.match(report.run, /\$\{\{ steps\.probes\.outcome \}\}.*>> "\$GITHUB_STEP_SUMMARY"/)
  assert.match(report.run, /steps\.probes\.outcome != 'success'/)
  assert.match(report.run, /::(?:notice|warning)::.*#17017.*\$\{\{ steps\.probes\.outcome \}\}/)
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
