/**
 * CCE model-step budget guard integration tests against the real Harness loop.
 *
 * @module dsh-atn/tests/integration/cce/model-guard
 */
import { strict as assert } from 'node:assert'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import CcePlugin, { CceService } from '../../../src/cce/plugin.ts'
import * as CceModelGuard from '../../../src/cce/model-guard.ts'
import {
  commandId,
  contractId,
  missionId,
  principalId,
  type CceSnapshot,
} from '../../../src/cce/protocol.ts'
import { bootKernel, drive, type Kernel } from '../../fixtures/kernel.ts'

interface Booted {
  readonly kernel: Kernel
  readonly handle: AgentHandle
  readonly root: AgentHandle['agent']
  readonly service: CceService
  readonly close: () => Promise<void>
}

async function bootGuard(): Promise<Booted> {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-cce-guard-'))
  const kernel = await bootKernel(scratch, { clock: () => 100 })
  try {
    await kernel.ctx.plugin(TypertRegistry)
    await kernel.ctx.plugin(CcePlugin, { now: () => 100 })
    await kernel.ctx.plugin(CceModelGuard)
    const handle = await kernel.ctx.agents.create({
      sessionId: SessionId('cce-guard-root'),
      agentOptions: { provider: 'atn-script', model: 'deterministic' },
      meta: { cwd: scratch },
    })
    const service = kernel.ctx.cce
    assert.ok(service instanceof CceService)
    return {
      kernel,
      handle,
      root: handle.agent,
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

async function createMission(service: CceService, root: AgentHandle['agent'], budget = 10): Promise<void> {
  await service.admit(root, {
    type: 'mission.create',
    id: commandId('command-guard-mission'),
    at: 0,
    missionId: missionId('mission-guard'),
    objective: 'Guard model steps',
    successCriteria: 'Every active Mission step reserves and settles one unit',
    constraints: 'No paid model calls',
    budget,
    deadlineAt: 1_000,
    contracts: [{
      id: contractId('contract-guard'),
      description: 'Run guarded steps',
      budget,
      deadlineAt: 1_000,
    }],
  })
}

async function waitForBudget(
  service: CceService,
  root: AgentHandle['agent'],
  predicate: (snapshot: CceSnapshot) => boolean,
): Promise<CceSnapshot> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const snapshot = service.snapshot(root.session)
    if (predicate(snapshot)) return snapshot
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.fail('Timed out waiting for CCE budget state')
}

test('allows exactly one bootstrap step when no Mission is active', async () => {
  const booted = await bootGuard()
  try {
    const { kernel, root, service } = booted
    await drive(root, 'bootstrap the CCE Mission')
    assert.equal(kernel.model.requests.length, 1)
    assert.deepEqual(service.snapshot(root.session).budget, {})

    await drive(root, 'try another step without creating a Mission')
    assert.equal(kernel.model.requests.length, 1)
    const turns = root.session.snapshotEvents().filter(event => event.type === 'turn/end')
    assert.deepEqual(turns.at(-1)?.data.reason, { kind: 'blocked' })
  } finally {
    await booted.close()
  }
})

test('reserves before an active Mission step and settles one unit as host after step/end', async () => {
  const booted = await bootGuard()
  try {
    const { kernel, root, service } = booted
    await createMission(service, root)
    await drive(root, 'run one guarded step')

    const snapshot = await waitForBudget(service, root, value =>
      Object.values(value.budget).some(reservation => reservation.state === 'settled'))
    const reservations = Object.values(snapshot.budget)
    assert.equal(reservations.length, 1)
    assert.equal(reservations[0]?.amount, 1)
    assert.equal(reservations[0]?.usage?.amount, 1)
    const reserve = service.events(root.session, 0).find(event => event.type === 'budget.reserve')
    const settle = service.events(root.session, 0).find(event => event.type === 'budget.settle')
    assert.ok(reserve)
    assert.ok(settle)
    assert.equal(reserve.actor, principalId(root.id))
    assert.equal(settle.actor, principalId('host'))
    assert.equal(settle.payload.type, 'budget.settle')
    assert.equal(settle.payload.outcome, 'completed')
    assert.equal(settle.payload.usage?.amount, 1)
    assert.ok(Object.values(snapshot.capabilities).some(capability =>
      capability.principal === principalId('host')
      && capability.action === 'budget.settle'
      && capability.resource === `reservation-${reserve.id}`))

    await drive(root, 'run a second guarded step')
    const afterSecond = await waitForBudget(service, root, value =>
      Object.values(value.budget).length === 2
      && Object.values(value.budget).every(reservation => reservation.state === 'settled'))
    assert.ok(Object.values(afterSecond.budget).every(reservation =>
      reservation.state === 'settled' && reservation.amount === 1 && reservation.usage?.amount === 1))
    assert.equal(kernel.model.requests.length, 2)
  } finally {
    await booted.close()
  }
})

test('rejects a step without a model request when the Mission budget is exhausted', async () => {
  const booted = await bootGuard()
  try {
    const { kernel, root, service } = booted
    await createMission(service, root, 1)
    await drive(root, 'consume the last unit')
    await waitForBudget(service, root, value => Object.values(value.budget).length === 1)

    await drive(root, 'attempt one unit too many')
    assert.equal(kernel.model.requests.length, 1)
    const snapshot = service.snapshot(root.session)
    assert.equal(Object.values(snapshot.budget).length, 1)
    assert.equal(service.events(root.session, 0).filter(event => event.type === 'budget.reserve').length, 1)
    const turns = root.session.snapshotEvents().filter(event => event.type === 'turn/end')
    assert.deepEqual(turns.at(-1)?.data.reason, { kind: 'blocked' })
  } finally {
    await booted.close()
  }
})

test('rejects a step when the exact budget.reserve capability is revoked', async () => {
  const booted = await bootGuard()
  try {
    const { kernel, root, service } = booted
    await createMission(service, root)
    const reservation = await service.admit(root, {
      type: 'budget.reserve',
      id: commandId('command-seed-reservation'),
      at: 0,
      missionId: missionId('mission-guard'),
      amount: 1,
    })
    await service.settle(root, {
      type: 'budget.settle',
      id: commandId('command-seed-settle'),
      at: 0,
      reservationId: `reservation-${reservation.event.id}`,
      outcome: 'completed',
      usage: { amount: 1 },
    }, principalId('host'))
    const capabilityId = `baseline:${principalId(root.id)}:budget.reserve:mission-guard`
    await service.runtime(root.session).admit({
      type: 'capability.revoke',
      id: commandId('command-revoke-reserve'),
      at: 0,
      capabilityId,
      epoch: 0,
    }, principalId('host'))

    await drive(root, 'attempt a step with revoked budget capability')
    assert.equal(kernel.model.requests.length, 0)
    assert.equal(Object.values(service.snapshot(root.session).budget).length, 1)
    assert.equal(service.events(root.session, 0).filter(event => event.type === 'budget.reserve').length, 1)
  } finally {
    await booted.close()
  }
})

test('marks a reservation unknown when the model step errors', async () => {
  const booted = await bootGuard()
  try {
    const { kernel, root, service } = booted
    await createMission(service, root)
    kernel.model.stream = async function* () {
      throw new Error('injected model failure')
    }

    await drive(root, 'run a failing guarded step')
    const snapshot = await waitForBudget(service, root, value =>
      Object.values(value.budget).some(reservation => reservation.state === 'unknown'))
    const reservation = Object.values(snapshot.budget)[0]
    assert.equal(reservation?.state, 'unknown')
    assert.equal(reservation?.amount, 1)
    const settle = service.events(root.session, 0).find(event => event.type === 'budget.settle')
    assert.ok(settle)
    assert.equal(settle.actor, principalId('host'))
    assert.equal(settle.payload.type, 'budget.settle')
    assert.equal(settle.payload.outcome, 'unknown')
  } finally {
    await booted.close()
  }
})

test('marks an in-flight reservation unknown when the Agent is disposed', async () => {
  const booted = await bootGuard()
  try {
    const { kernel, handle, root, service } = booted
    await createMission(service, root)
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    kernel.model.stream = async function* (options) {
      if (options.signal?.aborted === true) throw options.signal.reason
      await new Promise<void>(resolve => {
        release = resolve
        options.signal?.addEventListener('abort', release, { once: true })
      })
      options.signal?.throwIfAborted()
      yield { type: 'text-delta', index: 0, text: 'unreachable' }
    }

    const driving = drive(root, 'hold a guarded step open')
    await waitForBudget(service, root, value =>
      Object.values(value.budget).some(reservation => reservation.state === 'reserved'))
    await handle.dispose()
    await driving
    release()

    const snapshot = await waitForBudget(service, root, value =>
      Object.values(value.budget).some(reservation => reservation.state === 'unknown'))
    assert.equal(Object.values(snapshot.budget)[0]?.state, 'unknown')
    const settlements = service.events(root.session, 0).filter(event => event.type === 'budget.settle')
    assert.equal(settlements.length, 1)
    assert.equal(settlements[0]?.payload.type, 'budget.settle')
    assert.equal(settlements[0]?.payload.outcome, 'unknown')
  } finally {
    await booted.close()
  }
})
