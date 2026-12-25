/**
 * Append-only VAF journal with canonical SHA-256 chaining, idempotent command
 * submission, stable copy-on-write views, deterministic replay, and outbox
 * records derived exclusively from committed events.
 *
 * @module dsh-atn/vaf/journal
 */

import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
  fsyncSync,
} from 'node:fs'
import { dirname, resolve } from 'node:path'
import {
  commandSchema,
  eventId,
  VafError,
  type ArtifactHash,
  type CommandId,
  type PrincipalId,
  type VafCommand,
  type VafEvent,
  type VafSnapshot,
} from './protocol.ts'
import {
  applyEvent,
  canonicalJson,
  cloneSnapshot,
  deriveOutbox,
  hashEvent,
  replayEvents,
  serializeEvent,
  type OutboxEntry,
} from './projection.ts'

export { canonicalJson, deriveOutbox, hashEvent, serializeEvent } from './projection.ts'
export type { OutboxEntry } from './projection.ts'

/** The durable journal port defined by the ATN v2 specification. */
export interface JournalPort {
  append(command: VafCommand, actor: PrincipalId): Promise<VafEvent>
  appendBatch(commands: readonly VafCommand[], actors: readonly PrincipalId[]): Promise<readonly VafEvent[]>
  view(): VafSnapshot
  eventsSince(cursor: number): readonly VafEvent[]
  replay(events: readonly VafEvent[]): VafSnapshot
  flush(): Promise<void>
}

/** Journal conveniences used by recovery, idempotent retries, and consumers. */
export interface Journal extends JournalPort {
  lookup(commandId: CommandId): VafEvent | undefined
  snapshot(): VafSnapshot
  events(): readonly VafEvent[]
  outbox(): readonly OutboxEntry[]
  outboxSince(cursor: number): readonly OutboxEntry[]
}

type IndexedCommand = {
  readonly event: VafEvent
  readonly actor: PrincipalId
  readonly payload: string
}

function invalidRequest(message: string): never {
  throw new VafError('invalid-request', message)
}

function corrupt(message: string): never {
  throw new VafError('journal-corrupt', message)
}

function missingDirectories(path: string): string[] {
  const missing: string[] = []
  let current = path
  while (!existsSync(current)) {
    missing.push(current)
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return missing
}

function readJournalEvents(filePath: string): readonly VafEvent[] {
  if (!existsSync(filePath)) return []
  const text = readFileSync(filePath, 'utf8')
  if (text === '') return []
  if (!text.endsWith('\n')) corrupt('Unterminated journal record')
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  if (lines.length === 0 || lines.some((line) => line === '')) corrupt('Blank line in journal')
  const events: VafEvent[] = lines.map((line, index) => {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      corrupt(`Invalid JSON in journal at line ${index + 1}`)
    }
    return parsed as VafEvent
  })
  return replayEvents(events).events
}

/** In-memory authoritative journal; subclasses may add durable commit hooks. */
export class InMemoryJournal implements Journal {
  private eventLog: VafEvent[]
  private state: VafSnapshot
  private commandIndex: Map<string, IndexedCommand>
  private exclusiveTail: Promise<void> = Promise.resolve()

  constructor(seed: readonly VafEvent[] = []) {
    const replayed = replayEvents(seed)
    this.eventLog = [...replayed.events]
    this.state = replayed.snapshot
    this.commandIndex = new Map(this.eventLog.map((event) => [event.commandId, {
      event,
      actor: event.actor,
      payload: canonicalJson(event.payload),
    }]))
  }

  /** Atomically replace derived state after durable recovery. */
  protected replaceEvents(events: readonly VafEvent[]): void {
    const replayed = replayEvents(events)
    this.eventLog = [...replayed.events]
    this.state = replayed.snapshot
    this.commandIndex = new Map(this.eventLog.map((event) => [event.commandId, {
      event,
      actor: event.actor,
      payload: canonicalJson(event.payload),
    }]))
  }

  /** Detect external file changes before deriving the next event. */
  protected beforeAppend(): void {
    // In-memory journals have no external durable state.
  }

  /** Commit hook runs after all validation/projection and before visible state changes. */
  protected persistEvent(event: VafEvent, line: string): void {
    this.persistEvents([event], [line])
  }

  /** Durable batch hook; subclasses write all lines in one commit/fsync. */
  protected persistEvents(_events: readonly VafEvent[], _lines: readonly string[]): void {
    // In-memory journals have no durable side effect.
  }

  async append(command: VafCommand, actor: PrincipalId): Promise<VafEvent> {
    return this.enqueue(async () => {
      const [event] = await this.appendBatchExclusive([command], [actor])
      return event!
    })
  }

  appendBatch(commands: readonly VafCommand[], actors: readonly PrincipalId[]): Promise<readonly VafEvent[]> {
    return this.enqueue(() => this.appendBatchExclusive(commands, actors))
  }

  private async appendBatchExclusive(
    commands: readonly VafCommand[],
    actors: readonly PrincipalId[],
  ): Promise<readonly VafEvent[]> {
    if (!Array.isArray(commands) || !Array.isArray(actors) || commands.length !== actors.length) {
      invalidRequest('Batch commands and actors must have the same length')
    }
    if (commands.length === 0) return []
    this.beforeAppend()
    const commandIndex = new Map(this.commandIndex)
    let nextState = this.state
    const newEvents: VafEvent[] = []
    const newLines: string[] = []
    const results: VafEvent[] = []

    for (let index = 0; index < commands.length; index += 1) {
      const parsed = commandSchema.safeParse(commands[index])
      const candidate = actors[index]
      if (!parsed.success || typeof candidate !== 'string') invalidRequest('Invalid VAF command')
      const actor = candidate as PrincipalId
      const payload = parsed.data
      let payloadKey: string
      try {
        payloadKey = canonicalJson(payload)
      } catch {
        invalidRequest('VAF command is not canonical JSON')
      }

      const existing = commandIndex.get(payload.id)
      if (existing !== undefined) {
        if (existing.actor !== actor || existing.payload !== payloadKey) {
          throw new VafError('idempotency-conflict', 'CommandId was already used with different content')
        }
        results.push(structuredClone(existing.event))
        continue
      }

      const unsigned = {
        id: eventId(`event-${this.eventLog.length + newEvents.length + 1}`),
        commandId: payload.id,
        type: payload.type,
        at: payload.at,
        actor,
        actorEpoch: Object.hasOwn(nextState.principals, actor) ? nextState.principals[actor]!.epoch : 0,
        payload,
        previousHash: nextState.lastHash,
      }
      const event: VafEvent = { ...unsigned, hash: hashEvent(unsigned) }
      nextState = applyEvent(nextState, event)
      const line = serializeEvent(event)
      commandIndex.set(payload.id, { event, actor, payload: payloadKey })
      newEvents.push(event)
      newLines.push(line)
      results.push(event)
    }

    // Projection is pure until every command succeeds. Publish the event log,
    // view, and idempotency index only after the whole durable batch succeeds.
    if (newEvents.length > 0) {
      if (newEvents.length === 1) this.persistEvent(newEvents[0]!, newLines[0]!)
      else this.persistEvents(newEvents, newLines)
      for (const event of newEvents) this.eventLog.push(event)
      this.state = nextState
      this.commandIndex = commandIndex
    }
    return results.map(event => structuredClone(event))
  }

  lookup(commandId: CommandId): VafEvent | undefined {
    const entry = this.commandIndex.get(commandId)
    return entry === undefined ? undefined : structuredClone(entry.event)
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.exclusiveTail.then(operation, operation)
    this.exclusiveTail = run.then(() => undefined, () => undefined)
    return run
  }

  snapshot(): VafSnapshot {
    return cloneSnapshot(this.state)
  }

  /** Return the current stable view without copying it. */
  view(): VafSnapshot {
    return this.state
  }

  replay(events: readonly VafEvent[]): VafSnapshot {
    return replayEvents(events).snapshot
  }

  events(): readonly VafEvent[] {
    return structuredClone(this.eventLog)
  }

  eventsSince(cursor: number): readonly VafEvent[] {
    if (!Number.isInteger(cursor) || cursor < 0) invalidRequest('Invalid event cursor')
    return structuredClone(this.eventLog.slice(cursor))
  }

  outbox(): readonly OutboxEntry[] {
    return this.outboxSince(0)
  }

  outboxSince(cursor: number): readonly OutboxEntry[] {
    return deriveOutbox(this.eventLog, cursor)
  }

  /** Drain queued appends; durable subclasses fsync within their commit hook. */
  async flush(): Promise<void> {
    await this.enqueue(async () => {})
  }
}

/**
 * Single-process JSONL + fsync journal that validates and recovers its complete
 * hash chain. Per-path mutexes and content fingerprints coordinate handles in
 * this process; cross-process writers are outside the Phase 1 contract.
 */
export class FileJournal extends InMemoryJournal {
  private static readonly fileTails = new Map<string, Promise<void>>()

  protected readonly filePath: string
  private readonly lockKey: string
  private persistedFingerprint: string | null
  private pendingEvents: readonly VafEvent[] | undefined
  private recoveryPending = false

  constructor(filePath: string) {
    super(readJournalEvents(filePath))
    this.filePath = filePath
    this.lockKey = resolve(filePath)
    this.persistedFingerprint = this.fingerprint()
  }

  override append(command: VafCommand, actor: PrincipalId): Promise<VafEvent> {
    return this.withFileLock(() => this.trackCommitOutcome(() => super.append(command, actor)))
  }

  override appendBatch(commands: readonly VafCommand[], actors: readonly PrincipalId[]): Promise<readonly VafEvent[]> {
    return this.withFileLock(() => this.trackCommitOutcome(() => super.appendBatch(commands, actors)))
  }

  override async flush(): Promise<void> {
    await this.withFileLock(async () => super.flush())
  }

  protected override beforeAppend(): void {
    if (this.recoveryPending) this.recoverPendingCommit()
    if (this.fingerprint() !== this.persistedFingerprint) corrupt('Journal changed on disk')
  }

  private async trackCommitOutcome<T>(operation: () => Promise<T>): Promise<T> {
    const fingerprintBefore = this.fingerprint()
    try {
      const result = await operation()
      this.pendingEvents = undefined
      return result
    } catch (error) {
      const diskChanged = this.fingerprint() !== fingerprintBefore
      const committedUnknown = error instanceof VafError && error.code === 'committed-unknown'
      if (diskChanged || (committedUnknown && this.pendingEvents !== undefined)) this.recoveryPending = true
      else this.pendingEvents = undefined
      throw error
    }
  }

  private recoverPendingCommit(): void {
    const durable = readJournalEvents(this.filePath)
    const current = this.events()
    const pending = this.pendingEvents
    const expected = pending === undefined ? undefined : [...current, ...pending]
    const exactExtension = expected !== undefined
      && durable.length === expected.length
      && expected.every((event, index) => canonicalJson(event) === canonicalJson(durable[index]!))
    if (!exactExtension) corrupt('Journal recovery is not an exact extension of committed events')
    this.replaceEvents(durable)
    this.persistedFingerprint = this.fingerprint()
    this.pendingEvents = undefined
    this.recoveryPending = false
  }

  protected override persistEvents(events: readonly VafEvent[], lines: readonly string[]): void {
    this.pendingEvents = [...events]
    const parent = dirname(this.filePath)
    const existed = existsSync(this.filePath)
    const originalSize = existed ? statSync(this.filePath).size : 0
    const createdDirectories = missingDirectories(parent)
    const highestCreated = createdDirectories.at(-1)
    const directoriesToSync = highestCreated === undefined
      ? [parent]
      : [...createdDirectories, dirname(highestCreated)]
    mkdirSync(parent, { recursive: true })
    try {
      this.writeAndSync(lines.join('\n'))
      if (!existed) {
        for (const directory of directoriesToSync) this.syncDirectory(directory)
      }
      this.persistedFingerprint = this.fingerprint()
    } catch (error) {
      try {
        if (existed) {
          truncateSync(this.filePath, originalSize)
          this.syncFile(this.filePath)
          this.syncDirectory(parent)
        } else if (existsSync(this.filePath)) {
          rmSync(this.filePath, { force: true })
          for (const directory of directoriesToSync) this.syncDirectory(directory)
        }
        this.persistedFingerprint = this.fingerprint()
      } catch (rollbackError) {
        throw new VafError('committed-unknown', 'Journal commit could not be rolled back', {
          cause: String(rollbackError),
        })
      }
      throw error
    }
  }

  /** Narrow durable I/O seam used by commit-failure tests and adapters. */
  protected writeAndSync(line: string): void {
    const descriptor = openSync(this.filePath, 'a')
    try {
      writeFileSync(descriptor, `${line}\n`, 'utf8')
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
  }

  private withFileLock<T>(operation: () => Promise<T>): Promise<T> {
    const previous = FileJournal.fileTails.get(this.lockKey) ?? Promise.resolve()
    const run = previous.then(operation, operation)
    const tail = run.then(() => undefined, () => undefined)
    FileJournal.fileTails.set(this.lockKey, tail)
    void tail.then(() => {
      if (FileJournal.fileTails.get(this.lockKey) === tail) FileJournal.fileTails.delete(this.lockKey)
    })
    return run
  }

  private fingerprint(): string | null {
    if (!existsSync(this.filePath)) return null
    return createHash('sha256').update(readFileSync(this.filePath)).digest('hex')
  }

  private syncFile(path: string): void {
    const descriptor = openSync(path, 'r+')
    try {
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
  }

  private syncDirectory(path: string): void {
    // Node cannot portably open directories on Windows; file fsync remains the
    // durable commit point there, while POSIX also flushes each directory entry.
    if (process.platform === 'win32') return
    const descriptor = openSync(path, 'r')
    try {
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
  }
}

/** Create an in-memory journal, or a recovering JSONL journal when a path is supplied. */
export function createJournal(filePath?: string): Journal {
  return filePath === undefined ? new InMemoryJournal() : new FileJournal(filePath)
}

