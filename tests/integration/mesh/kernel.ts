import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { format, inspect } from 'node:util'
import { z } from 'zod'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import TeamService from '@deepseek-ai/dsh-agent-team'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LlmRuntime, {
  createUserMessage, isAgentLoopRequest, LlmAdapter, ToolCallId,
  type GenerateOptions, type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import Subagents from '@deepseek-ai/dsh-subagent'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as Native from '@deepseek-ai/dsh-tool-registry-native'
import Tools from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'

// TODO still runs the assertion. The dedicated job propagates its real exit code.
export const hostProbe = process.env.DSH_HOST_PROBES === '1' ? {} : {
  todo: 'Blocked on upstream DSH RFC #17017 (H01-H09); run npm run test:host-probes to execute',
}

const opened = z.strictObject({ kind: z.literal('opened'), alias: z.enum(['manifest', 'loader']), version: z.literal('1') })
const view = z.strictObject({ opened: z.array(opened) })
declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    fixtureReads: z.infer<typeof view>
  }
}

export const manifest = { id: 'manifest', version: '1' }
export const loader = { id: 'loader', version: '1' }
export const materials = new Map([
  ['manifest@1', 'fixture manifest: release 7'],
  ['loader@1', 'fixture loader: accepts release 7'],
])

export interface Reply {
  text?: string[]
  call?: { name: string, args: object }
}

export class Script extends LlmAdapter {
  respond?: (request: GenerateOptions) => Promise<Reply>
  readonly queue: Reply[] = []
  readonly requests: GenerateOptions[] = []
  readonly emitted: StreamChunk[][] = []

  async *stream(request: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(request)
    const reply = this.respond ? await this.respond(request) : this.queue.shift()
    if (!reply) throw new Error('unexpected additional request')
    const chunks: StreamChunk[] = []
    this.emitted.push(chunks)
    const { text, call } = reply
    const frames: StreamChunk[] = []
    if (text) {
      frames.push({ type: 'block-start', index: 0, blockType: 'text' })
      for (const part of text) frames.push({ type: 'text-delta', index: 0, text: part })
      frames.push({ type: 'block-end', index: 0, block: { type: 'text', text: text.join('') } })
    }
    if (call) {
      const index = text ? 1 : 0
      const id = ToolCallId(`call-${this.requests.length}`)
      const args = JSON.stringify(call.args)
      frames.push(
        { type: 'block-start', index, blockType: 'tool-call' },
        { type: 'tool-call-delta', index, id, name: call.name, argumentsDelta: args },
        { type: 'block-end', index, block: { type: 'tool-call', id, name: call.name, arguments: args } },
      )
    }
    frames.push({ type: 'finish', reason: { kind: call ? 'tool-calls' : 'stop' } })
    for (const frame of frames) {
      request.signal?.throwIfAborted()
      chunks.push(frame)
      yield frame
    }
  }
}

export async function host(t: TestContext, maxDepth = 1) {
  assert.equal(createRequire(import.meta.url)('@deepseek-ai/dsh-agent-loop/package.json').version,
    '0.4.1-alpha.1', 'Run npm ci --ignore-scripts --prefix tests/integration/mesh')
  const home = await mkdtemp(join(tmpdir(), 'mesh-admission-'))
  const cwd = join(home, 'workspace')
  const root = join(home, 'sessions')
  const ctx = new Context()
  t.after(async () => {
    try { await ctx.fiber.dispose() } finally { await rm(home, { recursive: true, force: true }) }
  })
  await mkdir(cwd)
  ctx.baseUrl = import.meta.url
  const logs: string[] = []
  ctx.logger.exporter({ export: ({ args }) => { logs.push(format(...args)) } })
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Tools)
  await ctx.plugin(Native)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(Jsonl, { root, compression: 'none' })
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(AgentLoop)
  await ctx.plugin(LocalFileSystem)
  await ctx.plugin(WorkingDirectory, { defaultDirectory: cwd })
  await ctx.plugin(Subagents, { maxDepth })
  await ctx.plugin(TeamService, { defaultEnabled: false })

  return { ctx, cwd, root, logs }
}

// A resumed session keeps its id but gets a new Agent instance in the fixture.
export function fixtureActors(ctx: Context, runId: string, workspaceId: string) {
  const generations = new WeakMap<Agent, string>()
  let next = 0
  function actorOf(agent: Agent) {
    if (!generations.has(agent)) generations.set(agent, String(++next))
    return {
      id: agent.id, rootId: ctx.subagents.rootOf(agent).id, runId,
      generation: generations.get(agent)!, workspaceId, grantEpoch: 1,
    }
  }
  function actorById(id: string) {
    const agent = ctx.agents.get(SessionId(id))
    return agent && actorOf(agent)
  }
  return {
    actorOf, actorById, currentActorById: actorById,
    currentActor(caller: Agent) {
      const current = actorById(caller.id)
      if (!current) throw new Error('unavailable')
      return current
    },
  }
}

export async function boot(t: TestContext) {
  const { ctx, cwd, root, logs } = await host(t)
  // Observe the host's validated wire view, independently of the read tool's local state.
  await ctx.sessionProjections.register({
    key: 'fixtureReads', stateVersion: 1, stateSchema: view,
    init: () => ({ opened: [] }),
    apply(state, event) {
      if (event.type !== 'tool/result' || event.data.message.isError || !event.data.meta) return state
      return { opened: [...state.opened, opened.parse(event.data.meta)] }
    },
    wire: { viewSchema: view, view: state => state, summary: false },
  })
  const publications: string[] = []
  ctx.sessionProjections.onChanged((_, key, value) => {
    if (key === 'fixtureReads') publications.push(JSON.stringify(value))
  })

  const model = new Script()
  ctx.llm.registerAdapter(['fixture'], model)
  const events: SessionEvent[] = []
  const frames: string[] = []
  const stream: string[] = []
  const errors: string[] = []
  const created: string[] = []
  ctx.on('session/created', session => { created.push(session.id) })
  ctx.on('session/event', (_, event) => { events.push(event) })
  ctx.on('llm/stream', async function* (_, next) {
    for await (const chunk of next()) {
      stream.push(JSON.stringify(chunk))
      yield chunk
    }
  })
  ctx.on('agent/assistant-stream', ({ frame }) => { frames.push(JSON.stringify(frame)) })
  ctx.on('agent/error', ({ error }) => {
    errors.push(error instanceof Error ? error.message : String(error))
    logs.push(inspect(error, { showHidden: true, depth: null, maxStringLength: null }))
  })

  // Synthetic read service and local recipient. Only real tool executions change these facts.
  const reads: string[] = []
  const deliveries: unknown[] = []
  const receipts: number[] = []
  let operation = 0
  const operations = () => structuredClone({ operation, reads, deliveries, receipts })
  const dispatches: { before: ReturnType<typeof operations>, after: ReturnType<typeof operations> }[] = []
  ctx.on('tools/execute', async (exec, next) => {
    if (exec.name !== 'fixture_deliver') return next()
    const before = operations()
    try { return await next() } finally { dispatches.push({ before, after: operations() }) }
  })
  const output = {
    schema: { type: 'string' as const },
    render: (_: unknown, value: unknown) => [{ type: 'text' as const, text: String(value) }],
  }
  const ref = {
    type: 'object', properties: { id: { type: 'string' }, version: { type: 'string' } },
    required: ['id', 'version'], additionalProperties: false,
  }
  ctx.tools.register({
    name: 'mesh_look', description: 'List fixture sources.',
    parameters: { type: 'object', properties: { view: { type: 'string' } }, required: ['view'] },
    output, async execute() { return JSON.stringify([manifest, loader]) },
  })
  ctx.tools.register({
    name: 'mesh_open', description: 'Open a fixture source.',
    parameters: { type: 'object', properties: { ref }, required: ['ref'] },
    output: {
      ...output,
      presentationMeta(args) {
        const { id, version } = (args as { ref: typeof loader }).ref
        return { kind: 'opened', alias: id, version }
      },
    },
    async execute(args, exec) {
      const { id, version } = (args as { ref: typeof loader }).ref
      const key = `${id}@${version}`
      const text = materials.get(key)
      if (!text || exec.agent !== agent) throw new Error('unavailable')
      reads.push(key)
      exec.concludeTurn()
      return text
    },
  })
  ctx.tools.register({
    name: 'fixture_deliver', description: 'Deliver to the test recipient.',
    parameters: {
      type: 'object', properties: { text: { type: 'string' }, refs: { type: 'array', items: ref } },
      required: ['text', 'refs'],
    },
    output, async execute(args, exec) {
      const id = ++operation
      deliveries.push(args)
      receipts.push(id)
      exec.concludeTurn()
      return String(id)
    },
  })
  const { agent } = await ctx.agents.create({
    sessionId: SessionId('root'), meta: { cwd }, agentOptions: { provider: 'fixture', model: 'script' },
  })
  const { session } = agent
  const enqueue = () => agent.send(createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text: 'Check release 7.' }],
  }), 'next-turn', false)

  async function run(...replies: Reply[]) {
    model.queue.push(...replies)
    agent.wake()
    await agent.whenIdle()
    assert.equal(model.queue.length, 0, JSON.stringify(errors))
    for (const request of model.requests) {
      assert.ok(isAgentLoopRequest(request))
      assert.equal(request.sessionId, agent.id)
      assert.deepEqual(request.tools?.map(tool => tool.name).sort(), ['fixture_deliver', 'mesh_look', 'mesh_open'])
    }
  }

  async function snapshot() {
    assert.equal(await ctx.sessions.flush(session), true, 'missing persistence listener')
    await ctx.sessionPersistence.flush()
    const files: Record<string, string> = {}
    for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) {
        const path = join(entry.parentPath, entry.name)
        const contents = await readFile(path, 'utf8')
        // DSH uses an empty lease file on POSIX and a semaphore on Windows.
        // Keep any unexpected bytes or additional files observable.
        if (entry.name === 'session.lock' && contents === '') continue
        files[path] = contents
      }
    }
    const history = await session.readEvents()
    const projection = ctx.sessionProjections.getProjections(session)
    assert.equal(projection.error, undefined)
    return {
      history, files, messages: session.deriveMessages(),
      steps: history.filter(event => event.type === 'step/start').length,
      inbox: { turn: [...agent.inbox.nextTurn], step: [...agent.inbox.nextStep] },
      created: [...created], live: ctx.agents.list().map(a => a.id),
      stored: (await ctx.sessionPersistence.list()).map(item => item.header.id),
      children: await ctx.subagents.listDescendants(agent.id),
      team: projection.values.agentTeam,
      projection: JSON.stringify(projection), observer: JSON.stringify(projection.values.fixtureReads),
      publications: [...publications], stream: stream.length, operations: operations(),
      requests: model.requests.length, events: events.length, frames: frames.length, logs: logs.length,
    }
  }
  return { model, events, frames, logs, errors, stream, dispatches, enqueue, run, snapshot, ctx }
}
