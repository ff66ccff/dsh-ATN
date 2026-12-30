/**
 * CCE model-tool integration tests: real Harness kernel, live-Agent identity,
 * static Mission DAG creation, claim/publish/submit/status, and derived labels.
 *
 * @module dsh-atn/tests/integration/cce/tools
 */
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import CcePlugin, { CceService } from '../../../src/cce/plugin.ts'
import * as CceTools from '../../../src/cce/tools.ts'
import {
  CceError,
  artifactHash,
  commandId,
  contractId,
  missionId,
  principalId,
} from '../../../src/cce/protocol.ts'
import { bootKernel, createHostAgent, drive, type Kernel } from '../../fixtures/kernel.ts'

interface Booted {
  readonly kernel: Kernel
  readonly root: Awaited<ReturnType<typeof createHostAgent>>
  readonly service: CceService
  readonly close: () => Promise<void>
}

async function bootTools(): Promise<Booted> {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-cce-tools-'))
  const kernel = await bootKernel(scratch, { clock: () => 100 })
  try {
    await kernel.ctx.plugin(TypertRegistry)
    await kernel.ctx.plugin(CcePlugin, { now: () => 100 })
    await kernel.ctx.plugin(CceTools)
    const root = await createHostAgent(kernel, 'cce-tools-root')
    const service = kernel.ctx.cce
    assert.ok(service instanceof CceService)
    return {
      kernel,
      root,
      service,
      close: async () => {
        await kernel.ctx.fiber.dispose()
        await rm(scratch, { recursive: true, force: true })
      },
    }
  } catch (error) {
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
    throw error
  }
}

function missionArgs() {
  return {
    missionId: 'mission-tools',
    objective: 'Prove the CCE model tool path',
    successCriteria: 'A live Agent can create, claim, publish, submit, and inspect a Mission',
    constraints: 'No paid model calls',
    budget: 100,
    deadlineAt: 1_000,
    contracts: [{
      id: 'contract-tools',
      description: 'Exercise every CCE model tool',
      budget: 100,
      deadlineAt: 1_000,
    }],
  }
}

function hashOf(content: string) {
  return artifactHash(createHash('sha256').update(content).digest('hex'))
}

function execFor(agent: Agent): ToolRunContext {
  return { agent } as unknown as ToolRunContext
}

test('registers exactly the five CCE model tools and creates a Mission as the live Agent', async () => {
  const booted = await bootTools()
  try {
    const { kernel, root, service } = booted
    assert.deepEqual(kernel.ctx.tools.getAll().map(tool => tool.name).filter(name => name.startsWith('cce_')).sort(), [
      'cce_claim',
      'cce_create_mission',
      'cce_publish',
      'cce_status',
      'cce_submit',
    ])

    kernel.model.enqueue(root.id, [{ tool: 'cce_create_mission', args: missionArgs() }])
    await drive(root, 'create the CCE Mission')

    const snapshot = service.snapshot(root.session)
    assert.equal(snapshot.missions['mission-tools']?.objective, missionArgs().objective)
    assert.equal(snapshot.contracts['contract-tools']?.status, 'open')
    const created = service.events(root.session, 0).find(event => event.type === 'mission.create')
    assert.ok(created)
    assert.equal(created.actor, principalId(root.id))
    const capability = Object.values(snapshot.capabilities).find(row =>
      row.principal === principalId(root.id) && row.action === 'mission.create')
    assert.equal(capability?.resource, 'mission-tools')
  } finally {
    await booted.close()
  }
})

test('runs create, claim, publish, submit, and status through the real tool pipeline', async () => {
  const booted = await bootTools()
  try {
    const { kernel, root, service } = booted
    const content = 'CCE artifact body'
    const hash = hashOf(content)
    kernel.model.enqueue(root.id, [
      { tool: 'cce_create_mission', args: missionArgs() },
      { tool: 'cce_claim', args: { missionId: 'mission-tools', contractId: 'contract-tools', leaseMs: 500 } },
      { tool: 'cce_publish', args: { missionId: 'mission-tools', contractId: 'contract-tools', content } },
      { tool: 'cce_submit', args: { missionId: 'mission-tools', contractId: 'contract-tools', artifactHash: hash } },
      { tool: 'cce_status', args: {} },
    ])
    await drive(root, 'complete the CCE vertical slice')

    const snapshot = service.snapshot(root.session)
    assert.equal(snapshot.contracts['contract-tools']?.status, 'submitted')
    assert.deepEqual(snapshot.artifacts[hash], {
      hash,
      labels: { confidentiality: 0, integrity: 0 },
      producer: principalId(root.id),
    })
    assert.deepEqual(snapshot.provenance[hash]?.[0]?.inputArtifactHashes, [])
    const calls = root.session.snapshotEvents().filter(event => event.type === 'tool/call')
    assert.deepEqual(calls.map(event => event.data.name), [
      'cce_create_mission',
      'cce_claim',
      'cce_publish',
      'cce_submit',
      'cce_status',
    ])
  } finally {
    await booted.close()
  }
})

test('publishes derived labels through the authorized service path and issues exact read capability', async () => {
  const booted = await bootTools()
  try {
    const { kernel, root, service } = booted
    kernel.model.enqueue(root.id, [{ tool: 'cce_create_mission', args: missionArgs() }])
    await drive(root, 'create the CCE Mission')

    const inputContent = 'classified input evidence'
    const inputHash = hashOf(inputContent)
    await service.publishArtifact(root, {
      type: 'artifact.publish',
      id: commandId('seed-classified-artifact'),
      at: 0,
      missionId: missionId('mission-tools'),
      contractId: contractId('contract-tools'),
      artifactHash: inputHash,
      labels: { confidentiality: 0, integrity: 0 },
    }, new TextEncoder().encode(inputContent))

    const derivedContent = 'derived CCE evidence'
    const derivedHash = hashOf(derivedContent)
    kernel.model.enqueue(root.id, [{
      tool: 'cce_publish',
      args: {
        missionId: 'mission-tools',
        contractId: 'contract-tools',
        content: derivedContent,
        inputs: [inputHash],
      },
    }])
    await drive(root, 'publish derived evidence')

    const snapshot = service.snapshot(root.session)
    assert.deepEqual(snapshot.artifacts[derivedHash]?.labels, { confidentiality: 0, integrity: 0 })
    assert.deepEqual(snapshot.provenance[derivedHash]?.[0]?.inputArtifactHashes, [inputHash])
    assert.ok(Object.values(snapshot.capabilities).some(capability =>
      capability.principal === principalId(root.id)
      && capability.action === 'artifact.read'
      && capability.resource === inputHash))
    const publish = kernel.ctx.tools.get('cce_publish')
    assert.ok(publish)
    assert.equal('labels' in publish.parameters, false)
  } finally {
    await booted.close()
  }
})


test('cce_status returns only the service model-safe summary', async () => {
  const booted = await bootTools()
  try {
    const { kernel, root, service } = booted
    await service.ensureAgent(root)
    const status = kernel.ctx.tools.get('cce_status')
    assert.ok(status)
    const result = await status.execute({}, execFor(root)) as Record<string, unknown>
    assert.deepEqual(Object.keys(result).sort(), ['budget', 'contracts', 'missions'])
    for (const key of ['principals', 'capabilities', 'artifacts', 'attestations', 'provenance']) {
      assert.equal(key in result, false, `model status must not expose ${key}`)
    }
    assert.equal(typeof result.missions, 'object')
    assert.equal(typeof result.contracts, 'object')
    assert.equal(typeof result.budget, 'object')
  } finally {
    await booted.close()
  }
})

test('cce_publish delegates authorized label derivation without snapshot pre-read', async () => {
  const booted = await bootTools()
  try {
    const { kernel, root, service } = booted
    await service.ensureAgent(root)
    const content = 'oracle probe'
    const inputHash = hashOf('missing input')
    const denial = new CceError('label-denied', 'Artifact input labels are unavailable')
    let captured: Parameters<CceService['publishArtifact']>[1] | undefined
    service.snapshot = (() => { throw new Error('snapshot must not be read before broker admission') }) as typeof service.snapshot
    service.publishArtifact = (async (_agent: Agent, command: Parameters<CceService['publishArtifact']>[1]) => {
      captured = command
      throw denial
    }) as typeof service.publishArtifact

    const publish = kernel.ctx.tools.get('cce_publish')
    assert.ok(publish)
    await assert.rejects(
      () => publish.execute({
        missionId: 'mission-tools',
        contractId: 'contract-tools',
        content,
        inputs: [inputHash],
      }, execFor(root)),
      error => error === denial,
    )
    assert.ok(captured)
    assert.deepEqual(captured.labels, { confidentiality: 0, integrity: 0 })
    assert.deepEqual(captured.inputs, [inputHash])
    assert.equal(captured.artifactHash, hashOf(content))
  } finally {
    await booted.close()
  }
})

test('requires a calling live Agent instead of accepting identity from tool arguments', async () => {
  const booted = await bootTools()
  try {
    const { kernel } = booted
    const status = kernel.ctx.tools.get('cce_status')
    assert.ok(status)
    await assert.rejects(
      () => status.execute({}, { agent: undefined } as unknown as ToolRunContext),
      /calling agent/i,
    )
  } finally {
    await booted.close()
  }
})
