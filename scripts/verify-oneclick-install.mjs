/**
 * Real DSH manager, pnpm and cold restart. Run after npm run build.
 * Only the registry is local. It serves the unpublished pack and cached npm tarballs.
 */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID, createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { registerHooks } from 'node:module'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import {
  assertPacked, assertSidebar, bundleRegistry, guardOffline, isolatedEnv,
  npmCommand, readRuntime, registerClient, withScratch,
} from './verify-sota-profile-boot.mjs'

const run = promisify(execFile)
const readJson = async path => JSON.parse(await readFile(path, 'utf8'))
const base = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
const sidebar = 'dsh-better-sidebar'
const plugin = 'dsh-atn'
const releases = ['0.4.1-alpha.1', '0.4.0-rc.2']
let stage = 'setup'

// The install page queries metadata before the manager calls pnpm add. Give it
// a registry, not a linked checkout. Never forward a lookup to another registry.
async function serve(dir, packs) {
  const routes = new Map()
  const server = createServer((request, response) => {
    const key = request.url.split('?')[0].slice(1)
    const payload = routes.get(key)
    if (!payload) return response.writeHead(404).end('{}')
    response.setHeader('Content-Type', Buffer.isBuffer(payload) ? 'application/octet-stream' : 'application/json')
    response.end(payload)
  })
  for (const { filename, integrity } of packs) {
    const file = join(dir, filename)
    const { stdout } = await run('tar', ['-xOf', file, 'package/package.json'], { windowsHide: true })
    const manifest = JSON.parse(stdout)
    const { name, version } = manifest
    routes.set(filename, await readFile(file))
    // Fixture publication date lets pnpm exercise its normal minimumReleaseAge policy.
    routes.set(name, { version, manifest, filename, integrity })
  }
  await new Promise((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done))
  const registry = 'http://127.0.0.1:' + server.address().port + '/'
  for (const [name, row] of routes) {
    if (Buffer.isBuffer(row)) continue
    const { version, manifest, filename, integrity } = row
    const dist = { integrity, tarball: registry + filename }
    routes.set(name, JSON.stringify({ name, 'dist-tags': { latest: version },
      time: { [version]: '2025-01-01T00:00:00.000Z' }, versions: { [version]: { ...manifest, dist } } }))
  }
  return { registry, server }
}

async function add(manager, name, registry, spec = name) {
  stage = 'inspect ' + name
  const inspection = await manager.inspect(spec, { registry })
  assert.equal(inspection.status, 'accepted', inspection.problem)
  if (spec === name) assert.ok(inspection.bundle)
  else assert.equal(inspection.kind, 'tarball')
  stage = 'install ' + name
  const result = await manager.installBundle(spec, { registry, requestId: randomUUID(), enabled: false })
  const pkg = result.packageResult
  const code = pkg?.output?.match(/ERR_PNPM_[A-Z_]+|ERESOLVE/)?.[0]
  if (result.error || pkg?.exitCode !== 0 || code) {
    console.error('MANAGER_ERROR ' + JSON.stringify({ code, exit: pkg?.exitCode, issue: result.error?.code,
      incompatible: pkg?.incompatible?.map(row => row.name) }))
    assert.fail('manager rejected package')
  }
  assert.equal(result.bundle, name)
  if (spec === name) assert.equal(result.version, inspection.version)
  if (name === sidebar) assert.equal(result.version, '0.37.0')
  stage = 'enable ' + name
  const enabled = await manager.setBundleEnabled(name, true)
  assert.ok(!enabled.error && ['applied', 'restart-required'].includes(enabled.application))
  return { package: name, version: result.version, activation: enabled.application }
}

// Execute from the independently installed CLI directory. Stop module lookups
// that would otherwise silently fall through to the development checkout.
async function worker(action, version, scenario, registry, digest, tarball) {
  const host = import.meta.dirname
  const modules = join(host, 'node_modules')
  assert.equal(process.env.DSH_HOME, resolve('home/dsh'))
  registerHooks({ resolve(specifier, context, next) {
    const result = next(specifier, context)
    if (result.url.startsWith('file:') && !fileURLToPath(result.url).startsWith(host + sep)) {
      throw new Error('dependency outside host')
    }
    return result
  } })
  const { counters, LlmRuntime, servers } = await guardOffline()
  const { runProfile, INSTALL_ANCHOR } = await import(pathToFileURL(join(modules, '@deepseek-ai/dsh/lib/profile-boot.js')))
  const { initProfile, resolveProfileDir, loadProfile } = await import('@deepseek-ai/dsh-app-boot')
  const { createLaunchEnvironmentSnapshot } = await import('@deepseek-ai/dsh-launch-environment')
  const name = 'oneclick'
  const dir = resolveProfileDir(name)
  assert.equal(dir, join(process.env.DSH_HOME, 'profiles', name))
  const withSidebar = scenario === 'B'
  const packages = withSidebar ? [sidebar, plugin] : [plugin]
  const installed = join(dir, 'node_modules')
  const atn = join(installed, plugin)
  if (action === 'sidebar' || (action === 'install' && !withSidebar)) initProfile(dir, base)
  if (action === 'client') {
    stage = 'five sidebar tabs'
    const result = await registerClient(counters, pathToFileURL(join(atn, 'lib/client.js')).href)
    assertSidebar({ ...result, ...counters })
    return result.tabIds
  }
  const profile = loadProfile('dsh', name, INSTALL_ANCHOR)
  const expected = action === 'restart' ? packages : action === 'install' && withSidebar ? [sidebar] : []
  assert.deepEqual(profile.layers.map(row => row.packageName), [...base, ...expected])
  assert.deepEqual(profile.skippedBundles, [])
  const patch = resolve('offline.patch.yml')
  const disabled = ['web-runtime', 'harness-dev-context', 'remote-connection', 'modules', 'client-hmr',
    'hmr', 'desktop-product-telemetry', 'session-telemetry-otel']
  await writeFile(patch, JSON.stringify(disabled.map(id => ({ id, disabled: true }))))
  stage = action + ' boot'
  const { ctx, shutdown } = await runProfile({
    profile: name, environment: createLaunchEnvironmentSnapshot([]), patchFiles: [patch],
    packageManager: { command: process.execPath, args: [join(modules, 'pnpm/bin/pnpm.cjs')] },
    args: ['--no-open', '--host', '127.0.0.1', '--port', '0'],
  })
  let result
  try {
    assert.equal(ctx.profileContext.runtimeVersion, version)
    if (action === 'sidebar') {
      result = await add(ctx.pluginManager, sidebar, registry)
    } else if (action === 'install') {
      if (withSidebar) {
        const row = [...ctx.loader.entries()].find(entry => entry.options.id === 'better-sidebar')
        assert.equal(row?.fiber?.state, 2, 'Sidebar must already be active')
      }
      result = await add(ctx.pluginManager, plugin, registry, scenario === 'file' ? tarball : plugin)
      stage = 'check installed bytes'
      assert.deepEqual((await readJson(join(dir, 'package.json'))).dsh.profile.bundles, [...base, ...packages])
      assert.equal(await realpath(atn), atn)
      assert.equal(createHash('sha256').update(await readFile(join(atn, 'lib/index.js'))).digest('hex'), digest)
      assert.equal(existsSync(join(installed, sidebar)), withSidebar)
      assert.equal(existsSync(join(installed, '@deepseek-ai')), false, 'Profile must use the host peers')
    } else {
      stage = 'check runtime'
      for (const row of profile.layers.slice(base.length)) {
        assert.equal(await realpath(row.packageDir), join(installed, row.packageName))
      }
      result = await readRuntime(ctx, profile, LlmRuntime)
      assert.deepEqual(result.started, [...base, ...packages])
      assert.deepEqual(result.inactiveEntries, [])
      assert.deepEqual(result.broken, [])
      assert.deepEqual(result.presets, ['atn', 'cce', 'vaf'])
      assert.deepEqual(result.offered, result.presets)
      assert.deepEqual(result.endpoints, [])
      assert.deepEqual(result.projections, [])
      assert.equal(result.fibers.length, withSidebar ? 7 : 6)
      assert.ok(result.fibers.every(row => row.state === 2 && !row.disabled))
      result = { active: result.enabledEntries, fibers: result.fibers.length, presets: result.presets }
    }
  } finally {
    await shutdown.shutdown(0)
  }
  assert.deepEqual(counters, { networkAttempts: 0, modelCalls: 0 })
  assert.ok(servers.every(server => !server.listening))
  return result
}

async function main(dir) {
  const env = isolatedEnv(dir)
  await mkdir(env.HOME)
  const [command, ...prefix] = npmCommand()
  env.npm_config_cache = process.env.npm_config_cache ??
    (await run(command, [...prefix, 'config', 'get', 'cache', '--logs-dir=' + env.npm_config_logs_dir])).stdout.trim()
  env.npm_config_offline = String(process.argv.includes('--offline'))
  async function npm(cwd, ...args) {
    const { stdout } = await run(command, [...prefix, ...args, '--ignore-scripts', '--no-audit', '--no-fund'], {
      env, cwd, windowsHide: true, maxBuffer: 8 * 1024 * 1024,
    })
    return stdout
  }
  stage = 'pack'
  const [pack] = JSON.parse(await npm(process.cwd(), 'pack', '--json', '--pack-destination', dir))
  assertPacked(pack, await readJson('package.json'))
  const digest = createHash('sha256').update(await readFile('lib/index.js')).digest('hex')
  const lock = (await readJson('package-lock.json')).packages
  const specs = ['ws', 'zod'].map(name => lock['node_modules/' + name].resolved)
  stage = 'fixture packages'
  const packs = JSON.parse(await npm(dir, 'pack', '--json', sidebar + '@0.37.0', ...specs))
  const { registry, server } = await serve(dir, [pack, ...packs])
  console.log('PACK', pack.integrity)
  try {
    for (const version of releases) {
      stage = 'CLI ' + version
      const host = join(dir, version)
      await mkdir(host)
      await writeFile(join(host, 'package.json'), JSON.stringify({ private: true, dependencies: {
        '@deepseek-ai/dsh': version, pnpm: '11.28.5', react: '18.3.1', 'react-dom': '18.3.1', jsdom: '26.1.0',
      } }))
      await npm(host, 'install')
      for (const file of ['verify-sota-profile-boot.mjs', 'verify-oneclick-install.mjs']) {
        await copyFile(join('scripts', file), join(host, file))
      }
      for (const scenario of ['A', 'B', 'file']) {
        const cwd = join(host, scenario)
        const workerEnv = isolatedEnv(cwd)
        await mkdir(workerEnv.HOME, { recursive: true })
        for (const action of scenario === 'B' ? ['sidebar', 'install', 'restart', 'client'] : ['install', 'restart']) {
          stage = [version, scenario, action].join(' ')
          if (action === 'client') {
            await bundleRegistry(host, join(workerEnv.DSH_HOME, 'profiles/oneclick/node_modules', sidebar))
          }
          const { stdout } = await run(process.execPath, ['--no-global-search-paths', join(host, 'verify-oneclick-install.mjs'),
            '--worker', action, version, scenario, registry, digest, join(dir, pack.filename)], { cwd, env: workerEnv, timeout: 120000,
            windowsHide: true, maxBuffer: 4 * 1024 * 1024 })
          const line = stdout.split(/\r?\n/).find(row => row.startsWith('INSTALL_RESULT '))
          assert.ok(line, 'worker did not complete')
          console.log(stage, line.slice('INSTALL_RESULT '.length))
        }
      }
    }
  } finally {
    server.close()
  }
}

try {
  if (process.argv[2] === '--worker') {
    console.log('INSTALL_RESULT ' + JSON.stringify(await worker(...process.argv.slice(3))))
  } else await withScratch(main, process.argv.includes('--keep-scratch'))
} catch (error) {
  const details = error.stderr?.match(/^(?:INSTALL_ERROR|MANAGER_ERROR) .+$/gm)
  const code = error.stderr?.match(/^npm (?:error|ERR!) code (\w+)/m)?.[1] ?? error.code
  const location = error.stack?.match(/verify-[\w-]+\.mjs:\d+:\d+/)?.[0]
  console.error('INSTALL_ERROR ' + JSON.stringify({ stage, code, location, details }))
  process.exitCode = 1
}
