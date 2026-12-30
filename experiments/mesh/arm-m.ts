/** Single-cell, benchmark-only C3 executor. No provider, DSH preset or grader. */
import { createHash } from 'node:crypto'
import { refusalCodes, type HostActor, type HostCall, type RefusalCode } from '../../src/mesh/command-core.ts'
import { LedgerError, type ResourceLedger } from '../../src/mesh/ledger/index.ts'
import { modelTools, parseCommand, type Command } from '../../src/mesh/protocol/index.ts'
import { parseJson } from '../../src/mesh/protocol/json.ts'
import { fields, integer, readUsage, type Usage } from './plan.ts'
import { surface } from './prompt-lab.ts'

const { prompt } = surface('C3')
type Message = { role: 'system' | 'user' | 'assistant', content: string }
type Bounds = { maxInputTokens: number, maxOutputTokens: number, maxCostMicroUsd: number, maxResponseBytes: number }
type Meter = {
  inputTokens: number, outputTokens: number, costMicroUsd: number | null,
  cacheReadTokens?: number, cacheWriteTokens?: number, reasoningTokens?: number,
}
export type ModelOutput = { type: 'text', text: string } | { type: 'tool-call', name: string, arguments: string }
export interface ModelRequest {
  model: 'ccs-pirte-copy/gpt-6.3-astra'
  reasoning: 'max'
  seed: number
  messages: Message[]
  tools: typeof modelTools
  parallelToolCalls: false
  maxInputTokens: number
  maxOutputTokens: number
  maxResponseBytes: number
}

export interface ModelClient {
  /** One physical dispatch. No implicit retries, tool execution or auxiliary calls. */
  complete(request: ModelRequest, signal: AbortSignal, id: string): Promise<{
    output: ModelOutput | null, usage: Meter, responseBytes?: number,
  }>
}

type Decision = Command | { command: 'finish', text: string }
type Remaining = Pick<Usage, 'readBytes' | 'spawns'>
type Receipt =
  | { ok: false, code: RefusalCode }
  | { ok: true, resultBytes: number, readBytes?: number, peer?: string, resumeRoot?: () => Promise<void> }

export interface MeshHost {
  readonly root: HostActor
  readonly ledger: ResourceLedger
  /** Private, non-publishing snapshot. The live host owns identity, grants and per-member history. */
  next(member: string): { call: HostCall, messages: Message[] }
  permit(call: HostCall, channel: 'model' | 'response', payload: ModelRequest | Decision): boolean
  /** Synchronous linearization point. Recheck custody, key and remaining limits before any effect.
   * Update only authorized histories/inboxes, or submit privately to the grader. */
  commit(call: HostCall, decision: Decision, remaining: Remaining, signal: AbortSignal): Receipt
}

export interface MeshArmInput {
  host: MeshHost
  client: ModelClient
  limits: Usage
  seed: number
  call: Bounds
  signal?: AbortSignal
}

type Status = 'submitted' | 'refused' | 'cancelled' | 'timeout' | 'over-budget' | 'unknown'
type ModelTrace = {
  kind: 'model', member: number, turn: number, startedAtMs: number, elapsedMs: number,
  requestBytes: number, responseBytes: number, usage: Meter | null,
  result: 'unknown' | 'late' | 'refused' | 'tool' | 'finish',
}
type Trace = ModelTrace | {
  kind: 'tool', turn: number, member: number, op: string, inputBytes: number, resultBytes: number,
  readBytes: number, spawns: number, atMs: number, result: 'accepted' | 'refused' | 'unknown',
} | {
  kind: 'communication', turn: number, op: 'invite' | 'send', from: number, to: number,
  bytes: number, refs: number, atMs: number,
}

// Share permits across parallel cells in this module. An aborted waiter never starts a request.
const waiters = new Set<() => void>()
let occupied = 0
async function acquire(signal: AbortSignal) {
  while (occupied >= 8) {
    signal.throwIfAborted()
    await new Promise<void>(resolve => {
      const wake = () => {
        waiters.delete(wake)
        signal.removeEventListener('abort', wake)
        resolve()
      }
      waiters.add(wake)
      signal.addEventListener('abort', wake, { once: true })
    })
  }
  signal.throwIfAborted()
  occupied++
}

function decode(output: ModelOutput): Decision {
  if (output.type === 'text') {
    fields(output, ['type', 'text'])
    if (typeof output.text !== 'string' || !output.text.trim() || /\p{Surrogate}/u.test(output.text)) throw Error()
    return { command: 'finish', text: output.text }
  }
  fields(output, ['type', 'name', 'arguments'])
  if (output.type !== 'tool-call') throw Error()
  const args = parseJson(output.arguments)
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.hasOwn(args, 'command')) throw Error()
  return parseCommand({ command: output.name, ...args })
}

/** Reject duplicate keys before decoding, including those inside the arguments string. */
export function parseModelOutput(text: string): ModelOutput {
  const output = parseJson(text) as ModelOutput
  decode(output)
  return output
}

export async function runMeshArm(input: MeshArmInput) {
  const { client, host } = input
  const root = structuredClone(host.root)
  const limits = readUsage(input.limits)
  const seed = integer(input.seed)
  const maxInputTokens = integer(input.call.maxInputTokens, 1)
  const maxOutputTokens = integer(input.call.maxOutputTokens, 1)
  const maxResponseBytes = integer(input.call.maxResponseBytes, 1)
  const upperBound = {
    requests: 1, tokens: integer(maxInputTokens + maxOutputTokens), externalCost: integer(input.call.maxCostMicroUsd),
    childSlots: 0, derivations: 0,
  }
  const width = Math.min(8, integer(limits.concurrency, 1))
  const usage: Usage = { requests: 0, tokens: 0, readBytes: 0, spawns: 0, concurrency: 0, elapsedMs: 0 }
  const trace: Trace[] = []
  const members = new Map([[root.id, 0]])
  const ready = new Set([root.id])
  const running = new Map<string, Promise<void>>()
  const controller = new AbortController()
  const { signal } = controller
  const start = performance.now()
  const elapsed = () => Math.floor(performance.now() - start)
  let held = 0, active = 0
  let costMicroUsd: number | null = 0
  let status: Status | undefined
  let reason: RefusalCode | undefined

  function stop(outcome: Status, code?: RefusalCode) {
    // Root submission is provisional until all outstanding physical calls have settled.
    if (status && !(status === 'submitted' && (outcome === 'unknown' || outcome === 'over-budget'))) return
    status = outcome
    reason = code
    controller.abort()
  }
  function refuse(code: RefusalCode) {
    if (!refusalCodes.includes(code)) return stop('unknown')
    stop(code === 'budget-exceeded' ? 'over-budget' : code === 'cancelled' ? 'cancelled' : 'refused', code)
  }
  function stopped() {
    if (elapsed() >= limits.elapsedMs) stop('timeout')
    return signal.aborted
  }

  function commit(bound: HostCall, decision: Decision, row: ModelTrace) {
    const { id } = bound.actor
    const remaining = { readBytes: limits.readBytes - usage.readBytes, spawns: limits.spawns - usage.spawns }
    const contact = decision.command === 'contact' ? decision : undefined
    const fragment = decision.command === 'query' && decision.view === 'fragment' ? decision : undefined
    const spawn = Number(contact?.action === 'invite')
    const tool = decision.command === 'finish' ? undefined : {
      kind: 'tool' as const, member: row.member, turn: row.turn,
      op: decision.command + '.' + (decision.command === 'query' ? decision.view : decision.action),
      inputBytes: row.responseBytes, resultBytes: 0, readBytes: 0, spawns: 0, atMs: elapsed(),
      result: 'refused' as 'refused' | 'accepted' | 'unknown',
    }
    if (tool) trace.push(tool)
    if (host.permit(bound, 'response', decision) !== true) return refuse('evidence-not-owned')
    if (spawn > remaining.spawns || (fragment && (fragment.bytes ?? 1) > remaining.readBytes)) {
      return refuse('budget-exceeded')
    }
    if (decision.command === 'record' && decision.action === 'reassign' && id !== root.id) return refuse('grant-denied')
    if (stopped()) return
    if (tool) tool.result = 'unknown'
    const receipt = host.commit(bound, decision, remaining, signal)
    if (receipt.ok === false) {
      if (tool) tool.result = 'refused'
      return refuse(receipt.code)
    }
    if (receipt.ok !== true) return stop('unknown')
    const resultBytes = integer(receipt.resultBytes)
    if (!tool) {
      row.result = 'finish'
      if (id === root.id && receipt.resumeRoot) return receipt.resumeRoot
      if (id === root.id) stop('submitted')
      return
    }
    const readBytes = integer(receipt.readBytes ?? 0, fragment ? 1 : 0, fragment ? fragment.bytes ?? 8192 : 0)
    tool.readBytes = readBytes
    tool.spawns = spawn
    tool.resultBytes = resultBytes
    usage.readBytes += readBytes
    usage.spawns += spawn
    if (readBytes > remaining.readBytes) return refuse('budget-exceeded')
    if (contact) {
      const { peer } = receipt
      if (!peer || (contact.action === 'invite' ? members.has(peer) : peer !== contact.to || !members.has(peer))) {
        return stop('unknown')
      }
      if (spawn) members.set(peer, members.size)
      trace.push({
        kind: 'communication', turn: row.turn, op: contact.action, from: row.member, to: members.get(peer)!,
        bytes: Buffer.byteLength(contact.action === 'invite' ? contact.question : contact.text),
        refs: contact.refs?.length ?? 0, atMs: elapsed(),
      })
      ready.add(peer)
    }
    row.result = 'tool'
    tool.result = 'accepted'
    ready.add(id)
  }

  async function dispatch(member: string) {
    if (stopped()) return
    if (usage.requests >= limits.requests || upperBound.tokens > limits.tokens - usage.tokens - held) {
      return refuse('budget-exceeded')
    }
    const { call: bound, messages } = structuredClone(host.next(member))
    const { actor, grant, operation } = bound
    if (actor.id !== member || actor.rootId !== root.id || root.rootId !== root.id ||
        actor.workspaceId !== root.workspaceId || actor.runId !== root.runId) {
      return refuse('actor-mismatch')
    }
    if (grant?.actorId !== member || grant.workspaceId !== actor.workspaceId ||
        grant.generation !== actor.generation || grant.grantEpoch !== actor.grantEpoch) return refuse('stale-grant')
    if (typeof operation?.requestId !== 'string' || !/^\S+$/u.test(operation.requestId) || operation.batchIndex !== 0 ||
        !Number.isSafeInteger(operation.upperBound) || operation.upperBound < 1) return refuse('invalid-input')
    const request: ModelRequest = {
      model: 'ccs-pirte-copy/gpt-6.3-astra', reasoning: 'max', seed,
      messages: [{ role: 'system', content: prompt }, ...messages],
      tools: structuredClone(modelTools), parallelToolCalls: false, maxInputTokens, maxOutputTokens, maxResponseBytes,
    }
    if (host.permit(bound, 'model', request) !== true) return refuse('evidence-not-owned')
    const data = JSON.stringify(request)
    if (stopped()) return
    const ticket = host.ledger.reserve({
      scope: { treeId: root.id, runId: root.runId, actorId: member }, kind: 'model.request',
      operationId: JSON.stringify([root.workspaceId, operation.requestId, operation.batchIndex]),
      payload: { digest: createHash('sha256').update(data).digest('hex') }, upperBound,
    })
    if (!ticket.accepted) return refuse('budget-exceeded')
    if (ticket.idempotent) return refuse('operation-conflict')

    held += upperBound.tokens
    usage.concurrency = Math.max(usage.concurrency, ++active)
    const row: ModelTrace = {
      kind: 'model', member: members.get(member)!, turn: ++usage.requests, startedAtMs: elapsed(), elapsedMs: 0,
      requestBytes: Buffer.byteLength(data), responseBytes: 0, usage: null, result: 'unknown',
    }
    trace.push(row)
    let output: ModelOutput | null
    let responseBytes: number | undefined
    try {
      const id = createHash('sha256').update(ticket.key).digest('hex')
      const result = await client.complete(request, signal, id)
      const inputTokens = integer(result.usage.inputTokens)
      const outputTokens = integer(result.usage.outputTokens)
      const cost = result.usage.costMicroUsd === null ? null : integer(result.usage.costMicroUsd)
      const tokens = integer(inputTokens + outputTokens)
      const meter: Meter = { inputTokens, outputTokens, costMicroUsd: cost }
      const { cacheReadTokens, cacheWriteTokens, reasoningTokens } = result.usage
      if (cacheReadTokens !== undefined) meter.cacheReadTokens = integer(cacheReadTokens, 0, inputTokens)
      if (cacheWriteTokens !== undefined) meter.cacheWriteTokens = integer(cacheWriteTokens, 0, inputTokens - (cacheReadTokens ?? 0))
      if (reasoningTokens !== undefined) meter.reasoningTokens = integer(reasoningTokens, 0, outputTokens)
      row.usage = meter
      if (inputTokens > maxInputTokens || outputTokens > maxOutputTokens || (cost !== null && cost > upperBound.externalCost)) {
        host.ledger.settle(ticket.key, { outcome: 'unknown' })
        return refuse('budget-exceeded')
      }
      output = result.output
      responseBytes = result.responseBytes
      // A measured token count does not establish the price. Keep the entire monetary reservation.
      const externalCost = cost ?? upperBound.externalCost
      host.ledger.settle(ticket.key, { outcome: 'success', usage: { ...upperBound, tokens, externalCost } })
    } catch {
      host.ledger.settle(ticket.key, { outcome: 'unknown' })
      return stop('unknown')
    } finally {
      held -= upperBound.tokens
      active--
      row.elapsedMs = elapsed() - row.startedAtMs
      usage.tokens += row.usage ? row.usage.inputTokens + row.usage.outputTokens : upperBound.tokens
      costMicroUsd = row.usage && row.usage.costMicroUsd !== null && costMicroUsd !== null
        ? integer(costMicroUsd + row.usage.costMicroUsd) : null
    }
    if (stopped()) {
      row.result = 'late'
      return
    }
    row.result = 'refused'
    let decision
    try {
      row.responseBytes = responseBytes === undefined ? Buffer.byteLength(JSON.stringify(output)) : integer(responseBytes)
      if (row.responseBytes > maxResponseBytes) return refuse('budget-exceeded')
      if (!output || Buffer.byteLength(JSON.stringify(output)) > maxResponseBytes) return refuse('invalid-input')
      decision = decode(output)
    } catch {
      return refuse('invalid-input')
    }
    return commit(bound, decision, row)
  }

  async function step(member: string) {
    try {
      await acquire(signal)
      let resume
      try {
        resume = await dispatch(member)
      } finally {
        occupied--
        waiters.values().next().value?.()
      }
      if (resume && !stopped()) {
        await resume()
        ready.add(member)
      }
    } catch (error) {
      if (error instanceof LedgerError && error.code === 'operation-conflict') refuse(error.code)
      else if (!signal.aborted) stop('unknown')
    } finally {
      running.delete(member)
    }
  }

  const cancel = () => stop('cancelled')
  const timer = setTimeout(() => stop('timeout'), integer(limits.elapsedMs, 0, 2 ** 31 - 1))
  input.signal?.addEventListener('abort', cancel, { once: true })
  try {
    if (input.signal?.aborted) cancel()
    while (!stopped()) {
      for (const member of ready) {
        if (running.size >= width) break
        if (running.has(member)) continue
        ready.delete(member)
        running.set(member, step(member))
      }
      if (!running.size) break
      await Promise.race(running.values())
    }
    await Promise.all(running.values())
  } finally {
    clearTimeout(timer)
    input.signal?.removeEventListener('abort', cancel)
  }
  usage.elapsedMs = elapsed()
  return { arm: 'M' as const, layout: 'C3' as const, status: status ?? 'unknown', reason, usage, costMicroUsd, trace }
}
