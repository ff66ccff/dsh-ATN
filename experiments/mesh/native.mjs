/** Offline only. A successful profile probe still exits 1 (benchmark blocked). */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import plan from './plan.v2.example.json' with { type: 'json' }

const pin = 'e018ed8b99eca2bef24dcd5299146e4e9ab002c4'
const report = { status: 'blocked', mode: 'native-profile/fake-responses', issuedRequests: 0, benchmarkRuns: 0 }
const fail = reason => ({ ...report, reason })

function run() {
  if (process.argv.length !== 3 || process.argv[2] !== '--offline') return fail('offline-only')
  if (!process.env.DSH_SOURCE) return fail('missing-source')
  const source = resolve(process.env.DSH_SOURCE)
  const [major, minor, patch] = process.versions.node.split('.').map(Number)
  if (!(major === 24 && (minor > 22 || minor === 22 && patch >= 3)
    || major === 26 && (minor > 13 || minor === 13 && patch >= 1) || major > 26)) return fail('node-version')
  if (!existsSync(join(source, '.git'))) return fail('missing-source')
  const git = (...args) => execFileSync('git', ['--no-optional-locks', '-C', source, ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim()
  if (git('rev-parse', 'HEAD') !== pin || git('status', '--porcelain', '--untracked-files=no')) {
    return fail('source-mismatch')
  }
  if (!existsSync(join(source, 'apps/cli/lib/profile-boot.js'))) return fail('missing-build')

  const temp = mkdtempSync(join(tmpdir(), 'native-profile-'))
  try {
    const cwd = join(temp, 'workspace')
    const home = join(temp, 'home')
    mkdirSync(cwd)
    mkdirSync(home)
    const { PATH, SystemRoot, ComSpec, PATHEXT } = process.env
    // Omit developer config, provider credentials, proxies, NODE_OPTIONS and DSH overrides.
    const child = spawnSync(process.execPath, [join(import.meta.dirname, 'native-profile.mjs')], {
      cwd, windowsHide: true, timeout: 90_000, killSignal: 'SIGKILL', stdio: 'ignore',
      env: {
        PATH, SystemRoot, ComSpec, PATHEXT, TEMP: temp, TMP: temp, TMPDIR: temp,
        HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home,
        DSH_HOME: join(home, 'dsh'), DSH_SOURCE: source, DSH_TELEMETRY_DISABLED: '1',
        DSH_PERMISSION_MODE: 'read-only',
      },
    })
    const result = join(temp, 'probe.json')
    if (!existsSync(result)) return fail('profile-unavailable')
    const data = JSON.parse(readFileSync(result, 'utf8'))
    if (child.status !== 0 || !data.arms) return fail(data.reason ?? 'profile-failed')
    return {
      ...report, pin, dshVersion: data.dshVersion, limits: plan.limits, arms: data.arms,
      blockers: ['host-atomicity', 'live-provider-unverified', 'no-child-dispatch', 'tree-budget-unverified'],
    }
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
  }
}

let result
try { result = run() } catch { result = fail('probe-unavailable') }
console.log(JSON.stringify(result))
process.exitCode = result.reason ? 2 : 1
