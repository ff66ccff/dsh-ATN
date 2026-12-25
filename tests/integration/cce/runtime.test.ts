/**
 * CCE runtime integration tests: unified admission, host time, idempotency,
 * atomic rejection, static DAG validation, evidence, market, budget, and outbox.
 *
 * @module dsh-atn/tests/integration/cce/runtime
 */
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import test from 'node:test'
import {
  artifactHash,
  commandId,
  contractId,
  missionId,
  principalId,
  CceError,
  type Action,
  type CceCommand,
  type CceErrorCode,
  type CceEvent,
  type LabelSet,
  type Principal,
} from '../../../src/cce/protocol.ts'
import { InMemoryJournal, type Journal } from '../../../src/cce/journal.ts'
import { InMemoryEvidenceStore } from '../../../src/cce/evidence.ts'
import { CceRuntime } from '../../../src/cce/runtime.ts'

type MissionCommand = Extract<CceCommand, { type: 'mission.create' }>
type ClaimCommand = Extract<CceCommand, { type: 'contract.claim' }>
type SubmitCommand = Extract<CceCommand, { type: 'contract.submit' }>
type PublishCommand = Extract<CceCommand, { type: 'artifact.publish' }>
type AttestCommand = Extract<CceCommand, { type: 'attestation.issue' }>

const host: Principal = { id: principalId('host'), kind: 'human', displayName: 'Host', epoch: 0 }
const worker: Principal = { id: principalId('worker'), kind: 'agent', displayName: 'Worker', epoch: 1 }
const other: Principal = { id: principalId('other'), kind: 'agent', displayName: 'Other', epoch: 1 }
const permissiveLabels: LabelSet = { confidentiality: 0, integrity: 100 }

function hasErrorCode(code: CceErrorCode): (error: unknown) => boolean {
  return (error) => {
    assert.ok(error instanceof CceError)
    assert.equal(error.code, code)
    return true
  }
}

function hashBytes(bytes: Uint8Array) {
  return artifactHash(createHash('sha256').update(bytes).digest('hex'))
}

function registerCommand(
  principal: Principal,
  id: string,
  at = 0,
): Extract<CceCommand, { type: 'principal.register' }> {
  return { type: 'principal.register', id: commandId(id), at, principal }
}

function makeMission(overrides: Partial<MissionCommand> = {}): MissionCommand {
  return {
    type: 'mission.create',
    id: commandId('command-mission'),
    at: 1,
    missionId: missionId('mission-1'),
    objective: 'Ship the vertical slice',
    successCriteria: 'Runtime integration tests pass',
    constraints: 'No paid model calls',
    budget: 100,
    deadlineAt: 1_000,
    contracts: [
      {
        id: contractId('contract-1'),
        description: 'Build the runtime',
        dependsOn: [],
        budget: 30,
        deadlineAt: 900,
      },
      {
        id: contractId('contract-2'),
        description: 'Review the runtime',
        dependsOn: [contractId('contract-1')],
        budget: 20,
        deadlineAt: 950,
      },
    ],
    ...overrides,
  }
}

function makeClaim(overrides: Partial<ClaimCommand> = {}): ClaimCommand {
  return {
    type: 'contract.claim',
    id: commandId('command-claim'),
    at: 2,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    leaseMs: 10,
    ...overrides,
  }
}

function makeSubmit(overrides: Partial<SubmitCommand> = {}): SubmitCommand {
  return {
    type: 'contract.submit',
    id: commandId('command-submit'),
    at: 3,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    artifactHash: artifactHash('a'.repeat(64)),
    ...overrides,
  }
}

function makePublish(overrides: Partial<PublishCommand> = {}): PublishCommand {
  return {
    type: 'artifact.publish',
    id: commandId('command-publish'),
    at: 4,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    artifactHash: artifactHash('b'.repeat(64)),
    labels: { confidentiality: 0, integrity: 0 },
    inputs: [],
    ...overrides,
  }
}

class YieldingJournal extends InMemoryJournal {
  override async append(command: CceCommand, actor: Parameters<Journal['append']>[1]): Promise<CceEvent> {
    await new Promise<void>((resolve) => setImmediate(resolve))
    return super.append(command, actor)
  }
}

interface SetupOptions {
  readonly now?: number
  readonly missionExpiresAt?: number
  readonly journal?: Journal
}

async function setup(options: SetupOptions = {}) {
  let now = options.now ?? 100
  let capabilityCounter = 0
  const journal = options.journal ?? new InMemoryJournal()
  await journal.append(registerCommand(host, 'seed-host', 0), host.id)
  const evidence = new InMemoryEvidenceStore()
  const runtime = new CceRuntime(journal, evidence, { now: () => now })
  await runtime.registerPrincipal(registerCommand(worker, 'register-worker', 999), host.id)

  const grant = async (
    action: Action,
    resource: string,
    grantOptions: { readonly principal?: Principal; readonly labels?: LabelSet; readonly expiresAt?: number } = {},
  ) => {
    const principal = grantOptions.principal ?? worker
    capabilityCounter += 1
    return runtime.admit({
      type: 'capability.issue',
      id: commandId(`command-capability-${capabilityCounter}`),
      at: 0,
      capability: {
        id: `capability-${capabilityCounter}`,
        issuer: host.id,
        principal: principal.id,
        action,
        resource,
        labels: grantOptions.labels ?? permissiveLabels,
        expiresAt: grantOptions.expiresAt ?? 1_000,
        epoch: principal.epoch,
        caveats: [],
      },
    }, host.id)
  }

  await grant('mission.create', 'mission-1', { expiresAt: options.missionExpiresAt ?? 1_000 })
  await grant('contract.claim', 'contract-1')
  await grant('contract.submit', 'contract-1')
  await grant('budget.reserve', 'mission-1')
  await grant('budget.reserve', 'contract-1')

  return {
    journal,
    evidence,
    runtime,
    grant,
    setNow(value: number): void {
      now = value
    },
  }
}

async function assertRejectedAtomically(
  runtime: CceRuntime,
  journal: Journal,
  operation: () => Promise<unknown>,
  code: CceErrorCode,
): Promise<void> {
  const beforeSnapshot = runtime.snapshot()
  const beforeEvents = journal.events()
  await assert.rejects(operation, hasErrorCode(code))
  assert.deepEqual(runtime.snapshot(), beforeSnapshot)
  assert.deepEqual(journal.events(), beforeEvents)
}

test('normalizes command.at before idempotency and returns the first event', async () => {
  const { runtime, journal, setNow } = await setup({ now: 100 })
  const command = makeMission({ at: 1 })

  const first = await runtime.createMission(command, worker.id)
  assert.equal(first.accepted, true)
  assert.equal(first.event.at, 100)
  assert.equal(first.event.payload.at, 100)
  assert.equal(first.receipt.decidedAt, 100)

  const eventCount = journal.events().length
  const retry = await runtime.createMission({ ...command, at: 2 }, worker.id)
  assert.deepEqual(retry, first)
  assert.equal(journal.events().length, eventCount)

  setNow(101)
  const laterRetry = await runtime.createMission({ ...command, at: 3 }, worker.id)
  assert.deepEqual(laterRetry, first)
  assert.equal(journal.events().length, eventCount)

  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.createMission({ ...command, objective: 'Changed' }, worker.id),
    'idempotency-conflict',
  )
  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.createMission(command, host.id),
    'idempotency-conflict',
  )
})

test('recovered idempotent admission preserves the historical receipt epoch', async () => {
  const { runtime, journal, evidence } = await setup({ now: 100 })
  const command = makeMission({ at: 1 })
  const first = await runtime.createMission(command, worker.id)
  assert.equal(first.receipt.epoch, worker.epoch)

  await runtime.registerPrincipal({
    ...registerCommand(worker, 'register-worker-epoch-2', 0),
    principal: { ...worker, epoch: worker.epoch + 1 },
  }, host.id)

  const recovered = new CceRuntime(journal, evidence, { now: () => 100 })
  const retry = await recovered.createMission(command, worker.id)
  assert.deepEqual(retry, first)
  assert.equal(retry.receipt.epoch, worker.epoch)
})

test('restore rebuilds runtime state and continues the event id and hash chain', async () => {
  const { runtime, journal } = await setup({ now: 100 })
  await runtime.createMission(makeMission(), worker.id)
  const events = journal.events()

  const restored = new CceRuntime(new InMemoryJournal(), new InMemoryEvidenceStore(), { now: () => 101 })
  restored.restore(events)
  assert.deepEqual(restored.eventsSince(0), events)
  assert.deepEqual(restored.snapshot(), runtime.snapshot())

  const next = await restored.claim(makeClaim({ at: 0 }), worker.id)
  assert.equal(next.event.id, `event-${events.length + 1}`)
  assert.equal(next.event.previousHash, events.at(-1)!.hash)
  assert.deepEqual(restored.eventsSince(0), [...events, next.event])
})

test('policy uses host time rather than a backdated command timestamp', async () => {
  const { runtime, journal } = await setup({ now: 100, missionExpiresAt: 50 })
  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.createMission(makeMission({ at: 1 }), worker.id),
    'capability-expired',
  )
})

test('Zod parsing and policy denials reject without business side effects', async () => {
  const { runtime, journal, grant } = await setup()
  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.admit({
      ...makeMission({ id: commandId('command-invalid') }),
      budget: -1,
    } as unknown as CceCommand, worker.id),
    'invalid-request',
  )

  await runtime.registerPrincipal(registerCommand(other, 'register-other', 0), host.id)
  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.createMission(makeMission({ id: commandId('command-denied') }), other.id),
    'capability-missing',
  )
  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.createMission(makeMission({ id: commandId('command-unknown-actor') }), principalId('missing')),
    'not-live-principal',
  )

  await grant('mission.create', 'mission-1', { principal: other })
  assert.equal(Object.values(runtime.snapshot().capabilities).some((capability) => capability.principal === other.id && capability.action === 'mission.create'), true)
})

test('mission creation validates unique ids, existing dependencies, acyclicity, and total budget', async () => {
  const { runtime, journal } = await setup()
  const duplicate = makeMission({
    id: commandId('command-duplicate'),
    contracts: [
      { id: contractId('contract-1'), description: 'One', budget: 10, deadlineAt: 900 },
      { id: contractId('contract-1'), description: 'Two', budget: 10, deadlineAt: 900 },
    ],
  })
  await assertRejectedAtomically(runtime, journal, () => runtime.createMission(duplicate, worker.id), 'invalid-request')

  const missingDependency = makeMission({
    id: commandId('command-missing-dependency'),
    contracts: [
      {
        id: contractId('contract-1'),
        description: 'One',
        dependsOn: [contractId('contract-missing')],
        budget: 10,
        deadlineAt: 900,
      },
    ],
  })
  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.createMission(missingDependency, worker.id),
    'invalid-request',
  )

  const cycle = makeMission({
    id: commandId('command-cycle'),
    contracts: [
      { id: contractId('contract-1'), description: 'One', dependsOn: [contractId('contract-2')], budget: 10, deadlineAt: 900 },
      { id: contractId('contract-2'), description: 'Two', dependsOn: [contractId('contract-1')], budget: 10, deadlineAt: 900 },
    ],
  })
  await assertRejectedAtomically(runtime, journal, () => runtime.createMission(cycle, worker.id), 'invalid-request')

  const overBudget = makeMission({
    id: commandId('command-over-budget'),
    budget: 100,
    contracts: [
      { id: contractId('contract-1'), description: 'One', budget: 60, deadlineAt: 900 },
      { id: contractId('contract-2'), description: 'Two', budget: 41, deadlineAt: 900 },
    ],
  })
  await assertRejectedAtomically(runtime, journal, () => runtime.createMission(overBudget, worker.id), 'budget-exceeded')

  const accepted = await runtime.createMission(makeMission({ id: commandId('command-valid') }), worker.id)
  assert.equal(accepted.accepted, true)
  assert.deepEqual(runtime.snapshot().missions['mission-1']?.contractIds, [
    contractId('contract-1'),
    contractId('contract-2'),
  ])
  assert.equal(runtime.snapshot().contracts['contract-1']?.status, 'open')
  assert.equal(runtime.snapshot().contracts['contract-2']?.status, 'open')
})

test('market claim, lease expiry, failover, and submit use normalized host time', async () => {
  const { runtime, journal, grant, setNow } = await setup({ now: 100 })
  await runtime.createMission(makeMission(), worker.id)
  const submittedBytes = new TextEncoder().encode('market submit artifact')
  const submittedHash = hashBytes(submittedBytes)
  await grant('artifact.publish', submittedHash)
  await runtime.publishArtifact(makePublish({ artifactHash: submittedHash }), worker.id, submittedBytes)
  await runtime.registerPrincipal(registerCommand(other, 'register-other', 0), host.id)
  await grant('contract.claim', 'contract-1', { principal: other })
  await grant('contract.submit', 'contract-1', { principal: other })

  const claimed = await runtime.claim(makeClaim({ at: 0, leaseMs: 10 }), worker.id)
  assert.equal(claimed.event.at, 100)
  assert.deepEqual(runtime.snapshot().contracts['contract-1']?.lease, {
    principal: worker.id,
    expiresAt: 110,
  })

  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.claim(makeClaim({ id: commandId('command-claim-other'), at: 0 }), other.id),
    'already-claimed',
  )

  setNow(110)
  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.submit(makeSubmit({ at: 0 }), worker.id),
    'lease-expired',
  )

  const failover = await runtime.claim(makeClaim({ id: commandId('command-failover'), at: 0, leaseMs: 10 }), other.id)
  assert.equal(failover.event.at, 110)
  assert.deepEqual(runtime.snapshot().contracts['contract-1']?.lease, {
    principal: other.id,
    expiresAt: 120,
  })

  setNow(119)
  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.submit(makeSubmit({ id: commandId('command-submit-worker'), at: 0 }), worker.id),
    'invalid-transition',
  )
  const submitted = await runtime.submit(makeSubmit({
    id: commandId('command-submit-other'),
    at: 0,
    artifactHash: submittedHash,
  }), other.id)
  assert.equal(submitted.accepted, true)
  assert.equal(runtime.snapshot().contracts['contract-1']?.status, 'submitted')
})

test('claim rejects unmet dependencies without leasing or appending', async () => {
  const { runtime, journal, grant } = await setup({ now: 100 })
  await runtime.createMission(makeMission(), worker.id)
  await grant('contract.claim', 'contract-2')

  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.claim(makeClaim({ contractId: contractId('contract-2') }), worker.id),
    'invalid-transition',
  )
  assert.equal(runtime.snapshot().contracts['contract-2']!.status, 'open')
  assert.equal(runtime.snapshot().contracts['contract-2']!.lease, undefined)
})

test('refreshes host time after waiting for journal admission', async () => {
  const { runtime, journal, setNow } = await setup({ now: 100 })
  await runtime.createMission(makeMission(), worker.id)
  await runtime.claim(makeClaim({ at: 0, leaseMs: 10 }), worker.id)

  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const blocker = journal.runExclusive(() => gate)
  await Promise.resolve()

  setNow(109)
  const pendingSubmit = runtime.submit(makeSubmit({ at: 0 }), worker.id)
  setNow(110)
  release()
  await blocker

  await assert.rejects(pendingSubmit, hasErrorCode('lease-expired'))
  assert.equal(runtime.snapshot().contracts['contract-1']?.status, 'leased')
})

test('budget reserve and settle preserve unknown usage and reject atomically', async () => {
  const { runtime, journal, grant } = await setup({ now: 100 })
  await runtime.createMission(makeMission(), worker.id)

  const first = await runtime.reserve({
    type: 'budget.reserve',
    id: commandId('command-reserve-first'),
    at: 0,
    missionId: missionId('mission-1'),
    amount: 10,
  }, worker.id)
  const firstReservationId = `reservation-${first.event.id}`
  await grant('budget.settle', firstReservationId, { principal: host })

  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.settle({
      type: 'budget.settle',
      id: commandId('command-settle-missing-usage'),
      at: 0,
      reservationId: firstReservationId,
      outcome: 'completed',
    }, host.id),
    'usage-unknown',
  )

  await runtime.settle({
    type: 'budget.settle',
    id: commandId('command-settle-first'),
    at: 0,
    reservationId: firstReservationId,
    outcome: 'completed',
    usage: { inputTokens: 10, outputTokens: 20, amount: 5 },
  }, host.id)
  assert.equal(runtime.snapshot().budget[firstReservationId]?.state, 'settled')

  const second = await runtime.reserve({
    type: 'budget.reserve',
    id: commandId('command-reserve-second'),
    at: 0,
    missionId: missionId('mission-1'),
    amount: 60,
  }, worker.id)
  const secondReservationId = `reservation-${second.event.id}`
  await grant('budget.settle', secondReservationId, { principal: host })
  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.reserve({
      type: 'budget.reserve',
      id: commandId('command-reserve-too-much'),
      at: 0,
      missionId: missionId('mission-1'),
      amount: 36,
    }, worker.id),
    'budget-exceeded',
  )

  await runtime.settle({
    type: 'budget.settle',
    id: commandId('command-settle-unknown'),
    at: 0,
    reservationId: secondReservationId,
    outcome: 'unknown',
  }, host.id)
  assert.equal(runtime.snapshot().budget[secondReservationId]?.state, 'unknown')
  assert.equal(runtime.snapshot().budget[secondReservationId]?.usage, undefined)

  await runtime.reserve({
    type: 'budget.reserve',
    id: commandId('command-reserve-remaining'),
    at: 0,
    missionId: missionId('mission-1'),
    amount: 35,
  }, worker.id)
  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.reserve({
      type: 'budget.reserve',
      id: commandId('command-reserve-over-unknown'),
      at: 0,
      missionId: missionId('mission-1'),
      amount: 1,
    }, worker.id),
    'budget-exceeded',
  )
})

test('budget reserve validates contract existence and mission ownership', async () => {
  const { runtime, journal, grant } = await setup({ now: 100 })
  await runtime.createMission(makeMission(), worker.id)
  await grant('mission.create', 'mission-2')
  await runtime.createMission(makeMission({
    id: commandId('command-mission-2'),
    missionId: missionId('mission-2'),
    budget: 100,
    contracts: [],
  }), worker.id)

  await grant('budget.reserve', 'contract-missing')
  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.reserve({
      type: 'budget.reserve',
      id: commandId('command-reserve-unknown-contract'),
      at: 0,
      missionId: missionId('mission-1'),
      contractId: contractId('contract-missing'),
      amount: 10,
    }, worker.id),
    'unknown-resource',
  )

  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.reserve({
      type: 'budget.reserve',
      id: commandId('command-reserve-cross-mission-contract'),
      at: 0,
      missionId: missionId('mission-2'),
      contractId: contractId('contract-1'),
      amount: 60,
    }, worker.id),
    'invalid-transition',
  )
})

test('publishArtifact denies before writing bytes without publish capability', async () => {
  const { runtime, journal, evidence } = await setup({ now: 100 })
  await runtime.createMission(makeMission(), worker.id)
  const bytes = new TextEncoder().encode('unauthorized')
  const hash = hashBytes(bytes)

  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.publishArtifact(makePublish({ artifactHash: hash }), worker.id, bytes),
    'capability-missing',
  )
  assert.equal(await evidence.get(hash), undefined)
  assert.equal(runtime.snapshot().artifacts[hash], undefined)
})

test('publishArtifact authorizes every input before reading its metadata', async () => {
  const { runtime, journal, evidence, grant } = await setup({ now: 100 })
  await runtime.createMission(makeMission(), worker.id)
  const input = artifactHash('a'.repeat(64))
  await journal.append(makePublish({
    id: commandId('seed-read-input'),
    at: 0,
    artifactHash: input,
    labels: { confidentiality: 1, integrity: 4 },
    inputs: [],
  }), worker.id)
  const bytes = new TextEncoder().encode('needs-read')
  const hash = hashBytes(bytes)
  await grant('artifact.publish', hash)

  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.publishArtifact(makePublish({
      artifactHash: hash,
      labels: { confidentiality: 1, integrity: 4 },
      inputs: [input],
    }), worker.id, bytes),
    'capability-missing',
  )
  assert.equal(await evidence.get(hash), undefined)
})

test('publishArtifact does not distinguish unreadable labels from unknown inputs', async () => {
  const { runtime, journal, evidence, grant } = await setup({ now: 100 })
  await runtime.createMission(makeMission(), worker.id)
  const existing = artifactHash('a'.repeat(64))
  const missing = artifactHash('c'.repeat(64))
  await journal.append(makePublish({
    id: commandId('seed-oracle-input'),
    at: 0,
    artifactHash: existing,
    labels: { confidentiality: 0, integrity: 100 },
    inputs: [],
  }), worker.id)
  const bytes = new TextEncoder().encode('oracle')
  const hash = hashBytes(bytes)
  await grant('artifact.publish', hash)
  await grant('artifact.read', existing, { labels: { confidentiality: 1, integrity: 50 } })
  await grant('artifact.read', missing, { labels: { confidentiality: 1, integrity: 50 } })

  const command = makePublish({
    artifactHash: hash,
    labels: { confidentiality: 1, integrity: 50 },
    inputs: [existing],
  })
  await assert.rejects(runtime.publishArtifact(command, worker.id, bytes), hasErrorCode('label-denied'))
  await assert.rejects(runtime.publishArtifact({
    ...command,
    id: commandId('command-publish-missing-input'),
    inputs: [missing],
  }, worker.id, bytes), hasErrorCode('label-denied'))
  assert.equal(await evidence.get(hash), undefined)
})

test('publishArtifact authorizes before writing and enforces the exact input label join', async () => {
  const { runtime, journal, evidence, grant } = await setup({ now: 100 })
  await runtime.createMission(makeMission(), worker.id)

  const bytes = new TextEncoder().encode('artifact')
  const hash = hashBytes(bytes)
  await grant('artifact.publish', hash)
  const underreported = makePublish({
    artifactHash: hash,
    labels: { confidentiality: 1, integrity: 1 },
    inputs: [],
  })
  await assert.rejects(runtime.publishArtifact(underreported, worker.id, bytes), hasErrorCode('label-denied'))
  assert.equal(await evidence.get(hash), undefined)
  assert.equal(runtime.snapshot().artifacts[hash], undefined)

  const inputA = artifactHash('a'.repeat(64))
  const inputB = artifactHash('c'.repeat(64))
  await journal.append(makePublish({
    id: commandId('seed-input-a'),
    at: 0,
    artifactHash: inputA,
    labels: { confidentiality: 1, integrity: 4 },
    inputs: [],
  }), worker.id)
  await journal.append(makePublish({
    id: commandId('seed-input-b'),
    at: 0,
    artifactHash: inputB,
    labels: { confidentiality: 3, integrity: 2 },
    inputs: [],
  }), worker.id)
  await grant('artifact.read', inputA)
  await grant('artifact.read', inputB)

  const derived = makePublish({
    artifactHash: hash,
    labels: { confidentiality: 3, integrity: 2 },
    inputs: [inputA, inputB],
  })
  const beforeEvents = journal.events().length
  const accepted = await runtime.publishArtifact(derived, worker.id, bytes)
  assert.equal(accepted.event.at, 100)
  assert.equal(journal.events().length, beforeEvents + 1)
  assert.deepEqual(await evidence.get(hash), bytes)
  assert.deepEqual(runtime.snapshot().artifacts[hash], {
    hash,
    labels: { confidentiality: 3, integrity: 2 },
    producer: worker.id,
  })
  assert.deepEqual(runtime.snapshot().provenance[hash], [{
    artifactHash: hash,
    inputArtifactHashes: [inputA, inputB],
    contractId: contractId('contract-1'),
    producer: worker.id,
    at: 100,
  }])

  const lowReport = makePublish({
    id: commandId('command-publish-low'),
    artifactHash: hashBytes(new TextEncoder().encode('low')),
    labels: { confidentiality: 1, integrity: 2 },
    inputs: [inputA, inputB],
  })
  await grant('artifact.publish', lowReport.artifactHash)
  await assert.rejects(runtime.publishArtifact(lowReport, worker.id, new TextEncoder().encode('low')), hasErrorCode('label-denied'))
  assert.equal(await evidence.get(lowReport.artifactHash), undefined)
})

test('publishArtifact rejects hash mismatches and generic admit cannot bypass evidence bytes', async () => {
  const { runtime, journal, evidence, grant } = await setup({ now: 100 })
  await runtime.createMission(makeMission(), worker.id)
  const bytes = new TextEncoder().encode('content')
  const claimedHash = artifactHash('f'.repeat(64))
  await grant('artifact.publish', claimedHash)
  const command = makePublish({ artifactHash: claimedHash })

  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.admit(command, worker.id),
    'invalid-request',
  )
  await assert.rejects(runtime.publishArtifact(command, worker.id, bytes), hasErrorCode('invalid-request'))
  assert.equal(await evidence.get(claimedHash), undefined)
  assert.equal(runtime.snapshot().artifacts[claimedHash], undefined)
})

test('attestation validation uses submitted state and host time before journal append', async () => {
  const { runtime, journal, evidence, grant } = await setup({ now: 100 })
  await runtime.createMission(makeMission(), worker.id)
  const bytes = new TextEncoder().encode('attested')
  const hash = hashBytes(bytes)
  await grant('artifact.publish', hash)
  await runtime.publishArtifact(makePublish({ artifactHash: hash }), worker.id, bytes)
  await runtime.claim(makeClaim({ at: 0, leaseMs: 100 }), worker.id)
  await runtime.submit(makeSubmit({ at: 0, artifactHash: hash }), worker.id)

  const expired: AttestCommand = {
    type: 'attestation.issue',
    id: commandId('command-attest-expired'),
    at: 0,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    artifactHash: hash,
    verdict: 'accepted',
    labels: { confidentiality: 0, integrity: 0 },
    expiresAt: 100,
  }
  await assertRejectedAtomically(runtime, journal, () => runtime.attest(expired, host.id), 'invalid-transition')

  const accepted = await runtime.attest({ ...expired, id: commandId('command-attest-valid'), expiresAt: 101 }, host.id)
  assert.equal(accepted.accepted, true)
  assert.equal(runtime.snapshot().contracts['contract-1']?.status, 'accepted')
  assert.equal(runtime.snapshot().attestations[`attestation-${accepted.event.id}`]?.issuer, host.id)
  assert.deepEqual(await evidence.get(hash), bytes)

  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.attest({ ...expired, id: commandId('command-attest-agent'), expiresAt: 101 }, worker.id),
    'invalid-request',
  )
})

test('submit binds its exact published Artifact to the later Attestation', async () => {
  const { runtime, journal, evidence, grant } = await setup({ now: 100 })
  await runtime.createMission(makeMission(), worker.id)

  const bytesA = new TextEncoder().encode('submitted artifact A')
  const hashA = hashBytes(bytesA)
  const bytesB = new TextEncoder().encode('different artifact B')
  const hashB = hashBytes(bytesB)
  for (const hash of [hashA, hashB]) await grant('artifact.publish', hash)
  await runtime.publishArtifact(makePublish({ id: commandId('command-publish-A'), artifactHash: hashA }), worker.id, bytesA)
  await runtime.publishArtifact(makePublish({ id: commandId('command-publish-B'), artifactHash: hashB }), worker.id, bytesB)
  await runtime.claim(makeClaim({ id: commandId('command-claim-bound-artifact'), at: 0, leaseMs: 100 }), worker.id)

  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.submit(makeSubmit({ id: commandId('command-submit-unpublished'), at: 0, artifactHash: artifactHash('f'.repeat(64)) }), worker.id),
    'invalid-transition',
  )

  await runtime.submit(makeSubmit({ id: commandId('command-submit-A'), at: 0, artifactHash: hashA }), worker.id)
  const attestation: AttestCommand = {
    type: 'attestation.issue',
    id: commandId('command-attest-B-for-A-contract'),
    at: 0,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    artifactHash: hashB,
    verdict: 'accepted',
    labels: { confidentiality: 0, integrity: 0 },
    expiresAt: 200,
  }
  await assertRejectedAtomically(runtime, journal, () => runtime.attest(attestation, host.id), 'invalid-transition')
  await assertRejectedAtomically(runtime, journal, () => runtime.attest({
    ...attestation,
    id: commandId('command-attest-wrong-labels'),
    artifactHash: hashA,
    labels: { confidentiality: 1, integrity: 0 },
  }, host.id), 'label-denied')

  const accepted = await runtime.attest({
    ...attestation,
    id: commandId('command-attest-A'),
    artifactHash: hashA,
  }, host.id)
  assert.equal(runtime.snapshot().contracts['contract-1']?.submittedArtifactHash, hashA)
  assert.equal(runtime.snapshot().attestations[`attestation-${accepted.event.id}`]?.artifactHash, hashA)

  const recovered = new CceRuntime(new InMemoryJournal(runtime.eventsSince(0)), evidence, { now: () => 100 })
  assert.equal(recovered.snapshot().contracts['contract-1']?.submittedArtifactHash, hashA)
  assert.deepEqual(recovered.snapshot(), runtime.snapshot())
})

test('eventsSince derives the outbox cursor and snapshot delegates to the journal', async () => {
  const { runtime, journal } = await setup({ now: 100 })
  await runtime.createMission(makeMission(), worker.id)
  const events = journal.events()

  assert.deepEqual(runtime.eventsSince(0), events)
  assert.deepEqual(runtime.eventsSince(2), events.slice(2))
  assert.deepEqual(runtime.eventsSince(events.length), [])
  assert.deepEqual(runtime.eventsSince(events.length + 10), [])
  assert.deepEqual(runtime.snapshot(), journal.snapshot())
  assert.throws(() => runtime.eventsSince(-1), hasErrorCode('invalid-request'))
})

test('journal append failure after authorized evidence put leaves only orphan content', async () => {
  const { runtime, journal, evidence, grant } = await setup({ now: 100 })
  await runtime.createMission(makeMission(), worker.id)
  const bytes = new TextEncoder().encode('orphan')
  const hash = hashBytes(bytes)
  await grant('artifact.publish', hash)

  class RejectAppendJournal extends InMemoryJournal {
    override async append(_command: CceCommand, _actor: Parameters<Journal['append']>[1]): Promise<CceEvent> {
      throw new CceError('invalid-transition', 'Injected journal append failure')
    }
  }

  const failingJournal = new RejectAppendJournal(journal.events())
  const failingRuntime = new CceRuntime(failingJournal, evidence, { now: () => 100 })
  const beforeEvents = failingJournal.events()

  await assert.rejects(
    failingRuntime.publishArtifact(makePublish({ artifactHash: hash }), worker.id, bytes),
    hasErrorCode('invalid-transition'),
  )
  assert.deepEqual(await evidence.get(hash), bytes)
  assert.deepEqual(failingJournal.events(), beforeEvents)
  assert.equal(failingRuntime.snapshot().artifacts[hash], undefined)
  assert.equal(runtime.snapshot().artifacts[hash], undefined)
})

test('publishArtifact rejects unknown and cross-mission contracts before writing bytes', async () => {
  const { runtime, journal, evidence, grant } = await setup({ now: 100 })
  await runtime.createMission(makeMission(), worker.id)
  const bytes = new TextEncoder().encode('contract-check')
  const hash = hashBytes(bytes)
  await grant('artifact.publish', hash)

  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.publishArtifact(makePublish({
      artifactHash: hash,
      contractId: contractId('contract-missing'),
    }), worker.id, bytes),
    'unknown-resource',
  )
  assert.equal(await evidence.get(hash), undefined)

  await assertRejectedAtomically(
    runtime,
    journal,
    () => runtime.publishArtifact(makePublish({
      artifactHash: hash,
      missionId: missionId('mission-2'),
      contractId: contractId('contract-2'),
    }), worker.id, bytes),
    'unknown-resource',
  )
  assert.equal(await evidence.get(hash), undefined)
})

test('serializes concurrent budget reservations against one snapshot', async () => {
  const journal = new YieldingJournal()
  const { runtime } = await setup({ now: 100, journal })
  await runtime.createMission(makeMission(), worker.id)

  const results = await Promise.allSettled([
    runtime.reserve({
      type: 'budget.reserve',
      id: commandId('command-reserve-concurrent-a'),
      at: 0,
      missionId: missionId('mission-1'),
      amount: 60,
    }, worker.id),
    runtime.reserve({
      type: 'budget.reserve',
      id: commandId('command-reserve-concurrent-b'),
      at: 0,
      missionId: missionId('mission-1'),
      amount: 60,
    }, worker.id),
  ])

  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
  const rejected = results.find((result) => result.status === 'rejected')
  assert.ok(rejected && rejected.status === 'rejected')
  hasErrorCode('budget-exceeded')(rejected.reason)
  const reserved = Object.values(runtime.snapshot().budget)
    .filter((reservation) => reservation.state === 'reserved')
    .reduce((sum, reservation) => sum + reservation.amount, 0)
  assert.equal(reserved, 60)
})

test('serializes admissions across runtimes sharing one journal', async () => {
  const journal = new YieldingJournal()
  const first = await setup({ now: 100, journal })
  await first.runtime.createMission(makeMission(), worker.id)
  const secondRuntime = new CceRuntime(journal, first.evidence, { now: () => 100 })

  const results = await Promise.allSettled([
    first.runtime.reserve({
      type: 'budget.reserve',
      id: commandId('command-reserve-shared-a'),
      at: 0,
      missionId: missionId('mission-1'),
      amount: 60,
    }, worker.id),
    secondRuntime.reserve({
      type: 'budget.reserve',
      id: commandId('command-reserve-shared-b'),
      at: 0,
      missionId: missionId('mission-1'),
      amount: 60,
    }, worker.id),
  ])

  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
  const rejected = results.find((result) => result.status === 'rejected')
  assert.ok(rejected && rejected.status === 'rejected')
  hasErrorCode('budget-exceeded')(rejected.reason)
  const reserved = Object.values(first.runtime.snapshot().budget)
    .filter((reservation) => reservation.state === 'reserved')
    .reduce((sum, reservation) => sum + reservation.amount, 0)
  assert.equal(reserved, 60)
})

test('serializes concurrent attestations so only one transition is admitted', async () => {
  const journal = new YieldingJournal()
  const { runtime, grant } = await setup({ now: 100, journal })
  await runtime.createMission(makeMission(), worker.id)
  const bytes = new TextEncoder().encode('concurrent-attestation')
  const hash = hashBytes(bytes)
  await grant('artifact.publish', hash)
  await runtime.publishArtifact(makePublish({ artifactHash: hash }), worker.id, bytes)
  await runtime.claim(makeClaim({ at: 0, leaseMs: 100 }), worker.id)
  await runtime.submit(makeSubmit({ at: 0, artifactHash: hash }), worker.id)

  const command: AttestCommand = {
    type: 'attestation.issue',
    id: commandId('command-attest-concurrent-a'),
    at: 0,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    artifactHash: hash,
    verdict: 'accepted',
    labels: { confidentiality: 0, integrity: 0 },
    expiresAt: 101,
  }
  const results = await Promise.allSettled([
    runtime.attest(command, host.id),
    runtime.attest({ ...command, id: commandId('command-attest-concurrent-b') }, host.id),
  ])

  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
  const rejected = results.find((result) => result.status === 'rejected')
  assert.ok(rejected && rejected.status === 'rejected')
  hasErrorCode('invalid-transition')(rejected.reason)
  assert.equal(Object.keys(runtime.snapshot().attestations).length, 1)
})
