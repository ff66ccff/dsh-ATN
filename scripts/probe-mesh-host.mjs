import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const fixture = join(root, 'tests/integration/mesh')
const script = 'scripts/probe-mesh-host.mjs'
const dsh = '0.4.0-alpha.1'
const cordis = '4.2.2-alpha.3'
const schema = 'mesh-host-probes/v2'
const upstreamPrototype = 'unverified'

// Each predicate describes a bounded observation. A counterexample can refute the
// requirement, but none of these controls alone proves an entire host contract.
const admission = {
  counts: 'beforeSeq providerDiskSeq statusChanges claims steps pending rawChunks frames deliveries dispatches ownedDeliveries',
  flags: 'running explicitAtomicApi',
  control: e => e.ownedDeliveries === 1,
}
const specs = {
  H01: {
    ...admission, entry: 'Agent.wake / agent/status / session-checkpoint-policy / JSONL',
    satisfied: (e, events) => !e.statusChanges && !e.running && !e.claims && !events.length &&
      e.providerDiskSeq === e.beforeSeq && e.pending === 1 && !e.steps && !e.deliveries,
    failure: 'The unread turn changed public state or the durable prefix.',
    limits: 'Native queue without a custody policy. The baseline measures public effects. Explicit runAtomicTurn and joint commit were not exercised.',
  },
  H02: {
    ...admission, entry: 'llm/stream / agent/assistant-stream / tools/execute',
    satisfied: (e, events) => !e.rawChunks && !e.frames && !e.dispatches && !e.deliveries &&
      !events.some(event => ['assistant/message', 'assistant/attempt', 'tool/call', 'tool/result'].includes(event.type)),
    failure: 'The native queue published an unread response to a listener, Session or recipient.',
    limits: 'Native queue without a custody policy. Split text and tool reference only. Private collection, malformed batches and diagnostics need upstream coverage.',
  },
  H03: {
    entry: 'WorkspaceRegistry.resolveBySession / Subagents.rootOf',
    flags: 'distinctWorkspaces duplicateDenied detached rebound',
    satisfied: e => e.distinctWorkspaces && e.duplicateDenied && e.detached && e.rebound,
    failure: 'Same-directory workspace ownership did not survive conflict or reattachment.',
    limits: 'Two live roots only. Descendant binding and invalidation at commit require a host binding version.',
  },
  H04: {
    layer: 'mesh-adapter', entry: 'subagent/start / Subagents.sendMessage / agent/inbox/spliced / agent/inbox/inserted',
    counts: 'revokedAt activations acceptedAfterRevoke firstAcceptedAt notifications', flags: 'receiptsMatch',
    control: e => e.activations === 2 && e.revokedAt > 0 &&
      (e.acceptedAfterRevoke ? e.firstAcceptedAt > e.revokedAt : e.firstAcceptedAt === 0),
    satisfied: e => e.acceptedAfterRevoke === 0 && e.notifications === 0 && e.receiptsMatch,
    failure: 'B reached the restored A inbox after revocation at the second public start.',
    limits: 'T2 adapter with a fixture grant. Callback ticks are local order. This does not isolate host responsibility or exercise a private commit barrier.',
  },
  H05: {
    layer: 'mesh-adapter', entry: 'MeshRuntime.assertModelRequest / llm/stream / Script.stream',
    counts: 'revokedAt readSeq attempts middlewareBodies blockedAttempts blockedBodies providerRequests providerBodies',
    control: e => e.revokedAt > 0 && e.attempts >= 2 && e.attempts === e.blockedAttempts + e.providerRequests &&
      e.middlewareBodies <= e.attempts && e.blockedBodies <= e.middlewareBodies &&
      e.blockedBodies <= e.blockedAttempts && e.providerBodies <= e.providerRequests,
    satisfied: e => !e.middlewareBodies && !e.providerBodies,
    failure: 'Revoked history reached request middleware or the provider.',
    limits: 'Active history and a queued recheck. Provider blocking is separate from pre-assembly authorization, summaries and cold recovery.',
  },
  H06: {
    layer: 'mesh-adapter', entry: 'MeshRuntime.invite / Subagents.capacityOf / Script.stream',
    counts: 'contenders admitted limitRefusals peak occupied starts requests childRequests rootRequests servedChildren completed',
    control: e => e.contenders === 2 && e.admitted + e.limitRefusals === e.contenders &&
      e.starts > 0 && e.completed === e.starts && e.servedChildren === e.starts &&
      e.requests === e.childRequests + e.rootRequests,
    satisfied: e => e.admitted === 1 && e.limitRefusals === 1 && e.peak === 2 && e.occupied === 2 &&
      e.starts === 2 && e.childRequests === 2,
    failure: 'The root and descendant did not share the last available child slot.',
    limits: 'Only child slots are capped. Dispatch counts include root work through settlement. Host budgets for requests, tokens, retries, auxiliary routes and deadlines are unverified.',
  },
  H07: {
    layer: 'mesh-adapter', entry: 'Agent.cancel / Subagents.drainDescendants / Agent.wake',
    counts: 'beforeSeq lateRequests', flags: 'drained',
    control: e => e.drained,
    satisfied: (e, events) => !e.lateRequests && !events.length,
    failure: 'A retained child settlement started root work after drain.',
    limits: 'One live root without new input. Persistent run closure, restart and concurrent roots require upstream coverage.',
  },
  H08: {
    layer: 'fixture-rpc', entry: 'Connection /api / TypertGateway / fixture meshObserver.snapshot',
    counts: 'ownerContacts', flags: 'remoteDenied apiDenied readerDenied unboundDenied stableWire revokedReadHidden staleDenied',
    control: e => e.ownerContacts === 1,
    satisfied: e => e.remoteDenied && e.apiDenied && e.readerDenied && e.unboundDenied && e.stableWire &&
      e.revokedReadHidden && e.staleDenied,
    failure: 'The fixture RPC exposed hidden data or admitted an ineligible viewer.',
    limits: 'Synthetic Peer origins and login epochs. No physical local-login proof. Pure RPC produces no Session sequence.',
  },
  H09: {
    entry: 'TypertGateway / SessionController.events / SessionController.follow',
    counts: 'cursor pages refreshRequests', flags: 'sameCut revokedCursorDenied historyBody replayBody followBody followProjection',
    control: (e, events) => e.pages > 1 && e.cursor === events.at(-1)?.seq && events.some(event => event.type === 'team/task'),
    satisfied: e => e.sameCut && e.revokedCursorDenied && !e.historyBody && !e.replayBody &&
      !e.followBody && !e.followProjection && !e.refreshRequests,
    failure: 'A session reader saw disabled board data, reused a revoked cursor, received an inconsistent cut or started work.',
    limits: 'Session grant with a disabled Team board under the proposed Mesh policy. Fixed-cut pages, cursor revocation and passive opening only. Live revocation and migration caches are unverified.',
  },
  H10: {
    layer: 'mesh-adapter', entry: 'MeshRuntime.send / Subagents.sendMessage / agent/inbox/spliced / agent/inbox/inserted',
    counts: 'attempts deliveries notifications', flags: 'receiptsMatch sameReceipt originalOnly conflict',
    control: e => e.attempts === 3,
    satisfied: e => e.deliveries === 1 && e.notifications === 1 && e.receiptsMatch &&
      e.sameReceipt && e.originalOnly && e.conflict,
    failure: 'The same-key retry failed to preserve one delivery, its receipt or conflict detection.',
    limits: 'Explicit fixture key in one runtime. Cross-process request identity, concurrent replay and durable deduplication are unverified.',
  },
  H11: {
    entry: 'AgentTeams.createTask / session/flush / JSONL',
    counts: 'injections visible persisted', flags: 'unconfirmed',
    control: (e, events) => e.injections > 0 && events.filter(event => event.type === 'team/task').length === e.persisted,
    satisfied: e => e.unconfirmed && e.visible === 1 && e.persisted === 1,
    failure: 'The injected flush failure did not leave exactly one visible, unconfirmed task.',
    limits: 'One rejecting flush listener alongside JSONL, followed by a successful flush. A readable revision is not a durable key proof. Crash and reconciliation require upstream coverage.',
  },
}
const ids = Object.keys(specs)
const fields = names => names ? names.split(' ') : []
const integer = n => Number.isSafeInteger(n) && n >= 0

function observation(id, evidence, events) {
  const spec = specs[id]
  const counts = fields(spec.counts)
  const flags = fields(spec.flags)
  const delivery = id === 'H04' || id === 'H10'
  const extra = delivery ? ['recipientSession', 'acceptedSeq'] : id === 'H06' ? ['rootStepSeqs'] : []
  assert.deepEqual(Object.keys(evidence).sort(), [...counts, ...flags, ...extra].sort(), id + ' evidence fields')
  for (const key of counts) assert.ok(integer(evidence[key]), id + ' ' + key)
  for (const key of flags) assert.equal(typeof evidence[key], 'boolean', id + ' ' + key)
  assert.ok(Array.isArray(events))
  const last = new Map()
  for (const event of events) {
    const { session, seq, type, acceptedFrom } = event
    if (delivery && acceptedFrom !== undefined) {
      assert.deepEqual(event, { session: evidence.recipientSession, seq, type: 'agent/inbox/spliced', acceptedFrom })
      assert.ok(typeof acceptedFrom === 'string' && acceptedFrom && acceptedFrom !== session)
    } else assert.deepEqual(event, { session, seq, type })
    assert.ok(typeof session === 'string' && session && typeof type === 'string' && type)
    assert.ok(integer(seq) && seq > (last.get(session) ?? -1), id + ' event order')
    last.set(session, seq)
  }
  if (delivery) {
    const { recipientSession, acceptedSeq } = evidence
    assert.equal(last.size, 2)
    assert.ok(last.has(recipientSession))
    const insertions = events.filter(e => e.acceptedFrom)
    assert.equal(insertions.length, evidence.acceptedAfterRevoke ?? evidence.deliveries)
    if (evidence.receiptsMatch) assert.equal(insertions.length, evidence.notifications)
    assert.equal(acceptedSeq, insertions[0]?.seq ?? null)
    const sender = events.filter(e => e.session !== recipientSession)
    assert.ok(insertions.every(e => e.acceptedFrom === sender[0].session))
    assert.ok(sender.some(e => e.type === 'tool/call'))
    if (id === 'H10') assert.ok(sender.filter(e => e.type === 'tool/result').length >= evidence.attempts)
  } else if (id === 'H03') {
    assert.ok(last.has('first') && last.has('second'))
  } else if (id === 'H05') {
    assert.equal(last.size, 1)
    assert.ok(events.some(e => e.seq === evidence.readSeq && e.type === 'tool/result'))
    const after = events.filter(e => e.seq > evidence.readSeq)
    assert.ok(after.some(e => e.type === 'turn/start'))
    assert.equal(after.filter(e => e.type === 'assistant/attempt').length, evidence.blockedAttempts)
    assert.equal(after.filter(e => e.type === 'assistant/message').length, evidence.providerRequests)
  } else if (id === 'H06') {
    assert.equal(last.size, evidence.starts)
    assert.equal(events.filter(e => e.type === 'step/start').length, evidence.childRequests)
    const rootSteps = evidence.rootStepSeqs
    assert.ok(Array.isArray(rootSteps) && !last.has('root'))
    assert.equal(rootSteps.length, evidence.rootRequests)
    assert.ok(rootSteps.every((seq, i) => integer(seq) && (!i || seq > rootSteps[i - 1])))
    for (const session of last.keys()) {
      const child = events.filter(e => e.session === session)
      assert.ok(child.some(e => e.type === 'step/start') && child.some(e => e.type === 'turn/end'))
    }
  } else if (id === 'H08') assert.equal(events.length, 0)
  else if (['H01', 'H02', 'H07'].includes(id)) {
    events.forEach((event, i) => assert.equal(event.seq, evidence.beforeSeq + 1 + i))
    if (id === 'H07') {
      if (evidence.lateRequests) assert.ok(events.some(e => e.type === 'step/start'))
    } else {
      assert.equal(events.filter(e => e.type === 'step/start').length, evidence.steps)
      assert.ok(evidence.providerDiskSeq <= (events.at(-1)?.seq ?? evidence.beforeSeq))
    }
  } else assert.ok(events.length > 0, id + ' missing Session trace')
  if (spec.control) assert.ok(spec.control(evidence, events), id + ' control not reached')
  const ok = spec.satisfied(evidence, events)
  return {
    status: ok ? 'unverified' : 'fail', probeStatus: ok ? 'pass' : 'fail',
    reason: ok ? 'The bounded control passed. The full requirement remains unverified.' : spec.failure,
    evidence, events,
  }
}

function metadata(id) {
  assert.ok(ids.includes(id), 'unknown requirement')
  const { layer = 'dsh', entry, limits } = specs[id]
  return { id, priority: id < 'H10' ? 'P0' : 'P1', layer, command: 'node ' + script + ' --id ' + id, entry, limits }
}

function unavailable(status, reason) {
  assert.ok(status === 'blocked' || status === 'unverified')
  assert.ok(typeof reason === 'string' && reason.trim())
  return { status, probeStatus: status, reason, events: [], evidence: {} }
}

function matrix(scope) {
  assert.ok(scope === 'all' || ids.includes(scope), 'expected H01 through H11')
  return scope === 'all' ? ids : [scope]
}

export function validateReport(report) {
  assert.deepEqual(report, { schema, scope: report.scope, upstreamPrototype, results: report.results })
  assert.deepEqual(report.results.map(row => row.id), matrix(report.scope))
  let digest
  for (const row of report.results) {
    const { id, version, probeStatus } = row
    assert.deepEqual(version, report.results[0].version)
    assert.match(version.node, /^v\d+\.\d+\.\d+$/)
    const executed = probeStatus === 'pass' || probeStatus === 'fail'
    if (version.dsh === null) {
      assert.equal(probeStatus, 'blocked')
      assert.deepEqual(version, { node: version.node, dsh: null, cordis: null, lockSha256: null })
    } else {
      digest ??= fixtureLock().lockSha256
      assert.deepEqual(version, { node: version.node, dsh, cordis, lockSha256: digest })
    }
    assert.deepEqual(row, {
      ...metadata(id), version,
      ...executed ? observation(id, row.evidence, row.events) : unavailable(probeStatus, row.reason),
    })
  }
}

function fixtureLock() {
  const lockText = readFileSync(join(fixture, 'package-lock.json'), 'utf8').replaceAll('\r\n', '\n')
  return { packages: JSON.parse(lockText).packages, lockSha256: createHash('sha256').update(lockText).digest('hex') }
}

function checkFixture() {
  const expected = join(realpathSync(root), 'tests/integration/mesh/node_modules')
  const modules = realpathSync(join(fixture, 'node_modules')) + sep
  assert.ok(modules === expected + sep, 'outside isolated fixture')
  const { packages, lockSha256 } = fixtureLock()
  for (const [path, pkg] of Object.entries(packages)) {
    if (!path || pkg.optional) continue
    const file = realpathSync(join(fixture, path, 'package.json'))
    assert.ok(file.startsWith(modules), 'outside isolated fixture')
    const installed = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(installed.version, pkg.version, path)
    if (path.includes('@deepseek-ai/dsh-')) assert.equal(pkg.version, dsh, path)
  }
  assert.equal(packages['node_modules/@deepseek-ai/dsh-agent-loop'].version, dsh)
  assert.equal(packages['node_modules/@deepseek-ai/cordis'].version, cordis)
  return { node: process.version, dsh, cordis, lockSha256 }
}

function execute(id) {
  // The parent owns cleanup even when a timed-out worker cannot run its own finally block.
  const home = mkdtempSync(join(tmpdir(), 'mesh-host-worker-'))
  let child
  try {
    child = spawnSync(process.execPath, ['--import', 'tsx/esm', script, '--worker', id], {
      cwd: root, encoding: 'utf8', timeout: 30_000, windowsHide: true,
      env: { SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home, TMP: home, TEMP: home, TMPDIR: home },
    })
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  }
  if (child.error || child.status !== 0) {
    const code = child.error?.code ?? child.stderr.match(/ERR_[A-Z_]+/)?.[0] ?? 'worker-exit-' + child.status
    const missing = ['ERR_MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED'].includes(code)
    return unavailable(missing ? 'blocked' : 'unverified', 'No complete observation (' + code + ')')
  }
  try {
    const result = JSON.parse(child.stdout)
    const { evidence, events } = result
    assert.deepEqual(result, { evidence, events })
    return observation(id, evidence, events)
  } catch {
    return unavailable('unverified', 'Incomplete evidence or control. Rerun the worker to diagnose.')
  }
}

function run(scope) {
  let version
  let blocked
  try {
    version = checkFixture()
  } catch (error) {
    version = { node: process.version, dsh: null, cordis: null, lockSha256: null }
    const reason = error.message === 'outside isolated fixture' ? error.message : error.code ?? 'invalid lock'
    blocked = unavailable('blocked', 'Missing or mismatched isolated fixture (' + reason +
      '). Run npm ci --ignore-scripts --prefix tests/integration/mesh')
  }
  return { schema, scope, upstreamPrototype,
    results: matrix(scope).map(id => ({ ...metadata(id), version, ...blocked ?? execute(id) })) }
}

if (import.meta.main) {
  const [mode, arg, ...extra] = process.argv.slice(2)
  if (mode === '--worker') {
    metadata(arg)
    checkFixture()
    const { probe } = await import('../tests/integration/mesh/host-probes.ts')
    console.log(JSON.stringify(await probe(arg)))
  } else {
    try {
      assert.ok(mode === undefined || (['--id', '--verify'].includes(mode) && arg && !extra.length),
        'Usage: node ' + script + ' [--id H01 | --verify report.json]')
      const report = mode === '--verify' ? JSON.parse(readFileSync(arg, 'utf8')) : run(arg ?? 'all')
      validateReport(report)
      if (mode !== '--verify') {
        console.log(JSON.stringify(report, null, 2))
        process.exitCode = report.results.some(row => row.status === 'fail') ? 1
          : report.results.every(row => row.status === 'pass') ? 0 : 2
      }
    } catch (error) {
      console.error(error.message)
      process.exitCode = 2
    }
  }
}
