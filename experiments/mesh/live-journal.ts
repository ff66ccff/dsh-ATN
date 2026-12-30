import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, fsyncSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'

const count = z.int().nonnegative()
const index = count
const key = z.string().regex(/^[a-f0-9]{64}$/)
export const quoteSchema = z.object({
  maxInputTokens: count,
  maxOutputTokens: z.int().positive(),
  maxCostMicroUsd: count,
})
export const tokenBoundsSchema = quoteSchema.omit({ maxCostMicroUsd: true })
export const replySchema = z.object({
  status: z.enum(['ok', 'retryable', 'failed']),
  text: z.unknown(),
  usage: z.object({ inputTokens: count, outputTokens: count }),
  costMicroUsd: count.catch(-1),
})
export const kindSchema = z.enum(['main', 'title', 'auxiliary'])
// Optional in v1 so old Astra frames replay byte-for-byte.
const breakdown = {
  cacheReadTokens: count.optional(), cacheWriteTokens: count.optional(), reasoningTokens: count.optional(),
}
const eventSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('start'), index }),
  z.strictObject({ type: z.literal('meter'), index, metric: z.enum(['spawns', 'readBytes']), amount: count }),
  z.strictObject({
    type: z.literal('reserve'), index, key, kind: kindSchema, attempt: z.int().min(1).max(2),
    ...tokenBoundsSchema.shape, maxCostMicroUsd: count.nullable(),
  }),
  z.strictObject({ type: z.literal('release'), index, key }),
  z.strictObject({ type: z.literal('unpriced'), index, key,
    inputTokens: count, outputTokens: count, ...breakdown }),
  z.strictObject({
    type: z.literal('settle'), index, key, status: z.enum(['ok', 'retryable', 'failed']),
    inputTokens: count, outputTokens: count, ...breakdown, costMicroUsd: count.nullable(),
  }),
  z.strictObject({
    type: z.literal('finish'), index, elapsedMs: count,
    outcome: z.enum(['success', 'failure', 'missing', 'over-budget', 'timeout']),
  }),
  z.strictObject({
    type: z.literal('stop'),
    reason: z.enum(['hard-stop', 'unknown-price', 'unknown-usage', 'bound-exceeded']),
  }),
])
export type LiveEvent = z.infer<typeof eventSchema>

// A local SQLite exclusive transaction is only a writer lock. The OS releases it
// on process death. All state is in the append-only JSONL, including reservations.
export function openJournal(path: string, mode: 'create' | 'resume', header: object, replay: (e: LiveEvent) => void) {
  let lock: DatabaseSync | undefined
  let fd: number | undefined
  function close() {
    try {
      if (fd !== undefined) closeSync(fd)
    } finally {
      lock?.close()
    }
  }

  try {
    const create = mode === 'create'
    const flags = constants.O_RDWR | constants.O_APPEND | (create ? constants.O_CREAT | constants.O_EXCL : 0)
    const file = fd = openSync(path, flags, 0o600)
    if (fstatSync(file).nlink !== 1) throw new Error()
    lock = new DatabaseSync(realpathSync(path) + '.lock')
    lock.exec('BEGIN EXCLUSIVE')

    let previous = ''
    function frame(data: unknown) {
      const checksum = createHash('sha256').update(previous).update(JSON.stringify(data)).digest('hex')
      previous = checksum
      return JSON.stringify({ data, checksum })
    }
    function append(data: object) {
      writeFileSync(file, frame(data) + '\n')
      fsyncSync(file)
    }
    if (create) {
      append(header)
      if (process.platform !== 'win32') {
        const dir = openSync(dirname(path), 'r')
        try { fsyncSync(dir) } finally { closeSync(dir) }
      }
    } else {
      const bytes = readFileSync(file)
      if (bytes.at(-1) !== 10) throw new Error()
      const lines = new TextDecoder('utf-8', { fatal: true }).decode(bytes).slice(0, -1).split('\n')
      if (lines[0] !== frame(header)) throw new Error()
      for (const line of lines.slice(1)) {
        const event = eventSchema.parse(JSON.parse(line).data)
        if (line !== frame(event)) throw new Error()
        replay(event)
      }
      fsyncSync(file)
    }
    return {
      append(event: LiveEvent) { append(eventSchema.parse(event)) },
      close,
    }
  } catch {
    try { close() } catch { /* keep the diagnostic free of paths and raw input */ }
    throw new Error('journal-unavailable')
  }
}
