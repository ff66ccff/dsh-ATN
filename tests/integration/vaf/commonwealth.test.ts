/**
 * Commonwealth runner integration tests with a deterministic AgentPort.
 *
 * @module dsh-atn/tests/integration/vaf/commonwealth
 */
import { strict as assert } from 'node:assert'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { FileArtifactStore, hashArtifactBytes } from '../../../src/vaf/artifact-store.ts'
import type { Agent, AgentPort, AgentStartSpec } from '../../../src/vaf/actor.ts'
import { InMemoryJournal } from '../../../src/vaf/journal.ts'
import {
  VafError,
  commandId,
  contractId,
  missionId,
  principalId,
  type Action,
  type Capability,
  type Principal,
  type VafCommand,
} from '../../../src/vaf/protocol.ts'
import { VafRuntime } from '../../../src/vaf/runtime.ts'
import { CommonwealthRunner, type Verifier } from '../../../src/vaf/commonwealth.ts'

const host: Principal = { id: principalId('host'), kind: 'service', displayName: 'Host', epoch: 0 }

async function fixture(t: test.TestContext, options: { maxAttempts?: number; verifiers?: readonly Verifier[] } = {}) {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-commonwealth-'))
  t.after(async () => { await rm(scratch, { recursive: true, force: true }) })
  const journal = new InMemoryJournal()
  const artifacts = new FileArtifactStore(join(scratch, 'artifacts'))
  await journal.append({ type: 'principal.register', id: commandId('host'), at: 0, principal: host }, host.id)
  let now = 100
  const runtime = new VafRuntime(journal, artifacts, { now: () => now })
  let sequence = 0
  const grant = async (action: Action, resource: string, actor: Principal = host): Promise<void> => {
    sequence += 1
    const capability: Capability = {
      id: 'cap-' + sequence, issuer: host.id, principal: actor.id, action, resource,
      labels: { confidentiality: 0, integrity: 100 }, expiresAt: 1_000_000, epoch: actor.epoch, caveats: [],
    }
    await runtime.commit({ type: 'capability.issue', id: commandId('grant-' + sequence), at: now, capability }, host.id)
  }
  const produced: { actor: string; contract: string; hash: string }[] = []
  const port: AgentPort = {
    async start(spec: AgentStartSpec) {
      specs.set(spec.actorId, spec)
      const target = spec.actorId
      const body = spec.contractId === 'contract-1' ? 'first artifact' : 'second artifact'
      const bytes = new TextEncoder().encode(body)
      const hash = hashArtifactBytes(bytes)
      await grant('artifact.publish', hash, { id: principalId(target), kind: 'agent', displayName: target, epoch: 0 })
      await runtime.publishArtifact({
        type: 'artifact.publish', id: commandId('publish-' + target), at: now,
        missionId: spec.missionId, contractId: spec.contractId!, artifactHash: hash,
        labels: { confidentiality: 0, integrity: 0 },
      }, principalId(target), bytes)
      await runtime.commit({
        type: 'contract.submit', id: commandId('submit-' + target), at: now,
        missionId: spec.missionId, contractId: spec.contractId!, artifactHash: hash,
      }, principalId(target))
      produced.push({ actor: target, contract: spec.contractId!, hash })
      return { id: spec.actorId, sessionId: spec.actorId }
    },
    async send(_sender, target) { return 'message-' + target },
    interrupt() {},
    async drain() {},
    async wait() { return true },
  }
  const specs = new Map<string, AgentStartSpec>()
  const runner = new CommonwealthRunner(runtime, port, {
    now: () => now,
    leaseMs: 100,
    maxAttempts: options.maxAttempts ?? 3,
    contextTokenBudget: 2_000,
    verifiers: options.verifiers,
  })
  await grant('mission.create', 'mission-1')
  await grant('agent.spawn', 'mission-1')
  await grant('agent.wake', 'mission-1')
  await grant('attestation.issue', 'contract-1')
  await grant('attestation.issue', 'contract-2')
  await grant('contract.fail', 'contract-1')
  await grant('contract.fail', 'contract-2')
  const create = (dependent = false): Extract<VafCommand, { type: 'mission.create' }> => ({
    type: 'mission.create', id: commandId('create-mission'), at: now,
    missionId: missionId('mission-1'), objective: 'Run autonomous contracts', successCriteria: 'Both accepted', constraints: 'Deterministic only',
    budget: 10, deadlineAt: 1_000_000,
    contracts: [
      { id: contractId('contract-1'), description: 'Produce first', budget: 5, deadlineAt: 1_000_000 },
      ...(dependent ? [{
        id: contractId('contract-2'), description: 'Produce second', dependsOn: [contractId('contract-1')], budget: 5, deadlineAt: 1_000_000,
      }] : []),
    ],
  })
  return { scratch, journal, artifacts, runtime, runner, port, specs, produced, create, grant, setNow: (value: number) => { now = value }, now: () => now }
}

test('Commonwealth claims, spawns, composes typed context, verifies, and settles a Mission', async (t) => {
  const f = await fixture(t)
  await f.runner.createMission(f.create(true), host.id)
  await f.runner.runUntilIdle(missionId('mission-1'))
  const snapshot = f.runtime.snapshot()
  assert.equal(snapshot.missions['mission-1']?.status, 'settled')
  assert.equal(snapshot.contracts['contract-1']?.status, 'accepted')
  assert.equal(snapshot.contracts['contract-2']?.status, 'accepted')
  assert.equal(f.produced.length, 2)
  assert.ok(f.specs.get(f.produced[1]!.actor)?.payload?.context)
  const context = f.specs.get(f.produced[1]!.actor)!.payload!.context as { text: string; included: string[] }
  assert.ok(context.text.includes('first artifact'))
  assert.equal(context.included.length, 1)
  assert.equal(Object.values(snapshot.attestations).filter(row => row.verdict === 'accepted').length, 2)
  assert.ok(snapshot.missions['mission-1']!.contractIds.length === 2)
})

test('retry exhaustion durably terminalizes the Contract through MarketBroker', async (t) => {
  const f = await fixture(t, { maxAttempts: 2 })
  f.port.start = async () => {
    f.setNow(f.now() + 101)
    throw new VafError('host-unavailable', 'scripted actor failure')
  }
  await f.runner.createMission(f.create(), host.id)
  await f.runner.runUntilIdle(missionId('mission-1'))
  const snapshot = f.runtime.snapshot()
  assert.equal(snapshot.contracts['contract-1']?.status, 'rejected')
  assert.equal(snapshot.missions['mission-1']?.status, 'failed')
  assert.equal(f.runner.market.attempts(contractId('contract-1')), 2)
  assert.equal(f.runtime.events().filter(event => event.type === 'contract.fail').length, 1)
})

test('pause and cancel stop ready work and interrupt the live Actor', async (t) => {
  const paused = await fixture(t)
  paused.port.start = async (spec) => {
    await paused.runner.pause(missionId('mission-1'), host.id)
    return { id: spec.actorId, sessionId: spec.actorId }
  }
  await paused.runner.createMission(paused.create(true), host.id)
  await paused.runner.runUntilIdle(missionId('mission-1'))
  assert.equal(paused.runtime.snapshot().missions['mission-1']?.status, 'paused')
  assert.equal(paused.runtime.snapshot().contracts['contract-2']?.status, 'open')

  const cancelled = await fixture(t)
  cancelled.port.start = async (spec) => {
    await cancelled.runner.cancel(missionId('mission-1'), host.id)
    return { id: spec.actorId, sessionId: spec.actorId }
  }
  await cancelled.runner.createMission(cancelled.create(true), host.id)
  await cancelled.runner.runUntilIdle(missionId('mission-1'))
  assert.equal(cancelled.runtime.snapshot().missions['mission-1']?.status, 'cancelled')
  assert.equal(cancelled.runtime.snapshot().contracts['contract-2']?.status, 'open')
})

test('verifier cascade stops at the first rejection and records a rejected attestation', async (t) => {
  let secondCalled = false
  const f = await fixture(t, { verifiers: [
    { name: 'reject', async verify() { return { accepted: false, reason: 'not valid' } } },
    { name: 'unreachable', async verify() { secondCalled = true; return { accepted: true } } },
  ] })
  await f.runner.createMission(f.create(), host.id)
  await f.runner.runUntilIdle(missionId('mission-1'))
  assert.equal(secondCalled, false)
  assert.equal(f.runtime.snapshot().contracts['contract-1']?.status, 'rejected')
  assert.equal(Object.values(f.runtime.snapshot().attestations)[0]?.verdict, 'rejected')
})

test('kill switch prevents new claims and suppresses in-flight attestation', async (t) => {
  const f = await fixture(t)
  f.runner.setKillSwitch(true)
  await f.runner.createMission(f.create(), host.id)
  await f.runner.runUntilIdle(missionId('mission-1'))
  assert.equal(f.runner.market.attempts(contractId('contract-1')), 0)

  const active = await fixture(t)
  active.port.start = async (spec) => {
    active.runner.setKillSwitch(true)
    return { id: spec.actorId, sessionId: spec.actorId }
  }
  await active.runner.createMission(active.create(), host.id)
  await active.runner.runUntilIdle(missionId('mission-1'))
  assert.equal(Object.values(active.runtime.snapshot().attestations).length, 0)
})
