import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const script = 'scripts/probe-mesh-host.mjs'
const ids = Array.from({ length: 11 }, (_, i) => 'H' + String(i + 1).padStart(2, '0'))

function run(cwd, ...args) {
  const child = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', timeout: 120_000 })
  assert.ifError(child.error)
  assert.ok(child.stdout.startsWith('{'), child.stderr)
  return { report: JSON.parse(child.stdout), exit: child.status }
}

test('missing fixture never falls back to the parent DSH or counts as a behavior failure', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'mesh-host-test-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  mkdirSync(join(cwd, 'scripts'))
  copyFileSync(join(root, script), join(cwd, script))
  const { report, exit } = run(cwd)
  assert.equal(exit, 2)
  assert.deepEqual(report.results.map(r => r.id), ids)
  for (const row of report.results) {
    assert.equal(row.status, 'blocked')
    assert.equal(row.probeStatus, 'blocked')
    assert.equal(row.version.dsh, null)
    assert.ok(row.reason)
    assert.deepEqual(row.events, [])
  }
})

test('a linked fixture module tree is rejected before resolving any package through it', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'mesh-host-link-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  const fixture = 'tests/integration/mesh'
  mkdirSync(join(cwd, 'scripts'))
  copyFileSync(join(root, script), join(cwd, script))
  mkdirSync(join(cwd, fixture), { recursive: true })
  copyFileSync(join(root, fixture, 'package-lock.json'), join(cwd, fixture, 'package-lock.json'))
  const outside = join(cwd, 'outside')
  mkdirSync(outside)
  symlinkSync(outside, join(cwd, fixture, 'node_modules'), 'junction')
  const { report, exit } = run(cwd, '--id', 'H03')
  assert.equal(exit, 2)
  assert.equal(report.results[0].status, 'blocked')
  assert.match(report.results[0].reason, /outside isolated fixture/i)
})

test('locked offline matrix keeps native counterexamples, partial controls and real sequence numbers', async () => {
  const { report, exit } = run(root)
  assert.equal(exit, 1)
  const { validateReport } = await import('../../scripts/probe-mesh-host.mjs')
  validateReport(report)
  const rows = Object.fromEntries(report.results.map(r => [r.id, r]))
  assert.deepEqual(Object.keys(rows), ids)
  for (const row of report.results) {
    assert.equal(row.version.dsh, '0.4.0-alpha.1')
    assert.equal(row.priority, row.id < 'H10' ? 'P0' : 'P1')
    assert.ok(row.command.endsWith('--id ' + row.id))
    assert.ok(row.limits.length > 0)
    assert.ok(['fail', 'unverified'].includes(row.status), JSON.stringify(row))
    if (row.id !== 'H08') assert.ok(row.events.length)
    for (const event of row.events) assert.ok(event.session && event.type && Number.isSafeInteger(event.seq))
  }
  assert.equal(rows.H01.status, 'fail')
  assert.ok(rows.H01.evidence.statusChanges > 0)
  assert.ok(rows.H01.evidence.providerDiskSeq > rows.H01.evidence.beforeSeq)
  assert.ok(rows.H01.events.some(e => e.type === 'step/start'))
  assert.ok(rows.H02.evidence.rawChunks > 0 && rows.H02.evidence.frames > 0)
  assert.equal(rows.H03.evidence.distinctWorkspaces, true)
  assert.ok(rows.H04.evidence.acceptedAfterRevoke > 0)
  for (const id of ['H04', 'H10']) {
    const { evidence, events } = rows[id]
    assert.ok(events.some(e => e.type === 'agent/inbox/spliced' && e.seq === evidence.acceptedSeq &&
      e.session === evidence.recipientSession))
    assert.equal(new Set(events.map(e => e.session)).size, 2)
  }
  assert.ok(rows.H05.evidence.attempts >= 2)
  assert.equal(rows.H05.evidence.blockedBodies, rows.H05.evidence.middlewareBodies)
  assert.ok(rows.H05.evidence.middlewareBodies > 0)
  assert.equal(rows.H05.evidence.providerBodies, 0)
  assert.equal(rows.H06.evidence.peak, 2)
  const capacity = rows.H06.evidence
  assert.equal(capacity.childRequests, 2)
  assert.ok(capacity.rootRequests > 0)
  assert.equal(capacity.rootStepSeqs.length, capacity.rootRequests)
  assert.equal(capacity.requests, capacity.rootRequests + capacity.childRequests)
  assert.equal(rows.H06.evidence.limitRefusals, 1)
  assert.equal(new Set(rows.H06.events.map(e => e.session)).size, 2)
  assert.ok(rows.H07.evidence.lateRequests > 0)
  assert.equal(rows.H08.evidence.remoteDenied, true)
  assert.equal(rows.H08.evidence.revokedReadHidden, true)
  assert.equal(rows.H08.status, 'unverified')
  assert.equal(rows.H09.evidence.followBody, true)
  assert.equal(rows.H09.evidence.historyBody, true)
  assert.equal(rows.H09.evidence.replayBody, true)
  assert.ok(rows.H09.evidence.pages > 1)
  assert.equal(rows.H09.evidence.revokedCursorDenied, true)
  assert.equal(rows.H09.evidence.refreshRequests, 0)
  assert.equal(rows.H10.evidence.deliveries, 1)
  assert.equal(rows.H11.evidence.unconfirmed, true)
  assert.equal(rows.H11.evidence.visible, 1)
  assert.doesNotMatch(JSON.stringify(report), /T2-ORIGINAL|T4-BOARD-BODY|PRIVATE-MESSAGE|PRIVATE-BODY/)

  for (const mutate of [
    r => {
      const row = r.results[1]
      Object.assign(row.evidence, { rawChunks: 0, frames: 0, dispatches: 0, deliveries: 0 })
      Object.assign(row, { status: 'unverified', probeStatus: 'pass', reason: r.results[2].reason })
    },
    r => { r.results[9].evidence.notifications = 0 },
    r => { r.results[9].evidence.receiptsMatch = false },
    r => { r.results[5].evidence.servedChildren = 1 },
    r => { r.results[5].evidence.requests = r.results[5].evidence.childRequests },
    r => { r.results[5].evidence.rootStepSeqs = [] },
    ...[3, 9].map(i => r => {
      const { events, evidence } = r.results[i]
      evidence.acceptedSeq = events.find(e => e.session === evidence.recipientSession &&
        e.type === 'agent/inbox/spliced' && e.seq !== evidence.acceptedSeq).seq
    }),
    r => { r.results[3].events = r.results[3].events.filter(e => !e.acceptedFrom) },
    r => { r.results[4].events = r.results[4].events.filter(e => e.type !== 'assistant/attempt') },
    r => { r.results[4].events = r.results[4].events.filter(e => e.type !== 'tool/result') },
    r => { r.results[4].evidence.providerRequests = 1 },
    r => { r.results[4].evidence.attempts = 1 },
    r => {
      const replay = r.results[4]
      Object.assign(replay.evidence, { attempts: 0, middlewareBodies: 0, blockedBodies: 0,
        blockedAttempts: 0, providerRequests: 0, providerBodies: 0 })
      Object.assign(replay, { status: 'unverified', probeStatus: 'pass', reason: r.results[2].reason })
    },
    r => { r.results[5].evidence.completed = 1 },
    r => { r.results[5].events = r.results[5].events.filter(e => e.type !== 'turn/end') },
    r => { r.results[9].evidence.sameReceipt = false },
    r => { r.results[9].events = r.results[9].events.filter(e => e.type !== 'tool/result') },
    r => { r.results[3].layer = 'dsh' },
    r => { r.upstreamPrototype = 'pass' },
    r => { for (const row of r.results) row.version.lockSha256 = '0'.repeat(64) },
    r => { r.results[0].status = 'pass' },
    r => { r.results[7].status = 'pass' },
    r => { r.results[1].status = 'unverified' },
    r => { r.results[2].version.dsh = '0.2.3-alpha.4' },
    r => { r.results[2].version.lockSha256 = '0'.repeat(64) },
    r => { r.results[2].version.skipped = true },
    r => { r.skipped = true },
    r => { r.results[3].skipped = true },
    r => { r.results[3].evidence.acceptedSeq = 9999 },
    r => { r.results[4].events = [] },
    r => { r.results[4].evidence.attempts = 0 },
    r => { r.results[5].evidence.limitRefusals = 0 },
    r => { r.results[5].events = r.results[5].events.slice(0, 1) },
    r => { r.results[5].evidence.peak = -1 },
    r => { r.results[6].events[0].seq = null },
    r => { r.results[6].events = [] },
    r => { delete r.results[8].evidence.followBody },
    r => { r.results[8].evidence.pages = 0 },
    r => { r.results[9].evidence.recipientSession = 'no-such-session' },
    r => { r.results[10].events[0].type = 'unrelated' },
    r => { r.results[9] = r.results[10] },
    r => { r.results.pop() },
    ...['id', 'priority', 'command', 'version', 'status', 'events', 'evidence', 'limits', 'reason']
      .map(field => r => { delete r.results[0][field] }),
  ]) {
    const changed = structuredClone(report)
    mutate(changed)
    assert.throws(() => validateReport(changed), undefined, String(mutate))
  }

  assert.equal(report.upstreamPrototype, 'unverified')
  for (const id of ['H01', 'H02']) assert.match(rows[id].limits, /without a custody policy/)
  for (const row of report.results) {
    const adapter = ['H04', 'H05', 'H06', 'H07', 'H10'].includes(row.id)
    assert.equal(row.layer, adapter ? 'mesh-adapter' : row.id === 'H08' ? 'fixture-rpc' : 'dsh')
    assert.equal(row.probeStatus, ['H03', 'H06', 'H08', 'H10', 'H11'].includes(row.id) ? 'pass' : 'fail')
    assert.equal(row.status, row.probeStatus === 'pass' ? 'unverified' : 'fail')
  }
  for (const id of ['H04', 'H10']) {
    const { evidence, events } = rows[id]
    const insert = events.find(e => e.session === evidence.recipientSession && e.seq === evidence.acceptedSeq)
    assert.notEqual(insert.acceptedFrom, evidence.recipientSession)
    assert.ok(events.some(e => e.session === insert.acceptedFrom && e.type === 'tool/call'))
    assert.equal(evidence.notifications, 1)
    assert.equal(evidence.receiptsMatch, true)
  }
  const replay = rows.H05.evidence
  assert.ok(rows.H05.events.some(e => e.seq === replay.readSeq && e.type === 'tool/result'))
  assert.equal(replay.blockedAttempts, replay.attempts)
  assert.equal(replay.providerRequests, 0)
  assert.equal(rows.H06.evidence.completed, 2)
  assert.equal(rows.H06.evidence.servedChildren, 2)
  assert.equal(rows.H10.evidence.sameReceipt, true)
})

test('individual probe reruns exactly its own entry point', () => {
  const { report, exit } = run(root, '--id', 'H07')
  assert.equal(exit, 1)
  assert.deepEqual(report.results.map(r => r.id), ['H07'])
  assert.equal(report.results[0].status, 'fail')
})
