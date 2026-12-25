import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { MemoryNetworkStore } from '../../../src/domain.ts'
import { createHostAgent, bootKernel, drive } from '../../fixtures/kernel.ts'
import { makeChain } from '../../fixtures/network.ts'

test('installed Mesh custody blocks a real Agent request before provider dispatch', async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-mesh-custody-plugin-'))
  t.after(() => rm(scratch, { recursive: true, force: true }))
  const kernel = await bootKernel(scratch, {
    store: new MemoryNetworkStore([makeChain(['entry'], { id: 'mesh-net', entrySessionId: 'session-entry' })]),
  })
  t.after(() => kernel.ctx.fiber.dispose())
  const agent = await createHostAgent(kernel, 'session-entry')
  await kernel.atn.findBySessionId(agent.id)

  kernel.atn.installMeshCustody('mesh-net', {
    maxBytes: 16_384,
    current: () => true,
    owns: () => false,
  })

  await drive(agent, '[source:secret@1]')

  assert.equal(kernel.model.requests.length, 0)
  assert.ok(agent.session.snapshotEvents().some(event => event.type === 'turn/end'))
})

test('installed Mesh custody blocks an unowned provider payload before adapter dispatch', async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-mesh-custody-provider-'))
  t.after(() => rm(scratch, { recursive: true, force: true }))
  const kernel = await bootKernel(scratch, {
    store: new MemoryNetworkStore([makeChain(['entry'], { id: 'mesh-net', entrySessionId: 'session-entry' })]),
  })
  t.after(() => kernel.ctx.fiber.dispose())
  const agent = await createHostAgent(kernel, 'session-entry')
  await kernel.atn.findBySessionId(agent.id)
  kernel.ctx.tools.register({
    name: 'mesh_custody_secret', description: '[source:secret@1]',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'string' as const }, render: (_value: unknown, value: unknown) => [{ type: 'text' as const, text: String(value) }] },
    async execute() { return 'ok' },
  })

  kernel.atn.installMeshCustody('mesh-net', { maxBytes: 100_000, current: () => true, owns: () => false })
  await drive(agent, 'public')

  assert.equal(kernel.model.requests.length, 0)
  assert.ok(agent.session.snapshotEvents().some(event => event.type === 'turn/end'))
})

test('installed Mesh custody buffers the real provider stream before Agent publication', async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-mesh-custody-stream-'))
  t.after(() => rm(scratch, { recursive: true, force: true }))
  const kernel = await bootKernel(scratch, {
    store: new MemoryNetworkStore([makeChain(['entry'], { id: 'mesh-net', entrySessionId: 'session-entry' })]),
  })
  t.after(() => kernel.ctx.fiber.dispose())
  const agent = await createHostAgent(kernel, 'session-entry')
  await kernel.atn.findBySessionId(agent.id)
  let dispatched = 0
  kernel.model.stream = async function* () {
    dispatched++
    yield { type: 'block-start', index: 0, blockType: 'text' } as never
    yield { type: 'text-delta', index: 0, text: '[source:secret@1]' } as never
    yield { type: 'block-end', index: 0, block: { type: 'text', text: '[source:secret@1]' } } as never
    yield { type: 'finish', reason: { kind: 'stop' } } as never
  }

  kernel.atn.installMeshCustody('mesh-net', { maxBytes: 16_384, current: () => true, owns: () => false })
  await drive(agent, 'public')

  assert.equal(dispatched, 1)
  assert.equal(JSON.stringify(agent.session.snapshotEvents()).includes('[source:secret@1]'), false)
  assert.ok(agent.session.snapshotEvents().some(event => event.type === 'turn/end'))
})
