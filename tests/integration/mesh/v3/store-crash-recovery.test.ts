import assert from 'node:assert/strict'
import { fork, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { AuthorityStore, type StorePlan } from '../../../../src/mesh/v3/store.ts'

const cost = { tokens: 6, microUsd: 6, requests: 1 }
const zero = { tokens: 0, microUsd: 0, requests: 0 }
const open = (file: string) => new AuthorityStore(file, { authorize: () => true })

function plan(workId: string, attemptId: string): StorePlan {
  return {
    work: [{ workId, rev: 1 }], attemptId, audience: 'team', payloadDigest: 'digest',
    route: 'test', priceVersion: 'p', outputLimit: 3, max: cost, unheldMandatoryTail: zero,
    expiry: 4_000_000_000_000,
  }
}

function setup(t: TestContext) {
  const dir = mkdtempSync(join(process.cwd(), '.d3-wal-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
  const file = join(dir, 'authority.db')
  const db = open(file)
  db.createRun({
    runId: 'r', repoKey: 'repo', baseline: 'base', target: 'target', policyVersion: 'v1',
    budget: { tokens: 10, microUsd: 10, requests: 2 },
    criteria: [{ criterionId: 'check', weight: 1, checks: ['test'] }],
  })
  for (const workId of ['a', 'b']) {
    const { rev, epoch } = db.getRun('r')
    db.addWork('r', { workId, scope: 'team', writes: [{ path: workId }] }, rev, epoch)
  }
  db.close()
  return file
}

// Start an independent connection, then rendezvous after both writers read the same run revision.
function writer(file: string, workId: string, id: string, mode: string) {
  const db = open(file)
  const { rev, epoch } = db.getRun('r')
  const submit = (expected: number) => db.admitPlan('r', plan(workId, id), expected, epoch, 'op-' + id)
  process.once('message', () => {
    let result: string
    try {
      try {
        submit(rev)
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes('revision-conflict')) throw error
        submit(db.getRun('r').rev)
      }
      result = 'reserved'
      if (mode !== 'race') {
        db.markDispatching(id)
        if (mode === 'unknown') db.markUnknown(id)
        // Parent terminates us without a close, checkpoint or process exit handler.
        setInterval(() => {}, 60_000)
        process.send!('in-flight')
        return
      }
    } catch (error) {
      result = error instanceof Error ? error.message : 'unexpected'
    }
    db.close()
    process.send!(result)
  })
  process.send!('ready')
}

function child(t: TestContext, file: string, workId: string, id: string, mode: string) {
  const proc = fork(fileURLToPath(import.meta.url), ['writer', file, workId, id, mode], {
    silent: true, execArgv: ['--import', 'tsx/esm'],
  })
  t.after(async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      const exit = once(proc, 'exit')
      proc.kill('SIGKILL')
      await exit
    }
  })
  return proc
}

function message(proc: ChildProcess) {
  return new Promise<string>((resolve, reject) => {
    const onExit = () => reject(new Error('writer exited before rendezvous'))
    proc.once('exit', onExit)
    proc.once('message', (value: string) => {
      proc.off('exit', onExit)
      resolve(value)
    })
  })
}

if (process.argv[2] === 'writer') {
  writer(process.argv[3], process.argv[4], process.argv[5], process.argv[6])
} else {
  for (const sameWork of [true, false]) {
    test('two SQLite processes race for ' + (sameWork ? 'one claim' : 'the last budget'), { timeout: 30_000 }, async t => {
      const file = setup(t)
      const writers = [child(t, file, 'a', 'x', 'race'), child(t, file, sameWork ? 'a' : 'b', 'y', 'race')]
      assert.deepEqual(await Promise.all(writers.map(message)), ['ready', 'ready'])
      const results = Promise.all(writers.map(message))
      const exits = Promise.all(writers.map(proc => once(proc, 'exit')))
      writers.forEach(proc => proc.send('go'))
      assert.deepEqual((await results).sort(), ['reserved', sameWork ? 'work-not-ready' : 'budget-exceeded'].sort())
      await exits
      const db = open(file)
      try {
        assert.deepEqual(db.getRun('r').held, cost)
        assert.equal(db.readAuthorizedEventsSince('r', { scopeId: 'all', generation: 1, audiences: ['team'] })
          .filter(e => e.type === 'reserved').length, 1)
      } finally {
        db.close()
      }
    })
  }

  for (const mode of ['dispatching', 'unknown']) {
    test('forced exit at ' + mode + ' preserves WAL, frozen hold and quarantine across restarts', { timeout: 30_000 }, async t => {
      const file = setup(t)
      const proc = child(t, file, 'a', 'x', mode)
      assert.equal(await message(proc), 'ready')
      const inflight = message(proc)
      proc.send('go')
      assert.equal(await inflight, 'in-flight')
      const exit = once(proc, 'exit')
      proc.kill('SIGKILL')
      await exit
      assert.ok(existsSync(file + '-wal'))
      const first = open(file)
      try {
        const { rev, epoch } = first.getRun('r')
        first.recoverInterrupted('r', rev, epoch)
        assert.equal(first.getAttempt('x').state, 'unknown')
      } finally {
        first.close()
      }
      const db = open(file)
      try {
        const { rev, epoch, held } = db.getRun('r')
        assert.deepEqual(held, cost)
        assert.equal(db.admitPlan('r', plan('a', 'x'), rev, epoch, 'op-x').receipt, 'unknown')
        assert.throws(() => db.admitPlan('r', plan('a', 'y'), rev, epoch, 'op-y'), /work-not-ready/)
        assert.throws(() => db.admitPlan('r', plan('b', 'z'), rev, epoch, 'op-z'), /budget-exceeded/)
        assert.throws(() => db.releaseHold('x'), /not-undispatched/)
        db.reconcileUnknown('x', { outcome: 'confirmed', usage: cost, evidence: 'audit-2' })
        assert.deepEqual(db.getRun('r').settled, cost)
        assert.deepEqual(db.getRun('r').held, zero)
        assert.equal(db.getAttempt('x').receipt, 'effect_confirmed')
        db.confirmDrained('x')
        const view = { scopeId: 'team', generation: 1, audiences: ['team'] }
        const cursor = db.readAuthorizedEventsSince('r', view).at(-1)!.cursor
        db.close()
        const reopened = open(file)
        try {
          assert.deepEqual(reopened.readAuthorizedEventsSince('r', view, cursor), [])
          assert.deepEqual(reopened.getRun('r').settled, cost)
        } finally {
          reopened.close()
        }
      } finally {
        db.close()
      }
    })
  }

  test('event failure rolls back every admission write on a WAL database', t => {
    const file = setup(t)
    const db = open(file)
    const audit = new DatabaseSync(file)
    try {
      assert.equal(audit.prepare('PRAGMA journal_mode').get()!.journal_mode, 'wal')
      audit.exec("CREATE TRIGGER abort_event BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'event-fault'); END")
      const before = db.getRun('r')
      const submit = () => db.admitPlan('r', plan('a', 'x'), before.rev, before.epoch, 'op-x')
      assert.throws(submit, /event-fault/)
      assert.deepEqual(db.getRun('r'), before)
      assert.equal(db.getWork('r', 'a').state, 'ready')
      for (const table of ['attempts', 'holds', 'leases', 'outbox', 'receipts']) {
        assert.equal(audit.prepare('SELECT count(*) AS n FROM ' + table).get()!.n, 0)
      }
      audit.exec('DROP TRIGGER abort_event')
      assert.equal(submit().state, 'reserved')
    } finally {
      audit.close()
      db.close()
    }
  })
}
