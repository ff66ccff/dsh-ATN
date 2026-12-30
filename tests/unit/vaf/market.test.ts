/**
 * VAF market tests: stable ready ordering, incremental dependency counters,
 * lease transfer, bounded retries, cancellation, and journal side effects.
 *
 * @module dsh-atn/tests/unit/vaf/market
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { InMemoryJournal } from '../../../src/vaf/journal.ts'
import { Market, type MarketBroker } from '../../../src/vaf/market.ts'
import {
  artifactHash,
  commandId,
  contractId,
  emptySnapshot,
  missionId,
  principalId,
  VafError,
  type ContractInput,
  type VafCommand,
  type VafEvent,
  type VafSnapshot,
} from '../../../src/vaf/protocol.ts'

const host = principalId('host')
const alice = principalId('alice')
const bob = principalId('bob')
const carol = principalId('carol')
const artifact = artifactHash('a'.repeat(64))
const artifactFor = (id: string) => artifactHash(createHash('sha256').update(id).digest('hex'))

class CountingJournal extends InMemoryJournal {
  contractEnumerations = 0
  private cachedView: VafSnapshot | undefined

  override view(): VafSnapshot {
    const current = super.view()
    if (this.cachedView === undefined
      || this.cachedView.eventCount !== current.eventCount
      || this.cachedView.lastHash !== current.lastHash) {
      const contracts = new Proxy(current.contracts, {
        ownKeys: (target) => {
          this.contractEnumerations += 1
          return Reflect.ownKeys(target)
        },
      })
      this.cachedView = { ...current, contracts }
    }
    return this.cachedView
  }
}

function brokerFor(journal: InMemoryJournal, terminalizeFailures = false): MarketBroker {
  return {
    view: () => journal.view(),
    eventsSince: (cursor) => journal.eventsSince(cursor),
    commit: (command, actor) => journal.append(command, actor),
    failContract: terminalizeFailures
      ? async (request, actor) => {
          await journal.append({
            type: 'contract.fail',
            id: commandId('fail:' + request.contractId + ':' + request.at),
            at: request.at,
            missionId: request.missionId,
            contractId: request.contractId,
            reason: request.reason,
          }, actor)
        }
      : async () => {},
  }
}

interface MarketFixture {
  readonly journal: InMemoryJournal
  readonly market: Market
  readonly mission: ReturnType<typeof missionId>
}

async function fixture(contracts: readonly ContractInput[], options: { leaseMs?: number; maxAttempts?: number; terminalizeFailures?: boolean } = {}): Promise<MarketFixture> {
  const journal = new InMemoryJournal()
  await journal.append({
    type: 'principal.register',
    id: commandId('register-host'),
    at: 1,
    principal: { id: host, kind: 'human', displayName: 'Host', epoch: 1 },
  }, host)
  const mission = missionId('mission-1')
  await journal.append({
    type: 'mission.create',
    id: commandId('create-mission'),
    at: 2,
    missionId: mission,
    objective: 'Exercise the scheduler',
    successCriteria: 'All contracts settle',
    constraints: 'No external calls',
    budget: 100,
    deadlineAt: 10_000,
    contracts,
  }, host)
  const market = new Market(brokerFor(journal, options.terminalizeFailures), options)
  market.sync()
  return { journal, market, mission }
}

function contract(id: string, dependsOn: readonly string[] = [], deadlineAt = 100): ContractInput {
  return {
    id: contractId(id),
    description: id,
    dependsOn: dependsOn.map(contractId),
    budget: 1,
    deadlineAt,
  }
}

async function accept(f: MarketFixture, contractIdValue: ReturnType<typeof contractId>, principal = host, at = 100): Promise<void> {
  const current = f.market.view().contracts[contractIdValue]
  if (current?.status === 'open') {
    await f.market.claim({ contractId: contractIdValue, principal, at, leaseMs: 50 })
  }
  const contractArtifact = artifactFor(contractIdValue)
  await f.journal.append({
    type: 'artifact.publish',
    id: commandId('publish-' + contractIdValue),
    at: at + 1,
    missionId: f.mission,
    contractId: contractIdValue,
    artifactHash: contractArtifact,
    labels: { confidentiality: 0, integrity: 0 },
  }, principal)
  await f.market.submit({ contractId: contractIdValue, principal, artifactHash: contractArtifact, at: at + 2 })
  await f.journal.append({
    type: 'attestation.issue',
    id: commandId('accept-' + contractIdValue),
    at: at + 3,
    missionId: f.mission,
    contractId: contractIdValue,
    artifactHash: contractArtifact,
    verdict: 'accepted',
    labels: { confidentiality: 0, integrity: 0 },
    expiresAt: 10_000,
  }, host)
  f.market.sync()
}

function hasCode(code: string): (error: unknown) => boolean {
  return (error) => error instanceof VafError && error.code === code
}

test('ready queue is stable and dependency counters unlock contracts incrementally', async () => {
  const f = await fixture([
    contract('child', ['root'], 10),
    contract('root', [], 30),
    contract('independent', [], 20),
    contract('grandchild', ['child'], 5),
  ])

  assert.deepEqual(f.market.ready().map((item) => item.id), ['independent', 'root'])
  assert.equal(f.market.remainingDependencies(contractId('child')), 1)
  assert.equal(f.market.remainingDependencies(contractId('grandchild')), 1)
  assert.equal(f.market.remainingDependencies(contractId('root')), 0)

  const first = await f.market.claimNext({ missionId: f.mission, principal: host, at: 100, leaseMs: 50 })
  assert.equal(first?.contract.id, 'independent')
  assert.deepEqual(f.market.ready().map((item) => item.id), ['root'])

  const root = await f.market.claimNext({ missionId: f.mission, principal: host, at: 150, leaseMs: 50 })
  assert.equal(root?.contract.id, 'root')
  await accept(f, contractId('root'), host, 150)
  assert.equal(f.market.remainingDependencies(contractId('child')), 0)
  assert.deepEqual(f.market.ready().map((item) => item.id), ['child'])

  await accept(f, contractId('child'), host, 250)
  assert.equal(f.market.remainingDependencies(contractId('grandchild')), 0)
  assert.deepEqual(f.market.ready().map((item) => item.id), ['grandchild'])
  assert.equal(await f.market.claimNext({ missionId: f.mission, principal: host, at: 350, leaseMs: 50 }).then((value) => value?.contract.id), 'grandchild')
})

test('equal priorities use contract id and missing or cyclic dependencies never become ready', async () => {
  const f = await fixture([
    contract('z-equal', [], 100),
    contract('a-equal', [], 100),
    contract('missing', ['does-not-exist'], 1),
    contract('cycle-a', ['cycle-b'], 1),
    contract('cycle-b', ['cycle-a'], 1),
  ])

  assert.deepEqual(f.market.ready().map((item) => item.id), ['a-equal', 'z-equal'])
  assert.equal(f.market.remainingDependencies(contractId('missing')), 1)
  assert.equal(f.market.remainingDependencies(contractId('cycle-a')), 1)
  assert.equal(f.market.remainingDependencies(contractId('cycle-b')), 1)
})

test('paused and cancelled missions remove ready work and reject new claims', async () => {
  const paused = await fixture([contract('one')])
  await paused.journal.append({
    type: 'mission.pause',
    id: commandId('pause'),
    at: 10,
    missionId: paused.mission,
  }, host)
  paused.market.sync()
  assert.deepEqual(paused.market.ready(), [])
  await assert.rejects(
    paused.market.claim({ contractId: contractId('one'), principal: host, at: 100, leaseMs: 10 }),
    hasCode('invalid-transition'),
  )

  const cancelled = await fixture([contract('one')])
  await cancelled.market.cancel({ missionId: cancelled.mission, principal: host, at: 10 })
  assert.deepEqual(cancelled.market.ready(), [])
  await assert.rejects(
    cancelled.market.claim({ contractId: contractId('one'), principal: host, at: 100, leaseMs: 10 }),
    hasCode('invalid-transition'),
  )
})

test('cancelled missions do not offer failure retries for in-flight leases', async () => {
  const f = await fixture([contract('one')])
  const id = contractId('one')
  await f.market.claim({ contractId: id, principal: alice, at: 100, leaseMs: 10 })
  await f.market.cancel({ missionId: f.mission, principal: host, at: 105 })

  await assert.rejects(f.market.failure({ contractId: id, principal: alice, at: 106 }), hasCode('invalid-transition'))
  assert.deepEqual(f.market.expiredLeases(1_000), [])
})

test('expired leases transfer after failure and retries stop at maxAttempts', async () => {
  const f = await fixture([contract('one')], { leaseMs: 10, maxAttempts: 3 })
  const id = contractId('one')

  const first = await f.market.claim({ contractId: id, principal: alice, at: 100, leaseMs: 10 })
  assert.equal(first.attempt, 1)
  assert.equal(first.contract.lease?.principal, alice)
  assert.equal(first.contract.lease?.expiresAt, 110)
  await assert.rejects(
    f.market.claim({ contractId: id, principal: bob, at: 109, leaseMs: 10 }),
    hasCode('already-claimed'),
  )
  await assert.rejects(
    f.market.submit({ contractId: id, principal: bob, artifactHash: artifact, at: 105 }),
    hasCode('invalid-transition'),
  )
  await assert.rejects(
    f.market.submit({ contractId: id, principal: alice, artifactHash: artifact, at: 111 }),
    hasCode('lease-expired'),
  )

  assert.deepEqual(await f.market.failure({ contractId: id, principal: alice, at: 105 }), {
    contractId: id,
    outcome: 'waiting',
    retryAt: 110,
    attempt: 1,
    remainingAttempts: 2,
  })
  assert.deepEqual(f.market.expiredLeases(109), [])
  assert.deepEqual(f.market.expiredLeases(110).map((item) => item.id), ['one'])
  assert.deepEqual(await f.market.failure({ contractId: id, principal: alice, at: 110 }), {
    contractId: id,
    outcome: 'retry',
    retryAt: 110,
    attempt: 1,
    remainingAttempts: 2,
  })

  const second = await f.market.claim({ contractId: id, principal: bob, at: 110, leaseMs: 10 })
  assert.equal(second.attempt, 2)
  assert.equal(second.contract.lease?.principal, bob)
  const third = await f.market.claim({ contractId: id, principal: carol, at: 120, leaseMs: 10 })
  assert.equal(third.attempt, 3)
  assert.deepEqual(await f.market.failure({ contractId: id, principal: carol, at: 130 }), {
    contractId: id,
    outcome: 'exhausted',
    retryAt: 130,
    attempt: 3,
    remainingAttempts: 0,
  })
  await assert.rejects(
    f.market.claim({ contractId: id, principal: host, at: 130, leaseMs: 10 }),
    hasCode('invalid-transition'),
  )
})

test('retry exhaustion invokes durable terminalization before returning', async () => {
  const mid = missionId('m')
  const id = contractId('one')
  let snapshot: VafSnapshot = {
    ...emptySnapshot(),
    eventCount: 1,
    missions: {
      m: { id: mid, objective: '', successCriteria: '', constraints: '', budget: 1, deadlineAt: 1_000, status: 'executing', contractIds: [id], createdAt: 0 },
    },
    contracts: {
      one: { id, missionId: mid, description: '', dependsOn: [], budget: 1, deadlineAt: 100, status: 'running', lease: { principal: alice, expiresAt: 110 } },
    },
  }
  const events: VafEvent[] = [
    { payload: { type: 'contract.claim', missionId: mid, contractId: id } } as VafEvent,
  ]
  const calls: { request: unknown; actor: typeof alice }[] = []
  const port: MarketBroker = {
    view: () => snapshot,
    eventsSince: (cursor) => events.slice(cursor),
    commit: async () => { throw new Error('unused') },
    failContract: async (request, actor) => {
      calls.push({ request, actor })
      snapshot = {
        ...snapshot,
        eventCount: 2,
        missions: { m: { ...snapshot.missions.m!, status: 'failed' } },
        contracts: { one: { ...snapshot.contracts.one!, status: 'rejected', lease: undefined } },
      }
      events.push({ payload: { type: 'contract.fail', ...request } } as unknown as VafEvent)
    },
  }
  const market = new Market(port, { maxAttempts: 1 })
  market.sync()

  const decision = await market.failure({ contractId: id, principal: alice, at: 110 })
  assert.equal(decision.outcome, 'exhausted')
  assert.deepEqual(calls, [{
    request: { missionId: mid, contractId: id, reason: 'retry-exhausted', at: 110 },
    actor: alice,
  }])
  assert.equal(snapshot.contracts.one?.status, 'rejected')
  assert.equal(snapshot.missions.m?.status, 'failed')
  assert.deepEqual(market.expiredLeases(110), [])

  const retry = await market.failure({ contractId: id, principal: alice, at: 110 })
  assert.equal(retry.outcome, 'exhausted')
  assert.equal(calls.length, 1)
})

test('concurrent exhausted failures share one terminalization side effect', async () => {
  const mid = missionId('m')
  const id = contractId('one')
  let snapshot: VafSnapshot = {
    ...emptySnapshot(),
    eventCount: 1,
    missions: {
      m: { id: mid, objective: '', successCriteria: '', constraints: '', budget: 1, deadlineAt: 1_000, status: 'executing', contractIds: [id], createdAt: 0 },
    },
    contracts: {
      one: { id, missionId: mid, description: '', dependsOn: [], budget: 1, deadlineAt: 100, status: 'running', lease: { principal: alice, expiresAt: 110 } },
    },
  }
  const events: VafEvent[] = [
    { payload: { type: 'contract.claim', missionId: mid, contractId: id } } as VafEvent,
  ]
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  let calls = 0
  const port: MarketBroker = {
    view: () => snapshot,
    eventsSince: (cursor) => events.slice(cursor),
    commit: async () => { throw new Error('unused') },
    failContract: async (request) => {
      calls += 1
      await gate
      snapshot = {
        ...snapshot,
        eventCount: 2,
        missions: { m: { ...snapshot.missions.m!, status: 'failed' } },
        contracts: { one: { ...snapshot.contracts.one!, status: 'rejected', lease: undefined } },
      }
      events.push({ payload: { type: 'contract.fail', ...request } } as unknown as VafEvent)
    },
  }
  const market = new Market(port, { maxAttempts: 1 })
  market.sync()

  const first = market.failure({ contractId: id, principal: alice, at: 110 })
  const second = market.failure({ contractId: id, principal: alice, at: 110 })
  assert.equal(calls, 1)
  release()
  assert.deepEqual((await Promise.all([first, second])).map((item) => item.outcome), ['exhausted', 'exhausted'])
  assert.equal(calls, 1)
})

test('a post-commit sync failure keeps the exhausted decision idempotent', async () => {
  const mid = missionId('m')
  const id = contractId('one')
  let snapshot: VafSnapshot = {
    ...emptySnapshot(),
    eventCount: 1,
    missions: {
      m: { id: mid, objective: '', successCriteria: '', constraints: '', budget: 1, deadlineAt: 1_000, status: 'executing', contractIds: [id], createdAt: 0 },
    },
    contracts: {
      one: { id, missionId: mid, description: '', dependsOn: [], budget: 1, deadlineAt: 100, status: 'running', lease: { principal: alice, expiresAt: 110 } },
    },
  }
  const events: VafEvent[] = [
    { payload: { type: 'contract.claim', missionId: mid, contractId: id } } as VafEvent,
  ]
  let failSync = false
  let calls = 0
  const port: MarketBroker = {
    view: () => snapshot,
    eventsSince: (cursor) => {
      if (failSync) throw new Error('post-commit sync read')
      return events.slice(cursor)
    },
    commit: async () => { throw new Error('unused') },
    failContract: async (request) => {
      calls += 1
      snapshot = {
        ...snapshot,
        eventCount: 2,
        missions: { m: { ...snapshot.missions.m!, status: 'failed' } },
        contracts: { one: { ...snapshot.contracts.one!, status: 'rejected', lease: undefined } },
      }
      events.push({ payload: { type: 'contract.fail', ...request } } as unknown as VafEvent)
      failSync = true
    },
  }
  const market = new Market(port, { maxAttempts: 1 })
  market.sync()

  const first = await market.failure({ contractId: id, principal: alice, at: 110 })
  const retry = await market.failure({ contractId: id, principal: alice, at: 110 })
  assert.deepEqual([first.outcome, retry.outcome], ['exhausted', 'exhausted'])
  assert.equal(calls, 1)

  failSync = false
  market.sync()
  assert.equal(snapshot.contracts.one?.status, 'rejected')
})

test('repeating the same claim request is journal-idempotent', async () => {
  const f = await fixture([contract('one')])
  const request = { contractId: contractId('one'), principal: alice, at: 100, leaseMs: 10 }
  const first = await f.market.claim(request)
  const eventCount = f.journal.view().eventCount

  const retry = await f.market.claim(request)
  assert.deepEqual(retry.event, first.event)
  assert.equal(retry.attempt, first.attempt)
  assert.equal(f.journal.view().eventCount, eventCount)
})

test('repeating the same submission request is journal-idempotent', async () => {
  const f = await fixture([contract('one')])
  const id = contractId('one')
  await f.market.claim({ contractId: id, principal: alice, at: 100, leaseMs: 10 })
  const request = { contractId: id, principal: alice, artifactHash: artifact, at: 105 }
  const first = await f.market.submit(request)
  const eventCount = f.journal.view().eventCount

  const retry = await f.market.submit(request)
  assert.deepEqual(retry.event, first.event)
  assert.equal(retry.contract.status, 'submitted')
  assert.equal(f.journal.view().eventCount, eventCount)
})

test('invalid claims and cancellation failures leave the journal unchanged', async () => {
  const f = await fixture([contract('root'), contract('child', ['root'])])
  const before = f.journal.view()

  await assert.rejects(
    f.market.claim({ contractId: contractId('child'), principal: host, at: 100, leaseMs: 10 }),
    hasCode('invalid-transition'),
  )
  await assert.rejects(
    f.market.claim({ contractId: contractId('unknown'), principal: host, at: 100, leaseMs: 10 }),
    hasCode('unknown-resource'),
  )
  await assert.rejects(
    f.market.claim({ contractId: contractId('root'), principal: host, at: 100, leaseMs: 0 }),
    hasCode('invalid-request'),
  )
  assert.equal(f.journal.view(), before)
})

test('ready heap invalidates stale entries when a contract is re-added with a new deadline', () => {
  const mid = missionId('m')
  const child = contractId('child')
  const other = contractId('other')
  let snapshot: VafSnapshot = {
    ...emptySnapshot(),
    missions: {
      m: { id: mid, objective: '', successCriteria: '', constraints: '', budget: 1, deadlineAt: 1_000, status: 'planning', contractIds: [child, other], createdAt: 0 },
    },
    contracts: {
      child: { id: child, missionId: mid, description: '', dependsOn: [], budget: 1, deadlineAt: 1, status: 'open' },
      other: { id: other, missionId: mid, description: '', dependsOn: [], budget: 1, deadlineAt: 20, status: 'open' },
    },
  }
  const events = [
    { payload: { type: 'contract.claim', contractId: child } } as VafEvent,
    { payload: { type: 'contract.claim', contractId: child } } as VafEvent,
  ]
  const port: MarketBroker = {
    view: () => snapshot,
    eventsSince: (cursor) => events.slice(cursor),
    commit: async () => { throw new Error('unused') },
    failContract: async () => {},
  }
  const market = new Market(port)
  market.sync()

  snapshot = {
    ...snapshot,
    eventCount: 1,
    contracts: { ...snapshot.contracts, child: { ...snapshot.contracts.child!, status: 'running', lease: { principal: alice, expiresAt: 100 } } },
  }
  market.sync()
  snapshot = {
    ...snapshot,
    eventCount: 2,
    contracts: { ...snapshot.contracts, child: { ...snapshot.contracts.child!, status: 'open', deadlineAt: 200, lease: undefined } },
  }
  market.sync()

  assert.deepEqual(market.ready(mid).map((item) => item.id), ['other', 'child'])
})

test('a transient rebuild read failure is retried instead of caching an empty market', () => {
  const mid = missionId('m')
  const id = contractId('one')
  const snapshot: VafSnapshot = {
    ...emptySnapshot(),
    missions: {
      m: { id: mid, objective: '', successCriteria: '', constraints: '', budget: 1, deadlineAt: 100, status: 'planning', contractIds: [id], createdAt: 0 },
    },
    contracts: {
      one: { id, missionId: mid, description: '', dependsOn: [], budget: 1, deadlineAt: 10, status: 'open' },
    },
  }
  let fail = true
  let reads = 0
  const port: MarketBroker = {
    view: () => snapshot,
    eventsSince: () => {
      reads += 1
      if (fail) {
        fail = false
        throw new Error('transient replay read')
      }
      return []
    },
    commit: async () => { throw new Error('unused') },
    failContract: async () => {},
  }
  const market = new Market(port)

  assert.throws(() => market.sync(), /transient replay read/)
  assert.deepEqual(market.ready().map((item) => item.id), ['one'])
  assert.equal(reads, 2)
})

test('market sync consumes only new journal events after the initial snapshot', async () => {
  const journal = new CountingJournal()
  await journal.append({
    type: 'principal.register',
    id: commandId('register'),
    at: 1,
    principal: { id: host, kind: 'human', displayName: 'Host', epoch: 1 },
  }, host)
  await journal.append({
    type: 'mission.create',
    id: commandId('mission'),
    at: 2,
    missionId: missionId('m'),
    objective: 'count deltas',
    successCriteria: 'bounded sync',
    constraints: '',
    budget: 1,
    deadlineAt: 100,
    contracts: [contract('one')],
  }, host)

  const cursors: number[] = []
  const port: MarketBroker = {
    commit: (command: VafCommand, actor) => journal.append(command, actor),
    view: () => journal.view(),
    eventsSince: (cursor) => {
      cursors.push(cursor)
      return journal.eventsSince(cursor)
    },
    failContract: async () => {},
  }
  const market = new Market(port)
  market.sync()
  assert.deepEqual(cursors, [0])
  const enumerationsAfterRebuild = journal.contractEnumerations
  market.sync()
  assert.deepEqual(cursors, [0])
  assert.equal(journal.contractEnumerations, enumerationsAfterRebuild)

  await journal.append({
    type: 'contract.claim',
    id: commandId('claim'),
    at: 10,
    missionId: missionId('m'),
    contractId: contractId('one'),
    leaseMs: 10,
  }, host)
  market.sync()
  assert.deepEqual(cursors, [0, 2])
  assert.equal(journal.contractEnumerations, enumerationsAfterRebuild)
  assert.equal(market.attempts(contractId('one')), 1)
})

test('mission.resume restores ready work through incremental synchronization', async () => {
  const f = await fixture([contract('one')])
  await f.journal.append({
    type: 'mission.pause',
    id: commandId('pause'),
    at: 10,
    missionId: f.mission,
  }, host)
  f.market.sync()
  assert.deepEqual(f.market.ready(), [])

  await f.journal.append({
    type: 'mission.resume',
    id: commandId('resume'),
    at: 20,
    missionId: f.mission,
  }, host)
  f.market.sync()

  assert.deepEqual(f.market.ready(f.mission).map((item) => item.id), ['one'])
  const claimed = await f.market.claimNext({ missionId: f.mission, principal: host, at: 100, leaseMs: 10 })
  assert.equal(claimed?.contract.id, 'one')
  assert.equal(claimed?.attempt, 1)
})

test('contract.reopen resets retry state and permits a fresh exhaustion cycle', async () => {
  const f = await fixture([contract('one')], { maxAttempts: 1, terminalizeFailures: true })
  const id = contractId('one')
  const first = await f.market.claim({ contractId: id, principal: alice, at: 100, leaseMs: 10 })
  assert.equal(first.attempt, 1)
  assert.equal((await f.market.failure({ contractId: id, principal: alice, at: 110 })).outcome, 'exhausted')
  assert.equal(f.market.view().contracts[id]?.status, 'rejected')

  await f.journal.append({
    type: 'contract.reopen',
    id: commandId('reopen-first-cycle'),
    at: 111,
    missionId: f.mission,
    contractId: id,
  }, host)
  const reopened = f.market.sync()

  assert.equal(reopened.missions[f.mission]?.status, 'failed')
  assert.equal(reopened.contracts[id]?.status, 'open')
  assert.deepEqual(f.market.ready(f.mission), [])
  assert.equal(f.market.attempts(id), 0)

  await f.journal.append({
    type: 'mission.resume',
    id: commandId('resume-first-cycle'),
    at: 112,
    missionId: f.mission,
  }, host)
  const resumed = f.market.sync()
  assert.equal(resumed.missions[f.mission]?.status, 'executing')
  assert.deepEqual(f.market.ready(f.mission).map((item) => item.id), ['one'])

  const second = await f.market.claim({ contractId: id, principal: bob, at: 120, leaseMs: 10 })
  assert.equal(second.attempt, 1)
  assert.equal((await f.market.failure({ contractId: id, principal: bob, at: 130 })).outcome, 'exhausted')
  assert.equal(f.journal.eventsSince(0).filter((event) => event.payload.type === 'contract.fail').length, 2)
  assert.equal(f.market.view().contracts[id]?.status, 'rejected')
})

test('rebuild reconciles attempt counters to claims since the latest reopen', async () => {
  const f = await fixture([contract('one')], { maxAttempts: 1, terminalizeFailures: true })
  const id = contractId('one')
  await f.market.claim({ contractId: id, principal: alice, at: 100, leaseMs: 10 })
  await f.market.failure({ contractId: id, principal: alice, at: 110 })
  await f.journal.append({
    type: 'contract.reopen',
    id: commandId('reopen-before-rebuild'),
    at: 111,
    missionId: f.mission,
    contractId: id,
  }, host)
  await f.journal.append({
    type: 'mission.resume',
    id: commandId('resume-before-rebuild'),
    at: 112,
    missionId: f.mission,
  }, host)
  await f.journal.append({
    type: 'contract.claim',
    id: commandId('claim-after-reopen'),
    at: 120,
    missionId: f.mission,
    contractId: id,
    leaseMs: 10,
  }, bob)

  const recovered = new Market(brokerFor(f.journal), { maxAttempts: 2 })
  recovered.sync()
  assert.equal(recovered.attempts(id), 1)
  const claimed = await recovered.claim({ contractId: id, principal: carol, at: 130, leaseMs: 10 })
  assert.equal(claimed.attempt, 2)
})
