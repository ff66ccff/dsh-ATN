// Run after npm run build. Test the publication artifact, not a file: directory link.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { isolatedEnv, npmCommand, withScratch } from '../../scripts/verify-sota-profile-boot.mjs'

const run = promisify(execFile)
const [command, ...prefix] = npmCommand()
const rc = '0.4.0-rc.2'
const peers = { '@deepseek-ai/dsh': rc, '@deepseek-ai/dsh-agent': rc,
  '@deepseek-ai/cordis': '4.3.0', '@deepseek-ai/schemastery': '3.21.0', 'dsh-better-sidebar': '0.37.0' }

test('plain npm installs the packed plugin beside the RC host and Sidebar without replacing host peers', () =>
  withScratch(async dir => {
    const env = isolatedEnv(dir)
    await mkdir(env.HOME)
    env.npm_config_cache = process.env.npm_config_cache ??
      (await run(command, [...prefix, 'config', 'get', 'cache', '--logs-dir=' + env.npm_config_logs_dir])).stdout.trim()
    env.npm_config_offline = process.env.npm_config_offline ?? 'false'
    async function npm(cwd, ...args) {
      try {
        return (await run(command, [...prefix, ...args], { cwd, env, windowsHide: true })).stdout
      } catch (error) {
        const reason = error.stderr?.match(/^npm (?:error|ERR!) code (\w+)/m)?.[1] ?? error.code
        const peer = error.stderr?.match(/peer (@deepseek-ai\/[\w-]+)@"([\w.^ <>=|-]+)" from dsh-atn@/)?.slice(1)
        assert.fail([args[0], reason, ...peer ?? []].join(' '))
      }
    }
    const [pack] = JSON.parse(await npm(process.cwd(), 'pack', '--json', '--ignore-scripts', '--pack-destination', dir))
    await writeFile(join(dir, 'package.json'), JSON.stringify({ private: true, dependencies: {
      ...peers, 'dsh-atn': 'file:./' + pack.filename,
    } }))
    await npm(dir, 'install', '--ignore-scripts', '--no-fund', '--no-audit')
    const { packages } = JSON.parse(await readFile(join(dir, 'package-lock.json'), 'utf8'))
    assert.equal(packages['node_modules/dsh-atn'].integrity, pack.integrity)
    const manifest = JSON.parse(await readFile('package.json', 'utf8'))
    const installed = join(dir, 'node_modules/dsh-atn')
    const plugin = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'))
    assert.equal(plugin.version, manifest.version)
    assert.equal(plugin.license, 'LicenseRef-MITNC-1.1')
    for (const file of ['LICENSE', 'NOTICE']) {
      assert.ok((await readFile(join(installed, file))).equals(await readFile(file)), file)
    }
    for (const [name, version] of Object.entries(peers)) {
      const copies = Object.entries(packages).filter(([path]) => path.endsWith('node_modules/' + name))
      assert.deepEqual(copies.map(([, pkg]) => pkg.version), [version], name)
    }
  }))
