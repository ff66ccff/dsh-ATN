/**
 * Deterministic model-based fuzzing of the CCE journal: random command sequences
 * must keep replay, hash chain, projection and refusal atomicity consistent.
 */
import { strict as assert } from 'node:assert'
import test from 'node:test'
import { createHash } from 'node:crypto'
import {
  CceError, artifactHash, commandId, contractId, missionId, principalId,
  type ArtifactHash, type CceCommand, type CceSnapshot, type Principal,
} from '../../../src/cce/protocol.ts'
import { InMemoryJournal } from '../../../src/cce/journal.ts'
import { InMemoryEvidenceStore } from '../../../src/cce/evidence.ts'
import { CceRuntime } from '../../../src/cce/runtime.ts'

const host: Principal = { id: principalId('host'), kind: 'human', displayName: 'Host', epoch: 0 }
const worker: Principal = { id: principalId('worker'), kind: 'agent', displayName: 'Worker', epoch: 1 }
const labels = { confidentiality: 0, integrity: 100 } as const

function lcg(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
    return state / 0x1_0000_0000
  }
}

function invariants(journal: InMemoryJournal, label: string): void {
  const events = journal.events()
  const snapshot = journal.snapshot()
  assert.deepEqual(journal.replay(events), snapshot, label + ': replay equals the live snapshot')
  assert.equal(snapshot.eventCount, events.length, label + ': event count matches the log')
  assert.deepEqual(journal.view(), snapshot, label + ': the read view matches the snapshot')
  assert.equal(new InMemoryJournal(events).snapshot().lastHash, snapshot.lastHash, label + ': a restored journal matches')
  for (const mission of Object.values(snapshot.missions)) {
    const contracts = mission.contractIds.map((id) => snapshot.contracts[id])
    const statuses = contracts.map((contract) => contract?.status)
    const expected = statuses.some((status) => status === 'rejected') ? 'failed'
      : statuses.every((status) => status === 'accepted' || status === 'settled') ? 'settled'
      : statuses.every((status) => status === 'submitted' || status === 'accepted' || status === 'settled') ? 'verifying'
      : statuses.some((status) => status !== 'open') ? 'executing'
      : 'open'
    assert.equal(mission.status, expected, label + ': ' + mission.id + ' status is derived from its contracts')
  }
}

async function runSeed(seed: number, steps: number): Promise<{ applied: number; refused: number }> {
  const random = lcg(seed)
  const journal = new InMemoryJournal()
  const runtime = new CceRuntime(journal, new InMemoryEvidenceStore(), { now: () => 100 })
  let counter = 0
  const id = (prefix: string) => commandId(prefix + '-' + seed + '-' + (++counter))
  await journal.append({ type: 'principal.register', id: id('host'), at: 0, principal: host }, host.id)
  await runtime.registerPrincipal({ type: 'principal.register', id: id('worker'), at: 0, principal: worker }, host.id)

  const grant = async (action: 'mission.create' | 'contract.claim' | 'contract.submit' | 'artifact.publish', resource: string) => {
    await runtime.admit({ type: 'capability.issue', id: id('grant'), at: 0, capability: {
      id: 'capability-' + seed + '-' + (++counter), issuer: host.id, principal: worker.id, action, resource,
      labels, expiresAt: 1_000_000, epoch: worker.epoch, caveats: [] } }, host.id)
  }
  const missionIdValue = 'mission-' + seed
  const contractIds = ['c0', 'c1', 'c2'].map((name) => 'contract-' + seed + '-' + name)
  await grant('mission.create', missionIdValue)
  await runtime.admit({ type: 'mission.create', id: id('m'), at: 0, missionId: missionId(missionIdValue),
    objective: 'Fuzz', successCriteria: 'Invariants', constraints: 'None', budget: 6, deadlineAt: 1_000_000,
    contracts: [{ id: contractId(contractIds[0]!), description: 'A', budget: 2, deadlineAt: 900_000 },
      { id: contractId(contractIds[1]!), description: 'B', budget: 2, deadlineAt: 900_000 },
      { id: contractId(contractIds[2]!), description: 'C', dependsOn: [contractId(contractIds[0]!)], budget: 2, deadlineAt: 900_000 }],
  } as CceCommand, worker.id)
  invariants(journal, 'seed ' + seed + ' mission')

  const published = new Map<string, ArtifactHash>()
  const submittedHashes = new Map<string, ArtifactHash>()
  let applied = 0
  let refused = 0

  const attempt = async (label: string, operation: () => Promise<unknown>): Promise<void> => {
    const beforeEvents = journal.events()
    const beforeSnapshot = journal.snapshot()
    try {
      await operation()
      applied += 1
      invariants(journal, 'seed ' + seed + ' ' + label)
    } catch (error) {
      assert.ok(error instanceof CceError, label + ': refusals use the stable CCE error type')
      assert.deepEqual(journal.events(), beforeEvents, label + ': a refusal appends nothing')
      assert.deepEqual(journal.snapshot(), beforeSnapshot, label + ': a refusal changes nothing')
      refused += 1
    }
  }

  for (let step = 0; step < steps; step += 1) {
    const snapshot: CceSnapshot = journal.snapshot()
    const contract = contractIds[Math.floor(random() * contractIds.length)]!
    const state = snapshot.contracts[contract]?.status
    const roll = random()
    if (roll < 0.3) {
      await grant('contract.claim', contract)
      await attempt('claim ' + contract, async () => {
        await runtime.claim({ type: 'contract.claim', id: id('claim'), at: 0, missionId: missionId(missionIdValue),
          contractId: contractId(contract), leaseMs: 200 }, worker.id)
      })
    } else if (roll < 0.55) {
      const content = 'artifact-' + seed + '-' + step
      const hash = artifactHash(createHash('sha256').update(content).digest('hex'))
      await grant('artifact.publish', hash)
      await attempt('publish ' + contract, async () => {
        await runtime.publishArtifact({ type: 'artifact.publish', id: id('publish'), at: 0,
          missionId: missionId(missionIdValue), contractId: contractId(contract), artifactHash: hash,
          labels, inputs: [] }, worker.id, new TextEncoder().encode(content))
        published.set(contract, hash)
      })
    } else if (roll < 0.75) {
      await grant('contract.submit', contract)
      await attempt('submit ' + contract, async () => {
        const hash = published.get(contract) ?? artifactHash(createHash('sha256').update('missing').digest('hex'))
        await runtime.submit({ type: 'contract.submit', id: id('submit'), at: 0,
          missionId: missionId(missionIdValue), contractId: contractId(contract), artifactHash: hash }, worker.id)
        submittedHashes.set(contract, hash)
      })
    } else if (roll < 0.9) {
      const amount = Math.floor(random() * 4)
      await attempt('reserve ' + amount, async () => {
        await runtime.reserve({ type: 'budget.reserve', id: id('reserve'), at: 0,
          missionId: missionId(missionIdValue), amount }, worker.id)
      })
    } else {
      const submitted = Object.values(snapshot.contracts).find((entry) => entry.status === 'submitted')
      if (submitted !== undefined) {
        const key = contractIds.find((name) => 'contract-' + seed + '-' + name === String(submitted.id))
        const hash: ArtifactHash = (key === undefined ? undefined : submittedHashes.get(key))
          ?? artifactHash(createHash('sha256').update('missing').digest('hex'))
        await attempt('attest ' + submitted.id, async () => {
          await runtime.attest({ type: 'attestation.issue', id: id('attest'), at: 0,
            missionId: missionId(missionIdValue), contractId: submitted.id,
            artifactHash: hash, verdict: 'accepted', labels, expiresAt: Date.now() + 60_000 }, host.id)
        })
      } else {
        await attempt('unknown claim', async () => {
          await runtime.claim({ type: 'contract.claim', id: id('ghost'), at: 0, missionId: missionId(missionIdValue),
            contractId: contractId('contract-missing-' + seed), leaseMs: 10 }, worker.id)
        })
      }
    }
    assert.ok(state === undefined || typeof state === 'string')
  }
  invariants(journal, 'seed ' + seed + ' final')
  return { applied, refused }
}

test('random command sequences keep replay, projection and refusal atomicity consistent', async () => {
  for (const seed of [7, 23, 101, 211, 307]) {
    const result = await runSeed(seed, 80)
    assert.ok(result.applied + result.refused >= 80, 'every step is accounted for')
    assert.ok(result.refused > 0, 'the sequence must exercise real refusals, not only legal commands')
  }
})
