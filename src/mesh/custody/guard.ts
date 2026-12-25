import { isDeepStrictEqual, types } from 'node:util'

type Channel = 'provider' | 'history' | 'stream' | 'error' | 'diagnostic'
type Verdict = 'accepted' | 'evidence-not-owned'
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
  current(channel: Channel): boolean
  owns(claim: Claim, channel: Channel): boolean
}

const denied = 'evidence-not-owned'

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error(denied)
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
function inspectClaims(value: unknown, channel: Channel, policy: CustodyPolicy) {
  const fields: string[] = []
  const text: string[] = []
  function scan(s: string) {
    const decoded = s.replace(/\\u([\da-f]{4})/giu, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    for (const match of decoded.matchAll(/\[source:([^\s@[\]]+)@([^\s@[\]]+)\]/gu)) {
      check(policy.owns({ id: match[1], version: match[2] }, channel) === true)
    }
  }
  function visit(item: unknown, key: string, depth: number) {
    check(depth <= 64)
    if (typeof item === 'string') {
      // Protocol tags separate fields on the wire but are not inserted into rendered text.
      if (!['type', 'role', 'blockType'].includes(key)) fields.push(item)
      if (['text', 'message', 'diagnostic', 'reasoning'].includes(key)) text.push(item)
      scan(item)
      if (key === 'arguments') {
        const decoded: unknown = JSON.parse(item)
        check(record(decoded))
        visit(decoded, '', depth + 1)
      } else if (/^\s*[\[{]/u.test(item)) {
        // Content blocks may contain a serialized message or an ordinary string.
        let decoded: unknown
        try { decoded = JSON.parse(item) } catch { return }
        visit(decoded, '', depth + 1)
      }
    } else if (Array.isArray(item)) {
      for (const child of item) visit(child, key, depth + 1)
    } else if (record(item)) {
      for (const [name, child] of Object.entries(item)) {
        scan(name)
        if (name === 'refs') {
          check(Array.isArray(child))
          for (const ref of child) check(policy.owns(reference(ref), channel) === true)
        }
        visit(child, name, depth + 1)
      }
    }
  }
  visit(value, '', 0)
  scan(fields.join(''))
  scan(text.join(''))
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
  function begin(channel: Channel, signal?: AbortSignal) {
    check(!signal?.aborted && policy.current(channel) === true)
    check(Number.isSafeInteger(policy.maxBytes) && policy.maxBytes > 0)
    return { remaining: policy.maxBytes }
  }

  async function publish<T>(channel: Channel, value: T, sink: Sink<T>, signal?: AbortSignal): Promise<Verdict> {
    inspectClaims(value, channel, policy)
    check(!signal?.aborted && policy.current(channel) === true)
    await sink(value)
    return 'accepted'
  }

  return {
    /** Submit the entire wire value. A provider sink must invoke next() only inside this callback. */
    async send<T>(channel: Exclude<Channel, 'stream'>, value: T, sink: Sink<T>, signal?: AbortSignal): Promise<Verdict> {
      try {
        const data = snapshot(value, begin(channel, signal))
        return await publish(channel, data, sink, signal)
      } catch {
        return denied
      }
    },
    async stream<T>(source: AsyncIterable<T>, sink: Sink<readonly T[]>, signal?: AbortSignal): Promise<Verdict> {
      try {
        const budget = begin('stream', signal)
        const chunks: T[] = []
        for await (const chunk of source) {
          check(!signal?.aborted)
          chunks.push(snapshot(chunk, budget))
        }
        inspectClaims(finalBlocks(chunks), 'stream', policy)
        return await publish('stream', chunks, sink, signal)
      } catch {
        return denied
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
