import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import type { TabDescriptor } from 'dsh-better-sidebar/client/service'

export interface Registry {
  registerTab(tab: TabDescriptor): () => void
  getTab(id: string): TabDescriptor | undefined
}

// The source checkout is optional. Only the unrelated file icon uses a UI fixture.
export async function loadSidebar(directory: string) {
  assert.ok(isAbsolute(directory), 'SIDEBAR_PACKAGE_DIR must be absolute')
  const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
  assert.equal(manifest.name, 'dsh-better-sidebar')
  assert.equal(manifest.version, '0.37.0')
  const outfile = resolve('.artifacts/tests-client/mesh-registry.mjs')
  await build({
    stdin: {
      resolveDir: directory,
      contents: `export { createBetterSidebarService } from './src/client/service.ts'
                 export { createSidebarStore } from './src/client/shell/state.ts'`,
    },
    outfile, bundle: true, platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic',
    alias: { '@deepseek-ai/dsh-client-ui-primitives/client': resolve('tests/client/modal-fixture.tsx') },
  })
  const { createBetterSidebarService, createSidebarStore } = await import(pathToFileURL(outfile).href)
  const store = createSidebarStore()
  const service = createBetterSidebarService(store)
  assert.equal(service.version, manifest.version)
  return { store, service: service as Registry }
}
