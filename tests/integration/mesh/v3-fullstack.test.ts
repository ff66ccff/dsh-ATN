import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import { LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { Session } from '@deepseek-ai/dsh-session-store'
import { act } from 'react'
import { tsImport } from 'tsx/esm/api'
import { bootKernel, createHostAgent } from '../../fixtures/kernel.ts'
import { meshV3Cases, runMeshV3Conformance, type MeshV3Observations } from '../../../conformance/mesh/v3.mjs'
import {
  AuthorityStore, MeshV3Snapshot, MeshV3Frame, MeshV3ControlCommand, MeshV3WireCommand,
  MeshV3WireSnapshot, MeshV3WireFrame, MeshV3ControlResult, readMeshRequest,
  Rat, solveDinkelbachOptimal, solveOptimalContextChunks, selectEdgeTransport, evaluateCascade,
  evaluateCrossFamilyReview, compareRates, rejectWastefulFanout, type MeshV3Options,
} from '../../../src/mesh/v3/index.ts'

const git = (cwd: string, ...args: string[]) => execFileSync('git',
  ['-c', 'core.hooksPath=/dev/null', '-c', 'core.autocrlf=false', ...args],
  { cwd, encoding: 'utf8', windowsHide: true, stdio: 'pipe' }).trim()
const criteria = [{ id: 'base', weight: 2 }, { id: 'derived', weight: 3 }, { id: 'independent', weight: 5 }]
const max = { tokens: 3000, microUsd: 12000, requests: 1 }
const price = { priceVersion: 'p1', p_u: 2, p_h: 1, p_w: 3, p_o: 4, referenceP0: 2 }
const zero = { tokens: 0, microUsd: 0, requests: 0 }
const r = (a: number, b = 1) => new Rat(a, b)
const n = (value: Rat) => Number(value.n) / Number(value.d)
const usage = { inputTokens: 10, cacheReadTokens: 8, cacheWriteTokens: 2, outputTokens: 4,
  reasoningTokens: 1, totalTokens: 24 }

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

class Fixture extends LlmAdapter {
  answer: object = {}
  trace: string[] = []
  calls: GenerateOptions[] = []
  onPrepare = () => {}
  onStream = () => {}
  lost = false
  override async listModels(provider: string) {
    return ['flash', 'pro'].map(id => ({ provider, id, name: id }))
  }
  override async prepareCall(provider: string, model: string, signal?: AbortSignal) {
    this.trace.push('prepare')
    this.onPrepare()
    return super.prepareCall(provider, model, signal)
  }
  async *stream(request: GenerateOptions): AsyncGenerator<StreamChunk> {
    this.trace.push('stream')
    this.calls.push(request)
    this.onStream()
    if (this.lost) throw new Error('interrupted')
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: JSON.stringify(this.answer) } }
    yield { type: 'usage', usage }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function setup(t: TestContext, preferPro = false) {
  for (const name of ['api-gateway', 'client-connection', 'typert-protocol', 'agent-preset-registry', 'llm']) {
    assert.equal(createRequire(import.meta.url)('@deepseek-ai/dsh-' + name + '/package.json').version, '0.4.1-alpha.1')
  }
  const home = mkdtempSync(join(process.cwd(), '.d5-'))
  const repo = join(home, 'repo')
  const database = join(home, 'authority.db')
  mkdirSync(repo)
  git(repo, 'init', '-q')
  git(repo, 'config', 'user.name', 'fixture')
  git(repo, 'config', 'user.email', 'fixture@example.invalid')
  writeFileSync(join(repo, 'answer'), 'base')
  writeFileSync(join(repo, 'check'), 'frozen')
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'base')
  const base = git(repo, 'rev-parse', 'HEAD')
  const k = await bootKernel(home, { presets: true, config: { enableMeshV3: true, meshV3: { database } } })
  const { ctx } = k
  const db = new DatabaseSync(database)
  const data = await ctx.sessionData.create(SessionId('isolated'))
  const session = Session.fromData(data, { mode: 'create' })
  const detach = ctx.sessions.enter(session)
  ctx.sessions.announce(session)
  t.after(async () => {
    db.close()
    detach()
    await data.close()
    await ctx.fiber.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 4 })
  })
  await ctx.plugin(Connection)
  const model = new Fixture()
  ctx.llm.registerAdapter(['fixture'], model)
  model.answer = { type: 'edit', target: 'answer', baseObject: git(repo, 'rev-parse', 'HEAD:answer'),
    start: 0, end: 4, text: 'verified' }
  const agent = await createHostAgent({ ...k, scratch: repo }, 'root', 'mesh-v3')
  assert.ok(ctx.agentPresets.serviceFor(agent, 'meshV3Surface'))
  const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const other = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const grant = { subjectId: 'operator', origin: 'local', workspaceId: 'sandbox', cwd: realpathSync.native(repo),
    sessions: new Set(['root']), loginEpoch: 1, grantEpoch: 1 }
  const current = { loginEpoch: 1, grantEpoch: 1 }
  const listeners = new Set<() => void>()
  let checks = 0
  ctx.provide('meshV3Authority', {
    connectionOf(peer) { checks++; return peer === owner || peer === other ? grant : undefined },
    currentEpochs: () => current,
    watch(_peer, changed) { listeners.add(changed); return () => { listeners.delete(changed) } },
  })
  const flush = ctx.sessions.flush.bind(ctx.sessions)
  ctx.sessions.flush = async s => {
    const result = await flush(s)
    if (s === session && readMeshRequest((await s.readEvents()).at(-1)!)) model.trace.push('flushed')
    return result
  }
  const events: string[] = []
  const owned = new Map([['e1', { artifactId: 'source', version: 'v1', scope: 'sandbox', digest: 'd1' }]])
  const config: MeshV3Options = {
    workspaceId: 'sandbox', directory: home, session, budget: max, deadlineMs: Date.now() + 120000,
    policyVersion: 'policy1', minPass: r(1, 2), maxMissRisk: r(1, 10), calibrationPairs: 30,
    replay: { A: 8n, B0: 10n, s: 1n }, kind: 'public-mechanical',
    routes: (['flash', 'pro'] as const).map(tier => ({
      tier, route: { provider: 'fixture', family: 'deepseek', model: tier, maxOutputTokens: 512,
        disclosurePolicy: 'public-only', hiddenRetries: false },
      price: { ...price, routeId: tier }, max, pass: r(1, tier === 'pro' ? 1 : 2),
      missRisk: r(0), tokens: tier === 'pro' ? preferPro ? 120 : 400 : 100,
    })),
    targets: { answer: 'answer' }, checks: {
      files: ['check'], version: 'suite1',
      verify(root) {
        assert.equal(readFileSync(join(root, 'check'), 'utf8'), 'frozen')
        assert.notEqual(root, repo)
        return readFileSync(join(root, 'answer'), 'utf8') === 'verified'
      },
    },
    criteria: criteria.map(c => ({ criterionId: c.id, checkId: 'check', effectId: c.id, mandatory: true,
      dependsOn: c.id === 'derived' ? ['base'] : [] })),
    materials: [{ id: 'e1', text: 'synthetic public task', version: 'v1', family: 'deepseek', visibility: 'public' }],
    owned: () => owned,
    onEvent: e => events.push(e),
  }
  const run = ctx.meshV3.open(agent, config)
  assert.ok(ctx.get('meshV3Controls'), 'Gateway requires a mounted native service')
  const rpc = (method: string, args: object, peer = owner) => ctx.typertGateway.invoke({
    peer, namespace: 'meshv3', method, args: { sessionId: agent.id, ...args },
  })
  const snapshot = async (peer = owner) => MeshV3WireSnapshot.parse(await rpc('snapshot', {}, peer))
  const control = async (command: object, peer = owner) => MeshV3ControlResult.parse(await rpc('control', command, peer))
  const start = { sessionId: 'root', runId: '', expectedRev: 0, epoch: 1, opId: randomUUID(), type: 'start', args: { criteria } }
  const attempts = () => db.prepare('SELECT attemptId,state FROM attempts').all()
  const scalar = (sql: string) => Object.values(db.prepare(sql).get()!)[0]
  return { k, ctx, repo, db, database, model, run, agent, grant, current, listeners, checks: () => checks,
    owner, other, snapshot, control, rpc, start, scalar, attempts, base, events, config, owned }
}
type Host = Awaited<ReturnType<typeof setup>>
type View = ReturnType<typeof MeshV3WireSnapshot.parse>
function action(v: View, type: string, args: object = {}) {
  return { sessionId: 'root', runId: v.summary.runId, expectedRev: v.rev, epoch: v.epoch,
    opId: randomUUID(), type, args }
}

test('v3 is opt-in and exposes both package entry points', async t => {
  const home = mkdtempSync(join(process.cwd(), '.d5-'))
  const { ctx } = await bootKernel(home, { presets: true })
  t.after(async () => { await ctx.fiber.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 4 }) })
  assert.equal(ctx.get('meshV3'), undefined)
  const manifest = createRequire(import.meta.url)('../../../package.json')
  for (const [key, stem, ext] of [['./v3', './lib/mesh/v3/index', 'ts'], ['./conformance/mesh/v3', './conformance/mesh/v3', 'mts']]) {
    assert.deepEqual(manifest.exports[key], { types: stem + '.d.' + ext, import: stem + (ext === 'ts' ? '.js' : '.mjs') })
  }
})

async function connect(t: TestContext, f: Host) {
  const { ctx, agent, owner } = f
  const projection = ctx.sessionProjections.getProjections(agent.session).values['dsh-atn:mesh-v3']
  assert.deepEqual(projection, { available: true })
  const server = ctx.connection.createSharedFetchHandler('/api')
  const endpoints: string[] = []
  const controls: MeshV3WireCommand[] = []
  const frames: MeshV3WireFrame[] = []
  const checked: boolean[] = []
  let ended = false
  const { mountV3 } = await tsImport('../../client/v3/fullstack.tsx', {
    parentURL: import.meta.url, tsconfig: 'tsconfig.client-test.json',
  })
  const ui = await mountV3(t, projection, {
    async fetch(input: string | URL, init: RequestInit) {
      const request = new Request(new URL(input, 'http://localhost/'), init)
      const { method, payload } = await request.clone().json()
      endpoints.push(method)
      if (method === 'meshv3/control') {
        controls.push(MeshV3WireCommand.parse(payload.args))
        MeshV3ControlCommand.parse(payload.args)
      }
      return server.fetch(request, owner)
    },
    async *openStream(endpoint: string, payload: unknown, signal: AbortSignal, uplink: AsyncIterable<unknown>) {
      endpoints.push(endpoint)
      const stream = await ctx.typertGateway.wireStream.open(endpoint, payload, uplink, owner, signal)
      let count = f.checks()
      for await (const row of stream) {
        checked.push(f.checks() > count)
        count = f.checks()
        frames.push(MeshV3WireFrame.parse(MeshV3Frame.parse(row)))
        yield row
      }
      ended = true
    },
  })
  await ui.until(() => endpoints.includes('meshv3/subscribe'))
  return { ui, endpoints, controls, frames, checked, ended: () => ended }
}

async function evidenceProbe(t: TestContext) {
  const f = await setup(t, true)
  f.model.answer = { type: 'finding', criterion: 'base', fact: 'observed', evidence: ['absent'], scope: ['sandbox'] }
  const result = await f.control(f.start)
  assert.ok(!result.ok)
  assert.equal(result.code, 'evidence-not-owned')
  assert.equal(f.model.calls[0].model, 'pro')
  assert.equal(f.scalar('SELECT json_extract(usage,\'$.tokens\') FROM attempts'), 24)
  return {
    code: result.code, businessCommits: Number(f.scalar('SELECT count(*) FROM artifacts')),
    sends: Number(f.scalar("SELECT count(*) FROM outbox WHERE kind <> 'dispatch'")),
    published: Number(!!git(f.repo, 'for-each-ref', 'refs/mesh-v3')),
    dependentReady: !!f.scalar("SELECT count(*) FROM work_items WHERE workId <> 'edit' AND state='ready'"),
  }
}

async function quarantineProbe(t: TestContext) {
  const f = await setup(t)
  f.model.lost = true
  let beforeHold = 0
  f.model.onStream = () => { beforeHold = Number(f.scalar("SELECT json_extract(maximum,'$.tokens') FROM holds")) }
  const denied = await f.control(f.start)
  assert.ok(!denied.ok)
  const snapshot = await f.snapshot()
  assert.equal(snapshot.summary.unknownCount, 1)
  assert.equal(snapshot.summary.total, null)
  assert.equal(snapshot.summary.held, beforeHold)
  const id = String(f.attempts()[0].attemptId)
  const store = new AuthorityStore(f.database, { authorize: () => true })
  try {
    const run = store.getRun(snapshot.summary.runId)
    store.recoverInterrupted(run.runId, run.rev, run.epoch)
    const attempt = store.getAttempt(id)
    await f.control(f.start)
    assert.deepEqual(store.getRun(run.runId).held, max)
    assert.equal(attempt.receipt, 'unknown')
    return { state: attempt.state, retries: f.model.calls.length - 1, beforeHold, afterHold: run.held.tokens,
      acknowledged: String(attempt.receipt) === 'recipient_acked', id, snapshot }
  } finally { store.close() }
}

function decisionProbes(store: AuthorityStore, tools: GenerateOptions['tools']) {
  const menu = [
    [{ id: 'L', Y: r(1, 3), T: r(1) }, { id: 'H', Y: r(1), T: r(4) }],
    [{ id: 'L', Y: r(0), T: r(1) }, { id: 'H', Y: r(1, 3), T: r(4) }],
  ]
  const cert = solveDinkelbachOptimal(menu).certificate
  const [a, b] = menu.map(routes => routes.reduce((x, y) => compareRates(x, y) > 0 ? x : y))
  const chunks = (s: bigint) => {
    const result = solveOptimalContextChunks({ k: 4, B0: 10n, A: 8n, s })
    return { chunks: result.chunks, cost: Number(result.cost), mode: result.chunks.length === 1 ? 'solo' : 'split',
      schemaBytes: Buffer.byteLength((tools ?? []).map(x => JSON.stringify(x)).join('')) }
  }
  const demand = [[], ['r1', 'r2', 'r3', 'r4', 'r5']]
  const edges = [3, 50].map(full => {
    const edge = selectEdgeTransport({ f: BigInt(full), r: 2n, s: 10n, u: 1n, q: r(1), B: 3n,
      window: 100n, outputReserve: 10n, budget: 100n, essential: true })!
    return { full, reads: 1, ref: 2, refReads: 1, probability: 1, slice: 10, extra: 1, encoding: 3,
      mode: edge.mode === 'push_full' ? 'push' : 'ref', tokens: n(edge.tokens) }
  })
  const delivered = demand.map((_, i) => demand.flat().filter(reader => store.readAuthorizedEventsSince('edges' + i,
    { scopeId: reader, audiences: demand.flatMap((readers, j) => readers.includes(reader) ? ['edge' + j] : []),
      generation: 1 }).some(e => e.type === 'work-added')))
  const cascade = (p: Rat, Y = r(1, 5)) => evaluateCascade({ low: { Y, T: r(1) }, high: { Y: r(1), T: r(4) },
    verifier: r(1), p, a: r(1) })
  const cross = [6, 7, 8].map(k => evaluateCrossFamilyReview({ G: r(8), V: r(1), K: r(1),
    self: { g: r(1, 2), e: r(1, 4), k: r(2) }, cross: { g: r(1, 2), e: r(1, 8), k: r(k) } }))
  const p = r(1, 2)
  return {
    routing: { route: [...cert.policy], Y: n(cert.Y), T: n(cert.T), rho: n(cert.shadowPrice),
      greedyRate: n(a.Y.add(b.Y).div(a.T.add(b.T))) },
    partition: { mixed: chunks(4n), short: chunks(1n) },
    transport: { edges, demand, delivered },
    cutoffs: {
      cascadeBeatsBoth: [r(3, 4), r(1, 5)].map(y => cascade(r(3, 4), y).beatsBoth),
      escalation: [1, 2, 3].map(k => {
        const c = cascade(r(k, 4))
        return c.strongOptimal ? 'direct' : c.beatsBoth ? 'cascade' : 'tie'
      }),
      verifier: cross.map(c => ['self', 'tie', 'cross'][c.comparison + 1]), ceiling: n(cross[0].ceiling!),
      fanoutRate: n(r(1).sub(p.mul(p)).div(r(2))), copies: rejectWastefulFanout({ p, t: r(1), k: 2 }) ? 1 : 2,
    },
  }
}

function probeStore(f: Host) {
  const store = new AuthorityStore(f.database, { authorize: () => true })
  const create = (runId: string) => store.createRun({ runId, repoKey: 'fixture', target: 'test', baseline: f.base,
    policyVersion: 'p1', budget: max, criteria: [{ criterionId: 'test', weight: 1, checks: ['unit'] }] })
  try {
    for (const i of [0, 1]) {
      create('edges' + i)
      store.addWork('edges' + i, { workId: 'w', scope: 'edge' + i }, 1, 1)
    }
    const probes: MeshV3Observations['writes']['probes'] = []
    for (const [path, group] of [['dir/a', 'y'], ['other', 'x'], ['other', 'y']]) {
      const run = create(randomUUID())
      const paths: [string, string] = ['dir', path], logical: [string, string] = ['x', group]
      const work = paths.map((path, i) => {
        const workId = 'w' + i
        store.addWork(run.runId, { workId, scope: 'operator', writes: [{ path }], logical: [logical[i]] }, i + 1, 1)
        return { workId, rev: 1 }
      })
      let granted = false
      const file = join(f.config.directory, run.runId)
      try {
        const attempt = store.admitPlan(run.runId, { work, attemptId: randomUUID(), audience: 'operator',
          payloadDigest: 'test', route: 'flash', priceVersion: 'v1', outputLimit: 10, expiry: Date.now() + 10000,
          max, unheldMandatoryTail: zero }, 3, 1, randomUUID())
        granted = true
        store.assertLease(attempt.attemptId, attempt.fence)
        writeFileSync(file, 'x')
        store.releaseHold(attempt.attemptId)
      } catch (error) { assert.match(String(error), /lease-conflict/) }
      probes.push({ paths, logical, granted, writes: granted ? readFileSync(file).length : 0 })
    }
    return { probes, ...decisionProbes(store, f.model.calls[0].tools) }
  } finally { store.close() }
}

test('live prepare/stream checks, isolated authority, epoch stop and no stale control', async t => {
  const f = await setup(t)
  const initial = await f.snapshot()
  assert.notEqual(initial.cursor, (await f.snapshot(f.other)).cursor)
  for (const [key, value] of [['origin', 'remote'], ['workspaceId', 'other'], ['cwd', 'other'], ['loginEpoch', 2]] as const) {
    const previous = f.grant[key]
    Object.assign(f.grant, { [key]: value })
    assert.equal(await f.rpc('snapshot', {}), null)
    Object.assign(f.grant, { [key]: previous })
  }
  f.model.onPrepare = () => { f.current.grantEpoch++ }
  await f.rpc('control', f.start)
  assert.deepEqual(f.model.trace, ['flushed', 'prepare'])
  assert.equal(f.model.calls.length, 0)
  assert.equal(f.scalar('SELECT count(*) FROM artifacts'), 0)
  assert.equal(await f.rpc('snapshot', {}), null)
})

test('stop bypasses an in-flight start and freezes the interrupted stream', async t => {
  const f = await setup(t)
  const pending = deferred()
  const release = deferred()
  const stream = f.model.stream.bind(f.model)
  f.model.stream = async function* (request) {
    pending.resolve()
    await release.promise
    yield* stream(request)
  }
  const started = f.rpc('control', f.start)
  await pending.promise
  const active = await f.snapshot()
  try {
    const result = await f.control(action(active, 'stop'))
    assert.ok(result.ok)
    assert.equal(result.epoch, active.epoch + 1)
  } finally { release.resolve() }
  await started
  const stopped = await f.snapshot()
  assert.equal(stopped.summary.state, 'unresolved')
  assert.equal(stopped.summary.held, max.tokens)
  assert.equal(f.scalar('SELECT count(*) FROM artifacts'), 0)
})

test('read-bound approval, route shrinking, pause/resume, and drift never publish', async t => {
  const f = await setup(t)
  assert.ok((await f.control(f.start)).ok)
  const first = await f.snapshot()
  const review = first.summary.review!
  const approval = action(first, 'approve', { reviewId: review.id, reviewRev: review.rev })
  const conflict = async (cmd: object, peer = f.owner) => {
    const result = await f.control(cmd, peer)
    assert.ok(!result.ok && result.code === 'conflict' && result.status === 409)
  }
  await conflict(approval, f.other)
  await conflict({ ...approval, opId: randomUUID(), args: { reviewId: review.id, reviewRev: review.rev + 1 } })
  assert.ok((await f.control(action(first, 'restrictRoute', { allowedRoutes: ['flash'] }))).ok)
  const shrunk = await f.snapshot()
  for (const allowedRoutes of [['flash', 'pro'], ['flash'], ['pro'], [], ['flash', 'flash']]) {
    assert.equal((await f.control(action(shrunk, 'restrictRoute', { allowedRoutes }))).ok, false)
  }
  assert.deepEqual((await f.snapshot()).summary.allowedRoutes, ['flash'])
  await conflict(approval)
  assert.ok((await f.control(action(shrunk, 'pause'))).ok)
  const paused = await f.snapshot()
  assert.equal(paused.summary.state, 'paused')
  assert.ok((await f.control(action(paused, 'resume'))).ok)
  const latest = await f.snapshot()
  const ref = 'refs/mesh-v3/' + latest.summary.runId + '/integration'
  const drift = git(f.repo, 'commit-tree', 'HEAD^{tree}', '-p', f.base, '-m', 'external')
  git(f.repo, 'update-ref', ref, drift, f.base)
  await conflict(action(latest, 'approve', { reviewId: latest.summary.review!.id, reviewRev: latest.summary.review!.rev }))
  assert.equal(git(f.repo, 'rev-parse', ref), drift)
  assert.equal(f.model.calls.length, 1)
  assert.equal((await f.snapshot()).summary.acceptedWeight, 0)
})

test('Sidebar 0.37 → Connection → Typert → D2–D5 → WAL and reviewed Git CAS, all twelve probes', {
  timeout: 120000, skip: !process.env.SIDEBAR_PACKAGE_DIR && 'requires Better Sidebar 0.37.0',
}, async t => {
  const f = await setup(t)
  const { ctx, model, run, agent, repo, base, scalar } = f
  assert.equal(scalar('PRAGMA journal_mode'), 'wal')
  const initial = await f.snapshot()
  MeshV3Snapshot.parse(initial)
  const { ui, frames, controls, endpoints, checked, ended } = await connect(t, f)
  await f.ctx.agentPresets.select(await createHostAgent(f.k, 'unrelated', 'standard'), 'atn')
  const afterHidden = (await f.snapshot()).cursor
  assert.equal(frames.length, 0)
  let reserved: unknown, dispatching: unknown
  model.onStream = () => {
    reserved = JSON.parse(String(scalar("SELECT maximum FROM holds WHERE state='held'")))
    dispatching = f.attempts()[0].state
  }
  await ui.start(criteria)
  await ui.until(() => ui.text().includes('读取审查'))
  assert.deepEqual(reserved, max)
  assert.equal(dispatching, 'dispatching')
  assert.deepEqual(model.trace, ['flushed', 'prepare', 'stream'])
  assert.deepEqual(model.calls[0].tools, [])
  assert.equal(model.calls[0].model, 'flash')
  assert.ok(frames.some(frame => frame.summary.held === max.tokens))
  const before = frames.at(-1)!
  const s = before.summary
  assert.equal(s.state, 'waiting')
  assert.equal(s.acceptedWeight, 0)
  assert.equal(s.hitShare, 0.4)
  assert.deepEqual(s.chunks, [3])
  assert.equal(s.rho, 5 / 141)
  assert.deepEqual([s.uncached, s.read, s.write, s.output, s.total], [10, 8, 2, 4, 24])
  assert.equal(s.observedCost, 50 / 1e6)
  assert.equal(s.equivalentTokens, 25)
  assert.equal(scalar('SELECT status FROM evidence'), 'checked')
  assert.equal(scalar("SELECT json_extract(usage,'$.microUsd') FROM attempts"), 50)
  const ref = 'refs/mesh-v3/' + s.runId + '/integration'
  const prior = git(repo, 'rev-parse', ref)
  assert.equal(prior, base)
  const waiting = model.calls.length
  for (const [tab, pattern] of [
    ['交付', /已验收 Y0.*可验收 10/], ['效率', /U 未缓存10.*H 缓存读8.*W 缓存写2.*O 输出4.*总量 T24/],
    ['路由', /DeepSeek Flash.*Dinkelbach/], ['上下文', /40%/], ['可靠性', /已核实 · 0 次 LLM 调用/],
  ] as const) {
    await ui.click(tab)
    assert.match(ui.text(), pattern)
  }
  assert.equal(await f.rpc('control', { ...action(before, 'approve', { reviewVersion: s.review!.id }) })
    .then(value => (value as { ok: boolean }).ok), false)
  const count = endpoints.length
  await ui.click('读取审查')
  await ui.until(() => ui.text().includes('确认批准'))
  assert.deepEqual(endpoints.slice(count), ['meshv3/snapshot'])
  await ui.click('确认批准')
  await ui.until(() => ui.text().includes('已完成'))
  assert.deepEqual(controls.map(c => c.type), ['start', 'approve'])
  assert.deepEqual(controls[1].args, { reviewId: s.review!.id, reviewRev: s.review!.rev })
  assert.equal(controls[1].expectedRev, before.rev)
  assert.equal(controls[1].epoch, before.epoch)
  assert.notEqual(controls[0].opId, controls[1].opId)
  const delivered = await f.snapshot()
  assert.equal(delivered.summary.acceptedWeight, 10)
  assert.equal(scalar('SELECT status FROM evidence'), 'accepted')
  const approved = String(scalar("SELECT json_extract(details,'$.commit') FROM events WHERE type='published'"))
  const after = git(repo, 'rev-parse', ref)
  assert.equal(git(repo, 'show', ref + ':answer'), 'verified')
  assert.equal(git(repo, 'rev-parse', 'HEAD'), base)
  assert.equal(git(repo, 'status', '--porcelain'), '')
  assert.ok((await f.control(controls[1])).ok)
  const stale = await f.control({ ...controls[1], opId: randomUUID() })
  assert.ok(!stale.ok && stale.status === 409)
  assert.equal(model.calls.length, waiting)
  await act(async () => { run.revert('base') })
  const final = await f.snapshot()
  const checklist = (v: View) => v.items.map(x => ({ id: x.id, weight: x.weight, depends: x.depends! }))
  await ui.until(() => frames.at(-1)?.cursor === final.cursor)
  await act(async () => { await ctx.agentPresets.select(agent, 'standard') })
  await ui.until(() => ended() && ui.text().includes('锁定'))
  const visible = frames.map((v, i) => ({ previous: v.prevCursor, cursor: v.cursor, checked: checked[i],
    revoked: false, visible: true }))
  const revoked = await Promise.all([1, 2].map(async () => {
    const calls = f.checks()
    const view = await f.rpc('snapshot', {})
    return { previous: final.cursor, cursor: null, checked: f.checks() > calls, revoked: view === null, visible: !!view }
  }))
  const replay = await ctx.typertGateway.wireStream.open('meshv3/subscribe', { args: { sessionId: 'root',
    cursor: final.cursor } }, (async function* () {})(), f.owner, new AbortController().signal)
  const replayAllowed = !(await replay[Symbol.asyncIterator]().next()).done
  const blocked = await f.rpc('control', controls[1])
  const { probes, ...math } = probeStore(f)
  const quarantine = await quarantineProbe(t)
  const evidence = await evidenceProbe(t)
  const observations: MeshV3Observations = {
    ...math, evidence, quarantine,
    checklist: { frozen: checklist(before), final: checklist(final), intermediateY: s.acceptedWeight,
      deliveredY: delivered.summary.acceptedWeight, reverted: 'base',
      retained: final.items.filter(x => x.status === 'accepted').map(x => x.id), finalY: final.summary.acceptedWeight },
    accounting: {
      p0: price.referenceP0, tools: 0, compute: 0, attempts: [
        { id: String(f.attempts()[0].attemptId), usage: { U: s.uncached!, H: s.read!, W: s.write!, O: s.output!,
          reasoning: s.reasoningTokens! }, prices: [price.p_u, price.p_h, price.p_w, price.p_o] },
        { id: quarantine.id, usage: null, hold: quarantine.beforeHold },
      ], observed: { T: s.total!, Teq: s.equivalentTokens!, C: s.observedCost! },
      coverage: (s.usageCoverage! + quarantine.snapshot.summary.usageCoverage!) / 2,
      range: [s.total!, s.total! + quarantine.snapshot.summary.totalRange![1]], held: quarantine.afterHold,
      total: quarantine.snapshot.summary.total!,
    },
    waiting: { waits: frames.filter(x => x.summary.state === 'waiting').length, sleepCalls: s.sleepCalls! },
    writes: { probes, events: f.events, run: s.runId, ref, expected: base, before: prior, approved, after,
      afterStale: git(repo, 'rev-parse', ref), staleRejected: !stale.ok },
    sidebar: { namespace: endpoints[0].split('/')[0], snapshot: initial.cursor, afterHidden,
      frames: [...visible, ...revoked], replayAllowed, controlsAllowed: !!(blocked as { ok?: boolean })?.ok,
      cleared: !ui.text().includes(s.runId) },
    boundary: s.boundary!,
  }
  assert.equal(meshV3Cases.length, 12)
  runMeshV3Conformance(observations)
})

test('D5 regression: switching presets mid-dispatch freezes the attempt before detaching the writer', async t => {
  const f = await setup(t)
  const pending = deferred()
  const release = deferred()
  f.model.stream = async function* () {
    pending.resolve()
    await release.promise
    throw new Error('interrupted')
  }
  const started = f.rpc('control', f.start)
  await pending.promise
  try { await f.ctx.agentPresets.select(f.agent, 'standard') } finally { release.resolve() }
  await started
  assert.equal(f.attempts()[0].state, 'unknown')
  assert.equal(f.scalar('SELECT state FROM holds'), 'held')
  assert.equal(f.scalar('SELECT state FROM runs'), 'unresolved')
  assert.equal(f.scalar('SELECT epoch FROM runs'), 2)
  assert.equal(await f.rpc('snapshot', {}), null)
})

test('D5 regression: stop invalidates old cursors, including for the same connection', async t => {
  const f = await setup(t)
  f.model.lost = true
  await f.control(f.start)
  const old = await f.snapshot()
  const stopped = await f.control(action(old, 'stop'))
  assert.ok(stopped.ok && stopped.epoch > old.epoch)
  const controller = new AbortController()
  const replay = await f.ctx.typertGateway.wireStream.open('meshv3/subscribe',
    { args: { sessionId: 'root', cursor: old.cursor } }, (async function* () {})(), f.owner, controller.signal)
  try { assert.equal((await replay[Symbol.asyncIterator]().next()).done, true) }
  finally { controller.abort() }
})

test('D5 regression: the canonical D1 shape retains range custody and refuses before any publication', async t => {
  const f = await setup(t)
  f.model.answer = { kind: 'finding', criterionId: 'base', factType: 'present',
    evidence: [{ refId: 'unread', range: { start: 0, end: 1 } }] }
  const result = await f.control(f.start)
  assert.ok(!result.ok && result.code === 'evidence-not-owned')
  assert.equal(f.scalar('SELECT count(*) FROM artifacts'), 0)
  assert.equal(f.scalar('SELECT state FROM holds'), 'settled')
  assert.equal(git(f.repo, 'for-each-ref', 'refs/mesh-v3'), '')
})

test('D5 regression: no stale evidence disclosure after a material is withdrawn during review', async t => {
  const f = await setup(t)
  // The host resolves a live view of the same credential collection for every gate.
  const host = await f.snapshot()
  assert.equal(host.rev, 0)
  assert.ok((await f.control(f.start)).ok)
  const read = await f.snapshot()
  assert.ok(read.summary.review)
  f.owned.clear()
  assert.equal(await f.rpc('snapshot', {}), null)
  assert.equal(git(f.repo, 'rev-parse', 'refs/mesh-v3/' + read.summary.runId + '/integration'), f.base)
})

test('D5 regression: incoherent held dimensions or cache share cannot cross the wire', async t => {
  const f = await setup(t)
  const view = await f.snapshot()
  for (const change of [{ held: 1 }, { hitShare: 1 }, { rawInput: 'untrusted' }]) {
    assert.equal(MeshV3WireSnapshot.safeParse({ ...view, summary: { ...view.summary, ...change } }).success, false)
  }
})

test('D5 restart: the exclusive host quarantines an interrupted dispatch when reopening the shared WAL', async t => {
  const home = mkdtempSync(join(process.cwd(), '.d5-'))
  const database = join(home, 'authority.db')
  const store = new AuthorityStore(database, { authorize: () => true })
  store.createRun({ runId: 'lost', repoKey: 'repo', target: 'refs/mesh-v3/lost/integration',
    baseline: 'base', policyVersion: 'p1', budget: max, criteria: [{ criterionId: 'a', checks: ['c'], weight: 1 }] })
  store.addWork('lost', { workId: 'edit', writes: [{ path: 'answer' }], scope: 'sandbox' }, 1, 1)
  store.admitPlan('lost', { attemptId: 'lost', audience: 'sandbox', payloadDigest: 'digest', route: 'pro',
    priceVersion: 'p1', outputLimit: 512, expiry: Date.now() + 60000, max, unheldMandatoryTail: zero,
    work: [{ workId: 'edit', rev: 1 }] }, 2, 1, 'lost')
  store.markDispatching('lost')
  store.close()
  const { ctx, model } = await bootKernel(home, { presets: true, config: { enableMeshV3: true, meshV3: { database } } })
  const reader = new AuthorityStore(database, { authorize: () => false })
  t.after(async () => {
    reader.close()
    await ctx.fiber.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 4 })
  })
  assert.ok(ctx.meshV3)
  const attempt = reader.getAttempt('lost')
  assert.equal(attempt.state, 'unknown')
  assert.equal(attempt.receipt, 'unknown')
  assert.deepEqual(reader.getRun('lost').held, max)
  assert.equal(model.requests.length, 0)
})

test('D5 custody: operator input cannot supply an unregistered criterion or omit a mandatory check', async t => {
  const f = await setup(t)
  for (const items of [criteria.slice(0, 1), [...criteria, { id: 'unknown', weight: 2 }]]) {
    const result = await f.control({ ...f.start, opId: randomUUID(), args: { criteria: items } })
    assert.equal(result.ok, false)
    assert.equal(f.scalar('SELECT count(*) FROM runs'), 0)
  }
  f.owned.clear()
  const result = await f.control(f.start)
  assert.ok(!result.ok && result.code === 'evidence-not-owned')
  assert.equal(f.scalar('SELECT count(*) FROM runs'), 0)
  assert.equal(f.model.trace.length, 0)
})
