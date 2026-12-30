/** Bundle focused UI interaction tests with shared primitives isolated as fixtures. */
import { build } from 'esbuild'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const outputDir = fileURLToPath(new URL('../.artifacts/tests-client/', import.meta.url))
const entries = {
  'sidebar-v3.test': 'tests/client/v3/sidebar-v3.test.tsx',
  'mesh-sidebar.test': 'tests/client/mesh-sidebar.test.tsx',
  'mesh-sidebar-t5.test': 'tests/client/mesh/sidebar.test.tsx',
  'observer-ui.test': 'tests/client/observer-ui.test.tsx',
  'vaf-transport.test': 'tests/client/vaf/transport.test.ts',
  'vaf-permission.test': 'tests/client/vaf/permission.test.ts',
  'vaf-snapshot-source.test': 'tests/client/vaf/snapshot-source.test.tsx',
  'vaf-store.test': 'tests/client/vaf/store.test.tsx',
  'vaf-view.test': 'tests/client/vaf/view.test.tsx',
  'vaf-mission-form.test': 'tests/client/vaf/mission-form.test.tsx',
  'vaf-workflow-list.test': 'tests/client/vaf/workflow-list.test.tsx',
  'vaf-trace-list.test': 'tests/client/vaf/trace-list.test.tsx',
  'vaf-registration.test': 'tests/client/vaf/registration.test.tsx',
}
await mkdir(new URL('../.artifacts/tests-client/', import.meta.url), { recursive: true })
await build({
  absWorkingDir: root,
  // Exercise the current client until the isolated experiment has its own entry.
  entryPoints: {
    ...entries,
    'mesh-client': existsSync(resolve(root, 'src/client/mesh/index.tsx')) ? 'src/client/mesh/index.tsx' : 'src/client/index.tsx',
  },
  outdir: outputDir,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  format: 'esm',
  platform: 'node',
  packages: 'external',
  sourcemap: 'inline',
  tsconfig: 'tsconfig.client.json',
  alias: { '@deepseek-ai/dsh-client-ui-primitives': fileURLToPath(new URL('../tests/client/modal-fixture.tsx', import.meta.url)) },
})
const outputs = Object.keys(entries).map(name => resolve(outputDir, name + '.mjs'))
const child = spawn(process.execPath, ['--test', ...outputs], { cwd: root, stdio: 'inherit' })
child.on('error', error => { console.error(error); process.exitCode = 1 })
child.on('exit', code => { process.exitCode = code ?? 1 })
