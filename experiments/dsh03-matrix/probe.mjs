// Fed to Node on stdin by matrix.test.mjs, with a disposable HOME and an empty launch snapshot.
import assert from 'node:assert/strict'
import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Socket } from 'node:net'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const mode = process.argv[2]
const prefix = process.cwd()
const home = process.env.HOME
assert.equal(process.argv[1], '-')
assert.equal(process.env.DSH_HOME, join(home, '.dsh'))
process.chdir(home)
const connect = Socket.prototype.connect
Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0]
  assert.ok(['127.0.0.1', '::1'].includes(options?.host), 'offline profile')
  return connect.apply(this, args)
}

const modules = join(prefix, 'node_modules')
const anchor = join(modules, '@deepseek-ai/dsh/package.json')
const cli = createRequire(anchor)
const hostImport = name => import(pathToFileURL(cli.resolve('@deepseek-ai/' + name)))
const output = data => console.log('MATRIX ' + JSON.stringify(data))
const read = path => JSON.parse(readFileSync(path, 'utf8'))
const runtime = '0.3.0-rc.5'
assert.equal(read(anchor).version, runtime)
assert.equal(cli('@deepseek-ai/cordis/package.json').version, '4.2.1')

async function missing(load) {
  try {
    await load()
  } catch (error) {
    assert.equal(error.code, 'ERR_MODULE_NOT_FOUND')
    return /Cannot find package '([^']+)'/.exec(error.message)?.[1]
  }
  assert.fail('expected a missing peer in the bare legacy tree')
}

async function delegation() {
  const { captureDelegatedPolicyOverrides, appendDelegatedPolicyOverrides } = await hostImport('dsh-subagent')
  const { WorkingDirectoryService } = await hostImport('dsh-working-directory')
  assert.equal(WorkingDirectoryService.prototype.setHost, undefined)
  const services = {
    permissionPresets: { current: () => 'auto' },
    sandboxPolicy: { overrideOf: () => 'read-only' },
    approval: {},
    execHostPolicy: { currentHost: () => ({ kind: 'local' }), allowedHosts: () => [] },
  }
  const ctx = { get: key => services[key] }
  const inherited = captureDelegatedPolicyOverrides({ ctx, session: {} })
  assert.equal(inherited.execHosts, undefined)
  const events = []
  const session = { append: type => events.push(type) }
  // First the actual c354f18 call shape, then the rc.5 control on the same in-memory sink.
  appendDelegatedPolicyOverrides(ctx, session, inherited)
  const threeArgumentEvents = events.splice(0)
  appendDelegatedPolicyOverrides(session, inherited)
  return { threeArgumentEvents, twoArgumentEvents: events }
}

async function profile() {
  const result = {}
  const plugins = ['dsh-better-sidebar']
  if (mode !== 'pair') plugins.push('dsh-atn')
  const grant = mode.endsWith('-grant')
  // --force hoists 0.4 above a nested rc.5. Use the CLI's own module graph for all host APIs.
  const { runProfile, INSTALL_ANCHOR } = await import('./node_modules/@deepseek-ai/dsh/lib/profile-boot.js')
  const boot = await hostImport('dsh-app-boot')
  const { createLaunchEnvironmentSnapshot } = await hostImport('dsh-launch-environment')
  assert.equal(boot.getDshRuntimeVersion(), runtime)
  assert.equal(boot.evaluatePluginCompatibility(read(join(modules, plugins[0], 'package.json'))), undefined)
  const name = 'matrix'
  const dir = boot.resolveProfileDir(name)
  assert.ok(dir.startsWith(home + sep))
  boot.initProfile(dir, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', ...plugins])
  for (const pkg of plugins) {
    cpSync(join(modules, pkg), join(dir, 'node_modules', pkg), { recursive: true })
  }
  if (mode !== 'pair') {
    const atn = read(join(modules, 'dsh-atn/package.json'))
    const issue = boot.evaluatePluginCompatibility(atn)
    assert.deepEqual(issue.requirements, { 'engines.dsh': '>=0.4.0-alpha.2' })
    assert.equal(issue.exempted, false)
    if (grant) await boot.setProfileVersionExemption(dir, 'dsh-atn@' + atn.version, runtime, true, true)
    result.imports = []
    for (const [key, entry] of Object.entries(atn.exports)) {
      if (!entry.import) continue
      const spec = 'dsh-atn' + key.slice(1)
      await import(spec)
      result.imports.push(spec)
    }
    if (mode.startsWith('complete')) Object.assign(result, await delegation())
  }
  const loaded = boot.loadProfile('dsh', name, INSTALL_ANCHOR)
  for (const skipped of loaded.skippedBundles) assert.match(skipped.reason, /engines\.dsh/)
  const overlay = join(home, 'offline.patch.yml')
  writeFileSync(overlay, JSON.stringify([
    'web-runtime', 'harness-dev-context', 'remote-connection', 'modules', 'client-hmr',
    'hmr', 'desktop-product-telemetry', 'product-analytics', 'session-telemetry-otel',
  ].map(id => ({ id, disabled: true }))))
  const { ctx, shutdown } = await runProfile({
    profile: name, environment: createLaunchEnvironmentSnapshot([]),
    args: ['--no-open', '--host', '127.0.0.1', '--port', '0'], patchFiles: [overlay],
  })
  try {
    const { startedBundles } = ctx.profileContext
    assert.deepEqual(startedBundles, loaded.layers.map(layer => layer.packageName))
    assert.ok(ctx.get('webServer') && ctx.get('sessions'))
    const states = {}
    for (const row of ctx.loader.entries()) {
      const { id } = row.options
      if (!['better-sidebar', 'atn', 'preset-atn', 'preset-cce', 'preset-vaf'].includes(id)) continue
      assert.ok(!row.disabled && row.fiber && !Object.hasOwn(states, id), id)
      states[id] = row.fiber.state
    }
    result.boot = { startedBundles, skipped: loaded.skippedBundles.map(s => s.packageName), states, atn: !!ctx.get('atn') }
    output(result)
  } finally {
    await shutdown.shutdown(0)
  }
}

if (mode === 'legacy') {
  output({
    appBoot: await missing(() => hostImport('dsh-app-boot')),
    atn: await missing(() => import('dsh-atn')),
  })
} else {
  await profile()
}
