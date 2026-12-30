/**
 * Pure trace accounting for model-visible context and simple routing probes.
 *
 * Byte counts use UTF-8 encoding. This module intentionally does not invoke or
 * emulate a model tokenizer.
 */

export type TraceKind =
  | 'schema'
  | 'prompt'
  | 'message'
  | 'pointer'
  | 'read'
  | 'call'
  | 'send'
  | 'wait'
  | 'firstByte'
  | 'host'
  | 'local'

export interface TraceEvent {
  readonly seq: number
  readonly actor: string
  readonly op: string
  readonly kind: TraceKind
  readonly text?: string
  readonly ref?: string
  readonly granted?: boolean
  readonly copy?: boolean
  readonly to?: string
  readonly ms?: number
  readonly meta?: string
}

export interface TraceRoute {
  readonly d: number
  readonly direct: boolean
}

export interface Trace {
  readonly run: string
  readonly count: number
  readonly events: readonly TraceEvent[]
  readonly route?: TraceRoute
}

export interface ContextMetrics {
  contextBytes: number
  schemaBytes: number
  promptBytes: number
  messageBytes: number
  pointerBytes: number
  readBytes: number
  reads: number
  repeatReads: number
  repeatReadBytes: number
  copies: number
  copyBytes: number
  hops: number
  toolCalls: number
  waits: number
  waitMs: number
  firstBytes: number
  firstByteMs: number | null
}

export interface ContextMeterReport {
  readonly run: string
  readonly accounting: {
    readonly encoding: 'utf-8'
    readonly tokenizer: 'none'
  }
  readonly total: ContextMetrics
  readonly byActor: Record<string, ContextMetrics>
  readonly byOp: Record<string, ContextMetrics>
  readonly byActorOp: Record<string, Record<string, ContextMetrics>>
  readonly readSeqs: readonly number[]
  readonly firstArrival: number | null
}

const TRACE_KINDS: ReadonlySet<string> = new Set([
  'schema', 'prompt', 'message', 'pointer', 'read', 'call', 'send',
  'wait', 'firstByte', 'host', 'local',
])

const objectHas = (value: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, key)

function invalidTrace(): never {
  throw new Error('invalid trace')
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function safeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value)
}

function finiteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function isTraceKind(value: unknown): value is TraceKind {
  return typeof value === 'string' && TRACE_KINDS.has(value)
}

function assertExactKeys(record: Record<string, unknown>, allowed: readonly string[]): void {
  const keys = new Set(allowed)
  for (const key of Object.keys(record)) {
    if (!keys.has(key)) invalidTrace()
  }
}

function requiredText(record: Record<string, unknown>): string {
  if (typeof record.text !== 'string') invalidTrace()
  return record.text
}

function parseEvent(value: unknown): TraceEvent {
  const record = asRecord(value)
  if (!record || !safeInteger(record.seq) || record.seq < 1 ||
      !nonEmptyString(record.actor) || !nonEmptyString(record.op) || !isTraceKind(record.kind)) {
    return invalidTrace()
  }

  const base = { seq: record.seq, actor: record.actor, op: record.op, kind: record.kind } as const
  switch (record.kind) {
    case 'schema':
    case 'prompt':
    case 'pointer':
      assertExactKeys(record, ['seq', 'actor', 'op', 'kind', 'text'])
      return { ...base, text: requiredText(record) }
    case 'message':
      assertExactKeys(record, ['seq', 'actor', 'op', 'kind', 'text', 'copy'])
      if (typeof record.copy !== 'boolean') invalidTrace()
      return { ...base, text: requiredText(record), copy: record.copy }
    case 'read':
      assertExactKeys(record, ['seq', 'actor', 'op', 'kind', 'ref', 'granted', 'text'])
      if (!nonEmptyString(record.ref) || typeof record.granted !== 'boolean') invalidTrace()
      if (record.granted) return { ...base, ref: record.ref, granted: true, text: requiredText(record) }
      if (objectHas(record, 'text')) invalidTrace()
      return { ...base, ref: record.ref, granted: false }
    case 'call':
      assertExactKeys(record, ['seq', 'actor', 'op', 'kind'])
      return base
    case 'send':
      assertExactKeys(record, ['seq', 'actor', 'op', 'kind', 'to'])
      if (!nonEmptyString(record.to)) invalidTrace()
      return { ...base, to: record.to }
    case 'wait':
      assertExactKeys(record, ['seq', 'actor', 'op', 'kind', 'ms'])
      if (!finiteNonNegative(record.ms)) invalidTrace()
      return { ...base, ms: record.ms }
    case 'firstByte':
      assertExactKeys(record, ['seq', 'actor', 'op', 'kind', 'ms'])
      if (!finiteNonNegative(record.ms)) invalidTrace()
      return { ...base, ms: record.ms }
    case 'host':
    case 'local':
      assertExactKeys(record, ['seq', 'actor', 'op', 'kind', 'meta'])
      if (typeof record.meta !== 'string') invalidTrace()
      return { ...base, meta: record.meta }
  }
}

function eventFingerprint(event: TraceEvent): string {
  return JSON.stringify([
    event.seq, event.actor, event.op, event.kind, event.text ?? null,
    event.ref ?? null, event.granted ?? null, event.copy ?? null,
    event.to ?? null, event.ms ?? null, event.meta ?? null,
  ])
}

function parseRoute(value: unknown): TraceRoute {
  const record = asRecord(value)
  if (!record) invalidTrace()
  assertExactKeys(record, ['d', 'direct'])
  if (!safeInteger(record.d) || record.d < 1 || typeof record.direct !== 'boolean') invalidTrace()
  return { d: record.d, direct: record.direct }
}

function parseTrace(input: unknown): { trace: Trace; events: readonly TraceEvent[] } {
  const record = asRecord(input)
  if (!record) invalidTrace()
  assertExactKeys(record, ['run', 'count', 'events', 'route'])
  if (!nonEmptyString(record.run) || !safeInteger(record.count) || record.count < 0 ||
      !Array.isArray(record.events)) invalidTrace()

  const bySeq = new Map<number, TraceEvent>()
  for (const raw of record.events) {
    const event = parseEvent(raw)
    const previous = bySeq.get(event.seq)
    if (previous !== undefined && eventFingerprint(previous) !== eventFingerprint(event)) invalidTrace()
    bySeq.set(event.seq, event)
  }
  if (bySeq.size !== record.count) invalidTrace()
  const events: TraceEvent[] = []
  for (let seq = 1; seq <= record.count; seq++) {
    const event = bySeq.get(seq)
    if (event === undefined) invalidTrace()
    events.push(event)
  }

  const route = record.route === undefined ? undefined : parseRoute(record.route)
  if (route !== undefined) {
    for (const event of events) {
      if (event.kind !== 'send' && event.kind !== 'call') invalidTrace()
    }
  }
  return {
    trace: route === undefined
      ? { run: record.run, count: record.count, events }
      : { run: record.run, count: record.count, events, route },
    events,
  }
}

function zeroMetrics(): ContextMetrics {
  return {
    contextBytes: 0,
    schemaBytes: 0,
    promptBytes: 0,
    messageBytes: 0,
    pointerBytes: 0,
    readBytes: 0,
    reads: 0,
    repeatReads: 0,
    repeatReadBytes: 0,
    copies: 0,
    copyBytes: 0,
    hops: 0,
    toolCalls: 0,
    waits: 0,
    waitMs: 0,
    firstBytes: 0,
    firstByteMs: null,
  }
}

const utf8Bytes = (value: string): number => new TextEncoder().encode(value).byteLength

function updateFirstByte(metrics: ContextMetrics, ms: number): void {
  metrics.firstBytes++
  metrics.firstByteMs = metrics.firstByteMs === null ? ms : Math.min(metrics.firstByteMs, ms)
}

function addWaitMs(metrics: ContextMetrics, ms: number): void {
  const waitMs = metrics.waitMs + ms
  if (!Number.isFinite(waitMs)) invalidTrace()
  metrics.waitMs = waitMs
}

function updateMetrics(metrics: ContextMetrics, event: TraceEvent, repeatedRead: boolean): void {
  switch (event.kind) {
    case 'schema': {
      const bytes = utf8Bytes(event.text!)
      metrics.schemaBytes += bytes
      metrics.contextBytes += bytes
      break
    }
    case 'prompt': {
      const bytes = utf8Bytes(event.text!)
      metrics.promptBytes += bytes
      metrics.contextBytes += bytes
      break
    }
    case 'message': {
      const bytes = utf8Bytes(event.text!)
      metrics.messageBytes += bytes
      metrics.contextBytes += bytes
      if (event.copy) {
        metrics.copies++
        metrics.copyBytes += bytes
      }
      break
    }
    case 'pointer': {
      const bytes = utf8Bytes(event.text!)
      metrics.pointerBytes += bytes
      metrics.contextBytes += bytes
      break
    }
    case 'read': {
      if (!event.granted) break
      const bytes = utf8Bytes(event.text!)
      metrics.reads++
      metrics.readBytes += bytes
      metrics.contextBytes += bytes
      if (repeatedRead) {
        metrics.repeatReads++
        metrics.repeatReadBytes += bytes
      }
      break
    }
    case 'call':
      metrics.toolCalls++
      break
    case 'send':
      metrics.hops++
      break
    case 'wait':
      metrics.waits++
      addWaitMs(metrics, event.ms!)
      break
    case 'firstByte':
      updateFirstByte(metrics, event.ms!)
      break
    case 'host':
    case 'local':
      break
  }
}

type MetricMap = Record<string, ContextMetrics>

function metricFor(map: MetricMap, key: string): ContextMetrics {
  if (Object.prototype.hasOwnProperty.call(map, key)) return map[key]
  const metrics = zeroMetrics()
  Object.defineProperty(map, key, { value: metrics, enumerable: true, writable: true, configurable: true })
  return metrics
}

function metricForPair(map: Record<string, MetricMap>, actor: string, op: string): ContextMetrics {
  let operations: MetricMap
  if (Object.prototype.hasOwnProperty.call(map, actor)) operations = map[actor]
  else {
    operations = {}
    Object.defineProperty(map, actor, { value: operations, enumerable: true, writable: true, configurable: true })
  }
  return metricFor(operations, op)
}

function nodeId(value: string): number | null {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function isLineEdge(from: string, to: string): boolean {
  const left = nodeId(from), right = nodeId(to)
  return left !== null && right !== null && Math.abs(left - right) === 1
}

function firstArrival(route: TraceRoute | undefined, events: readonly TraceEvent[]): number | null {
  if (route === undefined) return null
  const destination = String(route.d)
  const informed = new Set(['0'])
  let hops = 0
  for (const event of events) {
    if (event.kind === 'send') hops++
    const sender = event.actor
    if (event.kind !== 'send') continue
    const recipient = event.to!
    if (!informed.has(sender)) continue
    const allowed = isLineEdge(sender, recipient) ||
      (route.direct && sender === '0' && recipient === destination)
    if (!allowed) continue
    informed.add(recipient)
    if (recipient === destination) return hops
  }
  return null
}

/**
 * Measure one closed trace. Duplicate captures of an identical sequence are
 * collapsed. A new sequence remains a new exposure and is charged again.
 */
export function meterContext(input: unknown): ContextMeterReport {
  const { trace, events } = parseTrace(input)
  const total = zeroMetrics()
  const byActor: MetricMap = {}
  const byOp: MetricMap = {}
  const byActorOp: Record<string, MetricMap> = {}
  const readSeqs: number[] = []
  const seenReadRefs = new Map<string, Set<string>>()

  for (const event of events) {
    const buckets = [
      total,
      metricFor(byActor, event.actor),
      metricFor(byOp, event.op),
      metricForPair(byActorOp, event.actor, event.op),
    ]
    const readerRefs = event.kind === 'read' && event.granted === true
      ? seenReadRefs.get(event.actor)
      : undefined
    const repeatedRead = event.kind === 'read' && event.granted === true &&
      readerRefs?.has(event.ref!) === true
    if (event.kind === 'read' && event.granted === true) {
      readSeqs.push(event.seq)
      if (readerRefs === undefined) seenReadRefs.set(event.actor, new Set([event.ref!]))
      else readerRefs.add(event.ref!)
    }
    for (const bucket of buckets) updateMetrics(bucket, event, repeatedRead)
  }

  return {
    run: trace.run,
    accounting: { encoding: 'utf-8', tokenizer: 'none' },
    total,
    byActor,
    byOp,
    byActorOp,
    readSeqs,
    firstArrival: firstArrival(trace.route, events),
  }
}

export const measureTrace = meterContext
