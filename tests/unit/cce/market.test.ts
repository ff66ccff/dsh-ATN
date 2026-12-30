/**
 * CCE market tests: deterministic static-DAG readiness, FCFS ordering, lease
 * admission, failover, and side-effect-free decisions.
 *
 * @module dsh-atn/tests/unit/cce/market
 */
import { strict as assert } from 'node:assert'
import test from 'node:test'
import {
  artifactHash,
  commandId,
  contractId,
  emptySnapshot,
  missionId,
  principalId,
  CceError,
  type CceCommand,
  type CceSnapshot,
  type Contract,
  type Mission,
  type MissionStatus,
} from '../../../src/cce/protocol.ts'
import { Market } from '../../../src/cce/market.ts'

const mission = missionId('mission-market')
const otherMission = missionId('mission-other')
const holder = principalId('agent-holder')
const other = principalId('agent-other')

type ClaimCommand = Extract<CceCommand, { type: 'contract.claim' }>
type SubmitCommand = Extract<CceCommand, { type: 'contract.submit' }>

function makeMission(status: MissionStatus = 'open'): Mission {
  return {
    id: mission,
    objective: 'Exercise the static task market',
    successCriteria: 'Only ready contracts are claimable',
    constraints: 'No paid model calls',
    budget: 100,
    deadlineAt: 1_000,
    status,
    contractIds: [],
    createdAt: 1,
  }
}

function makeContract(id: string, overrides: Partial<Contract> = {}): Contract {
  return {
    id: contractId(id),
    missionId: mission,
    description: id,
    dependsOn: [],
    budget: 1,
    deadlineAt: 100,
    status: 'open',
    ...overrides,
  }
}

function makeSnapshot(options: {
  mission?: Mission
  contracts?: Record<string, Contract>
} = {}): CceSnapshot {
  return {
    ...emptySnapshot(),
    missions: { [mission]: options.mission ?? makeMission() },
    contracts: options.contracts ?? {},
  }
}

function claim(overrides: Partial<ClaimCommand> = {}): ClaimCommand {
  return {
    type: 'contract.claim',
    id: commandId('command-claim'),
    at: 50,
    missionId: mission,
    contractId: contractId('contract-a'),
    leaseMs: 10,
    ...overrides,
  }
}

function submit(overrides: Partial<SubmitCommand> = {}): SubmitCommand {
  return {
    type: 'contract.submit',
    id: commandId('command-submit'),
    at: 50,
    missionId: mission,
    contractId: contractId('contract-a'),
    artifactHash: artifactHash('a'.repeat(64)),
    ...overrides,
  }
}

function hasCode(code: CceError['code']): (error: unknown) => boolean {
  return (error: unknown) => error instanceof CceError && error.code === code
}

test('readyContracts returns only open contracts whose dependencies are accepted or settled', () => {
  const accepted = makeContract('dependency-accepted', { status: 'accepted' })
  const settled = makeContract('dependency-settled', { status: 'settled' })
  const ready = makeContract('ready', { dependsOn: [accepted.id, settled.id] })
  const blocked = makeContract('blocked', { dependsOn: [makeContract('dependency-open').id] })
  const missing = makeContract('missing-dependency', { dependsOn: [contractId('missing')] })
  const snapshot = makeSnapshot({
    contracts: {
      [accepted.id]: accepted,
      [settled.id]: settled,
      ready,
      blocked: { ...blocked, missionId: mission },
      missing,
      'dependency-open': makeContract('dependency-open', {
        status: 'leased',
        lease: { principal: holder, expiresAt: 80 },
      }),
      leased: makeContract('leased', { status: 'leased', lease: { principal: holder, expiresAt: 80 } }),
      submitted: makeContract('submitted', { status: 'submitted' }),
      rejected: makeContract('rejected', { status: 'rejected' }),
      foreign: makeContract('foreign', { missionId: otherMission }),
    },
  })

  assert.deepEqual(new Market(snapshot).readyContracts(mission), [ready])
})

test('readyContracts uses deadline then id for stable FCFS ordering', () => {
  const late = makeContract('late', { deadlineAt: 40 })
  const b = makeContract('b', { deadlineAt: 10 })
  const a = makeContract('a', { deadlineAt: 10 })
  const middle = makeContract('middle', { deadlineAt: 20 })
  const snapshot = makeSnapshot({
    contracts: { late, middle, b, a },
  })

  assert.deepEqual(new Market(snapshot).readyContracts(mission), [a, b, middle, late])
})

test('readyContracts is empty for terminal missions and available before terminal states', () => {
  const ready = makeContract('ready')
  for (const status of ['draft', 'open', 'executing', 'verifying'] as const) {
    const snapshot = makeSnapshot({ mission: makeMission(status), contracts: { ready } })
    assert.deepEqual(new Market(snapshot).readyContracts(mission), [ready], status)
  }
  for (const status of ['settled', 'failed', 'cancelled'] as const) {
    const snapshot = makeSnapshot({ mission: makeMission(status), contracts: { ready } })
    assert.deepEqual(new Market(snapshot).readyContracts(mission), [], status)
  }
})

test('readyContracts rejects an unknown mission without changing the snapshot', () => {
  const snapshot = makeSnapshot({ contracts: { a: makeContract('a') } })
  const before = structuredClone(snapshot)
  assert.throws(() => new Market(snapshot).readyContracts(missionId('missing')), hasCode('unknown-resource'))
  assert.deepEqual(snapshot, before)
})

test('decideClaim accepts an open contract and does not mutate it', () => {
  const contract = makeContract('contract-a')
  const snapshot = makeSnapshot({ contracts: { 'contract-a': contract } })
  const before = structuredClone(snapshot)

  assert.equal(new Market(snapshot).decideClaim(claim(), holder), contract)
  assert.deepEqual(snapshot, before)
})

test('decideClaim enforces accepted or settled dependencies for open and failover claims', () => {
  for (const status of ['open', 'leased', 'submitted', 'rejected'] as const) {
    const dependency = makeContract('dependency', { status })
    const dependent = makeContract('contract-a', { dependsOn: [dependency.id] })
    const market = new Market(makeSnapshot({
      contracts: { [dependency.id]: dependency, [dependent.id]: dependent },
    }))
    assert.throws(() => market.decideClaim(claim(), holder), hasCode('invalid-transition'), status)
  }

  const missing = makeContract('contract-a', { dependsOn: [contractId('missing')] })
  const missingMarket = new Market(makeSnapshot({ contracts: { [missing.id]: missing } }))
  assert.throws(() => missingMarket.decideClaim(claim(), holder), hasCode('invalid-transition'))

  const unfinished = makeContract('dependency')
  const expired = makeContract('contract-a', {
    dependsOn: [unfinished.id],
    status: 'leased',
    lease: { principal: holder, expiresAt: 50 },
  })
  const failoverMarket = new Market(makeSnapshot({
    contracts: { [unfinished.id]: unfinished, [expired.id]: expired },
  }))
  assert.throws(() => failoverMarket.decideClaim(claim({ at: 50 }), other), hasCode('invalid-transition'))

  for (const status of ['accepted', 'settled'] as const) {
    const dependency = makeContract('dependency', { status })
    const dependent = makeContract('contract-a', { dependsOn: [dependency.id] })
    const market = new Market(makeSnapshot({
      contracts: { [dependency.id]: dependency, [dependent.id]: dependent },
    }))
    assert.equal(market.decideClaim(claim(), holder), dependent, status)
  }
})

test('decideClaim rejects an unexpired lease as already claimed', () => {
  const contract = makeContract('contract-a', {
    status: 'leased',
    lease: { principal: holder, expiresAt: 51 },
  })
  const market = new Market(makeSnapshot({ contracts: { 'contract-a': contract } }))

  assert.throws(() => market.decideClaim(claim({ at: 50 }), other), hasCode('already-claimed'))
})

test('decideClaim permits failover at or after lease expiry', () => {
  for (const at of [50, 51]) {
    const contract = makeContract('contract-a', {
      status: 'leased',
      lease: { principal: holder, expiresAt: 50 },
    })
    const market = new Market(makeSnapshot({ contracts: { 'contract-a': contract } }))
    assert.equal(market.decideClaim(claim({ at }), other), contract)
  }
})

test('decideClaim rejects non-open and non-leased states', () => {
  for (const status of ['submitted', 'accepted', 'rejected', 'settled'] as const) {
    const contract = makeContract('contract-a', { status })
    const market = new Market(makeSnapshot({ contracts: { 'contract-a': contract } }))
    assert.throws(() => market.decideClaim(claim(), holder), hasCode('invalid-transition'), status)
  }
})

test('decideClaim reports unknown contracts and mission mismatches', () => {
  const market = new Market(makeSnapshot())
  assert.throws(() => market.decideClaim(claim(), holder), hasCode('unknown-resource'))

  const foreign = makeContract('contract-a', { missionId: otherMission })
  const foreignMarket = new Market(makeSnapshot({ contracts: { 'contract-a': foreign } }))
  assert.throws(() => foreignMarket.decideClaim(claim(), holder), hasCode('invalid-transition'))
})

test('decideSubmit accepts only the current holder before lease expiry', () => {
  const contract = makeContract('contract-a', {
    status: 'leased',
    lease: { principal: holder, expiresAt: 51 },
  })
  const snapshot = makeSnapshot({ contracts: { 'contract-a': contract } })
  const before = structuredClone(snapshot)

  assert.equal(new Market(snapshot).decideSubmit(submit({ at: 50 }), holder), contract)
  assert.deepEqual(snapshot, before)
})

test('decideSubmit rejects a different holder', () => {
  const contract = makeContract('contract-a', {
    status: 'leased',
    lease: { principal: holder, expiresAt: 51 },
  })
  const market = new Market(makeSnapshot({ contracts: { 'contract-a': contract } }))
  assert.throws(() => market.decideSubmit(submit({ at: 50 }), other), hasCode('invalid-transition'))
})

test('decideSubmit treats the lease expiry instant as expired', () => {
  for (const at of [50, 51]) {
    const contract = makeContract('contract-a', {
      status: 'leased',
      lease: { principal: holder, expiresAt: 50 },
    })
    const market = new Market(makeSnapshot({ contracts: { 'contract-a': contract } }))
    assert.throws(() => market.decideSubmit(submit({ at }), holder), hasCode('lease-expired'))
  }
})

test('decideSubmit rejects contracts without a current lease', () => {
  for (const status of ['open', 'submitted', 'accepted', 'rejected', 'settled'] as const) {
    const contract = makeContract('contract-a', { status })
    const market = new Market(makeSnapshot({ contracts: { 'contract-a': contract } }))
    assert.throws(() => market.decideSubmit(submit(), holder), hasCode('invalid-transition'), status)
  }
})

test('decideSubmit reports unknown contracts and mission mismatches', () => {
  const market = new Market(makeSnapshot())
  assert.throws(() => market.decideSubmit(submit(), holder), hasCode('unknown-resource'))

  const foreign = makeContract('contract-a', { missionId: otherMission })
  const foreignMarket = new Market(makeSnapshot({ contracts: { 'contract-a': foreign } }))
  assert.throws(() => foreignMarket.decideSubmit(submit(), holder), hasCode('invalid-transition'))
})

test('expiredLeases includes only leased contracts at or past expiry in stable order', () => {
  const expiredLate = makeContract('expired-late', {
    deadlineAt: 40,
    status: 'leased',
    lease: { principal: holder, expiresAt: 49 },
  })
  const expiredB = makeContract('expired-b', {
    deadlineAt: 10,
    status: 'leased',
    lease: { principal: holder, expiresAt: 50 },
  })
  const expiredA = makeContract('expired-a', {
    deadlineAt: 10,
    status: 'leased',
    lease: { principal: holder, expiresAt: 50 },
  })
  const live = makeContract('live', {
    status: 'leased',
    lease: { principal: holder, expiresAt: 51 },
  })
  const submitted = makeContract('submitted', {
    status: 'submitted',
    lease: { principal: holder, expiresAt: 40 },
  })
  const open = makeContract('open')
  const snapshot = makeSnapshot({
    contracts: { expiredLate, live, expiredB, submitted, open, expiredA },
  })
  const before = structuredClone(snapshot)

  assert.deepEqual(new Market(snapshot).expiredLeases(50), [expiredA, expiredB, expiredLate])
  assert.deepEqual(snapshot, before)
})

test('market decisions reject malformed commands and invalid host times', () => {
  const contract = makeContract('contract-a', {
    status: 'leased',
    lease: { principal: holder, expiresAt: 50 },
  })
  const market = new Market(makeSnapshot({ contracts: { 'contract-a': contract } }))
  assert.throws(() => market.decideClaim(claim({ at: -1 }), holder), hasCode('invalid-request'))
  assert.throws(() => market.decideSubmit(submit({ at: 1.5 }), holder), hasCode('invalid-request'))
  assert.throws(() => market.expiredLeases(-1), hasCode('invalid-request'))
})

test('all market decisions leave the journal snapshot byte-identical', () => {
  const leased = makeContract('leased', {
    status: 'leased',
    lease: { principal: holder, expiresAt: 50 },
  })
  const open = makeContract('open')
  const snapshot = makeSnapshot({ contracts: { leased, open } })
  const before = JSON.stringify(snapshot)
  const market = new Market(snapshot)

  market.readyContracts(mission)
  market.expiredLeases(50)
  market.decideClaim(claim({ contractId: open.id, at: 50 }), holder)
  assert.throws(() => market.decideSubmit(submit({ contractId: leased.id, at: 50 }), holder), hasCode('lease-expired'))
  assert.equal(JSON.stringify(snapshot), before)
})
