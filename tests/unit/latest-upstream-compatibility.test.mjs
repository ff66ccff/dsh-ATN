import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const readJson = async relative => JSON.parse(await readFile(join(root, relative), 'utf8'))

const project = await readJson('package.json')
const harness = await readJson('upstream/deepseek-harness/package.json')
const sidebar = await readJson('upstream/DSH-better-sidebar/package.json')

const dshDevDependencies = Object.keys(project.devDependencies ?? {})
  .filter(name => name.startsWith('@deepseek-ai/dsh-'))

test('manifest follows the fixed latest DSH source package version', () => {
  const stale = dshDevDependencies.filter(name => project.devDependencies[name] !== harness.version)
  assert.deepEqual(stale, [], `stale DSH pins remain at ${project.devDependencies[stale[0]] ?? 'unknown'}, expected ${harness.version}`)
})

test('manifest follows the fixed latest Sidebar source version', () => {
  assert.equal(project.peerDependencies?.['dsh-better-sidebar'], sidebar.version)
})
