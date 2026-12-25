/** Append-only local receipt store. One trusted process owns the file and its directory. */
import { createHash } from 'node:crypto'
import { open, type FileHandle } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import {
  copyReceiptEvent, copyReceiptOperation, copyReceiptPayload, ReceiptJournal,
  type Operation, type Receipt, type ReceiptEvent,
} from './receipts.ts'

type Policy = (operation: Operation) => boolean
type Scope = Parameters<ReceiptJournal['query']>[0]
type Status = 'ready' | 'partial-tail' | 'write-unknown' | 'closed'

/** Test faults only. Hooks run inside the writer queue and must not await it. */
export interface WalIO {
  write(file: FileHandle, bytes: Buffer, position: number): Promise<number>
  sync(file: FileHandle): Promise<void>
}

const startingPaths = new Set<string>()
const writers = new Set<string>()

async function release(file: FileHandle, lease?: string) {
  try {
    await file.close()
  } finally {
    if (lease && file.fd === -1) writers.delete(lease)
  }
}

// Each LF-terminated frame stores only new entries, but its checksum covers the
// entire history through this frame. Rebuild the core's v1 snapshot in one pass.
async function recover(bytes: Buffer, allow: Policy) {
  try {
    const last = bytes.lastIndexOf(10)
    if (last < 0) throw new Error()
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, last))
    const entries: unknown[] = []
    const hash = createHash('sha256').update('[')
    let checksum = ''
    for (const line of text.split('\n')) {
      const { version, entries: delta } = JSON.parse(line)
      if (version !== 1 || !Array.isArray(delta) || (checksum === '') !== (delta.length === 0)) throw new Error()
      for (const entry of delta) {
        if (entries.length) hash.update(',')
        hash.update(JSON.stringify(entry))
        entries.push(entry)
      }
      checksum = hash.copy().update(']').digest('hex')
      if (line !== JSON.stringify({ version, entries: delta, checksum })) throw new Error()
    }
    const journal = await ReceiptJournal.restore(JSON.stringify({ version: 1, entries, checksum }), allow)
    return { journal, count: entries.length, partial: last !== bytes.length - 1 }
  } catch {
    throw new Error('invalid-wal')
  }
}

async function syncDirectory(path: string) {
  if (process.platform === 'win32') return // Node cannot portably fsync Windows directory handles.
  const directory = await open(dirname(path), 'r')
  try {
    await directory.sync()
  } finally {
    await directory.close()
  }
}

export class ReceiptWal {
  readonly #file: FileHandle
  readonly #id: string
  readonly #journal: ReceiptJournal
  readonly #allow: Policy
  readonly #io: Partial<WalIO>
  #status: Status = 'ready'
  #count = 0
  #offset = 0
  #tail = Promise.resolve()
  #closing?: Promise<void>
  #uncertain?: Receipt

  private constructor(file: FileHandle, id: string, journal: ReceiptJournal, allow: Policy, io: Partial<WalIO>) {
    this.#file = file
    this.#id = id
    this.#journal = journal
    this.#allow = allow
    this.#io = io
  }

  /** Explicit initialization only. Never create a missing log as a side effect of recovery. */
  static create(path: string, allow: Policy, io: Partial<WalIO> = {}) {
    return ReceiptWal.#start(resolve(path), true, allow, io)
  }

  static open(path: string, allow: Policy, io: Partial<WalIO> = {}) {
    return ReceiptWal.#start(resolve(path), false, allow, io)
  }

  static async #start(path: string, create: boolean, allow: Policy, io: Partial<WalIO>) {
    // Reserve the path before wx+ can expose an empty file to a racing open.
    const name = process.platform === 'win32' ? path.toLowerCase() : path
    if (startingPaths.has(name)) throw new Error('wal-busy')
    startingPaths.add(name)
    let file: FileHandle | undefined
    let leased: string | undefined
    try {
      file = await open(path, create ? 'wx+' : 'r+', 0o600)
      const { dev, ino } = await file.stat({ bigint: true })
      const id = `${dev}:${ino}`
      if (writers.has(id)) throw new Error('wal-busy')
      writers.add(id)
      leased = id
      if (create) {
        const wal = new ReceiptWal(file, id, new ReceiptJournal(allow), allow, io)
        await wal.#append()
        await syncDirectory(path)
        return wal
      }
      const bytes = await file.readFile()
      const { journal, count, partial } = await recover(bytes, allow)
      const wal = new ReceiptWal(file, id, journal, allow, io)
      wal.#offset = bytes.length
      wal.#count = count
      if (partial) wal.#status = 'partial-tail'
      // An interrupted fsync may have left a complete record in the page cache.
      await file.sync()
      await syncDirectory(path)
      return wal
    } catch (error) {
      if (file) await release(file, leased)
      throw error
    } finally {
      startingPaths.delete(name)
    }
  }

  get status(): Status { return this.#status }

  #serialize<T>(task: () => Promise<T>, readOnly = false): Promise<T> {
    if (this.#closing) return Promise.reject(new Error('wal-unavailable'))
    const result = this.#tail.then(() => {
      if (!readOnly && this.#status !== 'ready') throw new Error('wal-unavailable')
      return task()
    })
    this.#tail = result.then(() => undefined, () => undefined)
    return result
  }

  async #append() {
    const { version, entries, checksum } = JSON.parse(await this.#journal.snapshot())
    if (version !== 1) throw new Error('invalid-snapshot')
    const line = JSON.stringify({ version, entries: entries.slice(this.#count), checksum })
    let bytes = Buffer.from(line + '\n')
    if ((await this.#file.stat()).size !== this.#offset) throw new Error('wal-changed')
    while (bytes.length) {
      const n = this.#io.write
        ? await this.#io.write(this.#file, bytes, this.#offset)
        : (await this.#file.write(bytes, 0, bytes.length, this.#offset)).bytesWritten
      if (!Number.isSafeInteger(n) || n <= 0 || n > bytes.length) throw new Error('invalid-write')
      bytes = bytes.subarray(n)
      this.#offset += n
    }
    if (this.#io.sync) await this.#io.sync(this.#file)
    else await this.#file.sync()
    this.#count = entries.length
  }

  async #commit(row: Receipt): Promise<Receipt> {
    try {
      await this.#append()
      return row
    } catch {
      // Never roll back an ambiguous write, or let queued work use tentative state.
      this.#status = 'write-unknown'
      this.#uncertain = Object.freeze({ ...row, state: 'unknown' })
      return this.#uncertain
    }
  }

  async begin(operation: Operation, payload: unknown) {
    const op = copyReceiptOperation(operation)
    const body = copyReceiptPayload(payload)
    return this.#serialize(async () => {
      const result = await this.#journal.begin(op, body)
      if (!result.dispatch) return result
      const receipt = await this.#commit(result.receipt)
      try {
        if (this.#allow(op) !== true) throw new Error('unavailable')
      } catch (error) {
        // Keep the claim, as on restart. No permit escaped and no compensating write is needed.
        if (receipt.state === 'pending') this.#journal.transition(receipt, { type: 'lost' })
        throw error
      }
      return { dispatch: receipt.state === 'pending', receipt }
    })
  }

  transition(expected: Receipt, event: ReceiptEvent) {
    const { key, fingerprint, state, effectId } = expected
    const fact = copyReceiptEvent(event)
    return this.#serialize(async () => {
      // Recovery may already have added lost events in memory. A duplicate must not flush them.
      const before = this.#journal.entryCount
      const row = this.#journal.transition({ key, fingerprint, state, effectId }, fact)
      if (this.#journal.entryCount === before) return row
      return this.#commit(row)
    })
  }

  query(scope: Scope) {
    const { workspaceId, rootId, runId, actorId } = scope
    const filter = { workspaceId, rootId, runId, actorId }
    return this.#serialize(async () => this.#journal.query(filter).map(row =>
      this.#uncertain?.key === row.key ? this.#uncertain : row), true)
  }

  close(): Promise<void> {
    this.#closing ??= this.#tail.then(async () => {
      this.#status = 'closed'
      await release(this.#file, this.#id)
    })
    return this.#closing
  }
}
