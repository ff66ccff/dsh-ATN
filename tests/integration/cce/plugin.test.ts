/**
 * CCE Cordis service integration tests: real Harness kernel, Typert Gateway,
 * Session isolation, owner-only observation, live-Agent admission, recovery,
 * settlement, and disposal.
 *
 * @module dsh-atn/tests/integration/cce/plugin
 */

import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { Agent } from '@deepseek-ai/dsh-agent'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import type { RemoteAccessBinding } from '@deepseek-ai/dsh-api-remote-access'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import CcePlugin, { CceService } from '../../../src/cce/plugin.ts'
import { CceDshAdapter } from '../../../src/cce/dsh-adapter.ts'
import { cceEvidenceDomain } from '../../../src/cce/evidence.ts'
import {
  CceError,
  artifactHash,
  commandId,
  contractId,
  missionId,
  principalId,
  type Action,
  type CceCommand,
  type CceErrorCode,
  type Principal,
} from '../../../src/cce/protocol.ts'
import { CceRuntime } from '../../../src/cce/runtime.ts'
import { bootKernel, createHostAgent, type Kernel } from '../../fixtures/kernel.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    'cce-plugin-guest': { readonly kind: 'cce-plugin-guest'; readonly id: string }
  }
}

const host: Principal = { id: principalId('host'), kind: 'human', displayName: 'Host', epoch: 0 }
const permissiveLabels = { confidentiality: 0, integrity: 100 }

function hasErrorCode(code: CceErrorCode): (error: unknown) => boolean {
  return (error) => {
    assert.ok(error instanceof Error && 'code' in error)
    assert.equal(error.code, code)
    return true
  }
}

function registerCommand(principal: Principal, id: string): Extract<CceCommand, { type: 'principal.register' }> {
  return { type: 'principal.register', id: commandId(id), at: 0, principal }
}

function makeMission(overrides: Partial<Extract<CceCommand, { type: 'mission.create' }>> = {}): Extract<CceCommand, { type: 'mission.create' }> {
  return {
    type: 'mission.create',
    id: commandId('command-mission'),
    at: 0,
    missionId: missionId('mission-1'),
    objective: 'Ship the CCE host service',
    successCriteria: 'Owner reads and live-Agent commands work',
    constraints: 'No paid model calls',
    budget: 100,
    deadlineAt: 1_000,
    contracts: [{
      id: contractId('contract-1'),
      description: 'Implement the host service',
      budget: 100,
      deadlineAt: 1_000,
    }],
    ...overrides,
  }
}

async function grant(runtime: CceRuntime, principal: Principal, action: Action, resource: string, id: string): Promise<void> {
  await runtime.admit({
    type: 'capability.issue',
    id: commandId(id),
    at: 0,
    capability: {
      id,
      issuer: host.id,
      principal: principal.id,
      action,
      resource,
      labels: permissiveLabels,
      expiresAt: 1_000,
      epoch: principal.epoch,
      caveats: [],
    },
  }, host.id)
}

interface Booted {
  readonly kernel: Kernel
  readonly root: Agent
  readonly service: CceService
  readonly runtime: CceRuntime
  readonly adapter: CceDshAdapter
  readonly fiber: Awaited<ReturnType<Kernel['ctx']['plugin']>>
  readonly owner: Peer
  readonly close: () => Promise<void>
}

async function bootPlugin(): Promise<Booted> {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-cce-plugin-'))
  const kernel = await bootKernel(scratch, { clock: () => 100 })
  try {
    await kernel.ctx.plugin(TypertRegistry)
    await kernel.ctx.plugin(RemoteAccess)
    await kernel.ctx.plugin(TypertGateway)
    const owner = new Peer(kernel.ctx, { principal: { kind: 'owner' } })
    const root = await createHostAgent(kernel, 'cce-plugin-root')
    const fiber = await kernel.ctx.plugin(CcePlugin, { now: () => 100 })
    const service = kernel.ctx.cce
    assert.ok(service instanceof CceService)
    assert.ok(service instanceof CcePlugin)
    assert.equal(service.name, 'cce')

    const rootPrincipal = await service.ensureAgent(root)
    assert.equal(rootPrincipal.id, principalId(root.id))
    assert.equal(rootPrincipal.kind, 'agent')
    assert.equal(rootPrincipal.epoch, 0)
    assert.ok(service.hasContext(root.session))
    assert.ok(service.runtime(root.session) instanceof CceRuntime)
    assert.ok(service.adapter(root.session) instanceof CceDshAdapter)

    return {
      kernel,
      root,
      service,
      runtime: service.runtime(root.session),
      adapter: service.adapter(root.session),
      fiber,
      owner,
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

test('assembles the cce service and delegates Session reads/admit/settle to its context', async () => {
  const booted = await bootPlugin()
  try {
    const { kernel, root, service, runtime } = booted
    await service.attach(root.session)
    assert.deepEqual(service.snapshot(root.session), runtime.snapshot())
    assert.deepEqual(service.events(root.session, 1), runtime.eventsSince(1))

    const mission = makeMission()
    const admission = await service.admit(root, mission)
    const rootPrincipal = service.adapter(root.session).principalOf(root)
    assert.equal(admission.event.actor, rootPrincipal.id)
    assert.equal(admission.event.at, 100)
    assert.equal(service.snapshot(root.session).missions['mission-1']?.objective, mission.objective)

    const reservation = await service.admit(root, {
      type: 'budget.reserve',
      id: commandId('command-reserve'),
      at: 0,
      missionId: missionId('mission-1'),
      amount: 10,
    })
    const reservationId = `reservation-${reservation.event.id}`
    await grant(runtime, host, 'budget.settle', reservationId, 'grant-settle')
    const settled = await service.settle(root, {
      type: 'budget.settle',
      id: commandId('command-settle'),
      at: 0,
      reservationId,
      outcome: 'completed',
      usage: { inputTokens: 7, outputTokens: 3, amount: 0.25 },
    }, host.id)
    assert.equal(settled.event.actor, host.id)
    assert.equal(settled.event.payload.type, 'budget.settle')
    assert.equal(service.snapshot(root.session).budget[reservationId]?.state, 'settled')
    assert.deepEqual(service.snapshot(root.session), runtime.snapshot())
    assert.equal(service.events(root.session, 0).length, runtime.eventsSince(0).length)
    assert.equal(kernel.model.requests.length, 0)
  } finally {
    await booted.close()
  }
})

test('settle validates the host actor and lazily issues a stable exact budget.settle capability', async () => {
  const { root, service, close } = await bootPlugin()
  try {
    await service.admit(root, makeMission())
    const reservation = await service.admit(root, {
      type: 'budget.reserve',
      id: commandId('command-reserve-auto-settle'),
      at: 0,
      missionId: missionId('mission-1'),
      amount: 10,
    })
    const reservationId = `reservation-${reservation.event.id}`
    const command = {
      type: 'budget.settle' as const,
      id: commandId('command-settle-auto'),
      at: 0,
      reservationId,
      outcome: 'completed' as const,
      usage: { inputTokens: 7, outputTokens: 3, amount: 0.25 },
    }
    assert.equal(Object.values(service.snapshot(root.session).capabilities)
      .some(capability => capability.action === 'budget.settle' && capability.resource === reservationId), false)

    const settled = await service.settle(root, command, host.id)
    assert.equal(settled.event.actor, host.id)
    assert.equal(service.snapshot(root.session).budget[reservationId]?.state, 'settled')
    const capability = service.snapshot(root.session).capabilities[`baseline:${host.id}:budget.settle:${reservationId}`]
    assert.ok(capability)
    assert.equal(capability.issuer, host.id)
    assert.equal(capability.principal, host.id)
    assert.equal(capability.action, 'budget.settle')
    assert.equal(capability.resource, reservationId)

    const eventCount = service.snapshot(root.session).eventCount
    const repeated = await service.settle(root, command, host.id)
    assert.deepEqual(repeated.event, settled.event)
    assert.equal(service.snapshot(root.session).eventCount, eventCount)

    const secondReservation = await service.admit(root, {
      type: 'budget.reserve',
      id: commandId('command-reserve-invalid-actor'),
      at: 0,
      missionId: missionId('mission-1'),
      amount: 1,
    })
    const secondReservationId = `reservation-${secondReservation.event.id}`
    const rootPrincipal = service.adapter(root.session).principalOf(root)
    await assert.rejects(() => service.settle(root, {
      type: 'budget.settle',
      id: commandId('command-settle-invalid-actor'),
      at: 0,
      reservationId: secondReservationId,
      outcome: 'unknown',
    }, rootPrincipal.id), hasErrorCode('invalid-request'))
    await assert.rejects(() => service.settle(root, {
      type: 'budget.settle',
      id: commandId('command-settle-missing-actor'),
      at: 0,
      reservationId: secondReservationId,
      outcome: 'unknown',
    }, principalId('missing-host')), hasErrorCode('not-live-principal'))
    assert.equal(service.snapshot(root.session).budget[secondReservationId]?.state, 'reserved')
    assert.equal(Object.values(service.snapshot(root.session).capabilities)
      .some(capability => capability.action === 'budget.settle' && capability.resource === secondReservationId), false)
  } finally {
    await close()
  }
})

test('a rejected first settlement leaves no identity, capability, event, or Session effects', async () => {
  const booted = await bootPlugin()
  try {
    const { kernel, service } = booted
    const fresh = await createHostAgent(kernel, 'cce-plugin-rejected-first-settlement')
    await service.attach(fresh.session)
    const before = service.snapshot(fresh.session)
    const beforeEvents = service.events(fresh.session, 0)
    const beforeSeq = fresh.session.seq

    await assert.rejects(() => service.settle(fresh, {
      type: 'budget.settle',
      id: commandId('command-rejected-first-settlement'),
      at: 0,
      reservationId: 'missing-reservation',
      outcome: 'unknown',
    }, principalId('missing-host')), hasErrorCode('not-live-principal'))

    assert.deepEqual(service.snapshot(fresh.session), before)
    assert.deepEqual(service.events(fresh.session, 0), beforeEvents)
    assert.equal(fresh.session.seq, beforeSeq)
  } finally {
    await booted.close()
  }
})

test('modelStatus returns only model-safe fields and enforces observe revocation', async () => {
  const { root, service, runtime, close } = await bootPlugin()
  try {
    await service.admit(root, makeMission())
    const status = await service.modelStatus(root)
    assert.deepEqual(Object.keys(status).sort(), ['budget', 'contracts', 'missions'])
    const full = service.snapshot(root.session)
    assert.deepEqual(status.missions, full.missions)
    assert.deepEqual(status.contracts, full.contracts)
    assert.deepEqual(status.budget, full.budget)
    for (const forbidden of ['artifacts', 'attestations', 'provenance', 'capabilities', 'principals']) {
      assert.equal(Object.hasOwn(status, forbidden), false)
    }

    const principal = service.adapter(root.session).principalOf(root)
    const observeId = `baseline:${principal.id}:observe:session:${root.session.id}`
    const observe = full.capabilities[observeId]
    assert.ok(observe)
    assert.equal(observe.action, 'observe')
    assert.equal(observe.resource, `session:${root.session.id}`)
    await runtime.admit({
      type: 'capability.revoke',
      id: commandId('command-revoke-observe'),
      at: 0,
      capabilityId: observeId,
      epoch: 0,
    }, host.id)
    await assert.rejects(() => service.modelStatus(root), hasErrorCode('capability-revoked'))
  } finally {
    await close()
  }
})

test('publishArtifact derives labels after authorization and ignores model labels', async () => {
  const { root, service, close } = await bootPlugin()
  try {
    await service.admit(root, makeMission())
    const bytes = new TextEncoder().encode('host-derived labels')
    const hash = artifactHash(createHash('sha256').update(bytes).digest('hex'))
    const admission = await service.publishArtifact(root, {
      type: 'artifact.publish',
      id: commandId('command-publish-host-derived-labels'),
      at: 0,
      missionId: missionId('mission-1'),
      contractId: contractId('contract-1'),
      artifactHash: hash,
      labels: { confidentiality: 9, integrity: 9 },
    }, bytes)
    const expectedLabels = { confidentiality: 0, integrity: 0 }
    const payload = admission.event.payload
    assert.ok(payload.type === 'artifact.publish')
    assert.deepEqual(payload.labels, expectedLabels)
    assert.deepEqual(service.snapshot(root.session).artifacts[hash]?.labels, expectedLabels)
  } finally {
    await close()
  }
})

test('local Session reads do not mirror partial bootstrap while admission is in progress', async () => {
  const booted = await bootPlugin()
  try {
    const { kernel, service } = booted
    const fresh = await createHostAgent(kernel, 'cce-plugin-partial-bootstrap-read')
    await service.attach(fresh.session)
    const before = service.snapshot(fresh.session)
    const beforeSeq = fresh.session.seq
    const runtime = service.runtime(fresh.session) as CceRuntime & { journal: { append: CceRuntime['admit'] } }
    const journal = (runtime as unknown as { journal: { append: (...args: any[]) => Promise<unknown> } }).journal
    const append = journal.append.bind(journal)
    let reachedCapability!: () => void
    let releaseCapability!: () => void
    const atCapability = new Promise<void>(resolve => { reachedCapability = resolve })
    const capabilityGate = new Promise<void>(resolve => { releaseCapability = resolve })
    journal.append = async (command: CceCommand, actor: Parameters<typeof append>[1]) => {
      if (command.type === 'capability.issue') {
        reachedCapability()
        await capabilityGate
      }
      return append(command, actor)
    }

    const admission = service.admit(fresh, makeMission({
      id: commandId('command-partial-bootstrap-read'),
      missionId: missionId('mission-partial-bootstrap-read'),
      contracts: [],
    }))
    await atCapability
    const snapshotDuringAdmission = service.snapshot(fresh.session)
    const eventsDuringAdmission = service.events(fresh.session, 0)
    const seqDuringAdmission = fresh.session.seq
    releaseCapability()
    await admission

    assert.deepEqual(snapshotDuringAdmission, before)
    assert.deepEqual(eventsDuringAdmission, [])
    assert.equal(seqDuringAdmission, beforeSeq)
    assert.deepEqual(Object.keys(service.snapshot(fresh.session).missions), ['mission-partial-bootstrap-read'])
    assert.deepEqual(service.events(fresh.session, 0), service.runtime(fresh.session).eventsSince(0))
  } finally {
    await booted.close()
  }
})

test('a rejected first Mission admission leaves no identity, capability, event, or Session effects', async () => {
  const booted = await bootPlugin()
  try {
    const { kernel, service } = booted
    const fresh = await createHostAgent(kernel, 'cce-plugin-rejected-first-admission')
    await service.attach(fresh.session)
    const before = service.snapshot(fresh.session)
    const beforeEvents = service.events(fresh.session, 0)
    const beforeSeq = fresh.session.seq

    await assert.rejects(() => service.admit(fresh, makeMission({
      id: commandId('command-rejected-first-admission'),
      missionId: missionId('mission-rejected-first-admission'),
      contracts: [{
        id: contractId('contract-rejected-first-admission'),
        description: 'Invalid dependency must be refused before bootstrap',
        dependsOn: [contractId('missing-dependency')],
        budget: 1,
        deadlineAt: 1_000,
      }],
    })), hasErrorCode('invalid-request'))

    assert.deepEqual(service.snapshot(fresh.session), before)
    assert.deepEqual(service.events(fresh.session, 0), beforeEvents)
    assert.equal(fresh.session.seq, beforeSeq)
  } finally {
    await booted.close()
  }
})

test('a rejected publish with an unknown input leaves no baseline capabilities or journal effects', async () => {
  const booted = await bootPlugin()
  try {
    const { kernel, root, service } = booted
    await service.admit(root, makeMission())
    const before = service.snapshot(root.session)
    const beforeEvents = service.events(root.session, 0)
    const beforeSeq = root.session.seq
    const content = new TextEncoder().encode('must not persist after rejected publish')
    const hash = artifactHash(createHash('sha256').update(content).digest('hex'))

    await assert.rejects(() => service.publishArtifact(root, {
      type: 'artifact.publish',
      id: commandId('command-rejected-unknown-input'),
      at: 0,
      missionId: missionId('mission-1'),
      contractId: contractId('contract-1'),
      artifactHash: hash,
      labels: { confidentiality: 0, integrity: 0 },
      inputs: [artifactHash('f'.repeat(64))],
    }, content), hasErrorCode('label-denied'))

    assert.deepEqual(service.snapshot(root.session), before)
    assert.deepEqual(service.events(root.session, 0), beforeEvents)
    assert.equal(root.session.seq, beforeSeq)

    await service.dispose()
    const domain = await kernel.ctx.storageDomain.open(cceEvidenceDomain)
    const sessionKey = createHash('sha256').update(root.session.id, 'utf8').digest('hex')
    assert.equal(domain.table('artifacts').get(`${sessionKey}${hash}`), undefined)
    await domain.close()
  } finally {
    await booted.close()
  }
})

test('a rejected publish with mismatched bytes leaves no baseline capability or storage effects', async () => {
  const booted = await bootPlugin()
  try {
    const { kernel, root, service } = booted
    await service.admit(root, makeMission())
    const before = service.snapshot(root.session)
    const beforeSeq = root.session.seq
    const wrongBytes = new TextEncoder().encode('bytes do not match the declared hash')
    const declaredHash = artifactHash('f'.repeat(64))

    await assert.rejects(() => service.publishArtifact(root, {
      type: 'artifact.publish',
      id: commandId('command-rejected-hash-mismatch'),
      at: 0,
      missionId: missionId('mission-1'),
      contractId: contractId('contract-1'),
      artifactHash: declaredHash,
      labels: { confidentiality: 0, integrity: 0 },
    }, wrongBytes), hasErrorCode('invalid-request'))

    assert.deepEqual(service.snapshot(root.session), before)
    assert.equal(root.session.seq, beforeSeq)
    await service.dispose()
    const domain = await kernel.ctx.storageDomain.open(cceEvidenceDomain)
    const sessionKey = createHash('sha256').update(root.session.id, 'utf8').digest('hex')
    assert.equal(domain.table('artifacts').get(`${sessionKey}${declaredHash}`), undefined)
    await domain.close()
  } finally {
    await booted.close()
  }
})

test('idempotent and conflicting service replays do not issue new baseline capabilities', async () => {
  const booted = await bootPlugin()
  try {
    const { root, service } = booted
    const command = makeMission()
    const first = await service.admit(root, command)
    const before = service.snapshot(root.session)
    const replay = await service.admit(root, { ...command, at: 900 })
    assert.deepEqual(replay.event, first.event)
    assert.deepEqual(service.snapshot(root.session), before)
    assert.deepEqual(service.events(root.session, 0), service.runtime(root.session).eventsSince(0))

    await assert.rejects(() => service.admit(root, {
      ...command,
      objective: 'Conflicting business payload',
      at: 0,
    }), hasErrorCode('idempotency-conflict'))
    assert.deepEqual(service.snapshot(root.session), before)
  } finally {
    await booted.close()
  }
})

test('ensureAgent registers the live principal and commands receive exact baseline capabilities', async () => {
  const booted = await bootPlugin()
  const { root, service } = booted
  try {
    const principal = service.adapter(root.session).principalOf(root)
    const before = service.snapshot(root.session)
    assert.deepEqual(before.principals[principal.id], principal)
    assert.equal(service.activeMission(root.session), undefined)

    assert.equal(Object.values(before.capabilities).some(capability => capability.principal === principal.id), false)

    await service.admit(root, makeMission())
    const afterCommand = service.snapshot(root.session)
    const capabilities = Object.values(afterCommand.capabilities)
      .filter(capability => capability.principal === principal.id)
    assert.deepEqual(capabilities.map(capability => [capability.action, capability.resource]), [
      ['mission.create', 'mission-1'],
    ])
    for (const capability of capabilities) {
      assert.equal(capability.issuer, host.id)
      assert.equal(capability.epoch, principal.epoch)
      assert.deepEqual(capability.labels, permissiveLabels)
      assert.ok(capability.expiresAt > 100)
    }

    await service.ensureAgent(root)
    assert.equal(service.snapshot(root.session).eventCount, afterCommand.eventCount)
    assert.deepEqual(service.snapshot(root.session), afterCommand)
  } finally {
    await booted.close()
  }
})

test('keeps journals, evidence, runtimes, adapters, and missions isolated per root Session', async () => {
  const booted = await bootPlugin()
  try {
    const { kernel, root, service } = booted
    const second = await createHostAgent(kernel, 'cce-plugin-second')
    assert.equal(service.hasContext(second.session), false)
    assert.equal(service.activeMission(second.session), undefined)

    const firstPrincipal = await service.ensureAgent(root)
    const secondPrincipal = await service.ensureAgent(second)
    assert.equal(service.hasContext(second.session), true)
    assert.notEqual(service.runtime(root.session), service.runtime(second.session))
    assert.notEqual(service.adapter(root.session), service.adapter(second.session))

    await service.admit(root, makeMission())
    await service.admit(second, makeMission({
      id: commandId('command-mission-2'),
      missionId: missionId('mission-2'),
      contracts: [{ id: contractId('contract-2'), description: 'Second Session contract', budget: 100, deadlineAt: 1_000 }],
    }))
    assert.deepEqual(Object.keys(service.snapshot(root.session).missions), ['mission-1'])
    assert.deepEqual(Object.keys(service.snapshot(second.session).missions), ['mission-2'])
    assert.equal(service.activeMission(root.session)?.id, 'mission-1')
    assert.equal(service.activeMission(second.session)?.id, 'mission-2')

    const bytes = new TextEncoder().encode('identical evidence in isolated Sessions')
    const hash = artifactHash(createHash('sha256').update(bytes).digest('hex'))
    await service.publishArtifact(root, {
      type: 'artifact.publish',
      id: commandId('command-publish-1'),
      at: 0,
      missionId: missionId('mission-1'),
      contractId: contractId('contract-1'),
      artifactHash: hash,
      labels: { confidentiality: 0, integrity: 0 },
    }, bytes)
    await service.publishArtifact(second, {
      type: 'artifact.publish',
      id: commandId('command-publish-2'),
      at: 0,
      missionId: missionId('mission-2'),
      contractId: contractId('contract-2'),
      artifactHash: hash,
      labels: { confidentiality: 0, integrity: 0 },
    }, bytes)

    const derivedBytes = new TextEncoder().encode('derived evidence')
    const derivedHash = artifactHash(createHash('sha256').update(derivedBytes).digest('hex'))
    await service.publishArtifact(root, {
      type: 'artifact.publish',
      id: commandId('command-publish-derived'),
      at: 0,
      missionId: missionId('mission-1'),
      contractId: contractId('contract-1'),
      artifactHash: derivedHash,
      labels: { confidentiality: 0, integrity: 0 },
      inputs: [hash],
    }, derivedBytes)
    const readCapability = Object.values(service.snapshot(root.session).capabilities)
      .find(capability => capability.action === 'artifact.read' && capability.resource === hash)
    assert.ok(readCapability)
    assert.equal(readCapability.principal, firstPrincipal.id)
    assert.equal(readCapability.issuer, host.id)

    const first = service.snapshot(root.session)
    const secondSnapshot = service.snapshot(second.session)
    assert.equal(first.artifacts[hash]?.producer, firstPrincipal.id)
    assert.equal(secondSnapshot.artifacts[hash]?.producer, secondPrincipal.id)
    assert.equal(first.artifacts[hash]?.producer === secondSnapshot.artifacts[hash]?.producer, false)
    assert.deepEqual(Object.keys(first.missions), ['mission-1'])
    assert.deepEqual(Object.keys(secondSnapshot.missions), ['mission-2'])
  } finally {
    await booted.close()
  }
})

test('restart recovers one Session journal and continues event ids and hash chain', async () => {
  const booted = await bootPlugin()
  try {
    const { kernel, root, service, fiber } = booted
    await service.admit(root, makeMission())
    const before = service.snapshot(root.session)
    const beforeEvents = service.events(root.session, 0)
    assert.ok(before.lastHash)

    await fiber.dispose()
    assert.equal(service.hasContext(root.session), false)

    const restartedFiber = await kernel.ctx.plugin(CcePlugin, { now: () => 100 })
    const restarted = kernel.ctx.cce
    assert.ok(restarted instanceof CceService)
    assert.notEqual(restarted, service)
    assert.equal(restarted.hasContext(root.session), false)

    await restarted.attach(root.session)
    assert.equal(restarted.hasContext(root.session), true)
    assert.deepEqual(restarted.snapshot(root.session), before)
    assert.deepEqual(restarted.events(root.session, 0), beforeEvents)

    await restarted.ensureAgent(root)
    assert.equal(restarted.snapshot(root.session).eventCount, before.eventCount)
    const next = await restarted.admit(root, makeMission({
      id: commandId('command-mission-after-restart'),
      missionId: missionId('mission-after-restart'),
      contracts: [],
    }))
    const recoveredEvents = restarted.events(root.session, 0)
    const capabilityEvent = recoveredEvents.at(-2)
    assert.ok(capabilityEvent)
    assert.equal(capabilityEvent.id, `event-${before.eventCount + 1}`)
    assert.equal(capabilityEvent.previousHash, before.lastHash)
    assert.equal(next.event.id, `event-${before.eventCount + 2}`)
    assert.equal(next.event.previousHash, capabilityEvent.hash)
    assert.equal(restarted.snapshot(root.session).lastHash, next.event.hash)
    await restartedFiber.dispose()
  } finally {
    await booted.close()
  }
})

test('registers strict owner-only cce/snapshot with unified unknown-resource denials', async () => {
  const { kernel, root, service, runtime, owner, close } = await bootPlugin()
  try {
    const descriptor = kernel.ctx.typert.local.get('cce/snapshot')
    assert.ok(descriptor)
    assert.equal(descriptor.service, 'cce')
    assert.equal(descriptor.namespace, 'cce')
    assert.equal(descriptor.method, 'snapshot')
    assert.deepEqual(descriptor.parameters.map(parameter => parameter.name), ['sessionId'])
    assert.equal(descriptor.cancellation?.parameter, 'signal')
    const marker = remoteMethods(service).find(method => method.method === 'snapshot')
    assert.equal(marker?.resources?.['cce-observation']?.(root.id), `cce-observation:${root.id}`)

    const call = (peer: Peer, args: Record<string, unknown>, signal = new AbortController().signal) =>
      kernel.ctx.typertGateway.invoke({ peer, namespace: 'cce', method: 'snapshot', args, signal })
    const beforeSeq = root.session.seq
    const value = await call(owner, { sessionId: root.id })
    assert.deepEqual(value, runtime.snapshot())
    assert.equal(root.session.seq, beforeSeq, 'remote observation must not append Session events')
    assert.deepEqual(service.snapshot(root.session), runtime.snapshot(), 'Remote reads preserve the host projection')

    await assert.rejects(() => call(owner, { sessionId: root.id, allSessions: true }), /unexpected|unknown|argument/i)
    await assert.rejects(() => call(owner, { sessionId: 42 }), /boundary validation/i)

    const guest = new Peer(kernel.ctx, { principal: { kind: 'cce-plugin-guest', id: 'guest' } })
    const guestPrincipal = { kind: 'cce-plugin-guest' as const, id: 'guest' }
    const resource = { kind: 'cce-observation' as const, id: `cce-observation:${root.id}` }
    assert.equal(kernel.ctx.remoteAccess.decide({
      principal: guestPrincipal,
      action: 'cce/snapshot',
      resources: [resource],
    }).kind, 'deny')
    kernel.ctx.remoteAccess.registerPolicy('cce-plugin-guest', {
      bindings: () => [{
        role: { name: 'cce-observer', resource: 'cce-observation', actions: ['cce/snapshot'] },
        resource,
      }] as RemoteAccessBinding[],
    })
    assert.equal(kernel.ctx.remoteAccess.decide({
      principal: guestPrincipal,
      action: 'cce/snapshot',
      resources: [resource],
    }).kind, 'allow', 'the resource grant must reach the service owner check')

    const missing = await call(owner, { sessionId: 'missing-session' }).then(
      () => assert.fail('missing Session snapshot unexpectedly succeeded'),
      error => error,
    )
    const unauthorized = await call(guest, { sessionId: root.id }).then(
      () => assert.fail('unauthorized Session snapshot unexpectedly succeeded'),
      error => error,
    )
    assert.equal(missing.code, 'unknown-resource')
    assert.equal(unauthorized.code, 'unknown-resource')
    assert.equal(missing.message, unauthorized.message)
    assert.equal(root.session.seq, beforeSeq)

    const aborted = new AbortController()
    aborted.abort()
    assert.throws(() => service.snapshot(root.id, aborted.signal), { name: 'AbortError' })
    assert.throws(() => service.snapshot('missing-session', new AbortController().signal), hasErrorCode('unknown-resource'))
  } finally {
    await close()
  }
})

test('remote snapshot observes without mirroring pending events or writing unattached sessions', async () => {
  const { kernel, root, service, runtime, owner, close } = await bootPlugin()
  try {
    const call = (sessionId: string) => kernel.ctx.typertGateway.invoke({
      peer: owner,
      namespace: 'cce',
      method: 'snapshot',
      args: { sessionId },
      signal: new AbortController().signal,
    })
    const before = service.snapshot(root.session)
    const beforeSeq = root.session.seq
    await runtime.registerPrincipal(registerCommand({
      id: principalId('pending-principal'), kind: 'agent', displayName: 'Pending', epoch: 0,
    }, 'register-pending-principal'), host.id)
    assert.equal(root.session.seq, beforeSeq)

    assert.deepEqual(await call(root.id), before, 'Remote reads must not mirror pending runtime events')
    assert.equal(root.session.seq, beforeSeq)
    assert.deepEqual(service.snapshot(root.session), before, 'Local reads use the last complete service snapshot')
    assert.equal(root.session.seq, beforeSeq)
    await service.attach(root.session)
    assert.deepEqual(service.snapshot(root.session), runtime.snapshot(), 'An explicit attach reconciles later host-side runtime events')
    assert.ok(root.session.seq > beforeSeq)

    const unattached = await createHostAgent(kernel, 'cce-plugin-unattached')
    const unattachedSeq = unattached.session.seq
    await assert.rejects(() => call(unattached.id), hasErrorCode('unknown-resource'))
    await assert.rejects(() => call('missing-session'), hasErrorCode('unknown-resource'))
    assert.equal(unattached.session.seq, unattachedSeq, 'Failed Remote reads must not append Session records')
  } finally {
    await close()
  }
})

test('registers owner-only cce/events with strict cursor validation and empty increments', async () => {
  const { kernel, root, service, runtime, owner, close } = await bootPlugin()
  try {
    const descriptor = kernel.ctx.typert.local.get('cce/events')
    assert.ok(descriptor)
    assert.equal(descriptor.service, 'cce')
    assert.equal(descriptor.namespace, 'cce')
    assert.equal(descriptor.method, 'events')
    assert.deepEqual(descriptor.parameters.map(parameter => parameter.name), ['sessionId', 'cursor'])
    assert.equal(descriptor.cancellation?.parameter, 'signal')
    const marker = remoteMethods(service).find(method => method.method === 'events')
    assert.equal(marker?.resources?.['cce-observation']?.(root.id), `cce-observation:${root.id}`)

    const call = (peer: Peer, args: Record<string, unknown>, signal = new AbortController().signal) =>
      kernel.ctx.typertGateway.invoke({ peer, namespace: 'cce', method: 'events', args, signal })
    const all = service.events(root.session, 0)
    assert.ok(all.length > 0)
    const beforeSeq = root.session.seq
    assert.deepEqual(await call(owner, { sessionId: root.id, cursor: 0 }), all)
    assert.deepEqual(await call(owner, { sessionId: root.id, cursor: 2 }), all.slice(2))
    assert.deepEqual(await call(owner, { sessionId: root.id, cursor: all.length }), [])
    assert.equal(root.session.seq, beforeSeq, 'remote event reads must not append Session events')

    await assert.rejects(() => call(owner, { sessionId: root.id, cursor: -1 }), /boundary validation|invalid/i)
    await assert.rejects(() => call(owner, { sessionId: root.id, cursor: 1.5 }), /boundary validation|invalid/i)
    await assert.rejects(() => call(owner, { sessionId: root.id, cursor: '0' }), /boundary validation|invalid/i)
    await assert.rejects(() => call(owner, { sessionId: root.id, cursor: 0, allSessions: true }), /unexpected|unknown|argument/i)

    const guest = new Peer(kernel.ctx, { principal: { kind: 'cce-plugin-guest', id: 'guest' } })
    const resource = { kind: 'cce-observation' as const, id: `cce-observation:${root.id}` }
    kernel.ctx.remoteAccess.registerPolicy('cce-plugin-guest', {
      bindings: () => [
        {
          role: { name: 'cce-observer', resource: 'cce-observation', actions: ['cce/events'] },
          resource,
        },
        {
          role: { name: 'cce-observer', resource: 'cce-observation', actions: ['cce/events'] },
          resource: { kind: 'cce-observation' as const, id: 'cce-observation:missing-session' },
        },
      ] as RemoteAccessBinding[],
    })
    await assert.rejects(() => call(guest, { sessionId: root.id, cursor: 0 }), hasErrorCode('unknown-resource'))
    await assert.rejects(() => call(guest, { sessionId: 'missing-session', cursor: 0 }), hasErrorCode('unknown-resource'))
    await assert.rejects(() => call(owner, { sessionId: 'missing-session', cursor: 0 }), hasErrorCode('unknown-resource'))

    const unattached = await createHostAgent(kernel, 'cce-plugin-events-unattached')
    const unattachedSeq = unattached.session.seq
    await assert.rejects(() => call(owner, { sessionId: unattached.id, cursor: 0 }), hasErrorCode('unknown-resource'))
    assert.equal(unattached.session.seq, unattachedSeq)

    await runtime.registerPrincipal(registerCommand({
      id: principalId('pending-events-principal'), kind: 'agent', displayName: 'Pending events', epoch: 0,
    }, 'register-pending-events-principal'), host.id)
    assert.deepEqual(await call(owner, { sessionId: root.id, cursor: all.length }), [], 'Remote events must not mirror pending runtime events')
    assert.equal(root.session.seq, beforeSeq)
    assert.deepEqual(service.events(root.session, all.length), [], 'Local reads return only committed service events')
    await service.attach(root.session)
    assert.ok(service.events(root.session, all.length).length > 0, 'Explicit attach reconciles host-side runtime events')

    const aborted = new AbortController()
    aborted.abort()
    assert.throws(() => service.events(root.id, 0, aborted.signal), { name: 'AbortError' })
  } finally {
    await close()
  }
})

test('classifies post-commit event cache refresh failures as committed-unknown', async () => {
  const { root, service, runtime, close } = await bootPlugin()
  try {
    const adapter = service.adapter(root.session)
    const readEvents = adapter.events.bind(adapter)
    let failRefresh = false
    adapter.events = (session, cursor) => {
      if (failRefresh) throw new CceError('journal-corrupt', 'Injected post-commit refresh failure')
      return readEvents(session, cursor)
    }
    const admit = runtime.admitWithBootstrap.bind(runtime)
    runtime.admitWithBootstrap = async (command, actor, bootstrap, beforeCommit) => {
      const admission = await admit(command, actor, bootstrap, beforeCommit)
      if (command.type === 'mission.create') failRefresh = true
      return admission
    }

    await assert.rejects(() => service.admit(root, makeMission()), hasErrorCode('committed-unknown'))
    failRefresh = false
    assert.ok(service.snapshot(root.session).missions['mission-1'], 'The command remained committed after the refresh failure')
  } finally {
    await close()
  }
})

test('dispose is terminal and drains in-flight admissions before releasing projections', async () => {
  const { kernel, root, service, runtime, close } = await bootPlugin()
  try {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const admit = runtime.admitWithBootstrap.bind(runtime)
    runtime.admitWithBootstrap = async (command, actor, bootstrap, beforeCommit) => {
      await gate
      return admit(command, actor, bootstrap, beforeCommit)
    }

    const pending = service.admit(root, makeMission())
    const disposing = service.dispose()
    release()
    await pending
    await disposing

    assert.equal(kernel.ctx.typert.local.get('cce/snapshot'), undefined)
    assert.equal(kernel.ctx.typert.local.get('cce/events'), undefined)
    assert.equal(kernel.ctx.sessionProjections.snapshot(root.session, ['cce']).values.cce, undefined)
    await assert.rejects(() => service.admit(root, makeMission({ id: commandId('post-dispose') })), hasErrorCode('invalid-request'))
    await assert.rejects(() => service.attach(root.session), hasErrorCode('invalid-request'))
    await assert.rejects(() => service.settle(root, {
      type: 'budget.settle',
      id: commandId('post-dispose-settle'),
      at: 0,
      reservationId: 'missing',
      outcome: 'unknown',
    }, host.id), hasErrorCode('invalid-request'))
    assert.throws(() => service.snapshot(root.id, new AbortController().signal), hasErrorCode('invalid-request'))
    assert.throws(() => service.snapshot(root.session), hasErrorCode('invalid-request'))
    assert.throws(() => service.events(root.session, 0), hasErrorCode('invalid-request'))
    assert.equal(kernel.ctx.sessionProjections.snapshot(root.session, ['cce']).values.cce, undefined)
  } finally {
    await close()
  }
})

test('dispose releases every Session context and both Remote endpoints', async () => {
  const { kernel, root, service, close } = await bootPlugin()
  try {
    const second = await createHostAgent(kernel, 'cce-plugin-dispose-second')
    await service.ensureAgent(second)
    assert.ok(kernel.ctx.typert.local.get('cce/snapshot'))
    assert.ok(kernel.ctx.typert.local.get('cce/events'))

    await service.dispose()
    await service.dispose()
    assert.equal(service.hasContext(root.session), false)
    assert.equal(service.hasContext(second.session), false)
    assert.equal(kernel.ctx.typert.local.get('cce/snapshot'), undefined)
    assert.equal(kernel.ctx.typert.local.get('cce/events'), undefined)
    assert.equal(kernel.ctx.sessionProjections.snapshot(root.session, ['cce']).values.cce, undefined)
    assert.equal(kernel.ctx.sessionProjections.snapshot(second.session, ['cce']).values.cce, undefined)
    assert.throws(() => service.snapshot(root.session), hasErrorCode('invalid-request'))
    assert.throws(() => service.snapshot(second.session), hasErrorCode('invalid-request'))
  } finally {
    await close()
  }
})
