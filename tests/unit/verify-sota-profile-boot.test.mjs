import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { test } from 'node:test'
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

test('tarball requires every runtime, declaration, browser entry and actual bundle patch', async () => {
  const manifest = JSON.parse(await readFile('package.json', 'utf8'))
  const keys = ['.', './mesh', './conformance/mesh/v2', './conformance/mesh', './client']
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

const rows = ['atn', 'preset-atn', 'cce', 'preset-cce', 'vaf', 'preset-vaf', 'better-sidebar']
const endpoints = ['dsh-atn/getSnapshot', 'dsh-atn/executeControl', 'dsh-atn/subscribe', 'dsh-atn/mesh-v2']
function boot(enabled) {
  const presets = ['atn', 'cce', 'vaf', ...(enabled ? ['mesh-v2', 'atn-mesh'] : [])]
  return {
    runtime: '0.4.1-alpha.1',
    started: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-better-sidebar', 'dsh-atn'],
    skipped: [], enabledEntries: 7, inactiveEntries: [], outsideWrites: 0, fibers: rows.map(id => ({ id, state: 2, disabled: false })),
    presets, broken: [], offered: presets.filter(id => id !== 'atn-mesh'),
    projections: enabled ? ['dsh-atn:mesh-v2'] : [], endpoints: enabled ? endpoints : [],
    modelCalls: 0, networkAttempts: 0, remaining: [], listening: 0,
  }
}

test('requires real active, enabled bundle rows and a clean, quiescent alpha runtime', () => {
  const good = boot(true)
  assertBoot(good, true)
  for (const id of rows) {
    const others = good.fibers.filter(row => row.id !== id)
    for (const fibers of [others, [...others, { id, state: 1, disabled: false }],
      [...others, { id, state: 2, disabled: true }]]) {
      assert.throws(() => assertBoot({ ...good, fibers }, true), /fiber/)
    }
  }
  for (const change of [
    { runtime: '0.4.0' }, { skipped: ['dsh-atn'] }, { started: good.started.slice(0, 2) },
    { inactiveEntries: ['workspace'] }, { enabledEntries: 0 }, { outsideWrites: 1 },
    { remaining: ['TCPServerWrap'] }, { listening: 1 }, { modelCalls: 1 }, { networkAttempts: 1 },
  ]) assert.throws(() => assertBoot({ ...good, ...change }, true))
})

test('checks native discovery, picker visibility, opt-in projection and all Typert endpoints both ways', () => {
  for (const enabled of [false, true]) {
    const good = boot(enabled)
    assertBoot(good, enabled)
    for (const field of ['presets', 'offered', 'projections', 'endpoints']) {
      for (const value of good[field]) {
        assert.throws(() => assertBoot({ ...good, [field]: good[field].filter(v => v !== value) }, enabled))
      }
      assert.throws(() => assertBoot({ ...good, [field]: boot(!enabled)[field] }, enabled))
    }
    assert.throws(() => assertBoot({ ...good, broken: ['atn'] }, enabled))
    assert.throws(() => assertBoot({ ...good, offered: [...good.offered, 'atn-mesh'] }, enabled))
  }
})

test('Sidebar 0.37.0 must actually accept all four tabs without RPC or generation and release them', () => {
  const tabIds = ['atn-network', 'cce-mesh', 'vaf-control-plane', 'dsh-atn:mesh']
  const good = { version: '0.37.0', tabIds, rpcCalls: 0, modelCalls: 0, disposed: true }
  assertSidebar(good)
  for (const change of [{ version: '0.36.0' }, { rpcCalls: 1 }, { modelCalls: 1 }, { disposed: false },
    ...tabIds.map(id => ({ tabIds: tabIds.filter(tab => tab !== id) }))]) {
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
