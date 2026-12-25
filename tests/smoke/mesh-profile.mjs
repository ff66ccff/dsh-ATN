/** Opt-in source smoke. The host must never inherit a developer profile or provider environment. */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const pin = 'e018ed8b99eca2bef24dcd5299146e4e9ab002c4'
const repo = resolve(import.meta.dirname, '../..')
const source = resolve(process.env.DSH_SOURCE || join(repo, '.artifacts/source'))
const git = (...args) => execFileSync('git', ['-C', source, ...args], { encoding: 'utf8' }).trim()

function blocked(code, reason) {
  console.error(JSON.stringify({ status: 'blocked', reason, exitCode: code }))
  process.exit(code)
}

const [major, minor, patch] = process.versions.node.split('.').map(Number)
if (!(major === 24 && (minor > 22 || minor === 22 && patch >= 3)
   || major === 26 && (minor > 13 || minor === 13 && patch >= 1) || major > 26)) {
  blocked(3, 'Engine: DSH requires ^24.22.3 || >=26.13.1, got ' + process.version)
}
if (!existsSync(join(source, '.git'))) blocked(2, 'Set DSH_SOURCE to a built DSH Git checkout')
if (git('rev-parse', 'HEAD') !== pin || git('status', '--porcelain', '--untracked-files=no')) {
  blocked(4, 'Expected clean DSH source at ' + pin)
}
for (const path of ['apps/cli/lib/profile-boot.js', 'packages/boot/app-boot/lib/index.js',
  'packages/client/connection/lib/index.js', 'apps/cli/node_modules/@deepseek-ai/cordis']) {
  if (!existsSync(join(source, path))) blocked(2, 'Missing DSH build/dependency: ' + path)
}
for (const path of ['lib/mesh/index.js', 'lib/mesh/custody/guard.js']) {
  if (!existsSync(join(repo, path))) blocked(2, 'Run npm run build first: ' + path)
}
const version = JSON.parse(readFileSync(join(source, 'apps/cli/package.json'))).version
if (version !== '0.4.0-alpha.1') blocked(4, 'Unexpected CLI version ' + version)
console.log(JSON.stringify({ host: pin, version, node: process.version, platform: process.platform }))
const temp = mkdtempSync(join(tmpdir(), 'mesh-profile-'))
try {
  const cwd = join(temp, 'workspace')
  const home = join(temp, 'home')
  for (const dir of [cwd, home]) mkdirSync(dir)
  const { PATH, SystemRoot, ComSpec, PATHEXT } = process.env
  const child = spawnSync(process.execPath, [join(import.meta.dirname, 'mesh-profile-probe.mjs')], {
    cwd, windowsHide: true, timeout: 120_000, killSignal: 'SIGKILL', encoding: 'utf8',
    env: {
      PATH, SystemRoot, ComSpec, PATHEXT, TEMP: temp, TMP: temp, TMPDIR: temp,
      HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home,
      DSH_HOME: join(home, 'dsh'), DSH_SOURCE: source, DSH_TELEMETRY_DISABLED: '1',
    },
  })
  const lines = child.stdout.split(/\r?\n/).filter(line => line.startsWith('MESH_PROFILE '))
  for (const line of lines) console.log(line)
  const ok = child.status === 0 && lines.at(-1) === 'MESH_PROFILE complete'
  if (!ok) {
    const error = child.error?.message || child.stderr || child.stdout
    console.error(error.replace(/([?&]token=)[^&\s]+/gi, '$1<redacted>').slice(-3500))
  }
  process.exitCode = ok ? 0 : 1
  console.log(JSON.stringify({ status: ok ? 'pass' : 'fail', childExit: child.status, exitCode: process.exitCode }))
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
}
