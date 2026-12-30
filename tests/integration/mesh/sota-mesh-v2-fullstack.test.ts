import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { act } from 'react'
import { tsImport } from 'tsx/esm/api'
import type { Agent } from '@deepseek-ai/dsh-agent'
import TeamService from '@deepseek-ai/dsh-agent-team'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import Subagents from '@deepseek-ai/dsh-subagent'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { meshMissionControlSnapshotSchema, validateControlAction } from '../../../src/mesh/mission-control-protocol.ts'
import { projectionKey, SotaMeshKernel } from '../../../src/mesh/preset.ts'
import { bootKernel, createHostAgent, drive, settle } from '../../fixtures/kernel.ts'
import { PointReads } from './peer-kernel.ts'

const estimate = {
  subtasks: ['edit', 'docs'].map(id => ({ id, ms: 100, paths: [id + '.txt'] })),
  verification: true, slots: 3, starts: 3, remainingTokens: 10000, tokensPerWorker: 100,
  projectedSoloMicros: 100, projectedMeshMicros: 110, overheadMs: 10, remainingMs: 300,
}
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args],
  { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim()

async function host(t: TestContext, serial = false) {
  for (const name of ['api-gateway', 'client-connection', 'typert-registry', 'typert-protocol', 'agent-preset-registry']) {
    assert.equal(createRequire(import.meta.url)('@deepseek-ai/dsh-' + name + '/package.json').version, '0.4.1-alpha.1')
  }
  const home = mkdtempSync(join(tmpdir(), 'mesh-wire-'))
  const repo = join(home, 'repo')
  mkdirSync(repo)
  git(repo, 'init', '-q')
  git(repo, 'config', 'user.name', 'fixture')
  git(repo, 'config', 'user.email', 'fixture@example.invalid')
  writeFileSync(join(repo, 'edit.txt'), 'base\n')
  git(repo, 'add', 'edit.txt')
  git(repo, 'commit', '-qm', 'base')
  const k = await bootKernel(home, { presets: true, config: {
    enableMeshV2: true, meshV2: { models: ['deterministic', 'alternate'] },
  } })
  const { ctx } = k
  t.after(async () => {
    await ctx.fiber.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  })
  await ctx.plugin(LocalFileSystem)
  await ctx.plugin(WorkingDirectory, { defaultDirectory: repo })
  await ctx.plugin(PointReads)
  await ctx.plugin(Subagents, { maxDepth: 2 })
  await ctx.plugin(Spawn)
  await ctx.plugin(TeamService, { defaultEnabled: false })
  await ctx.plugin(Connection)
  const agent = await createHostAgent({ ...k, scratch: repo }, 'root', serial ? 'atn-mesh' : 'mesh-v2')
  await ctx.agentTeams.setEnabled(agent, true)
  const run = await ctx.meshV2.open(agent, {
    workspaceId: 'workspace', runId: 'wire', directory: join(home, 'trees'), walPath: join(home, 'receipts.wal'),
    estimate: serial ? { ...estimate, subtasks: estimate.subtasks.slice(0, 1) } : estimate,
    write: true, materials: new Map([['check@1', 'fixture check']]),
    verify: (reviewer, row) => reviewer === 'reviewer' && row.owner !== reviewer &&
      row.evidence.some(ref => ref.id === 'check' && ref.version === '1') &&
      git(repo, 'show', 'mesh/wire/' + row.owner + ':edit.txt') === 'verified edit',
  })
  assert.ok(run.kernel instanceof SotaMeshKernel)
  const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const grant = { ...run.scope, cwd: run.cwd, origin: 'local' as const, sessions: new Set(['root']),
    grantEpoch: 1, loginEpoch: 1 }
  ctx.provide('meshV2Authority', { connectionOf: peer => peer === owner ? grant : undefined, currentEpochs: () => grant })
  const transport = ctx.connection.createSharedFetchHandler('/api')
  let seq = 0
  async function call(caller: Agent, name: string, args: object) {
    const batch = await ctx.tools.execute({ agent: caller, signal: new AbortController().signal, calls: [
      { type: 'tool-call', id: ToolCallId('wire-' + ++seq), name, arguments: JSON.stringify(args) },
    ] })
    return batch.results[0].result
  }
  return { ...k, repo, agent, run, owner, call, transport }
}

test('canonical actions retain the native identifier, route and board limits', () => {
  const post = { type: 'postBoard', channel: 'team', body: 'read', mentions: [], evidenceIds: [] }
  for (const invalid of [
    { type: 'wake', actorId: 'x'.repeat(129) },
    { type: 'switchModel', actorId: 'lead', model: 'alternate', effort: 'unknown', reason: 'review' },
    { ...post, body: 'a'.repeat(4097) }, { ...post, mentions: Array(9).fill('lead') },
    { ...post, evidenceIds: Array(5).fill('check@1') },
  ]) assert.equal(validateControlAction(invalid), false)
})

test('serial alias adds zero Mesh tool bytes and Gateway rejects actions outside the canonical protocol', async t => {
  const { ctx, agent, model, run, owner } = await host(t, true)
  const rpc = (method: string, args: object) => ctx.typertGateway.invoke({
    peer: owner, namespace: 'dsh-atn', method, args: { sessionId: agent.id, ...args },
  })
  const view = meshMissionControlSnapshotSchema.parse(await rpc('mesh-v2', { method: 'getSnapshot' }))
  assert.equal(view.presetId, 'atn-mesh')
  assert.equal(view.route.mode, 'solo')
  assert.equal(view.route.autoRouted, true)
  const { tools, guidance } = run.surface(agent)
  assert.equal(Buffer.byteLength(tools.map(tool => JSON.stringify(tool)).join('') + guidance), 0)
  await drive(agent, 'Serial task')
  assert.deepEqual(model.toolSets[0].tools.filter(name => name.startsWith('mesh_')), [])
  const action = { type: 'postBoard', channel: 'team', body: '  ', mentions: ['lead'], evidenceIds: [] }
  assert.equal(validateControlAction(action), false)
  assert.equal(await rpc('executeControl', { action }), null, 'mentions cannot turn a blank body into a valid post')
  assert.deepEqual(run.kernel.board.replay('lead'), [])
})

async function reviewedBranch(k: Awaited<ReturnType<typeof host>>) {
  const { ctx, agent, run, repo, model, call } = k
  const task = await ctx.agentTeams.createTask(agent, { subject: 'Edit', description: 'Edit file', writeScopes: ['edit.txt'] })
  const next = await ctx.agentTeams.createTask(agent, { subject: 'Publish', description: 'Follow up', blockedBy: [task.id] })
  // Hold the scripted worker's first request while driving its real scoped ToolService.
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  let ready!: (caller: Agent) => void
  const started = new Promise<Agent>(resolve => { ready = resolve })
  ctx.on('agent/request', async ({ agent: caller }, proceed) => {
    if (caller !== agent) { ready(caller); await held }
    return proceed()
  })
  let writes = 0
  ctx.tools.register({ name: 'edit', description: 'Edit fixture', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: () => [{ type: 'text', text: 'ok' }] },
    async execute(_, exec) {
      writes++
      writeFileSync(join(ctx.meshV2.directory(exec.agent!), 'edit.txt'), 'verified edit\n')
      return 'ok'
    },
  })
  const worker = await run.invite('spawn', 'Edit', 'branch')
  const { id, childId } = worker
  const leases = run.kernel.workspaces!
  try {
    const child = await Promise.race([started, worker.result.then(() => assert.fail('worker ended before request'))])
    assert.equal(child.id, childId)
    const tree = ctx.meshV2.directory(child)
    assert.notEqual(tree, repo)
    const actTask = (action: string, offset: number, refs?: string[]) =>
      call(child, 'mesh_task', { id: task.id, action, revision: task.revision + offset, refs })
    assert.equal((await actTask('claim', 0)).isError, false)
    assert.throws(() => run.acquire('lead', ['edit.txt']), /lease-conflict/)
    assert.equal((await call(agent, 'edit', { path: 'edit.txt' })).isError, true)
    assert.equal(run.snapshot().custody.recentRefusals.at(-1)?.channel, 'preTool')
    assert.equal(writes, 0)
    assert.equal((await actTask('start', 1)).isError, false)
    assert.equal((await call(child, 'edit', { path: 'edit.txt' })).isError, false)
    assert.equal(writes, 1)
    git(tree, 'commit', '-qam', 'isolated edit')
    assert.equal(readFileSync(join(repo, 'edit.txt'), 'utf8'), 'base\n')
    const denied = await actTask('submit', 2, ['check@1'])
    assert.equal(denied.isError, true)
    assert.match(JSON.stringify(denied.content), /evidence-not-owned/)
    assert.equal((await call(child, 'mesh_open', { ref: 'check@1' })).isError, false)
    assert.equal((await actTask('submit', 2, ['check@1'])).isError, false)
    assert.throws(() => leases.authorizeWrite(id, 'edit.txt'), /write-lease-required/)
    assert.equal(ctx.agentTeams.getTask(agent, next.id).ready, false)
    await assert.rejects(run.verify(task.id, task.revision + 3, id), /independent-review-required/)
    await run.verify(task.id, task.revision + 3, 'reviewer')
    assert.equal(run.kernel.tasks.get(task.id).state, 'done')
    assert.equal(ctx.agentTeams.getTask(agent, next.id).ready, true)
  } finally {
    release()
    await worker.result
  }
  assert.equal(run.kernel.roster.get(id).state, 'waiting')
  const requests = () => model.requests.filter(r => r.sessionId === childId).length
  const before = requests()
  const post = { to: 'team', text: '@' + id + ' check', refs: ['check@1'] }
  const denied = await call(agent, 'mesh_send', post)
  assert.equal(denied.isError, true)
  assert.match(JSON.stringify(denied.content), /evidence-not-owned/)
  assert.deepEqual(run.kernel.board.replay('lead'), [])
  assert.equal(requests(), before)
  assert.equal((await call(agent, 'mesh_open', { ref: 'check@1' })).isError, false)
  assert.equal((await call(agent, 'mesh_send', post)).isError, false)
  await settle(k)
  assert.equal(requests(), before + 1)
  assert.equal(run.snapshot().board[0].evidenceRefs[0].verified, true)
  return id
}

const sidebar = {
  skip: process.env.SIDEBAR_PACKAGE_DIR ? false : 'requires Better Sidebar 0.37.0', timeout: 120000,
}

async function connect(t: TestContext, { ctx, agent, owner, transport }: Awaited<ReturnType<typeof host>>) {
  const projection = ctx.sessionProjections.getProjections(agent.session).values[projectionKey]
  assert.deepEqual(projection?.roster, [])
  const { mountSidebar } = await tsImport('../../client/mesh/fullstack-sidebar.tsx', {
    parentURL: import.meta.url, tsconfig: 'tsconfig.client-test.json',
  })
  const endpoints: string[] = []
  const commands: string[] = []
  let replies = 0
  let frames = 0
  let ended = false
  const h = await mountSidebar(t, agent.id, projection!.presetId, { projection, transport: {
    async fetch(input: string | URL, init: RequestInit) {
      const request = new Request(new URL(input, 'http://localhost/'), init)
      const { method, payload } = await request.clone().json()
      endpoints.push(method)
      if (payload.args.action) commands.push(payload.args.action.type)
      const response = await transport.fetch(request, owner)
      replies++
      return response
    },
    async *openStream(endpoint: string, payload: unknown, signal: AbortSignal, uplink: AsyncIterable<unknown>) {
      endpoints.push(endpoint)
      const stream = await ctx.typertGateway.wireStream.open(endpoint, payload, uplink, owner, signal)
      for await (const item of stream) {
        frames++
        yield meshMissionControlSnapshotSchema.parse(item)
      }
      ended = true
    },
  } })
  // Real model selection and Session persistence can outlive the click's React batch.
  async function settled(expectedReplies: number, ready: () => boolean) {
    const deadline = Date.now() + 15000
    while (replies < expectedReplies || h.text().includes('处理中') || !ready()) {
      assert.doesNotMatch(h.text(), /加载失败|操作失败/)
      assert.ok(Date.now() < deadline, 'timed out waiting for response and stream update ' + expectedReplies)
      await act(async () => { await delay(20) })
    }
  }
  await settled(1, () => frames > 0)
  assert.deepEqual(endpoints.sort(), ['dsh-atn/getSnapshot', 'dsh-atn/subscribe'])
  return { h, commands, endpoints, settled, frames: () => frames, ended: () => ended }
}

test('Better Sidebar → Connection → Typert → Mesh v2 → reviewed Git integration and stop', sidebar, async t => {
  const k = await host(t)
  const { ctx, repo, run, agent } = k
  const base = git(repo, 'rev-parse', 'HEAD')
  assert.equal(run.snapshot().route.mode, 'mesh')
  assert.equal(run.snapshot().route.autoRouted, true)
  const worker = await reviewedBranch(k)
  const ref = 'refs/mesh/wire/integration'
  assert.equal(git(repo, 'rev-parse', ref), base)
  const { h, commands, endpoints, settled, frames } = await connect(t, k)
  // The tab is already open when the host grants a new fence after submit and sleep.
  run.acquire(worker, ['edit.txt'])
  await h.click('成员')
  await h.click('切换模型 ' + worker)
  h.input('模型', 'alternate')
  h.input('推理强度', 'high')
  h.input('原因', 'Review')
  const initialFrames = frames()
  await h.click('应用模型')
  await settled(2, () => h.text().includes('alternate · high'))
  assert.deepEqual(run.kernel.roster.get(worker).route, { model: 'alternate', effort: 'high' })
  assert.ok(frames() > initialFrames)
  assert.match(h.text(), /alternate · high/)
  await h.click('工作区')
  await h.click('批准合并 ' + worker)
  await settled(3, () => h.text().includes('确认合并'))
  assert.equal(endpoints.at(-1), 'dsh-atn/getSnapshot', 'read the review before the operator confirms')
  assert.equal(git(repo, 'rev-parse', ref), base)
  await h.click('确认合并')
  await settled(4, () => h.text().includes('merged'))
  assert.notEqual(git(repo, 'rev-parse', ref), base)
  assert.equal(git(repo, 'show', ref + ':edit.txt'), 'verified edit')
  assert.equal(git(repo, 'rev-parse', 'HEAD'), base)
  assert.equal(git(repo, 'status', '--porcelain'), '')
  assert.match(h.text(), /merged/)
  await h.click('紧急停止')
  await h.click('确认停止全部')
  await settled(5, () => h.text().includes('停止屏障已启用'))
  assert.ok(run.stopBarrierActive)
  assert.match(h.text(), /停止屏障已启用/)
  assert.deepEqual(commands, ['switchModel', 'approveMerge', 'stopAll'])
  assert.equal(endpoints.filter(name => name === 'dsh-atn/getSnapshot').length, 2)
  assert.equal(endpoints.filter(name => name === 'dsh-atn/executeControl').length, 3)
  await assert.rejects(ctx.agentPresets.select(agent, 'standard'), { code: 'agent-preset/locked' })
  await h.hide()
})

test('an allowed pre-turn preset switch ends the Gateway stream before the client list refreshes', sidebar, async t => {
  const k = await host(t)
  const { ctx, agent } = k
  const { h, ended } = await connect(t, k)
  assert.match(h.text(), /紧急停止/)
  assert.equal(ended(), false)
  // Keep the list stale until the Gateway itself has ended the active stream.
  await act(async () => { await ctx.agentPresets.select(agent, 'standard') })
  assert.equal(ended(), true)
  assert.match(h.text(), /锁定/)
  assert.doesNotMatch(h.text(), /Mission Control|紧急停止/)
  await h.changePreset('standard')
  assert.equal(h.tab(), undefined)
})
