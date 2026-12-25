/** A deliberately broken adapter per contract, proving the suite has teeth. */
import assert from 'node:assert/strict'

export const NEGATIVE_CASES = [
  'journal.hash-chain',
  'journal.replay-determinism',
  'journal.idempotency',
  'journal.restore-fail-closed',
  'journal.restore-continues',
  'events.cursor',
  'policy.capability',
  'policy.revocation',
  'market.dependency',
  'market.holder',
  'budget.conservative',
  'refusal.atomicity',
]

function noop() {}

/** Replace one adapter method for the duration of one contract. */
function swapMethod(adapter, name, replacement, undo) {
  const original = adapter[name]
  adapter[name] = replacement
  undo.push(() => {
    if (original === undefined) delete adapter[name]
    else adapter[name] = original
  })
}

function tamper(surfaces, contract, adapter) {
  const { journal, runtime } = surfaces
  const undo = []
  const original = {
    events: journal.events.bind(journal),
    replay: journal.replay.bind(journal),
    admit: runtime.admit.bind(runtime),
    reserve: runtime.reserve.bind(runtime),
    submit: runtime.submit.bind(runtime),
    claim: runtime.claim.bind(runtime),
  }
  switch (contract) {
    case 'journal.hash-chain':
      // Report the first event with a rewritten hash: the chain link no longer holds.
      journal.events = () => original.events().map((event, index) =>
        index === 0 ? Object.assign({}, event, { hash: 'f'.repeat(64) }) : event)
      undo.push(() => { journal.events = original.events })
      break
    case 'journal.replay-determinism':
      journal.replay = () => ({ principals: {}, missions: {}, contracts: {}, capabilities: {},
        artifacts: {}, attestations: {}, provenance: {}, budget: {}, revokedCapabilities: {},
        lastHash: null, eventCount: 0 })
      undo.push(() => { journal.replay = original.replay })
      break
    case 'journal.idempotency':
      // Append a second event for a retry instead of reusing the first.
      runtime.admit = async (command, actor) => {
        await original.admit(command, actor)
        return original.admit(Object.assign({}, command, { id: command.id + '-again', at: 0 }), actor)
      }
      undo.push(() => { runtime.admit = original.admit })
      break
    case 'journal.restore-fail-closed':
      // Accept any log, including one whose chain is broken.
      swapMethod(adapter, 'restore', () => ({ journal, runtime }), undo)
      break
    case 'journal.restore-continues':
      // Pretend to restore but report a restarted chain on the next append.
      swapMethod(adapter, 'restore', () => ({
        journal,
        runtime: {
          admit: async () => ({ accepted: true, event: { id: 'event-1', previousHash: null }, receipt: {} }),
        },
      }), undo)
      break
    case 'events.cursor':
      // Ignore the cursor and return the whole log.
      journal.eventsSince = () => original.events()
      undo.push(() => { journal.eventsSince = undefined })
      break
    case 'policy.capability':
      // Authorize everything and skip the broker decision.
      runtime.createMission = async (command, actor) => original.admit(command, actor)
      runtime.admit = async () => ({ accepted: true, event: { id: 'event-1' }, receipt: {} })
      undo.push(() => { runtime.createMission = undefined; runtime.admit = original.admit })
      break
    case 'policy.revocation':
      runtime.createMission = async (command, actor) => original.admit(command, actor)
      runtime.admit = async () => ({ accepted: true, event: { id: 'event-1' }, receipt: {} })
      undo.push(() => { runtime.createMission = undefined; runtime.admit = original.admit })
      break
    case 'market.dependency':
      // Bypass the broker's dependency decision and append directly.
      runtime.claim = async (command, actor) => ({ accepted: true, event: await journal.append(command, actor), receipt: {} })
      undo.push(() => { runtime.claim = original.claim })
      break
    case 'market.holder':
      // Always submit as the real lease holder.
      runtime.submit = async (command) => original.submit(command, adapter.ids.principalId('worker'))
      undo.push(() => { runtime.submit = original.submit })
      break
    case 'budget.conservative':
      // Shrink every reservation so an over-budget request is admitted.
      runtime.reserve = async (command, actor) => original.reserve(Object.assign({}, command, { amount: 1 }), actor)
      undo.push(() => { runtime.reserve = original.reserve })
      break
    case 'refusal.atomicity':
      // A refusal that still writes a record.
      const leak = async (command, actor) => {
        try { return await original.admit(command, actor) } catch (error) {
          await original.admit({ type: 'principal.register', id: command.id + '-leak', at: 0,
            principal: { id: 'leaked', kind: 'agent', displayName: 'Leaked', epoch: 0 } },
            adapter.ids.principalId('host'))
          throw error
        }
      }
      runtime.createMission = leak
      runtime.claim = leak
      runtime.reserve = leak
      undo.push(() => { runtime.createMission = undefined; runtime.claim = original.claim; runtime.reserve = original.reserve })
      break
    default:
      break
  }
  return () => { for (const restore of undo.reverse()) restore() }
}

export function brokenAdapter(base, contract) {
  // The suite calls methods on THIS object, so tampers must patch it, not `base`.
  const adapter = {
    ids: base.ids,
    errorCode: base.errorCode,
    restore: typeof base.restore === 'function' ? base.restore.bind(base) : undefined,
  }
  adapter.open = async () => {
    const surfaces = await base.open()
    const restore = tamper(surfaces, contract, adapter)
    return Object.assign({}, surfaces, { close: () => { restore(); noop(); return surfaces.close?.() } })
  }
  return adapter
}

export async function assertSuiteDetects(runSuite, base, contract) {
  const result = await runSuite(brokenAdapter(base, contract))
  assert.equal(result.passedContracts < result.contracts, true, contract + ': the suite must fail a broken host')
  return result
}
