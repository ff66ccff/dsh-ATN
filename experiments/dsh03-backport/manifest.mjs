import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import root from '../../package.json' with { type: 'json' }
import lock from '../../package-lock.json' with { type: 'json' }

const rc5 = '0.3.0-rc.5'

/** Private experiment. The CLI supplies the real SDK graph for building and testing. */
export function candidateManifest(source) {
  const peerDependencies = { ...source.peerDependencies }
  delete peerDependencies['@deepseek-ai/dsh-session-search']
  for (const name of Object.keys(peerDependencies)) {
    if (name.startsWith('@deepseek-ai/dsh-')) peerDependencies[name] = rc5
  }
  peerDependencies['@deepseek-ai/cordis'] = '4.2.1'
  const tools = ['typescript', 'tsx', 'esbuild', '@types/node', '@types/react', '@types/react-dom']
  return {
    name: source.name, version: '1.0.0-rc5-backport.0', private: true, type: source.type,
    license: source.license, engines: { node: '^24.22.3 || >=26.13.1', dsh: rc5 },
    main: source.main, types: source.types, exports: source.exports, files: source.files, dsh: source.dsh,
    dependencies: { ...source.dependencies, '@deepseek-ai/schemastery': '3.20.1' },
    peerDependencies, peerDependenciesMeta: source.peerDependenciesMeta,
    devDependencies: {
      '@deepseek-ai/dsh': rc5, '@deepseek-ai/dsh-client-store': rc5, 'dsh-better-sidebar': '0.36.0',
      ...Object.fromEntries(tools.map(name => [name, lock.packages['node_modules/' + name].version])),
    },
    scripts: {
      build: source.scripts.build,
      'typecheck:production': 'tsc -p tsconfig.build.json --noEmit && tsc -p tsconfig.client.json --noEmit',
    },
  }
}

if (import.meta.main) {
  const repo = resolve(import.meta.dirname, '../..')
  const scratch = join(repo, '.scratch')
  mkdirSync(scratch, { recursive: true })
  const dir = mkdtempSync(join(scratch, 'atn-rc5-'))
  const manifest = candidateManifest(root)
  for (const path of [
    ...manifest.files.filter(file => file !== 'lib'), 'src', 'tsconfig.json', 'tsconfig.build.json',
    'tsconfig.client.json', 'scripts/build-client.mjs', 'scripts/clean-build.mjs',
    'tests/fixtures/kernel.ts', 'tests/fixtures/network.ts', 'experiments/dsh03-backport/delegation.test.mjs',
  ]) cpSync(join(repo, path), join(dir, path), { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' })
  console.log(dir)
}
