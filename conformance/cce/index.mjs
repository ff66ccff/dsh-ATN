/**
 * Portable CCE conformance suite. Ships in the npm tarball and imports no
 * repository internals, test fixtures, providers or test runner.
 *
 * The caller supplies an adapter exposing the package's own public primitives, so
 * a host can point the same contracts at its real journal, runtime and evidence
 * store instead of the in-memory reference ones.
 */
import assert from 'node:assert/strict'

export const CCE_CONTRACTS = [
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
  'mission.derivation',
  'refusal.atomicity',
]

const LABELS = { confidentiality: 0, integrity: 100 }

function codeOf(adapter, error) {
  if (typeof adapter.errorCode === 'function') return adapter.errorCode(error)
  return error && typeof error === 'object' && 'code' in error ? error.code : undefined
}

async function expectCode(adapter, operation, code, label) {
  let thrown
  try {
    await operation()
  } catch (error) {
    thrown = error
  }
  assert.ok(thrown, label + ': expected the operation to be refused')
  assert.equal(codeOf(adapter, thrown), code, label + ': stable refusal code')
}

function environment(adapter, runtime) {
  const ids = adapter.ids
  let counter = 0
  const nextId = (prefix) => prefix + '-' + (++counter)
  return {
    ids,
    runtime,
    command(type, payload) { return Object.assign({ type, id: ids.commandId(nextId('command')), at: 0 }, payload) },
    async seed(journal) {
      // The first Host principal has to enter the journal directly: the broker
      // cannot authorize an actor that is not registered yet.
      await journal.append({
        type: 'principal.register', id: ids.commandId('command-host'), at: 0,
        principal: { id: ids.principalId('host'), kind: 'human', displayName: 'Host', epoch: 0 },
      }, ids.principalId('host'))
      await runtime.registerPrincipal({
        type: 'principal.register', id: ids.commandId('command-worker'), at: 0,
        principal: { id: ids.principalId('worker'), kind: 'agent', displayName: 'Worker', epoch: 1 },
      }, ids.principalId('host'))
      return journal
    },
    async grant(action, resource, principal = 'worker') {
      // A capability's epoch must match its principal, so read it instead of
      // assuming one.
      const registered = runtime.snapshot().principals[ids.principalId(principal)]
      const epoch = registered === undefined ? 0 : registered.epoch
      await runtime.admit({
        type: 'capability.issue', id: ids.commandId(nextId('capability-command')), at: 0,
        capability: {
          id: nextId('capability'), issuer: ids.principalId('host'), principal: ids.principalId(principal),
          action, resource, labels: LABELS, expiresAt: 1_000_000, epoch, caveats: [],
        },
      }, ids.principalId('host'))
    },
    mission(overrides = {}) {
      return {
        type: 'mission.create', id: ids.commandId(nextId('mission-command')), at: 0,
        missionId: ids.missionId('mission-1'), objective: 'Conformance', successCriteria: 'Contracts hold',
        constraints: 'No provider', budget: 100, deadlineAt: 900_000,
        contracts: [
          { id: ids.contractId('contract-1'), description: 'First', budget: 40, deadlineAt: 800_000 },
          { id: ids.contractId('contract-2'), description: 'Second', budget: 40, deadlineAt: 800_000, dependsOn: [ids.contractId('contract-1')] },
        ],
        ...overrides,
      }
    },
  }
}

const CHECKS = {
  async 'journal.hash-chain'(adapter, runtime, journal) {
    const env = environment(adapter, runtime)
    await env.seed(journal)
    const events = journal.events()
    assert.equal(events.length, 2)
    events.forEach((event, index) => {
      assert.equal(String(event.id), 'event-' + (index + 1), 'sequential event id')
      assert.match(String(event.hash), /^[0-9a-f]{64}$/, 'sha-256 hash')
      assert.equal(event.previousHash, index === 0 ? null : events[index - 1].hash, 'previous hash links the chain')
    })
  },
  async 'journal.replay-determinism'(adapter, runtime, journal) {
    const env = environment(adapter, runtime)
    await env.seed(journal)
    await env.grant('mission.create', 'mission-1', 'host')
    await runtime.admit(env.mission(), adapter.ids.principalId('host'))
    const events = journal.events()
    assert.deepEqual(journal.replay(events), journal.snapshot(), 'replay reaches the live snapshot')
    const copy = adapter.openJournal ? adapter.openJournal(events) : undefined
    if (copy !== undefined) assert.deepEqual(copy.snapshot(), journal.snapshot(), 'a restored journal matches')
  },
  async 'journal.idempotency'(adapter, runtime, journal) {
    const env = environment(adapter, runtime)
    await env.seed(journal)
    const host = adapter.ids.principalId('host')
    await env.grant('mission.create', 'mission-1', 'host')
    const command = env.mission()
    const first = await runtime.admit(command, host)
    const before = journal.snapshot()
    const replay = await runtime.admit(Object.assign({}, command, { at: 5 }), host)
    assert.equal(replay.event.id, first.event.id, 'a retry returns the first event')
    assert.deepEqual(journal.snapshot(), before, 'a retry appends nothing')
    await expectCode(adapter, () => runtime.admit(Object.assign({}, command, { objective: 'Changed' }), host),
      'idempotency-conflict', 'idempotency')
    assert.deepEqual(journal.snapshot(), before, 'a conflicting retry changes nothing')
  },
  async 'journal.restore-fail-closed'(adapter, runtime, journal) {
    const env = environment(adapter, runtime)
    await env.seed(journal)
    assert.equal(typeof adapter.restore, 'function', 'the adapter must expose restore(events)')
    const events = journal.events()
    const tampered = events.map((event, index) => index === 1 ? Object.assign({}, event, { hash: 'f'.repeat(64) }) : event)
    await expectCode(adapter, () => Promise.resolve().then(() => adapter.restore(tampered)), 'journal-corrupt',
      'restore rejects a broken hash chain')
    await expectCode(adapter, () => Promise.resolve().then(() => adapter.restore([events[1], events[0]])),
      'journal-corrupt', 'restore rejects a reordered log')
    const restored = adapter.restore(events)
    assert.deepEqual(restored.journal.snapshot(), journal.snapshot(), 'a valid log restores intact')
  },
  async 'journal.restore-continues'(adapter, runtime, journal) {
    const env = environment(adapter, runtime)
    await env.seed(journal)
    assert.equal(typeof adapter.restore, 'function', 'the adapter must expose restore(events)')
    await env.grant('mission.create', 'mission-1', 'host')
    const events = journal.events()
    const restored = adapter.restore(events)
    const continued = await restored.runtime.admit(env.mission(), adapter.ids.principalId('host'))
    assert.equal(String(continued.event.id), 'event-' + (events.length + 1), 'ids continue after restore')
    assert.equal(continued.event.previousHash, events.at(-1).hash, 'the hash chain continues after restore')
    assert.deepEqual(restored.journal.replay(restored.journal.events()), restored.journal.snapshot(),
      'replay still matches after a post-restore append')
  },
  async 'events.cursor'(adapter, runtime, journal) {
    const env = environment(adapter, runtime)
    await env.seed(journal)
    const all = journal.events()
    assert.deepEqual(journal.eventsSince(1), all.slice(1), 'cursor tail matches the full log tail')
    assert.equal(journal.eventsSince(all.length).length, 0)
    await expectCode(adapter, () => Promise.resolve().then(() => journal.eventsSince(-1)), 'invalid-request', 'cursor')
  },
  async 'policy.capability'(adapter, runtime, journal) {
    const env = environment(adapter, runtime)
    await env.seed(journal)
    const before = journal.snapshot()
    await expectCode(adapter, () => runtime.createMission(env.mission(), adapter.ids.principalId('worker')),
      'capability-missing', 'policy')
    assert.deepEqual(journal.snapshot(), before, 'a denied command is atomic')
    await env.grant('mission.create', 'mission-1')
    await runtime.createMission(env.mission(), adapter.ids.principalId('worker'))
    assert.ok(journal.snapshot().missions['mission-1'], 'the granted command is accepted')
  },
  async 'policy.revocation'(adapter, runtime, journal) {
    const env = environment(adapter, runtime)
    await env.seed(journal)
    await env.grant('mission.create', 'mission-1')
    const capabilityId = Object.keys(journal.snapshot().capabilities)[0]
    await runtime.admit({ type: 'capability.revoke', id: adapter.ids.commandId('command-revoke'), at: 0,
      capabilityId, epoch: 1 }, adapter.ids.principalId('host'))
    const before = journal.snapshot()
    await expectCode(adapter, () => runtime.createMission(env.mission(), adapter.ids.principalId('worker')),
      'capability-revoked', 'revocation')
    assert.deepEqual(journal.snapshot(), before, 'a revoked capability is atomic')
  },
  async 'market.dependency'(adapter, runtime, journal) {
    const env = environment(adapter, runtime)
    await env.seed(journal)
    for (const action of ['mission.create', 'budget.reserve']) await env.grant(action, 'mission-1')
    // Both Contracts need their own claim capability: authorization runs before
    // the dependency check, so a narrower grant would mask that check.
    for (const contract of ['contract-1', 'contract-2']) {
      await env.grant('contract.claim', contract)
    }
    await runtime.createMission(env.mission(), adapter.ids.principalId('worker'))
    const claim = (contract) => runtime.claim({ type: 'contract.claim', id: adapter.ids.commandId('command-claim-' + contract),
      at: 0, missionId: adapter.ids.missionId('mission-1'), contractId: adapter.ids.contractId(contract), leaseMs: 1_000 },
      adapter.ids.principalId('worker'))
    await expectCode(adapter, () => claim('contract-2'), 'invalid-transition', 'dependency')
    assert.equal(journal.snapshot().contracts['contract-2'].status, 'open', 'the refused claim took no lease')
    await claim('contract-1')
    assert.equal(journal.snapshot().contracts['contract-1'].status, 'leased')
  },
  async 'market.holder'(adapter, runtime, journal) {
    const env = environment(adapter, runtime)
    await env.seed(journal)
    for (const action of ['mission.create', 'contract.claim', 'contract.submit']) {
      await env.grant(action, action === 'mission.create' ? 'mission-1' : 'contract-1')
    }
    await runtime.registerPrincipal({ type: 'principal.register', id: adapter.ids.commandId('command-intruder'), at: 0,
      principal: { id: adapter.ids.principalId('intruder'), kind: 'agent', displayName: 'Intruder', epoch: 0 } },
      adapter.ids.principalId('host'))
    await runtime.createMission(env.mission(), adapter.ids.principalId('worker'))
    await runtime.claim({ type: 'contract.claim', id: adapter.ids.commandId('command-claim'), at: 0,
      missionId: adapter.ids.missionId('mission-1'), contractId: adapter.ids.contractId('contract-1'), leaseMs: 1_000 },
      adapter.ids.principalId('worker'))
    assert.equal(journal.snapshot().contracts['contract-1'].status, 'leased')
    await env.grant('contract.submit', 'contract-1', 'intruder')
    const bytes = new TextEncoder().encode('holder artifact')
    const { createHash } = await import('node:crypto')
    const hash = adapter.ids.artifactHash(createHash('sha256').update(bytes).digest('hex'))
    await env.grant('artifact.publish', hash, 'worker')
    await runtime.publishArtifact({ type: 'artifact.publish', id: adapter.ids.commandId('command-publish-holder'), at: 0,
      missionId: adapter.ids.missionId('mission-1'), contractId: adapter.ids.contractId('contract-1'),
      artifactHash: hash, labels: { confidentiality: 0, integrity: 0 }, inputs: [] }, adapter.ids.principalId('worker'), bytes)
    const before = journal.snapshot()
    await expectCode(adapter, () => runtime.submit({ type: 'contract.submit', id: adapter.ids.commandId('command-submit'), at: 1,
      missionId: adapter.ids.missionId('mission-1'), contractId: adapter.ids.contractId('contract-1'), artifactHash: hash },
      adapter.ids.principalId('intruder')), 'invalid-transition', 'holder')
    assert.deepEqual(journal.snapshot(), before, 'a non-holder submit is atomic')
  },
  async 'budget.conservative'(adapter, runtime, journal) {
    const env = environment(adapter, runtime)
    await env.seed(journal)
    await env.grant('mission.create', 'mission-1')
    await env.grant('budget.reserve', 'mission-1')
    await runtime.createMission(env.mission({ budget: 10, contracts: [{ id: adapter.ids.contractId('contract-1'), description: 'Only', budget: 10, deadlineAt: 800_000 }] }), adapter.ids.principalId('worker'))
    await expectCode(adapter, () => runtime.reserve({ type: 'budget.reserve', id: adapter.ids.commandId('command-over'), at: 0,
      missionId: adapter.ids.missionId('mission-1'), amount: 11 }, adapter.ids.principalId('worker')), 'budget-exceeded', 'budget')
    const reserved = await runtime.reserve({ type: 'budget.reserve', id: adapter.ids.commandId('command-reserve'), at: 0,
      missionId: adapter.ids.missionId('mission-1'), amount: 10 }, adapter.ids.principalId('worker'))
    const reservationId = 'reservation-' + reserved.event.id
    await env.grant('budget.settle', reservationId, 'host')
    await runtime.settle({ type: 'budget.settle', id: adapter.ids.commandId('command-settle'), at: 0,
      reservationId, outcome: 'unknown' }, adapter.ids.principalId('host'))
    assert.equal(journal.snapshot().budget[reservationId].state, 'unknown', 'unknown stays explicit')
    await expectCode(adapter, () => runtime.reserve({ type: 'budget.reserve', id: adapter.ids.commandId('command-again'), at: 0,
      missionId: adapter.ids.missionId('mission-1'), amount: 1 }, adapter.ids.principalId('worker')), 'budget-exceeded',
      'an unknown settlement keeps its full amount occupied')
  },
  async 'mission.derivation'(adapter, runtime, journal) {
    const env = environment(adapter, runtime)
    await env.seed(journal)
    const host = adapter.ids.principalId('host')
    const worker = adapter.ids.principalId('worker')
    // An Artifact capability is scoped to the content hash, not the Contract.
    const bytes = new TextEncoder().encode('artifact')
    const { createHash } = await import('node:crypto')
    const hash = adapter.ids.artifactHash(createHash('sha256').update(bytes).digest('hex'))
    for (const action of ['mission.create', 'contract.claim', 'contract.submit']) {
      await env.grant(action, action === 'mission.create' ? 'mission-1' : 'contract-1', 'worker')
    }
    await env.grant('artifact.publish', hash, 'worker')
    await runtime.createMission(env.mission({ budget: 100, contracts: [{ id: adapter.ids.contractId('contract-1'), description: 'Only', budget: 100, deadlineAt: 800_000 }] }), worker)
    const status = () => journal.snapshot().missions['mission-1'].status
    assert.equal(status(), 'open')
    await runtime.claim({ type: 'contract.claim', id: adapter.ids.commandId('command-claim'), at: 1,
      missionId: adapter.ids.missionId('mission-1'), contractId: adapter.ids.contractId('contract-1'), leaseMs: 1_000 }, worker)
    assert.equal(status(), 'executing')
    await runtime.publishArtifact({ type: 'artifact.publish', id: adapter.ids.commandId('command-publish'), at: 2,
      missionId: adapter.ids.missionId('mission-1'), contractId: adapter.ids.contractId('contract-1'),
      artifactHash: hash, labels: { confidentiality: 0, integrity: 0 }, inputs: [] }, worker, bytes)
    await runtime.submit({ type: 'contract.submit', id: adapter.ids.commandId('command-submit'), at: 3,
      missionId: adapter.ids.missionId('mission-1'), contractId: adapter.ids.contractId('contract-1'), artifactHash: hash }, worker)
    assert.equal(status(), 'verifying')
    await runtime.attest({ type: 'attestation.issue', id: adapter.ids.commandId('command-attest'), at: 4,
      missionId: adapter.ids.missionId('mission-1'), contractId: adapter.ids.contractId('contract-1'), artifactHash: hash,
      verdict: 'accepted', labels: { confidentiality: 0, integrity: 0 }, expiresAt: 900_000 }, host)
    assert.equal(status(), 'settled')
  },
  async 'refusal.atomicity'(adapter, runtime, journal) {
    const env = environment(adapter, runtime)
    await env.seed(journal)
    const worker = adapter.ids.principalId('worker')
    const attempts = [
      () => runtime.createMission(env.mission(), worker),
      () => runtime.claim({ type: 'contract.claim', id: adapter.ids.commandId('command-c'), at: 0,
        missionId: adapter.ids.missionId('mission-1'), contractId: adapter.ids.contractId('contract-1'), leaseMs: 10 }, worker),
      () => runtime.reserve({ type: 'budget.reserve', id: adapter.ids.commandId('command-r'), at: 0,
        missionId: adapter.ids.missionId('mission-1'), amount: 1 }, worker),
    ]
    for (const attempt of attempts) {
      const before = journal.snapshot()
      const beforeEvents = journal.events()
      await assert.rejects(attempt)
      assert.deepEqual(journal.snapshot(), before, 'a refusal leaves the projection untouched')
      assert.deepEqual(journal.events(), beforeEvents, 'a refusal appends nothing')
    }
  },
}

export async function runCceConformance(adapter) {
  const failures = []
  const results = []
  for (const contract of CCE_CONTRACTS) {
    let fixture
    try {
      fixture = await adapter.open()
      await CHECKS[contract](adapter, fixture.runtime, fixture.journal)
      results.push({ contract, passed: true })
    } catch (error) {
      failures.push({ contract, code: codeOf(adapter, error) ?? null,
        message: error && error.message ? error.message : String(error) })
      results.push({ contract, passed: false })
    } finally {
      try {
        if (fixture && typeof fixture.close === 'function') await fixture.close()
      } catch (error) {
        failures.push({ contract: contract + ':cleanup', message: error && error.message ? error.message : String(error) })
      }
    }
  }
  return { contracts: CCE_CONTRACTS.length, passedContracts: results.filter(row => row.passed).length,
    failed: failures.length, failures, results }
}
