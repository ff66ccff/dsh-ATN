import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import type { Agent } from '@deepseek-ai/dsh-agent'
import TeamService from '@deepseek-ai/dsh-agent-team'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { PointReads } from './peer-kernel.ts'
import Subagents from '@deepseek-ai/dsh-subagent'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import * as Fork from '@deepseek-ai/dsh-subagent-fork-in-process'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { bootKernel, createHostAgent, drive, settle } from '../../fixtures/kernel.ts'
import { ReceiptWal } from '../../../src/mesh/receipt-wal.ts'
import { checkMeshV2 } from '../../../conformance/mesh/v2.mjs'
import { projectionKey, remoteResource, type MeshOptions, type RunOptions } from '../../../src/mesh/preset.ts'

const ref = { id: 'manifest', version: '1' }
const estimate = {
  subtasks: ['first', 'second'].map(id => ({ id, ms: 100, paths: [id] })),
  slots: 3, starts: 3, remainingTokens: 10000, tokensPerWorker: 100, remainingMicros: 500,
  projectedSoloMicros: 100, projectedMeshMicros: 110, maxCostRatioBps: 15000, overheadMs: 10, remainingMs: 300,
}
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args],
  { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim()

async function setup(t: TestContext, config: MeshOptions = {}, options: RunOptions = {}) {
  for (const name of ['agent-preset-registry', 'agent-loop', 'tools', 'agent-team', 'subagent', 'session-projection', 'typert-protocol']) {
    assert.equal(createRequire(import.meta.url)('@deepseek-ai/dsh-' + name + '/package.json').version, '0.4.1-alpha.1')
  }
  const home = mkdtempSync(join(tmpdir(), 'native-mesh-'))
  const repo = join(home, 'repo')
  mkdirSync(repo)
  git(repo, 'init', '-q')
  git(repo, 'config', 'user.name', 'fixture')
  git(repo, 'config', 'user.email', 'fixture@example.invalid')
  writeFileSync(join(repo, 'owned.txt'), 'base\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'base')
  const k = await bootKernel(home, { presets: true, config: { enableMeshV2: true, meshV2: config } })
  const { ctx, model } = k
  t.after(async () => {
    await ctx.fiber.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  })
  await ctx.plugin(LocalFileSystem)
  await ctx.plugin(WorkingDirectory, { defaultDirectory: repo })
  await ctx.plugin(PointReads)
  await ctx.plugin(Subagents, { maxDepth: 2 })
  await ctx.plugin(Spawn)
  await ctx.plugin(Fork)
  await ctx.plugin(TeamService, { defaultEnabled: false })
  await ctx.plugin(Connection)
  const presets = await ctx.agentPresets.list()
  assert.ok(presets.some(p => p.id === 'mesh-v2' && !p.broken), JSON.stringify(presets))
  const agent = await createHostAgent({ ...k, scratch: repo }, 'root', 'mesh-v2')
  await ctx.agentTeams.setEnabled(agent, true)
  const walPath = join(home, 'receipt.wal')
  const run = await ctx.meshV2.open(agent, {
    workspaceId: 'workspace', runId: 'fixture', walPath, directory: join(home, 'trees'), estimate,
    materials: new Map([['manifest@1', 'verified fixture']]), write: true, ...options,
  })
  const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const proof = { workspaceId: 'workspace', cwd: realpathSync.native(repo), rootId: 'root', runId: 'fixture',
    sessions: new Set<string>(['root']), loginEpoch: 1, grantEpoch: 1, origin: 'local' as 'local' | 'remote' }
  const epochs = { loginEpoch: 1, grantEpoch: 1 }
  ctx.provide('meshV2Authority', { connectionOf: peer => peer === owner ? proof : undefined, currentEpochs: () => epochs })
  const rpc = (method: string, args: object = {}, peer = owner) => ctx.typertGateway.invoke({
    peer, namespace: 'dsh-atn', method, args: { sessionId: 'root', ...args },
  })
  let seq = 0
  async function call(name: string, args: object, caller: Agent = agent) {
    const batch = await ctx.tools.execute({ agent: caller, signal: new AbortController().signal, calls: [
      { type: 'tool-call', id: ToolCallId('external-' + ++seq), name, arguments: JSON.stringify(args) },
    ] })
    return batch.results[0].result
  }
  const executed: string[] = []
  for (const name of ['write_file', 'edit', 'apply_patch', 'shell', 'complete_task', 'post_board']) {
    ctx.tools.register({ name, description: name, parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'string' }, render: () => [{ type: 'text', text: 'ok' }] },
      async execute() { executed.push(name); return 'ok' } })
  }
  const projection = () => ctx.sessionProjections.getProjections(agent.session).values[projectionKey]
  return { ...k, ctx, agent, model, run, repo, call, rpc, owner, proof, epochs, executed, walPath, projection }
}

test('real scoped surface, live projection, route override and honest capabilities', async t => {
  const k = await setup(t)
  const { ctx, agent, projection, rpc } = k
  const other = await createHostAgent(k, 'other', 'standard')
  const surface = (a: Agent) => ctx.tools.getAll(a).map(x => x.name).filter(x => x.startsWith('mesh_'))
  assert.deepEqual(surface(other), [])
  const names = surface(agent)
  assert.deepEqual(names, ['mesh_look', 'mesh_invite', 'mesh_send', 'mesh_open', 'mesh_task', 'mesh_patch'])
  const snapshot = projection()
  assert.equal(snapshot?.schemaVersion, 'mesh-v2.1')
  assert.equal(projectionKey, 'dsh-atn:mesh-v2')
  assert.equal(remoteResource, 'dsh-atn/mesh-v2')
  checkMeshV2('capabilities', snapshot!.capabilities)
  await ctx.agentTeams.setEnabled(agent, false)
  assert.equal(surface(agent).length, 4)
  await rpc('executeControl', { action: { type: 'overrideRoute', mode: 'solo' } })
  checkMeshV2('routing', { solo: surface(agent), mesh: names })
  assert.equal(projection()?.route.mode, 'solo')
  await rpc('executeControl', { action: { type: 'overrideRoute', mode: 'mesh' } })
  await drive(agent, 'inspect')
  assert.equal(k.model.toolSets[0].tools.filter(n => n.startsWith('mesh_')).length, 4)
  assert.match(JSON.stringify(k.model.requests[0].options.messages), /Cite owned evidence/)
})

test('pre-tool checks every target before dispatch including opaque shell and foreign evidence', async t => {
  const { call, executed, run } = await setup(t)
  const leases = run.kernel.workspaces!
  leases.createWorkspace('peer', 'inherit')
  leases.acquire('peer', ['owned.txt'])
  leases.acquire('lead', ['mine.txt'])
  for (const [name, args] of [
    ['write_file', { path: 'owned.txt' }], ['edit', { file_path: 'owned.txt' }],
    ['apply_patch', { paths: ['mine.txt', 'owned.txt'] }], ['edit', { path: 'mine.txt', to: 'owned.txt' }],
    ['shell', { command: 'echo change > owned.txt', path: 'mine.txt' }],
    ['write_file', { path: '../owned.txt' }],
  ] as const) assert.equal((await call(name, args)).isError, true, name)
  for (const [name, args] of [
    ['post_board', { text: '[source:manifest@1]' }], ['complete_task', { refs: [ref] }],
    ['mesh_send', { to: 'team', text: 'claim', refs: ['manifest@1'] }],
    ['mesh_send', { to: 'team', text: '[artifact:missing@1]' }],
  ] as const) {
    const denied = await call(name, args)
    assert.equal(denied.isError, true)
    assert.match(JSON.stringify(denied.content), /evidence-not-owned/)
  }
  checkMeshV2('leases', { deniedBodies: executed.length, allowed: !(await call('write_file', { path: 'mine.txt' })).isError })
  assert.deepEqual(executed, ['write_file'])
  assert.equal(run.kernel.board.replay('lead').length, 0)
})

test('stream denial blocks an unowned call, preserves the already started step and never dispatches', async t => {
  const { agent, model, executed, run } = await setup(t)
  model.enqueue('root', [{ tool: 'post_board', args: { text: '[source:manifest@1]' } }])
  await drive(agent, 'untrusted')
  assert.equal(model.requests.length, 1)
  assert.equal(executed.length, 0)
  assert.ok(agent.session.snapshotEvents().some(e => e.type === 'step/start'))
  assert.ok(!agent.session.snapshotEvents().some(e => e.type === 'tool/call'))
  assert.equal(run.lastDenial, 'evidence-not-owned')
})

test('verified read mints actor-only evidence, survives WAL reopen and permits a cited model call', async t => {
  const { run, call, model, agent, walPath } = await setup(t)
  assert.equal((await call('mesh_open', { ref: 'manifest@9' })).isError, true)
  assert.equal(run.owns('lead', ref), false)
  model.enqueue('root', [{ tool: 'mesh_open', args: { ref: 'manifest@1' } },
    { tool: 'mesh_send', args: { to: 'team', text: 'confirmed [source:manifest@1]', refs: ['manifest@1'] } }])
  await drive(agent, 'inspect')
  assert.equal(run.owns('lead', ref), true)
  assert.equal(run.owns('other', ref), false)
  assert.equal(run.kernel.board.read('lead', 'team').length, 1)
  assert.ok(run.ledger.snapshot().spent.derivations >= 2)
  const before = await run.wal.query(run.scope)
  await run.close()
  const recovered = await ReceiptWal.open(walPath, () => true)
  try {
    const after = await recovered.query(run.scope)
    checkMeshV2('wal', { before, after })
    assert.ok(after.some(r => r.state === 'opened'))
  } finally { await recovered.close() }
})

test('native Team revisions round trip, independent evidence-gated verifier unlocks dependencies', async t => {
  const { ctx, agent, run, call } = await setup(t, {}, { verify: (actor, task) => actor === 'reviewer' && task.evidence[0].id === 'manifest' })
  const a = await ctx.agentTeams.createTask(agent, { subject: 'Build', description: 'Build fixture' })
  const b = await ctx.agentTeams.createTask(agent, { subject: 'Check', description: 'Check fixture', blockedBy: [a.id] })
  const act = (action: string, revision: number, refs?: string[]) => call('mesh_task', { id: a.id, action, revision, refs })
  assert.equal((await act('claim', a.revision)).isError, false)
  assert.equal((await act('start', a.revision)).isError, true)
  assert.equal((await act('start', a.revision + 1)).isError, false)
  const rev = a.revision + 2
  assert.equal((await act('submit', rev, ['manifest@1'])).isError, true)
  assert.equal(ctx.agentTeams.getTask(agent, a.id).revision, rev)
  assert.equal((await call('mesh_open', { ref: 'manifest@1' })).isError, false)
  assert.equal((await act('submit', rev, ['manifest@1'])).isError, false)
  assert.equal((await act('verify', rev + 1)).isError, true)
  const blocked = !ctx.agentTeams.getTask(agent, b.id).ready
  await run.verify(a.id, rev + 1, 'reviewer')
  const native = ctx.agentTeams.getTask(agent, a.id)
  const row = run.kernel.tasks.get(a.id)
  checkMeshV2('dag', { blocked, native, row, ready: ctx.agentTeams.getTask(agent, b.id).ready })
  assert.equal(row.revision, rev + 2)
  assert.equal(row.verifier, 'reviewer')
})

test('native spawn, fork, wake and live route retain the child session and ACL-filtered mentions', async t => {
  const k = await setup(t, { models: ['deterministic', 'second'] })
  const { run, model, rpc, call } = k
  const worker = await run.invite('spawn', 'inspect', 'inherit', { model: 'second', effort: 'high' })
  await worker.result
  const fork = await run.invite('fork', 'review', 'inherit')
  await fork.result
  assert.notEqual(worker.childId, fork.childId)
  const before = run.kernel.roster.get(worker.id)
  assert.equal(before.state, 'waiting')
  const first = model.requests.find(r => r.sessionId === worker.childId)
  assert.equal(first?.options.model, 'second')
  assert.equal(first.options.reasoningEffort, 'high')
  await rpc('executeControl', { action: { type: 'switchModel', actorId: worker.id, model: 'deterministic', effort: 'low', reason: 'test' } })
  checkMeshV2('switch', { before, after: run.kernel.roster.get(worker.id) })
  assert.equal((await call('mesh_open', { ref: 'manifest@1' })).isError, false)
  run.kernel.board.define('review', ['lead', worker.id])
  await rpc('executeControl', { action: { type: 'postBoard',
    channel: 'review', body: '@' + worker.id + ' verify', evidenceIds: ['manifest@1'], mentions: [worker.id],
  } })
  await settle(k)
  const requests = model.requests.filter(r => r.sessionId === worker.childId)
  checkMeshV2('board', { visible: run.kernel.board.read(worker.id, 'review'),
    hidden: run.kernel.board.read(fork.id, 'review'), wakes: requests.length - 1 })
  assert.equal(requests.at(-1)?.options.model, 'deterministic')
  assert.equal(requests.at(-1)?.options.reasoningEffort, 'low')
  assert.ok((await run.wal.query(run.scope)).some(r => r.state === 'accepted'))
})

test('linked trees stay isolated, approved merge moves only integration and conflicting approval fails', async t => {
  const { repo, run, rpc } = await setup(t)
  const leases = run.kernel.workspaces!
  const base = git(repo, 'rev-parse', 'HEAD')
  for (const id of ['a', 'b']) {
    const tree = leases.createWorkspace(id, id === 'a' ? 'branch' : 'share')
    assert.notEqual(tree.cwd, repo)
    leases.acquire(id, ['owned.txt'])
    writeFileSync(join(tree.cwd, 'owned.txt'), id + '\n')
    git(tree.cwd, 'commit', '-qam', id)
    assert.equal(leases.detectMergeConflicts(id), id === 'b')
    const action = { type: 'approveMerge', workspaceId: id }
    assert.equal(await rpc('executeControl', { action }), null, 'approval needs a prior review')
    assert.ok(await rpc('getSnapshot'))
    if (id === 'a') {
      leases.acquire(id, ['owned.txt'])
      assert.equal(await rpc('executeControl', { action }), null, 'stale review fence')
      assert.ok(await rpc('getSnapshot'))
    }
    const result = await rpc('executeControl', { action })
    if (id === 'a') assert.deepEqual(result, { ok: true, accepted: true })
    else assert.equal(result, null)
  }
  assert.equal(git(repo, 'rev-parse', 'HEAD'), base)
  assert.equal(readFileSync(join(repo, 'owned.txt'), 'utf8'), 'base\n')
  assert.equal(git(repo, 'show', leases.integrationRef + ':owned.txt'), 'a')
})

test('policy checks every Gateway method on every call, including live preset switch', async t => {
  const { ctx, agent, proof, epochs, rpc, projection, owner, run } = await setup(t)
  assert.equal(proof.cwd, run.cwd, 'the local grant must identify the canonical host workspace')
  const action = { type: 'overrideRoute', mode: 'solo' }
  async function subscribe() {
    const stream = await ctx.typertGateway.stream({ peer: owner, namespace: 'dsh-atn', method: 'subscribe',
      args: { sessionId: 'root' } })
    return stream[Symbol.asyncIterator]()
  }
  async function firstUpdate() {
    const it = await subscribe()
    try { return (await it.next()).value ?? null } finally { await it.return?.() }
  }
  const live = await subscribe()
  assert.ok((await live.next()).value)
  const calls = () => Promise.all([rpc('getSnapshot'), rpc('executeControl', { action }), firstUpdate(),
    rpc('mesh-v2', { method: 'getSnapshot' })])
  const allowed = await calls()
  assert.ok(allowed.every(Boolean))
  assert.equal(((await live.next()).value as { route: { mode: string } }).route.mode, 'solo')
  const deny = async () => assert.deepEqual(await calls(), [null, null, null, null])
  proof.origin = 'remote'
  await deny()
  proof.origin = 'local'
  epochs.grantEpoch++
  await deny()
  epochs.grantEpoch--
  epochs.loginEpoch++
  await deny()
  epochs.loginEpoch--
  proof.cwd += '-other'
  await deny()
  proof.cwd = proof.cwd.slice(0, -6)
  proof.sessions.clear()
  await deny()
  proof.sessions.add('root')
  assert.equal(await rpc('getSnapshot', { sessionId: 'missing' }), null)
  const unbound = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  assert.equal(await rpc('getSnapshot', {}, unbound), null)
  assert.ok(await rpc('getSnapshot'))
  await ctx.agentPresets.select(agent, 'standard')
  assert.equal((await live.next()).done, true)
  checkMeshV2('lockout', { allowed, denied: await calls() })
  assert.equal(projection(), null)
})

test('pre-step stop barriers are latched before step/start even across cooldowns', async t => {
  const outcomes: Record<string, number> = {}
  for (const [reason, config] of Object.entries({
    steps: { maxSteps: 1 }, tokens: { maxTokens: 100, tokensPerStep: 100 }, cost: { maxCostMicros: 10, costPerStep: 10 },
    deadlock: {}, stalled: {}, stop: {},
  })) {
    let now = 1
    const k = await setup(t, config, { now: () => now,
      waits: () => reason === 'deadlock' ? [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }] : [] })
    if (reason === 'stalled') now += 70000
    if (reason === 'stop') await k.rpc('executeControl', { action: { type: 'stopAll' } })
    for (let i = 0; i < 3; i++) await drive(k.agent, 'step')
    const steps = k.agent.session.snapshotEvents().filter(e => e.type === 'step/start').length
    assert.equal(k.model.requests.length, steps)
    assert.equal(k.run.stopBarrierActive, true, reason)
    outcomes[reason] = steps
  }
  checkMeshV2('barrier', outcomes)
})

test('frozen Mission Control shape, scoped authority and type-based actions', async t => {
  const { run, rpc, projection, proof } = await setup(t)
  const view = await rpc('getSnapshot') as NonNullable<ReturnType<typeof projection>>
  assert.deepEqual(Object.keys(view).sort(), ['schemaVersion', 'sessionId', 'presetId', 'authorized', 'generatedAt',
    'route', 'capabilities', 'roster', 'topology', 'tasks', 'board', 'workspaces', 'custody', 'budget', 'monitor'].sort())
  assert.equal(view.presetId, 'mesh-v2')
  assert.equal(view.authorized, true)
  assert.equal(view.roster[0].actorId, 'lead')
  assert.equal(view.route.mode, 'mesh')
  assert.equal(view.budget.stopBarrierActive, false)
  assert.deepEqual(projection()?.roster, [])
  assert.equal(await rpc('executeControl', { action: { type: 'stopAll', actorId: 'spoof' } }), null)
  const send = (body: string, evidenceIds: string[]) => rpc('executeControl', {
    action: { type: 'postBoard', channel: 'team', body, evidenceIds, mentions: [] },
  })
  assert.equal(await send('unowned', ['bad@1']), null)
  assert.deepEqual(await send('question?', []), { ok: true, accepted: true })
  assert.equal(run.kernel.board.read('lead', 'team').length, 1)
  assert.deepEqual(projection()?.board, [])
  proof.workspaceId = 'other'
  assert.equal(await send('denied', []), null)
})

test('legacy preset switch restores the other scope without retaining any Mesh tools or hooks', async t => {
  const { ctx, agent, executed, call, model } = await setup(t)
  await ctx.agentPresets.select(agent, 'standard')
  assert.equal((await call('write_file', { path: 'unrelated.txt' })).isError, false)
  assert.deepEqual(executed, ['write_file'])
  await drive(agent, 'standard')
  assert.equal(model.requests.length, 1)
  assert.ok(model.requests[0].options.tools?.every(tool => !tool.name.startsWith('mesh_')))
})

test('native verifier fails closed for a forged completion outside the Mesh task bridge', async t => {
  const { ctx, agent, run, rpc } = await setup(t)
  const task = await ctx.agentTeams.createTask(agent, { subject: 'Verify', description: 'Independent check' })
  const owned = await ctx.agentTeams.updateTask(agent, { action: 'claim', taskId: task.id, expectedRevision: task.revision })
  await ctx.agentTeams.updateTask(agent, { action: 'complete', taskId: task.id, expectedRevision: owned.revision })
  assert.throws(() => run.kernel.tasks.reconcile(), /unverified-native-task/)
  assert.equal(await rpc('getSnapshot'), null)
})

test('pre-step uses the configured model policy and no estimate stays solo', async t => {
  const k = await setup(t, { models: ['deterministic'] }, { estimate: { subtasks: [] } })
  assert.equal(k.ctx.tools.getAll(k.agent).filter(x => x.name.startsWith('mesh_')).length, 0)
  k.agent.model.select({ provider: 'atn-script', model: 'unauthorized' })
  await drive(k.agent, 'forbidden model')
  assert.equal(k.model.requests.length, 0)
  assert.ok(!k.agent.session.snapshotEvents().some(e => e.type === 'step/start'))
})

test('opt-in preset starts the native route before first tool capture without an explicit open', async t => {
  const home = mkdtempSync(join(tmpdir(), 'mesh-auto-'))
  const k = await bootKernel(home, { presets: true, config: { enableMeshV2: true, meshV2: { estimate } } })
  t.after(async () => { await k.ctx.fiber.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 3 }) })
  const agent = await createHostAgent(k, 'lead', 'atn-mesh')
  await drive(agent, 'begin')
  assert.deepEqual(k.model.toolSets[0].tools, ['mesh_invite', 'mesh_look', 'mesh_open', 'mesh_send'])
  assert.equal(k.ctx.meshV2.forAgent(agent)?.snapshot().presetId, 'atn-mesh')
})

test('native task write scopes fence claims and release on submit', async t => {
  const { ctx, agent, run, call } = await setup(t)
  const leases = run.kernel.workspaces!
  leases.createWorkspace('other', 'inherit')
  leases.acquire('other', ['owned.txt'])
  const task = await ctx.agentTeams.createTask(agent, { subject: 'Write', description: 'Update', writeScopes: ['owned.txt'] })
  const act = (action: string, offset: number, refs?: string[]) => call('mesh_task', {
    action, revision: task.revision + offset, id: task.id, refs,
  })
  assert.equal((await act('claim', 0)).isError, true)
  assert.equal(ctx.agentTeams.getTask(agent, task.id).revision, task.revision)
  leases.release('other')
  assert.equal((await act('claim', 0)).isError, false)
  assert.equal((await call('write_file', { path: 'owned.txt' })).isError, false)
  assert.equal((await act('start', 1)).isError, false)
  await call('mesh_open', { ref: 'manifest@1' })
  assert.equal((await act('submit', 2, ['manifest@1'])).isError, false)
  assert.equal((await call('write_file', { path: 'owned.txt' })).isError, true)
})

test('replacement of verified output never mints a receipt or strands the ledger reservation', async t => {
  const { ctx, call, run } = await setup(t)
  ctx.on('tools/post-execute', async () => ({ kind: 'accept', value: 'different' }))
  const result = await call('mesh_open', { ref: 'manifest@1' })
  assert.equal(result.value, 'different')
  assert.equal(run.owns('lead', ref), false)
  assert.equal(run.ledger.snapshot().held.derivations, 0)
})

test('artifact tags in model output are stopped at the same stream boundary as source tags', async t => {
  const { agent, run, model } = await setup(t)
  model.enqueue('root', [{ tool: 'post_board', args: { text: '[artifact:manifest@1]' } }])
  await drive(agent, 'attempt')
  assert.ok(!agent.session.snapshotEvents().some(e => e.type === 'tool/call'))
  assert.equal(run.lastDenial, 'evidence-not-owned')
})

test('non-owner, old workspace, and ACL-denied tool callers cannot act', async t => {
  const { ctx, rpc, agent, run, call, repo } = await setup(t, {}, { authorize: (_, permission) => permission !== 'pause' })
  const reader = ctx.connection.createPeer({ principal: { kind: 't5-reader', id: 'denied' } })
  await assert.rejects(rpc('getSnapshot', {}, reader), { code: 'remote-access/denied' })
  assert.equal(await rpc('executeControl', { action: { type: 'pause', actorId: 'lead' } }), null)
  assert.equal(run.kernel.roster.get('lead').state, 'working')
  const nested = join(repo, 'nested')
  mkdirSync(nested)
  await ctx.workingDirectory.set(agent, nested)
  assert.equal(await rpc('getSnapshot'), null)
  assert.equal((await call('mesh_open', { ref: 'manifest@1' })).isError, true)
})
