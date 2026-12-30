import { strict as assert } from 'node:assert'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { commandId, principalId, type CceCommand } from '../../../src/cce/protocol.ts'
import { InMemoryJournal } from '../../../src/cce/journal.ts'
import { InMemoryEvidenceStore } from '../../../src/cce/evidence.ts'
import { CceRuntime } from '../../../src/cce/runtime.ts'
import { CceDshAdapter } from '../../../src/cce/dsh-adapter.ts'
import { bootKernel, createHostAgent } from '../../fixtures/kernel.ts'

const host = { id: principalId('host'), kind: 'human' as const, displayName: 'Host', epoch: 0 }

test('a repeated snapshot read of an unchanged log reuses the validated replay', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-cce-snapshot-cache-'))
  const kernel = await bootKernel(scratch)
  try {
    const root = await createHostAgent(kernel, 'cce-snapshot-cache')
    const journal = new InMemoryJournal()
    await journal.append({ type: 'principal.register', id: commandId('command-host'), at: 0, principal: host }, host.id)
    const runtime = new CceRuntime(journal, new InMemoryEvidenceStore(), { now: () => 100 })
    const adapter = new CceDshAdapter(kernel.ctx, runtime)
    const originalReplay = InMemoryJournal.prototype.replay
    try {
      await adapter.attachSession(root.session)
      const principal = { id: principalId(root.id), kind: 'agent' as const, displayName: 'lead', epoch: 0 }
      await runtime.registerPrincipal({ type: 'principal.register', id: commandId('command-agent'), at: 0, principal }, host.id)
      for (const [action, resource, id] of [
        ['mission.create', 'mission-1', 'capability-mission'],
        ['budget.reserve', 'mission-1', 'capability-reserve'],
      ] as const) {
        await runtime.admit({
          type: 'capability.issue', id: commandId('command-' + id), at: 0,
          capability: { id, issuer: host.id, principal: principal.id, action, resource,
            labels: { confidentiality: 0, integrity: 100 }, expiresAt: 1_000_000, epoch: principal.epoch, caveats: [] },
        } as CceCommand, host.id)
      }
      await adapter.admitFromAgent(root, {
        type: 'mission.create', id: commandId('command-mission'), at: 0, missionId: 'mission-1' as never,
        objective: 'Cache', successCriteria: 'Stable reads', constraints: 'None', budget: 5, deadlineAt: 9_000,
        contracts: [{ id: 'contract-1' as never, description: 'One', budget: 5, deadlineAt: 9_000 }],
      } as CceCommand)

      // The adapter replays through a fresh InMemoryJournal, so count on the
      // prototype instead of the instance.
      let replays = 0
      const originalReplay = InMemoryJournal.prototype.replay
      InMemoryJournal.prototype.replay = function (events) {
        replays += 1
        return originalReplay.call(this, events)
      }


      const first = adapter.snapshot(root.session)
      const second = adapter.snapshot(root.session)
      assert.deepEqual(first, second)
      assert.equal(replays, 1, 'the second read of an unchanged log must not re-replay')
      ;(first.missions['mission-1'] as { status: string }).status = 'failed'
      assert.equal(adapter.snapshot(root.session).missions['mission-1']!.status, 'open', 'each read is a defensive copy')
      assert.equal(replays, 1)

      await adapter.admitFromAgent(root, {
        type: 'budget.reserve', id: commandId('command-reserve'), at: 0, missionId: 'mission-1' as never, amount: 1,
      } as CceCommand)
      adapter.snapshot(root.session)
      assert.equal(replays, 2, 'a changed log re-replays exactly once')
    } finally {
      InMemoryJournal.prototype.replay = originalReplay
      await adapter.dispose()
    }
  } finally {
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  }
})
