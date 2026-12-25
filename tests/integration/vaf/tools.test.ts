/**
 * VAF model-tool integration tests: exact tool-name contract, Phase 1 Mission
 * creation, bounded scoped search, and policy denial before evidence disclosure.
 *
 * @module dsh-atn/tests/integration/vaf/tools
 */

import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { Agent } from '@deepseek-ai/dsh-agent'
import TeamService from '@deepseek-ai/dsh-agent-team'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import * as SpawnInProcess from '@deepseek-ai/dsh-subagent-spawn-in-process'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import WorkingDirectoryService from '@deepseek-ai/dsh-working-directory'
import { VafPlugin, VafService, type VafServiceOptions } from '../../../src/vaf/plugin.ts'
import {
  VafError,
  artifactHash,
  commandId,
  contractId,
  missionId,
  principalId,
  type Action,
  type Capability,
  type PrincipalId,
  type VafCommand,
} from '../../../src/vaf/protocol.ts'
import { StaticPriceBook } from '../../../src/vaf/price-book.ts'
import type { VafRuntime } from '../../../src/vaf/runtime.ts'
import * as VafTools from '../../../src/vaf/tools.ts'
import { bootKernel, createHostAgent, type Kernel } from '../../fixtures/kernel.ts'

interface Booted {
  readonly kernel: Kernel
  readonly root: Agent
  readonly service: VafService
  readonly close: () => Promise<void>
}

async function loadCollaboration(kernel: Kernel): Promise<void> {
  await kernel.ctx.plugin(LocalFileSystem, { cwd: kernel.scratch })
  await kernel.ctx.plugin(WorkingDirectoryService, { defaultDirectory: kernel.scratch })
  await kernel.ctx.plugin(SubagentRuntime)
  await kernel.ctx.plugin(SpawnInProcess)
  await kernel.ctx.plugin(TeamService)
}

function options(scratch: string, now: () => number = () => 100): VafServiceOptions {
  return {
    dataDir: join(scratch, 'vaf-data'),
    now,
    priceBook: new StaticPriceBook([{
      provider: 'atn-script', model: 'deterministic',
      inputUsdPerMillionTokens: 1, outputUsdPerMillionTokens: 2,
      cacheReadUsdPerMillionTokens: 0, cacheWriteUsdPerMillionTokens: 0,
    }]),
  }
}

async function bootTools(now: () => number = () => 100): Promise<Booted> {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-tools-'))
  const kernel = await bootKernel(scratch, { clock: now })
  try {
    await kernel.ctx.plugin(TypertRegistry)
    await loadCollaboration(kernel)
    await kernel.ctx.plugin(VafPlugin, options(scratch, now))
    await kernel.ctx.plugin(VafTools)
    const root = await createHostAgent(kernel, 'vaf-tools-root')
    const service = kernel.ctx.vaf
    assert.ok(service instanceof VafService)
    await service.ensureAgent(root)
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

function execFor(agent: Agent): ToolRunContext {
  return { agent } as unknown as ToolRunContext
}

function hashOf(content: string) {
  return artifactHash(createHash('sha256').update(content).digest('hex'))
}

function toolCapabilityId(principal: PrincipalId, action: Action, resource: string, caveats: readonly string[]): string {
  return 'vaf:tool-cap:' + createHash('sha256').update(JSON.stringify([principal, action, resource, ...caveats])).digest('hex')
}

async function grant(
  runtime: VafRuntime,
  principal: PrincipalId,
  action: Action,
  resource: string,
  suffix: string,
): Promise<void> {
  const capability: Capability = {
    id: 'test-cap:' + suffix,
    issuer: principalId('vaf-host'),
    principal,
    action,
    resource,
    labels: { confidentiality: 0, integrity: 100 },
    expiresAt: 10_000,
    epoch: 0,
    caveats: [],
  }
  await runtime.commit({
    type: 'capability.issue',
    id: commandId('test-grant:' + suffix),
    at: 100,
    capability,
  }, principalId('vaf-host'))
}

async function createMission(
  service: VafService,
  root: Agent,
  id: string,
  contracts: readonly { id: string; description: string; dependsOn?: readonly string[]; budget: number; deadlineAt: number }[],
): Promise<void> {
  await service.startMission(root, {
    type: 'mission.create',
    id: commandId('test-create:' + id),
    at: 100,
    missionId: missionId(id),
    objective: 'Exercise VAF tools for ' + id,
    successCriteria: 'Evidence is readable only through policy',
    constraints: 'Scripted model only',
    budget: 10,
    deadlineAt: 10_000,
    contracts: contracts.map(contract => ({
      id: contractId(contract.id),
      description: contract.description,
      ...(contract.dependsOn === undefined ? {} : { dependsOn: contract.dependsOn.map(contractId) }),
      budget: contract.budget,
      deadlineAt: contract.deadlineAt,
    })),
  })
}

async function publish(
  service: VafService,
  root: Agent,
  mission: string,
  contract: string,
  content: string,
  suffix: string,
) {
  const hash = hashOf(content)
  const runtime = service.runtime(root.session)
  const principal = principalId(root.id)
  const current = runtime.view().contracts[contract]
  if (current?.status !== 'running' || current.lease?.principal !== principal) {
    await grant(runtime, principal, 'contract.claim', contract, 'claim-' + suffix)
    await runtime.commit({
      type: 'contract.claim',
      id: commandId('test-claim:' + suffix),
      at: service.now(),
      missionId: missionId(mission),
      contractId: contractId(contract),
      leaseMs: 1_000,
    }, principal)
  }
  await service.publishArtifact(root, {
    type: 'artifact.publish',
    id: commandId('test-publish:' + suffix),
    at: 100,
    missionId: missionId(mission),
    contractId: contractId(contract),
    artifactHash: hash,
    labels: { confidentiality: 0, integrity: 0 },
  }, new TextEncoder().encode(content))
  return hash
}

test('registers exactly six VAF model tools and keeps start_mission creation-only', async () => {
  const booted = await bootTools()
  try {
    const { kernel, root, service } = booted
    assert.deepEqual(kernel.ctx.tools.getAll().map(tool => tool.name).filter(name => name.startsWith('vaf_')).sort(), [
      'vaf_publish',
      'vaf_read',
      'vaf_search',
      'vaf_start_mission',
      'vaf_status',
      'vaf_submit',
    ])

    const start = kernel.ctx.tools.get('vaf_start_mission')
    assert.ok(start)
    await start.execute({
      missionId: 'mission-create',
      objective: 'Create a static Contract DAG',
      successCriteria: 'Both Contracts remain open until an explicit runner pass',
      constraints: 'No autonomous expansion during creation',
      budget: 10,
      deadlineAt: 10_000,
      contracts: [
        { id: 'contract-a', description: 'First Contract', budget: 1, deadlineAt: 10_000 },
        { id: 'contract-b', description: 'Dependent Contract', dependsOn: ['contract-a'], budget: 1, deadlineAt: 10_000 },
      ],
    }, execFor(root))

    const snapshot = service.snapshot(root.session)
    assert.equal(snapshot.missions['mission-create']?.objective, 'Create a static Contract DAG')
    assert.equal(snapshot.contracts['contract-a']?.status, 'open')
    assert.equal(snapshot.contracts['contract-b']?.status, 'open')
    assert.deepEqual(snapshot.contracts['contract-b']?.dependsOn, ['contract-a'])
    assert.equal(service.events(root.session, 0).some(event => event.type === 'agent.spawn'), false)
  } finally {
    await booted.close()
  }
})

test('vaf_search returns bounded mission-scoped hits and journals an outbox cursor', async () => {
  const booted = await bootTools()
  try {
    const { kernel, root, service } = booted
    await createMission(service, root, 'mission-search', [
      { id: 'contract-search', description: 'Search evidence', budget: 1, deadlineAt: 10_000 },
    ])
    await createMission(service, root, 'mission-foreign', [
      { id: 'contract-foreign', description: 'Foreign evidence', budget: 1, deadlineAt: 10_000 },
    ])

    const lowHash = await publish(service, root, 'mission-search', 'contract-search', 'needle alpha', 'low')
    const highHash = await publish(service, root, 'mission-search', 'contract-search', 'needle needle beta', 'high')
    const midHash = await publish(service, root, 'mission-search', 'contract-search', 'needle gamma', 'mid')
    const foreignHash = await publish(service, root, 'mission-foreign', 'contract-foreign', 'needle needle foreign', 'foreign')
    const runtime = service.runtime(root.session)
    const principal = principalId(root.id)
    assert.equal(Object.values(runtime.view().capabilities).some(capability => (
      capability.principal === principal && capability.action === 'artifact.search'
    )), false)
    assert.equal(Object.values(runtime.view().capabilities).some(capability => (
      capability.principal === principal && capability.action === 'artifact.read'
    )), false)
    const admitBatch = runtime.admitBatch.bind(runtime)
    const admittedBatches: VafCommand[][] = []
    runtime.admitBatch = async requests => {
      admittedBatches.push(requests.map(request => request.command))
      return admitBatch(requests)
    }

    const search = kernel.ctx.tools.get('vaf_search')
    assert.ok(search)
    const cursor = runtime.events().length
    const hits = await search.execute({
      missionId: 'mission-search', query: 'needle', limit: 1,
    }, execFor(root)) as { artifact: { hash: string }; snippet: string; score: number; closure: { artifacts: { hash: string }[] } }[]

    assert.equal(hits.length, 1)
    assert.equal(hits[0]?.artifact.hash, highHash)
    assert.equal(hits[0]?.score, 2)
    assert.match(hits[0]?.snippet ?? '', /needle/)
    assert.deepEqual(hits[0]?.closure.artifacts.map(artifact => artifact.hash), [highHash])
    assert.equal(hits.some(hit => hit.artifact.hash === foreignHash), false)
    assert.equal(admittedBatches.length, 1)
    assert.deepEqual(admittedBatches[0]?.map(command => command.type), [
      'capability.issue', 'capability.issue', 'capability.issue', 'capability.issue', 'artifact.search',
    ])
    const issued = Object.values(runtime.view().capabilities).filter(capability => (
      capability.principal === principal && ['artifact.search', 'artifact.read'].includes(capability.action)
    ))
    const searchCapability = issued.find(capability => capability.action === 'artifact.search')
    assert.ok(searchCapability)
    assert.equal(searchCapability.issuer, principalId('vaf-host'))
    assert.equal(searchCapability.resource, 'mission-search')
    assert.deepEqual(searchCapability.caveats, ['mission:mission-search'])
    assert.deepEqual(issued.filter(capability => capability.action === 'artifact.read').map(capability => capability.resource).sort(), [
      lowHash, highHash, midHash,
    ].sort())
    assert.equal(issued.some(capability => capability.resource === foreignHash), false)

    const event = runtime.events().at(-1)
    assert.equal(event?.type, 'artifact.search')
    if (event?.type !== 'artifact.search' || event.payload.type !== 'artifact.search') assert.fail('Expected artifact.search event')
    assert.equal(event.payload.limit, 1)
    const outbox = runtime.outboxSince(cursor)
    assert.deepEqual(outbox.map(entry => entry.cursor), Array.from(
      { length: admittedBatches[0]!.length }, (_, index) => cursor + index,
    ))
    assert.equal(outbox.at(-1)?.commandId, event.commandId)

    await search.execute({ missionId: 'mission-search', query: 'no-match', limit: 100 }, execFor(root))
    const capped = runtime.events().at(-1)
    if (capped?.type !== 'artifact.search' || capped.payload.type !== 'artifact.search') assert.fail('Expected capped artifact.search event')
    assert.equal(capped.payload.limit, 20)

    await search.execute({ missionId: 'mission-search', query: 'no-match' }, execFor(root))
    const defaulted = runtime.events().at(-1)
    if (defaulted?.type !== 'artifact.search' || defaulted.payload.type !== 'artifact.search') assert.fail('Expected default-limit artifact.search event')
    assert.equal(defaulted.payload.limit, 20)
  } finally {
    await booted.close()
  }
})

test('runtime search denies a normal Agent without capabilities before reads or disclosure', async () => {
  const booted = await bootTools()
  try {
    const { root, service } = booted
    await createMission(service, root, 'mission-denied', [
      { id: 'contract-denied', description: 'Classified evidence', budget: 1, deadlineAt: 10_000 },
    ])
    const secret = 'classified needle secret'
    const hash = await publish(service, root, 'mission-denied', 'contract-denied', secret, 'denied')
    const runtime = service.runtime(root.session)
    const principal = principalId(root.id)
    assert.equal(Object.values(runtime.view().capabilities).some(capability => (
      capability.principal === principal && ['artifact.search', 'artifact.read'].includes(capability.action)
    )), false)

    const originalGet = runtime.artifacts.get.bind(runtime.artifacts)
    let artifactReads = 0
    runtime.artifacts.get = async (artifactHash, signal) => {
      artifactReads += 1
      return originalGet(artifactHash, signal)
    }
    const eventsBefore = runtime.events()
    const outboxBefore = runtime.outbox()
    const snapshotBefore = runtime.snapshot()
    const command: Extract<VafCommand, { type: 'artifact.search' }> = {
      type: 'artifact.search', id: commandId('direct-runtime-search-denied'), at: 100,
      missionId: missionId('mission-denied'), query: secret, limit: 20,
    }

    await assert.rejects(
      () => runtime.searchArtifacts(command, principal),
      (error: unknown) => {
        assert.ok(error instanceof VafError)
        assert.equal(error.code, 'capability-missing')
        assert.doesNotMatch(error.message, /classified needle secret/)
        return true
      },
    )
    assert.equal(artifactReads, 0)
    assert.deepEqual(runtime.events(), eventsBefore)
    assert.deepEqual(runtime.outbox(), outboxBefore)
    assert.deepEqual(runtime.snapshot(), snapshotBefore)
    assert.equal(runtime.view().artifacts[hash]?.producer, principal)
  } finally {
    await booted.close()
  }
})

test('vaf_search preflight rejection leaves no grants reads or journal effects', async () => {
  const booted = await bootTools()
  try {
    const { kernel, root, service } = booted
    await createMission(service, root, 'mission-search-invalid', [
      { id: 'contract-search-invalid', description: 'Invalid search scope', budget: 1, deadlineAt: 10_000 },
    ])
    await publish(service, root, 'mission-search-invalid', 'contract-search-invalid', 'classified needle secret', 'invalid-search')
    const runtime = service.runtime(root.session)
    const originalGet = runtime.artifacts.get.bind(runtime.artifacts)
    let artifactReads = 0
    runtime.artifacts.get = async (artifactHash, signal) => {
      artifactReads += 1
      return originalGet(artifactHash, signal)
    }
    const eventsBefore = runtime.events()
    const outboxBefore = runtime.outbox()
    const snapshotBefore = runtime.snapshot()
    const search = kernel.ctx.tools.get('vaf_search')
    assert.ok(search)

    await assert.rejects(
      () => search.execute({ missionId: 'mission-search-invalid', query: '   ' }, execFor(root)),
      (error: unknown) => error instanceof VafError && error.code === 'invalid-request',
    )
    assert.equal(artifactReads, 0)
    assert.deepEqual(runtime.events(), eventsBefore)
    assert.deepEqual(runtime.outbox(), outboxBefore)
    assert.deepEqual(runtime.snapshot(), snapshotBefore)
    assert.equal(Object.values(runtime.view().capabilities).some(capability => (
      capability.principal === principalId(root.id) && ['artifact.search', 'artifact.read'].includes(capability.action)
    )), false)
  } finally {
    await booted.close()
  }
})

test('vaf_status scopes contract-only requests and fails closed on ambiguous scopes', async () => {
  const booted = await bootTools()
  try {
    const { kernel, root, service } = booted
    await createMission(service, root, 'mission-status-a', [
      { id: 'contract-status-a', description: 'Unrelated Mission', budget: 1, deadlineAt: 10_000 },
    ])
    await createMission(service, root, 'mission-status-b', [
      { id: 'contract-status-target', description: 'Requested Contract', budget: 1, deadlineAt: 10_000 },
      { id: 'contract-status-sibling', description: 'Sibling Contract budget', budget: 1, deadlineAt: 10_000 },
    ])
    const runtime = service.runtime(root.session)
    for (const [suffix, mission, contract, amount] of [
      ['a', 'mission-status-a', 'contract-status-a', 0.1],
      ['target', 'mission-status-b', 'contract-status-target', 0.2],
      ['sibling', 'mission-status-b', 'contract-status-sibling', 0.3],
    ] as const) {
      await runtime.journal.append({
        type: 'budget.reserve', id: commandId('status-budget-' + suffix), at: 100,
        missionId: missionId(mission), contractId: contractId(contract), amount,
      }, principalId('vaf-host'))
    }
    const status = kernel.ctx.tools.get('vaf_status')
    assert.ok(status)
    const assertTargetOnly = (result: unknown) => {
      const view = result as {
        missions: Record<string, unknown>
        contracts: Record<string, unknown>
        artifacts: Record<string, unknown>
        budget: Record<string, { contractId?: string }>
      }
      assert.deepEqual(Object.keys(view.missions), ['mission-status-b'])
      assert.deepEqual(Object.keys(view.contracts), ['contract-status-target'])
      assert.deepEqual(Object.keys(view.artifacts), [])
      assert.equal(Object.keys(view.budget).length, 1)
      assert.deepEqual(Object.values(view.budget).map(reservation => reservation.contractId), ['contract-status-target'])
    }

    assertTargetOnly(await status.execute({ contractId: 'contract-status-target' }, execFor(root)))
    const observer = Object.values(runtime.view().capabilities).find(capability => (
      capability.principal === principalId(root.id) && capability.action === 'observe'
    ))
    assert.ok(observer)
    assert.deepEqual(observer.caveats, ['mission:mission-status-b'])

    await publish(service, root, 'mission-status-a', 'contract-status-a', 'unrelated leased evidence', 'status-lease-a')
    assert.equal(runtime.view().contracts['contract-status-a']?.lease?.principal, principalId(root.id))
    assertTargetOnly(await status.execute({ contractId: 'contract-status-target' }, execFor(root)))

    const beforeMismatch = runtime.snapshot()
    const eventsBeforeMismatch = runtime.events()
    await assert.rejects(
      () => status.execute({ missionId: 'mission-status-a', contractId: 'contract-status-target' }, execFor(root)),
      (error: unknown) => error instanceof VafError && error.code === 'invalid-request',
    )
    assert.deepEqual(runtime.snapshot(), beforeMismatch)
    assert.deepEqual(runtime.events(), eventsBeforeMismatch)

    const beforeUnknown = runtime.snapshot()
    const eventsBeforeUnknown = runtime.events()
    await assert.rejects(
      () => status.execute({ contractId: 'contract-status-missing' }, execFor(root)),
      (error: unknown) => error instanceof VafError && error.code === 'unknown-resource',
    )
    assert.deepEqual(runtime.snapshot(), beforeUnknown)
    assert.deepEqual(runtime.events(), eventsBeforeUnknown)
  } finally {
    await booted.close()
  }
})

test('vaf_status preauthorizes unscoped observation before Contract probes', async () => {
  const booted = await bootTools()
  try {
    const { kernel, root, service } = booted
    await createMission(service, root, 'mission-status-preauth-a', [
      { id: 'contract-status-preauth-a', description: 'Existing Contract', budget: 1, deadlineAt: 10_000 },
    ])
    await createMission(service, root, 'mission-status-preauth-b', [
      { id: 'contract-status-preauth-b', description: 'Other Mission Contract', budget: 1, deadlineAt: 10_000 },
    ])
    const runtime = service.runtime(root.session)
    const principal = principalId(root.id)
    const resource = 'session:' + root.session.id
    for (const scope of [undefined] as const) {
      const caveats = scope === undefined ? [] : ['mission:' + scope]
      const capabilityId = toolCapabilityId(principal, 'observe', resource, caveats)
      await runtime.commit({
        type: 'capability.issue', id: commandId('status-preauth-capability:' + String(scope)), at: 100,
        capability: {
          id: capabilityId,
          issuer: principalId('vaf-host'), principal, action: 'observe', resource,
          labels: { confidentiality: 0, integrity: 100 }, expiresAt: Number.MAX_SAFE_INTEGER, epoch: 0, caveats,
        },
      }, principalId('vaf-host'))
      await runtime.commit({
        type: 'capability.revoke', id: commandId('status-preauth-revoke:' + String(scope)), at: 100,
        capabilityId, epoch: 0,
      }, principalId('vaf-host'))
    }

    const originalView = runtime.view.bind(runtime)
    let contractReads = 0
    runtime.view = () => {
      const snapshot = originalView()
      return {
        ...snapshot,
        contracts: new Proxy(snapshot.contracts, {
          get(target, property, receiver) {
            if (typeof property === 'string') contractReads += 1
            return Reflect.get(target, property, receiver)
          },
          getOwnPropertyDescriptor(target, property) {
            if (typeof property === 'string') contractReads += 1
            return Reflect.getOwnPropertyDescriptor(target, property)
          },
        }),
      }
    }
    const status = kernel.ctx.tools.get('vaf_status')
    assert.ok(status)
    const before = runtime.snapshot()
    const eventsBefore = runtime.events()
    const budgetBefore = runtime.serializeBudget()
    const denialCodes: string[] = []
    for (const args of [
      { contractId: 'contract-status-preauth-a' },
      { contractId: 'contract-status-preauth-missing' },
    ]) {
      await assert.rejects(status.execute(args, execFor(root)), error => {
        denialCodes.push(error instanceof Error && 'code' in error ? String(error.code) : 'unknown')
        return true
      })
    }
    assert.deepEqual(denialCodes, ['capability-revoked', 'capability-revoked'])
    assert.equal(contractReads, 0, 'observation denial must precede Contract and Mission membership resolution')
    assert.deepEqual(runtime.snapshot(), before)
    assert.deepEqual(runtime.events(), eventsBefore)
    assert.equal(runtime.serializeBudget(), budgetBefore)
  } finally {
    await booted.close()
  }
})

test('vaf_status masks mission-scoped denial for contract-only probes', async () => {
  const booted = await bootTools()
  try {
    const { kernel, root, service } = booted
    await createMission(service, root, 'mission-status-scoped-preauth', [
      { id: 'contract-status-scoped-preauth', description: 'Existing scoped Contract', budget: 1, deadlineAt: 10_000 },
    ])
    const runtime = service.runtime(root.session)
    const principal = principalId(root.id)
    const resource = 'session:' + root.session.id
    for (const [suffix, caveats] of [
      ['broad', []],
      ['scoped', ['mission:mission-status-scoped-preauth']],
    ] as const) {
      const capabilityId = toolCapabilityId(principal, 'observe', resource, caveats)
      await runtime.commit({
        type: 'capability.issue', id: commandId('vaf:tool-grant:' + capabilityId), at: 100,
        capability: {
          id: capabilityId, issuer: principalId('vaf-host'), principal, action: 'observe', resource,
          labels: { confidentiality: 0, integrity: 100 }, expiresAt: Number.MAX_SAFE_INTEGER, epoch: 0, caveats: [...caveats],
        },
      }, principalId('vaf-host'))
      await runtime.commit({
        type: 'capability.revoke', id: commandId('status-scoped-preauth-revoke:' + suffix), at: 100,
        capabilityId, epoch: 0,
      }, principalId('vaf-host'))
    }

    const originalView = runtime.view.bind(runtime)
    let contractReads = 0
    runtime.view = () => {
      const snapshot = originalView()
      return {
        ...snapshot,
        contracts: new Proxy(snapshot.contracts, {
          get(target, property, receiver) {
            if (typeof property === 'string') contractReads += 1
            return Reflect.get(target, property, receiver)
          },
          getOwnPropertyDescriptor(target, property) {
            if (typeof property === 'string') contractReads += 1
            return Reflect.getOwnPropertyDescriptor(target, property)
          },
        }),
      }
    }
    const status = kernel.ctx.tools.get('vaf_status')
    assert.ok(status)
    const before = runtime.snapshot()
    const eventsBefore = runtime.events()
    const denialCodes: string[] = []
    for (const args of [
      { contractId: 'contract-status-scoped-preauth' },
      { contractId: 'contract-status-scoped-preauth-missing' },
      { missionId: 'mission-status-scoped-preauth', contractId: 'contract-status-scoped-preauth-missing' },
    ]) {
      await assert.rejects(status.execute(args, execFor(root)), error => {
        denialCodes.push(error instanceof Error && 'code' in error ? String(error.code) : 'unknown')
        return true
      })
    }
    assert.deepEqual(denialCodes, ['unknown-resource', 'unknown-resource', 'capability-revoked'])
    assert.ok(contractReads > 0, 'caller-supplied scope passes before Contract lookup')
    assert.deepEqual(runtime.snapshot(), before)
    assert.deepEqual(runtime.events(), eventsBefore)
  } finally {
    await booted.close()
  }
})

test('vaf_status masks foreign scoped denial during membership probes', async () => {
  const booted = await bootTools()
  try {
    const { kernel, root, service } = booted
    await createMission(service, root, 'mission-status-foreign-preauth-a', [
      { id: 'contract-status-foreign-preauth-a', description: 'Caller Mission', budget: 1, deadlineAt: 10_000 },
    ])
    await createMission(service, root, 'mission-status-foreign-preauth-b', [
      { id: 'contract-status-foreign-preauth-b', description: 'Foreign Contract', budget: 1, deadlineAt: 10_000 },
    ])
    const runtime = service.runtime(root.session)
    const principal = principalId(root.id)
    const resource = 'session:' + root.session.id
    for (const [mission, revoked] of [
      ['mission-status-foreign-preauth-a', false],
      ['mission-status-foreign-preauth-b', true],
    ] as const) {
      const caveats = ['mission:' + mission]
      const capabilityId = toolCapabilityId(principal, 'observe', resource, caveats)
      await runtime.commit({
        type: 'capability.issue', id: commandId('status-foreign-preauth-capability:' + mission), at: 100,
        capability: {
          id: capabilityId, issuer: principalId('vaf-host'), principal, action: 'observe', resource,
          labels: { confidentiality: 0, integrity: 100 }, expiresAt: Number.MAX_SAFE_INTEGER, epoch: 0, caveats,
        },
      }, principalId('vaf-host'))
      if (revoked) {
        await runtime.commit({
          type: 'capability.revoke', id: commandId('status-foreign-preauth-revoke:' + mission), at: 100,
          capabilityId, epoch: 0,
        }, principalId('vaf-host'))
      }
    }

    const originalView = runtime.view.bind(runtime)
    let contractReads = 0
    runtime.view = () => {
      const snapshot = originalView()
      return {
        ...snapshot,
        contracts: new Proxy(snapshot.contracts, {
          get(target, property, receiver) {
            if (typeof property === 'string') contractReads += 1
            return Reflect.get(target, property, receiver)
          },
          getOwnPropertyDescriptor(target, property) {
            if (typeof property === 'string') contractReads += 1
            return Reflect.getOwnPropertyDescriptor(target, property)
          },
        }),
      }
    }
    const status = kernel.ctx.tools.get('vaf_status')
    assert.ok(status)
    const before = runtime.snapshot()
    const eventsBefore = runtime.events()
    const denialCodes: string[] = []
    for (const contractId of ['contract-status-foreign-preauth-b', 'contract-status-foreign-preauth-missing']) {
      await assert.rejects(status.execute({
        missionId: 'mission-status-foreign-preauth-a', contractId,
      }, execFor(root)), error => {
        denialCodes.push(error instanceof Error && 'code' in error ? String(error.code) : 'unknown')
        return true
      })
    }
    assert.deepEqual(denialCodes, ['unknown-resource', 'unknown-resource'])
    assert.ok(contractReads > 0, 'caller-supplied scope passes before Contract membership resolution')
    assert.deepEqual(runtime.snapshot(), before)
    assert.deepEqual(runtime.events(), eventsBefore)
  } finally {
    await booted.close()
  }
})

test('vaf_status ignores a revoked broad grant when scoped observation is authorized', async () => {
  const booted = await bootTools()
  try {
    const { kernel, root, service } = booted
    await createMission(service, root, 'mission-status-broad-revoked', [
      { id: 'contract-status-broad-revoked', description: 'Scoped authorization remains valid', budget: 1, deadlineAt: 10_000 },
    ])
    await createMission(service, root, 'mission-status-broad-revoked-foreign', [
      { id: 'contract-status-broad-revoked-foreign', description: 'Unresolved foreign Mission', budget: 1, deadlineAt: 10_000 },
    ])
    const runtime = service.runtime(root.session)
    const principal = principalId(root.id)
    const resource = 'session:' + root.session.id
    for (const [suffix, caveats, revoked] of [
      ['broad', [], true],
      ['scoped', ['mission:mission-status-broad-revoked'], false],
    ] as const) {
      const capabilityId = toolCapabilityId(principal, 'observe', resource, caveats)
      await runtime.commit({
        type: 'capability.issue', id: commandId('vaf:tool-grant:' + capabilityId), at: 100,
        capability: {
          id: capabilityId, issuer: principalId('vaf-host'), principal, action: 'observe', resource,
          labels: { confidentiality: 0, integrity: 100 }, expiresAt: Number.MAX_SAFE_INTEGER, epoch: 0, caveats: [...caveats],
        },
      }, principalId('vaf-host'))
      if (revoked) {
        await runtime.commit({
          type: 'capability.revoke', id: commandId('status-broad-revoked:' + suffix), at: 100,
          capabilityId, epoch: 0,
        }, principalId('vaf-host'))
      }
    }
    const status = kernel.ctx.tools.get('vaf_status')
    assert.ok(status)
    const result = await status.execute({ contractId: 'contract-status-broad-revoked' }, execFor(root)) as {
      missions: Record<string, unknown>
      contracts: Record<string, unknown>
    }
    assert.deepEqual(Object.keys(result.missions), ['mission-status-broad-revoked'])
    assert.deepEqual(Object.keys(result.contracts), ['contract-status-broad-revoked'])
    for (const contractId of [
      'contract-status-broad-revoked-missing',
      'contract-status-broad-revoked-foreign',
      'contract-status-broad-revoked-foreign-missing',
    ]) {
      await assert.rejects(
        status.execute({ contractId }, execFor(root)),
        (error: unknown) => error instanceof VafError && error.code === 'unknown-resource',
      )
    }
  } finally {
    await booted.close()
  }
})

test('vaf_status honors leased and prefix-scoped grants despite a revoked broad grant', async () => {
  const booted = await bootTools()
  try {
    const { kernel, root, service } = booted
    await createMission(service, root, 'mission-status-leased-prefix', [
      { id: 'contract-status-leased-prefix', description: 'Leased prefix-authorized Contract', budget: 1, deadlineAt: 10_000 },
    ])
    const runtime = service.runtime(root.session)
    const principal = principalId(root.id)
    const resource = 'session:' + root.session.id
    await grant(runtime, principal, 'contract.claim', contractId('contract-status-leased-prefix'), 'status-leased-prefix-claim')
    await runtime.commit({
      type: 'contract.claim', id: commandId('status-leased-prefix-claim'), at: 100,
      missionId: missionId('mission-status-leased-prefix'), contractId: contractId('contract-status-leased-prefix'), leaseMs: 1_000,
    }, principal)
    for (const [suffix, scope, caveats, revoked] of [
      ['broad', resource, [], true],
      ['prefix', 'session:*', ['mission:mission-status-leased-prefix'], false],
    ] as const) {
      const capabilityId = 'status-leased-prefix-' + suffix
      await runtime.commit({
        type: 'capability.issue', id: commandId('status-leased-prefix-capability:' + suffix), at: 100,
        capability: {
          id: capabilityId, issuer: principalId('vaf-host'), principal, action: 'observe', resource: scope,
          labels: { confidentiality: 0, integrity: 100 }, expiresAt: Number.MAX_SAFE_INTEGER, epoch: 0, caveats: [...caveats],
        },
      }, principalId('vaf-host'))
      if (revoked) {
        await runtime.commit({
          type: 'capability.revoke', id: commandId('status-leased-prefix-revoke:' + suffix), at: 100,
          capabilityId, epoch: 0,
        }, principalId('vaf-host'))
      }
    }
    const status = kernel.ctx.tools.get('vaf_status')
    assert.ok(status)
    for (const args of [{}, { contractId: 'contract-status-leased-prefix' }]) {
      const result = await status.execute(args, execFor(root)) as {
        missions: Record<string, unknown>
        contracts: Record<string, unknown>
      }
      assert.deepEqual(Object.keys(result.missions), ['mission-status-leased-prefix'])
      assert.deepEqual(Object.keys(result.contracts), ['contract-status-leased-prefix'])
    }
  } finally {
    await booted.close()
  }
})

test('vaf_status ignores unrelated revoked observation scopes for authorized requests', async () => {
  const booted = await bootTools()
  try {
    const { kernel, root, service } = booted
    await createMission(service, root, 'mission-status-unrelated-a', [
      { id: 'contract-status-unrelated-a', description: 'Authorized Contract', budget: 1, deadlineAt: 10_000 },
    ])
    await createMission(service, root, 'mission-status-unrelated-b', [
      { id: 'contract-status-unrelated-b', description: 'Unrelated Contract', budget: 1, deadlineAt: 10_000 },
    ])
    const runtime = service.runtime(root.session)
    const principal = principalId(root.id)
    const resource = 'session:' + root.session.id
    for (const [mission, revoked] of [
      ['mission-status-unrelated-a', false],
      ['mission-status-unrelated-b', true],
    ] as const) {
      const caveats = ['mission:' + mission]
      const capabilityId = toolCapabilityId(principal, 'observe', resource, caveats)
      await runtime.commit({
        type: 'capability.issue', id: commandId('vaf:tool-grant:' + capabilityId), at: 100,
        capability: {
          id: capabilityId, issuer: principalId('vaf-host'), principal, action: 'observe', resource,
          labels: { confidentiality: 0, integrity: 100 }, expiresAt: Number.MAX_SAFE_INTEGER, epoch: 0, caveats,
        },
      }, principalId('vaf-host'))
      if (revoked) {
        await runtime.commit({
          type: 'capability.revoke', id: commandId('status-unrelated-revoke:' + mission), at: 100,
          capabilityId, epoch: 0,
        }, principalId('vaf-host'))
      }
    }
    const status = kernel.ctx.tools.get('vaf_status')
    assert.ok(status)
    for (const args of [{ missionId: 'mission-status-unrelated-a' }, { contractId: 'contract-status-unrelated-a' }]) {
      const result = await status.execute(args, execFor(root)) as { missions: Record<string, unknown>; contracts: Record<string, unknown> }
      assert.deepEqual(Object.keys(result.missions), ['mission-status-unrelated-a'])
      assert.deepEqual(Object.keys(result.contracts), ['contract-status-unrelated-a'])
    }
  } finally {
    await booted.close()
  }
})

test('model tools with stable command ids replay committed payloads after clock advance', async (t) => {
  for (const toolName of ['vaf_start_mission', 'vaf_read', 'vaf_search', 'vaf_publish', 'vaf_submit'] as const) {
    await t.test(toolName, async (t) => {
      let now = 100
      const booted = await bootTools(() => now)
      t.after(() => booted.close())
      const { kernel, root, service } = booted
      let args: Record<string, unknown> | undefined

      if (toolName === 'vaf_start_mission') {
        args = {
          missionId: 'mission-tool-retry',
          objective: 'Replay the same Mission command',
          successCriteria: 'No duplicate event is appended',
          constraints: 'Scripted model only',
          budget: 10,
          deadlineAt: 10_000,
          contracts: [{ id: 'contract-tool-retry', description: 'Retry evidence', budget: 1, deadlineAt: 10_000 }],
        }
      } else {
        await createMission(service, root, 'mission-tool-retry', [
          { id: 'contract-tool-retry', description: 'Retry evidence', budget: 1, deadlineAt: 10_000 },
        ])
        const hash = await publish(service, root, 'mission-tool-retry', 'contract-tool-retry', 'needle retry artifact', toolName)
        if (toolName === 'vaf_read') args = { missionId: 'mission-tool-retry', artifactHash: hash }
        if (toolName === 'vaf_search') args = { missionId: 'mission-tool-retry', query: 'needle' }
        if (toolName === 'vaf_publish') {
          args = { missionId: 'mission-tool-retry', contractId: 'contract-tool-retry', content: 'needle retry artifact' }
        }
        if (toolName === 'vaf_submit') args = { missionId: 'mission-tool-retry', contractId: 'contract-tool-retry', artifactHash: hash }
      }

      assert.ok(args)
      const tool = kernel.ctx.tools.get(toolName)
      assert.ok(tool)
      const runtime = service.runtime(root.session)
      const before = runtime.events().length
      const first = await tool.execute(args, execFor(root))
      const committed = runtime.events().slice(before)
      assert.ok(committed.length > 0)

      now = 200
      const second = await tool.execute(args, execFor(root))
      assert.deepEqual(second, first)
      assert.deepEqual(runtime.events().slice(before), committed)
    })
  }
})
