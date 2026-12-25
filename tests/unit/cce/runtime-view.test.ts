import { strict as assert } from 'node:assert'
import test from 'node:test'
import { commandId, contractId, missionId, principalId, type CceCommand } from '../../../src/cce/protocol.ts'
import { InMemoryJournal } from '../../../src/cce/journal.ts'
import { InMemoryEvidenceStore } from '../../../src/cce/evidence.ts'
import { CceRuntime } from '../../../src/cce/runtime.ts'

const host = { id: principalId('host'), kind: 'human' as const, displayName: 'Host', epoch: 0 }

test('runtime.view() is O(1) and keeps the state it was read from', async () => {
  const journal = new InMemoryJournal()
  await journal.append({ type: 'principal.register', id: commandId('command-host'), at: 0, principal: host }, host.id)
  const runtime = new CceRuntime(journal, new InMemoryEvidenceStore(), { now: () => 100 })
  await runtime.registerPrincipal({ type: 'principal.register', id: commandId('command-host-2'), at: 0, principal: { ...host, kind: 'service' } }, host.id)
  const grant = async (action: 'mission.create' | 'contract.claim', resource: string) => {
    await runtime.admit({ type: 'capability.issue', id: commandId('command-capability-' + action), at: 0,
      capability: { id: 'capability-' + action, issuer: host.id, principal: host.id, action, resource,
        labels: { confidentiality: 0, integrity: 100 }, expiresAt: 1_000_000, epoch: 0, caveats: [] } }, host.id)
  }
  await grant('mission.create', 'mission-1')
  await grant('contract.claim', 'contract-1')
  const mission: CceCommand = {
    type: 'mission.create', id: commandId('command-mission'), at: 0, missionId: missionId('mission-1'),
    objective: 'View', successCriteria: 'O(1)', constraints: 'None', budget: 10, deadlineAt: 9_000,
    contracts: [{ id: contractId('contract-1'), description: 'One', budget: 10, deadlineAt: 8_000 }],
  }
  await runtime.admit(mission, host.id)

  const seen = runtime.view()
  assert.equal(seen.missions['mission-1']?.status, 'open')
  const started = performance.now()
  for (let index = 0; index < 5_000; index += 1) runtime.view()
  const perRead = (performance.now() - started) / 5_000
  assert.ok(perRead < 0.05, 'a view read must not scale with state size: ' + perRead.toFixed(4) + 'ms')

  await runtime.claim({ type: 'contract.claim', id: commandId('command-claim'), at: 1, missionId: missionId('mission-1'),
    contractId: contractId('contract-1'), leaseMs: 500 }, host.id)
  assert.equal(seen.missions['mission-1']?.status, 'open', 'the earlier view keeps its own state')
  assert.equal(seen.contracts['contract-1']?.status, 'open')
  assert.equal(runtime.view().missions['mission-1']?.status, 'executing')
  assert.equal(runtime.snapshot().contracts['contract-1']?.status, 'leased', 'snapshot() still reflects the live state')
})
