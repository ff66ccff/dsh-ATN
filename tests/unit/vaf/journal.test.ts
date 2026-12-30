/**
 * Durable VAF journal tests: hash chaining, idempotency, stable COW views,
 * deterministic replay, flush/recovery, and derived outbox delivery.
 *
 * @module dsh-atn/tests/unit/vaf/journal
 */

import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  FileJournal,
  InMemoryJournal,
  canonicalJson,
  hashEvent,
  type Journal,
} from '../../../src/vaf/journal.ts'
import {
  VafError,
  artifactHash,
  commandId,
  contractId,
  missionId,
  principalId,
  type VafCommand,
  type VafEvent,
  type VafSnapshot,
} from '../../../src/vaf/protocol.ts'

const actor = principalId('principal-1')

type DeepMutable<T> = T extends object ? { -readonly [K in keyof T]: DeepMutable<T[K]> } : T

function registerCommand(id = 'command-1', at = 1): VafCommand {
  return {
    type: 'principal.register',
    id: commandId(id),
    at,
    principal: {
      id: actor,
      kind: 'agent',
      displayName: 'Worker',
      epoch: 2,
    },
  }
}

function missionCommand(id = 'command-2', at = 2): VafCommand {
  return {
    type: 'mission.create',
    id: commandId(id),
    at,
    missionId: missionId('mission-1'),
    objective: 'Ship the vertical slice',
    successCriteria: 'All acceptance tests pass',
    constraints: 'No paid model calls',
    budget: 100,
    deadlineAt: 1_000,
    contracts: [{
      id: contractId('contract-1'),
      description: 'Implement the journal',
      dependsOn: [],
      budget: 25,
      deadlineAt: 900,
    }],
  }
}

function tempJournal(t: test.TestContext): { journal: FileJournal; path: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'vaf-journal-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'journal.jsonl')
  return { journal: new FileJournal(path), path, dir }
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

test('append creates a deterministic SHA-256 hash chain', async () => {
  const journal = new InMemoryJournal()
  const first = await journal.append(registerCommand(), actor)
  const second = await journal.append(missionCommand(), actor)

  assert.equal(first.id, 'event-1')
  assert.equal(second.id, 'event-2')
  assert.equal(first.previousHash, null)
  assert.equal(second.previousHash, first.hash)
  assert.match(first.hash, /^[0-9a-f]{64}$/)
  assert.match(second.hash, /^[0-9a-f]{64}$/)

  const unsigned = {
    id: first.id,
    commandId: first.commandId,
    type: first.type,
    at: first.at,
    actor: first.actor,
    actorEpoch: first.actorEpoch,
    payload: first.payload,
    previousHash: first.previousHash,
  }
  const expected = createHash('sha256').update(canonicalJson(unsigned), 'utf8').digest('hex')
  assert.equal(first.hash, artifactHash(expected))
  assert.equal(first.hash, hashEvent(unsigned))
  assert.equal(journal.view().eventCount, 2)
  assert.equal(journal.view().lastHash, second.hash)
})

test('idempotent retries return the first event without a second append', async (t) => {
  const { journal, path } = tempJournal(t)
  const command = registerCommand()
  const first = await journal.append(command, actor)
  const bytesAfterFirst = readFileSync(path, 'utf8')
  const viewAfterFirst = journal.view()
  const outboxAfterFirst = journal.outbox()

  const retry = await journal.append(structuredClone(command), actor)
  assert.deepEqual(retry, first)
  assert.equal(readFileSync(path, 'utf8'), bytesAfterFirst)
  assert.equal(journal.view(), viewAfterFirst)
  assert.deepEqual(journal.outbox(), outboxAfterFirst)
  assert.equal(journal.lookup(command.id)?.id, first.id)
})

test('idempotency conflicts and invalid commands have zero side effects', async (t) => {
  const { journal, path } = tempJournal(t)
  const command = registerCommand()
  await journal.append(command, actor)
  const before = journal.view()
  const bytesBefore = readFileSync(path, 'utf8')

  await assert.rejects(
    journal.append({ ...command, at: 99 }, actor),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'idempotency-conflict',
  )
  await assert.rejects(
    journal.append(command, principalId('another-principal')),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'idempotency-conflict',
  )
  await assert.rejects(
    journal.append({ type: 'unknown', id: commandId('bad'), at: 1 } as unknown as VafCommand, actor),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'invalid-request',
  )

  assert.equal(journal.view(), before)
  assert.equal(readFileSync(path, 'utf8'), bytesBefore)
  assert.equal(journal.outbox().length, 1)
})

test('projection refusals do not create a journal file or visible state', async (t) => {
  const { journal, path } = tempJournal(t)
  const before = journal.view()
  const command: VafCommand = {
    type: 'contract.claim',
    id: commandId('claim-missing'),
    at: 2,
    missionId: missionId('mission-missing'),
    contractId: contractId('contract-missing'),
    leaseMs: 10,
  }

  await assert.rejects(
    journal.append(command, actor),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'unknown-resource',
  )
  assert.equal(existsSync(path), false)
  assert.equal(journal.view(), before)
  assert.equal(journal.eventsSince(0).length, 0)
  assert.equal(journal.outbox().length, 0)
})

test('COW views remain stable and snapshot returns an independent copy', async () => {
  const journal = new InMemoryJournal()
  await journal.append(registerCommand(), actor)
  const oldView = journal.view()
  const oldPrincipals = oldView.principals

  await journal.append(missionCommand(), actor)
  const newView = journal.view()
  assert.equal(newView.principals, oldPrincipals)
  assert.notEqual(newView.missions, oldView.missions)
  assert.equal(oldView.eventCount, 1)
  assert.equal(oldView.missions['mission-1'], undefined)
  assert.equal(newView.eventCount, 2)
  assert.equal(newView.missions['mission-1']?.status, 'planning')

  const copy = journal.snapshot() as unknown as DeepMutable<VafSnapshot>
  copy.missions['mission-1']!.contractIds.length = 0
  assert.deepEqual(journal.view().missions['mission-1']?.contractIds, [contractId('contract-1')])
})


test('views are deeply read-only and cannot corrupt the authoritative chain', async () => {
  const journal = new InMemoryJournal()
  await journal.append(registerCommand(), actor)
  const view = journal.view() as unknown as DeepMutable<VafSnapshot>

  assert.throws(() => { view.eventCount = 99 }, TypeError)
  assert.throws(() => { view.principals[actor]!.displayName = 'tampered' }, TypeError)
  assert.equal(journal.view().eventCount, 1)
  assert.equal(journal.view().principals[actor]?.displayName, 'Worker')

  const next = await journal.append(missionCommand(), actor)
  assert.equal(next.previousHash, journal.events()[0]?.hash)
  assert.equal(journal.view().eventCount, 2)
})

test('eventsSince validates cursors and replay is byte-identical to the live view', async () => {
  const journal = new InMemoryJournal()
  const first = await journal.append(registerCommand(), actor)
  const second = await journal.append(missionCommand(), actor)

  assert.deepEqual(journal.eventsSince(0), [first, second])
  assert.deepEqual(journal.eventsSince(1), [second])
  assert.deepEqual(journal.eventsSince(2), [])
  assert.throws(() => journal.eventsSince(-1), { code: 'invalid-request' })
  assert.throws(() => journal.eventsSince(0.5), { code: 'invalid-request' })

  const replayed = journal.replay(journal.events())
  assert.equal(JSON.stringify(replayed), JSON.stringify(journal.view()))
  assert.equal(canonicalJson(replayed), canonicalJson(journal.view()))

  const returned = journal.eventsSince(0) as unknown as Array<{ payload: VafCommand }>
  returned[0]!.payload = { ...returned[0]!.payload, at: 999 }
  assert.equal(journal.eventsSince(0)[0]?.at, 1)
})

test('replay rejects tampering, broken links, and duplicate command ids', async () => {
  const journal = new InMemoryJournal()
  const first = await journal.append(registerCommand(), actor)
  const second = await journal.append(missionCommand(), actor)

  assert.throws(() => journal.replay([{ ...first, hash: artifactHash('0'.repeat(64)) }]), {
    code: 'journal-corrupt',
  })
  assert.throws(() => journal.replay([first, { ...second, previousHash: null }]), {
    code: 'journal-corrupt',
  })
  const duplicatePayload = { ...second.payload, id: first.commandId }
  const duplicateUnsigned = { ...second, commandId: first.commandId, payload: duplicatePayload }
  const duplicate = { ...duplicateUnsigned, hash: hashEvent(duplicateUnsigned) }
  assert.throws(() => journal.replay([first, duplicate]), { code: 'journal-corrupt' })
})

test('file journals recover bytes, views, and outbox and continue the chain after flush', async (t) => {
  const { journal, path } = tempJournal(t)
  const first = await journal.append(registerCommand(), actor)
  await journal.flush()
  const bytesBeforeReload = readFileSync(path, 'utf8')

  const recovered = new FileJournal(path)
  assert.deepEqual(recovered.events(), [first])
  assert.equal(JSON.stringify(recovered.view()), JSON.stringify(journal.view()))
  assert.deepEqual(recovered.outbox(), journal.outbox())
  assert.equal(readFileSync(path, 'utf8'), bytesBeforeReload)

  const second = await recovered.append(missionCommand(), actor)
  await recovered.flush()
  assert.equal(second.previousHash, first.hash)
  assert.equal(statSync(path).size > Buffer.byteLength(bytesBeforeReload), true)
  const recoveredAgain = new FileJournal(path)
  assert.deepEqual(recoveredAgain.events(), [first, second])
  assert.equal(JSON.stringify(recoveredAgain.view()), JSON.stringify(recovered.view()))
})


test('failed durable writes roll back bytes and allow a clean idempotent retry', async (t) => {
  class FaultyJournal extends FileJournal {
    private failNext = false

    failNextWrite(): void {
      this.failNext = true
    }

    protected override writeAndSync(line: string): void {
      if (this.failNext) {
        this.failNext = false
        appendFileSync(this.filePath, line.slice(0, 12), 'utf8')
        throw new Error('injected write failure')
      }
      super.writeAndSync(line)
    }
  }

  const dir = mkdtempSync(join(tmpdir(), 'vaf-journal-fault-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'journal.jsonl')
  const journal = new FaultyJournal(path)
  await journal.append(registerCommand(), actor)
  const bytesBefore = readFileSync(path, 'utf8')
  const viewBefore = journal.view()

  journal.failNextWrite()
  await assert.rejects(journal.append(missionCommand(), actor), /injected write failure/)
  assert.equal(readFileSync(path, 'utf8'), bytesBefore)
  assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'), createHash('sha256').update(bytesBefore).digest('hex'))
  assert.equal(journal.view(), viewBefore)
  assert.equal(journal.outbox().length, 1)

  const retry = await journal.append(missionCommand(), actor)
  assert.equal(retry.id, 'event-2')
  assert.equal(journal.view().eventCount, 2)
  assert.deepEqual(new FileJournal(path).events(), journal.events())
})

test('failed rollback sync keeps committed-unknown recovery pending for both durable outcomes', async (t) => {
  class RollbackFailureJournal extends FileJournal {
    private failNextWrite = false
    lastLine: string | undefined

    arm(): void {
      this.failNextWrite = true
    }

    protected override writeAndSync(line: string): void {
      if (this.failNextWrite) {
        this.failNextWrite = false
        this.lastLine = line
        super.writeAndSync(line)
        throw new Error('injected post-write failure')
      }
      super.writeAndSync(line)
    }
  }

  for (const outcome of ['prefix-only', 'suffix-present'] as const) {
    const dir = mkdtempSync(join(tmpdir(), 'vaf-journal-rollback-unknown-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const path = join(dir, 'journal.jsonl')
    const journal = new RollbackFailureJournal(path)
    await journal.append(registerCommand(), actor)
    const bytesBefore = readFileSync(path, 'utf8')
    const viewBefore = journal.view()
    ;(journal as unknown as { syncFile(path: string): void }).syncFile = () => {
      if (outcome === 'suffix-present') appendFileSync(path, journal.lastLine! + '\n', 'utf8')
      throw new Error('injected rollback fsync failure')
    }

    journal.arm()
    await assert.rejects(journal.append(missionCommand(), actor), { code: 'committed-unknown' })
    assert.equal(journal.view(), viewBefore)

    if (outcome === 'prefix-only') {
      assert.equal(readFileSync(path, 'utf8'), bytesBefore)
      await assert.rejects(journal.append(registerCommand('after-rollback-unknown', 3), actor), { code: 'journal-corrupt' })
      assert.equal(readFileSync(path, 'utf8'), bytesBefore)
      assert.equal(journal.view(), viewBefore)
      continue
    }

    const durable = new FileJournal(path).events()
    const bytesWithSuffix = readFileSync(path, 'utf8')
    const retry = await journal.append(missionCommand(), actor)
    assert.deepEqual(retry, durable[1])
    assert.equal(readFileSync(path, 'utf8'), bytesWithSuffix)
    assert.deepEqual(journal.events(), durable)
    assert.deepEqual(journal.view(), new FileJournal(path).view())
  }
})

test('concurrent appends serialize and concurrent retries remain idempotent', async () => {
  const journal = new InMemoryJournal()
  const command = registerCommand()
  const retries = await Promise.all(Array.from({ length: 8 }, () => journal.append(command, actor)))
  for (const event of retries) assert.deepEqual(event, retries[0])
  assert.equal(journal.view().eventCount, 1)
  assert.equal(journal.outbox().length, 1)

  const events = await Promise.all([
    journal.append(registerCommand('command-a', 2), actor),
    journal.append(registerCommand('command-b', 3), actor),
  ])
  assert.deepEqual(events.map((event) => event.id).sort(), ['event-2', 'event-3'])
  assert.equal(journal.view().eventCount, 3)
})


test('recovery rejects an unterminated final JSON record', async (t) => {
  const source = new InMemoryJournal()
  const event = await source.append(registerCommand(), actor)
  const dir = mkdtempSync(join(tmpdir(), 'vaf-journal-unterminated-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'journal.jsonl')
  writeFileSync(path, canonicalJson(event), 'utf8')

  assert.throws(() => new FileJournal(path), { code: 'journal-corrupt' })
})

test('a stale file handle fails closed instead of forking the hash chain', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vaf-journal-stale-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'journal.jsonl')
  const first = new FileJournal(path)
  const stale = new FileJournal(path)

  await first.append(registerCommand(), actor)
  const bytes = readFileSync(path, 'utf8')
  await assert.rejects(stale.append(missionCommand(), actor), { code: 'journal-corrupt' })
  assert.equal(readFileSync(path, 'utf8'), bytes)
  assert.equal(new FileJournal(path).view().eventCount, 1)
})


test('same-size external rewrites invalidate a file handle', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vaf-journal-rewrite-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'journal.jsonl')
  const journal = new FileJournal(path)
  await journal.append(registerCommand(), actor)
  const bytes = readFileSync(path, 'utf8')
  const rewritten = bytes.replace('Worker', 'Hacker')
  assert.equal(Buffer.byteLength(rewritten), Buffer.byteLength(bytes))
  writeFileSync(path, rewritten, 'utf8')

  await assert.rejects(journal.append(missionCommand(), actor), { code: 'journal-corrupt' })
  assert.equal(readFileSync(path, 'utf8'), rewritten)
})

test('concurrent handles to one file cannot both commit the same chain position', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vaf-journal-shared-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'journal.jsonl')
  const first = new FileJournal(path)
  const second = new FileJournal(path)

  const results = await Promise.allSettled([
    first.append(registerCommand('shared-1', 1), actor),
    second.append(registerCommand('shared-2', 2), actor),
  ])
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
  assert.equal(results.filter((result) => result.status === 'rejected').length, 1)
  assert.equal(new FileJournal(path).view().eventCount, 1)
})

test('outbox is derived from committed events and sliced by zero-based cursor', async () => {
  const journal: Journal = new InMemoryJournal()
  const first = await journal.append(registerCommand(), actor)
  const second = await journal.append(missionCommand(), actor)

  assert.deepEqual(journal.outboxSince(0), [
    {
      cursor: 0,
      eventId: first.id,
      commandId: first.commandId,
      type: first.type,
      at: first.at,
      actor: first.actor,
      payload: first.payload,
    },
    {
      cursor: 1,
      eventId: second.id,
      commandId: second.commandId,
      type: second.type,
      at: second.at,
      actor: second.actor,
      payload: second.payload,
    },
  ])
  assert.deepEqual(journal.outboxSince(1).map((entry) => entry.eventId), [second.id])
  assert.throws(() => journal.outboxSince(-1), { code: 'invalid-request' })
})

test('appendBatch writes one durable batch with an ordered hash chain and outbox', async (t) => {
  class CountingJournal extends FileJournal {
    writes = 0

    protected override writeAndSync(line: string): void {
      this.writes += 1
      super.writeAndSync(line)
    }
  }

  const dir = mkdtempSync(join(tmpdir(), 'vaf-journal-batch-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'journal.jsonl')
  const journal = new CountingJournal(path)
  const events = await journal.appendBatch([registerCommand(), missionCommand()], [actor, actor])

  assert.equal(journal.writes, 1)
  assert.deepEqual(events.map(event => event.id), ['event-1', 'event-2'])
  assert.equal(events[1]?.previousHash, events[0]?.hash)
  assert.equal(readFileSync(path, 'utf8').trim().split('\n').length, 2)
  const recovered = new FileJournal(path)
  assert.deepEqual(recovered.events(), events)
  assert.deepEqual(recovered.outbox(), journal.outbox())
  assert.equal(recovered.view().eventCount, 2)
})

test('appendBatch preserves prior retries, collapses exact duplicates, and treats empty batches as no-ops', async (t) => {
  const { journal, path } = tempJournal(t)
  const first = await journal.append(registerCommand(), actor)
  const secondCommand = missionCommand()
  const events = await journal.appendBatch(
    [registerCommand(), secondCommand, structuredClone(secondCommand)],
    [actor, actor, actor],
  )

  assert.deepEqual(events.map(event => event.id), [first.id, 'event-2', 'event-2'])
  assert.equal(journal.view().eventCount, 2)
  assert.equal(journal.outbox().length, 2)
  const bytesBefore = readFileSync(path, 'utf8')
  assert.deepEqual(await journal.appendBatch([], []), [])
  assert.equal(readFileSync(path, 'utf8'), bytesBefore)
})

test('appendBatch conflicts and actor length mismatches append nothing', async (t) => {
  const { journal, path } = tempJournal(t)
  const before = journal.view()

  await assert.rejects(journal.appendBatch(
    [registerCommand(), { ...registerCommand(), at: 99 }],
    [actor, actor],
  ), { code: 'idempotency-conflict' })
  await assert.rejects(journal.appendBatch([registerCommand()], []), { code: 'invalid-request' })
  await assert.rejects(journal.appendBatch([], [actor]), { code: 'invalid-request' })
  assert.equal(journal.view(), before)
  assert.equal(existsSync(path), false)
  assert.deepEqual(journal.outbox(), [])
})

test('failed durable batch writes roll back every event and allow a clean retry', async (t) => {
  class FaultyJournal extends FileJournal {
    private failNext = false

    failNextWrite(): void {
      this.failNext = true
    }

    protected override writeAndSync(line: string): void {
      if (this.failNext) {
        this.failNext = false
        appendFileSync(this.filePath, line.slice(0, 12), 'utf8')
        throw new Error('injected batch write failure')
      }
      super.writeAndSync(line)
    }
  }

  const dir = mkdtempSync(join(tmpdir(), 'vaf-journal-batch-fault-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'journal.jsonl')
  const journal = new FaultyJournal(path)
  await journal.append(registerCommand(), actor)
  const bytesBefore = readFileSync(path, 'utf8')
  const viewBefore = journal.view()
  const outboxBefore = journal.outbox()
  const commands = [missionCommand(), registerCommand('batch-third', 3)]

  journal.failNextWrite()
  await assert.rejects(journal.appendBatch(commands, [actor, actor]), /injected batch write failure/)
  assert.equal(readFileSync(path, 'utf8'), bytesBefore)
  assert.equal(journal.view(), viewBefore)
  assert.deepEqual(journal.outbox(), outboxBefore)

  const events = await journal.appendBatch(commands, [actor, actor])
  assert.deepEqual(events.map(event => event.id), ['event-2', 'event-3'])
  assert.deepEqual(new FileJournal(path).events(), journal.events())
})

test('post-write committed-unknown batches recover original identity without duplicate retries', async (t) => {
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

  const dir = mkdtempSync(join(tmpdir(), 'vaf-journal-post-write-batch-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'journal.jsonl')
  const journal = new PostWriteUnknownBatchJournal(path)
  await journal.append(registerCommand(), actor)
  const commands = [missionCommand(), registerCommand('batch-third', 3)]

  journal.armBatch()
  await assert.rejects(journal.appendBatch(commands, [actor, actor]), { code: 'committed-unknown' })
  assert.equal(journal.lookup(commands[0]!.id), undefined, 'the live command index remains stale')
  assert.equal(journal.view().eventCount, 1)

  const recovered = new FileJournal(path)
  const original = recovered.events()
  assert.deepEqual(original.map(event => event.commandId), [registerCommand().id, commands[0]!.id, commands[1]!.id])
  const bytesBeforeRetry = readFileSync(path, 'utf8')
  assert.deepEqual(await recovered.appendBatch(commands, [actor, actor]), original.slice(1))
  assert.equal(readFileSync(path, 'utf8'), bytesBeforeRetry)
  assert.deepEqual(recovered.events(), original)
})

test('post-write committed-unknown single appends reconcile on same-instance exact retry', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vaf-journal-post-write-single-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'journal.jsonl')
  const journal = new PostWriteUnknownJournal(path)
  await journal.append(registerCommand(), actor)
  const command = missionCommand()

  journal.arm()
  await assert.rejects(journal.append(command, actor), { code: 'committed-unknown' })
  assert.equal(journal.lookup(command.id), undefined, 'the live command index remains stale')
  assert.equal(journal.view().eventCount, 1)

  const recovered = new FileJournal(path)
  const original = recovered.events()
  const originalView = recovered.view()
  const bytesBeforeRetry = readFileSync(path, 'utf8')
  const retry = await journal.append(command, actor)

  assert.deepEqual(retry, original[1])
  assert.equal(readFileSync(path, 'utf8'), bytesBeforeRetry)
  assert.deepEqual(journal.events(), original)
  assert.deepEqual(journal.view(), originalView)
  assert.deepEqual(journal.lookup(command.id), original[1])
  assert.deepEqual(journal.outbox(), recovered.outbox())
})

test('post-write committed-unknown batches reconcile on same-instance exact retry', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vaf-journal-post-write-batch-retry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'journal.jsonl')
  const journal = new PostWriteUnknownJournal(path)
  await journal.append(registerCommand(), actor)
  const commands = [missionCommand(), registerCommand('batch-third', 3)]

  journal.arm()
  await assert.rejects(journal.appendBatch(commands, [actor, actor]), { code: 'committed-unknown' })
  assert.equal(journal.lookup(commands[0]!.id), undefined, 'the live command index remains stale')
  assert.equal(journal.view().eventCount, 1)

  const recovered = new FileJournal(path)
  const original = recovered.events()
  const originalView = recovered.view()
  const bytesBeforeRetry = readFileSync(path, 'utf8')
  const retry = await journal.appendBatch(commands, [actor, actor])

  assert.deepEqual(retry, original.slice(1))
  assert.equal(readFileSync(path, 'utf8'), bytesBeforeRetry)
  assert.deepEqual(journal.events(), original)
  assert.deepEqual(journal.view(), originalView)
  assert.deepEqual(journal.lookup(commands[0]!.id), original[1])
  assert.deepEqual(journal.lookup(commands[1]!.id), original[2])
  assert.deepEqual(journal.outbox(), recovered.outbox())
})

test('same-instance recovery rejects durable JSONL that is not an exact extension', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vaf-journal-post-write-tamper-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'journal.jsonl')
  const journal = new PostWriteUnknownJournal(path)
  await journal.append(registerCommand(), actor)
  const command = missionCommand()

  journal.arm()
  await assert.rejects(journal.append(command, actor), { code: 'committed-unknown' })
  const records = readFileSync(path, 'utf8').trimEnd().split('\n')
  const durable = JSON.parse(records[1]!) as VafEvent
  const altered = {
    ...durable,
    payload: { ...durable.payload, objective: 'Tampered but valid' },
  } as VafEvent
  const { hash: _hash, ...unsigned } = altered
  records[1] = canonicalJson({ ...unsigned, hash: hashEvent(unsigned) })
  writeFileSync(path, records.join('\n') + '\n', 'utf8')
  const tamperedBytes = readFileSync(path, 'utf8')
  const staleView = journal.view()

  await assert.rejects(journal.append(command, actor), { code: 'journal-corrupt' })
  assert.equal(readFileSync(path, 'utf8'), tamperedBytes)
  assert.equal(journal.view(), staleView)
  assert.equal(journal.lookup(command.id), undefined)
})

test('single append preserves the persistEvent subclass hook', async () => {
  class HookJournal extends InMemoryJournal {
    persisted = 0

    protected override persistEvent(event: VafEvent, line: string): void {
      this.persisted += 1
      super.persistEvent(event, line)
    }
  }

  const journal = new HookJournal()
  await journal.append(registerCommand(), actor)
  assert.equal(journal.persisted, 1)
  assert.equal(journal.view().eventCount, 1)
})


