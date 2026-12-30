// Executed on stdin from an isolated npm prefix by profile.test.mjs.
import assert from 'node:assert/strict'
import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Socket } from 'node:net'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

assert.equal(process.argv[1], '-')
const rc5 = process.argv[2] === 'rc5'
const home = process.env.HOME
assert.equal(process.env.DSH_HOME, join(home, '.dsh'))
const modules = join(process.cwd(), 'node_modules')
process.chdir(home)
const connect = Socket.prototype.connect
Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0]
  assert.ok(['127.0.0.1', '::1'].includes(options?.host), 'offline profile')
  return connect.apply(this, args)
}

const { runProfile, INSTALL_ANCHOR } = await import('./node_modules/@deepseek-ai/dsh/lib/profile-boot.js')
const cli = createRequire(INSTALL_ANCHOR)
const hostImport = name => import(pathToFileURL(cli.resolve('@deepseek-ai/' + name)))
const boot = await hostImport('dsh-app-boot')
const { createLaunchEnvironmentSnapshot } = await hostImport('dsh-launch-environment')
const runtime = boot.getDshRuntimeVersion()
assert.equal(runtime, rc5 ? '0.3.0-rc.5' : '0.4.0-alpha.2')
assert.equal(cli(INSTALL_ANCHOR).version, runtime)
assert.equal(cli('@deepseek-ai/dsh-subagent/package.json').version, runtime)
assert.equal(cli('@deepseek-ai/cordis/package.json').version, rc5 ? '4.2.1' : '4.2.2-alpha.4')

const profile = 'backport'
const dir = boot.resolveProfileDir(profile)
assert.ok(dir.startsWith(home + sep))
const plugins = ['dsh-better-sidebar', 'dsh-atn']
const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', ...plugins]
boot.initProfile(dir, bundles)
for (const pkg of plugins) {
  cpSync(join(modules, pkg), join(dir, 'node_modules', pkg), { recursive: true })
}
const manifest = pkg => JSON.parse(readFileSync(join(modules, pkg, 'package.json'), 'utf8'))
assert.equal(manifest('dsh-better-sidebar').version, '0.36.0')
const atn = manifest('dsh-atn')
assert.equal(boot.evaluatePluginCompatibility(atn), undefined)
assert.equal(atn.version, rc5 ? '1.0.0-rc5-backport.0' : '1.0.0-alpha.1')
const imports = []
for (const [key, entry] of Object.entries(atn.exports)) {
  if (!entry.import) continue
  const spec = 'dsh-atn' + key.slice(1)
  assert.equal(import.meta.resolve(spec), pathToFileURL(join(modules, 'dsh-atn', entry.import)).href,
    'BLOCKED: the prefix must resolve the installed tarball, not a parent package')
  await import(spec)
  imports.push(spec)
}
assert.equal(imports.length, 10)
assert.deepEqual(boot.readProfileVersionExemptions(dir), {})
const loaded = boot.loadProfile('dsh', profile, INSTALL_ANCHOR)
assert.deepEqual(loaded.skippedBundles, [])
const overlay = join(home, 'offline.patch.yml')
writeFileSync(overlay, JSON.stringify([
  'web-runtime', 'harness-dev-context', 'remote-connection', 'modules', 'client-hmr',
  'hmr', 'desktop-product-telemetry', 'product-analytics', 'session-telemetry-otel',
].map(id => ({ id, disabled: true }))))
const { ctx, shutdown } = await runProfile({
  profile, environment: createLaunchEnvironmentSnapshot([]),
  args: ['--no-open', '--host', '127.0.0.1', '--port', '0'], patchFiles: [overlay],
})
try {
  const { startedBundles } = ctx.profileContext
  assert.deepEqual(startedBundles, bundles)
  assert.ok(ctx.get('atn') && ctx.get('sessions') && ctx.get('webServer'))
  const states = {}
  for (const id of ['better-sidebar', 'atn', 'preset-atn', 'preset-cce', 'preset-vaf']) {
    const rows = [...ctx.loader.entries()].filter(row => row.options.id === id)
    assert.equal(rows.length, 1, id)
    assert.equal(rows[0].disabled, false, id)
    states[id] = rows[0].fiber?.state
    assert.equal(states[id], 2, id)
  }
  console.log('BACKPORT ' + JSON.stringify({ runtime, atn: atn.version, imports, startedBundles, states }))
} finally {
  await shutdown.shutdown(0)
}
