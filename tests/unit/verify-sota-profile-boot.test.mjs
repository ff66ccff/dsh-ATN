import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { test } from 'node:test'
import * as verifier from '../../scripts/verify-sota-profile-boot.mjs'
import {
  assertBoot, assertPacked, assertSidebar, installPeers, isolatedEnv, withScratch,
} from '../../scripts/verify-sota-profile-boot.mjs'

test('new scratch homes exclude inherited profile, npm flags and provider settings, even on failure', async () => {
  const original = process.env.DSH_HOME
  let first
  await withScratch(async dir => {
    first = dir
    assert.ok(dir.startsWith(resolve('.scratch/profile-boot') + sep))
    const sentinel = join(dir, 'caller')
    await writeFile(sentinel, 'unchanged')
    const parent = Object.freeze({
      HOME: dir, DSH_HOME: sentinel, USERPROFILE: dir, DSH_PROFILE: 'existing',
      NODE_OPTIONS: '--trace-warnings', npm_config_force: 'true', PROVIDER: 'unused',
    })
    let failed
    await assert.rejects(withScratch(async child => {
      failed = child
      assert.notEqual(child, first)
      const env = isolatedEnv(child, parent)
      for (const key of ['DSH_HOME', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TMP', 'TEMP']) {
        assert.ok(resolve(env[key]).startsWith(child + sep), key)
      }
      for (const key of ['DSH_PROFILE', 'NODE_OPTIONS', 'npm_config_force', 'PROVIDER']) {
        assert.equal(env[key], undefined)
      }
      assert.equal(process.env.DSH_HOME, original)
      throw new Error('simulated boot failure')
    }), /simulated boot failure/)
    assert.equal(existsSync(failed), false)
    assert.equal(await readFile(sentinel, 'utf8'), 'unchanged')
  })
  assert.equal(existsSync(first), false)
  assert.equal(process.env.DSH_HOME, original)
})

test('keeping scratch is explicit', async () => {
  const kept = await withScratch(async dir => dir, true)
  assert.ok(kept.startsWith(resolve('.scratch/profile-boot') + sep))
  assert.ok(existsSync(kept))
  await rm(kept, { recursive: true })
})

test('build, pack and packaged rebuild use disposable output and a local npm log directory', async () => {
  await withScratch(async dir => {
    const cwd = await verifier.buildView(dir)
    assert.ok(cwd.startsWith(dir + sep))
    assert.ok(!existsSync(join(cwd, 'lib')))
    for (const file of ['package.json', 'tsconfig.build.json', 'src/index.ts', 'scripts/verify-packaged.mjs',
      'conformance/mesh/v3.mjs', 'cordis.patch.yml']) {
      assert.deepEqual(await readFile(join(cwd, file)), await readFile(file))
    }
    assert.ok(isolatedEnv(dir).npm_config_logs_dir.startsWith(dir + sep))
  })
})

test('tarball requires every runtime, declaration, browser entry and actual bundle patch', async () => {
  const manifest = JSON.parse(await readFile('package.json', 'utf8'))
  const keys = ['.', './mesh', './v3', './conformance/mesh/v3', './conformance/mesh/v2', './conformance/mesh', './client']
  const files = ['package.json', 'cordis.patch.yml',
    ...keys.flatMap(key => Object.values(manifest.exports[key]).map(path => path.slice(2))),
  ].map(path => ({ path }))
  const pack = { filename: 'dsh-atn-' + manifest.version + '.tgz', files }
  assertPacked(pack, manifest)
  for (const file of files) {
    assert.throws(() => assertPacked({ ...pack, files: files.filter(f => f !== file) }, manifest), /missing/)
  }
  for (const key of keys) {
    const bad = structuredClone(manifest)
    delete bad.exports[key]
    assert.throws(() => assertPacked(pack, bad), /export/)
  }
  assert.throws(() => assertPacked({ ...pack, filename: 'stale.tgz' }, manifest))
  manifest.dsh.bundle.patch = './other.yml'
  assert.throws(() => assertPacked(pack, manifest))
})

test('installed v3 barrel and all twelve distinct public conformance cases are required', () => {
  const names = ['checklist', 'accounting', 'routing', 'partition', 'transport', 'cutoffs',
    'waiting', 'writes', 'evidence', 'quarantine', 'sidebar', 'boundary']
  const api = { installMeshV3() {}, NativeMeshV3() {}, MeshV3Controls() {} }
  const suite = { meshV3Cases: names, runMeshV3Conformance() {}, checkMeshV3() {} }
  assert.deepEqual(verifier.assertV3Exports(api, suite), names)
  for (const name of Object.keys(api)) {
    assert.throws(() => verifier.assertV3Exports({ ...api, [name]: undefined }, suite))
  }
  for (const change of [{ runMeshV3Conformance: null }, { checkMeshV3: null },
    { meshV3Cases: names.slice(1) }, { meshV3Cases: [...names.slice(1), 'boundary'] }]) {
    assert.throws(() => verifier.assertV3Exports(api, { ...suite, ...change }))
  }
})

test('default preserves bundle defaults, v2 and v3 opt in separately with a fresh local SQLite target', async () => {
  await withScratch(async dir => {
    assert.deepEqual(verifier.meshOverlay('default', dir), [])
    assert.deepEqual(verifier.meshOverlay('v2', dir), [{ id: 'atn', config: { enableMeshV2: true } }])
    const database = join(dir, 'mesh-v3.sqlite')
    assert.deepEqual(verifier.meshOverlay('v3', dir), [
      { id: 'atn', config: { enableMeshV3: true, meshV3: { database } } },
    ])
    await writeFile(database, 'never reuse')
    assert.throws(() => verifier.meshOverlay('v3', dir))
    assert.throws(() => verifier.meshOverlay('unknown', dir))
  })
})

const rows = ['atn', 'preset-atn', 'cce', 'preset-cce', 'vaf', 'preset-vaf', 'better-sidebar']
const endpoints = ['dsh-atn/getSnapshot', 'dsh-atn/executeControl', 'dsh-atn/subscribe', 'dsh-atn/mesh-v2']
const modes = ['default', 'v2', 'v3']
function boot(mode) {
  const v3 = mode === 'v3'
  const v2 = mode === 'v2'
  const presets = ['atn', 'cce', 'vaf', ...(v2 ? ['mesh-v2', 'atn-mesh'] : v3 ? ['mesh-v3'] : [])]
  return {
    runtime: '0.4.1-alpha.1',
    started: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-better-sidebar', 'dsh-atn'],
    skipped: [], enabledEntries: 7, inactiveEntries: [], outsideWrites: 0, fibers: rows.map(id => ({ id, state: 2, disabled: false })),
    presets, broken: [], offered: presets.filter(id => id !== 'atn-mesh'),
    projections: v2 ? ['dsh-atn:mesh-v2'] : v3 ? ['dsh-atn:mesh-v3'] : [],
    endpoints: v2 ? endpoints : v3 ? ['meshv3/snapshot', 'meshv3/subscribe', 'meshv3/control'] : [],
    sqliteWal: v3,
    modelCalls: 0, networkAttempts: 0, remaining: [], listening: 0,
  }
}

for (const mode of modes) test(mode + ' requires active bundle rows and a clean, quiescent alpha runtime', () => {
  const good = boot(mode)
  assertBoot(good, mode)
  for (const id of rows) {
    const others = good.fibers.filter(row => row.id !== id)
    for (const fibers of [others, [...others, { id, state: 1, disabled: false }],
      [...others, { id, state: 2, disabled: true }]]) {
      assert.throws(() => assertBoot({ ...good, fibers }, mode), /fiber/)
    }
  }
  for (const change of [
    { runtime: '0.4.0' }, { skipped: ['dsh-atn'] }, { started: good.started.slice(0, 2) },
    { inactiveEntries: ['workspace'] }, { enabledEntries: 0 }, { outsideWrites: 1 }, { sqliteWal: !good.sqliteWal },
    { remaining: ['TCPServerWrap'] }, { listening: 1 }, { modelCalls: 1 }, { networkAttempts: 1 },
  ]) assert.throws(() => assertBoot({ ...good, ...change }, mode))
})

test('checks discovery, picker visibility, public projection and each Typert endpoint in all three modes', () => {
  for (const mode of modes) {
    const good = boot(mode)
    assertBoot(good, mode)
    for (const field of ['presets', 'offered', 'projections', 'endpoints']) {
      for (const value of good[field]) {
        assert.throws(() => assertBoot({ ...good, [field]: good[field].filter(v => v !== value) }, mode))
      }
      for (const other of modes.filter(m => m !== mode)) {
        assert.throws(() => assertBoot({ ...good, [field]: boot(other)[field] }, mode))
        const mixed = [...new Set([...good[field], ...boot(other)[field]])]
        if (mixed.length > good[field].length) assert.throws(() => assertBoot({ ...good, [field]: mixed }, mode))
      }
    }
    assert.throws(() => assertBoot({ ...good, broken: ['atn'] }, mode))
    assert.throws(() => assertBoot({ ...good, offered: [...good.offered, 'atn-mesh'] }, mode))
  }
})

test('Sidebar 0.37.0 accepts all five tabs without RPC or generation and releases them', () => {
  const tabIds = ['atn-network', 'cce-mesh', 'vaf-control-plane', 'dsh-atn:mesh', 'dsh-atn:mesh-v3']
  const good = { version: '0.37.0', tabIds, rpcCalls: 0, modelCalls: 0, disposed: true }
  assertSidebar(good)
  for (const change of [{ version: '0.36.0' }, { rpcCalls: 1 }, { modelCalls: 1 }, { disposed: false },
    { tabIds: [...tabIds, tabIds[0]] }, ...tabIds.map(id => ({ tabIds: tabIds.filter(tab => tab !== id) }))]) {
    assert.throws(() => assertSidebar({ ...good, ...change }))
  }
})

test('npm default resolution is tested first, legacy peers only after observed ERESOLVE', async () => {
  const calls = []
  assert.deepEqual(await installPeers(async flags => { calls.push(flags) }),
    { default: 'ok', legacyPeerDeps: false, overrides: false })
  assert.deepEqual(calls, [[]])
  calls.length = 0
  const conflict = Object.assign(new Error('conflict'), { stderr: 'npm error code ERESOLVE\n' })
  assert.deepEqual(await installPeers(async flags => {
    calls.push(flags)
    if (!flags.length) throw conflict
  }), { default: 'ERESOLVE', legacyPeerDeps: true, overrides: false })
  assert.deepEqual(calls, [[], ['--legacy-peer-deps']])
  for (const error of [new Error('EAI_AGAIN'), new Error('ETARGET')]) {
    let attempts = 0
    await assert.rejects(installPeers(async () => { attempts++; throw error }), error)
    assert.equal(attempts, 1)
  }
  await assert.rejects(installPeers(async () => { throw conflict }), conflict)
})
