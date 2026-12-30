// Real DSH Web and published Better Sidebar. Only the Mesh observer is a client fixture.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtempDisposable, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

const [, , cli, chrome] = process.argv
assert.ok(cli && chrome && isAbsolute(cli) && isAbsolute(chrome),
  'Pass absolute paths to @deepseek-ai/dsh/lib/bin.js and the Chrome executable')

const artifacts = resolve(import.meta.dirname, '../../.artifacts')
await mkdir(artifacts, { recursive: true })
await using scratch = await mkdtempDisposable(join(artifacts, 'mesh-sidebar-'))
const home = scratch.path
const name = 'dsh-atn-mesh-036-probe'
const fixture = join(home, name)
await mkdir(fixture)
await writeFile(join(fixture, 'package.json'), JSON.stringify({
  name, version: '0.0.1', private: true, type: 'module',
  exports: { '.': './index.js', './client': './client.js', './package.json': './package.json' },
  dsh: {
    manifestVersion: 1, bundle: { patch: './cordis.patch.yml' },
    client: { platform: 'web', inject: ['@deepseek-ai/dsh-client-ui-conversation'] },
  },
}))
await writeFile(join(fixture, 'index.js'), 'export function apply() {}\n')
await writeFile(join(fixture, 'cordis.patch.yml'), `- insert:\n    - id: mesh-036-probe\n      name: ${name}\n`)
await build({
  entryPoints: [join(import.meta.dirname, 'profile-client.jsx')], outfile: join(fixture, 'client.js'),
  bundle: true, platform: 'browser', format: 'cjs', jsx: 'automatic', target: 'es2022',
  external: ['react', 'react-dom', '@deepseek-ai/cordis'],
  banner: { js: `window.__ModuleLoader__.load({id:"${name}",factory:(require)=>{var module={exports:{}};var exports=module.exports;` },
  footer: { js: 'return module.exports;}});' },
})

const profile = 'mesh-sidebar-036'
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/KEY|TOKEN|SECRET|CREDENTIAL|PASSWORD|^DSH_/i.test(key))),
  DSH_HOME: home, PNPM_HOME: join(home, 'pnpm'), CI: '1',
}
const options = { cwd: home, env, windowsHide: true }
const dsh = (...args) => execFileSync(process.execPath, [cli, ...args], { ...options, encoding: 'utf8', timeout: 120_000 })
console.log('DSH', dsh('--version').trim())
dsh('--profile', profile, '--from-default-profile', 'web', '--dump-config')
dsh('plugin', '--profile', profile, 'add', 'dsh-better-sidebar@0.36.0', 'file:' + fixture)
const installed = join(home, 'profiles', profile, 'node_modules/dsh-better-sidebar/package.json')
assert.equal(JSON.parse(await readFile(installed, 'utf8')).version, '0.36.0')

const server = spawn(process.execPath, [cli, '--profile', profile, '--host', '127.0.0.1', '--no-open', '--port', '0'],
  { ...options, stdio: ['ignore', 'pipe', 'pipe'] })
const closed = once(server, 'close')
let output = ''
for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => { output += chunk })
let browser
try {
  let url
  for (let i = 0; i < 240 && !url && server.exitCode === null; i++) {
    await delay(250)
    url = output.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\S*)/)?.[1]
  }
  assert.ok(url, 'DSH did not announce its loopback Web URL')
  browser = await chromium.launch({ executablePath: chrome, headless: true })
  console.log('Chrome', browser.version())
  const page = await browser.newPage()
  const prefix = 'MESH_036_WITNESS '
  const [witness] = await Promise.all([
    page.waitForEvent('console', message => message.text().startsWith(prefix)),
    page.goto(url, { waitUntil: 'domcontentloaded' }),
  ])
  const result = JSON.parse(witness.text().slice(prefix.length))
  console.log(prefix + JSON.stringify(result))
  assert.deepEqual(result, {
    version: '0.36.0', recognized: true, closedWithoutObserver: true, reads: 1,
    registered: true, duplicateRejected: true, rendered: true, unmounted: true, remounted: true, released: true,
  })
} finally {
  server.kill()
  await browser?.close()
  await closed
}
