import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import red from './red.json' with { type: 'json' }

const read = file => JSON.parse(readFileSync(file, 'utf8'))
const root = resolve(import.meta.dirname, '../..')
const atn = read(join(root, 'package.json'))
const matrix = process.env.DSH03_MATRIX_DIR

test('the manifest and lock still exclude rc.5 despite the optional Sidebar peer', () => {
  const lock = read(join(root, 'package-lock.json')).packages
  for (const pkg of [atn, lock['']]) {
    assert.equal(pkg.engines.dsh, '>=0.4.0-alpha.2')
    assert.equal(pkg.peerDependencies['@deepseek-ai/cordis'], '4.2.2-alpha.4')
    assert.equal(pkg.peerDependencies['@deepseek-ai/dsh-subagent'], pkg.engines.dsh)
    assert.equal(pkg.peerDependencies['@deepseek-ai/dsh-session-search'], pkg.engines.dsh)
    assert.equal(pkg.peerDependencies['dsh-better-sidebar'], '0.36.0')
    assert.equal(pkg.peerDependenciesMeta['dsh-better-sidebar'].optional, true)
  }
  assert.equal(lock['node_modules/@deepseek-ai/dsh-subagent'].version, '0.4.0-alpha.2')
})

test('the rc.5 replay covers the actual three-argument delegation call in this checkout', () => {
  const source = readFileSync(join(root, 'src/runtime.ts'), 'utf8')
  assert.match(source, /appendDelegatedPolicyOverrides\(agentCtx, child\.session, inherited\)/)
  assert.match(source, /inherited\.execHosts\?\.host/)
  assert.deepEqual(red.delegation.threeArgumentEvents, [])
  assert.deepEqual(red.delegation.twoArgumentEvents, ['sandbox/mode', 'approval/policy', 'permission/preset'])
})

// A separate process per boot keeps resolution hooks, exact grants and shutdown handlers local.
function probe(prefix, mode) {
  const home = mkdtempSync(join(tmpdir(), 'dsh03-matrix-'))
  try {
    const env = {
      HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
      TMP: home, TEMP: home, TMPDIR: home, NODE_DISABLE_COMPILE_CACHE: '1',
      DSH_HOME: join(home, '.dsh'), DSH_AGENTS_HOME: join(home, '.agents'),
      DSH_TELEMETRY_DISABLED: '1', PATH: dirname(process.execPath),
    }
    if (process.platform === 'win32') {
      env.SystemRoot = process.env.SystemRoot
      env.PATH += ';' + join(env.SystemRoot, 'System32')
    }
    // Resolve bare ESM specifiers at the selected npm prefix, never at the checkout.
    const child = spawnSync(process.execPath, ['--input-type=module', '-', mode], {
      cwd: prefix, env, input: readFileSync(new URL('./probe.mjs', import.meta.url)),
      encoding: 'utf8', timeout: 60_000, windowsHide: true,
    })
    if (child.error) throw child.error
    assert.equal(child.status, 0, child.stderr.slice(-2000))
    const lines = child.stdout.split(/\r?\n/).filter(line => line.startsWith('MATRIX '))
    assert.equal(lines.length, 1, 'BLOCKED: expected one probe result')
    return JSON.parse(lines[0].slice(7))
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  }
}

for (const mode of ['pair', 'legacy', 'complete', 'complete-grant', 'force', 'force-grant']) {
  test('rc.5 observation — ' + mode, {
    skip: matrix ? false : 'BLOCKED: set DSH03_MATRIX_DIR to the isolated npm prefixes',
  }, () => {
    assert.equal(process.version, red.node, 'BLOCKED: use the pinned CLI Node')
    const [tree, grant] = mode.split('-')
    const prefix = resolve(matrix, tree)
    const lockPath = join(prefix, 'node_modules/.package-lock.json')
    assert.ok(existsSync(lockPath), 'BLOCKED: missing npm installation for ' + tree)
    const lock = read(lockPath).packages
    const top = name => lock['node_modules/@deepseek-ai/' + name]?.version
    const hoisted = tree === 'force' ? '0.4.0-alpha.2' : '0.3.0-rc.5'
    assert.equal(top('dsh-app-boot'), hoisted)
    assert.equal(top('dsh-subagent'), hoisted)
    assert.equal(top('dsh-session-search'), tree === 'force' ? hoisted : undefined)
    for (const [name, integrity] of Object.entries(red.integrity)) {
      const installed = lock['node_modules/' + name]
      if (tree === 'pair' && name === 'dsh-atn') assert.equal(installed, undefined)
      else assert.equal(installed?.integrity, integrity, 'BLOCKED: wrong package ' + name)
    }
    const result = probe(prefix, mode)
    console.log(mode, JSON.stringify(result))
    if (tree === 'legacy') return assert.deepEqual(result, red.legacyMissing)
    assert.deepEqual(result.boot, tree === 'pair' ? red.pair : grant ? red.temporaryGrant : red.trio)
    if (tree !== 'pair') assert.equal(result.imports.length, 10)
    if (tree === 'complete') {
      assert.deepEqual(result.threeArgumentEvents, red.delegation.threeArgumentEvents)
      assert.deepEqual(result.twoArgumentEvents, red.delegation.twoArgumentEvents)
    }
  })
}
