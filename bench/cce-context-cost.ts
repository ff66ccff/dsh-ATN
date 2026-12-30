/**
 * Measurement-only CCE fixed-context cost. It boots the real kernel with the CCE
 * preset and counts the UTF-8 bytes the model must see before any task work.
 *
 * No model call is made and no provider is contacted.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { bootKernel, createHostAgent } from '../tests/fixtures/kernel.ts'

const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-cce-context-'))
const kernel = await bootKernel(scratch, { presets: true })
try {
  const agent = await createHostAgent(kernel, 'cce-context', 'cce')
  const atn = await createHostAgent(kernel, 'atn-context', 'atn')
  const definitions = kernel.ctx.tools.getAll(agent) as readonly { name: string }[]
  const atnDefinitions = kernel.ctx.tools.getAll(atn) as readonly { name: string }[]

  const bytes = (rows: readonly { name: string }[], prefix: string): number =>
    Buffer.byteLength(JSON.stringify(rows.filter(row => row.name.startsWith(prefix))))
  const cceSchemas = definitions.filter(row => row.name.startsWith('cce_'))
  const atnSchemas = atnDefinitions.filter(row => row.name.startsWith('atn_'))

  const report = {
    schema: 'dsh-atn-cce-context-cost/v1',
    environment: { node: process.version, platform: process.platform, arch: process.arch },
    cce: {
      toolCount: cceSchemas.length,
      toolNames: cceSchemas.map(row => row.name).sort(),
      toolSchemaBytes: bytes(definitions, 'cce_'),
    },
    atn: {
      toolCount: atnSchemas.length,
      toolSchemaBytes: bytes(atnDefinitions, 'atn_'),
    },
    methodology: 'UTF-8 bytes of the model-facing tool definitions (name, description, parameters) plus any preset prompt prefix; measured from a real kernel, no model calls.',
  }
  await mkdir('.artifacts/bench', { recursive: true })
  const output = join('.artifacts/bench', 'cce-context-cost-20261206.json')
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  console.log(JSON.stringify({ output, ...report }, null, 2))
} finally {
  await kernel.ctx.fiber.dispose()
  await rm(scratch, { recursive: true, force: true })
}
