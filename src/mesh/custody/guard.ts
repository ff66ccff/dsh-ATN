import { isDeepStrictEqual, types } from 'node:util'

export type CustodyChannel = 'provider' | 'history' | 'stream' | 'error' | 'diagnostic'
export type CustodyVerdict = 'accepted' | 'evidence-not-owned'
type Sink<T> = (value: T) => void | Promise<void>

export interface Claim {
  readonly id: string
  readonly version: string
  readonly start?: number
  readonly end?: number
}

export interface CustodyPolicy {
  readonly maxBytes: number
  /** Recheck the live route, grant epoch and audience for all previously read material. */
  current(channel: CustodyChannel): boolean
  owns(claim: Claim, channel: CustodyChannel): boolean
  /** Only the compact Mesh v2 tools use versioned string aliases in refs. */
  resolveAlias?(value: string): Claim
}

const denied = 'evidence-not-owned'

class CustodyRejection extends Error {
  constructor() {
    super(denied)
    this.name = 'CustodyRejection'
  }
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new CustodyRejection()
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Take a private JSON snapshot before advancing an untrusted iterator. Do not
// invoke getters, custom serializers or Error.cause while constructing it.
function snapshot<T>(input: T, budget: { remaining: number }): T {
  function spend(bytes: number) {
    budget.remaining -= bytes
    check(budget.remaining >= 0)
  }

  function copy(value: unknown, depth: number): unknown {
    check(depth <= 64)
    if (value === null || typeof value === 'boolean' || typeof value === 'string' || Number.isFinite(value)) {
      spend(Buffer.byteLength(JSON.stringify(value)))
      return value
    }
    check(typeof value === 'object' && !types.isProxy(value))
    const array = Array.isArray(value)
    check(Object.getPrototypeOf(value) === (array ? Array.prototype : Object.prototype))
    const entries: [string, unknown][] = []
    spend(2)
    for (const key of Reflect.ownKeys(value)) {
      if (array && key === 'length') continue
      const d = Object.getOwnPropertyDescriptor(value, key)!
      check(typeof key === 'string' && d.enumerable && 'value' in d)
      if (entries.length) spend(1)
      if (array) check(key === String(entries.length))
      else spend(Buffer.byteLength(JSON.stringify(key)) + 1)
      entries.push([key, copy(d.value, depth + 1)])
    }
    if (!array) return Object.fromEntries(entries)
    check(entries.length === value.length)
    return entries.map(([, item]) => item)
  }
  return copy(input, 0) as T
}

function reference(value: unknown): Claim {
  check(record(value))
  const { id, version, start, end } = value
  check(typeof id === 'string' && id.length && typeof version === 'string' && version.length)
  if (start === undefined && end === undefined) {
    check(Object.keys(value).length === 2)
    return { id, version }
  }
  check(Object.keys(value).length === 4 && typeof start === 'number' && typeof end === 'number'
    && Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end > start)
  return { id, version, start, end }
}

// A lookup address (ref) is not a claim. Inspect the complete payload, decoded
// tool arguments and the text that a receiver can concatenate across messages.
function parseStructuredText(text: string, allowErrorPrefix: boolean): unknown | undefined {
  let candidate = text.trimStart()
  if (!/^[\[{]/u.test(candidate)) {
    if (!allowErrorPrefix) return undefined
    const prefix = /^(?:Error|TypeError|RangeError|SyntaxError|ReferenceError|AggregateError):\s*/u.exec(candidate)
    if (!prefix) return undefined
    candidate = candidate.slice(prefix[0].length).trimStart()
  }
  if (!/^[\[{]/u.test(candidate)) return undefined
  try { return JSON.parse(candidate) } catch { return undefined }
}

// Only these DSH declaration slots describe parameters. A similarly shaped
// object in a message or decoded tool argument is still data.
function toolPropertyMaps(request: unknown) {
  const maps = new Set<unknown>()
  function add(tools: unknown) {
    if (!Array.isArray(tools)) return
    for (const tool of tools) {
      if (record(tool) && record(tool.parameters)) maps.add(tool.parameters.properties)
    }
  }
  if (record(request)) {
    add(request.tools)
    const history = request.toolHistory
    if (record(history)) {
      add(history.tools)
      if (Array.isArray(history.updates)) {
        for (const update of history.updates) if (record(update)) add(update.additions)
      }
    }
  }
  return maps
}

function inspectClaims(value: unknown, channel: CustodyChannel, policy: CustodyPolicy, visibleText: readonly string[] = []) {
  const declarations = channel === 'provider' ? toolPropertyMaps(value) : undefined
  const fields: string[] = []
  const text: string[] = []
  function owns(claim: Claim) {
    try {
      check(policy.owns(claim, channel) === true)
    } catch (error) {
      if (error instanceof CustodyRejection) throw error
      throw new CustodyRejection()
    }
  }
  function scan(s: string) {
    const decoded = s.replace(/\\u([\da-f]{4})/giu, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    const tags = policy.resolveAlias ? /\[(?:source|artifact|receipt):([^\s@[\]]+)@([^\s@[\]]+)\]/gu
      : /\[source:([^\s@[\]]+)@([^\s@[\]]+)\]/gu
    for (const match of decoded.matchAll(tags)) {
      owns({ id: match[1], version: match[2] })
    }
  }
  function visit(item: unknown, key: string, depth: number) {
    check(depth <= 64)
    if (typeof item === 'string') {
      const decoded = parseStructuredText(item, channel === 'error')
      if (decoded !== undefined) {
        if (key === 'arguments') check(record(decoded))
        visit(decoded, '', depth + 1)
        return
      }
      if (key === 'arguments') check(false)
      // Protocol tags separate fields on the wire but are not inserted into rendered text.
      if (!['type', 'role', 'blockType'].includes(key)) fields.push(item)
      if (['text', 'message', 'diagnostic', 'reasoning'].includes(key)) text.push(item)
      scan(item)
    } else if (Array.isArray(item)) {
      for (const child of item) visit(child, key, depth + 1)
    } else if (record(item)) {
      for (const [name, child] of Object.entries(item)) {
        scan(name)
        if (name === 'refs' && !(declarations?.has(item) && record(child) && child.type === 'array')) {
          check(Array.isArray(child))
          for (const ref of child) {
            if (typeof ref === 'string' && policy.resolveAlias) {
              try { owns(reference(policy.resolveAlias(ref))) } catch { throw new CustodyRejection() }
            } else owns(reference(ref))
          }
        }
        visit(child, name, depth + 1)
      }
    }
  }
  visit(value, '', 0)
  scan(fields.join(''))
  scan(text.join(''))
  scan(visibleText.join(''))
}

function snapshotThrownError(error: Error, path = new Set<object>(), depth = 0): unknown {
  check(depth <= 64 && !path.has(error))
  path.add(error)
  try {
    const result: Record<string, unknown> = {}
    for (const name of ['message', 'cause'] as const) {
      const descriptor = Object.getOwnPropertyDescriptor(error, name)
      if (descriptor === undefined) continue
      check('value' in descriptor)
      if (name === 'message') {
        check(typeof descriptor.value === 'string')
        result.message = descriptor.value
      } else if (descriptor.value instanceof Error) {
        result.cause = snapshotThrownError(descriptor.value, path, depth + 1)
      } else {
        result.cause = descriptor.value
      }
    }
    if (error instanceof AggregateError) {
      const descriptor = Object.getOwnPropertyDescriptor(error, 'errors')
      check(descriptor !== undefined && 'value' in descriptor && Array.isArray(descriptor.value))
      result.errors = descriptor.value.map(value => value instanceof Error
        ? snapshotThrownError(value, path, depth + 1) : value)
    }
    return result
  } finally {
    path.delete(error)
  }
}

function thrownErrorContainsUnownedClaims(error: unknown, channel: CustodyChannel, policy: CustodyPolicy) {
  try {
    const value = error instanceof Error ? snapshotThrownError(error) : snapshot(error, { remaining: policy.maxBytes })
    inspectClaims(value, channel, policy)
    return false
  } catch {
    return true
  }
}

// Strict subset of DSH StreamChunk. A block must be reconstructible from its
// deltas. Opaque adapter replay needs its own decoder and is closed here.
function finalBlocks(chunks: readonly unknown[]) {
  const blocks: unknown[] = []
  let open: { type: string, parts: string[], id?: string, name?: string } | undefined
  let hasCalls = false
  let finished = false
  for (const chunk of chunks) {
    check(!finished && record(chunk))
    if (chunk.type === 'finish') {
      check(!open && blocks.length && record(chunk.reason))
      check(chunk.reason.kind === (hasCalls ? 'tool-calls' : 'stop'))
      const replay = chunk.replayState
      if (replay !== undefined) {
        check(record(replay) && replay.response === null && Object.keys(replay).length === 2
          && isDeepStrictEqual(replay.blocks, blocks))
      }
      finished = true
      continue
    }
    if (chunk.type === 'usage') continue
    check(chunk.index === blocks.length)
    if (chunk.type === 'block-start') {
      const type = chunk.blockType
      check(!open && (type === 'text' || type === 'reasoning' || type === 'tool-call'))
      open = { type, parts: [] }
      continue
    }
    check(open)
    if (chunk.type === 'block-end') {
      const content = open.parts.join('')
      check(open.parts.length)
      if (open.type === 'tool-call') {
        check(open.name && open.id)
        check(isDeepStrictEqual(chunk.block, {
          type: open.type, id: open.id, name: open.name, arguments: content,
        }))
        hasCalls = true
      } else {
        check(isDeepStrictEqual(chunk.block, { type: open.type, text: content }))
      }
      blocks.push(chunk.block)
      open = undefined
    } else if (open.type === 'tool-call') {
      check(chunk.type === 'tool-call-delta' && typeof chunk.argumentsDelta === 'string')
      check(typeof chunk.id === 'string' && (open.id === undefined || open.id === chunk.id))
      open.id = chunk.id
      if (chunk.name !== undefined) {
        check(typeof chunk.name === 'string' && (open.name === undefined || open.name === chunk.name))
        open.name = chunk.name
      }
      open.parts.push(chunk.argumentsDelta)
    } else {
      check(chunk.type === open.type + '-delta' && typeof chunk.text === 'string')
      open.parts.push(chunk.text)
    }
  }
  check(finished)
  return blocks
}

/** Bind the policy to the actual recipient and live grant, outside the payload. */
export function createCustodyGuard(policy: CustodyPolicy) {
  function current(channel: CustodyChannel) {
    try { return policy.current(channel) === true } catch { return false }
  }

  function begin(channel: CustodyChannel, signal?: AbortSignal) {
    check(!signal?.aborted && current(channel))
    check(Number.isSafeInteger(policy.maxBytes) && policy.maxBytes > 0)
    return { remaining: policy.maxBytes }
  }

  async function publish<T>(channel: CustodyChannel, value: T, sink: Sink<T>, signal?: AbortSignal): Promise<CustodyVerdict> {
    inspectClaims(value, channel, policy)
    check(!signal?.aborted && current(channel))
    await sink(value)
    return 'accepted'
  }

  return {
    current,
    /** Submit the entire wire value. A provider sink must invoke next() only inside this callback. */
    async send<T>(channel: Exclude<CustodyChannel, 'stream'>, value: T, sink: Sink<T>, signal?: AbortSignal): Promise<CustodyVerdict> {
      try {
        const data = snapshot(value, begin(channel, signal))
        return await publish(channel, data, sink, signal)
      } catch (error) {
        if (error instanceof CustodyRejection) return denied
        throw error
      }
    },
    async stream<T>(source: AsyncIterable<T>, sink: Sink<readonly T[]>, signal?: AbortSignal): Promise<CustodyVerdict> {
      try {
        const budget = begin('stream', signal)
        const chunks: T[] = []
        for await (const chunk of source) {
          check(!signal?.aborted)
          chunks.push(snapshot(chunk, budget))
        }
        // DSH normalizes adapter throws to a standalone finish. Keep the
        // host's retry path only for checked failures without a partial reply.
        const only = chunks.length === 1 ? chunks[0] : undefined
        if (record(only) && only.type === 'finish' && record(only.reason)
          && (only.reason.kind === 'error' || only.reason.kind === 'aborted')) {
          const failure = only.reason.failure
          check(Object.keys(only).length === 2 && Object.keys(only.reason).length === 2)
          check(record(failure) && typeof failure.code === 'string' && typeof failure.message === 'string')
          check(Object.keys(failure).every(key =>
            ['code', 'message', 'status', 'providerRetryAfterMs', 'requestId', 'offloadImages'].includes(key)))
          for (const channel of ['diagnostic', 'error'] as const) {
            inspectClaims(only, channel, policy)
            check(current(channel))
          }
          return await publish('stream', chunks, sink, signal)
        }
        const blocks = finalBlocks(chunks)
        const visibleText = blocks.flatMap(block =>
          record(block) && block.type === 'text' && typeof block.text === 'string' ? [block.text] : [])
        inspectClaims(blocks, 'stream', policy, visibleText)
        return await publish('stream', chunks, sink, signal)
      } catch (error) {
        if (error instanceof CustodyRejection) return denied
        if (thrownErrorContainsUnownedClaims(error, 'stream', policy)) return denied
        throw error
      }
    },
  }
}

/** Predicate for registerExclusion. Only known non-Mesh sessions may contribute. */
export function meshLogExclusion(isMesh: (sessionId: string) => boolean | undefined) {
  return (request: { sessionId: string }): boolean => {
    try {
      return isMesh(request.sessionId) !== false
    } catch {
      return true
    }
  }
}
