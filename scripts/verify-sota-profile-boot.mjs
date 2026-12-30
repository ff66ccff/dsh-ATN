/**
 * Run from the checkout with SIDEBAR_PACKAGE_DIR pointing at the reviewed checkout.
 * --offline also forbids npm downloads (requires a warm cache). Profile workers
 * always run offline. --keep-scratch retains the isolated installation for inspection.
 */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import dgram from 'node:dgram'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { Server, Socket } from 'node:net'
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const dsh = '0.4.1-alpha.1'
const sidebar = '0.37.0'
const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-better-sidebar', 'dsh-atn']
const rows = ['atn', 'preset-atn', 'cce', 'preset-cce', 'vaf', 'preset-vaf', 'better-sidebar']
const legacy = ['atn', 'cce', 'vaf']
const presets = [...legacy, 'mesh-v2', 'atn-mesh']
const projection = 'dsh-atn:mesh-v2'
const endpoints = ['dsh-atn/getSnapshot', 'dsh-atn/executeControl', 'dsh-atn/subscribe', 'dsh-atn/mesh-v2']
const entries = ['.', './mesh', './conformance/mesh/v2', './conformance/mesh', './client']
const readJson = async path => JSON.parse(await readFile(path, 'utf8'))
const sha256 = async path => createHash('sha256').update(await readFile(path)).digest('hex')

export async function withScratch(task, keep = false) {
  const parent = resolve('.scratch/profile-boot')
  await mkdir(parent, { recursive: true })
  const dir = await mkdtemp(join(parent, 'run-'))
  try {
    return await task(dir)
  } finally {
    if (!keep) await rm(dir, { force: true, recursive: true, maxRetries: 5 })
  }
}

export function isolatedEnv(dir, parent = process.env) {
  const env = {}
  for (const key of ['PATH', 'SystemRoot', 'ComSpec', 'PATHEXT', 'WINDIR', 'LANG']) {
    if (parent[key]) env[key] = parent[key]
  }
  const home = join(dir, 'home')
  return {
    ...env, HOME: home, USERPROFILE: home, DSH_HOME: join(home, 'dsh'),
    APPDATA: join(home, 'roaming'), LOCALAPPDATA: join(home, 'local'),
    TMPDIR: home, TEMP: home, TMP: home, DSH_TELEMETRY_DISABLED: '1',
  }
}

export function assertPacked(pack, manifest) {
  assert.equal(manifest.name, 'dsh-atn')
  assert.equal(pack.filename, 'dsh-atn-' + manifest.version + '.tgz')
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  const paths = new Set(pack.files.map(file => file.path))
  for (const path of ['package.json', 'cordis.patch.yml']) assert.ok(paths.has(path), 'missing ' + path)
  for (const key of entries) {
    for (const field of key === './client' ? ['default'] : ['import', 'types']) {
      const path = manifest.exports?.[key]?.[field]
      assert.ok(path?.startsWith('./'), 'missing export ' + key + ' ' + field)
      assert.ok(paths.has(path.slice(2)), 'missing ' + path)
    }
  }
}

export function assertBoot(result, enabled) {
  assert.equal(result.runtime, dsh)
  assert.deepEqual(result.started, bundles)
  assert.deepEqual(result.skipped, [])
  assert.ok(result.enabledEntries >= rows.length)
  assert.deepEqual(result.inactiveEntries, [])
  assert.equal(result.outsideWrites, 0)
  assert.equal(result.fibers.length, rows.length, 'bundle fiber count')
  for (const id of rows) {
    const row = result.fibers.find(row => row.id === id)
    assert.ok(row?.state === 2 && row.disabled === false, 'inactive fiber ' + id)
  }
  assert.deepEqual(result.broken, [])
  assert.deepEqual(result.presets, enabled ? presets : legacy)
  assert.deepEqual(result.offered, enabled ? [...legacy, 'mesh-v2'] : legacy)
  assert.deepEqual(result.projections, enabled ? [projection] : [])
  assert.deepEqual(result.endpoints, enabled ? endpoints : [])
  assert.equal(result.modelCalls, 0)
  assert.equal(result.networkAttempts, 0)
  assert.equal(result.listening, 0)
  assert.deepEqual(result.remaining, [])
}

export function assertSidebar(result) {
  assert.equal(result.version, sidebar)
  assert.deepEqual([...result.tabIds].sort(), ['atn-network', 'cce-mesh', 'dsh-atn:mesh', 'vaf-control-plane'])
  assert.equal(result.rpcCalls, 0)
  assert.equal(result.modelCalls, 0)
  assert.equal(result.disposed, true)
}

export async function installPeers(install) {
  try {
    await install([])
    return { default: 'ok', legacyPeerDeps: false, overrides: false }
  } catch (error) {
    if (!/^npm (?:error|ERR!) code ERESOLVE\b/m.test(error.stderr)) throw error
    await install(['--legacy-peer-deps'])
    return { default: 'ERESOLVE', legacyPeerDeps: true, overrides: false }
  }
}

// The worker is copied beside the fresh node_modules. Nothing from DSH or the
// consumer is imported until the network and model traps are in place.
async function guardOffline() {
  const counters = { networkAttempts: 0, modelCalls: 0 }
  function blocked() {
    counters.networkAttempts++
    throw new Error('offline: outbound network')
  }
  Socket.prototype.connect = globalThis.fetch = dgram.createSocket = blocked
  const servers = []
  const listen = Server.prototype.listen
  Server.prototype.listen = function (port, host, ...args) {
    if (port !== 0 || host !== '127.0.0.1') return blocked()
    servers.push(this)
    return listen.call(this, port, host, ...args)
  }
  syncBuiltinESMExports()
  const { LlmRuntime } = await import('@deepseek-ai/dsh-llm')
  for (const name of ['prepareCall', 'stream']) {
    assert.equal(typeof LlmRuntime.prototype[name], 'function')
    LlmRuntime.prototype[name] = () => {
      counters.modelCalls++
      throw new Error('offline: model call')
    }
  }
  return { servers, counters, LlmRuntime }
}

async function readRuntime(ctx, profile, LlmRuntime) {
  assert.equal(ctx.profileContext.home, process.env.DSH_HOME)
  assert.equal(ctx.profileContext.dir, profile.dir)
  assert.ok(ctx.llm instanceof LlmRuntime)
  assert.ok(ctx.get('atn') && ctx.get('sessions'))
  const all = [...ctx.loader.entries()]
  const enabled = all.filter(entry => !entry.disabled)
  const inactiveEntries = enabled.filter(entry => entry.fiber?.state !== 2).map(entry => entry.options.id)
  const fibers = all.filter(entry => rows.includes(entry.options.id))
    .map(entry => ({ id: entry.options.id, state: entry.fiber?.state, disabled: entry.disabled }))
  const roster = await ctx.agentPresets.list()
  const picker = await ctx.agentPresets.remoteExportList()
  const found = presets.filter(id => roster.some(row => row.id === id))
  const broken = []
  for (const id of found) {
    const preset = await ctx.agentPresets.resolve(id)
    if (preset.id !== id || preset.broken || !ctx.agentPresets.inspectCompositions().some(row => row.id === id)) {
      broken.push(id)
    }
  }
  const session = await ctx.sessionData.create('profile-boot-check', { cwd: process.cwd() })
  let projections
  try {
    const snapshot = ctx.sessionProjections.getProjections(session.readonlyView(), [projection])
    if (snapshot.failure) throw new Error('projection failed')
    projections = Object.keys(snapshot.values)
    if (projections.length) {
      assert.equal(snapshot.meta[projection].registered, true)
      assert.equal(snapshot.values[projection], null)
      assert.equal(ctx.sessionProjections.summaryKeys().has(projection), false)
    }
  } finally { await session.close() }
  // These package decorators use the Gateway's live SRC dispatch, which
  // is also valid when typert.local has no generated descriptor.
  const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const mounted = []
  try {
    for (const key of endpoints) {
      const [namespace, method] = key.split('/')
      const args = { sessionId: 'no-such-session' }
      if (method === 'executeControl') args.action = { type: 'stopAll' }
      if (method === 'mesh-v2') args.method = 'getSnapshot'
      const request = { namespace, method, peer, args }
      try {
        if (method === 'subscribe') {
          const stream = await ctx.typertGateway.stream(request)
          for await (const _ of stream) assert.fail('unexpected disclosure')
        } else assert.equal(await ctx.typertGateway.invoke(request), null)
        mounted.push(key)
      } catch (error) {
        if (error.code !== 'gateway/invocation-unavailable') throw error
      }
    }
  } finally { await peer.dispose() }
  return {
    runtime: ctx.profileContext.runtimeVersion, started: ctx.profileContext.startedBundles,
    skipped: profile.skippedBundles.map(row => row.packageName), enabledEntries: enabled.length, inactiveEntries, fibers,
    presets: found, broken, offered: presets.filter(id => picker.presets.some(row => row.id === id)),
    projections, endpoints: mounted,
  }
}

async function boot(enabled, LlmRuntime) {
  const moduleDir = join(import.meta.dirname, 'node_modules')
  const { runProfile, INSTALL_ANCHOR } = await import(pathToFileURL(join(moduleDir, '@deepseek-ai/dsh/lib/profile-boot.js')))
  const { initProfile, resolveProfileDir, loadProfile } = await import('@deepseek-ai/dsh-app-boot')
  const { createLaunchEnvironmentSnapshot } = await import('@deepseek-ai/dsh-launch-environment')
  const name = 'offline'
  const dir = resolveProfileDir(name)
  assert.equal(dir, join(process.env.DSH_HOME, 'profiles', name))
  initProfile(dir, bundles)
  const profile = loadProfile('dsh', name, INSTALL_ANCHOR)
  assert.deepEqual(profile.layers.map(layer => layer.packageName), bundles)
  for (const layer of profile.layers) {
    assert.equal(await realpath(layer.packageDir), await realpath(join(moduleDir, layer.packageName)))
  }
  const overlay = ['web-runtime', 'harness-dev-context', 'remote-connection', 'modules', 'client-hmr',
    'hmr', 'desktop-product-telemetry', 'session-telemetry-otel'].map(id => ({ id, disabled: true }))
  if (enabled) overlay.push({ id: 'atn', config: { enableMeshV2: true } })
  const patch = resolve('offline.patch.yml')
  await writeFile(patch, JSON.stringify(overlay))
  const { ctx, shutdown } = await runProfile({
    profile: name, environment: createLaunchEnvironmentSnapshot([]), patchFiles: [patch],
    args: ['--no-open', '--host', '127.0.0.1', '--port', '0'],
  })
  try {
    return await readRuntime(ctx, profile, LlmRuntime)
  } finally {
    await shutdown.shutdown(0)
  }
}

// Load the published browser factory through the Harness module-table ABI. Only
// slots, locale, connection, UI primitives and the session list use fixtures.
async function registerClient() {
  const { Context } = await import('@deepseek-ai/cordis')
  const { JSDOM } = await import('jsdom')
  const { createBetterSidebarService, createSidebarStore } = await import('./registry.mjs')
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.window.document })
  const ctx = new Context()
  const service = createBetterSidebarService(createSidebarStore())
  const listeners = new Set()
  const current = { projectionValues: { agentPreset: 'mesh-v2' } }
  let rpcCalls = 0
  try {
    const require = createRequire(import.meta.url)
    let plugin
    window.__ModuleLoader__ = { load({ id, factory }) {
      assert.equal(id, 'dsh-atn')
      plugin = factory(name => name.startsWith('@deepseek-ai/dsh-client-ui-primitives')
        ? require('./primitives.cjs') : require(name))
    } }
    await import('dsh-atn/client')
    assert.equal(typeof plugin.apply, 'function')
    ctx.provide('betterSidebar', service)
    ctx.provide('slots', { inject: (_key, callback) => ctx.effect(callback), register: () => () => {} })
    ctx.provide('locale', { register: () => () => {}, bind: () => key => key })
    ctx.provide('sessions', { list: {
      getSnapshot: () => ({ byId: { current } }),
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    } })
    ctx.provide('connection', { rpc: { call() { rpcCalls++; throw new Error('registration RPC') } } })
    const fiber = await ctx.plugin(plugin)
    assert.equal(fiber.state, 2)
    const meshV2Tab = !!service.getTab('dsh-atn:mesh')
    current.projectionValues.agentPreset = 'autonomous-mesh'
    for (const notify of listeners) notify()
    const tabIds = service.getTabs().map(tab => tab.id)
    await fiber.dispose()
    return { version: service.version, meshV2Tab, tabIds, rpcCalls,
      disposed: service.getTabs().length === 0 && listeners.size === 0 }
  } finally {
    await ctx.fiber.dispose()
    dom.window.close()
  }
}

async function probe(mode) {
  assert.equal(process.env.DSH_HOME, resolve('home/dsh'))
  assert.equal(process.cwd(), join(import.meta.dirname, mode))
  // DSH needs fsync and its native loader. Enforcing Node permissions disables
  // fsync even on allowed paths. Audit writes and reject module fallback instead.
  assert.equal(process.permission.has('fs.write', import.meta.dirname), false)
  assert.equal(process.permission.has('fs.write', process.cwd()), true)
  const violations = []
  const { subscribe } = await import('node:diagnostics_channel')
  subscribe('node:permission-model:fs', ({ permission }) => violations.push(permission))
  const { registerHooks } = await import('node:module')
  registerHooks({ resolve(specifier, context, next) {
    const result = next(specifier, context)
    if (result.url.startsWith('file:') && !fileURLToPath(result.url).startsWith(import.meta.dirname + sep)) {
      throw new Error('module outside isolated installation')
    }
    return result
  } })
  const { servers, counters, LlmRuntime } = await guardOffline()
  const plugin = await import('dsh-atn')
  const mesh = await import('dsh-atn/mesh')
  assert.equal(typeof plugin.default, 'function')
  assert.equal(typeof mesh.installMeshV2, 'function')
  assert.equal(typeof (await import('dsh-atn/conformance/mesh/v2')).runMeshV2Conformance, 'function')
  assert.equal(typeof (await import('dsh-atn/conformance/mesh')).runMeshConformance, 'function')
  const result = mode === 'client' ? await registerClient() : await boot(mode === 'enabled', LlmRuntime)
  // Drain close callbacks. The parent also requires natural child exit with the
  // result marker. A forced DSH timeout exit cannot masquerade as success.
  await new Promise(done => process.once('beforeExit', done))
  const remaining = process.getActiveResourcesInfo().filter(type => !['PipeWrap', 'TTYWrap'].includes(type))
  return { ...result, ...counters, outsideWrites: violations.length, loopbackServers: servers.length,
    listening: servers.filter(server => server.listening).length, remaining }
}

// npm run verify:sidebar writes .scratch and .artifacts relative to cwd.
// Give it a disposable checkout view and leave the supplied provider read-only.
async function sidebarCheck(dir, npm, provider) {
  const cwd = join(dir, 'contract')
  await mkdir(join(cwd, 'scripts'), { recursive: true })
  for (const file of ['package.json', 'package-lock.json', 'scripts/sidebar-compatibility.mjs',
    'scripts/verify-sidebar-contract.mjs', 'scripts/verify-sidebar-registry.mjs']) {
    await copyFile(file, join(cwd, file))
  }
  for (const name of ['src', 'tests', 'node_modules']) await symlink(resolve(name), join(cwd, name), 'junction')
  const { stdout } = await npm(['run', 'verify:sidebar'], cwd, { SIDEBAR_PACKAGE_DIR: provider })
  const [prefix, json] = stdout.split('SIDEBAR_REAL_REGISTRY ')
  const contract = JSON.parse(prefix.slice(prefix.indexOf('{')))
  const registry = JSON.parse(json)
  assertSidebar(registry)
  assert.equal(contract.version, sidebar)
  return { basis: contract.declarationBasis, declarationSha256: contract.declarationSha256, registry }
}

async function bundleRegistry(dir, packageDir) {
  const { build } = await import('esbuild')
  const primitives = resolve('tests/client/modal-fixture.tsx')
  const options = { platform: 'node', bundle: true, jsx: 'automatic', packages: 'external', logLevel: 'silent' }
  await build({ ...options, stdin: {
    contents: 'export { createBetterSidebarService } from "./service.ts"\n' +
      'export { createSidebarStore } from "./shell/state.ts"',
    resolveDir: join(packageDir, 'src/client'),
  }, format: 'esm', outfile: join(dir, 'registry.mjs'), alias: {
    '@deepseek-ai/dsh-client-ui-primitives/client': primitives,
    '@deepseek-ai/dsh-client-ui-primitives': primitives,
  } })
  await build({ ...options, entryPoints: [primitives], format: 'cjs', outfile: join(dir, 'primitives.cjs') })
}

function npmCommand() {
  if (process.platform !== 'win32') return ['npm']
  const cli = [process.env.npm_execpath, ...[dirname(process.execPath), ...process.env.PATH.split(delimiter)]
    .map(dir => join(dir, 'node_modules/npm/bin/npm-cli.js'))].find(path => path && existsSync(path))
  assert.ok(cli, 'npm-cli.js required')
  return [process.execPath, cli]
}

async function cliPeerPins(dir, npm) {
  // --legacy-peer-deps also suppresses the CLI's own peers. Resolve those
  // separately with npm's normal rules and add the actual versions explicitly.
  const cli = join(dir, 'cli')
  await mkdir(cli)
  await writeFile(join(cli, 'package.json'), JSON.stringify({
    private: true, dependencies: { '@deepseek-ai/dsh': dsh },
  }))
  await npm(['install', '--package-lock-only', '--ignore-scripts'], cli)
  const lock = await readJson(join(cli, 'package-lock.json'))
  return Object.fromEntries(Object.entries(lock.packages)
    .filter(([path, pkg]) => pkg.peer && /^node_modules\/@deepseek-ai\/[^/]+$/.test(path))
    .map(([path, pkg]) => [path.slice('node_modules/'.length), pkg.version]))
}

async function installHost(dir, host, filename, npm) {
  // Direct pins prevent npm silently substituting stable host packages.
  const dependencies = {
    '@deepseek-ai/dsh': dsh, '@deepseek-ai/dsh-agent': dsh,
    '@deepseek-ai/cordis': '4.3.1-alpha.1', '@deepseek-ai/schemastery': '3.21.1-alpha.1',
    'dsh-better-sidebar': sidebar, 'dsh-atn': 'file:../' + filename,
    react: '18.3.1', 'react-dom': '18.3.1', jsdom: '26.1.0',
  }
  let conflict
  let pins = {}
  const peers = await installPeers(async flags => {
    if (flags.length) pins = await cliPeerPins(dir, npm)
    await writeFile(join(host, 'package.json'), JSON.stringify({
      private: true, type: 'module', dependencies: { ...pins, ...dependencies },
    }))
    try {
      await npm(['install', '--ignore-scripts', '--no-audit', '--no-fund', ...flags], host)
    } catch (error) {
      conflict = error.stderr?.match(/peer (@deepseek-ai\/[\w-]+)@"([\d.\w^~ <>=-]+)" from (dsh-better-sidebar@[\d.]+)/)?.slice(1)
      throw error
    }
  })
  for (const [name, version] of Object.entries({ ...pins, ...dependencies, '@deepseek-ai/dsh-app-boot': dsh })) {
    if (name !== 'dsh-atn') assert.equal((await readJson(join(host, 'node_modules', name, 'package.json'))).version, version)
  }
  return { ...peers, conflict, pinnedCliPeers: Object.keys(pins).length }
}

let stage = 'check absolute SIDEBAR_PACKAGE_DIR'
async function verify(dir, offline) {
  const provider = process.env.SIDEBAR_PACKAGE_DIR
  assert.ok(provider && isAbsolute(provider), 'absolute SIDEBAR_PACKAGE_DIR required')
  const manifest = await readJson('package.json')
  const env = isolatedEnv(dir)
  await mkdir(env.HOME)
  const [command, ...prefix] = npmCommand()
  const cache = process.env.npm_config_cache ??
    (await run(command, [...prefix, 'config', 'get', 'cache'])).stdout.trim()
  async function npm(args, cwd = process.cwd(), extra = {}) {
    stage = 'npm ' + args.slice(0, args[0] === 'run' ? 2 : 1).join(' ')
    return run(command, [...prefix, ...args], {
      cwd, maxBuffer: 12 * 1024 * 1024, windowsHide: true, env: {
        ...env, npm_config_cache: cache, npm_config_offline: String(offline), npm_config_audit: 'false',
        npm_config_fund: 'false', npm_config_update_notifier: 'false', npm_config_loglevel: 'error',
        npm_config_fetch_retries: '1', npm_config_fetch_timeout: '30000', ...extra,
      },
    })
  }
  const version = (await npm(['--version'])).stdout.trim()
  await npm(['run', 'build'])
  const packed = JSON.parse((await npm(['pack', '--ignore-scripts', '--json', '--pack-destination', dir])).stdout)
  assert.equal(packed.length, 1)
  const [pack] = packed
  assertPacked(pack, manifest)
  const tarball = join(dir, pack.filename)
  const hash = await sha256(tarball)
  const { stdout } = await npm(['run', 'verify:packaged'])
  const { contracts, passedContracts, vafMembers, vafToolMembers } = JSON.parse(stdout.slice(stdout.indexOf('{')))
  const contract = await sidebarCheck(dir, npm, provider)

  const host = join(dir, 'host')
  await mkdir(host)
  const peers = await installHost(dir, host, pack.filename, npm)
  stage = 'installed package provenance'
  const nodeModules = join(host, 'node_modules')
  const atn = join(nodeModules, 'dsh-atn')
  const installed = await readJson(join(atn, 'package.json'))
  assertPacked(pack, installed)
  assert.equal(await realpath(atn), atn)
  assert.equal(await sha256(join(atn, 'cordis.patch.yml')), await sha256('cordis.patch.yml'))
  const lock = (await readJson(join(host, 'package-lock.json'))).packages
  assert.equal(lock['node_modules/dsh-atn'].integrity, pack.integrity)
  for (const [path, entry] of Object.entries(lock)) {
    if (path.includes('node_modules/@deepseek-ai/dsh')) assert.equal(entry.version, dsh)
  }
  const providerPackage = join(nodeModules, 'dsh-better-sidebar')
  const providerManifest = await readJson(join(providerPackage, 'package.json'))
  assert.equal(providerManifest.version, sidebar)
  for (const key of entries) {
    const path = installed.exports[key].import ?? installed.exports[key].default
    assert.ok((await realpath(join(atn, path))).startsWith(atn + sep))
  }
  stage = 'published sidebar service build'
  await bundleRegistry(host, providerPackage)
  const worker = join(host, 'probe.mjs')
  await copyFile(import.meta.filename, worker)
  const results = {}
  for (const mode of ['client', 'default', 'enabled']) {
    stage = mode + ' probe'
    const cwd = join(host, mode)
    const workerEnv = isolatedEnv(cwd)
    await mkdir(workerEnv.HOME, { recursive: true })
    const { stdout } = await run(process.execPath, ['--no-global-search-paths',
      '--permission-audit', '--allow-fs-read=*', '--allow-addons',
      '--allow-fs-write=' + cwd, worker, '--probe', mode], {
      cwd, env: workerEnv, timeout: 90_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
    })
    const line = stdout.split(/\r?\n/).find(line => line.startsWith('PROFILE_RESULT '))
    assert.ok(line, 'missing probe result')
    const result = JSON.parse(line.slice('PROFILE_RESULT '.length))
    results[mode] = result
    if (mode === 'client') {
      assertSidebar(result)
      assert.equal(result.outsideWrites, 0)
      assert.equal(result.networkAttempts, 0)
      assert.equal(result.listening, 0)
      assert.deepEqual(result.remaining, [])
    } else assertBoot(result, mode === 'enabled')
  }
  return {
    node: process.version, npm: version, offline, tarball: pack.filename, sha256: hash, files: pack.files.length,
    entries, patch: installed.dsh.bundle.patch, packaged: { contracts, passedContracts, vafMembers, vafToolMembers },
    contract, peers: { ...peers, enginesDsh: providerManifest.engines.dsh,
      agentPeer: providerManifest.peerDependencies['@deepseek-ai/dsh-agent'] },
    ...results,
  }
}

if (import.meta.main) {
  const [arg, mode] = process.argv.slice(2)
  try {
    if (arg === '--self-test') {
      const { stdout } = await run(process.execPath, ['--test', 'tests/unit/verify-sota-profile-boot.test.mjs'])
      process.stdout.write(stdout)
    } else if (arg === '--probe') {
      stage = mode
      console.log('PROFILE_RESULT ' + JSON.stringify(await probe(mode)))
    } else {
      const keep = process.argv.includes('--keep-scratch')
      const result = await withScratch(async dir => {
        if (keep) console.error('Scratch ' + relative('.', dir))
        return verify(dir, process.argv.includes('--offline'))
      }, keep)
      console.log(JSON.stringify(result, null, 2))
    }
  } catch (error) {
    // Never echo npm logs, environment values, profile data or raw host diagnostics.
    const code = error.stderr?.match(/npm (?:error|ERR!) code (\w+)/)?.[1] ?? error.code
    const location = error.stack?.match(/(?:verify-sota-profile-boot|probe)\.mjs:\d+:\d+/)?.[0]
    const probeError = error.stderr?.match(/^PROFILE_ERROR .+$/m)?.[0]
    console.error('PROFILE_ERROR ' + JSON.stringify({ stage, code, location, probeError }))
    process.exitCode = 1
  }
}
