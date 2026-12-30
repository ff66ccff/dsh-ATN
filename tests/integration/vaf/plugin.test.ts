/**
 * VAF Cordis service/model-tool integration tests on the real Harness kernel.
 *
 * @module dsh-atn/tests/integration/vaf/plugin
 */
import { strict as assert } from 'node:assert'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Context, Service } from '@deepseek-ai/cordis'
import TeamService from '@deepseek-ai/dsh-agent-team'
import AgentPreset from '@deepseek-ai/dsh-agent-preset'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import * as SpawnInProcess from '@deepseek-ai/dsh-subagent-spawn-in-process'
import WorkingDirectoryService from '@deepseek-ai/dsh-working-directory'
import type { RemoteAccessBinding } from '@deepseek-ai/dsh-api-remote-access'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { VafPlugin, type VafServiceOptions } from '../../../src/vaf/plugin.ts'
import * as VafTools from '../../../src/vaf/tools.ts'
import {
  VafError,
  commandId,
  missionId,
  principalId,
} from '../../../src/vaf/protocol.ts'
import { bootKernel, createHostAgent, drive, type Kernel } from '../../fixtures/kernel.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    'vaf-plugin-guest': { readonly kind: 'vaf-plugin-guest'; readonly id: string }
  }
}

class FakeSidebar extends Service {
  readonly tabs = new Map<string, unknown>()
  constructor(ctx: Context) { super(ctx, 'betterSidebar') }
  registerTab(descriptor: { id: string }): () => void {
    this.tabs.set(descriptor.id, descriptor)
    return () => { this.tabs.delete(descriptor.id) }
  }
}

async function loadCollaboration(kernel: Kernel): Promise<void> {
  await kernel.ctx.plugin(LocalFileSystem, { cwd: kernel.scratch })
  await kernel.ctx.plugin(WorkingDirectoryService, { defaultDirectory: kernel.scratch })
  await kernel.ctx.plugin(SubagentRuntime)
  await kernel.ctx.plugin(SpawnInProcess)
  await kernel.ctx.plugin(TeamService)
}

function options(scratch: string): VafServiceOptions {
  return { dataDir: join(scratch, 'vaf-data'), now: () => 100 }
}

function missionArgs() {
  return {
    missionId: 'mission-tools', objective: 'Create a VAF Mission', successCriteria: 'Mission and Contract are planned', constraints: 'No autonomous actors',
    budget: 10, deadlineAt: 10_000,
    contracts: [{ id: 'contract-tools', description: 'Publish and submit evidence', budget: 10, deadlineAt: 10_000 }],
  }
}

function projectedHashes(session: { snapshotEvents(): readonly unknown[] }): string[] {
  return session.snapshotEvents().flatMap(event => {
    const candidate = event as { type?: string; data?: { version?: unknown; hash?: unknown } }
    return candidate.type === 'plugin:vaf/mirror' && candidate.data?.version === 1 && typeof candidate.data.hash === 'string'
      ? [candidate.data.hash] : []
  })
}

test('registers six Phase 1 tools and preserves creation, adapter, Remote, and retry contracts', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-plugin-'))
  const kernel = await bootKernel(scratch, { presets: true })
  t.after(async () => {
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await loadCollaboration(kernel)
  await kernel.ctx.plugin(AgentPreset, {
    id: 'vaf', name: 'VAF', description: 'Agent Commonwealth tools',
    plugins: [{ id: 'vaf-tools', name: new URL('../../../src/vaf/tools.ts', import.meta.url).href }],
  })
  await kernel.ctx.plugin(FakeSidebar)
  const sidebar = kernel.ctx.get('betterSidebar') as FakeSidebar
  await kernel.ctx.plugin(VafPlugin, options(scratch))
  await kernel.ctx.plugin(VafTools)
  const root = await createHostAgent(kernel, 'vaf-plugin-root')
  const service = kernel.ctx.vaf
  assert.ok(service instanceof VafPlugin)
  assert.ok(sidebar.tabs.has('vaf'))
  assert.ok(kernel.ctx.typert.local.get('vaf/snapshot'))
  assert.ok(kernel.ctx.typert.local.get('vaf/events'))
  assert.ok(kernel.ctx.typert.local.get('vaf/pause'))
  assert.ok(kernel.ctx.typert.local.get('vaf/cancel'))
  assert.equal(kernel.ctx.typert.local.get('vaf/kill-switch'), undefined)
  assert.ok(kernel.ctx.typert.local.get('vaf/create-mission'))
  assert.ok(kernel.ctx.typert.local.get('vaf/retry'))
  assert.ok(kernel.ctx.typert.local.get('vaf/approve'))
  assert.ok(kernel.ctx.typert.local.get('vaf/workflows'))
  assert.deepEqual(remoteMethods(service).map(method => method.method).sort(), [
    'approve', 'cancel', 'createMission', 'events', 'pause', 'retry', 'snapshot', 'workflows',
  ])
  assert.equal('runUntilIdle' in service, false)
  assert.equal('killSwitch' in service, false)
  assert.deepEqual(kernel.ctx.tools.getAll().map(tool => tool.name).filter(name => name.startsWith('vaf_')).sort(), [
    'vaf_publish', 'vaf_read', 'vaf_search', 'vaf_start_mission', 'vaf_status', 'vaf_submit',
  ])
  await kernel.ctx.agentTeams.setEnabled(root, true)
  await service.ensureAgent(root)
  const runtime = service.runtime(root.session)
  const admitBatch = runtime.admitBatch.bind(runtime)
  const admittedBatches: string[][] = []
  runtime.admitBatch = async requests => {
    admittedBatches.push(requests.map(request => request.command.type))
    return admitBatch(requests)
  }

  kernel.model.enqueue(root.id, [{ tool: 'vaf_start_mission', args: missionArgs() }])
  await drive(root, 'start the VAF Mission')
  const snapshot = service.snapshot(root.session)
  assert.equal(snapshot.missions['mission-tools']?.status, 'planning')
  assert.equal(snapshot.contracts['contract-tools']?.status, 'open')
  assert.deepEqual(snapshot.artifacts, {})
  assert.deepEqual(snapshot.attestations, {})
  assert.deepEqual(snapshot.budget, {})
  assert.equal(runtime.events().some(event => event.payload.type === 'agent.spawn'), false)
  assert.deepEqual(runtime.events().slice(-2).map(event => event.payload.type), ['capability.issue', 'mission.create'])
  assert.deepEqual(admittedBatches, [['capability.issue', 'mission.create']])
  assert.equal(service.adapter(root.session).principalOf(root).id, principalId(root.id))
  assert.equal((await kernel.ctx.agentTeams.listTasks(root)).length, 0)
  assert.deepEqual(projectedHashes(root.session), runtime.events().map(event => event.hash))
  assert.deepEqual(service.snapshot(root.session), snapshot)

  await service.runtime(root.session).commit({
    type: 'principal.register', id: commandId('register-forged'), at: 100,
    principal: { id: principalId('forged-agent'), kind: 'agent', displayName: 'Forged', epoch: 0 },
  }, principalId('vaf-host'))
  const before = service.snapshot(root.session)
  await assert.rejects(service.runtime(root.session).commit({
    type: 'mission.create', id: commandId('forged-mission'), at: 100,
    missionId: missionId('forged'), objective: 'x', successCriteria: 'x', constraints: 'x', budget: 1, deadlineAt: 1_000, contracts: [],
  }, principalId('forged-agent')), (error: unknown) => error instanceof VafError && error.code === 'capability-missing')
  assert.deepEqual(service.snapshot(root.session), before)

  const descriptor = kernel.ctx.typert.local.get('vaf/snapshot')
  assert.equal(descriptor?.service, 'vaf')
  assert.equal(descriptor?.namespace, 'vaf')
  assert.equal(descriptor?.method, 'snapshot')
  assert.deepEqual(descriptor?.parameters.map(parameter => parameter.name), ['sessionId'])

  const owner = new Peer(kernel.ctx, { principal: { kind: 'owner' } })
  const guestPrincipal = { kind: 'vaf-plugin-guest' as const, id: 'guest' }
  const guest = new Peer(kernel.ctx, { principal: guestPrincipal })
  const resource = { kind: 'vaf-observation' as const, id: 'vaf-observation:' + root.id }
  kernel.ctx.remoteAccess.registerPolicy('vaf-plugin-guest', {
    bindings: () => [{
      role: { name: 'vaf-observer', resource: 'vaf-observation', actions: ['vaf/snapshot'] },
      resource,
    }] as RemoteAccessBinding[],
  })
  assert.equal(kernel.ctx.remoteAccess.decide({
    principal: guestPrincipal, action: 'vaf/snapshot', resources: [resource],
  }).kind, 'allow')
  const invoke = (peer: Peer, method: string, args: Record<string, unknown>) => kernel.ctx.typertGateway.invoke({
    peer, namespace: 'vaf', method, args, signal: new AbortController().signal,
  })
  const beforeRemote = service.snapshot(root.session)
  assert.deepEqual(await invoke(owner, 'snapshot', { sessionId: root.id }), beforeRemote)
  await assert.rejects(
    invoke(guest, 'snapshot', { sessionId: root.id }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'unknown-resource',
  )
  assert.deepEqual(service.snapshot(root.session), beforeRemote)

  const signal = new AbortController().signal
  const remoteInput = {
    missionId: 'mission-remote', objective: 'Remote control', successCriteria: 'Idempotent', constraints: 'No actors', budget: 1, deadlineAt: 10_000, contracts: [],
  }
  const created = await service.createMission(root.id, remoteInput, signal)
  assert.deepEqual(await service.createMission(root.id, remoteInput, signal), created)
  await service.pause(root.id, 'mission-remote', signal)
  await service.pause(root.id, 'mission-remote', signal)
  await service.cancel(root.id, 'mission-remote', signal)
  await service.cancel(root.id, 'mission-remote', signal)
  const beforeRetry = service.snapshot(root.session)
  await assert.rejects(
    service.retry(root.id, 'mission-remote', signal),
    (error: unknown) => error instanceof VafError && error.code === 'invalid-transition',
  )
  assert.deepEqual(service.snapshot(root.session), beforeRetry)

  await runtime.commit({
    type: 'capability.issue', id: commandId('workflow-propose-cap'), at: 100,
    capability: {
      id: 'workflow-propose-cap', issuer: principalId('vaf-host'), principal: principalId('vaf-host'), action: 'workflow.propose', resource: 'mission-tools',
      labels: { confidentiality: 0, integrity: 100 }, expiresAt: 10_000, epoch: 0, caveats: [],
    },
  }, principalId('vaf-host'))
  await runtime.commit({
    type: 'workflow.propose', id: commandId('workflow-propose'), at: 100, missionId: missionId('mission-tools'),
    payload: { proposalId: 'proposal-1', change: 'test' },
  }, principalId('vaf-host'))
  assert.deepEqual(service.workflows(root.session).map(view => [view.proposalId, view.status]), [['proposal-1', 'pending']])
  const approved = await service.approve(root.id, 'mission-tools', 'proposal-1', signal)
  assert.deepEqual(await service.approve(root.id, 'mission-tools', 'proposal-1', signal), approved)
  assert.deepEqual(service.workflows(root.session).map(view => [view.proposalId, view.status]), [['proposal-1', 'approved']])
  await assert.rejects(service.approve(root.id, 'mission-tools', 'missing', signal), (error: unknown) => error instanceof VafError && error.code === 'invalid-transition')

  assert.deepEqual(projectedHashes(root.session), runtime.events().map(event => event.hash))
  assert.deepEqual(service.snapshot(root.session), runtime.snapshot())

  await service.dispose()
  assert.equal(sidebar.tabs.has('vaf'), false)
  assert.equal(kernel.ctx.typert.local.get('vaf/snapshot'), undefined)
  assert.equal(Object.hasOwn(kernel.ctx.sessionProjections.snapshot(root.session).values, 'vaf'), false)

})
