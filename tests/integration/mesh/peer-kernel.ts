import assert from 'node:assert/strict'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, isAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionQuery from '@deepseek-ai/dsh-session-query'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import { ResourceLedger } from '../../../src/mesh/ledger/index.ts'
import { MESH_EVIDENCE_NOT_OWNED, MeshRuntime, type MeshActor, type MeshPolicy, type MeshRef, type MeshResources } from '../../../src/mesh/runtime.ts'
import { host, Script, type FixtureScope, type Reply } from './kernel.ts'

// The native query engine implements point reads and restoration. No search index is configured.
export class PointReads extends SessionQuery {
  override searchSessions(): never { throw new Error('No search index') }
  override searchEvents(): never { throw new Error('No search index') }
}

function barrier() {
  let resolve!: () => void
  const promise = new Promise<void>(release => { resolve = release })
  return { promise, resolve }
}

export const ref = { id: 'peer', version: '1' }
export const shortRef = { id: 'peer', version: '1', range: { start: 13, end: 16 } }
export const otherRange = { id: 'peer', version: '1', range: { start: 16, end: 19 } }
export const wideRef = { id: 'peer', version: '1', range: { start: 13, end: 19 } }
export const body = 'T2-ORIGINAL: 发布 7 fails the peer range'
export const pointer = 'Check the peer range.'
export const finding = 'Loader accepts the release. Mount untested.'
export const adoption = 'I accept the correction. Loader accepted, peer mismatched, mount untested.'
export const R = 'lead', A = 'agent-1', B = 'agent-2', C = 'agent-1/agent-1'

type Scenario = 'normal' | 'unread' | 'relay' | 'again' | 'history' | 'denied' | 'revoke' | 'race' | 'foreign' | 'workspace'
  | 'body' | 'invite-body' | 'range' | 'identity-root' | 'identity-run' | 'identity-generation'
  | 'wrong-workspace' | 'stale-generation' | 'cancel' | 'idempotency' | 'settlement-body'
type Options = { native?: boolean, cold?: boolean, scenario?: Scenario }
const call = (name: string, args: object): Reply => ({ call: { name, args } })
const invite = (question: string) => call('mesh_invite', { question })
const open = () => call('mesh_open', { ref })
const done = { text: ['Done.'] }
const string = { type: 'string' }
const output = {
  schema: { type: 'string' as const },
  render: (_: unknown, value: unknown) => [{ type: 'text' as const, text: String(value) }],
}
function rootIdForId(id: string, names: ReadonlyMap<string, string>): string {
  return names.get(id) === R || names.get(id) === 'other' ? id : 'root'
}

export async function play(t: FixtureScope, { native = false, cold = false, scenario = 'normal' }: Options = {}) {
  const { ctx, cwd, logs } = await host(t, 2)
  await ctx.plugin(PointReads)
  await ctx.plugin(Spawn)
  assert.equal(ctx.subagents.resolveMaxDepth(), 2)

  const model = new Script()
  ctx.llm.registerAdapter(['fixture'], model)
  const errors: string[] = []
  ctx.on('agent/error', ({ error }) => { errors.push(String(error)) })
  const ready = barrier()
  const sent = barrier()
  const grant = new AbortController()
  const audience = new Set<string>()
  const names = new Map<string, string>()
  const workspaceIds = new Map<string, string>()
  const generations = new Map<string, string>()
  const runs = new Map<string, string>()
  const starts: { id: string, run: string, name: string, parent: string, depth: number }[] = []
  const ends: string[] = []
  const inbox: { from: string, to: string, kind: string, id: string, content: string, at: number }[] = []
  const claimed: string[] = []
  const requests: { name: string, input: string, at: number }[] = []
  const results: { name: string, value: string, error: boolean, meta: unknown, at: number, seq: number, callId: string }[] = []
  const events: { name: string, type: string, at: number, seq: number, session: string }[] = []
  const insertions: { id: string, session: string, sender: string, seq: number, at: number }[] = []
  let tick = 0
  let revokedAt: number | undefined
  grant.signal.addEventListener('abort', () => { revokedAt = ++tick })
  ctx.on('subagent/start', info => {
    const agent = ctx.agents.get(info.id)!
    const name = ctx.subagents.namesOf(agent).self
    names.set(info.id, name)
    workspaceIds.set(info.id, 'w1')
    generations.set(info.id, `generation-${starts.length + 1}`)
    runs.set(info.id, info.runId)
    if ((scenario !== 'denied' && scenario !== 'body') || name !== A) audience.add(info.id)
    if (scenario === 'race' && name === A && starts.some(s => s.name === A)) grant.abort()
    starts.push({ id: info.id, run: info.runId, name, parent: names.get(info.parentSessionId)!,
      depth: agent.session.header.delegationDepth! })
  })
  ctx.on('subagent/end', info => {
    ends.push(info.runId)
    if (cold && names.get(info.id) === A) ready.resolve()
  })
  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    const { source } = message
    if (source.kind === 'agent-message' || source.kind === 'subagent-settled') {
      const from = names.get(source.senderSessionId)!
      const to = names.get(agent.id)!
      inbox.push({ from, to, kind: source.kind, id: message.id, content: JSON.stringify(message.content), at: ++tick })
      if (scenario === 'revoke' && from === B && to === A) grant.abort()
    }
  })
  ctx.on('agent/inbox/claimed', ({ message }) => { claimed.push(message.id) })
  ctx.on('session/event', (session, event) => {
    const name = names.get(session.id)!
    events.push({ name, type: event.type, at: ++tick, seq: event.seq, session: session.id })
    if (event.type === 'agent/inbox/spliced') {
      for (const { id, source } of event.data.inserted) {
        if (source.kind === 'agent-message') {
          insertions.push({ id, session: session.id, sender: source.senderSessionId, seq: event.seq, at: tick })
        }
      }
    }
    if (event.type === 'tool/result') {
      const { message, meta } = event.data
      if (scenario === 'history' && name === A && JSON.stringify(message.content).includes(body)) grant.abort()
      results.push({ name, value: JSON.stringify(message.content), error: !!message.isError, meta,
        at: tick, seq: event.seq, callId: message.toolCallId })
    }
  })

  const trustedActor = (id: string): MeshActor => ({
    id,
    rootId: rootIdForId(id, names),
    runId: runs.get(id) ?? 'root-run',
    generation: generations.get(id) ?? 'generation-root',
    workspaceId: workspaceIds.get(id) ?? 'w1',
    grantEpoch: grant.signal.aborted ? 'revoked' : 'open',
  })

  const makeActor = (id: string) => {
    const actor = {
      ...trustedActor(id),
    } as Record<string, unknown>
    const name = names.get(id)
    if (scenario === 'identity-root' && name === B) delete actor.rootId
    if (scenario === 'identity-run' && name === B) delete actor.runId
    if (scenario === 'identity-generation' && name === B) delete actor.generation
    if (scenario === 'stale-generation' && name === B) actor.generation = 'old-generation'
    if (scenario === 'wrong-workspace' && name === B) actor.workspaceId = 'w2'
    return actor as unknown as MeshActor
  }

  const create = async (id: string) => (await ctx.agents.create({
    sessionId: SessionId(id), meta: { cwd }, agentOptions: { provider: 'fixture', model: 'script' },
  })).agent
  const root = await create('root')
  names.set(root.id, R)
  workspaceIds.set(root.id, 'w1')
  audience.add(root.id)
  const foreign = scenario === 'foreign' || scenario === 'workspace' ? await create('other') : undefined
  if (foreign) {
    assert.equal(foreign.session.header.cwd, root.session.header.cwd)
    names.set(foreign.id, 'other')
    workspaceIds.set(foreign.id, 'w2')
  }
  // Trusted fixture configuration, never supplied by a model.
  // Permit the second session as a reader so workspace isolation cannot pass on its ACL alone.
  if (foreign && scenario === 'workspace') audience.add(foreign.id)
  const caller = scenario === 'workspace' ? foreign! : root
  const resources = peerResources(ctx, () => caller, 't2')
  const readWorkspaces = new Set<string>()
  const policy = {
    resources,
    actorOf: (caller: Agent) => makeActor(caller.id),
    actorById: (id: string) => workspaceIds.has(id) ? makeActor(id) : undefined,
    currentActor: (caller: Agent) => trustedActor(caller.id),
    currentActorById: (id: string) => workspaceIds.has(id) ? trustedActor(id) : undefined,
    isCurrent: (actor: MeshActor) => !grant.signal.aborted && actor.grantEpoch === 'open',
    canRead: (actor: MeshActor) => {
      readWorkspaces.add(actor.workspaceId)
      return actor.workspaceId === 'w1' && audience.has(actor.id)
    },
    canShare: (sender: MeshActor, recipient: MeshActor) =>
      sender.workspaceId === 'w1' && recipient.workspaceId === 'w1' && audience.has(recipient.id),
    canShareText: (_sender: MeshActor, recipient: MeshActor, text: string) => text !== body && audience.has(recipient.id),
    canInvite: (_sender: MeshActor, prompt: readonly unknown[]) => !JSON.stringify(prompt).includes(body),
    canModelSee: (_actor: MeshActor, messages: readonly unknown[]) => !grant.signal.aborted
      || !JSON.stringify(messages).includes(body),
    read: (source: MeshRef) => {
      if (source.id !== ref.id || source.version !== ref.version) return undefined
      if (source.range === undefined) return body
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(
          Buffer.from(body, 'utf8').subarray(source.range.start, source.range.end),
        )
      } catch {
        return undefined
      }
    },
  } satisfies MeshPolicy<Agent>
  const mesh = new MeshRuntime<Agent>({
    resolveName: async (caller, name, signal) => {
      if (scenario === 'cancel' && names.get(caller.id) === B) {
        caller.cancel({ kind: 'hook', reason: 'T2 cancellation propagation' })
      }
      return ctx.subagents.resolveName(caller, name, signal)
    },
    sendMessage: (caller, targetId, content, signal) =>
      ctx.subagents.sendMessage(caller, SessionId(targetId), content as never, { signal }),
    startActivation: async ({ parent, label, prompt, maxDepth, signal }) => {
      const child = await ctx.subagents.startActivation({
        provider: 'spawn', parent, label, signal, maxDepth, prompt: prompt as never, delivery: 'parent',
      })
      child.result.catch(error => errors.push(String(error)))
      return child
    },
  }, policy)

  let retryPeer: Agent | undefined
  const historyAttempts: { name: string, input: string, blocked: boolean }[] = []
  if (!native && scenario === 'history') {
    ctx.on('llm/stream', (request, next) => (async function* () {
      const caller = request.sessionId === undefined ? undefined : ctx.agents.get(request.sessionId)
      if (caller === undefined) {
        yield* next()
        return
      }
      let attempt: typeof historyAttempts[number] | undefined
      if (grant.signal.aborted) {
        const name = names.get(caller.id)!
        attempt = { name, input: JSON.stringify(request.messages), blocked: false }
        historyAttempts.push(attempt)
        // A blocked continuation cannot itself trigger another tool step.
        // Queue a fresh turn to exercise a second replay of the same history.
        if (name === A && !retryPeer) {
          retryPeer = caller
          caller.send(createUserMessage({
            source: { kind: 'user' }, content: [{ type: 'text', text: 'Recheck the previous result.' }],
          }), 'next-turn', false)
        }
      }
      try {
        mesh.assertModelRequest(caller, request.messages, request.signal ?? new AbortController().signal)
      } catch (error) {
        if (String(error).includes(MESH_EVIDENCE_NOT_OWNED) || String(error).includes('unavailable')) {
          if (attempt) attempt.blocked = true
          yield { type: 'finish', reason: { kind: 'error', failure: {
            code: 'EVIDENCE_NOT_OWNED', message: MESH_EVIDENCE_NOT_OWNED,
          } } }
          return
        }
        throw error
      }
      yield* next()
    })(), { global: true, prepend: true })
  }

  registerPeerControls(ctx, mesh, native, errors, sent, 'range-and-key')

  const source = { ref, body, audience, workspaceId: 'w1', signal: grant.signal }

  model.respond = async request => {
    assert.ok(isAgentLoopRequest(request) && request.sessionId)
    const name = names.get(request.sessionId)!
    const input = JSON.stringify(request.messages)
    const step = requests.filter(r => r.name === name).length
    requests.push({ name, input, at: ++tick })
    assert.ok(step < 12, 'unexpected loop')
    if (name === 'other') return step ? done : open()
    if (name === R) {
      if (scenario === 'invite-body') return step === 0 ? invite(body) : done
      if (step === 0) return invite('Inspect the loader.')
      if (step === 1) return invite('Inspect dependencies.')
    }
    if (name === A) {
      if (scenario === 'invite-body') return done
      if (step === 0 && !cold) {
        ready.resolve()
        await sent.promise
      }
      if (step === 1 && input.includes(pointer)) {
        if (scenario === 'relay') return call('mesh_send', { to: B, text: 'Relay', refs: [ref] })
        return open()
      }
      if (scenario === 'again' && step === 2) {
        grant.abort()
        return open()
      }
      if (step === 2 && input.includes(body)) return invite('Check the loader independently.')
    }
    if (name === B) {
      if (step === 0) {
        await ready.promise
        if (scenario !== 'unread') return { ...open(), text: ['T2-B-PRIVATE'] }
      }
      if (scenario === 'body' && step === 1) {
        sent.resolve()
        return call('mesh_send', { to: A, text: body })
      }
      if (scenario === 'range' && step === 1) {
        return call('mesh_open', { ref: shortRef })
      }
      if (scenario === 'range' && step === 2) {
        return call('mesh_open', { ref: otherRange })
      }
      if (scenario === 'range' && step === 3) {
        sent.resolve()
        return call('mesh_send', { to: A, text: 'cross-message range', refs: [wideRef] })
      }
      if (scenario === 'idempotency' && step === 1) {
        return call('mesh_send', { to: A, text: pointer, key: 'same-key', refs: [ref] })
      }
      if (scenario === 'idempotency' && step === 2) {
        return call('mesh_send', { to: A, text: pointer, key: 'same-key', refs: [ref] })
      }
      if (scenario === 'idempotency' && step === 3) {
        return call('mesh_send', { to: A, text: 'different content', key: 'same-key', refs: [ref] })
      }
      if (step === (scenario === 'unread' ? 0 : 1)) {
        return call('mesh_send', { to: foreign?.id ?? A, text: pointer, refs: [ref] })
      }
      if (input.includes(finding) && !input.includes(adoption)) return call('mesh_send', { to: R, text: adoption })
    }
    if (name === C && step === 0) {
      if (scenario === 'settlement-body') return open()
      return call('mesh_send', { to: B, text: finding })
    }
    if (name === C && scenario === 'settlement-body' && step === 1) return { text: [body] }
    return done
  }

  const start = (agent: Agent) => agent.send(createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text: 'T2-ROOT-PRIVATE' }],
  }), 'next-turn', true)
  start(caller)
  await caller.whenIdle()
  while (await ctx.subagents.waitForTreeWork(caller)) await caller.whenIdle()
  if (retryPeer) {
    retryPeer.wake()
    while (await ctx.subagents.waitForTreeWork(caller)) await caller.whenIdle()
  }
  await caller.whenIdle()
  await ctx.sessionPersistence.flush()
  if (scenario === 'history') assert.ok(errors.every(error => error.includes(MESH_EVIDENCE_NOT_OWNED)), logs.join('\n'))
  else assert.deepEqual(errors, [], logs.join('\n'))
  assert.equal(ctx.agentTeams.isEnabled(root), false)
  assert.deepEqual(ctx.sessionProjections.getProjections(root.session).values.agentTeam, { enabled: false, tasks: [] })
  assert.equal(events.some(e => e.type.startsWith('team/')), false)
  assert.deepEqual(ends.sort(), starts.map(s => s.run).sort())
  const direct = inbox.filter(m => m.kind === 'agent-message')
  for (const message of direct) assert.equal(claimed.filter(id => id === message.id).length, 1)
  const emitted = model.emitted.flat().filter(chunk => chunk.type === 'tool-call-delta')
  for (const request of model.requests) {
    assert.deepEqual(request.tools?.map(t => t.name), ['mesh_invite', 'mesh_open', 'mesh_send'])
    assert.equal(Buffer.byteLength(JSON.stringify(request.tools)), 1183)
  }
  const usage = resources.ledger.totalsAt({ treeId: caller.id, runId: resources.runId })
  return { starts, inbox, direct, results, requests, historyAttempts, events, emitted, usage, readWorkspaces,
    insertions, revokedAt, revoked: source.signal.aborted }
}

export function peerResources(
  ctx: Awaited<ReturnType<typeof host>>['ctx'], root: () => Agent, runId: string,
): MeshResources<Agent> {
  const ledger = new ResourceLedger({
    limits: { tokens: 0, requests: 24, derivations: 3, childSlots: 3, externalCost: 0 },
  })
  return {
    get root() { return root() },
    runId, ledger, stopSignal: new AbortController().signal,
    rootOf: (agent: Agent) => ctx.subagents.rootOf(agent),
    capacityOf: (agent: Agent) => ctx.subagents.capacityOf(agent),
    drain: (owner: Agent) => ctx.subagents.drainDescendants([owner]),
  }
}

export function registerPeerControls(
  ctx: Awaited<ReturnType<typeof host>>['ctx'], mesh: MeshRuntime<Agent>,
  native: boolean, errors: string[], sent: { resolve(): void },
  schema: 'basic' | 'range-and-key' = 'basic',
) {
  // Script emits at most one tool per request. Model-supplied keys are separate.
  const operation = new Map<string, string>()
  let requestId = 0
  ctx.on('llm/stream', async function* (request, next) {
    if (isAgentLoopRequest(request) && request.sessionId) operation.set(request.sessionId, `request-${++requestId}/0`)
    yield* next()
  })
  // T4 keeps the basic peer tools. T2 exercises byte ranges and keyed sends.
  const extended = schema === 'range-and-key'
  const range = {
    type: 'object', properties: { start: { type: 'integer' }, end: { type: 'integer' } },
    required: ['start', 'end'], additionalProperties: false,
  }
  const address = {
    type: 'object', properties: { id: string, version: string, ...(extended ? { range } : {}) },
    required: ['id', 'version'], additionalProperties: false,
  }
  // Thin control bindings. Every invite and delivery passes through the public DSH services.
  ctx.tools.register({
    name: 'mesh_invite', description: 'Ask a new peer.',
    parameters: { type: 'object', properties: { question: string }, required: ['question'], additionalProperties: false },
    output,
    async execute(args, { agent, signal }) {
      const { question } = args as { question: string }
      if (native) {
        const child = await ctx.subagents.startActivation({
          provider: 'spawn', parent: agent!, label: 'Peer', signal,
          maxDepth: ctx.subagents.resolveMaxDepth(), prompt: [{ type: 'text', text: question }], delivery: 'parent',
        })
        child.result.catch(error => errors.push(String(error)))
        return child.name
      }
      return mesh.invite(agent!, [{ type: 'text', text: question }], ctx.subagents.resolveMaxDepth() ?? 1,
        signal, operation.get(agent!.id)!)
    },
  })
  ctx.tools.register({
    name: 'mesh_open', description: 'Read a source version.',
    parameters: { type: 'object', properties: { ref: address }, required: ['ref'], additionalProperties: false },
    output: {
      ...output,
      ...(native ? {} : {
        presentationMeta(args: unknown) {
          const { id, version } = (args as { ref: typeof ref }).ref
          return { kind: 'opened', alias: id, version }
        },
      }),
    },
    async execute(args, { agent, signal }) {
      const { ref: requested } = args as { ref: MeshRef }
      if (extended) assert.equal(requested.id, ref.id)
      else assert.deepEqual(args, { ref })
      if (native) return body
      return (await mesh.open(agent!, requested, signal, operation.get(agent!.id)!)).text
    },
  })
  ctx.tools.register({
    name: 'mesh_send', description: 'Send to one peer.',
    parameters: {
      type: 'object', properties: {
        to: string, text: string, ...(extended ? { key: string } : {}), refs: { type: 'array', items: address },
      },
      required: ['to', 'text'], additionalProperties: false,
    },
    output: {
      ...output,
      ...(native ? {} : {
        presentationMeta(_args: unknown, value: unknown) {
          return { kind: 'accepted', messageId: String(value) }
        },
      }),
    },
    async execute(args, { agent, signal }) {
      const { to, key, ...payload } = args as { to: string, text: string, key?: string, refs?: MeshRef[] }
      if (native) {
        try {
          const id = await ctx.subagents.resolveName(agent!, to, signal)
          return await ctx.subagents.sendMessage(
            agent!, id, [{ type: 'text', text: JSON.stringify(payload) }], { signal },
          )
        } finally {
          if (payload.text === pointer) sent.resolve()
        }
      }
      try {
        return (await mesh.send(agent!, to, payload.text, payload.refs, signal, operation.get(agent!.id)!, key)).messageId
      } finally {
        if (payload.text === pointer) sent.resolve()
      }
    },
  })
}
