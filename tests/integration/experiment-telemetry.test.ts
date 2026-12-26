import { setHostKnowledge } from '../fixtures/host-custody.ts'
/** Experiment accounting is observed through real Harness events; no provider calls. */
import { strict as assert } from 'node:assert'
import test from 'node:test'
import { installTeamDirectory, installNativeTeamBirthLimit, NATIVE_TEAM_BASELINE, NATIVE_TEAM_PROTOCOL } from '../../experiments/native-team-runtime.ts'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createUserMessage, type StreamChunk, type TokenUsage } from '@deepseek-ai/dsh-llm'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import * as Fork from '@deepseek-ai/dsh-subagent-fork-in-process'
import * as SubagentTools from '@deepseek-ai/dsh-tool-subagent'
import * as SubagentControl from '@deepseek-ai/dsh-tool-subagent-control'
import TeamService from '@deepseek-ai/dsh-agent-team'
import * as TeamTools from '@deepseek-ai/dsh-tool-agent-team'
import { installTelemetry, normalizeUsage, type PriceTable } from '../../experiments/telemetry.ts'
import { ExperimentSessionQuery } from '../../experiments/session-query.ts'
import { createExperimentBudget, installExperimentOutputCap } from '../../experiments/budget.ts'
import { bootKernel, createHostAgent, drive, settle } from '../fixtures/kernel.ts'
import { makeChain, makeTask } from '../fixtures/network.ts'
import { enqueueMail, mailBytes } from '../../src/mailbox.ts'

// This scripted auxiliary-call producer owns its request-purpose declaration.
// Do not depend on a transitive compaction plugin to augment the LLM contract.
declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap { compaction: true }
}

const usage: TokenUsage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 40, cacheWriteTokens: 5, reasoningTokens: 10, totalTokens: 165 }
const prices: PriceTable = {
  id: 'synthetic-test-rates', currency: 'USD', reasoningIncludedInOutput: true,
  routes: [{ provider: 'atn-script', model: 'deterministic', inputPerMillion: 1, outputPerMillion: 2, cacheReadPerMillion: .5, cacheWritePerMillion: 2 }],
}

test('TELEMETRY-01: entry and workers count once; topology/tasks persist without private text', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'atn-experiment-telemetry-'))
  const kernel = await bootKernel(scratch)
  const telemetry = await installTelemetry(kernel.ctx, { directory: join(scratch, 'experiment'), runId: 'test', prices })
  try {
    const stream = kernel.model.stream.bind(kernel.model)
    kernel.model.stream = async function* (options) {
      for await (const chunk of stream(options)) {
        if (chunk.type === 'finish') yield { type: 'usage', usage }
        yield chunk
      }
    }
    const host = await createHostAgent(kernel, 'private-entry-identity')
    kernel.model.enqueue(host.id, [
      { tool: 'atn_start', args: { objective: 'SECRET_PROMPT', successCriteria: 'SECRET_CRITERIA', constraints: 'SECRET_CONSTRAINTS' } },
      { tool: 'atn_spawn', args: { task: 'SECRET_TASK', context: 'SECRET_CONTEXT' } },
    ])
    await drive(host, 'SECRET_USER_INPUT')
    await settle(kernel)
    const networkId = kernel.atn.networkForSession(host.id)!
    const network = await kernel.atn.network(networkId)
    const child = Object.values(network.nodes).find(node => !node.isEntry)!
    await kernel.atn.rewire(host, { peers: [] })
    await kernel.atn.rewire(host, { peers: [child.id] })
    await kernel.atn.send(kernel.ctx.agents.get(SessionId(child.sessionId))!, {
      to: network.entryNodeId, kind: 'result', taskId: Object.values(network.tasks).find(task => task.holderId === child.id)!.id,
      body: 'SECRET_RESULT', summary: 'SECRET_SUMMARY', evidence: ['SECRET_PATH'],
    })
    await settle(kernel)
    const current = telemetry.snapshot()
    const measured = await kernel.atn.network(networkId)
    const mails = Object.values(measured.mails)
    const received = new Map<string, number>()
    let payloadBytes = 0
    for (const mail of mails) {
      const bytes = mailBytes(mail, mail.kind === 'result' && mail.taskId ? measured.tasks[mail.taskId]?.result : undefined)
      payloadBytes += bytes
      if (mail.status === 'delivered') received.set(mail.toId, (received.get(mail.toId) ?? 0) + bytes)
    }
    assert.equal(current.atnMessages, mails.length)
    assert.equal(current.atnPayloadBytes, payloadBytes)
    assert.equal(current.atnMaxContextBytes, Math.max(0, ...received.values()))
    assert.equal(Object.keys(current.sessions).length, 2)
    assert.ok(current.totals.attempts >= network.stepsUsed, 'runtime counts admitted entry and worker steps; telemetry also covers calls outside the network')
    assert.equal(current.totals.inFlight, 0)
    assert.equal(current.totals.tokens.totalTokens.known, current.totals.attempts * 165)
    assert.equal(current.totals.tokens.reasoningTokens.known, current.totals.attempts * 10)
    assert.equal(current.totals.tokens.totalTokens.unknownCalls, 0)
    assert.equal(current.meanInputTokensPerCall, 100)
    assert.equal(current.inputTokenUnknownCalls, 0)
    assert.equal(current.callCosts.length, current.totals.attempts)
    assert.ok(current.callCosts.every(row => row.inputTokens === 100 && row.fixedContextBytes > 0))
    assert.ok(current.callCosts.every(row => row.outputTokens === 20 && row.finishReason !== null))
    assert.ok(Math.abs(current.totals.cost.amount! - current.totals.attempts * .00017) < 1e-12)
    assert.equal(current.totals.toolsStarted, 2)
    assert.equal(current.totals.toolsFinished, 2)
    const final = await telemetry.close()
    assert.equal((await telemetry.close()).events, final.events, 'close is idempotent')
    const raw = await readFile(telemetry.paths.events, 'utf8')
    const rows = raw.trim().split('\n').map(line => JSON.parse(line))
    assert.ok(rows.some(row => row.kind === 'node.state' && row.entry === true))
    assert.ok(rows.some(row => row.kind === 'node.state' && row.entry === false))
    assert.ok(rows.some(row => row.kind === 'topology.changed' && !row.initial && row.peers.length === 0))
    assert.ok(rows.some(row => row.kind === 'task.state' && row.status === 'completed'))
    assert.ok(rows.some(row => row.kind === 'mail.state'))
    assert.equal(rows.filter(row => row.kind === 'model.end').length, final.totals.attempts)
    assert.ok(rows.some(row => row.kind === 'turn/end' && row.reason === 'completed'))
    assert.equal(rows.length, final.events)
    assert.equal(raw.includes('SECRET_'), false)
    assert.equal(raw.includes('private-entry-identity'), false)
    assert.equal(raw.includes(child.sessionId), false)
    assert.equal(raw.includes('Scripted fixture:'), false)
    await assert.rejects(() => installTelemetry(kernel.ctx, { directory: join(scratch, 'experiment'), runId: 'test' }), /EEXIST/)
  } finally {
    await telemetry.close()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  }
})

test('TELEMETRY-ATN: payload accounting survives status changes and retention without double counting', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'atn-experiment-payload-'))
  const kernel = await bootKernel(scratch)
  const telemetry = await installTelemetry(kernel.ctx, {
    directory: join(scratch, 'experiment'), runId: 'payload', includeSession: id => id === 'session-A' || id === 'session-B',
  })
  try {
    let record = makeChain(['A', 'B', 'C', 'D'])
    record.tasks.done = makeTask('done', { status: 'completed', result: { summary: '合计 42', evidence: ['文档'] } })
    record = enqueueMail(record, { id: 'result', fromId: 'B', toId: 'A', kind: 'result', taskId: 'done',
      proposalId: null, body: 'SECRET_账户小计', now: 1 }).record
    record = enqueueMail(record, { id: 'excluded', fromId: 'C', toId: 'D', kind: 'note', taskId: null,
      proposalId: null, body: 'SECRET_EXCLUDED', now: 1 }).record
    const bytes = mailBytes(record.mails.result, record.tasks.done.result)
    kernel.ctx.emit('atn/network-updated', { record, at: 1 })
    assert.equal(telemetry.snapshot().atnMessages, 1)
    assert.equal(telemetry.snapshot().atnPayloadBytes, bytes)
    assert.equal(telemetry.snapshot().atnMaxContextBytes, 0, 'queued payload is not received context')
    record.mails.result = { ...record.mails.result, status: 'delivered', settledAt: 2 }
    kernel.ctx.emit('atn/network-updated', { record, at: 2 })
    kernel.ctx.emit('atn/network-updated', { record, at: 3 })
    kernel.ctx.emit('atn/network-updated', { record: { ...record, mails: {} }, at: 4 })
    kernel.ctx.emit('atn/network-updated', { record, at: 5 })
    assert.equal(telemetry.snapshot().atnMessages, 1)
    assert.equal(telemetry.snapshot().atnPayloadBytes, bytes)
    assert.equal(telemetry.snapshot().atnMaxContextBytes, bytes)
    kernel.ctx.emit('atn/network-updated', { record: { ...record, id: 'other-network' }, at: 6 })
    const final = await telemetry.close()
    assert.equal(final.atnMessages, 2, 'mail identities belong to their own network')
    assert.equal(final.atnPayloadBytes, 2 * bytes)
    assert.equal(final.atnMaxContextBytes, bytes, 'separate networks do not share node context')
    assert.equal(final.totals.attempts, 0)
    const summary = JSON.parse(await readFile(telemetry.paths.summary, 'utf8'))
    assert.equal(summary.atnPayloadBytes, 2 * bytes)
    assert.equal((await readFile(telemetry.paths.events, 'utf8')).includes('SECRET_'), false)
  } finally {
    await telemetry.close()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  }
})

test('TELEMETRY-02: visible failed attempts, auxiliary calls, partial usage and missing prices stay explicit', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'atn-experiment-usage-'))
  const kernel = await bootKernel(scratch)
  let tick = 100
  const telemetry = await installTelemetry(kernel.ctx, { directory: join(scratch, 'experiment'), runId: 'failures', now: () => ++tick })
  try {
    const chunks: StreamChunk[][] = [
      [{ type: 'usage', usage: { inputTokens: 3, outputTokens: 1 } }, { type: 'finish', reason: { kind: 'error', failure: { code: 'AUTH', message: 'SECRET_ERROR' } } }],
      [{ type: 'usage', usage }, { type: 'finish', reason: { kind: 'stop' } }],
      [{ type: 'finish', reason: { kind: 'stop' } }],
    ]
    kernel.model.stream = async function* () { yield* chunks.shift()! }
    for (let attempt = 0; attempt < 3; attempt++) {
      for await (const _ of kernel.ctx.llm.stream({
        provider: 'atn-script', model: 'deterministic', messages: [],
        ...(attempt === 2 ? { purpose: 'compaction' as const } : { sessionId: SessionId('same-session') }),
      })) { /* Consume the observable adapter call. */ }
    }
    const result = await telemetry.close()
    assert.equal(result.totals.attempts, 3)
    assert.equal(result.totals.errors, 1)
    assert.equal(result.totals.tokens.inputTokens.known, 103)
    assert.equal(result.totals.tokens.inputTokens.unknownCalls, 1)
    assert.equal(result.totals.tokens.cacheReadTokens.unknownCalls, 2)
    assert.equal(result.totals.cost.amount, null)
    assert.equal(result.totals.cost.unknownCalls, 3)
    assert.equal(result.sessions.unattributed.attempts, 1)
    assert.ok(result.totals.modelDurationMs > 0)
    assert.equal(result.coverage.hiddenHttpRetries, 'unknown')
    const raw = await readFile(telemetry.paths.events, 'utf8')
    assert.equal(raw.includes('SECRET_ERROR'), false)
    assert.ok(raw.includes('compaction'))
  } finally {
    await telemetry.close()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  }
})

test('TELEMETRY-03: invalid and contradictory usage cannot become a billable zero', () => {
  assert.equal(normalizeUsage(undefined).inputTokens, null)
  assert.equal(normalizeUsage({ inputTokens: -1, outputTokens: 1 }).inputTokens, null)
  assert.equal(normalizeUsage({ ...usage, reasoningTokens: 21 }).totalTokens, null)
  assert.equal(normalizeUsage({ ...usage, totalTokens: 164 }).totalTokens, null)
  assert.equal(normalizeUsage({ inputTokens: 3, outputTokens: 2 }).cacheReadTokens, null)
})

test('TELEMETRY-OUTPUT: per-call output and stream finish preserve truncation and unknown coverage', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'atn-experiment-output-'))
  const kernel = await bootKernel(scratch)
  const telemetry = await installTelemetry(kernel.ctx, { directory: join(scratch, 'experiment'), runId: 'output-coverage' })
  try {
    const chunks: StreamChunk[][] = [
      [{ type: 'usage', usage: { inputTokens: 2, outputTokens: 12 } },
        { type: 'usage', usage: { inputTokens: 2, outputTokens: 8192, reasoningTokens: 8000 } },
        { type: 'finish', reason: { kind: 'max-tokens' } }],
      [{ type: 'finish', reason: { kind: 'stop' } }],
      [{ type: 'usage', usage: { inputTokens: 2, outputTokens: 0 } }],
    ]
    kernel.model.stream = async function* () { yield* chunks.shift()! }
    for (let attempt = 0; attempt < 3; attempt++) {
      for await (const _ of kernel.ctx.llm.stream({ provider: 'atn-script', model: 'deterministic', messages: [] })) { /* Consume normally. */ }
    }
    const result = await telemetry.close()
    assert.deepEqual(result.callCosts.map(call => call.outputTokens), [8192, null, 0], 'last usage wins; reasoning is already included in output')
    assert.deepEqual(result.callCosts.map(call => call.finishReason), ['max-tokens', 'stop', null], 'a missing finish event cannot become a normal stop')
    assert.equal(result.totals.tokens.outputTokens.known, 8192)
    assert.equal(result.totals.tokens.outputTokens.unknownCalls, 1)
    assert.equal(result.totals.incomplete, 1)
    const rows = (await readFile(telemetry.paths.events, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    assert.deepEqual(rows.filter(row => row.kind === 'model.end').map(row => row.finishReason), ['max-tokens', 'stop', null])
    const saved = JSON.parse(await readFile(telemetry.paths.summary, 'utf8'))
    assert.deepEqual(saved.callCosts, result.callCosts)
  } finally {
    await telemetry.close()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  }
})

test('TELEMETRY-04: closing an active observation marks incomplete coverage and never cancels the model', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'atn-experiment-close-'))
  const kernel = await bootKernel(scratch)
  let entered!: () => void
  let release!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  const wait = new Promise<void>(resolve => { release = resolve })
  const telemetry = await installTelemetry(kernel.ctx, { directory: join(scratch, 'experiment'), runId: 'close-active', prices })
  let consuming: Promise<void> | undefined
  try {
    kernel.model.stream = async function* () {
      entered()
      yield { type: 'usage', usage }
      await wait
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
    consuming = (async () => {
      for await (const _ of kernel.ctx.llm.stream({ provider: 'atn-script', model: 'deterministic', messages: [] })) { /* Consume normally. */ }
    })()
    await started
    assert.equal(telemetry.snapshot().totals.inFlight, 1)
    assert.equal(telemetry.snapshot().totals.cost.amount, null)
    const final = await telemetry.close()
    assert.equal(final.coverage.closedWithInFlight, true)
    assert.equal(final.totals.inFlight, 1)
    assert.equal(final.totals.settledAttempts, 0)
    assert.equal(final.callCosts[0].outputTokens, null)
    assert.equal(final.callCosts[0].finishReason, null)
    release()
    await consuming
    assert.deepEqual(telemetry.snapshot(), final, 'measurement remains frozen after close')
    const rows = (await readFile(telemetry.paths.events, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    assert.equal(rows.filter(row => row.kind === 'model.start').length, 1)
    assert.equal(rows.filter(row => row.kind === 'model.end').length, 0)
  } finally {
    release()
    await consuming
    await telemetry.close()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  }
})

test('TELEMETRY-05: native task board and continuable inbox export distinct structural facts', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'atn-experiment-team-'))
  const kernel = await bootKernel(scratch)
  const telemetry = await installTelemetry(kernel.ctx, { directory: join(scratch, 'experiment'), runId: 'native-team' })
  try {
    await installTeamDirectory(kernel.ctx, scratch)
    await kernel.ctx.plugin(SubagentRuntime)
    await kernel.ctx.plugin(ExperimentSessionQuery)
    await kernel.ctx.plugin(Spawn, { providerName: 'spawn' })
    await kernel.ctx.plugin(TeamService)
    await kernel.ctx.plugin(TeamTools)
    const host = await createHostAgent(kernel, 'SECRET_TEAM_ROOT')
    await kernel.ctx.agentTeams.setEnabled(host, true)
    const child = await kernel.ctx.subagents.startActivation({ parent: host,
      name: 'secret-team-name', label: 'SECRET_TEAM_DESCRIPTION', provider: 'spawn', delivery: 'parent',
      prompt: [{ type: 'text', text: 'SECRET_TEAM_PROMPT' }], signal: new AbortController().signal, maxDepth: 1,
    })
    await child.result
    await settle(kernel)
    const first = await kernel.ctx.agentTeams.createTask(host, {
      subject: 'SECRET_TASK_SUBJECT', description: 'SECRET_TASK_BODY', writeScopes: ['SECRET_DIRECTORY/SECRET_FILE'],
    })
    const second = await kernel.ctx.agentTeams.createTask(host, {
      subject: 'SECRET_DEPENDENT_SUBJECT', description: 'SECRET_DEPENDENT_BODY', blockedBy: [first.id], writeScopes: [],
    })
    const claimed = await kernel.ctx.agentTeams.updateTask(host, { taskId: first.id, expectedRevision: first.revision, action: 'claim' })
    const completed = await kernel.ctx.agentTeams.updateTask(host, { taskId: first.id, expectedRevision: claimed.revision, action: 'complete' })
    await kernel.ctx.agentTeams.updateTask(host, { taskId: first.id, expectedRevision: completed.revision, action: 'reopen' })
    const boardOnly = telemetry.snapshot().nativeTeam!
    assert.equal(boardOnly.board.writes, 5)
    assert.equal(boardOnly.inbox.relays, 0, 'board revisions never become mailbox receipts')
    const receipts: string[] = []
    kernel.ctx.on('session/event', (session, event) => {
      if (session.id === child.childId && event.type === 'user/message' && event.data.source.kind === 'agent-message') receipts.push(event.data.id)
    }, { global: true })
    const sent = await kernel.ctx.subagents.sendMessage(host, child.childId,
      [{ type: 'text', text: 'SECRET_TEAM_MAIL' }], { signal: new AbortController().signal })
    while (await kernel.ctx.subagents.waitForTreeWork(host)) await host.whenIdle()
    await settle(kernel)
    assert.ok(receipts.includes(sent), 'the resumed target records the exact accepted relay')
    kernel.model.enqueue(host.id, [{ tool: 'team_task_list', args: {} }, { tool: 'team_task_get', args: { task_id: first.id } }])
    await drive(host, 'Read the actual task board.')
    const final = await telemetry.close()
    assert.equal(final.coverage.observationErrors, 0)
    const native = final.nativeTeam!
    assert.equal(native.protocolVersion, NATIVE_TEAM_PROTOCOL)
    assert.equal(native.subagents.uniqueChildren, 1, 'cold resume is not a new agent birth')
    assert.equal(native.subagents.starts, 2)
    assert.equal(native.subagents.ends, 2)
    assert.equal(native.board.reads, 2)
    assert.equal(native.inbox.relays, 1)
    assert.equal(native.inbox.settlementNotices, 2)
    assert.equal(native.totalInteractions, 10, 'five board writes, two reads, one relay and two notices')
    assert.ok(native.totalTransferBytes > native.inbox.relayBytes)
    const raw = await readFile(telemetry.paths.events, 'utf8')
    const rows = raw.trim().split('\n').map(line => JSON.parse(line))
    assert.ok(rows.some(row => row.kind === 'subagent.start' && row.local && row.nativeTeam))
    const tasks = rows.filter(row => row.kind === 'team.task')
    assert.equal(tasks.length, 5)
    const linked = tasks.find(row => row.blockedBy.length === 1)!
    assert.ok(linked)
    assert.ok(tasks.some(row => row.task === linked.blockedBy[0] && row.status === 'completed' && row.revision === completed.revision))
    assert.ok(tasks.some(row => row.owner !== null))
    assert.ok(tasks.some(row => row.writeScopes.length === 1 && row.writeScopes[0].startsWith('write-scope-')))
    assert.equal(rows.filter(row => row.kind === 'agent.relay' && row.status === 'recorded').length, 1)
    assert.equal(rows.some(row => row.kind === 'team.mail' || row.kind === 'team.member' || row.kind.startsWith('legacy.team.')), false,
      'current tools do not fabricate the historical Team spawn/mail protocol')
    assert.equal(raw.includes('SECRET_'), false)
    assert.equal(raw.includes('secret-team-name'), false)
    assert.equal(raw.includes(child.childId), false)
    assert.equal(raw.includes(`\"${second.id}\"`), false)
  } finally {
    await telemetry.close()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  }
})

test('the native baseline identifies the DSH version used for new runs', () => {
  assert.equal(NATIVE_TEAM_BASELINE, 'harness-0.4.0-alpha.2-native-team-v1')
})

test('TELEMETRY-TEAM-RACE: only one concurrent child may reach storage and a failed startup keeps its slot', async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'atn-experiment-team-race-'))
  const kernel = await bootKernel(scratch)
  t.after(async () => {
    try { await kernel.ctx.fiber.dispose() } finally { await rm(scratch, { recursive: true, force: true }) }
  })
  const { ctx } = kernel
  await installTeamDirectory(ctx, scratch)
  await ctx.plugin(SubagentRuntime, { maxActiveSubagents: 2, maxDepth: 1 })
  await ctx.plugin(Spawn, { providerName: 'spawn' })
  await ctx.plugin(Fork, { providerName: 'fork' })
  let rejections = 0
  const births = installNativeTeamBirthLimit(ctx, 2, () => { rejections++ })
  const parent = await createHostAgent(kernel, 'race-root')
  ctx.on('agent/created', ({ agent }) => {
    if (agent !== parent) throw new Error('deliberate child startup failure')
  }, { global: true })
  const start = (provider: string, id: string, signal = new AbortController().signal) =>
    ctx.subagents.startActivation({
      parent, provider, signal, childId: SessionId(id), label: id, delivery: 'parent',
      prompt: [{ type: 'text', text: 'No model call should run.' }],
    })
  await assert.rejects(start(births.providers.spawn, 'cancelled', AbortSignal.abort()))
  assert.equal(births.snapshot().admittedChildIdentities, 0)
  const outcomes = await Promise.allSettled([
    start(births.providers.spawn, 'one'), start(births.providers.fork, 'two'),
  ])
  const reasons = outcomes.flatMap(result => result.status === 'rejected' ? [String(result.reason)] : [])
  assert.equal(reasons.filter(reason => reason.includes('deliberate child startup failure')).length, 1)
  assert.equal(reasons.filter(reason => reason.includes('pilot-native-team-total-agent-cap')).length, 1)
  await assert.rejects(start(births.providers.spawn, 'extra'), /pilot-native-team-total-agent-cap/)
  assert.equal(births.snapshot().admittedChildIdentities, 1)
  assert.equal(rejections, 2)
  const stored = await Promise.all(['one', 'two', 'extra'].map(id => ctx.sessionPersistence.stat(SessionId(id))))
  assert.equal(stored.filter(Boolean).length, 1)
  assert.equal(kernel.model.requests.length, 0)
})

test('TELEMETRY-TEAM-BOUND: native spawn/fork tools share a cumulative birth cap after children settle', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'atn-experiment-team-bound-'))
  const kernel = await bootKernel(scratch)
  try {
    await installTeamDirectory(kernel.ctx, scratch)
    await kernel.ctx.plugin(SubagentRuntime, { maxActiveSubagents: 1, maxDepth: 1 })
    await kernel.ctx.plugin(ExperimentSessionQuery)
    await kernel.ctx.plugin(Spawn, { providerName: 'spawn' })
    await kernel.ctx.plugin(Fork, { providerName: 'fork' })
    const births = installNativeTeamBirthLimit(kernel.ctx, 2)
    await kernel.ctx.plugin(SubagentTools, { provider: births.providers.spawn, toolName: 'subagent', maxDepth: 1 })
    await kernel.ctx.plugin(SubagentTools, { provider: births.providers.fork, toolName: 'subagent_fork', maxDepth: 1 })
    await kernel.ctx.plugin(SubagentControl)
    await kernel.ctx.plugin(TeamService, { defaultEnabled: true })
    await kernel.ctx.plugin(TeamTools)
    const host = await createHostAgent(kernel, 'native-bound-root')
    assert.equal(kernel.ctx.agentTeams.isEnabled(host), true)
    kernel.model.enqueue(host.id, [{ tool: 'subagent', args: { name: 'worker', description: 'First worker', prompt: 'Return a short result.' } }])
    await drive(host, 'Create one worker.')
    while (await kernel.ctx.subagents.waitForTreeWork(host)) await host.whenIdle()
    await settle(kernel)
    assert.equal(births.snapshot().admittedChildIdentities, 1)
    assert.equal((await kernel.ctx.subagents.listDescendants(host.id)).filter(row => row.kind === 'child').length, 1)
    kernel.model.enqueue(host.id, [{ tool: 'subagent_fork', args: { name: 'extra', description: 'Forbidden extra worker', prompt: 'No additional birth permitted.' } }])
    await drive(host, 'Attempt a new fork after the first worker has been released.')
    const failures = host.session.snapshotEvents().filter(event => event.type === 'tool/result' && event.data.message.isError)
    assert.equal(failures.length, 1)
    assert.equal(births.snapshot().rejectedCreations, 1)
    const descendants = (await kernel.ctx.subagents.listDescendants(host.id)).filter(row => row.kind === 'child')
    assert.equal(descendants.length, 1)
    const childId = descendants[0].id
    const requestsBefore = kernel.model.requests.filter(row => row.sessionId === childId).length
    kernel.ctx.on('tools/pre-execute', (execution, next) => {
      if (execution.agent === host && execution.name === 'wait_agent') {
        // wait_agent waits on the caller's next-step inbox, not a target list.
        // Supply a real Host steering input so the test needs no timeout wait.
        host.steer(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Continue after inbox wait.' }] }))
      }
      return next()
    }, { global: true })
    kernel.model.enqueue(host.id, [{ tool: 'send_message', args: { agent: 'worker', message: 'Continue the same worker.' } },
      { tool: 'list_agents', args: {} }, { tool: 'wait_agent', args: { timeout_ms: 10_000 } }])
    await drive(host, 'Continue the existing conversation.')
    while (await kernel.ctx.subagents.waitForTreeWork(host)) await host.whenIdle()
    assert.equal(host.session.snapshotEvents().filter(event => event.type === 'tool/result' && event.data.message.isError).length, 1,
      'only the deliberately rejected extra birth failed; all current control tools execute successfully')
    assert.equal(births.snapshot().admittedChildIdentities, 1, 'resume reuses the birth and allocation identity')
    assert.ok(kernel.model.requests.filter(row => row.sessionId === childId).length > requestsBefore)
    const advertised = kernel.model.toolSets.find(row => row.sessionId === host.id)!.tools
    for (const tool of ['subagent', 'subagent_fork', 'send_message', 'list_agents', 'wait_agent', 'team_task_create', 'team_task_update']) assert.ok(advertised.includes(tool))
    for (const removed of ['team_spawn', 'team_send', 'team_wait', 'team_list']) assert.equal(advertised.includes(removed), false)
  } finally {
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  }
})

test('TELEMETRY-06: an outer admission gate prevents adapter dispatch and measurement of rejected calls', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'atn-experiment-admission-'))
  const kernel = await bootKernel(scratch)
  const telemetry = await installTelemetry(kernel.ctx, { directory: join(scratch, 'experiment'), runId: 'admission' })
  try {
    const budget = createExperimentBudget({ provider: 'atn-script', model: 'deterministic', maxCalls: 2, maxOutputTokens: 100, observedTokenLimit: 1000 })
    kernel.ctx.on('llm/stream', (request, next) => (async function* () {
      const tokens = telemetry.snapshot().totals.tokens.totalTokens
      const admission = budget.admit(request, { ended: false, knownTotalTokens: tokens.known, unknownUsageCalls: tokens.unknownCalls })
      if (!admission.allowed) throw new Error(admission.reason)
      yield* next()
    })(), { global: true, prepend: true })
    const consume = async (maxTokens: number) => {
      for await (const _ of kernel.ctx.llm.stream({ provider: 'atn-script', model: 'deterministic', maxTokens, messages: [] })) { /* Consume normally. */ }
    }
    await assert.rejects(() => consume(101), /output-limit-not-applied/)
    await Promise.all([consume(100), consume(100)])
    await assert.rejects(() => consume(100), /call-limit/)
    const result = await telemetry.close()
    assert.equal(kernel.model.requests.length, 2)
    assert.equal(result.totals.attempts, 2)
    assert.equal(result.totals.errors, 0)
    assert.equal(budget.snapshot().denied, 2)
  } finally {
    await telemetry.close()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  }
})

test('TELEMETRY-07: output cap is logged before freezing and reaches ATN workers whose Agent options omit it', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'atn-experiment-output-cap-'))
  const kernel = await bootKernel(scratch)
  const telemetry = await installTelemetry(kernel.ctx, { directory: join(scratch, 'experiment'), runId: 'output-cap' })
  try {
    installExperimentOutputCap(kernel.ctx, 64)
    const budget = createExperimentBudget({ provider: 'atn-script', model: 'deterministic', maxCalls: 8, maxOutputTokens: 64, observedTokenLimit: 1000 })
    kernel.ctx.on('llm/stream', (request, next) => {
      assert.equal(Object.isFrozen(request), true, 'real loop model requests are immutable')
      const admission = budget.admit(request, { ended: false, knownTotalTokens: 0, unknownUsageCalls: 0 })
      assert.ok(admission.allowed)
      return next()
    }, { global: true, prepend: true })
    const host = await createHostAgent(kernel, 'cap-entry')
    kernel.model.enqueue(host.id, [
      { tool: 'atn_start', args: { objective: 'Cap every model request.', successCriteria: 'Entry and worker have a logged cap.', constraints: 'No real model.' } },
      { tool: 'atn_spawn', args: { task: 'Check cap.', context: '' } },
    ])
    await drive(host, 'Start the experiment.')
    await settle(kernel)
    const network = await kernel.atn.network(kernel.atn.networkForSession(host.id)!)
    const child = Object.values(network.nodes).find(node => !node.isEntry)!
    const worker = kernel.ctx.agents.get(SessionId(child.sessionId))!
    assert.equal(worker.options.maxTokens, undefined)
    assert.ok(kernel.model.requests.some(request => request.sessionId === child.sessionId))
    assert.ok(kernel.model.requests.every(request => request.options.maxTokens === 64))
    for (const agent of [host, worker]) {
      const header = agent.session.snapshotEvents().find(event => event.type === 'request/header')
      assert.ok(header?.type === 'request/header')
      assert.equal(header.data.header.config.maxTokens, 64, 'the Session log agrees with the adapter input')
    }
    assert.equal(telemetry.snapshot().totals.attempts, kernel.model.requests.length)
    assert.equal(budget.snapshot().denied, 0)
  } finally {
    await telemetry.close()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  }
})

test('TELEMETRY-08: independent acceptance, task provenance and explicit rewire evidence export only aliased facts', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'atn-experiment-verified-'))
  let now = 1_000_000
  const kernel = await bootKernel(scratch, { clock: () => now })
  const telemetry = await installTelemetry(kernel.ctx, { directory: join(scratch, 'experiment'), runId: 'verified-topology' })
  try {
    const host = await createHostAgent(kernel, 'SECRET_ENTRY_ID')
    const started = await kernel.atn.start(host, {
      objective: 'SECRET_GOAL', successCriteria: 'SECRET_CRITERIA', constraints: 'SECRET_CONSTRAINTS',
    })
    const baseline = await kernel.atn.spawn(host, { task: 'SECRET_BASELINE_TASK', context: 'SECRET_CONTEXT' })
    await settle(kernel)
    now += 100
    await kernel.atn.send(kernel.ctx.agents.get(SessionId(baseline.sessionId))!, {
      to: started.nodeId, kind: 'result', taskId: baseline.taskId,
      body: 'SECRET_RESULT', summary: 'SECRET_INCORRECT_ANSWER', evidence: ['SECRET_RESULT_PATH'],
    })
    const validator = (passed: boolean, cost: number) => ({
      id: 'SECRET_VALIDATOR_ID',
      validate: () => ({
        passed, summary: 'SECRET_ACCEPTANCE_SUMMARY', evidence: ['SECRET_CHECK_PATH'],
        metrics: { comparisonKey: 'SECRET_COMPARISON_KEY', cost, costUnit: 'SECRET_COST_UNIT', informationKeys: ['SECRET_INFORMATION_KEY'] },
      }),
    })
    await kernel.atn.verifyTask(started.networkId, baseline.taskId, validator(false, 10))
    const candidate = await kernel.atn.spawn(host, { task: 'SECRET_CANDIDATE_TASK', context: 'SECRET_CONTEXT' })
    await settle(kernel)
    now += 50
    await kernel.atn.send(kernel.ctx.agents.get(SessionId(candidate.sessionId))!, {
      to: started.nodeId, kind: 'result', taskId: candidate.taskId,
      body: 'SECRET_RESULT', summary: 'SECRET_CORRECT_ANSWER', evidence: ['SECRET_RESULT_PATH'],
    })
    await kernel.atn.verifyTask(started.networkId, candidate.taskId, validator(true, 5))
    await kernel.atn.rewire(host, { peers: [baseline.nodeId] })
    const changed = await kernel.atn.rewire(host, {
      peers: [candidate.nodeId], intent: 'verified-improvement',
      baselineTaskIds: [baseline.taskId], candidateTaskIds: [candidate.taskId],
    })
    assert.equal(changed.evaluation.verdict, 'observed-improvement')
    await kernel.atn.send(host, {
      to: candidate.nodeId, kind: 'task', body: 'SECRET_DEPENDENT_RETRY',
      dependsOn: [candidate.taskId], retryOf: baseline.taskId,
    })
    await settle(kernel)
    const before = await kernel.atn.network(started.networkId)
    await telemetry.flush()
    const regression = await kernel.atn.rewire(host, {
      peers: [baseline.nodeId], intent: 'verified-improvement',
      baselineTaskIds: [candidate.taskId], candidateTaskIds: [baseline.taskId],
    })
    assert.equal(regression.evaluation.verdict, 'observed-regression', 'optional validation describes a regression without vetoing exploration')
    // Finish independently scheduled mail before taking the no-side-effect
    // baseline. A rejected verification must not be compared across a delivery.
    await kernel.atn.tick()
    await settle(kernel)
    const afterRewire = await kernel.atn.network(started.networkId)
    await telemetry.flush()
    const beforeEvents = telemetry.snapshot().events
    await assert.rejects(kernel.atn.verifyTask(started.networkId, candidate.taskId, validator(false, 0)), /already/)
    assert.deepEqual(await kernel.atn.network(started.networkId), afterRewire)
    assert.equal(telemetry.snapshot().events, beforeEvents, 'rejected host mutations emit no committed domain facts')
    const final = await telemetry.close()
    assert.equal(final.coverage.observationErrors, 0)
    const raw = await readFile(telemetry.paths.events, 'utf8')
    const rows = raw.trim().split('\n').map(line => JSON.parse(line))
    const acceptances = rows.filter(row => row.kind === 'task.acceptance')
    assert.equal(acceptances.length, 2, 'later network commits do not duplicate immutable acceptance')
    const passed = acceptances.find(row => row.status === 'passed')!
    const rejected = acceptances.find(row => row.status === 'failed')!
    assert.equal(passed.resultBound, true)
    assert.equal(rejected.resultBound, true)
    assert.notEqual(passed.task, candidate.taskId)
    assert.notEqual(rejected.task, baseline.taskId)
    assert.equal(passed.cost, 5)
    assert.equal(passed.latencyMs, 50)
    assert.equal(passed.validator, rejected.validator)
    assert.match(passed.validator, /^validator-/)
    assert.match(passed.comparison, /^comparison-/)
    assert.match(passed.costUnit, /^cost-unit-/)
    assert.ok(passed.informationKeys.every((key: string) => key.startsWith('information-')))
    const tasks = rows.filter(row => row.kind === 'task.state')
    assert.ok(tasks.some(row => row.task === passed.task && row.status === 'completed' && row.acceptance === 'unverified'),
      'submission is observable before host acceptance')
    assert.ok(tasks.some(row => row.acceptance === 'passed' && row.task === passed.task))
    const linked = tasks.find(row => row.retryOf !== null)!
    assert.equal(linked.retryOf, rejected.task)
    assert.deepEqual(linked.dependsOn, [passed.task])
    const rewires = rows.filter(row => row.kind === 'topology.rewire')
    assert.equal(rewires.filter(row => row.intent === 'verified-improvement').length, 2)
    assert.ok(rewires.some(row => row.verdict === 'observed-regression'))
    const approved = rewires.find(row => row.verdict === 'observed-improvement')!
    assert.equal(approved.verdict, 'observed-improvement')
    assert.equal(approved.causalClaim, false)
    assert.deepEqual(approved.baselineTasks, [rejected.task])
    assert.deepEqual(approved.candidateTasks, [passed.task])
    assert.deepEqual(approved.delta, { passRate: 1, meanLatencyMs: -50, meanCost: -5 })
    assert.match(approved.rewire, /^rewire-/)
    assert.ok(approved.previousPeers.every((id: string) => id.startsWith('node-')))
    assert.ok(approved.nextPeers.every((id: string) => id.startsWith('node-')))
    assert.ok(rewires.some(row => row.intent === 'exploration' && row.verdict === 'insufficient-evidence'))
    const observations = rows.filter(row => row.kind === 'topology.rewire-observations')
    assert.ok(observations.length >= rewires.length)
    assert.ok(observations.every(row => row.causalClaim === false && row.after.peers.every((peer: { peer: string; tasks: string[] }) =>
      peer.peer.startsWith('node-') && peer.tasks.every(task => task.startsWith('task-')))))
    // Runtime task ids and aliases share the task-N shape; a different task's
    // alias can coincidentally equal a raw id, so check the mapping above.
    for (const privateValue of ['SECRET_', started.networkId, host.id, baseline.sessionId, candidate.sessionId,
      changed.rewireId!, before.tasks[baseline.taskId]!.acceptance!.resultDigest]) {
      assert.equal(raw.includes(privateValue), false, privateValue)
    }
  } finally {
    await telemetry.close()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  }
})

test('TELEMETRY-09: requester feedback and knowledge preserve source boundaries and exclude declared text', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'atn-experiment-requester-'))
  const kernel = await bootKernel(scratch, { clock: () => 1_000_000 })
  const telemetry = await installTelemetry(kernel.ctx, { directory: join(scratch, 'experiment'), runId: 'requester-feedback' })
  try {
    const host = await createHostAgent(kernel, 'SECRET_REQUESTER')
    const started = await kernel.atn.start(host, {
      objective: 'SECRET_GOAL', successCriteria: 'SECRET_CRITERIA', constraints: 'SECRET_CONSTRAINTS',
    })
    const peers = []
    for (const status of ['rejected', 'accepted'] as const) {
      const peer = await kernel.atn.spawn(host, { task: 'SECRET_TASK', context: 'SECRET_CONTEXT' })
      peers.push(peer)
      await settle(kernel)
      const agent = kernel.ctx.agents.get(SessionId(peer.sessionId))!
      await setHostKnowledge(kernel.atn, agent, {
        documents: ['SECRET_DOCUMENT'], topics: ['SECRET_TOPIC'], contributions: ['SECRET_CONTRIBUTION'],
      })
      await kernel.atn.send(agent, {
        to: started.nodeId, kind: 'result', taskId: peer.taskId,
        body: 'SECRET_RESULT', summary: 'SECRET_SUMMARY', evidence: ['SECRET_RESULT_EVIDENCE'],
      })
      await settle(kernel)
      await kernel.atn.feedback(host, { taskId: peer.taskId, status,
        summary: 'SECRET_REVIEW', evidence: ['SECRET_REVIEW_EVIDENCE'], comparisonKey: 'SECRET_COMPARISON' })
      const repeat = await kernel.atn.send(host, { to: peer.nodeId, kind: 'task', body: 'SECRET_REPEAT_TASK' })
      await kernel.atn.send(agent, { to: started.nodeId, kind: 'result', taskId: repeat.settledTaskId!,
        body: 'SECRET_REPEAT_RESULT', summary: 'SECRET_REPEAT_SUMMARY', evidence: ['SECRET_REPEAT_EVIDENCE'] })
      await settle(kernel)
      await kernel.atn.status(host, { review: { taskId: repeat.settledTaskId!, status,
        summary: 'SECRET_REVIEW', evidence: ['SECRET_REVIEW_EVIDENCE'], comparisonKey: 'SECRET_COMPARISON' } })
    }
    await kernel.atn.rewire(host, { peers: [peers[0].nodeId] })
    const changed = await kernel.atn.rewire(host, { peers: [peers[1].nodeId] })
    assert.equal(changed.requesterEvaluation.verdict, 'observed-improvement')
    await kernel.atn.verifyTask(started.networkId, peers[1].taskId, {
      id: 'SECRET_HOST_VALIDATOR',
      validate: () => ({ passed: false, summary: 'SECRET_HOST_REJECTION', evidence: ['SECRET_HOST_EVIDENCE'] }),
    })
    const final = await telemetry.close()
    assert.equal(final.coverage.observationErrors, 0)
    const raw = await readFile(telemetry.paths.events, 'utf8')
    const rows = raw.trim().split('\n').map(line => JSON.parse(line))
    const feedback = rows.filter(row => row.kind === 'task.requester-feedback')
    assert.equal(feedback.length, 5, 'later rewires preserve four feedback samples; host rejection changes its effective status')
    assert.deepEqual(feedback.filter(row => !row.hostRejected).map(row => row.status).sort(), ['accepted', 'accepted', 'rejected', 'rejected'])
    assert.ok(feedback.every(row => row.source === 'requester' && row.resultBound && row.evidenceCount === 1))
    const suppressed = feedback.find(row => row.hostRejected)
    assert.ok(suppressed)
    assert.equal(suppressed.status, 'accepted', 'the recorded local opinion is retained')
    assert.equal(suppressed.effectiveStatus, 'unrated', 'host rejection suppresses selection credit')
    assert.equal(suppressed.eligibleForSelection, false)
    assert.ok(feedback.filter(row => !row.hostRejected).every(row => row.eligibleForSelection))
    assert.equal(rows.filter(row => row.kind === 'task.acceptance').length, 1)
    const knowledge = rows.filter(row => row.kind === 'node.knowledge')
    assert.equal(knowledge.length, 2)
    assert.ok(knowledge.every(row => row.source === 'host-custody' && row.documents[0].startsWith('document-')
      && row.topics[0].startsWith('topic-') && row.contributions.length === 0))
    const rewire = rows.find(row => row.kind === 'topology.rewire' && row.verdict === 'observed-improvement')
    assert.ok(rewire)
    assert.equal(rewire.evidenceSource, 'requester')
    assert.equal(rewire.hostVerdict, 'insufficient-evidence')
    assert.equal(rewire.requesterVerdict, 'observed-improvement')
    assert.equal(rewire.causalClaim, false)
    assert.equal(rewire.requesterEvaluation.qualityOnly, true)
    assert.deepEqual(rewire.requesterEvaluation.delta, { acceptanceRate: 1 })
    assert.ok(rewire.requesterEvaluation.baselineTasks.every((id: string) => id.startsWith('task-')))
    assert.equal(raw.includes('SECRET_'), false)
    assert.equal(raw.includes(started.networkId), false)
  } finally {
    await telemetry.close()
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  }
})
