/**
 * Build the current checkout, install a freshly packed tarball into a clean
 * project and run the shipped CCE conformance suite through its published entry
 * point, then assert the VAF published entries and their exported members.
 *
 * This proves the artifact itself works, not just the repository checkout.
 * Requires registry access for the tarball's own dependencies.
 */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const CCE_CONTRACT_COUNT = 13
const CCE_CONTRACTS = [
  'journal.hash-chain',
  'journal.replay-determinism',
  'journal.idempotency',
  'journal.restore-fail-closed',
  'journal.restore-continues',
  'events.cursor',
  'policy.capability',
  'policy.revocation',
  'market.dependency',
  'market.holder',
  'budget.conservative',
  'mission.derivation',
  'refusal.atomicity',
]
const REQUIRED_VAF_FILES = [
  'lib/vaf/index.js',
  'lib/vaf/index.d.ts',
  'lib/vaf/tools.js',
  'lib/vaf/tools.d.ts',
]
const REQUIRED_VAF_MEMBERS = [
  'default', 'vafTools', 'VafService', 'VafRuntime', 'VafDshAdapter',
  'InMemoryJournal', 'FileJournal', 'createJournal',
  'FileArtifactStore', 'createArtifactStore', 'hashArtifactBytes',
  'BudgetStore', 'HARD_CAP_USD', 'WARNING_USD', 'budgetKey',
  'StaticPriceBook', 'priceUsage', 'resolveUsageCost', 'estimateUsageCost',
  'Market', 'Actor', 'Supervisor', 'Mailbox', 'Evidence', 'provenanceClosure',
  'compileContext', 'estimateTokens', 'Policy', 'evaluatePolicy', 'evaluateCommand',
  'POLICY_VERSION', 'VafError', 'artifactHash', 'commandId', 'contractId', 'eventId',
  'missionId', 'principalId', 'commandSchema', 'eventSchema', 'snapshotSchema',
  'emptySnapshot', 'joinLabels', 'canFlow',
]
const REQUIRED_VAF_TOOL_MEMBERS = ['name', 'inject', 'registerVafTools', 'apply']
const REQUIRED_VAF_NAMESPACE_MEMBERS = ['name', 'inject', 'registerVafTools', 'apply']

const ADAPTER = `import { InMemoryJournal, InMemoryEvidenceStore, CceRuntime,
  artifactHash, commandId, contractId, missionId, principalId } from '__PACKAGE_NAME__/cce'

export default async function () {
  return {
    ids: { principalId, missionId, contractId, commandId, artifactHash },
    errorCode: (error) => error && error.code,
    restore(events) {
      const journal = new InMemoryJournal(events)
      return { journal, runtime: new CceRuntime(journal, new InMemoryEvidenceStore(), { now: () => 100 }) }
    },
    async open() {
      const journal = new InMemoryJournal()
      return { journal, runtime: new CceRuntime(journal, new InMemoryEvidenceStore(), { now: () => 100 }) }
    },
  }
}
`

function vafAdapter() {
  return `const vaf = await import('__PACKAGE_NAME__/vaf')
const tools = await import('__PACKAGE_NAME__/vaf/tools')
console.log(JSON.stringify({
  members: Object.keys(vaf).sort(),
  toolMembers: Object.keys(tools).sort(),
  namespaceMembers: Object.keys(vaf.vafTools ?? {}).sort(),
  defaultType: typeof vaf.default,
}))
`
}

function parsePackOutput(stdout) {
  let parsed
  try {
    parsed = JSON.parse(stdout)
  } catch (error) {
    throw new Error(`npm pack did not return JSON: ${error.message}`)
  }
  assert.ok(Array.isArray(parsed) && parsed.length === 1, 'npm pack must return exactly one tarball')
  assert.ok(parsed[0] && typeof parsed[0].filename === 'string' && Array.isArray(parsed[0].files), 'npm pack returned an invalid tarball description')
  return parsed[0]
}

function parseJsonObject(stdout, label) {
  const start = stdout.indexOf('{')
  assert.notEqual(start, -1, `${label} did not return JSON`)
  return JSON.parse(stdout.slice(start))
}

function assertTarballMembers(packed, manifest) {
  assert.equal(packed.filename, `${manifest.name}-${manifest.version}.tgz`, 'npm pack returned an unexpected tarball')
  const paths = new Set(packed.files.map(file => file && file.path))
  const missing = REQUIRED_VAF_FILES.filter(path => !paths.has(path))
  assert.deepEqual(missing, [], `packed tarball is missing required VAF members: ${missing.join(', ')}`)
}

function assertCceResult(result) {
  assert.equal(result.contracts, CCE_CONTRACT_COUNT, 'packaged CCE suite must run all 13 contracts')
  assert.equal(result.passedContracts, CCE_CONTRACT_COUNT, 'packaged CCE suite must pass all 13 contracts')
  assert.equal(result.failed, 0, `packaged CCE conformance failed: ${JSON.stringify(result.failures)}`)
  assert.ok(Array.isArray(result.results), 'packaged CCE suite must return per-contract results')
  assert.deepEqual(result.results.map(row => row.contract), CCE_CONTRACTS, 'packaged CCE contract list changed')
  assert.ok(result.results.every(row => row.passed === true), 'packaged CCE suite reported a failed contract')
}

function assertVafResult(result) {
  assert.equal(result.defaultType, 'function', 'packaged VAF entry must export the plugin default')
  for (const [label, actual, required] of [
    ['entry', result.members, REQUIRED_VAF_MEMBERS],
    ['tools entry', result.toolMembers, REQUIRED_VAF_TOOL_MEMBERS],
    ['tools namespace', result.namespaceMembers, REQUIRED_VAF_NAMESPACE_MEMBERS],
  ]) {
    assert.ok(Array.isArray(actual), `packaged VAF ${label} did not return members`)
    const missing = required.filter(name => !actual.includes(name))
    assert.deepEqual(missing, [], `packaged VAF ${label} is missing members: ${missing.join(', ')}`)
  }
}

function resolveNpmInvocation({ platform = process.platform, execPath = process.execPath, npmExecpath = process.env.npm_execpath } = {}) {
  if (platform !== 'win32') return { command: 'npm', prefix: [], shell: false }
  const npmCli = npmExecpath || join(dirname(execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  return { command: execPath, prefix: [npmCli], shell: false }
}

// Kept injectable so the packaging policy can be tested without a build or network.
async function verifyPackaged({ root = resolve('.'), runCommand = run } = {}) {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const npm = resolveNpmInvocation()
  const runNpm = (args, options = {}) => runCommand(npm.command, [...npm.prefix, ...args], { ...options, shell: npm.shell })
  try {
    await runNpm(['run', 'build'], { cwd: root, maxBuffer: 10 * 1024 * 1024 })
  } catch (error) {
    const detail = error.stderr || error.stdout || error.message
    throw new Error(`Current build failed; refusing to pack stale lib: ${detail}`, { cause: error })
  }
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-atn-packaged-'))
  const packDirectory = join(workspace, 'pack')
  const home = join(workspace, 'home')
  try {
    await mkdir(packDirectory, { recursive: true })
    await mkdir(home, { recursive: true })
    await writeFile(join(home, 'package.json'), JSON.stringify({ name: 'atn-packaged-check', private: true, type: 'module' }, null, 2))

    const { stdout: packStdout } = await runNpm(['pack', '--ignore-scripts', '--json', '--pack-destination', packDirectory], {
      cwd: root,
      maxBuffer: 10 * 1024 * 1024,
    })
    const packed = parsePackOutput(packStdout)
    assertTarballMembers(packed, manifest)
    const tarball = join(packDirectory, packed.filename)

    await runNpm(['install', tarball, '--ignore-scripts', '--force', '--no-audit', '--no-fund'], { cwd: home })
    await writeFile(join(home, 'adapter.mjs'), ADAPTER.replaceAll('__PACKAGE_NAME__', manifest.name))
    const cli = join(home, 'node_modules', manifest.name, 'conformance', 'cce', 'cli.mjs')
    const { stdout: cceStdout } = await runCommand(process.execPath, [cli, 'adapter.mjs'], { cwd: home, maxBuffer: 10 * 1024 * 1024 })
    const cce = parseJsonObject(cceStdout, 'packaged CCE conformance')
    assertCceResult(cce)

    await writeFile(join(home, 'vaf-adapter.mjs'), vafAdapter().replaceAll('__PACKAGE_NAME__', manifest.name))
    const vafCli = join(home, 'vaf-adapter.mjs')
    const { stdout: vafStdout } = await runCommand(process.execPath, [vafCli], { cwd: home, maxBuffer: 10 * 1024 * 1024 })
    const vaf = parseJsonObject(vafStdout, 'packaged VAF entry check')
    assertVafResult(vaf)

    return {
      tarball: packed.filename,
      packedFrom: root,
      contracts: cce.contracts,
      passedContracts: cce.passedContracts,
      entry: `${manifest.name}/cce`,
      suite: `${manifest.name}/conformance/cce`,
      vafEntry: `${manifest.name}/vaf`,
      vafMembers: vaf.members.length,
      vafToolsEntry: `${manifest.name}/vaf/tools`,
      vafToolMembers: vaf.toolMembers.length,
    }
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
}

async function selfTest() {
  const { test } = await import('node:test')
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const tarballName = `${manifest.name}-${manifest.version}.tgz`
  const fullPack = {
    filename: tarballName,
    files: REQUIRED_VAF_FILES.map(path => ({ path })),
  }
  const passingCce = {
    contracts: CCE_CONTRACT_COUNT,
    passedContracts: CCE_CONTRACT_COUNT,
    failed: 0,
    failures: [],
    results: CCE_CONTRACTS.map(contract => ({ contract, passed: true })),
  }
  const passingVaf = {
    members: REQUIRED_VAF_MEMBERS,
    toolMembers: REQUIRED_VAF_TOOL_MEMBERS,
    namespaceMembers: REQUIRED_VAF_NAMESPACE_MEMBERS,
    defaultType: 'function',
  }

  async function fixtureRoot() {
    const root = await mkdtemp(join(tmpdir(), 'dsh-atn-packaging-test-'))
    await mkdir(join(root, '.artifacts'), { recursive: true })
    await writeFile(join(root, 'package.json'), JSON.stringify(manifest, null, 2))
    await writeFile(join(root, '.artifacts', tarballName), 'stale CCE-only tarball')
    return root
  }

  function npmArgs(call) {
    if (call.command === 'npm') return call.args
    if (call.command === process.execPath && call.args[0].endsWith('npm-cli.js')) return call.args.slice(1)
    return []
  }

  function fakeRunner({ pack = fullPack, cce = passingCce, vaf = passingVaf, calls = [], buildError } = {}) {
    return async (command, args, options) => {
      const call = { command, args, options }
      calls.push(call)
      const npm = npmArgs(call)
      if (npm[0] === 'run' && npm[1] === 'build') {
        if (buildError) throw buildError
        return { stdout: 'build ok', stderr: '' }
      }
      if (npm[0] === 'pack') {
        const destination = npm[npm.indexOf('--pack-destination') + 1]
        await writeFile(join(destination, pack.filename), 'fresh tarball')
        return { stdout: JSON.stringify([pack]) }
      }
      if (npm[0] === 'install') return { stdout: '' }
      if (command === process.execPath && args[0].endsWith('vaf-adapter.mjs')) {
        return { stdout: JSON.stringify(vaf) }
      }
      if (command === process.execPath && args[0].endsWith('cli.mjs')) {
        return { stdout: JSON.stringify(cce) }
      }
      throw new Error(`Unexpected command: ${command} ${args.join(' ')}`)
    }
  }

  test('uses a shell-free Node npm CLI invocation on Windows', () => {
    const execPath = join(tmpdir(), 'Program Files', 'nodejs', 'node.exe')
    const invocation = resolveNpmInvocation({ platform: 'win32', execPath, npmExecpath: null })
    assert.equal(invocation.command, execPath)
    assert.equal(invocation.shell, false)
    assert.deepEqual(invocation.prefix, [join(dirname(execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')])
    const npmExecpath = join(tmpdir(), 'custom npm', 'npm-cli.js')
    assert.deepEqual(resolveNpmInvocation({ platform: 'win32', execPath, npmExecpath }).prefix, [npmExecpath])
  })

  test('builds the current checkout before packing its fresh tarball', async () => {
    const root = await fixtureRoot()
    const calls = []
    try {
      await verifyPackaged({ root, runCommand: fakeRunner({ calls }) })
      const buildCall = calls.find(call => {
        const args = npmArgs(call)
        return args[0] === 'run' && args[1] === 'build'
      })
      const packCall = calls.find(call => npmArgs(call)[0] === 'pack')
      assert.ok(buildCall, 'verify:packaged must build the current checkout')
      assert.ok(packCall, 'verify:packaged must pack the current checkout')
      assert.equal(buildCall.options.cwd, root, 'the build must use the current checkout')
      assert.ok(calls.indexOf(buildCall) < calls.indexOf(packCall), 'the build must finish before packing')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('fails without packing when the current build fails', async () => {
    const root = await fixtureRoot()
    const calls = []
    const buildError = Object.assign(new Error('simulated build failure'), { code: 1, stderr: 'tsc failed' })
    try {
      await assert.rejects(
        verifyPackaged({ root, runCommand: fakeRunner({ calls, buildError }) }),
        /build/i,
      )
      assert.equal(calls.some(call => npmArgs(call)[0] === 'pack'), false, 'a failed build must prevent packing stale lib')
      assert.equal(calls.some(call => npmArgs(call)[0] === 'install'), false, 'a failed build must prevent installing stale lib')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('packs the current checkout and installs the fresh tarball, not a stale artifact', async () => {
    const root = await fixtureRoot()
    const calls = []
    try {
      await verifyPackaged({ root, runCommand: fakeRunner({ calls }) })
      const packCalls = calls.filter(call => npmArgs(call)[0] === 'pack')
      assert.equal(packCalls.length, 1, 'verify:packaged must run npm pack')
      assert.equal(packCalls[0].options.cwd, root, 'npm pack must use the current checkout')
      assert.ok(npmArgs(packCalls[0]).includes('--ignore-scripts'), 'packing must not trigger a build')
      const install = calls.find(call => npmArgs(call)[0] === 'install')
      assert.ok(install, 'the fresh tarball must be installed')
      assert.notEqual(npmArgs(install)[1], join(root, '.artifacts', tarballName), 'a pre-existing tarball must not be trusted')
      assert.equal(npmArgs(install)[1].endsWith(tarballName), true, 'the packed tarball must be installed')
      assert.ok(calls.filter(call => npmArgs(call).length > 0).every(call => call.options.shell === false), 'npm must run without a shell')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('rejects a CCE-only tarball before installing it', async () => {
    const root = await fixtureRoot()
    const calls = []
    try {
      await assert.rejects(
        verifyPackaged({ root, runCommand: fakeRunner({ pack: { filename: tarballName, files: [{ path: 'lib/cce/index.js' }] }, calls }) }),
        /VAF/,
      )
      assert.equal(calls.some(call => npmArgs(call)[0] === 'install'), false)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('rejects an installed VAF entry with missing public members', async () => {
    const root = await fixtureRoot()
    try {
      await assert.rejects(
        verifyPackaged({ root, runCommand: fakeRunner({ vaf: { ...passingVaf, members: ['VafRuntime'] } }) }),
        /VAF/,
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('rejects a CCE suite that no longer runs all 13 contracts', async () => {
    const root = await fixtureRoot()
    try {
      await assert.rejects(
        verifyPackaged({ root, runCommand: fakeRunner({ cce: { ...passingCce, contracts: 12, passedContracts: 12, results: passingCce.results.slice(0, 12) } }) }),
        /CCE/,
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
}

if (process.argv.includes('--self-test')) {
  await selfTest()
} else if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = await verifyPackaged()
  console.log(JSON.stringify(result, null, 2))
}
