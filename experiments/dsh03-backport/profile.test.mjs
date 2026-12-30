import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import project from '../../package.json' with { type: 'json' }

const prefix = process.env.DSH_BACKPORT_PROFILE_DIR
test('all server exports import and both plugins activate without version exemptions', {
  skip: prefix ? false : 'BLOCKED: set DSH_BACKPORT_PROFILE_DIR to an isolated trio installation',
}, () => {
  const target = process.env.DSH_BACKPORT_TARGET
  assert.ok(target === 'rc5' || target === 'alpha', 'BLOCKED: specify rc5 or alpha')
  assert.equal(process.version, 'v24.22.3')
  assert.ok(existsSync(join(prefix, 'node_modules/dsh-atn/package.json')), 'BLOCKED: missing installed ATN tarball')
  const home = mkdtempSync(join(tmpdir(), 'atn-backport-'))
  try {
    const env = {
      HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
      TMP: home, TEMP: home, TMPDIR: home, PATH: dirname(process.execPath),
      DSH_HOME: join(home, '.dsh'), DSH_AGENTS_HOME: join(home, '.agents'),
      DSH_TELEMETRY_DISABLED: '1', NODE_DISABLE_COMPILE_CACHE: '1',
    }
    if (process.platform === 'win32') {
      env.SystemRoot = process.env.SystemRoot
      env.PATH += ';' + join(env.SystemRoot, 'System32')
    }
    const child = spawnSync(process.execPath, ['--input-type=module', '-', target, project.version], {
      cwd: resolve(prefix), env, input: readFileSync(new URL('./profile.mjs', import.meta.url)),
      encoding: 'utf8', timeout: 60_000, windowsHide: true,
    })
    if (child.error) throw child.error
    assert.equal(child.status, 0, child.stderr.slice(-1800))
    const summary = child.stdout.split(/\r?\n/).find(line => line.startsWith('BACKPORT '))
    assert.ok(summary, 'BLOCKED: profile returned no activation evidence')
    console.log(summary)
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  }
})
