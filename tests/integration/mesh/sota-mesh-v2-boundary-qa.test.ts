import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import TeamService from '@deepseek-ai/dsh-agent-team'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { ToolCallId, type StreamChunk, type TokenUsage } from '@deepseek-ai/dsh-llm'
import Subagents from '@deepseek-ai/dsh-subagent'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { bootKernel, createHostAgent } from '../../fixtures/kernel.ts'
import { PointReads } from './peer-kernel.ts'
import { ResourceLedger } from '../../../src/mesh/ledger/index.ts'
import { ReceiptWal } from '../../../src/mesh/receipt-wal.ts'
import {
  MeshMonitor, ReceiptDispatch, SharedBoard, SotaMeshKernel, TaskDag, WakeQueue, WorkspaceLeases,
  meshSettings, type MeshOptions, type RunOptions,
} from '../../../src/mesh/preset.ts'

const ref = { id: 'manual', version: '1' }
const denied = /evidence-not-owned/
const scope = { workspaceId: 'workspace', rootId: 'root', runId: 'run' }
const limits = { requests: 4, tokens: 12, externalCost: 6, childSlots: 0, derivations: 1 }
const message = { actorId: 'lead', recipient: 'worker', kind: 'assignment' as const, pointer: 'task', operationId: 'one' }
const policy = { owns: () => false, verify: () => false, authorize: () => true, allowRoute: () => true }

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args],
    { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim()
}

async function native(t: TestContext, options: RunOptions = {}, config: MeshOptions = {}) {
  const home = mkdtempSync(join(tmpdir(), 'mesh-qa-'))
  const repo = join(home, 'repo')
  mkdirSync(repo)
  const kernel = await bootKernel(home, { presets: true, config: { enableMeshV2: true, meshV2: config } })
  const { ctx } = kernel
  t.after(async () => {
    await ctx.fiber.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  })
  await ctx.plugin(LocalFileSystem)
  await ctx.plugin(WorkingDirectory, { defaultDirectory: repo })
  await ctx.plugin(PointReads)
  await ctx.plugin(Subagents, { maxDepth: 2 })
  await ctx.plugin(TeamService, { defaultEnabled: false })
  await ctx.plugin(Connection)
  const agent = await createHostAgent({ ...kernel, scratch: repo }, 'root', 'mesh-v2')
  await ctx.agentTeams.setEnabled(agent, true)
  const run = await ctx.meshV2.open(agent, {
    workspaceId: scope.workspaceId, runId: scope.runId, walPath: join(home, 'qa.wal'), write: true,
    materials: new Map([['manual@1', 'fixture'], ['manual@2', 'revision']]),
    estimate: {
      subtasks: ['a', 'b'].map(id => ({ id, ms: 100, paths: [id] })), slots: 2, starts: 2,
      tokensPerWorker: 10, projectedSoloMicros: 100, projectedMeshMicros: 110, remainingMs: 300,
    },
    ...options,
  })
  let seq = 0
  async function call(name: string, args: object, operationId = 'qa-' + ++seq) {
    const batch = await ctx.tools.execute({ agent, signal: new AbortController().signal, calls: [
      { type: 'tool-call', id: ToolCallId(operationId), name, arguments: JSON.stringify(args) },
    ] })
    return batch.results[0].result
  }
  const executed: string[] = []
  for (const name of ['rename_file', 'post_board', 'complete_task']) {
    ctx.tools.register({ name, description: name, parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'string' }, render: () => [{ type: 'text', text: 'ok' }] },
      async execute() { executed.push(name); return 'ok' } })
  }
  return { kernel, ctx, agent, run, home, repo, call, executed }
}

test('W1 lease matching and conflicts agree on separators, Windows case and drive spelling', t => {
  const repo = process.cwd()
  const drive = repo[0] === repo[0].toUpperCase() ? repo[0].toLowerCase() : repo[0].toUpperCase()
  const other = process.platform === 'win32' ? drive + repo.slice(1) : repo
  const a = new WorkspaceLeases({ repo })
  const b = new WorkspaceLeases({ repo: other })
  t.after(() => { a.stop(); b.stop() })
  a.createWorkspace('a', 'inherit')
  b.createWorkspace('b', 'inherit')
  a.acquire('a', ['SRC\\Foo.ts', 'lib/**/*.ts'])
  assert.equal(a.authorizeWrite('a', 'SRC/Foo.ts'), true)
  assert.equal(a.authorizeWrite('a', 'lib\\nested\\a.ts'), true)
  assert.throws(() => b.acquire('b', ['src/foo.ts']), /lease-conflict/)
  if (process.platform === 'win32') {
    assert.equal(a.authorizeWrite('a', 'src/foo.ts'), true)
    assert.equal(a.authorizeWrite('a', 'LIB\\Nested\\A.TS'), true)
  } else assert.throws(() => a.authorizeWrite('a', 'src/foo.ts'), /write-denied/)
})

test('W2 harmless dot segments match, absolute and parent paths remain outside leases', t => {
  const work = new WorkspaceLeases({ repo: process.cwd() })
  t.after(() => work.stop())
  work.createWorkspace('a', 'inherit')
  work.acquire('a', ['src/a.ts'])
  for (const path of ['../src/a.ts', 'src/../src/a.ts', '.\\..\\src\\a.ts', 'C:\\src\\a.ts', 'c:/src/a.ts',
    'C:src/a.ts', '/src/a.ts', '\\\\host\\src\\a.ts', '.', 'src/a.ts/.']) {
    assert.throws(() => work.authorizeWrite('a', path), /unsafe-path/, path)
    assert.throws(() => work.acquire('a', [path]), /unsafe-path/, path)
  }
  assert.equal(work.authorizeWrite('a', './src/a.ts'), true)
  work.acquire('a', ['.\\src\\.\\a.ts'])
  assert.equal(work.authorizeWrite('a', 'src/a.ts'), true)
})

test('W3 native rename checks both ends before charging or entering the tool', async t => {
  const { repo, call, run, executed } = await native(t)
  git(repo, 'init', '-q')
  run.acquire('lead', ['src/*.ts'])
  const before = run.ledger.snapshot()
  for (const args of [
    { from: 'src\\a.ts', to: 'docs/a.ts' },
    { source: 'docs/a.ts', destination: 'src/b.ts' },
    { changes: [{ oldPath: 'src/a.ts', newPath: '..\\dst.ts' }] },
    { path: 'src/a.ts', destination: 'c:\\src\\b.ts' },
  ]) assert.equal((await call('rename_file', args)).isError, true)
  assert.deepEqual(executed, [])
  assert.deepEqual(run.ledger.snapshot(), before)
  assert.equal((await call('rename_file', { from: 'src\\a.ts', to: 'src/b.ts' })).isError, false)
  assert.deepEqual(executed, ['rename_file'])
})

test('W4 invalid run and actor branch components never reach Git', () => {
  let calls = 0
  const options = { repo: process.cwd(), directory: process.cwd(), git: () => { calls++; return '' } }
  const work = new WorkspaceLeases(options)
  for (const id of ['--flag', 'bad..name', 'name.lock', 'a/b', 'a\\b', 'a@{1}', 'a b', 'tail.', 'bad:ref']) {
    assert.throws(() => new WorkspaceLeases({ ...options, run: id }), /invalid-workspace-id/)
    assert.throws(() => work.createWorkspace(id, 'branch'), /invalid-workspace-id/)
  }
  assert.equal(calls, 0)
})

function candidate(repo: string, work: WorkspaceLeases) {
  git(repo, 'init', '-q')
  git(repo, 'config', 'user.name', 'fixture')
  git(repo, 'config', 'user.email', 'fixture@example.invalid')
  git(repo, 'commit', '--allow-empty', '-qm', 'base')
  const tree = work.createWorkspace('worker', 'branch')
  assert.equal(git(repo, 'check-ref-format', '--branch', tree.branch!), 'mesh/run/worker')
  work.acquire('worker', ['file'])
  writeFileSync(join(tree.cwd, 'file'), 'candidate\n')
  git(tree.cwd, 'add', 'file')
  git(tree.cwd, 'commit', '-qm', 'candidate')
  return tree
}

test('W5 cleanup retains the dirty tree, unmerged commit, branch and lease', async t => {
  const { repo, run } = await native(t)
  const work = run.kernel.workspaces!
  const tree = candidate(repo, work)
  const draft = join(tree.cwd, 'draft')
  writeFileSync(draft, 'pending')
  assert.throws(() => work.disposeWorkspace('worker'), /unmerged-workspace/)
  assert.equal(readFileSync(draft, 'utf8'), 'pending')
  assert.equal(work.authorizeWrite('worker', 'file'), true)
  rmSync(draft)
  assert.throws(() => work.disposeWorkspace('worker'), /unmerged-workspace/)
  assert.equal(git(repo, 'rev-parse', tree.branch!), git(tree.cwd, 'rev-parse', 'HEAD'))
})

test('E1 native receipts bind actor, run and version even under the same workspace and alias', async t => {
  const { ctx, kernel, repo, run, home, call, executed } = await native(t)
  assert.equal((await call('mesh_open', { ref: 'manual@1' })).isError, false)
  assert.equal(run.owns('lead', ref), true)
  assert.equal(run.owns('worker', ref), false)
  assert.equal(run.owns('lead', { ...ref, version: '2' }), false)
  const other = await createHostAgent({ ...kernel, scratch: repo }, 'second', 'mesh-v2')
  const next = await ctx.meshV2.open(other, { ...run.options, runId: 'other', walPath: join(home, 'other.wal') })
  assert.equal(next.owns('lead', ref), false)
  assert.deepEqual(await run.wal.query({ ...scope, runId: 'other' }), [])
  assert.throws(() => next.kernel.board.post('lead', { topic: 'team', text: '[source:manual@1]' }), denied)
  assert.equal((await call('complete_task', { refs: ['manual@2'] })).isError, true)
  assert.equal((await call('complete_task', { refs: ['manual@1'] })).isError, false)
  assert.deepEqual(executed, ['complete_task'])
})

test('E2 revoked reads disappear from receipt lookup and cannot authorize completion or posts', async t => {
  let allowed = true
  const { run, call, executed } = await native(t, { readAllowed: () => allowed })
  assert.equal((await call('mesh_open', { ref: 'manual@1' })).isError, false)
  const lookup = () => call('mesh_look', { view: 'receipt' })
  assert.deepEqual(JSON.parse(String((await lookup()).value)), [ref])
  allowed = false
  assert.equal(run.owns('lead', ref), false)
  assert.equal((await call('complete_task', { evidence: [ref] })).isError, true)
  assert.throws(() => run.kernel.board.post('lead', { topic: 'team', text: '[receipt:manual@1]' }), denied)
  assert.deepEqual(executed, [])
  assert.deepEqual(JSON.parse(String((await lookup()).value)), [])
  assert.equal((await run.wal.query(scope))[0].state, 'opened')
})

const citations = [
  '**[source:manual@1]**',
  '```ts\nconst citation = "[artifact:manual@1]"\n```',
  JSON.stringify({ note: { body: '[receipt:manual@1]' } }),
]

test('E3 board validates Markdown, code and JSON citations before persisting or queuing', () => {
  const wakes = new WakeQueue()
  const board = new SharedBoard({ wakes, owns: (actor, r) => actor === 'lead' && r.id === ref.id && r.version === '1' })
  board.define('team', ['lead', 'worker'])
  board.subscribe('worker', 'team')
  for (const text of [...citations.map(s => s.replace('@1', '@2')), '[artifact:manual]', '[source:manual@]',
    '{"nested":{"refs":[{"id":"manual","version":"2"}]}}']) {
    assert.throws(() => board.post('lead', { topic: 'team', text, refs: [ref] }), denied)
  }
  assert.deepEqual(board.replay('lead'), [])
  assert.deepEqual(wakes.take(), [])
  for (const text of citations) assert.deepEqual(board.post('lead', { topic: 'team', text }).refs, [ref])
  assert.equal(wakes.take().length, 1)
})

test('E4 native tool checks citations in Markdown, code, JSON values and object keys', async t => {
  const { call, executed } = await native(t)
  assert.equal((await call('mesh_open', { ref: 'manual@1' })).isError, false)
  for (const text of citations) {
    assert.equal((await call('post_board', { text })).isError, false)
    const result = await call('post_board', { text: text.replace('@1', '@2'), refs: [ref] })
    assert.equal(result.isError, true)
    assert.match(JSON.stringify(result.content), denied)
  }
  const badKey = await call('post_board', { fields: { '[source:manual@2]': 'note' } })
  assert.equal(badKey.isError, true)
  assert.match(JSON.stringify(badKey.content), denied)
  assert.equal(executed.length, citations.length)
})

test('E5 native tool and board reject missing citation versions consistently', async t => {
  const { run, call, executed } = await native(t)
  for (const text of ['[source:manual]', '[receipt:manual@]', '`[artifact:manual@1@2]`']) {
    assert.throws(() => run.kernel.board.post('lead', { topic: 'team', text }), denied)
    const result = await call('post_board', { text })
    assert.equal(result.isError, true)
    assert.match(JSON.stringify(result.content), denied)
  }
  assert.deepEqual(executed, [])
})

test('E6 submit requires the lease owner and verification rechecks that owner’s live evidence', () => {
  let granted = true
  let verified = 0
  const tasks = new TaskDag({
    owns: (actor, r) => granted && actor === 'worker' && r.id === ref.id && r.version === '1',
    verify: () => { verified++; return true },
  })
  tasks.create('task')
  tasks.claim('task', 'worker', 0)
  const started = tasks.start('task', 'worker', 1)
  assert.throws(() => tasks.submit('task', 'lead', 2, [ref]), /not-owner/)
  assert.throws(() => tasks.submit('task', 'worker', 2, [{ ...ref, version: '2' }]), denied)
  assert.deepEqual(tasks.get('task'), started)
  const submitted = tasks.submit('task', 'worker', 2, [ref])
  assert.throws(() => tasks.verify('task', 'worker', 3), /independent-review-required/)
  granted = false
  assert.throws(() => tasks.verify('task', 'lead', 3), denied)
  assert.equal(verified, 0)
  assert.deepEqual(tasks.get('task'), submitted)
  granted = true
  assert.equal(tasks.verify('task', 'lead', 3).state, 'done')
  assert.equal(verified, 1)
})

test('R1 topic revocation hides threads on read, replay and wake without widening the original audience', () => {
  const grants = new Set(['lead', 'worker'])
  const wakes = new WakeQueue()
  const board = new SharedBoard({ wakes, owns: policy.owns, canRead: actor => grants.has(actor) })
  board.define('team', ['lead', 'worker', 'late'])
  const parent = board.post('lead', { topic: 'team', text: '@worker review' })
  board.post('lead', { topic: 'team', text: 'detail', parent: parent.id })
  assert.equal(board.read('worker', 'team').length, 2)
  grants.delete('worker')
  grants.add('late')
  for (const actor of ['worker', 'late']) {
    assert.deepEqual(board.read(actor, 'team'), [])
    assert.deepEqual(board.replay(actor), [])
    assert.throws(() => board.post(actor, { topic: 'team', parent: parent.id, text: 'reply' }), /forbidden/)
  }
  assert.deepEqual(wakes.take(), [])
  grants.add('worker')
  assert.deepEqual(board.replay('worker'), board.read('lead', 'team'))
})

test('R2 native control and snapshots reject a different session or run epoch', async t => {
  const { run } = await native(t)
  const actor = { actorId: 'lead', preset: 'sota-mesh-v2', sessionId: 'root', epoch: 'run' }
  assert.equal(run.kernel.getMissionControlSnapshot(actor).stopped, false)
  for (const stale of [{ sessionId: 'other' }, { epoch: 'other' }]) {
    assert.throws(() => run.kernel.getMissionControlSnapshot({ ...actor, ...stale }), /forbidden/)
    assert.throws(() => run.kernel.executeControlAction({ ...actor, ...stale }, { kind: 'stopAll' }), /forbidden/)
  }
  assert.equal(run.kernel.getMissionControlSnapshot(actor).stopped, false)
})

async function delivery(t: TestContext, fail = false) {
  const home = mkdtempSync(join(tmpdir(), 'mesh-delivery-'))
  const path = join(home, 'test.wal')
  const wal = await ReceiptWal.create(path, op => op.runId === scope.runId)
  t.after(async () => {
    await wal.close()
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  })
  const ledger = new ResourceLedger({ limits })
  const sent: string[] = []
  const dispatch = await ReceiptDispatch.connect({ scope, ledger, wal, deliver: msg => {
    sent.push(msg.operationId)
    if (fail) throw new Error('delivery interrupted')
    return 'delivered'
  } })
  return { path, wal, ledger, sent, dispatch }
}

function worker(kernel: SotaMeshKernel) {
  kernel.roster.spawn('worker', 'chat', { model: 'deterministic', effort: 'low' })
  kernel.roster.start('worker')
}

for (const mode of ['same', 'distinct'] as const) {
  const ids = ['one', mode === 'same' ? 'one' : 'two']

  test('C1 concurrent approveMerge with ' + mode + ' RPC IDs consumes one fresh review', async t => {
    const { ctx, run, repo } = await native(t)
    const work = run.kernel.workspaces!
    const tree = candidate(repo, work)
    const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
    const epochs = { grantEpoch: 1, loginEpoch: 1 }
    ctx.provide('meshV2Authority', {
      connectionOf: caller => caller === peer ? {
        ...epochs, ...scope, cwd: run.cwd, origin: 'local', sessions: new Set(['root']),
      } : undefined,
      currentEpochs: () => epochs,
    })
    const review = () => ctx.typertGateway.invoke({
      peer, namespace: 'dsh-atn', method: 'getSnapshot', args: { sessionId: 'root' },
    })
    const transport = ctx.connection.createSharedFetchHandler('/api')
    async function approve(rpcId: string) {
      const method = 'dsh-atn/executeControl'
      const args = { sessionId: 'root', action: { type: 'approveMerge', workspaceId: 'worker' } }
      const response = await transport.fetch(new Request('http://localhost/api/' + method, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', method, rpcId, payload: { args } }),
      }), peer)
      assert.equal(response.status, 200)
      const envelope = JSON.parse(await response.text())
      assert.equal(envelope.rpcId, rpcId)
      assert.equal(envelope.result.ok, true)
      return envelope.result.value
    }
    assert.ok(await review())
    work.acquire('worker', ['file'])
    assert.equal(await approve('stale'), null)
    assert.equal(git(repo, 'rev-parse', work.integrationRef), tree.base)
    assert.ok(await review())
    const results = await Promise.all(ids.map(approve))
    assert.deepEqual(results.filter(Boolean), [{ ok: true, accepted: true }])
    assert.equal(results.filter(r => r === null).length, 1)
    assert.equal(git(repo, 'rev-list', '--first-parent', '--count', tree.base + '..' + work.integrationRef), '1')
    assert.equal(git(repo, 'show', work.integrationRef + ':file'), 'candidate')
    assert.equal(git(repo, 'rev-parse', 'HEAD'), tree.base)
  })

  test('C2 concurrent native claim with ' + mode + ' tool call IDs commits one revision', async t => {
    const { ctx, agent, run, call } = await native(t)
    const task = await ctx.agentTeams.createTask(agent, { subject: 'Review', description: 'Fixture' })
    const args = { id: task.id, action: 'claim', revision: task.revision }
    const results = await Promise.all(ids.map(id => call('mesh_task', args, id)))
    assert.deepEqual(results.map(r => r.isError).sort(), [false, true])
    const row = ctx.agentTeams.getTask(agent, task.id)
    assert.equal(row.ownerId, agent.id)
    assert.equal(row.revision, task.revision + 1)
    assert.equal(run.kernel.tasks.get(task.id).revision, row.revision)
    assert.equal(run.kernel.tasks.get(task.id).owner, 'lead')
    assert.equal(run.ledger.snapshot().held.derivations, 0)
  })

  test('C3 concurrent assign with ' + mode + ' operation IDs delivers and charges once', async t => {
    const { dispatch, wal, ledger, sent } = await delivery(t)
    const kernel = new SotaMeshKernel({ ...policy, dispatch })
    worker(kernel)
    kernel.tasks.create('task')
    const results = await Promise.allSettled(ids.map(id => kernel.assign('lead', 'worker', 'task', 0, id)))
    const success = results.filter(r => r.status === 'fulfilled')
    assert.equal(success.length, mode === 'same' ? 2 : 1)
    assert.equal(new Set(success.map(r => r.value.key)).size, 1)
    if (mode === 'distinct') {
      const failure = results.find(r => r.status === 'rejected')!
      assert.match(failure.reason.message, /stale-revision/)
    }
    const receipts = await wal.query(scope)
    assert.deepEqual(receipts.map(r => r.state).sort(), mode === 'same' ? ['accepted'] : ['accepted', 'failed'])
    assert.equal(kernel.tasks.get('task').revision, 1)
    assert.equal(kernel.roster.get('worker').task, 'task')
    assert.equal(sent.length, 1)
    assert.equal(ledger.snapshot().held.requests, 0)
    assert.equal(ledger.snapshot().spent.requests, 1)
    assert.equal((await kernel.assign('lead', 'worker', 'task', 0, sent[0])).state, 'delivered')
    assert.equal(sent.length, 1)
  })
}

test('C4 one operation ID cannot concurrently bind different assignees', async t => {
  const { dispatch, sent, ledger, wal } = await delivery(t)
  const results = await Promise.allSettled(['a', 'b'].map(recipient => dispatch.send({ ...message, recipient })))
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.match(results.find(r => r.status === 'rejected')!.reason.message, /operation-conflict/)
  assert.equal((await wal.query(scope)).length, 1)
  assert.deepEqual(sent, ['one'])
  assert.equal(ledger.snapshot().spent.requests, 1)
})

test('D1 delivery throw clears the hold, charges the attempt and prevents automatic retry', async t => {
  const { dispatch, sent, ledger, wal } = await delivery(t, true)
  const first = await dispatch.send(message)
  assert.equal(first.state, 'unknown')
  assert.deepEqual(await dispatch.send(message), first)
  assert.equal((await wal.query(scope))[0].state, 'unknown')
  assert.deepEqual(sent, ['one'])
  assert.equal(ledger.snapshot().held.requests, 0)
  assert.equal(ledger.snapshot().spent.requests, 1)
  assert.equal(ledger.snapshot().available.requests, limits.requests - 1)
})

test('D2 truncated final confirmation recovers the prefix, quarantines the claim and denies retries', async t => {
  const { dispatch, wal, path } = await delivery(t)
  await dispatch.send(message)
  const before = await wal.query(scope)
  await dispatch.send({ ...message, operationId: 'two' })
  await wal.close()
  truncateSync(path, readFileSync(path).length - 12)
  const torn = readFileSync(path)
  const recovered = await ReceiptWal.open(path, () => true)
  try {
    assert.equal(recovered.status, 'partial-tail')
    const rows = await recovered.query(scope)
    assert.deepEqual(rows.slice(0, 1), before)
    assert.deepEqual(rows.map(r => r.state), ['accepted', 'unknown'])
    const ledger = new ResourceLedger({ limits })
    let calls = 0
    const next = await ReceiptDispatch.connect({ scope, ledger, wal: recovered,
      deliver: () => { calls++; return 'delivered' } })
    await assert.rejects(next.send({ ...message, operationId: 'two' }), /wal-unavailable/)
    assert.equal(calls, 0)
    assert.equal(ledger.snapshot().spent.requests, 2)
    assert.equal(ledger.snapshot().held.requests, 0)
    assert.deepEqual(readFileSync(path), torn)
  } finally { await recovered.close() }
})

test('N1 token and cost settings reject invalid numbers and zero step allowances', () => {
  for (const field of ['tokensPerStep', 'costPerStep', 'maxTokens', 'maxCostMicros']) {
    for (const value of [-1, NaN, Infinity]) assert.throws(() => meshSettings({ [field]: value }))
    if (field.endsWith('PerStep')) assert.throws(() => meshSettings({ [field]: 0 }))
  }
  for (const field of ['tokens', 'externalCost']) {
    for (const value of [-1, NaN, Infinity]) {
      assert.throws(() => new ResourceLedger({ limits: { ...limits, [field]: value } }))
    }
  }
})

for (const cap of ['maxTokens', 'maxCostMicros']) {
  test('N2 zero ' + cap + ' blocks the first request and queued wakeups', async t => {
    const { run, agent } = await native(t, {}, { [cap]: 0 })
    const { kernel } = run
    worker(kernel)
    kernel.roster.sleep('worker')
    kernel.board.define('team', ['lead', 'worker'])
    kernel.board.post('lead', { topic: 'team', text: '@worker pending' })
    assert.equal(run.step(agent), false)
    assert.equal(run.stopBarrierActive, true)
    assert.equal(run.ledger.snapshot().held.requests, 0)
    assert.equal(run.ledger.snapshot().spent.requests, 0)
    assert.deepEqual(kernel.processWakes(), [])
    assert.equal(kernel.roster.get('worker').state, 'waiting')
  })
}

async function* reply(usage: TokenUsage): AsyncIterable<StreamChunk> {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text: 'ok' }
  yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } }
  yield { type: 'usage', usage }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

test('N3 zero usage settles once, fallback usage counts separate cache input', async t => {
  const { run, agent } = await native(t, {}, { tokensPerStep: 12, costPerStep: 3 })
  for (const usage of [{ inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    { inputTokens: 1, outputTokens: 1, cacheReadTokens: 3, cacheWriteTokens: 2, reasoningTokens: 1 }]) {
    assert.equal(run.step(agent), true)
    const published = []
    for await (const chunk of run.stream(agent, () => reply(usage))) published.push(chunk.type)
    assert.equal(published.length, 5)
    assert.equal(run.ledger.snapshot().spent.tokens, usage.totalTokens ?? 7)
  }
  assert.equal(run.ledger.snapshot().spent.externalCost, 6)
  assert.equal(run.ledger.snapshot().held.tokens, 0)
})

for (const [label, usage] of [
  ['negative total', { inputTokens: 0, outputTokens: 0, totalTokens: -1 }],
  ['NaN', { inputTokens: NaN, outputTokens: 1 }],
  ['infinity', { inputTokens: 1, outputTokens: Infinity }],
  ['offsetting negative input', { inputTokens: -1, outputTokens: 1 }],
  ['negative cache', { inputTokens: 1, outputTokens: 1, cacheReadTokens: -1, totalTokens: 2 }],
  ['negative reasoning', { inputTokens: 1, outputTokens: 1, reasoningTokens: -1, totalTokens: 2 }],
  ['zero total below observed usage', { inputTokens: 1, outputTokens: 1, totalTokens: 0 }],
] as const) {
  test('N4 invalid stream usage fails closed with bounded settlement — ' + label, async t => {
    const { run, agent } = await native(t, {}, { tokensPerStep: 12, costPerStep: 3 })
    assert.equal(run.step(agent), true)
    const published: string[] = []
    await assert.rejects(async () => {
      for await (const chunk of run.stream(agent, () => reply(usage))) published.push(chunk.type)
    }, denied)
    assert.deepEqual(published, [])
    const { spent, held } = run.ledger.snapshot()
    assert.equal(spent.tokens, 12)
    assert.equal(spent.externalCost, 3)
    assert.equal(held.tokens, 0)
    assert.equal(held.externalCost, 0)
  })
}

test('M1 cycle and self-loop rejection preserve all revisions and reverse edges', () => {
  const tasks = new TaskDag(policy)
  tasks.create('a')
  tasks.create('b', ['a'])
  tasks.create('c', ['b'])
  const before = tasks.list()
  assert.throws(() => tasks.edit('a', 0, ['c']), /cycle/)
  assert.throws(() => tasks.edit('b', 0, ['b']), /cycle/)
  assert.throws(() => tasks.create('d', ['d']), /cycle/)
  assert.deepEqual(tasks.list(), before)
})

test('M2 monitor cooldown deduplicates per subject and cause through the exact boundary', () => {
  const monitor = new MeshMonitor({ cooldownMs: 10, ackMs: 2, stallMs: 2 })
  const event = {
    pending: [{ key: 'a', since: 0 }, { key: 'a', since: 0 }, { key: 'b', since: 0 }],
    workers: [{ id: 'a', lastProgressMs: 0, state: 'working' }],
  }
  const first = monitor.observe({ ...event, now: 2 })
  assert.deepEqual(first.map(a => [a.subject, a.cause]), [['a', 'stalled'], ['a', 'unacknowledged'], ['b', 'unacknowledged']])
  for (const now of [2, 3, 11]) assert.deepEqual(monitor.observe({ ...event, now }), [])
  assert.deepEqual(monitor.observe({ ...event, now: 12 }), first)
})

test('M3 stopAll fences queued mentions and ready-task wakeups', () => {
  const kernel = new SotaMeshKernel({ ...policy, owns: () => true, verify: () => true })
  worker(kernel)
  kernel.roster.sleep('worker')
  kernel.board.define('team', ['lead', 'worker'])
  kernel.board.post('lead', { topic: 'team', text: '@worker first' })
  assert.deepEqual(kernel.processWakes(), ['worker'])
  kernel.roster.sleep('worker')
  const tasks = kernel.tasks
  tasks.create('a')
  tasks.create('b', ['a'])
  kernel.watchTask('worker', 'b')
  tasks.claim('a', 'lead', 0)
  tasks.start('a', 'lead', 1)
  tasks.submit('a', 'lead', 2, [ref])
  tasks.verify('a', 'reviewer', 3)
  assert.equal(tasks.get('b').ready, true)
  kernel.board.post('lead', { topic: 'team', text: '@worker second' })
  kernel.executeControlAction({ actorId: 'lead', preset: 'sota-mesh-v2' }, { kind: 'stopAll' })
  assert.deepEqual(kernel.processWakes(), [])
  assert.deepEqual(kernel.roster.runnable(), [])
  assert.equal(kernel.roster.get('worker').state, 'retired')
})
