/**
 * VAF broker integration tests over the durable journal and artifact store.
 *
 * @module dsh-atn/tests/integration/vaf/runtime
 */
import { strict as assert } from 'node:assert'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { FileArtifactStore, hashArtifactBytes } from '../../../src/vaf/artifact-store.ts'
import { BudgetStore } from '../../../src/vaf/budget.ts'
import { FileJournal, InMemoryJournal } from '../../../src/vaf/journal.ts'
import { StaticPriceBook, type PriceBook } from '../../../src/vaf/price-book.ts'
import {
  VafError,
  commandId,
  contractId,
  missionId,
  principalId,
  type Action,
  type ArtifactHash,
  type Capability,
  type Principal,
  type PrincipalId,
  type VafCommand,
  type VafEvent,
} from '../../../src/vaf/protocol.ts'
import { VafRuntime, type VafRuntimeOptions } from '../../../src/vaf/runtime.ts'

const host: Principal = { id: principalId('host'), kind: 'service', displayName: 'VAF host', epoch: 0 }
const actor: Principal = { id: principalId('actor'), kind: 'agent', displayName: 'Actor', epoch: 0 }
const priceBook = new StaticPriceBook([{
  provider: 'script', model: 'deterministic',
  inputUsdPerMillionTokens: 1,
  outputUsdPerMillionTokens: 2,
  cacheReadUsdPerMillionTokens: 0,
  cacheWriteUsdPerMillionTokens: 0,
}])

class ObservingPriceBook implements PriceBook {
  calls = 0
  reject = false

  async resolve(provider: string, model: string) {
    this.calls += 1
    if (this.reject) throw new Error('unexpected price resolution')
    return priceBook.resolve(provider, model)
  }
}

class PostWriteFailingJournal extends FileJournal {
  private failNextWrite = false

  armFailure(): void {
    this.failNextWrite = true
  }

  protected override writeAndSync(line: string): void {
    super.writeAndSync(line)
    if (this.failNextWrite) {
      this.failNextWrite = false
      throw new Error('injected journal failure')
    }
  }
}

class CommittedUnknownJournal extends FileJournal {
  private failNextCommit = false
  private failNextBatch = false

  armCommit(): void {
    this.failNextCommit = true
  }

  armBatch(): void {
    this.failNextBatch = true
  }

  override async append(command: VafCommand, actor: PrincipalId) {
    const event = await super.append(command, actor)
    if (this.failNextCommit) {
      this.failNextCommit = false
      throw new VafError('committed-unknown', 'injected committed-unknown journal outcome', {
        commandId: command.id,
        eventId: event.id,
      })
    }
    return event
  }

  override async appendBatch(commands: readonly VafCommand[], actors: readonly PrincipalId[]) {
    const events = await super.appendBatch(commands, actors)
    if (this.failNextBatch) {
      this.failNextBatch = false
      const first = events[0]
      throw new VafError('committed-unknown', 'injected committed-unknown batch outcome', {
        commandId: first?.commandId ?? commands[0]!.id,
        eventId: first?.id,
      })
    }
    return events
  }
}

class DetachedCommittedUnknownJournal extends FileJournal {
  private failNextCommit = false
  private failNextBatch = false
  private failAfterWrite = false

  armCommit(): void {
    this.failNextCommit = true
  }

  armBatch(): void {
    this.failNextBatch = true
  }

  armCommitAfterWrite(): void {
    this.failAfterWrite = true
  }

  override async append(command: VafCommand, actor: PrincipalId) {
    if (this.failNextCommit) {
      this.failNextCommit = false
      throw new VafError('committed-unknown', 'injected detached committed-unknown outcome', {
        commandId: command.id,
      })
    }
    const event = await super.append(command, actor)
    if (this.failAfterWrite) {
      this.failAfterWrite = false
      throw new VafError('committed-unknown', 'injected post-write committed-unknown outcome', {
        commandId: command.id,
        eventId: event.id,
      })
    }
    return event
  }

  override async appendBatch(commands: readonly VafCommand[], actors: readonly PrincipalId[]) {
    if (this.failNextBatch) {
      this.failNextBatch = false
      throw new VafError('committed-unknown', 'injected detached committed-unknown batch outcome', {
        commandId: commands[0]!.id,
      })
    }
    return super.appendBatch(commands, actors)
  }
}

class PostWriteUnknownBatchJournal extends FileJournal {
  private failNextBatch = false

  armBatch(): void {
    this.failNextBatch = true
  }

  protected override persistEvents(events: readonly VafEvent[], lines: readonly string[]): void {
    super.persistEvents(events, lines)
    if (this.failNextBatch) {
      this.failNextBatch = false
      throw new VafError('committed-unknown', 'injected post-write batch outcome')
    }
  }
}

class PostWriteUnknownJournal extends FileJournal {
  private failNext = false

  arm(): void {
    this.failNext = true
  }
  protected override persistEvents(events: readonly VafEvent[], lines: readonly string[]): void {
    super.persistEvents(events, lines)
    if (this.failNext) {
      this.failNext = false
      throw new VafError('committed-unknown', 'injected post-write outcome')
    }
  }
}

class GatedAppendJournal extends FileJournal {
  private gate: Promise<void> | undefined
  private notifyStarted: (() => void) | undefined

  armGate(): { started: Promise<void>; release: () => void } {
    let release!: () => void
    let started!: () => void
    this.gate = new Promise<void>((resolve) => { release = resolve })
    const startedPromise = new Promise<void>((resolve) => { started = resolve })
    this.notifyStarted = started
    return { started: startedPromise, release }
  }

  override async append(command: VafCommand, actor: PrincipalId) {
    this.notifyStarted?.()
    this.notifyStarted = undefined
    const gate = this.gate
    this.gate = undefined
    if (gate !== undefined) await gate
    return super.append(command, actor)
  }
}

class PrequeueingJournal extends InMemoryJournal {
  afterAppend?: (command: VafCommand) => void

  override async append(command: VafCommand, actor: PrincipalId) {
    const event = await super.append(command, actor)
    this.afterAppend?.(command)
    return event
  }
}

function hasCode(code: VafError['code']) {
  return (error: unknown) => error instanceof VafError && error.code === code
}

async function fixture(
  t: test.TestContext,
  journalFactory: (path: string) => FileJournal = path => new FileJournal(path),
  now: () => number = () => 100,
  options: Pick<VafRuntimeOptions, 'persistBudget' | 'priceBook'> = {},
) {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-runtime-'))
  t.after(async () => { await rm(scratch, { recursive: true, force: true }) })
  const journal = journalFactory(join(scratch, 'journal.jsonl'))
  const artifacts = new FileArtifactStore(join(scratch, 'artifacts'))
  await journal.append({ type: 'principal.register', id: commandId('host'), at: 0, principal: host }, host.id)
  await journal.append({ type: 'principal.register', id: commandId('actor'), at: 0, principal: actor }, host.id)
  const runtime = new VafRuntime(journal, artifacts, { now, priceBook, ...options })
  let sequence = 0
  const grant = async (action: Action, resource: string, principal: Principal = host): Promise<string> => {
    sequence += 1
    const capability: Capability = {
      id: 'cap-' + sequence,
      issuer: host.id,
      principal: principal.id,
      action,
      resource,
      labels: { confidentiality: 0, integrity: 100 },
      expiresAt: 10_000,
      epoch: principal.epoch,
      caveats: [],
    }
    await runtime.commit({ type: 'capability.issue', id: commandId('grant-' + sequence), at: 100, capability }, host.id)
    return capability.id
  }
  const createMission = async (
    id = 'mission-1',
    budget = 1,
    contract = 'contract-1',
    claim = true,
    leaseMs = 1_000,
    contractBudget = budget,
  ): Promise<void> => {
    await grant('mission.create', id)
    await runtime.commit({
      type: 'mission.create', id: commandId('create-' + id), at: 100,
      missionId: missionId(id), objective: 'Exercise VAF', successCriteria: 'Green tests', constraints: 'No paid calls',
      budget, deadlineAt: 10_000,
      contracts: [{ id: contractId(contract), description: 'Produce evidence', budget: contractBudget, deadlineAt: 10_000 }],
    }, host.id)
    if (claim) {
      await grant('contract.claim', contract)
      await runtime.commit({
        type: 'contract.claim', id: commandId('claim-' + id), at: 100,
        missionId: missionId(id), contractId: contractId(contract), leaseMs,
      }, host.id)
    }
  }
  return { scratch, journal, artifacts, runtime, grant, createMission }
}

async function listenerFixture(t: test.TestContext) {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-vaf-listener-'))
  t.after(async () => { await rm(scratch, { recursive: true, force: true }) })
  const journal = new PrequeueingJournal()
  const artifacts = new FileArtifactStore(join(scratch, 'artifacts'))
  await journal.append({ type: 'principal.register', id: commandId('host'), at: 0, principal: host }, host.id)
  await journal.append({ type: 'principal.register', id: commandId('actor'), at: 0, principal: actor }, actor.id)
  const runtime = new VafRuntime(journal, artifacts, { now: () => 100, priceBook })
  let sequence = 0
  const grant = async (action: Action, resource: string): Promise<void> => {
    sequence += 1
    const capability: Capability = {
      id: 'listener-cap-' + sequence,
      issuer: host.id,
      principal: host.id,
      action,
      resource,
      labels: { confidentiality: 0, integrity: 100 },
      expiresAt: 10_000,
      epoch: 0,
      caveats: [],
    }
    await runtime.commit({ type: 'capability.issue', id: commandId('listener-grant-' + sequence), at: 100, capability }, host.id)
  }
  return { journal, artifacts, runtime, grant }
}

async function drainMicrotasks(count = 100): Promise<void> {
  for (let index = 0; index < count; index += 1) await Promise.resolve()
}

async function seedArtifact(
  journal: FileJournal,
  artifacts: FileArtifactStore,
  id: string,
  bytes: Uint8Array,
  inputs: readonly ArtifactHash[] = [],
): Promise<ArtifactHash> {
  const hash = hashArtifactBytes(bytes)
  await artifacts.put(hash, bytes, {
    hash, labels: { confidentiality: 0, integrity: 100 }, producer: host.id, status: 'admitted',
  })
  await journal.append({
    type: 'artifact.publish', id: commandId(id), at: 100,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: hash,
    labels: { confidentiality: 0, integrity: 100 }, inputs,
  }, host.id)
  return hash
}

test('broker denies before journal, artifact, or budget side effects', async (t) => {
  const { runtime, journal, artifacts } = await fixture(t)
  const before = runtime.snapshot()
  const budgetBefore = runtime.serializeBudget()
  const bytes = new TextEncoder().encode('forbidden')
  const hash = hashArtifactBytes(bytes)
  await assert.rejects(runtime.commit({
    type: 'mission.create', id: commandId('denied'), at: 100,
    missionId: missionId('denied'), objective: 'x', successCriteria: 'x', constraints: 'x', budget: 1, deadlineAt: 1_000, contracts: [],
  }, actor.id), hasCode('capability-missing'))
  await assert.rejects(runtime.publishArtifact({
    type: 'artifact.publish', id: commandId('denied-publish'), at: 100,
    missionId: missionId('denied'), contractId: contractId('contract-1'), artifactHash: hash,
    labels: { confidentiality: 0, integrity: 0 },
  }, actor.id, bytes), hasCode('capability-missing'))
  assert.deepEqual(runtime.snapshot(), before)
  assert.equal(runtime.serializeBudget(), budgetBefore)
  assert.equal(await artifacts.get(hash), undefined)
  assert.equal(journal.view().eventCount, before.eventCount)
})

test('broker is idempotent and rejects command id reuse with different content', async (t) => {
  const { runtime, grant } = await fixture(t)
  await grant('mission.create', 'mission-1')
  const command: VafCommand = {
    type: 'mission.create', id: commandId('same-command'), at: 100,
    missionId: missionId('mission-1'), objective: 'same', successCriteria: 'same', constraints: 'same', budget: 1, deadlineAt: 1_000,
    contracts: [{ id: contractId('contract-1'), description: 'same', budget: 1, deadlineAt: 1_000 }],
  }
  const first = await runtime.commit(command, host.id)
  const before = runtime.snapshot()
  assert.deepEqual(await runtime.commit(command, host.id), first)
  assert.deepEqual(runtime.snapshot(), before)
  await assert.rejects(runtime.commit({ ...command, objective: 'different' }, host.id), hasCode('idempotency-conflict'))
  assert.deepEqual(runtime.snapshot(), before)
})

test('budget reserve and unknown settlement remain conservative and journaled', async (t) => {
  const { runtime, grant, createMission } = await fixture(t)
  await createMission()
  await grant('budget.reserve', 'mission-1')
  const reserved = await runtime.reserveEstimated({
    id: commandId('reserve-estimate'), missionId: missionId('mission-1'), provider: 'script', model: 'deterministic',
    estimate: { inputTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: 0, maxOutputTokens: 100_000 },
  }, host.id)
  assert.equal(reserved.estimateUsd, 0.3)
  assert.equal(runtime.snapshot().budget[reserved.reservationId]?.state, 'reserved')
  await grant('budget.settle', reserved.reservationId)
  await runtime.settleReservation({
    id: commandId('settle-unknown'), reservationId: reserved.reservationId, outcome: 'unknown', actualUsd: 0.01, usage: { amount: 0.01 },
  }, host.id)
  assert.equal(runtime.snapshot().budget[reserved.reservationId]?.state, 'unknown')
  assert.equal(runtime.budget.snapshot(missionId('mission-1')).unknown, 0.3)
  const before = runtime.snapshot()
  await assert.rejects(runtime.commit({
    type: 'budget.reserve', id: commandId('over-reserve'), at: 100, missionId: missionId('mission-1'), amount: 0.8,
  }, host.id), hasCode('budget-exceeded'))
  assert.deepEqual(runtime.snapshot(), before)
})

test('artifact publish requires an active mission and the current nonexpired lease', async (t) => {
  await t.test('an unclaimed contract cannot publish', async (t) => {
    const { runtime, grant, createMission, artifacts } = await fixture(t)
    await createMission('mission-1', 1, 'contract-1', false)
    const bytes = new TextEncoder().encode('unclaimed evidence')
    const hash = hashArtifactBytes(bytes)
    await grant('artifact.publish', hash)
    const before = runtime.snapshot()

    await assert.rejects(runtime.publishArtifact({
      type: 'artifact.publish', id: commandId('publish-unclaimed'), at: 100,
      missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: hash,
      labels: { confidentiality: 0, integrity: 0 },
    }, host.id, bytes), hasCode('invalid-transition'))

    assert.deepEqual(runtime.snapshot(), before)
    assert.equal(await artifacts.get(hash), undefined)
  })

  await t.test('a different principal cannot publish under the lease', async (t) => {
    const { runtime, grant, createMission, artifacts } = await fixture(t)
    await createMission()
    const bytes = new TextEncoder().encode('wrong holder evidence')
    const hash = hashArtifactBytes(bytes)
    await grant('artifact.publish', hash, actor)
    const before = runtime.snapshot()

    await assert.rejects(runtime.publishArtifact({
      type: 'artifact.publish', id: commandId('publish-wrong-holder'), at: 100,
      missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: hash,
      labels: { confidentiality: 0, integrity: 0 },
    }, actor.id, bytes), hasCode('invalid-transition'))

    assert.deepEqual(runtime.snapshot(), before)
    assert.equal(await artifacts.get(hash), undefined)
  })

  await t.test('a paused mission cannot publish', async (t) => {
    const { runtime, grant, createMission, artifacts } = await fixture(t)
    await createMission()
    await grant('mission.pause', 'mission-1')
    await runtime.commit({ type: 'mission.pause', id: commandId('pause-before-publish'), at: 100, missionId: missionId('mission-1') }, host.id)
    const bytes = new TextEncoder().encode('paused evidence')
    const hash = hashArtifactBytes(bytes)
    await grant('artifact.publish', hash)
    const before = runtime.snapshot()

    await assert.rejects(runtime.publishArtifact({
      type: 'artifact.publish', id: commandId('publish-paused'), at: 100,
      missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: hash,
      labels: { confidentiality: 0, integrity: 0 },
    }, host.id, bytes), hasCode('invalid-transition'))

    assert.deepEqual(runtime.snapshot(), before)
    assert.equal(await artifacts.get(hash), undefined)
  })

  await t.test('expiry rejects new publishes while exact retries still replay', async (t) => {
    let now = 100
    const { runtime, grant, createMission } = await fixture(t, undefined, () => now)
    await createMission('mission-1', 1, 'contract-1', true, 10)
    const firstBytes = new TextEncoder().encode('before expiry')
    const firstHash = hashArtifactBytes(firstBytes)
    await grant('artifact.publish', firstHash)
    const firstCommand: Extract<VafCommand, { type: 'artifact.publish' }> = {
      type: 'artifact.publish', id: commandId('publish-before-expiry'), at: 100,
      missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: firstHash,
      labels: { confidentiality: 0, integrity: 0 },
    }
    const first = await runtime.publishArtifact(firstCommand, host.id, firstBytes)

    now = 111
    const eventsBefore = runtime.events()
    assert.deepEqual(await runtime.publishArtifact(firstCommand, host.id, firstBytes), first)
    assert.deepEqual(runtime.events(), eventsBefore)

    const expiredBytes = new TextEncoder().encode('after expiry')
    const expiredHash = hashArtifactBytes(expiredBytes)
    await grant('artifact.publish', expiredHash)
    const eventsBeforeExpiredPublish = runtime.events()
    await assert.rejects(runtime.publishArtifact({
      type: 'artifact.publish', id: commandId('publish-after-expiry'), at: 100,
      missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: expiredHash,
      labels: { confidentiality: 0, integrity: 0 },
    }, host.id, expiredBytes), hasCode('lease-expired'))
    assert.deepEqual(runtime.events(), eventsBeforeExpiredPublish)
  })
})

test('artifact publication rejects cross-mission inputs before bytes or visible provenance', async (t) => {
  const { runtime, journal, artifacts, grant, createMission } = await fixture(t)
  await createMission('mission-publish-a', 1, 'contract-publish-a', true)
  await createMission('mission-publish-b', 1, 'contract-publish-b', true)
  const foreignBytes = new TextEncoder().encode('foreign mission input')
  const foreignHash = hashArtifactBytes(foreignBytes)
  await grant('artifact.publish', foreignHash)
  await runtime.publishArtifact({
    type: 'artifact.publish', id: commandId('publish-foreign-input'), at: 100,
    missionId: missionId('mission-publish-b'), contractId: contractId('contract-publish-b'), artifactHash: foreignHash,
    labels: { confidentiality: 0, integrity: 0 }, inputs: [],
  }, host.id, foreignBytes)

  const derivedBytes = new TextEncoder().encode('cross-mission derivative')
  const derivedHash = hashArtifactBytes(derivedBytes)
  await grant('artifact.read', foreignHash)
  await grant('artifact.publish', derivedHash)
  const before = runtime.snapshot()
  const eventsBefore = runtime.events()
  const budgetBefore = runtime.serializeBudget()
  await assert.rejects(runtime.publishArtifact({
    type: 'artifact.publish', id: commandId('publish-cross-mission-input'), at: 100,
    missionId: missionId('mission-publish-a'), contractId: contractId('contract-publish-a'), artifactHash: derivedHash,
    labels: { confidentiality: 0, integrity: 0 }, inputs: [foreignHash],
  }, host.id, derivedBytes), hasCode('invalid-transition'))
  assert.deepEqual(runtime.snapshot(), before)
  assert.deepEqual(runtime.events(), eventsBefore)
  assert.equal(runtime.serializeBudget(), budgetBefore)
  assert.equal(journal.view().eventCount, before.eventCount)
  assert.equal(await artifacts.get(derivedHash), undefined)
})

test('direct journal append rejects cross-mission transitive provenance before visible state', async (t) => {
  const { runtime, journal, artifacts, grant, createMission } = await fixture(t)
  await createMission('mission-provenance-a', 1, 'contract-provenance-a', true)
  await createMission('mission-provenance-b', 1, 'contract-provenance-b', true)
  const foreignBytes = new TextEncoder().encode('foreign provenance root')
  const foreignHash = hashArtifactBytes(foreignBytes)
  await grant('artifact.publish', foreignHash)
  await runtime.publishArtifact({
    type: 'artifact.publish', id: commandId('publish-provenance-foreign'), at: 100,
    missionId: missionId('mission-provenance-b'), contractId: contractId('contract-provenance-b'), artifactHash: foreignHash,
    labels: { confidentiality: 0, integrity: 0 }, inputs: [],
  }, host.id, foreignBytes)

  const invalidBytes = new TextEncoder().encode('persisted invalid provenance')
  const invalidHash = hashArtifactBytes(invalidBytes)
  await artifacts.put(invalidHash, invalidBytes, {
    hash: invalidHash, labels: { confidentiality: 0, integrity: 0 }, producer: host.id, status: 'admitted',
  })
  const before = runtime.snapshot()
  const eventsBefore = runtime.events()
  const budgetBefore = runtime.serializeBudget()
  await assert.rejects(journal.append({
    type: 'artifact.publish', id: commandId('seed-invalid-provenance'), at: 100,
    missionId: missionId('mission-provenance-a'), contractId: contractId('contract-provenance-a'), artifactHash: invalidHash,
    labels: { confidentiality: 0, integrity: 0 }, inputs: [foreignHash],
  }, host.id), hasCode('invalid-transition'))
  assert.deepEqual(runtime.snapshot(), before)
  assert.deepEqual(runtime.events(), eventsBefore)
  assert.equal(runtime.serializeBudget(), budgetBefore)
  assert.equal(runtime.view().artifacts[invalidHash], undefined)
  assert.equal(runtime.view().provenance[invalidHash], undefined)
})

test('artifact publication authorizes every transitive provenance member', async (t) => {
  const { runtime, journal, artifacts, grant, createMission } = await fixture(t)
  await createMission()
  const baseHash = await seedArtifact(journal, artifacts, 'seed-closure-base', new TextEncoder().encode('closure base'))
  const derivedHash = await seedArtifact(journal, artifacts, 'seed-closure-derived', new TextEncoder().encode('closure derived'), [baseHash])
  const finalBytes = new TextEncoder().encode('closure final')
  const finalHash = hashArtifactBytes(finalBytes)
  await grant('artifact.read', derivedHash)
  await grant('artifact.publish', finalHash)
  const before = runtime.snapshot()
  const eventsBefore = runtime.events()
  const budgetBefore = runtime.serializeBudget()

  await assert.rejects(runtime.publishArtifact({
    type: 'artifact.publish', id: commandId('publish-closure-final'), at: 100,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: finalHash,
    labels: { confidentiality: 0, integrity: 100 }, inputs: [derivedHash],
  }, host.id, finalBytes), hasCode('capability-missing'))
  assert.deepEqual(runtime.snapshot(), before)
  assert.deepEqual(runtime.events(), eventsBefore)
  assert.equal(runtime.serializeBudget(), budgetBefore)
  assert.equal(runtime.view().artifacts[finalHash], undefined)
  assert.equal(runtime.view().provenance[finalHash], undefined)
  assert.equal(await artifacts.get(finalHash), undefined)
})

test('artifact publication byte-verifies missing and corrupt transitive provenance before output', async (t) => {
  await t.test('missing transitive bytes', async (t) => {
    const { runtime, journal, artifacts, grant, createMission } = await fixture(t)
    await createMission()
    const baseHash = await seedArtifact(journal, artifacts, 'seed-missing-base', new TextEncoder().encode('missing base'))
    const derivedHash = await seedArtifact(journal, artifacts, 'seed-missing-derived', new TextEncoder().encode('missing derived'), [baseHash])
    const finalBytes = new TextEncoder().encode('missing closure final')
    const finalHash = hashArtifactBytes(finalBytes)
    await grant('artifact.read', baseHash)
    await grant('artifact.read', derivedHash)
    await grant('artifact.publish', finalHash)
    await artifacts.gc(new Set([derivedHash]))
    const before = runtime.snapshot()
    const eventsBefore = runtime.events()
    const budgetBefore = runtime.serializeBudget()

    await assert.rejects(runtime.publishArtifact({
      type: 'artifact.publish', id: commandId('publish-missing-closure-final'), at: 100,
      missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: finalHash,
      labels: { confidentiality: 0, integrity: 100 }, inputs: [derivedHash],
    }, host.id, finalBytes), hasCode('artifact-missing'))
    assert.deepEqual(runtime.snapshot(), before)
    assert.deepEqual(runtime.events(), eventsBefore)
    assert.equal(runtime.serializeBudget(), budgetBefore)
    assert.equal(await artifacts.get(finalHash), undefined)
  })

  await t.test('corrupt transitive bytes', async (t) => {
    const { runtime, journal, artifacts, grant, createMission } = await fixture(t)
    await createMission()
    const baseHash = await seedArtifact(journal, artifacts, 'seed-corrupt-base', new TextEncoder().encode('corrupt base'))
    const derivedHash = await seedArtifact(journal, artifacts, 'seed-corrupt-derived', new TextEncoder().encode('corrupt derived'), [baseHash])
    const finalBytes = new TextEncoder().encode('corrupt closure final')
    const finalHash = hashArtifactBytes(finalBytes)
    await grant('artifact.read', baseHash)
    await grant('artifact.read', derivedHash)
    await grant('artifact.publish', finalHash)
    const verify = artifacts.verify.bind(artifacts)
    artifacts.verify = (hash, bytes) => hash !== baseHash && verify(hash, bytes)
    const before = runtime.snapshot()
    const eventsBefore = runtime.events()
    const budgetBefore = runtime.serializeBudget()

    await assert.rejects(runtime.publishArtifact({
      type: 'artifact.publish', id: commandId('publish-corrupt-closure-final'), at: 100,
      missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: finalHash,
      labels: { confidentiality: 0, integrity: 100 }, inputs: [derivedHash],
    }, host.id, finalBytes), hasCode('artifact-missing'))
    assert.deepEqual(runtime.snapshot(), before)
    assert.deepEqual(runtime.events(), eventsBefore)
    assert.equal(runtime.serializeBudget(), budgetBefore)
    assert.equal(await artifacts.get(finalHash), undefined)
  })
})

test('artifact publication rejects unreadable transitive provenance before output', async (t) => {
  const { runtime, journal, artifacts, grant, createMission } = await fixture(t)
  await createMission()
  const baseHash = await seedArtifact(journal, artifacts, 'seed-unreadable-base', new TextEncoder().encode('unreadable base'))
  const derivedHash = await seedArtifact(journal, artifacts, 'seed-unreadable-derived', new TextEncoder().encode('unreadable derived'), [baseHash])
  const finalBytes = new TextEncoder().encode('unreadable closure final')
  const finalHash = hashArtifactBytes(finalBytes)
  await grant('artifact.read', baseHash)
  await grant('artifact.read', derivedHash)
  await grant('artifact.publish', finalHash)
  const get = artifacts.get.bind(artifacts)
  artifacts.get = async (hash, signal) => {
    if (hash === baseHash) throw new Error('unreadable transitive provenance')
    return get(hash, signal)
  }
  const before = runtime.snapshot()
  const eventsBefore = runtime.events()
  const budgetBefore = runtime.serializeBudget()

  await assert.rejects(runtime.publishArtifact({
    type: 'artifact.publish', id: commandId('publish-unreadable-closure-final'), at: 100,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: finalHash,
    labels: { confidentiality: 0, integrity: 100 }, inputs: [derivedHash],
  }, host.id, finalBytes), /unreadable transitive provenance/)
  assert.deepEqual(runtime.snapshot(), before)
  assert.deepEqual(runtime.events(), eventsBefore)
  assert.equal(runtime.serializeBudget(), budgetBefore)
  assert.equal(await artifacts.get(finalHash), undefined)
})

test('artifact publication rejects provenance-less inputs before bytes or visible state', async (t) => {
  const { runtime, journal, artifacts, grant, createMission } = await fixture(t)
  await createMission()
  const inputBytes = new TextEncoder().encode('metadata without provenance')
  const inputHash = hashArtifactBytes(inputBytes)
  await grant('artifact.publish', inputHash)
  await runtime.publishArtifact({
    type: 'artifact.publish', id: commandId('publish-provenance-less-input'), at: 100,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: inputHash,
    labels: { confidentiality: 0, integrity: 0 }, inputs: [],
  }, host.id, inputBytes)

  const outputBytes = new TextEncoder().encode('must not consume provenance-less evidence')
  const outputHash = hashArtifactBytes(outputBytes)
  await grant('artifact.read', inputHash)
  await grant('artifact.publish', outputHash)
  const before = runtime.snapshot()
  const eventsBefore = runtime.events()
  const budgetBefore = runtime.serializeBudget()
  const originalView = journal.view.bind(journal)
  journal.view = () => {
    const snapshot = originalView()
    const provenance = { ...snapshot.provenance }
    delete provenance[inputHash]
    return { ...snapshot, provenance }
  }
  try {
    await assert.rejects(runtime.publishArtifact({
      type: 'artifact.publish', id: commandId('publish-from-provenance-less-input'), at: 100,
      missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: outputHash,
      labels: { confidentiality: 0, integrity: 0 }, inputs: [inputHash],
    }, host.id, outputBytes), hasCode('invalid-transition'))
  } finally {
    journal.view = originalView
  }
  assert.deepEqual(runtime.snapshot(), before)
  assert.deepEqual(runtime.events(), eventsBefore)
  assert.equal(runtime.serializeBudget(), budgetBefore)
  assert.equal(runtime.view().artifacts[outputHash], undefined)
  assert.equal(runtime.view().provenance[outputHash], undefined)
  assert.equal(await artifacts.get(outputHash), undefined)
})

test('artifact publication persists provenance-joined labels in projection and byte metadata', async (t) => {
  const { runtime, grant, createMission, artifacts } = await fixture(t)
  await createMission()
  const baseBytes = new TextEncoder().encode('label base')
  const baseHash = hashArtifactBytes(baseBytes)
  await grant('artifact.publish', baseHash)
  await runtime.publishArtifact({
    type: 'artifact.publish', id: commandId('publish-label-base'), at: 100,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: baseHash,
    labels: { confidentiality: 2, integrity: 3 }, inputs: [],
  }, host.id, baseBytes)

  const metadata: unknown[] = []
  const put = artifacts.put.bind(artifacts)
  artifacts.put = async (hash, bytes, meta) => {
    metadata.push(meta)
    await put(hash, bytes, meta)
  }
  const derivedBytes = new TextEncoder().encode('label derived')
  const derivedHash = hashArtifactBytes(derivedBytes)
  await grant('artifact.publish', derivedHash)
  await grant('artifact.read', baseHash)
  await runtime.publishArtifact({
    type: 'artifact.publish', id: commandId('publish-label-derived'), at: 100,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: derivedHash,
    labels: { confidentiality: 0, integrity: 0 }, inputs: [baseHash],
  }, host.id, derivedBytes)
  assert.deepEqual(runtime.snapshot().artifacts[derivedHash]?.labels, { confidentiality: 2, integrity: 0 })
  assert.deepEqual(metadata.at(-1), {
    hash: derivedHash, labels: { confidentiality: 2, integrity: 0 }, producer: host.id, status: 'admitted',
  })
})

test('contract claim and submit enforce lease expiry against host time', async (t) => {
  await t.test('a future claim timestamp cannot steal an active lease', async (t) => {
    let now = 100
    const { runtime, grant, createMission } = await fixture(t, undefined, () => now)
    await createMission('mission-1', 1, 'contract-1', true, 100)
    await grant('contract.claim', 'contract-1', actor)
    now = 150
    const before = runtime.snapshot()

    await assert.rejects(runtime.commit({
      type: 'contract.claim', id: commandId('claim-future-timestamp'), at: 201,
      missionId: missionId('mission-1'), contractId: contractId('contract-1'), leaseMs: 100,
    }, actor.id), hasCode('already-claimed'))
    assert.deepEqual(runtime.snapshot(), before)
  })

  await t.test('a past claim timestamp cannot shorten a lease after host expiry', async (t) => {
    let now = 100
    const { runtime, grant, createMission } = await fixture(t, undefined, () => now)
    await createMission('mission-1', 1, 'contract-1', true, 100)
    await grant('contract.claim', 'contract-1', actor)
    now = 201
    const before = runtime.snapshot()

    await assert.rejects(runtime.commit({
      type: 'contract.claim', id: commandId('claim-past-timestamp'), at: 199,
      missionId: missionId('mission-1'), contractId: contractId('contract-1'), leaseMs: 100,
    }, actor.id), hasCode('already-claimed'))
    assert.deepEqual(runtime.snapshot(), before)
  })

  await t.test('a past submit timestamp cannot bypass host-time expiry', async (t) => {
    let now = 100
    const { runtime, grant, createMission } = await fixture(t, undefined, () => now)
    await createMission('mission-1', 1, 'contract-1', true, 100)
    const bytes = new TextEncoder().encode('lease expiry evidence')
    const hash = hashArtifactBytes(bytes)
    await grant('artifact.publish', hash)
    await runtime.publishArtifact({
      type: 'artifact.publish', id: commandId('publish-before-submit-expiry'), at: 100,
      missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: hash,
      labels: { confidentiality: 0, integrity: 0 },
    }, host.id, bytes)
    await grant('contract.submit', 'contract-1')
    now = 201
    const before = runtime.snapshot()

    await assert.rejects(runtime.commit({
      type: 'contract.submit', id: commandId('submit-past-timestamp'), at: 199,
      missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: hash,
    }, host.id), hasCode('lease-expired'))
    assert.deepEqual(runtime.snapshot(), before)
  })
})

test('settlement cannot exceed the contract allocation', async (t) => {
  const { runtime, grant, createMission } = await fixture(t)
  await createMission('mission-settlement', 2, 'contract-settlement', true, 1_000, 1)
  await grant('budget.reserve', 'contract-settlement')
  const firstReserve = await runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-settlement-a'), at: 100,
    missionId: missionId('mission-settlement'), contractId: contractId('contract-settlement'), amount: 0.6,
  }, host.id)
  const secondReserve = await runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-settlement-b'), at: 100,
    missionId: missionId('mission-settlement'), contractId: contractId('contract-settlement'), amount: 0.4,
  }, host.id)
  const firstReservationId = 'reservation-' + firstReserve.id
  const secondReservationId = 'reservation-' + secondReserve.id
  await grant('budget.settle', firstReservationId)
  const before = runtime.snapshot()
  const budgetBefore = runtime.serializeBudget()

  await assert.rejects(runtime.commit({
    type: 'budget.settle', id: commandId('settle-over-contract'), at: 100,
    reservationId: firstReservationId, outcome: 'completed', actualUsd: 0.7, usage: { amount: 0.7 },
  }, host.id), hasCode('budget-exceeded'))
  assert.deepEqual(runtime.snapshot(), before)
  assert.equal(runtime.serializeBudget(), budgetBefore)

  await runtime.commit({
    type: 'budget.settle', id: commandId('settle-within-contract'), at: 100,
    reservationId: firstReservationId, outcome: 'completed', actualUsd: 0.5, usage: { amount: 0.5 },
  }, host.id)
  const view = runtime.budget.snapshot(missionId('mission-settlement'))
  assert.equal(view.settled, 0.5)
  assert.equal(view.reserved, 0.4)
  assert.equal(runtime.snapshot().budget[secondReservationId]?.state, 'reserved')
})

test('sub-micro reserves cannot bypass contract allocation after ledger rounding', async (t) => {
  const { runtime, grant, createMission } = await fixture(t)
  await createMission('mission-micro', 0.000002, 'contract-micro', false, 1_000, 0.000001)
  await grant('budget.reserve', 'contract-micro')
  await runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-micro-a'), at: 100,
    missionId: missionId('mission-micro'), contractId: contractId('contract-micro'), amount: 0.0000004,
  }, host.id)
  const before = runtime.snapshot()
  const budgetBefore = runtime.serializeBudget()
  await assert.rejects(runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-micro-b'), at: 100,
    missionId: missionId('mission-micro'), contractId: contractId('contract-micro'), amount: 0.0000004,
  }, host.id), hasCode('budget-exceeded'))
  assert.deepEqual(runtime.snapshot(), before)
  assert.equal(runtime.serializeBudget(), budgetBefore)
})

test('same-cost conflicting settlement cannot overwrite authoritative or projected settlement', async (t) => {
  const { runtime, grant, createMission } = await fixture(t)
  await createMission('mission-same-cost', 1, 'contract-same-cost', false)
  await grant('budget.reserve', 'contract-same-cost')
  const reserve = await runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-same-cost'), at: 100,
    missionId: missionId('mission-same-cost'), contractId: contractId('contract-same-cost'), amount: 1,
  }, host.id)
  const reservationId = 'reservation-' + reserve.id
  await grant('budget.settle', reservationId)
  await runtime.commit({
    type: 'budget.settle', id: commandId('settle-same-cost'), at: 101,
    reservationId, outcome: 'completed', actualUsd: 0.25, usage: { amount: 0.25, inputTokens: 10 },
  }, host.id)
  const before = runtime.snapshot()
  const budgetBefore = runtime.serializeBudget()
  await assert.rejects(runtime.commit({
    type: 'budget.settle', id: commandId('settle-same-cost-conflict'), at: 102,
    reservationId, outcome: 'completed', actualUsd: 0.25, usage: { amount: 0.25, inputTokens: 11 },
  }, host.id), hasCode('idempotency-conflict'))
  assert.deepEqual(runtime.snapshot(), before)
  assert.equal(runtime.serializeBudget(), budgetBefore)
  assert.equal(runtime.snapshot().budget[reservationId]?.usage?.inputTokens, 10)
  assert.equal(runtime.snapshot().budget[reservationId]?.settledAt, 101)
})

test('failed settlements preserve outcome across journal, projection, and budget', async (t) => {
  const { runtime, grant, createMission } = await fixture(t)
  const scenarios = [
    { suffix: 'known', actualUsd: 0.25, usage: { amount: 0.25, inputTokens: 10 }, state: 'settled', settled: 0.25, unknown: 0 },
    { suffix: 'missing', actualUsd: undefined, usage: { inputTokens: 10 }, state: 'unknown', settled: 0, unknown: 1 },
  ] as const

  for (const scenario of scenarios) {
    const mission = 'mission-failed-' + scenario.suffix
    const contract = 'contract-failed-' + scenario.suffix
    await createMission(mission, 1, contract)
    await grant('budget.reserve', mission)
    const reserved = await runtime.commit({
      type: 'budget.reserve', id: commandId('reserve-failed-' + scenario.suffix), at: 100,
      missionId: missionId(mission), amount: 1,
    }, host.id)
    const reservationId = 'reservation-' + reserved.id
    await grant('budget.settle', reservationId)
    const settled = await runtime.commit({
      type: 'budget.settle', id: commandId('settle-failed-' + scenario.suffix), at: 101,
      reservationId, outcome: 'failed', usage: scenario.usage,
      ...(scenario.actualUsd === undefined ? {} : { actualUsd: scenario.actualUsd }),
    }, host.id)

    if (settled.type !== 'budget.settle') throw new Error('expected a settlement event')
    const settlement = settled.payload as Extract<VafCommand, { type: 'budget.settle' }>
    assert.equal(settlement.outcome, 'failed')
    const projected = runtime.snapshot().budget[reservationId]
    assert.equal(projected?.outcome, 'failed')
    assert.equal(projected?.state, scenario.state)
    const persisted = (JSON.parse(runtime.serializeBudget()) as {
      reservations: { id: string; outcome?: string; state?: string }[]
    }).reservations.find(item => item.id === reservationId)
    assert.equal(persisted?.outcome, 'failed')
    assert.equal(persisted?.state, scenario.state)
    const budget = runtime.budget.snapshot(missionId(mission))
    assert.equal(budget.settled, scenario.settled)
    assert.equal(budget.unknown, scenario.unknown)
  }
})

test('mission-caveated observe returns only that mission data', async (t) => {
  const { runtime, journal, grant, createMission } = await fixture(t)
  await createMission('mission-observe-a', 1, 'contract-observe-a', true)
  await createMission('mission-observe-b', 1, 'contract-observe-b', true)
  const publish = async (id: string, mission: string, contract: string) => {
    const bytes = new TextEncoder().encode(id)
    const hash = hashArtifactBytes(bytes)
    await grant('artifact.publish', hash)
    await runtime.publishArtifact({
      type: 'artifact.publish', id: commandId('publish-' + id), at: 100,
      missionId: missionId(mission), contractId: contractId(contract), artifactHash: hash,
      labels: { confidentiality: 0, integrity: 0 },
    }, host.id, bytes)
    return hash
  }
  const ownHash = await publish('observe-a', 'mission-observe-a', 'contract-observe-a')
  await publish('observe-b', 'mission-observe-b', 'contract-observe-b')
  await grant('budget.reserve', 'contract-observe-a')
  const reserve = await runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-observe-a'), at: 100,
    missionId: missionId('mission-observe-a'), contractId: contractId('contract-observe-a'), amount: 0.1,
  }, host.id)
  const capability: Capability = {
    id: 'observe-mission-a', issuer: host.id, principal: host.id, action: 'observe', resource: 'vaf:*',
    labels: { confidentiality: 0, integrity: 0 }, expiresAt: 10_000, epoch: 0,
    caveats: ['mission:mission-observe-a'],
  }
  await runtime.commit({ type: 'capability.issue', id: commandId('grant-observe-a'), at: 100, capability }, host.id)
  const before = runtime.snapshot()
  const eventCount = journal.events().length
  const observed = runtime.observe(host.id, 'vaf:state', missionId('mission-observe-a'))
  assert.deepEqual(Object.keys(observed.missions), ['mission-observe-a'])
  assert.deepEqual(Object.keys(observed.contracts), ['contract-observe-a'])
  assert.deepEqual(Object.keys(observed.budget), ['reservation-' + reserve.id])
  assert.deepEqual(Object.keys(observed.artifacts), [ownHash])
  assert.deepEqual(Object.keys(observed.provenance), [ownHash])
  assert.deepEqual(observed.principals, {})
  assert.deepEqual(observed.capabilities, {})
  assert.deepEqual(observed.attestations, {})
  assert.deepEqual(observed.revokedCapabilities, {})
  assert.equal(observed.lastHash, null, 'mission-scoped observation must not expose the global chain head')
  assert.equal(observed.eventCount, 0, 'mission-scoped observation must not expose the global event count')
  assert.notEqual(observed.lastHash, before.lastHash)
  assert.notEqual(observed.eventCount, before.eventCount)
  assert.equal(journal.events().length, eventCount)
  assert.deepEqual(runtime.snapshot(), before)
  await assert.rejects(async () => runtime.observe(host.id, 'vaf:state', missionId('mission-observe-b')), hasCode('invalid-request'))
  const globalCapability: Capability = { ...capability, id: 'observe-global', caveats: [] }
  await runtime.commit({ type: 'capability.issue', id: commandId('grant-observe-global'), at: 100, capability: globalCapability }, host.id)
  const global = runtime.observe(host.id, 'vaf:state')
  assert.deepEqual(Object.keys(global.missions).sort(), ['mission-observe-a', 'mission-observe-b'])
  assert.equal(global.lastHash, runtime.snapshot().lastHash)
  assert.equal(global.eventCount, runtime.snapshot().eventCount)
})

test('committed-unknown single journal outcomes retain authoritative budget occupancy', async (t) => {
  const { runtime, grant, createMission } = await fixture(t, path => new CommittedUnknownJournal(path))
  await createMission()
  await grant('budget.reserve', 'mission-1')
  const journal = runtime.journal as CommittedUnknownJournal
  const command: Extract<VafCommand, { type: 'budget.reserve' }> = {
    type: 'budget.reserve', id: commandId('reserve-committed-unknown'), at: 100,
    missionId: missionId('mission-1'), amount: 0.6,
  }
  journal.armCommit()

  await assert.rejects(runtime.commit(command, host.id), hasCode('committed-unknown'))
  assert.equal(runtime.budget.snapshot(missionId('mission-1')).reserved, 0.6)
  const committed = runtime.journal.lookup(command.id)
  assert.notEqual(committed, undefined)
  assert.deepEqual(await runtime.commit(command, host.id), committed)

  const eventsBefore = runtime.events()
  await assert.rejects(runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-after-committed-unknown'), at: 100,
    missionId: missionId('mission-1'), amount: 0.5,
  }, host.id), hasCode('budget-exceeded'))
  assert.deepEqual(runtime.events(), eventsBefore)
})

test('committed-unknown batch journal outcomes retain authoritative budget occupancy', async (t) => {
  const { runtime, grant, createMission } = await fixture(t, path => new CommittedUnknownJournal(path))
  await createMission()
  await grant('budget.reserve', 'mission-1')
  const journal = runtime.journal as CommittedUnknownJournal
  const command: Extract<VafCommand, { type: 'budget.reserve' }> = {
    type: 'budget.reserve', id: commandId('reserve-batch-committed-unknown'), at: 100,
    missionId: missionId('mission-1'), amount: 0.6,
  }
  journal.armBatch()

  await assert.rejects(runtime.admitBatch([{ command, actor: host.id }]), hasCode('committed-unknown'))
  assert.equal(runtime.budget.snapshot(missionId('mission-1')).reserved, 0.6)
  const committed = runtime.journal.lookup(command.id)
  assert.notEqual(committed, undefined)
  assert.deepEqual(await runtime.admitBatch([{ command, actor: host.id }]), [committed])

  const eventsBefore = runtime.events()
  await assert.rejects(runtime.admitBatch([{
    command: {
      type: 'budget.reserve', id: commandId('reserve-after-batch-committed-unknown'), at: 100,
      missionId: missionId('mission-1'), amount: 0.5,
    },
    actor: host.id,
  }]), hasCode('budget-exceeded'))
  assert.deepEqual(runtime.events(), eventsBefore)
})

test('detached committed-unknown batches resolve only through exact atomic retry', async (t) => {
  const { runtime, grant, createMission } = await fixture(t, path => new DetachedCommittedUnknownJournal(path))
  await createMission()
  await grant('budget.reserve', 'mission-1')
  const journal = runtime.journal as DetachedCommittedUnknownJournal
  const command: Extract<VafCommand, { type: 'budget.reserve' }> = {
    type: 'budget.reserve', id: commandId('reserve-detached-batch'), at: 100,
    missionId: missionId('mission-1'), amount: 0.6,
  }
  journal.armBatch()

  await assert.rejects(runtime.admitBatch([{ command, actor: host.id }]), hasCode('committed-unknown'))
  assert.equal(runtime.journal.lookup(command.id), undefined)
  assert.equal(runtime.budget.snapshot(missionId('mission-1')).reserved, 0.6)
  await assert.rejects(runtime.commit(command, host.id), hasCode('committed-unknown'))
  await assert.rejects(runtime.admitBatch([{ command: { ...command, amount: 0.7 }, actor: host.id }]), hasCode('idempotency-conflict'))

  const events = await runtime.admitBatch([{ command, actor: host.id }])
  assert.deepEqual(events.map(event => event.commandId), [command.id])
  assert.equal(runtime.snapshot().budget['reservation-' + events[0]!.id]?.amount, 0.6)
  await assert.rejects(runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-after-detached-batch'), at: 100,
    missionId: missionId('mission-1'), amount: 0.5,
  }, host.id), hasCode('budget-exceeded'))
})

test('uncertain atomic batch retries cannot publish artifacts without bytes', async (t) => {
  const { runtime, grant, createMission, artifacts } = await fixture(t, path => new DetachedCommittedUnknownJournal(path))
  await createMission()
  const bytes = new TextEncoder().encode('uncertain batch artifact')
  const hash = hashArtifactBytes(bytes)
  await artifacts.put(hash, bytes, { hash, labels: { confidentiality: 0, integrity: 0 }, producer: host.id, status: 'admitted' })
  await grant('artifact.publish', hash)
  const command: Extract<VafCommand, { type: 'artifact.publish' }> = {
    type: 'artifact.publish', id: commandId('publish-uncertain-batch-artifact'), at: 100,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: hash,
    labels: { confidentiality: 0, integrity: 0 },
  }
  const journal = runtime.journal as DetachedCommittedUnknownJournal
  journal.armBatch()
  await assert.rejects(runtime.admitBatch([{ command, actor: host.id }]), hasCode('committed-unknown'))
  await artifacts.gc(new Set())
  await assert.rejects(runtime.admitBatch([{ command, actor: host.id }]), hasCode('artifact-missing'))
  assert.equal(runtime.journal.lookup(command.id), undefined)
})

test('committed-unknown mission creation retains its budget allocation', async (t) => {
  const { runtime, grant } = await fixture(t, path => new CommittedUnknownJournal(path))
  await grant('mission.create', 'mission-unknown')
  const journal = runtime.journal as CommittedUnknownJournal
  journal.armCommit()

  await assert.rejects(runtime.commit({
    type: 'mission.create', id: commandId('create-mission-unknown'), at: 100,
    missionId: missionId('mission-unknown'), objective: 'Unknown commit', successCriteria: 'Bounded', constraints: 'None', budget: 1, deadlineAt: 1_000,
    contracts: [],
  }, host.id), hasCode('committed-unknown'))
  assert.notEqual(runtime.journal.lookup(commandId('create-mission-unknown')), undefined)

  await grant('budget.reserve', 'mission-unknown')
  await assert.rejects(runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-over-unknown-mission'), at: 100,
    missionId: missionId('mission-unknown'), amount: 2,
  }, host.id), hasCode('budget-exceeded'))
})

test('detached committed-unknown commands fail closed until an exact retry resolves them', async (t) => {
  const { runtime, grant, createMission } = await fixture(t, path => new DetachedCommittedUnknownJournal(path))
  await createMission()
  await grant('budget.reserve', 'mission-1')
  await grant('mission.create', 'mission-2')
  const journal = runtime.journal as DetachedCommittedUnknownJournal
  const reserve: Extract<VafCommand, { type: 'budget.reserve' }> = {
    type: 'budget.reserve', id: commandId('reserve-detached-unknown'), at: 100,
    missionId: missionId('mission-1'), amount: 0.6,
  }
  journal.armCommit()

  await assert.rejects(runtime.commit(reserve, host.id), hasCode('committed-unknown'))
  assert.equal(runtime.journal.lookup(reserve.id), undefined)
  assert.equal(runtime.budget.snapshot(missionId('mission-1')).reserved, 0.6)
  await assert.rejects(runtime.replayBudget(), hasCode('committed-unknown'))
  await assert.rejects(runtime.restoreBudget(runtime.serializeBudget()), hasCode('committed-unknown'))

  await assert.rejects(runtime.commit({
    type: 'mission.create', id: commandId('create-after-detached-unknown'), at: 100,
    missionId: missionId('mission-2'), objective: 'Later mission', successCriteria: 'No overspend', constraints: 'None', budget: 1, deadlineAt: 1_000,
    contracts: [],
  }, host.id), hasCode('committed-unknown'))

  const resolved = await runtime.commit(reserve, host.id)
  assert.equal(resolved.commandId, reserve.id)
  assert.equal(runtime.snapshot().budget['reservation-' + resolved.id]?.state, 'reserved')
  assert.equal(runtime.budget.snapshot(missionId('mission-1')).reserved, 0.6)

  await runtime.commit({
    type: 'mission.create', id: commandId('create-after-detached-unknown'), at: 100,
    missionId: missionId('mission-2'), objective: 'Later mission', successCriteria: 'No overspend', constraints: 'None', budget: 1, deadlineAt: 1_000,
    contracts: [],
  }, host.id)
  assert.equal(runtime.budget.snapshot(missionId('mission-1')).reserved, 0.6)

  await assert.rejects(runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-after-detached-replay'), at: 100,
    missionId: missionId('mission-1'), amount: 0.5,
  }, host.id), hasCode('budget-exceeded'))
})

test('detached uncertain artifact retries restore bytes before journal visibility', async (t) => {
  const { runtime, grant, createMission, artifacts } = await fixture(t, path => new DetachedCommittedUnknownJournal(path))
  await createMission()
  const bytes = new TextEncoder().encode('detached artifact bytes')
  const hash = hashArtifactBytes(bytes)
  await grant('artifact.publish', hash)
  const journal = runtime.journal as DetachedCommittedUnknownJournal
  const command: Extract<VafCommand, { type: 'artifact.publish' }> = {
    type: 'artifact.publish', id: commandId('publish-detached-artifact'), at: 100,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: hash,
    labels: { confidentiality: 0, integrity: 0 },
  }
  journal.armCommit()
  await assert.rejects(runtime.publishArtifact(command, host.id, bytes), hasCode('committed-unknown'))
  assert.equal(runtime.journal.lookup(command.id), undefined)
  assert.deepEqual(await artifacts.get(hash), bytes)

  await artifacts.gc(new Set())
  assert.equal(await artifacts.get(hash), undefined)
  await assert.rejects(runtime.commit(command, host.id), hasCode('artifact-missing'))
  const event = await runtime.publishArtifact(command, host.id, bytes)
  assert.equal(event.commandId, command.id)
  assert.deepEqual(await artifacts.get(hash), bytes)
  assert.equal(runtime.snapshot().artifacts[hash]?.producer, host.id)
})

test('exact committed artifact retries map byte-write failures to committed-unknown', async (t) => {
  const { runtime, grant, createMission, artifacts } = await fixture(t)
  await createMission()
  const bytes = new TextEncoder().encode('committed artifact retry')
  const hash = hashArtifactBytes(bytes)
  await grant('artifact.publish', hash)
  const command: Extract<VafCommand, { type: 'artifact.publish' }> = {
    type: 'artifact.publish', id: commandId('publish-committed-retry'), at: 100,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: hash,
    labels: { confidentiality: 0, integrity: 0 },
  }
  await runtime.publishArtifact(command, host.id, bytes)
  artifacts.put = async () => { throw new Error('injected put failure') }
  await assert.rejects(runtime.publishArtifact(command, host.id, bytes), hasCode('committed-unknown'))
  assert.notEqual(runtime.journal.lookup(command.id), undefined)
})

test('detached uncertain retry reconciles a post-write committed-unknown outcome', async (t) => {
  const { runtime, grant, createMission } = await fixture(t, path => new DetachedCommittedUnknownJournal(path))
  await createMission()
  await grant('budget.reserve', 'mission-1')
  const journal = runtime.journal as DetachedCommittedUnknownJournal
  const command: Extract<VafCommand, { type: 'budget.reserve' }> = {
    type: 'budget.reserve', id: commandId('reserve-detached-then-written'), at: 100,
    missionId: missionId('mission-1'), amount: 0.6,
  }
  journal.armCommit()
  await assert.rejects(runtime.commit(command, host.id), hasCode('committed-unknown'))
  journal.armCommitAfterWrite()
  await assert.rejects(runtime.commit(command, host.id), hasCode('committed-unknown'))
  assert.notEqual(runtime.journal.lookup(command.id), undefined)

  await runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-after-reconciled-unknown'), at: 100,
    missionId: missionId('mission-1'), amount: 0.4,
  }, host.id)
  assert.equal(runtime.budget.snapshot(missionId('mission-1')).reserved, 1)
})

test('same-instance exact retry reconciles a post-write committed-unknown command', async (t) => {
  const { scratch, journal, runtime, grant } = await fixture(t, path => new PostWriteUnknownJournal(path))
  await grant('mission.create', 'mission-post-write-single')
  const command = batchMissionCommand('post-write-single')
  const failingJournal = journal as PostWriteUnknownJournal

  failingJournal.arm()
  await assert.rejects(runtime.commit(command, host.id), hasCode('committed-unknown'))
  assert.equal(journal.lookup(command.id), undefined, 'the live index is stale after the durable write')
  const durable = new FileJournal(join(scratch, 'journal.jsonl')).events()
  assert.equal(journal.events().length, durable.length - 1)
  assert.equal(journal.lookup(command.id), undefined)

  const retried = await runtime.commit(command, host.id)
  assert.deepEqual(retried, durable.at(-1))
  assert.deepEqual(runtime.events(), durable)
  assert.deepEqual(new FileJournal(join(scratch, 'journal.jsonl')).events(), durable)
  assert.equal(runtime.events().filter(event => event.commandId === command.id).length, 1)
  assert.equal(JSON.parse(runtime.serializeBudget()).uncertainCommands, undefined)
})

test('detached uncertain commands and occupancy survive serialized recovery', async (t) => {
  const { scratch, runtime, grant, createMission } = await fixture(t, path => new DetachedCommittedUnknownJournal(path))
  await createMission('mission-restart-uncertain', 30, 'contract-restart-uncertain', true, 1_000, 1)
  await grant('budget.reserve', 'contract-restart-uncertain')
  const journal = runtime.journal as DetachedCommittedUnknownJournal
  const command: Extract<VafCommand, { type: 'budget.reserve' }> = {
    type: 'budget.reserve', id: commandId('reserve-restart-uncertain'), at: 100,
    missionId: missionId('mission-restart-uncertain'), contractId: contractId('contract-restart-uncertain'), amount: 0.6,
  }
  journal.armCommit()
  await assert.rejects(runtime.commit(command, host.id), hasCode('committed-unknown'))
  const serialized = runtime.serializeBudget()
  assert.equal(JSON.parse(serialized).uncertainCommands.length, 1)

  const recovered = new VafRuntime(
    new FileJournal(join(scratch, 'journal.jsonl')),
    new FileArtifactStore(join(scratch, 'artifacts')),
    { now: () => 100, priceBook, budgetSerialized: serialized },
  )
  assert.equal(recovered.budget.snapshot(missionId('mission-restart-uncertain')).reserved, 0.6)
  await assert.rejects(recovered.commit({
    type: 'budget.reserve', id: commandId('reserve-blocked-after-restart'), at: 100,
    missionId: missionId('mission-restart-uncertain'), contractId: contractId('contract-restart-uncertain'), amount: 0.4,
  }, host.id), hasCode('committed-unknown'))

  const resolved = await recovered.commit(command, host.id)
  assert.equal(resolved.commandId, command.id)
  await recovered.commit({
    type: 'budget.reserve', id: commandId('reserve-after-restart-resolution'), at: 100,
    missionId: missionId('mission-restart-uncertain'), contractId: contractId('contract-restart-uncertain'), amount: 0.4,
  }, host.id)
  assert.equal(recovered.budget.snapshot(missionId('mission-restart-uncertain')).reserved, 1)
})

test('restoreBudget restores serialized uncertain command identity', async (t) => {
  const { scratch, runtime, grant, createMission } = await fixture(t, path => new DetachedCommittedUnknownJournal(path))
  await createMission('mission-restore-uncertain', 30, 'contract-restore-uncertain', true, 1_000, 1)
  await grant('budget.reserve', 'contract-restore-uncertain')
  const journal = runtime.journal as DetachedCommittedUnknownJournal
  journal.armCommit()
  await assert.rejects(runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-before-restore-uncertain'), at: 100,
    missionId: missionId('mission-restore-uncertain'), contractId: contractId('contract-restore-uncertain'), amount: 0.6,
  }, host.id), hasCode('committed-unknown'))
  const saved = runtime.serializeBudget()

  const restored = new VafRuntime(
    new FileJournal(join(scratch, 'journal.jsonl')),
    new FileArtifactStore(join(scratch, 'artifacts')),
    { now: () => 100, priceBook },
  )
  await restored.restoreBudget(saved)
  assert.equal(restored.budget.snapshot(missionId('mission-restore-uncertain')).reserved, 0.6)
  await assert.rejects(restored.commit({
    type: 'budget.reserve', id: commandId('reserve-after-restore-uncertain'), at: 100,
    missionId: missionId('mission-restore-uncertain'), contractId: contractId('contract-restore-uncertain'), amount: 0.4,
  }, host.id), hasCode('committed-unknown'))
})

test('detached committed-unknown reserves cannot hide Contract occupancy', async (t) => {
  const { runtime, grant, createMission } = await fixture(t, path => new DetachedCommittedUnknownJournal(path))
  await createMission('mission-detached-contract', 30, 'contract-detached', true, 1_000, 1)
  await grant('budget.reserve', 'contract-detached')
  const journal = runtime.journal as DetachedCommittedUnknownJournal
  const reserve: Extract<VafCommand, { type: 'budget.reserve' }> = {
    type: 'budget.reserve', id: commandId('reserve-detached-contract'), at: 100,
    missionId: missionId('mission-detached-contract'), contractId: contractId('contract-detached'), amount: 0.6,
  }
  journal.armCommit()

  await assert.rejects(runtime.commit(reserve, host.id), hasCode('committed-unknown'))
  await assert.rejects(runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-while-detached'), at: 100,
    missionId: missionId('mission-detached-contract'), contractId: contractId('contract-detached'), amount: 0.4,
  }, host.id), hasCode('committed-unknown'))

  const resolved = await runtime.commit(reserve, host.id)
  assert.equal(runtime.snapshot().budget['reservation-' + resolved.id]?.amount, 0.6)
  await runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-after-detached-contract'), at: 100,
    missionId: missionId('mission-detached-contract'), contractId: contractId('contract-detached'), amount: 0.4,
  }, host.id)
  assert.equal(runtime.budget.snapshot(missionId('mission-detached-contract')).reserved, 1)
})

test('detached committed-unknown settlements cannot hide Contract occupancy', async (t) => {
  const { runtime, grant, createMission } = await fixture(t, path => new DetachedCommittedUnknownJournal(path))
  await createMission('mission-detached-settle', 30, 'contract-detached-settle', true, 1_000, 1)
  await grant('budget.reserve', 'contract-detached-settle')
  const reserved = await runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-before-detached-settle'), at: 100,
    missionId: missionId('mission-detached-settle'), contractId: contractId('contract-detached-settle'), amount: 0.4,
  }, host.id)
  const reservationId = 'reservation-' + reserved.id
  await grant('budget.settle', reservationId)
  const journal = runtime.journal as DetachedCommittedUnknownJournal
  const settle: Extract<VafCommand, { type: 'budget.settle' }> = {
    type: 'budget.settle', id: commandId('settle-detached-contract'), at: 100,
    reservationId, outcome: 'completed', actualUsd: 0.8, usage: { amount: 0.8 },
  }
  journal.armCommit()

  await assert.rejects(runtime.commit(settle, host.id), hasCode('committed-unknown'))
  await assert.rejects(runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-while-detached-settle'), at: 100,
    missionId: missionId('mission-detached-settle'), contractId: contractId('contract-detached-settle'), amount: 0.5,
  }, host.id), hasCode('committed-unknown'))

  const resolved = await runtime.commit(settle, host.id)
  assert.equal(runtime.snapshot().budget[reservationId]?.settledUsd, 0.8)
  await assert.rejects(runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-over-after-detached-settle'), at: 100,
    missionId: missionId('mission-detached-settle'), contractId: contractId('contract-detached-settle'), amount: 0.3,
  }, host.id), hasCode('budget-exceeded'))
  await runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-within-after-detached-settle'), at: 100,
    missionId: missionId('mission-detached-settle'), contractId: contractId('contract-detached-settle'), amount: 0.2,
  }, host.id)
  assert.equal(runtime.budget.snapshot(missionId('mission-detached-settle')).settled, 0.8)
  assert.equal(runtime.budget.snapshot(missionId('mission-detached-settle')).reserved, 0.2)
})

test('uncertain mission creation registers allocation after external budget restore', async (t) => {
  const { runtime, grant, createMission } = await fixture(t, path => new DetachedCommittedUnknownJournal(path))
  await createMission('mission-mode-existing', 1, 'contract-mode-existing')
  await grant('mission.create', 'mission-mode-unknown')
  await runtime.restoreBudget(runtime.serializeBudget())
  const journal = runtime.journal as DetachedCommittedUnknownJournal
  const command: Extract<VafCommand, { type: 'mission.create' }> = {
    type: 'mission.create', id: commandId('create-mode-unknown'), at: 100,
    missionId: missionId('mission-mode-unknown'), objective: 'Unknown', successCriteria: 'Bounded', constraints: 'None', budget: 1, deadlineAt: 1_000,
    contracts: [],
  }
  journal.armCommit()
  await assert.rejects(runtime.commit(command, host.id), hasCode('committed-unknown'))
  await runtime.commit(command, host.id)
  await grant('budget.reserve', 'mission-mode-unknown')
  await assert.rejects(runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-over-mode-unknown'), at: 100,
    missionId: missionId('mission-mode-unknown'), amount: 2,
  }, host.id), hasCode('budget-exceeded'))
})

test('restoreBudget metadata validation failures leave the authoritative ledger unchanged', async (t) => {
  const { runtime, grant, createMission } = await fixture(t)
  await createMission()
  await grant('budget.reserve', 'mission-1')
  await runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-before-invalid-restore'), at: 100,
    missionId: missionId('mission-1'), amount: 0.6,
  }, host.id)
  const malformed = JSON.stringify({ ...JSON.parse(new BudgetStore().serialize()), uncertainCommands: 'bad' })
  await assert.rejects(runtime.restoreBudget(malformed), hasCode('invalid-request'))
  const malformedBatch = JSON.stringify({
    ...JSON.parse(new BudgetStore().serialize()),
    uncertainCommands: [{
      command: { type: 'principal.register', id: commandId('invalid-batch-member'), at: 100, principal: actor },
      actor: host.id,
      batchKey: 'not-json',
    }],
  })
  await assert.rejects(runtime.restoreBudget(malformedBatch), hasCode('invalid-request'))
  assert.equal(runtime.budget.snapshot(missionId('mission-1')).reserved, 0.6)
  await assert.rejects(runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-after-invalid-restore'), at: 100,
    missionId: missionId('mission-1'), amount: 0.5,
  }, host.id), hasCode('budget-exceeded'))
})

test('restoreBudget external occupancy is not replayed away by later mission creation', async (t) => {
  const { runtime, grant, createMission } = await fixture(t)
  await createMission('mission-external-budget', 30, 'contract-external-budget')
  await grant('mission.create', 'mission-after-external-budget')
  const external = new BudgetStore({ missionBudgets: { 'mission-external-budget': 30 } })
  assert.equal(await external.reserve('["mission-external-budget","external"]', 29), true)
  await runtime.restoreBudget(external.serialize())

  await runtime.commit({
    type: 'mission.create', id: commandId('create-after-external-budget'), at: 100,
    missionId: missionId('mission-after-external-budget'), objective: 'Later', successCriteria: 'Bounded', constraints: 'None', budget: 1, deadlineAt: 1_000,
    contracts: [],
  }, host.id)
  assert.equal(runtime.budget.snapshot(missionId('mission-external-budget')).reserved, 29)
  await grant('budget.reserve', 'mission-external-budget')
  await assert.rejects(runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-over-external-budget'), at: 100,
    missionId: missionId('mission-external-budget'), amount: 2,
  }, host.id), hasCode('budget-exceeded'))
})

test('budget replay waits for in-flight admission before rebuilding', async (t) => {
  const { runtime, grant, createMission } = await fixture(t, path => new GatedAppendJournal(path))
  await createMission()
  await grant('budget.reserve', 'mission-1')
  const journal = runtime.journal as GatedAppendJournal
  const gate = journal.armGate()
  const command: Extract<VafCommand, { type: 'budget.reserve' }> = {
    type: 'budget.reserve', id: commandId('reserve-gated-replay'), at: 100,
    missionId: missionId('mission-1'), amount: 0.6,
  }
  const commit = runtime.commit(command, host.id)
  await gate.started
  assert.equal(runtime.budget.snapshot(missionId('mission-1')).reserved, 0.6)

  const replay = runtime.replayBudget()
  await Promise.resolve()
  assert.equal(runtime.budget.snapshot(missionId('mission-1')).reserved, 0.6)
  gate.release()
  await commit
  await replay
  assert.equal(runtime.budget.snapshot(missionId('mission-1')).reserved, 0.6)
})

test('budget recovery APIs preserve an already latched hard stop', async (t) => {
  for (const mode of ['replay', 'restore'] as const) {
    await t.test(mode, async (t) => {
      const { runtime, grant, createMission } = await fixture(t)
      await createMission('mission-recovery-latch', 30, 'contract-recovery-latch')
      await grant('budget.reserve', 'mission-recovery-latch')
      const reserved = await runtime.commit({
        type: 'budget.reserve', id: commandId('reserve-recovery-latch'), at: 100,
        missionId: missionId('mission-recovery-latch'), amount: 0.5,
      }, host.id)
      const reservationId = 'reservation-' + reserved.id
      const stale = runtime.serializeBudget()
      await grant('budget.settle', reservationId)
      await assert.rejects(runtime.commit({
        type: 'budget.settle', id: commandId('settle-recovery-latch'), at: 100,
        reservationId, outcome: 'completed', actualUsd: 31,
      }, host.id), hasCode('budget-hard-stop'))
      assert.equal(runtime.budget.hardStopped, true)

      if (mode === 'replay') await runtime.replayBudget()
      else await runtime.restoreBudget(stale)

      assert.equal(runtime.budget.hardStopped, true)
      assert.equal(await runtime.budget.reserve('["mission-recovery-latch","after-recovery"]', 0), false)
    })
  }
})

test('high-level budget helpers reuse detached uncertain commands across clock advance', async (t) => {
  let now = 100
  const { runtime, grant, createMission } = await fixture(t, path => new DetachedCommittedUnknownJournal(path), () => now)
  await createMission()
  await grant('budget.reserve', 'mission-1')
  const journal = runtime.journal as DetachedCommittedUnknownJournal
  const reserveRequest = {
    id: commandId('reserve-high-level-retry'), missionId: missionId('mission-1'), provider: 'script', model: 'deterministic',
    estimate: { inputTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: 0, maxOutputTokens: 100_000 },
  }
  journal.armCommit()
  await assert.rejects(runtime.reserveEstimated(reserveRequest, host.id), hasCode('committed-unknown'))
  now = 101
  const reserved = await runtime.reserveEstimated(reserveRequest, host.id)
  assert.equal(reserved.estimateUsd, 0.3)
  assert.equal(runtime.budget.snapshot(missionId('mission-1')).reserved, 0.3)

  await grant('budget.settle', reserved.reservationId)
  const settleRequest = {
    id: commandId('settle-high-level-retry'), reservationId: reserved.reservationId,
    outcome: 'completed' as const, actualUsd: 0.1, usage: { amount: 0.1 },
  }
  journal.armCommit()
  await assert.rejects(runtime.settleReservation(settleRequest, host.id), hasCode('committed-unknown'))
  now = 102
  const settled = await runtime.settleReservation(settleRequest, host.id)
  assert.equal(settled.commandId, settleRequest.id)
  assert.equal(runtime.budget.snapshot(missionId('mission-1')).settled, 0.1)
})

test('high-level budget exact retries survive a normal runtime restart', async (t) => {
  const { scratch, runtime, grant, createMission } = await fixture(t)
  await createMission()
  await grant('budget.reserve', 'mission-1')
  const request = {
    id: commandId('reserve-restart-retry'), missionId: missionId('mission-1'), provider: 'script', model: 'deterministic',
    estimate: { inputTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: 0, maxOutputTokens: 100_000 },
  }
  const first = await runtime.reserveEstimated(request, host.id)
  const changedPriceBook = new StaticPriceBook([{
    provider: 'script', model: 'deterministic',
    inputUsdPerMillionTokens: 2,
    outputUsdPerMillionTokens: 4,
    cacheReadUsdPerMillionTokens: 0,
    cacheWriteUsdPerMillionTokens: 0,
  }])
  const recovered = new VafRuntime(
    new FileJournal(join(scratch, 'journal.jsonl')),
    new FileArtifactStore(join(scratch, 'artifacts')),
    { now: () => 101, priceBook: changedPriceBook, budgetSerialized: runtime.serializeBudget() },
  )
  const retried = await recovered.reserveEstimated(request, host.id)
  assert.deepEqual(retried.event, first.event)
  assert.equal(retried.estimateUsd, 0.3)
  assert.equal(recovered.budget.snapshot(missionId('mission-1')).reserved, 0.3)
  await assert.rejects(recovered.reserveEstimated({
    ...request,
    estimate: { ...request.estimate, inputTokens: 200_000 },
  }, host.id), hasCode('idempotency-conflict'))
})

test('settle exact retry survives price changes while changed usage conflicts after recovery', async (t) => {
  const { scratch, runtime, grant, createMission } = await fixture(t)
  await createMission()
  await grant('budget.reserve', 'mission-1')
  const reserved = await runtime.reserveEstimated({
    id: commandId('reserve-settle-restart'), missionId: missionId('mission-1'), provider: 'script', model: 'deterministic',
    estimate: { inputTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: 0, maxOutputTokens: 100_000 },
  }, host.id)
  await grant('budget.settle', reserved.reservationId)
  const request = {
    id: commandId('settle-restart-retry'), reservationId: reserved.reservationId,
    outcome: 'completed' as const, provider: 'script', model: 'deterministic',
    usage: { inputTokens: 100_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
  }
  const first = await runtime.settleReservation(request, host.id)
  assert.equal(runtime.budget.snapshot(missionId('mission-1')).settled, 0.1)

  const changedPriceBook = new StaticPriceBook([{
    provider: 'script', model: 'deterministic',
    inputUsdPerMillionTokens: 2,
    outputUsdPerMillionTokens: 4,
    cacheReadUsdPerMillionTokens: 0,
    cacheWriteUsdPerMillionTokens: 0,
  }])
  const recovered = new VafRuntime(
    new FileJournal(join(scratch, 'journal.jsonl')),
    new FileArtifactStore(join(scratch, 'artifacts')),
    { now: () => 101, priceBook: changedPriceBook, budgetSerialized: runtime.serializeBudget() },
  )
  assert.deepEqual(await recovered.settleReservation(request, host.id), first)
  assert.equal(recovered.budget.snapshot(missionId('mission-1')).settled, 0.1)
  await assert.rejects(recovered.settleReservation({
    ...request,
    usage: { ...request.usage, inputTokens: 200_000 },
  }, host.id), hasCode('idempotency-conflict'))
})

test('high-level exact retries reuse durable commands before repricing', async (t) => {
  const prices = new ObservingPriceBook()
  const { scratch, runtime, grant, createMission } = await fixture(t, undefined, undefined, { priceBook: prices })
  await createMission()
  await grant('budget.reserve', 'mission-1')
  const request = {
    id: commandId('reserve-durable-before-pricing'), missionId: missionId('mission-1'), provider: 'script', model: 'deterministic',
    estimate: { inputTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: 0, maxOutputTokens: 100_000 },
  }
  const reserved = await runtime.reserveEstimated(request, host.id)
  await grant('budget.settle', reserved.reservationId)
  const settlement = {
    id: commandId('settle-durable-before-pricing'), reservationId: reserved.reservationId,
    outcome: 'completed' as const, provider: 'script', model: 'deterministic',
    usage: { inputTokens: 100_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
  }
  const settled = await runtime.settleReservation(settlement, host.id)
  const recovered = new VafRuntime(
    new FileJournal(join(scratch, 'journal.jsonl')),
    new FileArtifactStore(join(scratch, 'artifacts')),
    { now: () => 101, priceBook: prices, budgetSerialized: runtime.serializeBudget() },
  )

  prices.reject = true
  prices.calls = 0
  assert.deepEqual(await recovered.reserveEstimated(request, host.id), reserved)
  assert.deepEqual(await recovered.settleReservation(settlement, host.id), settled)
  assert.equal(prices.calls, 0)
})

test('changed high-level request identities conflict before repricing without replacing committed identity', async (t) => {
  const prices = new ObservingPriceBook()
  const { scratch, runtime, grant, createMission } = await fixture(t, undefined, undefined, { priceBook: prices })
  await createMission()
  await grant('budget.reserve', 'mission-1')
  const request = {
    id: commandId('reserve-changed-identity'), missionId: missionId('mission-1'), provider: 'script', model: 'deterministic',
    estimate: { inputTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: 0, maxOutputTokens: 100_000 },
  }
  const reserved = await runtime.reserveEstimated(request, host.id)
  await grant('budget.settle', reserved.reservationId)
  const settlement = {
    id: commandId('settle-changed-identity'), reservationId: reserved.reservationId,
    outcome: 'completed' as const, provider: 'script', model: 'deterministic',
    usage: { inputTokens: 100_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
  }
  const settled = await runtime.settleReservation(settlement, host.id)
  const recovered = new VafRuntime(
    new FileJournal(join(scratch, 'journal.jsonl')),
    new FileArtifactStore(join(scratch, 'artifacts')),
    { now: () => 101, priceBook: prices, budgetSerialized: runtime.serializeBudget() },
  )

  prices.reject = true
  prices.calls = 0
  for (const changed of [
    { ...request, provider: 'other' },
    { ...request, model: 'other' },
    { ...request, estimate: { ...request.estimate, inputTokens: 200_000 } },
  ]) {
    await assert.rejects(recovered.reserveEstimated(changed, host.id), hasCode('idempotency-conflict'))
  }
  for (const changed of [
    { ...settlement, provider: 'other' },
    { ...settlement, model: 'other' },
    { ...settlement, usage: { ...settlement.usage, inputTokens: 200_000 } },
  ]) {
    await assert.rejects(recovered.settleReservation(changed, host.id), hasCode('idempotency-conflict'))
  }
  assert.equal(prices.calls, 0)
  assert.deepEqual(await recovered.reserveEstimated(request, host.id), reserved)
  assert.deepEqual(await recovered.settleReservation(settlement, host.id), settled)
  assert.equal(prices.calls, 0)
})

test('changed high-level requests remain policy-gated before identity conflicts', async (t) => {
  const { runtime, grant, createMission } = await fixture(t)
  await createMission()
  const reserveCapability = await grant('budget.reserve', 'mission-1')
  const request = {
    id: commandId('reserve-policy-before-conflict'), missionId: missionId('mission-1'), provider: 'script', model: 'deterministic',
    estimate: { inputTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: 0, maxOutputTokens: 100_000 },
  }
  const reserved = await runtime.reserveEstimated(request, host.id)
  const settleCapability = await grant('budget.settle', reserved.reservationId)
  const settlement = {
    id: commandId('settle-policy-before-conflict'), reservationId: reserved.reservationId,
    outcome: 'completed' as const, provider: 'script', model: 'deterministic',
    usage: { inputTokens: 100_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
  }
  const settled = await runtime.settleReservation(settlement, host.id)
  await runtime.commit({ type: 'capability.revoke', id: commandId('revoke-reserve-conflict'), at: 100, capabilityId: reserveCapability, epoch: 0 }, host.id)
  await runtime.commit({ type: 'capability.revoke', id: commandId('revoke-settle-conflict'), at: 100, capabilityId: settleCapability, epoch: 0 }, host.id)
  const before = runtime.events()

  await assert.rejects(runtime.reserveEstimated({ ...request, provider: 'other' }, host.id), hasCode('capability-revoked'))
  await assert.rejects(runtime.settleReservation({
    ...settlement, usage: { ...settlement.usage, inputTokens: 200_000 },
  }, host.id), hasCode('capability-revoked'))
  assert.deepEqual(runtime.events(), before)
  assert.deepEqual(await runtime.reserveEstimated(request, host.id), reserved)
  assert.deepEqual(await runtime.settleReservation(settlement, host.id), settled)
  assert.deepEqual(runtime.events(), before)
})

test('journal-only high-level retries fail closed without durable request identity', async (t) => {
  const prices = new ObservingPriceBook()
  const { scratch, runtime, grant, createMission } = await fixture(t, undefined, undefined, { priceBook: prices })
  await createMission()
  await grant('budget.reserve', 'mission-1')
  const request = {
    id: commandId('reserve-journal-only'), missionId: missionId('mission-1'), provider: 'script', model: 'deterministic',
    estimate: { inputTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: 0, maxOutputTokens: 100_000 },
  }
  await runtime.reserveEstimated(request, host.id)
  const reserved = runtime.snapshot().budget['reservation-' + runtime.events().at(-1)!.id]
  assert.ok(reserved)
  await grant('budget.settle', reserved.id)
  const settlement = {
    id: commandId('settle-journal-only'), reservationId: reserved.id,
    outcome: 'completed' as const, provider: 'script', model: 'deterministic',
    usage: { inputTokens: 100_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
  }
  await runtime.settleReservation(settlement, host.id)

  prices.reject = true
  prices.calls = 0
  for (const recovered of [
    new VafRuntime(new FileJournal(join(scratch, 'journal.jsonl')), new FileArtifactStore(join(scratch, 'artifacts')), { now: () => 101, priceBook: prices }),
    new VafRuntime(new FileJournal(join(scratch, 'journal.jsonl')), new FileArtifactStore(join(scratch, 'artifacts')), { now: () => 102 }),
    new VafRuntime(new FileJournal(join(scratch, 'journal.jsonl')), new FileArtifactStore(join(scratch, 'artifacts')), { now: () => 103, priceBook: new StaticPriceBook([{
      provider: 'script', model: 'deterministic',
      inputUsdPerMillionTokens: 2, outputUsdPerMillionTokens: 4,
      cacheReadUsdPerMillionTokens: 0, cacheWriteUsdPerMillionTokens: 0,
    }]) }),
  ]) {
    await assert.rejects(recovered.reserveEstimated(request, host.id), hasCode('idempotency-conflict'))
    await assert.rejects(recovered.settleReservation(settlement, host.id), hasCode('idempotency-conflict'))
  }
  assert.equal(prices.calls, 0)
})

test('rejected high-level requests do not become durable retry identities', async (t) => {
  let now = 100
  const { runtime, grant, createMission } = await fixture(t, undefined, () => now)
  await createMission()
  const request = {
    id: commandId('reserve-rejected-identity'), missionId: missionId('mission-1'), provider: 'script', model: 'deterministic',
    estimate: { inputTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: 0, maxOutputTokens: 100_000 },
  }
  await assert.rejects(runtime.reserveEstimated(request, host.id), hasCode('capability-missing'))
  assert.equal(JSON.parse(runtime.serializeBudget()).estimatedRequests, undefined)

  await grant('budget.reserve', 'mission-1')
  now = 101
  const reserved = await runtime.reserveEstimated(request, host.id)
  assert.equal(reserved.event.at, 101)
})

test('rejected high-level settlement does not persist identity during hard-stop rollback', async (t) => {
  let persisted: { serialized: string; hardStopped: boolean } | undefined
  const { runtime, grant, createMission } = await fixture(t, undefined, () => 100, {
    persistBudget: async snapshot => { persisted = snapshot },
  })
  await createMission()
  await grant('budget.reserve', 'mission-1')
  const reserved = await runtime.reserveEstimated({
    id: commandId('reserve-rejected-settle-persistence'), missionId: missionId('mission-1'), provider: 'script', model: 'deterministic',
    estimate: { inputTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: 0, maxOutputTokens: 100_000 },
  }, host.id)
  await grant('budget.settle', reserved.reservationId)

  await assert.rejects(runtime.settleReservation({
    id: commandId('settle-rejected-persistence'), reservationId: reserved.reservationId, outcome: 'completed', actualUsd: 31,
  }, host.id), hasCode('budget-hard-stop'))
  assert.equal(runtime.budget.hardStopped, true)
  assert.ok(persisted)
  assert.equal(persisted.hardStopped, true)
  const persistedRequests = JSON.parse(persisted.serialized).estimatedRequests as { command: { id: string } }[]
  const currentRequests = JSON.parse(runtime.serializeBudget()).estimatedRequests as { command: { id: string } }[]
  assert.equal(persistedRequests.some(item => item.command.id === 'settle-rejected-persistence'), false)
  assert.equal(currentRequests.some(item => item.command.id === 'settle-rejected-persistence'), false)
  assert.equal(persistedRequests.some(item => item.command.id === 'reserve-rejected-settle-persistence'), true)
})

test('hardStopped recovery input is ORed into an injected budget store', async (t) => {
  const { journal, artifacts } = await fixture(t)
  const injected = new BudgetStore()
  const runtime = new VafRuntime(journal, artifacts, { budget: injected, hardStopped: true })
  assert.equal(runtime.budget, injected)
  assert.equal(injected.hardStopped, true)
  assert.equal(await injected.reserve('["mission-1","blocked"]', 1), false)
})

test('hard-stop rollback preserves non-journal authoritative occupancy', async (t) => {
  const { runtime, grant, createMission } = await fixture(t)
  await createMission('mission-nonjournal-rollback', 30, 'contract-nonjournal-rollback')
  await grant('budget.reserve', 'mission-nonjournal-rollback')
  const reserved = await runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-nonjournal-rollback'), at: 100,
    missionId: missionId('mission-nonjournal-rollback'), amount: 0.5,
  }, host.id)
  const external = BudgetStore.hydrate(runtime.serializeBudget())
  assert.equal(await external.reserve('["mission-nonjournal-rollback","external"]', 29), true)
  await runtime.restoreBudget(external.serialize())
  await grant('budget.settle', 'reservation-' + reserved.id)
  await assert.rejects(runtime.commit({
    type: 'budget.settle', id: commandId('settle-nonjournal-rollback'), at: 100,
    reservationId: 'reservation-' + reserved.id, outcome: 'completed', actualUsd: 31,
  }, host.id), hasCode('budget-hard-stop'))
  assert.equal(runtime.budget.hardStopped, true)
  assert.equal(runtime.budget.snapshot(missionId('mission-nonjournal-rollback')).reserved, 29.5)
})

test('listener committed-unknown outcomes block stale budget restore', async (t) => {
  const { runtime, grant, createMission } = await fixture(t)
  await createMission()
  await grant('budget.reserve', 'mission-1')
  const stale = runtime.serializeBudget()
  const unsubscribe = runtime.onCommit(() => { throw new Error('injected listener failure') })
  t.after(unsubscribe)
  await assert.rejects(runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-listener-unknown'), at: 100,
    missionId: missionId('mission-1'), amount: 0.6,
  }, host.id), hasCode('committed-unknown'))
  await assert.rejects(runtime.restoreBudget(stale), hasCode('committed-unknown'))
  assert.equal(runtime.budget.snapshot(missionId('mission-1')).reserved, 0.6)
})

test('prequeued stale budget restore cannot erase occupancy before listener failure is known', async (t) => {
  const { runtime, journal, grant } = await listenerFixture(t)
  const mission = listenerMissionCommand('listener-restore-race')
  await grant('mission.create', mission.missionId)
  await runtime.commit(mission, host.id)
  await grant('budget.reserve', mission.missionId)
  const stale = runtime.serializeBudget()
  const reserve: Extract<VafCommand, { type: 'budget.reserve' }> = {
    type: 'budget.reserve', id: commandId('reserve-listener-restore-race'), at: 100,
    missionId: mission.missionId, amount: 0.6,
  }
  let restorePromise!: Promise<void>
  journal.afterAppend = (command) => {
    if (command.id === reserve.id) restorePromise = runtime.restoreBudget(stale)
  }
  const unsubscribe = runtime.onCommit(async (event) => {
    if (event.commandId !== reserve.id) return
    await restorePromise
    throw new Error('injected listener failure after stale restore attempt')
  })
  t.after(unsubscribe)

  await assert.rejects(runtime.commit(reserve, host.id), hasCode('committed-unknown'))
  assert.equal(runtime.budget.snapshot(mission.missionId).reserved, 0.6, 'stale restore must not erase committed occupancy')
  unsubscribe()
  assert.deepEqual(await runtime.commit(reserve, host.id), journal.lookup(reserve.id))
  assert.equal(runtime.budget.snapshot(mission.missionId).reserved, 0.6, 'exact retry must preserve committed occupancy')
})

test('listener unknown recovery can restore the current non-journal ledger', async (t) => {
  const { runtime, grant, createMission } = await fixture(t)
  await createMission('mission-listener-external', 30, 'contract-listener-external')
  const external = BudgetStore.hydrate(runtime.serializeBudget())
  assert.equal(await external.reserve('["mission-listener-external","external"]', 29), true)
  await runtime.restoreBudget(external.serialize())
  await grant('mission.pause', 'mission-listener-external')
  const unsubscribe = runtime.onCommit(() => { throw new Error('injected listener failure') })
  t.after(unsubscribe)
  await assert.rejects(runtime.commit({
    type: 'mission.pause', id: commandId('pause-listener-external'), at: 100,
    missionId: missionId('mission-listener-external'),
  }, host.id), hasCode('committed-unknown'))

  await runtime.restoreBudget(runtime.serializeBudget())
  assert.equal(runtime.budget.hardStopped, false)
  assert.equal(runtime.budget.snapshot(missionId('mission-listener-external')).reserved, 29)
})

test('restoreBudget rejects stale snapshots after visible committed-unknown outcomes', async (t) => {
  const { runtime, grant, createMission } = await fixture(t, path => new CommittedUnknownJournal(path))
  await createMission()
  await grant('budget.reserve', 'mission-1')
  const stale = runtime.serializeBudget()
  const journal = runtime.journal as CommittedUnknownJournal
  journal.armCommit()
  await assert.rejects(runtime.commit({
    type: 'budget.reserve', id: commandId('reserve-visible-unknown'), at: 100,
    missionId: missionId('mission-1'), amount: 0.6,
  }, host.id), hasCode('committed-unknown'))
  assert.notEqual(runtime.journal.lookup(commandId('reserve-visible-unknown')), undefined)
  await assert.rejects(runtime.restoreBudget(stale), hasCode('committed-unknown'))
  assert.equal(runtime.budget.snapshot(missionId('mission-1')).reserved, 0.6)
})

test('hardStopped recovery input is ORed into a hydrated ledger', async (t) => {
  const { runtime, journal, artifacts } = await fixture(t)
  const recovered = new VafRuntime(journal, artifacts, {
    now: () => 100,
    priceBook,
    budgetSerialized: runtime.serializeBudget(),
    hardStopped: true,
  })

  assert.equal(recovered.budget.hardStopped, true)
  assert.equal(await recovered.budget.reserve('["mission-1","blocked"]', 1), false)
})

test('TerminalizePort appends contract.fail through the same broker', async (t) => {
  const { runtime, grant, createMission } = await fixture(t)
  await createMission()
  await grant('contract.fail', 'contract-1')
  await runtime.failContract({
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), reason: 'retry-exhausted', at: 100,
  }, host.id)
  assert.equal(runtime.events().at(-1)?.type, 'contract.fail')
  assert.equal(runtime.snapshot().contracts['contract-1']?.status, 'rejected')
  assert.equal(runtime.snapshot().missions['mission-1']?.status, 'failed')
})

test('failContract captures terminalization identity before dequeue', async (t) => {
  const { runtime, journal, grant, createMission } = await fixture(t)
  await createMission()
  await grant('contract.fail', 'contract-1')
  const append = journal.append.bind(journal)
  let captured: VafCommand | undefined
  journal.append = async (command, actor) => {
    captured = structuredClone(command)
    return append(command, actor)
  }
  const request = {
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), reason: 'retry-exhausted' as const, at: 100,
  }
  const failing = runtime.failContract(request, host.id)
  request.contractId = contractId('mutated-contract')
  await failing
  assert.ok(captured?.type === 'contract.fail')
  assert.equal(captured.contractId, 'contract-1')
  assert.equal(captured.id, commandId('vaf:terminalize:mission-1:contract-1:100'))
})

test('artifact bytes and journal recover in a fresh runtime', async (t) => {
  const { scratch, runtime, grant, createMission } = await fixture(t)
  await createMission()
  const bytes = new TextEncoder().encode('durable VAF evidence')
  const hash = hashArtifactBytes(bytes)
  await runtime.commit({
    type: 'capability.issue', id: commandId('exact-publish'), at: 100,
    capability: {
      id: 'exact-publish', issuer: host.id, principal: host.id, action: 'artifact.publish', resource: hash,
      labels: { confidentiality: 0, integrity: 100 }, expiresAt: 10_000, epoch: 0, caveats: [],
    },
  }, host.id)
  await runtime.commit({
    type: 'capability.issue', id: commandId('exact-read'), at: 100,
    capability: {
      id: 'exact-read', issuer: host.id, principal: host.id, action: 'artifact.read', resource: hash,
      labels: { confidentiality: 0, integrity: 100 }, expiresAt: 10_000, epoch: 0, caveats: [],
    },
  }, host.id)
  await runtime.publishArtifact({
    type: 'artifact.publish', id: commandId('publish-durable'), at: 100,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: hash,
    labels: { confidentiality: 0, integrity: 0 },
  }, host.id, bytes)

  const recoveredJournal = new FileJournal(join(scratch, 'journal.jsonl'))
  const recoveredArtifacts = new FileArtifactStore(join(scratch, 'artifacts'))
  const recovered = new VafRuntime(recoveredJournal, recoveredArtifacts, { now: () => 100, priceBook })
  const read = await recovered.readArtifact({
    type: 'artifact.read', id: commandId('read-recovered'), at: 100,
    missionId: missionId('mission-1'), artifactHash: hash,
  }, host.id)
  assert.deepEqual(read.root.bytes, bytes)
  assert.equal(recovered.snapshot().artifacts[hash]?.producer, host.id)
})

test('hard stop recovery requires hydrated or replayed budget state', async (t) => {
  const { runtime, journal, artifacts, grant } = await fixture(t)
  await grant('budget.reserve', 'mission-1')
  const full = new BudgetStore()
  assert.equal(await full.reserve('["mission-1","full"]', 30), true)
  const serialized = full.serialize()
  const recovered = new VafRuntime(journal, artifacts, { now: () => 100, priceBook, budgetSerialized: serialized })
  const before = recovered.snapshot()
  await assert.rejects(recovered.commit({
    type: 'budget.reserve', id: commandId('after-hard-stop'), at: 100, missionId: missionId('mission-1'), amount: 0.01,
  }, host.id), hasCode('budget-hard-stop'))
  assert.deepEqual(recovered.snapshot(), before)
  assert.equal(runtime.budget.hardStopped, false)
})


test('authorized search returns only mission-scoped provenance-safe hits', async (t) => {
  const { runtime, grant, createMission } = await fixture(t)
  await createMission('mission-1', 1, 'contract-1')
  await createMission('mission-2', 1, 'contract-2')
  const publish = async (
    id: string,
    text: string,
    options: { missionId?: string; contractId?: string; inputs?: readonly ArtifactHash[] } = {},
  ) => {
    const bytes = new TextEncoder().encode(text)
    const hash = hashArtifactBytes(bytes)
    await grant('artifact.publish', hash)
    const inputCapabilities: string[] = []
    for (const input of options.inputs ?? []) inputCapabilities.push(await grant('artifact.read', input))
    await runtime.publishArtifact({
      type: 'artifact.publish', id: commandId('publish-' + id), at: 100,
      missionId: missionId(options.missionId ?? 'mission-1'),
      contractId: contractId(options.contractId ?? 'contract-1'),
      artifactHash: hash,
      labels: { confidentiality: 0, integrity: 0 },
      ...(options.inputs === undefined ? {} : { inputs: options.inputs }),
    }, host.id, bytes)
    return { bytes, hash, inputCapabilities }
  }

  const base = await publish('base', 'needle base')
  const derivative = await publish('derivative', 'needle needle', { inputs: [base.hash] })
  const secret = await publish('secret', 'needle secret')
  const unsafe = await publish('unsafe', 'needle '.repeat(8), { inputs: [secret.hash] })
  const foreign = await publish('foreign', 'needle '.repeat(4), { missionId: 'mission-2', contractId: 'contract-2' })
  for (const capabilityId of unsafe.inputCapabilities) {
    await runtime.commit({ type: 'capability.revoke', id: commandId('revoke-' + capabilityId), at: 100, capabilityId, epoch: 0 }, host.id)
  }
  await grant('artifact.read', base.hash)
  await grant('artifact.read', derivative.hash)
  await grant('artifact.read', unsafe.hash)
  await grant('artifact.read', foreign.hash)
  await grant('artifact.search', 'mission-1')

  const artifactsBefore = runtime.snapshot().artifacts
  const provenanceBefore = runtime.snapshot().provenance
  const hits = await runtime.searchArtifacts({
    type: 'artifact.search', id: commandId('search-scoped'), at: 100,
    missionId: missionId('mission-1'), query: 'needle', limit: 2,
  }, host.id)

  assert.deepEqual(hits.map(hit => hit.artifact.hash), [derivative.hash, base.hash])
  assert.deepEqual(hits.map(hit => hit.score), [2, 1])
  assert.deepEqual(hits[0]?.closure.artifacts.map(artifact => artifact.hash), [base.hash, derivative.hash])
  assert.deepEqual(hits[0]?.closure.edges.map(edge => edge.inputArtifactHashes), [[], [base.hash]])
  assert.equal(hits.some(hit => hit.artifact.hash === unsafe.hash || hit.artifact.hash === foreign.hash), false)
  assert.deepEqual(runtime.snapshot().artifacts, artifactsBefore)
  assert.deepEqual(runtime.snapshot().provenance, provenanceBefore)
})

test('denied and invalid searches leave journal, budget, and artifact state unchanged', async (t) => {
  const { runtime, journal, artifacts, grant, createMission } = await fixture(t)
  await createMission()
  const bytes = new TextEncoder().encode('needle evidence')
  const hash = hashArtifactBytes(bytes)
  await grant('artifact.publish', hash)
  await runtime.publishArtifact({
    type: 'artifact.publish', id: commandId('publish-search-denial'), at: 100,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: hash,
    labels: { confidentiality: 0, integrity: 0 },
  }, host.id, bytes)
  const command: Extract<VafCommand, { type: 'artifact.search' }> = {
    type: 'artifact.search', id: commandId('denied-search'), at: 100,
    missionId: missionId('mission-1'), query: 'needle',
  }

  const deniedSnapshot = runtime.snapshot()
  const deniedEvents = runtime.events()
  const deniedBudget = runtime.serializeBudget()
  await assert.rejects(runtime.searchArtifacts(command, actor.id), hasCode('capability-missing'))
  assert.deepEqual(runtime.snapshot(), deniedSnapshot)
  assert.deepEqual(runtime.events(), deniedEvents)
  assert.equal(runtime.serializeBudget(), deniedBudget)
  assert.deepEqual(await artifacts.get(hash), bytes)
  await assert.rejects(
    runtime.searchArtifacts({ ...command, id: commandId('denied-empty-search'), query: '   ' }, actor.id),
    hasCode('capability-missing'),
  )
  assert.deepEqual(runtime.snapshot(), deniedSnapshot)
  assert.deepEqual(runtime.events(), deniedEvents)
  assert.equal(runtime.serializeBudget(), deniedBudget)

  await grant('artifact.search', 'mission-1')
  const invalidSnapshot = runtime.snapshot()
  const invalidEvents = runtime.events()
  const invalidBudget = runtime.serializeBudget()
  await assert.rejects(runtime.searchArtifacts({ ...command, id: commandId('empty-search'), query: '   ' }, host.id), hasCode('invalid-request'))
  assert.deepEqual(runtime.snapshot(), invalidSnapshot)
  assert.deepEqual(runtime.events(), invalidEvents)
  assert.equal(runtime.serializeBudget(), invalidBudget)
  assert.deepEqual(await artifacts.get(hash), bytes)
  assert.equal(journal.view().eventCount, invalidSnapshot.eventCount)
})

test('runtime outbox cursors replay the same snapshot without duplicate events', async (t) => {
  const { scratch, runtime, journal, artifacts, grant, createMission } = await fixture(t)
  await createMission()
  const bytes = new TextEncoder().encode('needle replay evidence')
  const hash = hashArtifactBytes(bytes)
  await grant('artifact.publish', hash)
  await runtime.publishArtifact({
    type: 'artifact.publish', id: commandId('publish-replay'), at: 100,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: hash,
    labels: { confidentiality: 0, integrity: 0 },
  }, host.id, bytes)

  const cursor = runtime.events().length
  await grant('artifact.read', hash)
  await runtime.readArtifact({
    type: 'artifact.read', id: commandId('read-replay'), at: 100,
    missionId: missionId('mission-1'), artifactHash: hash,
  }, host.id)
  const expected = runtime.snapshot()
  const events = runtime.events()
  const outbox = runtime.outboxSince(cursor)
  assert.deepEqual(outbox.map(entry => entry.cursor), [cursor, cursor + 1])
  assert.deepEqual(outbox.map(entry => entry.commandId), events.slice(cursor).map(event => event.commandId))
  assert.deepEqual(runtime.outbox(), journal.outbox())

  const eventsById = new Map(events.map(event => [event.id, event]))
  const replayed = new InMemoryJournal([
    ...events.slice(0, cursor),
    ...outbox.map(entry => eventsById.get(entry.eventId)!),
  ])
  assert.deepEqual(replayed.snapshot(), expected)
  assert.equal(replayed.events().length, events.length)
  assert.equal(new Set(replayed.events().map(event => event.commandId)).size, events.length)
  assert.deepEqual(runtime.outboxSince(cursor), outbox)
  assert.deepEqual(runtime.outboxSince(cursor + outbox.length), [])

  const recovered = new VafRuntime(
    new FileJournal(join(scratch, 'journal.jsonl')),
    new FileArtifactStore(join(scratch, 'artifacts')),
    { now: () => 100, priceBook },
  )
  assert.deepEqual(recovered.snapshot(), expected)
})



test('search evidence failure is rejected before journal persistence', async (t) => {
  const { runtime, artifacts, grant, createMission } = await fixture(t)
  await createMission()
  const bytes = new TextEncoder().encode('needle missing bytes')
  const hash = hashArtifactBytes(bytes)
  await grant('artifact.publish', hash)
  await runtime.publishArtifact({
    type: 'artifact.publish', id: commandId('publish-search-missing'), at: 100,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: hash,
    labels: { confidentiality: 0, integrity: 0 },
  }, host.id, bytes)
  await grant('artifact.read', hash)
  await grant('artifact.search', 'mission-1')
  await artifacts.gc(new Set())
  const before = runtime.snapshot()
  const eventsBefore = runtime.events()
  const budgetBefore = runtime.serializeBudget()

  await assert.rejects(runtime.searchArtifacts({
    type: 'artifact.search', id: commandId('search-missing'), at: 100,
    missionId: missionId('mission-1'), query: 'needle',
  }, host.id), hasCode('artifact-missing'))
  assert.deepEqual(runtime.snapshot(), before)
  assert.deepEqual(runtime.events(), eventsBefore)
  assert.equal(runtime.serializeBudget(), budgetBefore)
  assert.equal(await artifacts.get(hash), undefined)
})

test('search keeps the admitted scope when the caller mutates its command', async (t) => {
  const { runtime, grant, createMission } = await fixture(t)
  await createMission('mission-1', 1, 'contract-1')
  await createMission('mission-2', 1, 'contract-2')
  const bytes = new TextEncoder().encode('needle foreign scope')
  const hash = hashArtifactBytes(bytes)
  await grant('artifact.publish', hash)
  await runtime.publishArtifact({
    type: 'artifact.publish', id: commandId('publish-search-mutation'), at: 100,
    missionId: missionId('mission-2'), contractId: contractId('contract-2'), artifactHash: hash,
    labels: { confidentiality: 0, integrity: 0 },
  }, host.id, bytes)
  await grant('artifact.read', hash)
  await grant('artifact.search', 'mission-1')
  await grant('artifact.search', 'mission-2')
  const command = {
    type: 'artifact.search' as const,
    id: commandId('search-mutation'),
    at: 100,
    missionId: missionId('mission-1'),
    query: 'needle',
  }
  const unsubscribe = runtime.onCommit((event) => {
    if (event.type === 'artifact.search') command.missionId = missionId('mission-2')
  })

  const hits = await runtime.searchArtifacts(command, host.id)
  unsubscribe()
  const event = runtime.events().at(-1)
  assert.equal(event?.type, 'artifact.search')
  if (event?.type !== 'artifact.search') assert.fail('Expected the search event')
  assert.equal(event.payload.type, 'artifact.search')
  if (event.payload.type !== 'artifact.search') assert.fail('Expected the search payload')
  assert.equal(event.payload.missionId, 'mission-1')
  assert.deepEqual(hits, [])
})

test('artifact and journal failures leave orphan bytes without visible evidence state', async (t) => {
  for (const failure of ['artifact', 'journal'] as const) {
    await t.test(failure, async (t) => {
      const journalFactory = failure === 'journal' ? (path: string) => new PostWriteFailingJournal(path) : undefined
      const { scratch, runtime, journal, artifacts, grant, createMission } = await fixture(t, journalFactory)
      await createMission()
      const bytes = new TextEncoder().encode('orphan ' + failure)
      const hash = hashArtifactBytes(bytes)
      await grant('artifact.publish', hash)
      const before = runtime.snapshot()
      const eventsBefore = runtime.events()
      const budgetBefore = runtime.serializeBudget()
      if (failure === 'artifact') {
        const put = artifacts.put.bind(artifacts)
        artifacts.put = async (artifactHash, content, meta) => {
          await put(artifactHash, content, meta)
          throw new Error('injected artifact failure')
        }
      } else if (journal instanceof PostWriteFailingJournal) {
        journal.armFailure()
      } else {
        assert.fail('Expected the post-write failing journal')
      }

      await assert.rejects(runtime.publishArtifact({
        type: 'artifact.publish', id: commandId('publish-failure-' + failure), at: 100,
        missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: hash,
        labels: { confidentiality: 0, integrity: 0 },
      }, host.id, bytes), new RegExp('injected ' + failure + ' failure'))
      assert.deepEqual(await artifacts.get(hash), bytes)
      assert.deepEqual(runtime.snapshot(), before)
      assert.deepEqual(runtime.events(), eventsBefore)
      assert.equal(runtime.serializeBudget(), budgetBefore)
      assert.equal(runtime.view().artifacts[hash], undefined)
      assert.equal(runtime.view().provenance[hash], undefined)

      const recovered = new VafRuntime(
        new FileJournal(join(scratch, 'journal.jsonl')),
        new FileArtifactStore(join(scratch, 'artifacts')),
        { now: () => 100, priceBook },
      )
      assert.deepEqual(recovered.snapshot(), before)
      assert.equal(recovered.view().artifacts[hash], undefined)
      assert.equal(recovered.view().provenance[hash], undefined)

    })
  }
})

test('exact committed retries bypass revocation while new and conflicting commands remain policy-gated', async (t) => {
  const { runtime, grant, createMission } = await fixture(t)
  await createMission()
  const capabilityId = await grant('mission.pause', 'mission-1')
  const command: Extract<VafCommand, { type: 'mission.pause' }> = {
    type: 'mission.pause', id: commandId('pause-replay'), at: 100, missionId: missionId('mission-1'),
  }
  const first = await runtime.commit(command, host.id)
  await runtime.commit({ type: 'capability.revoke', id: commandId('revoke-pause-replay'), at: 100, capabilityId, epoch: 0 }, host.id)
  const eventsBefore = runtime.events()

  assert.deepEqual(await runtime.commit(command, host.id), first)
  assert.deepEqual(runtime.events(), eventsBefore)
  await assert.rejects(runtime.commit({ ...command, at: 101 }, host.id), hasCode('capability-revoked'))
  await assert.rejects(runtime.commit({ ...command, id: commandId('pause-new-after-revoke') }, host.id), hasCode('capability-revoked'))
  await assert.rejects(runtime.commit(command, actor.id), hasCode('capability-missing'))
  assert.deepEqual(runtime.events(), eventsBefore)
})

test('exact committed retries bypass capability expiry without admitting new work', async (t) => {
  let now = 100
  const { runtime, grant, createMission } = await fixture(t, undefined, () => now)
  await createMission()
  await grant('mission.pause', 'mission-1')
  const command: Extract<VafCommand, { type: 'mission.pause' }> = {
    type: 'mission.pause', id: commandId('pause-expired-replay'), at: 100, missionId: missionId('mission-1'),
  }
  const first = await runtime.commit(command, host.id)
  now = 10_001
  const eventsBefore = runtime.events()

  assert.deepEqual(await runtime.commit(command, host.id), first)
  assert.deepEqual(runtime.events(), eventsBefore)
  await assert.rejects(runtime.commit({ ...command, id: commandId('pause-new-after-expiry') }, host.id), hasCode('capability-expired'))
  await assert.rejects(runtime.commit({ ...command, at: 101 }, host.id), hasCode('capability-expired'))
  assert.deepEqual(runtime.events(), eventsBefore)
})

test('capability.issue exact retries replay after the capability exists and is revoked', async (t) => {
  const { runtime } = await fixture(t)
  const capability: Capability = {
    id: 'self-retry-capability', issuer: host.id, principal: host.id, action: 'mission.create', resource: 'mission-1',
    labels: { confidentiality: 0, integrity: 100 }, expiresAt: 10_000, epoch: 0, caveats: [],
  }
  const command: Extract<VafCommand, { type: 'capability.issue' }> = {
    type: 'capability.issue', id: commandId('self-retry-issue'), at: 100, capability,
  }
  const first = await runtime.commit(command, host.id)
  assert.deepEqual(await runtime.commit(command, host.id), first)
  await runtime.commit({ type: 'capability.revoke', id: commandId('revoke-self-retry'), at: 100, capabilityId: capability.id, epoch: 0 }, host.id)
  const eventsBefore = runtime.events()

  assert.deepEqual(await runtime.commit(command, host.id), first)
  assert.deepEqual(runtime.events(), eventsBefore)
  await assert.rejects(runtime.commit({ ...command, at: 101 }, host.id), hasCode('invalid-transition'))
  assert.deepEqual(runtime.events(), eventsBefore)
})

test('commit listener failures become committed-unknown on first commit and replay without duplicate events', async (t) => {
  const { runtime, grant } = await fixture(t)
  await grant('mission.create', 'mission-listener')
  const command: VafCommand = {
    type: 'mission.create', id: commandId('listener-failure'), at: 100,
    missionId: missionId('mission-listener'), objective: 'listener', successCriteria: 'listener', constraints: 'none', budget: 1, deadlineAt: 1_000,
    contracts: [],
  }
  const unsubscribe = runtime.onCommit(async () => { throw new Error('injected listener failure') })
  t.after(unsubscribe)
  const before = runtime.events().length

  await assert.rejects(runtime.commit(command, host.id), hasCode('committed-unknown'))
  assert.equal(runtime.events().length, before + 1)
  const committed = runtime.journal.lookup(command.id)
  assert.notEqual(committed, undefined)
  await assert.rejects(runtime.commit(command, host.id), hasCode('committed-unknown'))
  assert.equal(runtime.events().length, before + 1)
  assert.deepEqual(runtime.journal.lookup(command.id), committed)
})

test('readArtifact exact retries replay the historical result after revocation and recovery', async (t) => {
  const { scratch, runtime, grant, createMission } = await fixture(t)
  await createMission()
  const bytes = new TextEncoder().encode('historical read evidence')
  const hash = hashArtifactBytes(bytes)
  await grant('artifact.publish', hash)
  await runtime.publishArtifact({
    type: 'artifact.publish', id: commandId('publish-historical-read'), at: 100,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: hash,
    labels: { confidentiality: 0, integrity: 0 },
  }, host.id, bytes)
  const readCapabilityId = await grant('artifact.read', hash)
  const command: Extract<VafCommand, { type: 'artifact.read' }> = {
    type: 'artifact.read', id: commandId('read-historical-replay'), at: 100,
    missionId: missionId('mission-1'), artifactHash: hash,
  }
  const first = await runtime.readArtifact(command, host.id)
  await runtime.commit({ type: 'capability.revoke', id: commandId('revoke-historical-read'), at: 100, capabilityId: readCapabilityId, epoch: 0 }, host.id)
  const eventsBefore = runtime.events()

  assert.deepEqual(await runtime.readArtifact(command, host.id), first)
  assert.deepEqual(runtime.events(), eventsBefore)
  const recovered = new VafRuntime(
    new FileJournal(join(scratch, 'journal.jsonl')),
    new FileArtifactStore(join(scratch, 'artifacts')),
    { now: () => 100, priceBook },
  )
  assert.deepEqual(await recovered.readArtifact(command, host.id), first)
  assert.deepEqual(recovered.events(), eventsBefore)
})

test('searchArtifacts exact retries replay historical hits after newer artifacts and recovery', async (t) => {
  const { scratch, runtime, grant, createMission } = await fixture(t)
  await createMission()
  const publish = async (id: string, text: string): Promise<ArtifactHash> => {
    const bytes = new TextEncoder().encode(text)
    const hash = hashArtifactBytes(bytes)
    await grant('artifact.publish', hash)
    await runtime.publishArtifact({
      type: 'artifact.publish', id: commandId('publish-' + id), at: 100,
      missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: hash,
      labels: { confidentiality: 0, integrity: 0 },
    }, host.id, bytes)
    await grant('artifact.read', hash)
    return hash
  }
  const baseHash = await publish('search-history-base', 'needle base')
  const searchCapabilityId = await grant('artifact.search', 'mission-1')
  const command: Extract<VafCommand, { type: 'artifact.search' }> = {
    type: 'artifact.search', id: commandId('search-historical-replay'), at: 100,
    missionId: missionId('mission-1'), query: 'needle', limit: 10,
  }
  const first = await runtime.searchArtifacts(command, host.id)
  assert.deepEqual(first.map(hit => hit.artifact.hash), [baseHash])
  const newerHash = await publish('search-history-newer', 'needle needle needle')
  assert.notEqual(newerHash, baseHash)
  const eventsBefore = runtime.events()

  assert.deepEqual(await runtime.searchArtifacts(command, host.id), first)
  assert.deepEqual(runtime.events(), eventsBefore)
  await runtime.commit({ type: 'capability.revoke', id: commandId('revoke-historical-search'), at: 100, capabilityId: searchCapabilityId, epoch: 0 }, host.id)
  const recovered = new VafRuntime(
    new FileJournal(join(scratch, 'journal.jsonl')),
    new FileArtifactStore(join(scratch, 'artifacts')),
    { now: () => 100, priceBook },
  )
  const recoveredEventsBefore = recovered.events()
  assert.deepEqual(await recovered.searchArtifacts(command, host.id), first)
  assert.deepEqual(recovered.events(), recoveredEventsBefore)
  await assert.rejects(recovered.searchArtifacts({ ...command, id: commandId('search-new-after-recovery') }, host.id), hasCode('capability-revoked'))
  assert.deepEqual(recovered.events(), recoveredEventsBefore)
})

test('read evidence failure is rejected before journal persistence', async (t) => {
  const { runtime, grant, createMission } = await fixture(t)
  await createMission()
  const baseBytes = new TextEncoder().encode('read closure base')
  const baseHash = hashArtifactBytes(baseBytes)
  await grant('artifact.publish', baseHash)
  await runtime.publishArtifact({
    type: 'artifact.publish', id: commandId('publish-read-closure-base'), at: 100,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: baseHash,
    labels: { confidentiality: 0, integrity: 0 },
  }, host.id, baseBytes)
  const baseReadCapabilityId = await grant('artifact.read', baseHash)
  const derivativeBytes = new TextEncoder().encode('read closure derivative')
  const derivativeHash = hashArtifactBytes(derivativeBytes)
  await grant('artifact.publish', derivativeHash)
  await runtime.publishArtifact({
    type: 'artifact.publish', id: commandId('publish-read-closure-derivative'), at: 100,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: derivativeHash,
    labels: { confidentiality: 0, integrity: 0 }, inputs: [baseHash],
  }, host.id, derivativeBytes)
  await grant('artifact.read', derivativeHash)
  await runtime.commit({ type: 'capability.revoke', id: commandId('revoke-read-closure-base'), at: 100, capabilityId: baseReadCapabilityId, epoch: 0 }, host.id)
  const eventsBefore = runtime.events()
  const budgetBefore = runtime.serializeBudget()

  await assert.rejects(runtime.readArtifact({
    type: 'artifact.read', id: commandId('read-closure-denied'), at: 100,
    missionId: missionId('mission-1'), artifactHash: derivativeHash,
  }, host.id), hasCode('capability-revoked'))
  assert.deepEqual(runtime.events(), eventsBefore)
  assert.equal(runtime.serializeBudget(), budgetBefore)
})

function listenerMissionCommand(name: string): Extract<VafCommand, { type: 'mission.create' }> {
  return {
    type: 'mission.create', id: commandId('listener-liveness-' + name), at: 100,
    missionId: missionId('mission-listener-liveness-' + name), objective: name, successCriteria: name, constraints: 'none', budget: 1, deadlineAt: 1_000, contracts: [],
  }
}

test('prequeued commits progress while an earlier listener awaits them with ordered invocation', async (t) => {
  const { runtime, journal, grant } = await listenerFixture(t)
  const outer = listenerMissionCommand('outer')
  const inner = listenerMissionCommand('inner')
  const queued = listenerMissionCommand('queued')
  await grant('mission.create', outer.missionId)
  await grant('mission.create', inner.missionId)
  await grant('mission.create', queued.missionId)

  let queuedPromise!: Promise<VafEvent>
  let notifyQueuedAppended!: () => void
  const queuedAppended = new Promise<void>((resolve) => { notifyQueuedAppended = resolve })
  journal.afterAppend = (command) => {
    if (command.id === outer.id) {
      queuedPromise = runtime.commit(queued, host.id)
      void queuedPromise.catch(() => undefined)
    }
    if (command.id === queued.id) notifyQueuedAppended()
  }

  const invocations: string[] = []
  let listenerStarted!: () => void
  const started = new Promise<void>((resolve) => { listenerStarted = resolve })
  let innerError: unknown
  const stopMirror = runtime.onCommit((event) => {
    if (event.commandId === outer.id) invocations.push('mirror:A')
    if (event.commandId === queued.id) invocations.push('mirror:B')
  })
  const stopFirst = runtime.onCommit(async (event) => {
    if (event.commandId === outer.id) {
      invocations.push('first:A:start')
      listenerStarted()
      try {
        await runtime.commit(inner, host.id)
      } catch (error) {
        innerError = error
      }
      await queuedPromise
      invocations.push('first:A:end')
      return
    }
    if (event.commandId === queued.id) {
      invocations.push('first:B:start')
      invocations.push('first:B:end')
    }
  })
  const stopSecond = runtime.onCommit((event) => {
    if (event.commandId === outer.id) invocations.push('second:A')
    if (event.commandId === queued.id) invocations.push('second:B')
  })
  t.after(stopMirror)
  t.after(stopFirst)
  t.after(stopSecond)

  const outerPromise = runtime.commit(outer, host.id)
  void outerPromise.catch(() => undefined)
  await started
  const progressed = await Promise.race([
    queuedAppended.then(() => true),
    drainMicrotasks().then(() => false),
  ])
  assert.equal(progressed, true, 'B queued during A.append must append while A listens')
  assert.ok(innerError instanceof VafError)
  assert.equal(innerError.code, 'invalid-request')
  assert.equal(journal.lookup(inner.id), undefined)

  const [outerEvent, queuedEvent] = await Promise.all([outerPromise, queuedPromise])
  assert.equal(outerEvent.commandId, outer.id)
  assert.equal(queuedEvent.commandId, queued.id)
  assert.deepEqual(invocations, [
    'mirror:A',
    'first:A:start',
    'second:A',
    'mirror:B',
    'first:B:start',
    'first:B:end',
    'second:B',
    'first:A:end',
  ])
  assert.ok(invocations.indexOf('second:A') < invocations.indexOf('mirror:B'), 'all A listeners are invoked before B delivery')
  assert.ok(invocations.indexOf('mirror:A') < invocations.indexOf('mirror:B'), 'adapter-style mirror invocation order is preserved')
  assert.deepEqual(journal.events().slice(-2).map(event => event.commandId), [outer.id, queued.id])
})

test('prequeued exclusive sections progress while an earlier listener awaits them', { timeout: 2_000 }, async (t) => {
  const { runtime, journal, grant } = await listenerFixture(t)
  const outer = listenerMissionCommand('exclusive-listener-outer')
  const inner = listenerMissionCommand('exclusive-listener-inner')
  await grant('mission.create', outer.missionId)
  await grant('mission.create', inner.missionId)
  let exclusivePromise!: Promise<VafEvent>
  let listenerStarted!: () => void
  const started = new Promise<void>(resolve => { listenerStarted = resolve })
  const unsubscribe = runtime.onCommit(async event => {
    if (event.commandId !== outer.id) return
    listenerStarted()
    await exclusivePromise
  })
  t.after(unsubscribe)

  const outerPromise = runtime.commit(outer, host.id)
  void outerPromise.catch(() => undefined)
  exclusivePromise = runtime.exclusive(() => runtime.commit(inner, host.id))
  void exclusivePromise.catch(() => undefined)
  await started
  const progressed = await Promise.race([
    exclusivePromise.then(() => true),
    drainMicrotasks().then(() => false),
  ])
  assert.equal(progressed, true, 'an exclusive queued before the delivery barrier must make progress')
  assert.ok(journal.lookup(inner.id))
  const [outerEvent, innerEvent] = await Promise.all([outerPromise, exclusivePromise])
  assert.equal(outerEvent.commandId, outer.id)
  assert.equal(innerEvent.commandId, inner.id)
})

test('nested prequeued commits progress while an earlier listener awaits them', { timeout: 2_000 }, async (t) => {
  const { runtime, journal, grant } = await listenerFixture(t)
  const outer = listenerMissionCommand('nested-commit-listener-outer')
  const inner = listenerMissionCommand('nested-commit-listener-inner')
  await grant('mission.create', outer.missionId)
  await grant('mission.create', inner.missionId)
  let innerPromise!: Promise<VafEvent>
  let listenerStarted!: () => void
  const started = new Promise<void>(resolve => { listenerStarted = resolve })
  const unsubscribe = runtime.onCommit(async event => {
    if (event.commandId !== outer.id) return
    listenerStarted()
    await innerPromise
  })
  t.after(unsubscribe)

  const section = runtime.exclusive(async () => {
    const outerPromise = runtime.commit(outer, host.id)
    innerPromise = runtime.commit(inner, host.id)
    void innerPromise.catch(() => undefined)
    return Promise.all([outerPromise, innerPromise])
  })
  void section.catch(() => undefined)
  await started
  const progressed = await Promise.race([
    innerPromise.then(() => true),
    drainMicrotasks().then(() => false),
  ])
  assert.equal(progressed, true, 'a nested commit queued before the delivery barrier must make progress')
  assert.ok(journal.lookup(inner.id))
  await section
})

test('nested prequeued exclusive sections progress while an earlier listener awaits them', { timeout: 2_000 }, async (t) => {
  const { runtime, journal, grant } = await listenerFixture(t)
  const outer = listenerMissionCommand('nested-exclusive-listener-outer')
  const inner = listenerMissionCommand('nested-exclusive-listener-inner')
  await grant('mission.create', outer.missionId)
  await grant('mission.create', inner.missionId)
  let nestedPromise!: Promise<VafEvent>
  let listenerStarted!: () => void
  const started = new Promise<void>(resolve => { listenerStarted = resolve })
  const unsubscribe = runtime.onCommit(async event => {
    if (event.commandId !== outer.id) return
    listenerStarted()
    await nestedPromise
  })
  t.after(unsubscribe)

  const section = runtime.exclusive(async () => {
    const outerPromise = runtime.commit(outer, host.id)
    nestedPromise = runtime.exclusive(() => runtime.commit(inner, host.id))
    void nestedPromise.catch(() => undefined)
    await outerPromise
  })
  void section.catch(() => undefined)
  await started
  const progressed = await Promise.race([
    nestedPromise.then(() => true),
    drainMicrotasks().then(() => false),
  ])
  assert.equal(progressed, true, 'a nested exclusive queued before the delivery barrier must make progress')
  assert.ok(journal.lookup(inner.id))
  await section
  await nestedPromise
})

test('exclusive delivery lets prequeued external work progress without releasing its authorization body', { timeout: 2_000 }, async (t) => {
  const { runtime, journal, grant } = await listenerFixture(t)
  const outer = listenerMissionCommand('exclusive-cycle-outer')
  const queued = listenerMissionCommand('exclusive-cycle-queued')
  const late = listenerMissionCommand('exclusive-cycle-late')
  await grant('mission.create', outer.missionId)
  await grant('mission.create', queued.missionId)
  await grant('mission.create', late.missionId)

  let queuedPromise!: Promise<VafEvent>
  let notifyQueuedAppended!: () => void
  const queuedAppended = new Promise<void>((resolve) => { notifyQueuedAppended = resolve })
  let queueExternal!: () => void
  const appendTriggered = new Promise<void>((resolve) => { queueExternal = resolve })
  // Register outside E's async context so B is genuinely external, not nested.
  const external = appendTriggered.then(() => {
    queuedPromise = runtime.commit(queued, host.id)
    void queuedPromise.catch(() => undefined)
    return queuedAppended
  })
  journal.afterAppend = (command) => {
    if (command.id === outer.id) queueExternal()
    if (command.id === queued.id) notifyQueuedAppended()
  }

  const invocations: string[] = []
  let listenerStarted!: () => void
  const started = new Promise<void>((resolve) => { listenerStarted = resolve })
  let releaseQueued!: () => void
  const queuedRelease = new Promise<void>((resolve) => { releaseQueued = resolve })
  t.after(() => { releaseQueued() })
  const stopMirror = runtime.onCommit((event) => {
    if (event.commandId === outer.id) invocations.push('mirror:A')
    if (event.commandId === queued.id) invocations.push('mirror:B')
    if (event.commandId === late.id) invocations.push('mirror:C')
  })
  const stopFirst = runtime.onCommit(async (event) => {
    if (event.commandId === outer.id) {
      invocations.push('first:A:start')
      listenerStarted()
      await queuedPromise
      invocations.push('first:A:end')
      return
    }
    if (event.commandId === queued.id) {
      invocations.push('first:B:start')
      await queuedRelease
      invocations.push('first:B:end')
      return
    }
    if (event.commandId === late.id) invocations.push('first:C')
  })
  const stopSecond = runtime.onCommit((event) => {
    if (event.commandId === outer.id) invocations.push('second:A')
    if (event.commandId === queued.id) invocations.push('second:B')
    if (event.commandId === late.id) invocations.push('second:C')
  })
  t.after(stopMirror)
  t.after(stopFirst)
  t.after(stopSecond)

  let sectionSettled = false
  const section = runtime.exclusive(async () => {
    const event = await runtime.exclusive(() => runtime.commit(outer, host.id))
    invocations.push('exclusive:after:A')
    return event
  })
  void section.then(() => { sectionSettled = true }, () => { sectionSettled = true })
  await started
  const progressed = await Promise.race([
    external.then(() => true),
    drainMicrotasks().then(() => false),
  ])
  assert.equal(progressed, true, 'B queued before A delivery must admit while E drains A listeners')
  assert.ok(journal.lookup(queued.id), 'prequeued B must append before E delivery completes')

  const latePromise = runtime.commit(late, host.id)
  void latePromise.catch(() => undefined)
  await drainMicrotasks()
  assert.equal(journal.lookup(late.id), undefined, 'work arriving during delivery must remain barred')
  assert.equal(invocations.includes('exclusive:after:A'), true, 'E body must finish before external B admission')
  assert.equal(sectionSettled, false, 'top-level E must still wait for A/B listener delivery')

  releaseQueued()
  const [outerEvent, queuedEvent, lateEvent] = await Promise.all([section, queuedPromise, latePromise])
  assert.deepEqual([outerEvent.commandId, queuedEvent.commandId, lateEvent.commandId], [outer.id, queued.id, late.id])
  assert.deepEqual(journal.events().slice(-3).map(event => event.commandId), [outer.id, queued.id, late.id])
  assert.ok(invocations.indexOf('second:A') < invocations.indexOf('mirror:B'), 'all A listeners are invoked before B delivery')
  assert.ok(invocations.indexOf('mirror:A') < invocations.indexOf('mirror:B'), 'adapter-style mirror invocation order is preserved')
  assert.deepEqual(invocations, [
    'mirror:A', 'first:A:start', 'second:A', 'exclusive:after:A',
    'mirror:B', 'first:B:start', 'second:B', 'first:B:end', 'first:A:end',
    'mirror:C', 'first:C', 'second:C',
  ])
})

test('exclusive delivery preserves committed-unknown and exact retry after prequeued progress', { timeout: 2_000 }, async (t) => {
  const { runtime, journal, grant } = await listenerFixture(t)
  const outer = listenerMissionCommand('exclusive-unknown-outer')
  const queued = listenerMissionCommand('exclusive-unknown-queued')
  await grant('mission.create', outer.missionId)
  await grant('mission.create', queued.missionId)

  let queuedPromise!: Promise<VafEvent>
  let notifyQueuedAppended!: () => void
  const queuedAppended = new Promise<void>((resolve) => { notifyQueuedAppended = resolve })
  let queueExternal!: () => void
  const appendTriggered = new Promise<void>((resolve) => { queueExternal = resolve })
  // Register outside E's async context so B is genuinely external, not nested.
  const external = appendTriggered.then(() => {
    queuedPromise = runtime.commit(queued, host.id)
    void queuedPromise.catch(() => undefined)
    return queuedAppended
  })
  journal.afterAppend = (command) => {
    if (command.id === outer.id) queueExternal()
    if (command.id === queued.id) notifyQueuedAppended()
  }
  let deliveries = 0
  const unsubscribe = runtime.onCommit(async (event) => {
    if (event.commandId !== outer.id) return
    deliveries += 1
    await queuedPromise
    throw new Error('injected exclusive listener failure after prequeued progress')
  })
  t.after(unsubscribe)
  const before = runtime.events().length

  const section = runtime.exclusive(() => runtime.commit(outer, host.id))
  void section.catch(() => undefined)
  const progressed = await Promise.race([
    external.then(() => true),
    drainMicrotasks().then(() => false),
  ])
  assert.equal(progressed, true, 'prequeued B must progress before A listener failure surfaces')
  await assert.rejects(section, hasCode('committed-unknown'))
  assert.equal(deliveries, 1)
  assert.equal(runtime.events().length, before + 2)
  assert.equal((await queuedPromise).commandId, queued.id)

  unsubscribe()
  const committed = journal.lookup(outer.id)
  assert.notEqual(committed, undefined)
  assert.deepEqual(await runtime.commit(outer, host.id), committed)
  assert.equal(runtime.events().length, before + 2)
  assert.equal(deliveries, 1)
})

test('nested exclusive work after delivery starts stays inside the active authorization body', { timeout: 2_000 }, async (t) => {
  const { runtime, journal, grant } = await listenerFixture(t)
  const outer = listenerMissionCommand('exclusive-nested-after-delivery-outer')
  const queued = listenerMissionCommand('exclusive-nested-after-delivery-queued')
  const nested = listenerMissionCommand('exclusive-nested-after-delivery-nested')
  await grant('mission.create', outer.missionId)
  await grant('mission.create', queued.missionId)
  await grant('mission.create', nested.missionId)

  let queuedPromise!: Promise<VafEvent>
  let notifyQueuedAppended!: () => void
  const queuedAppended = new Promise<void>((resolve) => { notifyQueuedAppended = resolve })
  let queueExternal!: () => void
  const appendTriggered = new Promise<void>((resolve) => { queueExternal = resolve })
  const external = appendTriggered.then(() => {
    queuedPromise = runtime.commit(queued, host.id)
    void queuedPromise.catch(() => undefined)
    return queuedAppended
  })
  journal.afterAppend = (command) => {
    if (command.id === outer.id) queueExternal()
    if (command.id === queued.id) notifyQueuedAppended()
  }
  const unsubscribe = runtime.onCommit(async (event) => {
    if (event.commandId === outer.id) await queuedPromise
  })
  t.after(unsubscribe)

  const section = runtime.exclusive(async () => {
    const outerEvent = await runtime.commit(outer, host.id)
    const nestedEvent = await runtime.exclusive(() => runtime.commit(nested, host.id))
    return [outerEvent, nestedEvent] as const
  })
  void section.catch(() => undefined)
  const progressed = await Promise.race([
    external.then(() => true),
    drainMicrotasks().then(() => false),
  ])
  assert.equal(progressed, true, 'nested C and prequeued B must progress without waiting on A delivery')
  const [outerEvent, nestedEvent] = await section
  assert.deepEqual([outerEvent.commandId, nestedEvent.commandId, (await queuedPromise).commandId], [outer.id, nested.id, queued.id])
  assert.deepEqual(journal.events().slice(-3).map(event => event.commandId), [outer.id, nested.id, queued.id])
})

test('exclusive sections queued during delivery wait for the barrier', { timeout: 2_000 }, async (t) => {
  const { runtime, grant } = await listenerFixture(t)
  const outer = listenerMissionCommand('exclusive-barrier-outer')
  const inner = listenerMissionCommand('exclusive-barrier-inner')
  await grant('mission.create', outer.missionId)
  await grant('mission.create', inner.missionId)
  let listenerStarted!: () => void
  const started = new Promise<void>(resolve => { listenerStarted = resolve })
  let release!: () => void
  const listenerRelease = new Promise<void>(resolve => { release = resolve })
  t.after(() => { release() })
  const unsubscribe = runtime.onCommit(async event => {
    if (event.commandId !== outer.id) return
    listenerStarted()
    await listenerRelease
  })
  t.after(unsubscribe)

  const outerPromise = runtime.commit(outer, host.id)
  void outerPromise.catch(() => undefined)
  await started
  let exclusiveRan = false
  const exclusivePromise = runtime.exclusive(async () => {
    exclusiveRan = true
    return runtime.commit(inner, host.id)
  })
  void exclusivePromise.catch(() => undefined)
  await drainMicrotasks()
  assert.equal(exclusiveRan, false, 'an exclusive arriving during delivery must remain barred')
  release()
  const [, innerEvent] = await Promise.all([outerPromise, exclusivePromise])
  assert.equal(exclusiveRan, true)
  assert.equal(innerEvent.commandId, inner.id)
})

test('listener delivery releases only admissions queued before the barrier', async (t) => {
  const { runtime, journal, grant } = await listenerFixture(t)
  const outer = listenerMissionCommand('barrier-outer')
  const queued = listenerMissionCommand('barrier-queued')
  const late = listenerMissionCommand('barrier-late')
  await grant('mission.create', outer.missionId)
  await grant('mission.create', queued.missionId)
  await grant('mission.create', late.missionId)

  let queuedPromise!: Promise<VafEvent>
  journal.afterAppend = (command) => {
    if (command.id === outer.id) {
      queuedPromise = runtime.commit(queued, host.id)
      void queuedPromise.catch(() => undefined)
    }
  }
  let listenerStarted!: () => void
  const started = new Promise<void>((resolve) => { listenerStarted = resolve })
  let release!: () => void
  const listenerRelease = new Promise<void>((resolve) => { release = resolve })
  t.after(() => { release() })
  const unsubscribe = runtime.onCommit(async (event) => {
    if (event.commandId !== outer.id) return
    listenerStarted()
    await listenerRelease
  })
  t.after(unsubscribe)

  const outerPromise = runtime.commit(outer, host.id)
  void outerPromise.catch(() => undefined)
  await started
  const latePromise = runtime.commit(late, host.id)
  void latePromise.catch(() => undefined)
  await drainMicrotasks()

  assert.notEqual(journal.lookup(queued.id), undefined, 'prequeued B must make progress')
  assert.equal(journal.lookup(late.id), undefined, 'work arriving during delivery must remain barred')
  release()
  const [outerEvent, queuedEvent, lateEvent] = await Promise.all([outerPromise, queuedPromise, latePromise])
  assert.deepEqual([outerEvent.commandId, queuedEvent.commandId, lateEvent.commandId], [outer.id, queued.id, late.id])
  assert.deepEqual(journal.events().slice(-3).map(event => event.commandId), [outer.id, queued.id, late.id])
})

test('prequeued listener progress preserves committed-unknown and exact retry', async (t) => {
  const { runtime, journal, grant } = await listenerFixture(t)
  const outer = listenerMissionCommand('unknown-outer')
  const queued = listenerMissionCommand('unknown-queued')
  await grant('mission.create', outer.missionId)
  await grant('mission.create', queued.missionId)

  let queuedPromise!: Promise<VafEvent>
  let notifyQueuedAppended!: () => void
  const queuedAppended = new Promise<void>((resolve) => { notifyQueuedAppended = resolve })
  journal.afterAppend = (command) => {
    if (command.id === outer.id) {
      queuedPromise = runtime.commit(queued, host.id)
      void queuedPromise.catch(() => undefined)
    }
    if (command.id === queued.id) notifyQueuedAppended()
  }
  let deliveries = 0
  const unsubscribe = runtime.onCommit(async (event) => {
    if (event.commandId !== outer.id) return
    deliveries += 1
    await queuedPromise
    throw new Error('injected listener failure after prequeued progress')
  })
  t.after(unsubscribe)
  const before = runtime.events().length

  const outerPromise = runtime.commit(outer, host.id)
  void outerPromise.catch(() => undefined)
  const progressed = await Promise.race([
    queuedAppended.then(() => true),
    drainMicrotasks().then(() => false),
  ])
  assert.equal(progressed, true)
  await assert.rejects(outerPromise, hasCode('committed-unknown'))
  const queuedEvent = await queuedPromise
  assert.equal(queuedEvent.commandId, queued.id)
  assert.equal(deliveries, 1)
  assert.equal(runtime.events().length, before + 2)

  unsubscribe()
  const committed = runtime.journal.lookup(outer.id)
  assert.notEqual(committed, undefined)
  assert.deepEqual(await runtime.commit(outer, host.id), committed)
  assert.equal(runtime.events().length, before + 2)
  assert.equal(deliveries, 1)
})

test('commit listeners cannot await queued runtime mutations', { timeout: 5_000 }, async (t) => {
  const { runtime, grant } = await fixture(t)
  await grant('mission.create', 'mission-listener-reentrant')
  await grant('mission.create', 'mission-listener-inner')
  await grant('mission.create', 'mission-listener-external')
  const outer: VafCommand = {
    type: 'mission.create', id: commandId('listener-reentrant-outer'), at: 100,
    missionId: missionId('mission-listener-reentrant'), objective: 'outer', successCriteria: 'outer', constraints: 'none', budget: 1, deadlineAt: 1_000, contracts: [],
  }
  const inner: VafCommand = {
    type: 'mission.create', id: commandId('listener-reentrant-inner'), at: 100,
    missionId: missionId('mission-listener-inner'), objective: 'inner', successCriteria: 'inner', constraints: 'none', budget: 1, deadlineAt: 1_000, contracts: [],
  }
  const external: VafCommand = {
    type: 'mission.create', id: commandId('listener-reentrant-external'), at: 100,
    missionId: missionId('mission-listener-external'), objective: 'external', successCriteria: 'external', constraints: 'none', budget: 1, deadlineAt: 1_000, contracts: [],
  }
  let innerError: unknown
  const unsubscribe = runtime.onCommit(async (event) => {
    if (event.commandId !== outer.id) return
    try {
      await runtime.commit(inner, host.id)
    } catch (error) {
      innerError = error
      throw error
    }
  })
  t.after(unsubscribe)
  const before = runtime.events().length

  await assert.rejects(runtime.commit(outer, host.id), hasCode('committed-unknown'))
  assert.ok(innerError instanceof VafError)
  assert.equal(innerError.code, 'invalid-request')
  assert.equal(runtime.events().length, before + 1)
  assert.equal(runtime.journal.lookup(inner.id), undefined)
  const externalEvent = await runtime.commit(external, host.id)
  assert.equal(externalEvent.commandId, external.id)
  assert.equal(runtime.events().length, before + 2)
  assert.equal(runtime.events().at(-1)?.commandId, external.id)
})

test('external commits remain queued while a slow commit listener runs', async (t) => {
  const { runtime, grant } = await fixture(t)
  await grant('mission.create', 'mission-listener-slow')
  await grant('mission.create', 'mission-listener-queued')
  const outer: VafCommand = {
    type: 'mission.create', id: commandId('listener-slow-outer'), at: 100,
    missionId: missionId('mission-listener-slow'), objective: 'outer', successCriteria: 'outer', constraints: 'none', budget: 1, deadlineAt: 1_000, contracts: [],
  }
  const external: VafCommand = {
    type: 'mission.create', id: commandId('listener-slow-external'), at: 100,
    missionId: missionId('mission-listener-queued'), objective: 'external', successCriteria: 'external', constraints: 'none', budget: 1, deadlineAt: 1_000, contracts: [],
  }
  let started!: () => void
  const listenerStarted = new Promise<void>((resolve) => { started = resolve })
  let release!: () => void
  const listenerRelease = new Promise<void>((resolve) => { release = resolve })
  t.after(() => { release() })
  const unsubscribe = runtime.onCommit(async (event) => {
    if (event.commandId !== outer.id) return
    started()
    await listenerRelease
  })
  t.after(unsubscribe)
  const before = runtime.events().length

  const outerPromise = runtime.commit(outer, host.id)
  await listenerStarted
  assert.equal(runtime.events().length, before + 1)
  const externalPromise = runtime.commit(external, host.id)
  await Promise.resolve()
  assert.equal(runtime.events().length, before + 1)
  assert.equal(runtime.journal.lookup(external.id), undefined)
  release()
  const [outerEvent, externalEvent] = await Promise.all([outerPromise, externalPromise])
  assert.equal(outerEvent.commandId, outer.id)
  assert.equal(externalEvent.commandId, external.id)
  assert.deepEqual(runtime.events().slice(before).map(event => event.commandId), [outer.id, external.id])
})

function batchMissionCommand(name: string): Extract<VafCommand, { type: 'mission.create' }> {
  return {
    type: 'mission.create', id: commandId('batch-' + name), at: 100,
    missionId: missionId('mission-' + name), objective: name, successCriteria: name, constraints: 'none', budget: 1, deadlineAt: 1_000, contracts: [],
  }
}

test('admitBatch commits ordered grant and business commands with ordered listener delivery', async (t) => {
  const { runtime } = await fixture(t)
  const capability: Capability = {
    id: 'batch-capability', issuer: host.id, principal: host.id, action: 'mission.create', resource: 'mission-new',
    labels: { confidentiality: 0, integrity: 100 }, expiresAt: 10_000, epoch: 0, caveats: [],
  }
  const grantCommand: VafCommand = { type: 'capability.issue', id: commandId('batch-grant-new'), at: 100, capability }
  const business = batchMissionCommand('new')
  const delivered: string[] = []
  const unsubscribe = runtime.onCommit(event => { delivered.push(event.commandId) })
  t.after(unsubscribe)
  const before = runtime.events().length

  const events = await runtime.admitBatch([
    { command: grantCommand, actor: host.id },
    { command: business, actor: host.id },
  ])

  assert.deepEqual(events.map(event => event.commandId), [grantCommand.id, business.id])
  assert.deepEqual(delivered, [grantCommand.id, business.id])
  assert.equal(runtime.events().length, before + 2)
  assert.deepEqual(runtime.outboxSince(before).map(entry => entry.commandId), [grantCommand.id, business.id])
  assert.equal(runtime.snapshot().missions[business.missionId]?.objective, 'new')
})

test('admitBatch preserves mixed prior-retry and new event ordering without duplicate events', async (t) => {
  const { runtime } = await fixture(t)
  const capability: Capability = {
    id: 'batch-prior-capability', issuer: host.id, principal: host.id, action: 'mission.create', resource: 'mission-prior',
    labels: { confidentiality: 0, integrity: 100 }, expiresAt: 10_000, epoch: 0, caveats: [],
  }
  const grantCommand: VafCommand = { type: 'capability.issue', id: commandId('batch-grant-prior'), at: 100, capability }
  const prior = await runtime.commit(grantCommand, host.id)
  const business = batchMissionCommand('prior')
  const delivered: string[] = []
  const unsubscribe = runtime.onCommit(event => { delivered.push(event.commandId) })
  t.after(unsubscribe)
  const before = runtime.events().length

  const events = await runtime.admitBatch([
    { command: grantCommand, actor: host.id },
    { command: business, actor: host.id },
  ])

  assert.deepEqual(events.map(event => event.commandId), [prior.commandId, business.id])
  assert.deepEqual(delivered, [prior.commandId, business.id])
  assert.equal(runtime.events().length, before + 1)
  assert.equal(runtime.outbox().length, before + 1)
})

test('admitBatch conflicts and empty batches append and deliver nothing', async (t) => {
  const { runtime, grant } = await fixture(t)
  await grant('mission.create', 'mission-conflict')
  const command = batchMissionCommand('conflict')
  let deliveries = 0
  const unsubscribe = runtime.onCommit(() => { deliveries += 1 })
  t.after(unsubscribe)
  const before = runtime.events()

  await assert.rejects(runtime.admitBatch([
    { command, actor: host.id },
    { command: { ...command, objective: 'different' }, actor: host.id },
  ]), hasCode('idempotency-conflict'))
  assert.deepEqual(await runtime.admitBatch([]), [])
  assert.deepEqual(runtime.events(), before)
  assert.equal(deliveries, 0)
})

test('post-write uncertain batches recover canonical membership across restart', async (t) => {
  const { scratch, journal, runtime } = await fixture(t, path => new PostWriteUnknownBatchJournal(path))
  const capability: Capability = {
    id: 'post-write-batch-capability', issuer: host.id, principal: host.id, action: 'mission.create',
    resource: 'mission-post-write', labels: { confidentiality: 0, integrity: 100 }, expiresAt: 10_000, epoch: 0, caveats: [],
  }
  const grantCommand: VafCommand = { type: 'capability.issue', id: commandId('post-write-batch-grant'), at: 100, capability }
  await runtime.commit(grantCommand, host.id)
  const business = batchMissionCommand('post-write')
  const requests = [{ command: grantCommand, actor: host.id }, { command: business, actor: host.id }]

  const failingJournal = journal as PostWriteUnknownBatchJournal
  failingJournal.armBatch()
  await assert.rejects(runtime.admitBatch(requests), hasCode('committed-unknown'))
  assert.equal(journal.lookup(business.id), undefined, 'the live index is stale after the durable write')
  const path = join(scratch, 'journal.jsonl')
  assert.ok(new FileJournal(path).lookup(business.id), 'the batch is durable before restart')

  const recovered = new VafRuntime(new FileJournal(path), new FileArtifactStore(join(scratch, 'artifacts')), {
    budgetSerialized: runtime.serializeBudget(), now: () => 200,
  })
  const beforeRetry = recovered.events()
  await assert.rejects(recovered.admitBatch([requests[0]!]), hasCode('committed-unknown'))
  await assert.rejects(recovered.admitBatch([
    requests[0]!, { command: { ...business, objective: 'changed' }, actor: host.id },
  ]), hasCode('idempotency-conflict'))
  assert.deepEqual(recovered.events(), beforeRetry, 'partial and changed retries cannot resolve or append the uncertain batch')
  assert.equal(JSON.parse(recovered.serializeBudget()).uncertainCommands.length, 1)

  const replayed = await recovered.admitBatch(requests)
  assert.deepEqual(replayed.map(event => event.commandId), [grantCommand.id, business.id])
  assert.equal(recovered.events().filter(event => event.commandId === business.id).length, 1)
  assert.equal(JSON.parse(recovered.serializeBudget()).uncertainCommands, undefined)
})

test('admitBatch listener failure leaves the whole batch committed as committed-unknown', async (t) => {
  const { runtime, grant } = await fixture(t)
  await grant('mission.create', 'mission-listener-1')
  await grant('mission.create', 'mission-listener-2')
  await grant('mission.create', 'mission-listener-3')
  const first = batchMissionCommand('listener-1')
  const second = batchMissionCommand('listener-2')
  const external = batchMissionCommand('listener-3')
  const delivered: string[] = []
  const unsubscribe = runtime.onCommit((event) => {
    delivered.push(event.commandId)
    if (event.commandId === second.id) throw new Error('injected batch listener failure')
  })
  t.after(unsubscribe)
  const before = runtime.events().length

  await assert.rejects(runtime.admitBatch([
    { command: first, actor: host.id },
    { command: second, actor: host.id },
  ]), hasCode('committed-unknown'))
  assert.deepEqual(delivered, [first.id, second.id])
  assert.equal(runtime.events().length, before + 2)
  assert.equal(runtime.snapshot().missions[first.missionId]?.objective, 'listener-1')
  assert.equal(runtime.snapshot().missions[second.missionId]?.objective, 'listener-2')
  assert.deepEqual(runtime.outboxSince(before).map(entry => entry.commandId), [first.id, second.id])
  const later = await runtime.commit(external, host.id)
  assert.equal(later.commandId, external.id)
})

test('a rejected batch preserves a hard stop latched by an earlier staged settlement', async (t) => {
  let persisted: { serialized: string; hardStopped: boolean } | undefined
  const { runtime, grant, createMission } = await fixture(t, undefined, () => 100, {
    persistBudget: async (snapshot) => { persisted = snapshot },
  })
  await createMission('mission-batch-latch', 30, 'contract-batch-latch')
  await grant('budget.reserve', 'mission-batch-latch')
  await runtime.commit({
    type: 'budget.reserve', id: commandId('batch-latch-reserve'), at: 100,
    missionId: missionId('mission-batch-latch'), amount: 29.9,
  }, host.id)
  const reservation = Object.values(runtime.snapshot().budget).find(item => item.missionId === missionId('mission-batch-latch'))
  assert.notEqual(reservation, undefined)
  await grant('budget.settle', reservation!.id)
  const settle: VafCommand = {
    type: 'budget.settle', id: commandId('batch-latch-settle'), at: 100,
    reservationId: reservation!.id, outcome: 'completed', actualUsd: 30,
  }
  const denied = batchMissionCommand('denied-after-latch')
  const eventsBefore = runtime.events()

  await assert.rejects(runtime.admitBatch([
    { command: settle, actor: host.id },
    { command: denied, actor: host.id },
  ]), hasCode('capability-missing'))
  assert.deepEqual(runtime.events(), eventsBefore)
  assert.equal(runtime.budget.hardStopped, true)
  assert.notEqual(persisted, undefined)
  assert.equal(persisted?.hardStopped, true)
})

test('rejected over-cap settlements durably persist a newly latched hard stop', async (t) => {
  for (const mode of ['commit', 'batch'] as const) {
    for (const failPersistence of [false, true]) {
      await t.test(`${mode}: ${failPersistence ? 'persistence failure retains the latch' : 'persisted latch survives hydration'}`, async (t) => {
        let persisted: { serialized: string; hardStopped: boolean } | undefined
        const { runtime, grant, createMission } = await fixture(t, undefined, () => 100, {
          persistBudget: async (snapshot) => {
            if (failPersistence) throw new Error('injected budget persistence failure')
            persisted = snapshot
          },
        })
        await createMission('mission-latch')
        await grant('budget.reserve', 'mission-latch')
        const reserved = await runtime.reserveEstimated({
          id: commandId('latch-reserve'), missionId: missionId('mission-latch'), provider: 'script', model: 'deterministic',
          estimate: { inputTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: 0, maxOutputTokens: 100_000 },
        }, host.id)
        await grant('budget.settle', reserved.reservationId)
        const eventsBefore = runtime.events()
        const settle: VafCommand = {
          type: 'budget.settle', id: commandId('latch-settle'), at: 100,
          reservationId: reserved.reservationId, outcome: 'completed', actualUsd: 31,
        }

        const attempt = mode === 'batch'
          ? runtime.admitBatch([{ command: settle, actor: host.id }])
          : runtime.commit(settle, host.id)
        await assert.rejects(attempt, hasCode(failPersistence ? 'host-unavailable' : 'budget-hard-stop'))
        assert.equal(runtime.budget.hardStopped, true)
        assert.equal(BudgetStore.hydrate(runtime.serializeBudget()).hardStopped, true)
        assert.deepEqual(runtime.events(), eventsBefore)
        if (!failPersistence) {
          assert.notEqual(persisted, undefined)
          assert.equal(persisted?.hardStopped, true)
          assert.equal(BudgetStore.hydrate(persisted!.serialized).hardStopped, true)
        }
      })
    }
  }
})





test('commit and admitBatch capture caller-owned payloads before dequeue', async (t) => {
  const { runtime, grant } = await fixture(t)
  const command = (suffix: string): Extract<VafCommand, { type: 'mission.create' }> => ({
    type: 'mission.create', id: commandId('capture-' + suffix), at: 100,
    missionId: missionId('mission-capture-' + suffix), objective: 'Original ' + suffix,
    successCriteria: 'Capture input', constraints: 'No paid calls', budget: 1, deadlineAt: 10_000, contracts: [],
  })
  await grant('mission.create', 'mission-capture-commit')
  await grant('mission.create', 'mission-capture-batch')
  const committed = { ...command('commit') }
  const committing = runtime.commit(committed, host.id)
  committed.objective = 'Mutated commit'
  await committing
  assert.equal(runtime.snapshot().missions[committed.missionId]?.objective, 'Original commit')

  const batched = { ...command('batch') }
  const requests = [{ command: batched, actor: host.id }]
  const admitting = runtime.admitBatch(requests)
  batched.objective = 'Mutated batch'
  requests.push({ command: command('extra'), actor: host.id })
  await admitting
  assert.equal(runtime.snapshot().missions[batched.missionId]?.objective, 'Original batch')
  assert.equal(runtime.snapshot().missions[missionId('mission-capture-extra')], undefined)
})

test('exclusive surfaces detached mutation failures after draining', { timeout: 2_000 }, async (t) => {
  const { runtime } = await fixture(t)
  const command: Extract<VafCommand, { type: 'mission.create' }> = {
    type: 'mission.create', id: commandId('exclusive-detached-failure'), at: 100,
    missionId: missionId('mission-exclusive-detached-failure'), objective: 'Surface detached failure',
    successCriteria: 'Reject the section', constraints: 'No paid calls', budget: 1, deadlineAt: 10_000, contracts: [],
  }
  await assert.rejects(runtime.exclusive(async () => {
    void runtime.commit(command, host.id).catch(() => undefined)
  }), hasCode('capability-missing'))
})

test('exclusive serializes concurrent nested commits and drains detached work', { timeout: 2_000 }, async (t) => {
  const { runtime, journal, grant } = await fixture(t)
  const missionCommand = (suffix: string): Extract<VafCommand, { type: 'mission.create' }> => ({
    type: 'mission.create', id: commandId('exclusive-concurrent-' + suffix), at: 100,
    missionId: missionId('mission-exclusive-concurrent-' + suffix), objective: 'Serialize nested commits',
    successCriteria: 'No overlap', constraints: 'No paid calls', budget: 1, deadlineAt: 10_000, contracts: [],
  })
  for (const suffix of ['one', 'two', 'detached', 'child-one', 'child-two', 'late']) {
    await grant('mission.create', 'mission-exclusive-concurrent-' + suffix)
  }
  const append = journal.append.bind(journal)
  let activeAppends = 0
  let maxActiveAppends = 0
  journal.append = async (command, actor) => {
    activeAppends += 1
    maxActiveAppends = Math.max(maxActiveAppends, activeAppends)
    await Promise.resolve()
    activeAppends -= 1
    return append(command, actor)
  }
  await runtime.exclusive(async () => {
    await Promise.all([
      runtime.commit(missionCommand('one'), host.id),
      runtime.commit(missionCommand('two'), host.id),
    ])
    await Promise.all([
      runtime.exclusive(() => runtime.commit(missionCommand('child-one'), host.id)),
      runtime.exclusive(() => runtime.commit(missionCommand('child-two'), host.id)),
    ])
  })
  assert.equal(maxActiveAppends, 1, 'concurrent nested commits must use the section tail')

  let detached!: Promise<VafEvent>
  const detachedCommand = missionCommand('detached')
  await runtime.exclusive(async () => {
    detached = runtime.commit(detachedCommand, host.id)
  })
  assert.ok(journal.lookup(detachedCommand.id), 'detached nested work must drain before the section resolves')
  await detached

  let late: Promise<unknown> | undefined
  await runtime.exclusive(async () => {
    setTimeout(() => {
      late = runtime.commit(missionCommand('late'), host.id).catch(error => error)
    }, 0)
  })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(late)
  const lateResult = await late
  assert.ok(lateResult instanceof VafError, String(lateResult))
  assert.equal(lateResult.code, 'invalid-request')
})

test('exclusive serializes external mutations, supports nesting, and preserves listener rejection', { timeout: 2_000 }, async (t) => {
  const { runtime, journal, grant } = await fixture(t)
  const missionCommand = (suffix: string): Extract<VafCommand, { type: 'mission.create' }> => ({
    type: 'mission.create', id: commandId('exclusive-' + suffix), at: 100,
    missionId: missionId('mission-exclusive-' + suffix), objective: 'Serialize runtime access',
    successCriteria: 'No deadlock', constraints: 'No paid calls', budget: 1, deadlineAt: 10_000, contracts: [],
  })
  await grant('mission.create', 'mission-exclusive-inner')
  await grant('mission.create', 'mission-exclusive-external')
  await grant('mission.create', 'mission-exclusive-listener')
  let release!: () => void
  let entered!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { entered = resolve })
  let externalSettled = false
  const outer = runtime.exclusive(async () => {
    entered()
    await gate
    return runtime.exclusive(() => runtime.commit(missionCommand('inner'), host.id))
  })
  await started
  const external = runtime.commit(missionCommand('external'), host.id).then(event => {
    externalSettled = true
    return event
  })
  await Promise.resolve()
  assert.equal(externalSettled, false, 'external mutation must wait for the whole exclusive section')
  assert.equal(journal.lookup(missionCommand('external').id), undefined, 'external admission must not overlap the exclusive authorization body')
  release()
  const [inner, externalEvent] = await Promise.all([outer, external])
  const eventIds = runtime.events().map(event => event.commandId)
  assert.ok(eventIds.indexOf(inner.commandId) < eventIds.indexOf(externalEvent.commandId))

  await assert.rejects(runtime.exclusive(async () => { throw new Error('exclusive rejection') }), /exclusive rejection/)
  assert.equal(await runtime.exclusive(async () => 'recovered'), 'recovered')

  let listenerDenial: unknown
  const unsubscribe = runtime.onCommit(async () => {
    await runtime.commit({
      type: 'capability.revoke', id: commandId('exclusive-listener-probe'), at: 100,
      capabilityId: 'missing', epoch: 0,
    }, host.id).catch(error => { listenerDenial = error })
  })
  t.after(unsubscribe)
  await runtime.exclusive(() => runtime.commit(missionCommand('listener'), host.id))
  assert.ok(listenerDenial instanceof VafError)
  assert.equal(listenerDenial.code, 'invalid-request')
})

test('close drains accepted sections and queued mutations while rejecting new work', { timeout: 2_000 }, async (t) => {
  const { runtime, journal, grant } = await fixture(t)
  const command: Extract<VafCommand, { type: 'mission.create' }> = {
    type: 'mission.create', id: commandId('close-queued'), at: 100,
    missionId: missionId('mission-close-queued'), objective: 'Drain accepted work',
    successCriteria: 'Close after delivery', constraints: 'No paid calls', budget: 1, deadlineAt: 10_000, contracts: [],
  }
  await grant('mission.create', command.missionId)
  let release!: () => void
  let entered!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { entered = resolve })
  const section = runtime.exclusive(async () => {
    entered()
    await gate
  })
  await started
  const queued = runtime.commit(command, host.id)
  let closeSettled = false
  const closing = runtime.close()
  const observedClose = closing.then(() => { closeSettled = true })
  assert.equal(runtime.close(), closing)
  await Promise.resolve()
  assert.equal(closeSettled, false, 'close must wait for the active exclusive section')
  await assert.rejects(runtime.commit(command, host.id), hasCode('invalid-request'))
  await assert.rejects(runtime.admitBatch([{ command, actor: host.id }]), hasCode('invalid-request'))
  let exclusiveRan = false
  await assert.rejects(runtime.exclusive(async () => { exclusiveRan = true }), hasCode('invalid-request'))
  assert.equal(exclusiveRan, false)

  release()
  await Promise.all([section, queued, observedClose])
  assert.ok(journal.lookup(command.id), 'work admitted before close must finish before close resolves')
  assert.equal(closeSettled, true)
  await runtime.close()
})

test('close rejects when awaited inside an active exclusive section', { timeout: 2_000 }, async (t) => {
  const { runtime } = await fixture(t)
  let outcome = 'pending'
  let closeError: unknown
  const section = runtime.exclusive(async () => {
    outcome = await Promise.race([
      runtime.close().then(() => 'resolved', (error: unknown) => {
        closeError = error
        return 'rejected'
      }),
      drainMicrotasks().then(() => 'pending'),
    ])
  })
  await section
  assert.equal(outcome, 'rejected', 'reentrant close must reject instead of waiting on its own section')
  assert.ok(closeError instanceof VafError)
  assert.equal(closeError.code, 'invalid-request')
  await runtime.close()
})

test('close rejects from async callbacks after an exclusive body finishes but delivery still drains', { timeout: 2_000 }, async (t) => {
  const { runtime, grant } = await fixture(t)
  const command: Extract<VafCommand, { type: 'mission.create' }> = {
    type: 'mission.create', id: commandId('close-exclusive-drain'), at: 100,
    missionId: missionId('mission-close-exclusive-drain'), objective: 'Reject close during drain',
    successCriteria: 'No deadlock', constraints: 'No paid calls', budget: 1, deadlineAt: 10_000, contracts: [],
  }
  await grant('mission.create', command.missionId)
  let listenerStarted!: () => void
  const started = new Promise<void>((resolve) => { listenerStarted = resolve })
  let releaseListener!: () => void
  const listenerGate = new Promise<void>((resolve) => { releaseListener = resolve })
  t.after(() => { releaseListener() })
  const unsubscribe = runtime.onCommit(async event => {
    if (event.commandId !== command.id) return
    listenerStarted()
    await listenerGate
  })
  t.after(unsubscribe)

  let triggerClose!: () => void
  const closeTrigger = new Promise<void>((resolve) => { triggerClose = resolve })
  let closeOutcome!: Promise<string>
  let closeError: unknown
  const section = runtime.exclusive(async () => {
    void runtime.commit(command, host.id).catch(() => undefined)
    closeOutcome = closeTrigger.then(() => runtime.close().then(
      () => 'resolved',
      (error: unknown) => {
        closeError = error
        return 'rejected'
      },
    ))
  })
  void section.catch(() => undefined)

  await started
  triggerClose()
  const outcome = await Promise.race([
    closeOutcome,
    drainMicrotasks().then(() => 'pending'),
  ])
  releaseListener()
  await section
  assert.equal(outcome, 'rejected', 'close from the post-body drain window must reject instead of waiting on its own section')
  assert.ok(closeError instanceof VafError)
  assert.equal(closeError.code, 'invalid-request')
  await runtime.close()
})

test('close rejects from an async top-level admission callback', { timeout: 2_000 }, async (t) => {
  let runtime!: VafRuntime
  let callbackStarted!: () => void
  const started = new Promise<void>((resolve) => { callbackStarted = resolve })
  let releaseCallback!: () => void
  const callbackGate = new Promise<void>((resolve) => { releaseCallback = resolve })
  let closeStarted!: () => void
  const closing = new Promise<void>((resolve) => { closeStarted = resolve })
  let releaseAfterClose!: () => void
  const afterCloseGate = new Promise<void>((resolve) => { releaseAfterClose = resolve })
  t.after(() => {
    releaseCallback()
    releaseAfterClose()
  })
  let closeOutcome!: Promise<string>
  let closeError: unknown
  const callbackPriceBook: PriceBook = {
    async resolve(provider, model) {
      callbackStarted()
      await callbackGate
      closeOutcome = runtime.close().then(
        () => 'resolved',
        (error: unknown) => {
          closeError = error
          return 'rejected'
        },
      )
      closeStarted()
      await afterCloseGate
      return priceBook.resolve(provider, model)
    },
  }
  const created = await fixture(t, undefined, () => 100, { priceBook: callbackPriceBook })
  runtime = created.runtime
  await created.createMission()
  await created.grant('budget.reserve', missionId('mission-1'))
  const reservation = runtime.reserveEstimated({
    id: commandId('close-admission-reserve'), missionId: missionId('mission-1'),
    provider: 'script', model: 'deterministic',
    estimate: { inputTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: 0, maxOutputTokens: 100_000 },
  }, host.id)

  await started
  releaseCallback()
  await closing
  const outcome = await Promise.race([
    closeOutcome,
    drainMicrotasks().then(() => 'pending'),
  ])
  releaseAfterClose()
  await reservation
  assert.equal(outcome, 'rejected', 'close from an active top-level admission callback must reject instead of waiting on its own admission')
  assert.ok(closeError instanceof VafError)
  assert.equal(closeError.code, 'invalid-request')
  await runtime.close()
})

test('commit listeners cannot await runtime close', { timeout: 2_000 }, async (t) => {
  const { runtime, grant } = await fixture(t)
  const command: Extract<VafCommand, { type: 'mission.create' }> = {
    type: 'mission.create', id: commandId('listener-close'), at: 100,
    missionId: missionId('mission-listener-close'), objective: 'Reject listener close',
    successCriteria: 'No deadlock', constraints: 'No paid calls', budget: 1, deadlineAt: 10_000, contracts: [],
  }
  await grant('mission.create', command.missionId)
  let outcome = 'pending'
  const unsubscribe = runtime.onCommit(async event => {
    if (event.commandId !== command.id) return
    outcome = await Promise.race([
      runtime.close().then(() => 'resolved', () => 'rejected'),
      drainMicrotasks().then(() => 'pending'),
    ])
  })
  t.after(unsubscribe)
  await runtime.commit(command, host.id)
  assert.equal(outcome, 'rejected', 'listener close must reject instead of waiting on its own delivery')
})

test('close remains fulfilled after accepted work fails', { timeout: 2_000 }, async (t) => {
  const { runtime } = await fixture(t)
  const section = runtime.exclusive(async () => { throw new Error('accepted section failure') })
  const closing = runtime.close()
  await assert.rejects(section, /accepted section failure/)
  await closing
  await runtime.close()
})

test('close drains scoped disposal mutations before resolving', { timeout: 2_000 }, async (t) => {
  const { runtime, journal, grant } = await fixture(t)
  const command: Extract<VafCommand, { type: 'mission.create' }> = {
    type: 'mission.create', id: commandId('close-disposal-mutation'), at: 100,
    missionId: missionId('mission-close-disposal-mutation'), objective: 'Settle during disposal',
    successCriteria: 'Scoped commit drains', constraints: 'No paid calls', budget: 1, deadlineAt: 10_000, contracts: [],
  }
  await grant('mission.create', command.missionId)
  await runtime.close()
  const event = await runtime.duringClose(() => runtime.commit(command, host.id))
  assert.deepEqual(event, journal.lookup(command.id))
  await assert.rejects(runtime.commit(command, host.id), hasCode('invalid-request'))
})

test('duringClose observes detached terminalization failures', { timeout: 2_000 }, async (t) => {
  const { runtime } = await fixture(t)
  await runtime.close()
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
  process.on('unhandledRejection', onUnhandled)
  t.after(() => { process.off('unhandledRejection', onUnhandled) })
  await assert.rejects(runtime.duringClose(async () => {
    void runtime.failContract({
      missionId: missionId('mission-close-detached-terminalization'),
      contractId: contractId('contract-close-detached-terminalization'),
      reason: 'retry-exhausted', at: 100,
    }, host.id)
  }), hasCode('capability-missing'))
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.deepEqual(unhandled, [], 'detached terminalization rejections must be observed by duringClose')
})

test('duringClose surfaces detached disposal mutation failures after draining', { timeout: 2_000 }, async (t) => {
  const { runtime } = await fixture(t)
  await runtime.close()
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
  process.on('unhandledRejection', onUnhandled)
  t.after(() => { process.off('unhandledRejection', onUnhandled) })
  await assert.rejects(runtime.duringClose(async () => {
    void runtime.commit({
      type: 'mission.create', id: commandId('close-detached-disposal-failure'), at: 100,
      missionId: missionId('mission-close-detached-disposal-failure'), objective: 'Reject detached disposal work',
      successCriteria: 'Surface failure', constraints: 'No paid calls', budget: 1, deadlineAt: 10_000, contracts: [],
    }, host.id)
  }), hasCode('capability-missing'))
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.deepEqual(unhandled, [], 'detached disposal rejections must be observed by duringClose')
})

