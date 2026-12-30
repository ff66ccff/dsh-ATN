import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { MESH_CONTRACTS, runMeshConformance } from './index.mjs'

try {
  const args = process.argv.slice(2)
  if (args.length !== 1) throw new Error('Usage: node conformance/mesh/cli.mjs --list | <adapter.mjs>')
  if (args[0] === '--list') {
    console.log(JSON.stringify(MESH_CONTRACTS, null, 2))
  } else {
    const { default: factory } = await import(pathToFileURL(resolve(args[0])).href)
    const result = await runMeshConformance(await factory())
    console.log(JSON.stringify(result, null, 2))
    if (result.failed) process.exitCode = 1
  }
} catch (error) {
  console.log(JSON.stringify({ error: error?.message ?? String(error) }))
  process.exitCode = 2
}
