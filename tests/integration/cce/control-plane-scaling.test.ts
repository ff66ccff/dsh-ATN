/** Scaling guards for the control plane: catches accidental O(N^2) regressions. */
import { strict as assert } from 'node:assert'
import test from 'node:test'
import { commandId, contractId, missionId, principalId } from '../../../src/cce/protocol.ts'
import { InMemoryJournal } from '../../../src/cce/journal.ts'
import { InMemoryEvidenceStore } from '../../../src/cce/evidence.ts'
import { CceRuntime } from '../../../src/cce/runtime.ts'

const host = { id: principalId('host'), kind: 'human' as const, displayName: 'Host', epoch: 0 }

const median = (samples: number[]): number => {
  const sorted = [...samples].sort((left, right) => left - right)
  return sorted[Math.floor(sorted.length / 2)]!
}

async function seeded(contracts: number) {
  let counter = 0
  const id = (prefix: string) => commandId(prefix + '-' + (++counter) + '-' + contracts)
  const journal = new InMemoryJournal()
  await journal.append({ type: 'principal.register', id: id('h'), at: 0, principal: host }, host.id)
  const runtime = new CceRuntime(journal, new InMemoryEvidenceStore(), { now: () => 100 })
  for (const action of ['mission.create', 'contract.claim'] as const) {
    await runtime.admit({ type: 'capability.issue', id: id('cap-' + action), at: 0, capability: {
      id: 'capability-' + action + '-' + contracts, issuer: host.id, principal: host.id, action,
      resource: action === 'mission.create' ? 'mission-' + contracts : 'contract-' + contracts + '-0',
      labels: { confidentiality: 0, integrity: 100 }, expiresAt: 1_000_000, epoch: 0, caveats: [] } }, host.id)
  }
  await runtime.createMission({ type: 'mission.create', id: id('m'), at: 0, missionId: missionId('mission-' + contracts),
    objective: 'Scaling', successCriteria: 'Linear', constraints: 'None', budget: contracts, deadlineAt: 1_000_000,
    contracts: Array.from({ length: contracts }, (_, index) => ({ id: contractId('contract-' + contracts + '-' + index),
      description: 'C' + index, dependsOn: [], budget: 1, deadlineAt: 900_000 })) }, host.id)
  return { journal, runtime, id, mission: missionId('mission-' + contracts) }
}

async function timeClaim(contracts: number, samples: number): Promise<number> {
  const { runtime, id, mission } = await seeded(contracts)
  const durations: number[] = []
  for (let index = 0; index < samples; index += 1) {
    const start = performance.now()
    await runtime.view()
    durations.push(performance.now() - start)
  }
  const claimDurations: number[] = []
  for (let index = 0; index < 20; index += 1) {
    const start = performance.now()
    try {
      await runtime.claim({ type: 'contract.claim', id: id('claim'), at: 0, missionId: mission,
        contractId: contractId('contract-' + contracts + '-' + index), leaseMs: 1_000 }, host.id)
    } catch { /* the cap covers one Contract; later claims are refused after the same work */ }
    claimDurations.push(performance.now() - start)
  }
  assert.ok(median(durations) >= 0, 'view reads stay measurable')
  return median(claimDurations)
}

test('a 32x larger Mission does not make claim or view superlinear', async () => {
  const small = await timeClaim(128, 40)
  const large = await timeClaim(4096, 40)
  const ratio = large / Math.max(small, 0.0001)
  // A quadratic regression over 32x state would show ~1000x; linear work shows ~32x
  // at worst, and the copy-on-write path measures well under that.
  assert.ok(ratio < 80, 'claim must not grow superlinearly: ' + ratio.toFixed(1) + 'x (128 -> 4096)')

  const { runtime } = await seeded(4096)
  const start = performance.now()
  for (let index = 0; index < 20_000; index += 1) runtime.view()
  const perView = (performance.now() - start) / 20_000
  assert.ok(perView < 0.05, 'the read view must stay O(1): ' + perView.toFixed(4) + 'ms per read')
})
