// Red control: the existing core with a single directly rewritten snapshot.
// Only the isolated temporary files created by receipt-wal.test.ts are used.
import { open, readFile, type FileHandle } from 'node:fs/promises'
import { ReceiptJournal, type Operation, type Receipt, type ReceiptEvent } from '../../../src/mesh/receipts.ts'

type Policy = (op: Operation) => boolean
export interface WalIO {
  write(file: FileHandle, bytes: Buffer, position: number): Promise<number>
  sync(file: FileHandle): Promise<void>
}

export class ReceiptWal {
  readonly status: string = 'ready'
  private path: string
  private journal: ReceiptJournal
  private io: Partial<WalIO>

  private constructor(path: string, journal: ReceiptJournal, io: Partial<WalIO>) {
    this.path = path
    this.journal = journal
    this.io = io
  }

  static async create(path: string, allow: Policy, io: Partial<WalIO> = {}) {
    const wal = new ReceiptWal(path, new ReceiptJournal(allow), io)
    await wal.save('wx')
    return wal
  }

  static async open(path: string, allow: Policy, io: Partial<WalIO> = {}) {
    const journal = await ReceiptJournal.restore(await readFile(path, 'utf8'), allow)
    return new ReceiptWal(path, journal, io)
  }

  private async save(mode = 'w') {
    const bytes = Buffer.from(await this.journal.snapshot())
    const file = await open(this.path, mode)
    try {
      if (this.io.write) await this.io.write(file, bytes, 0)
      else await file.writeFile(bytes)
      if (this.io.sync) await this.io.sync(file)
      else await file.sync()
    } finally {
      await file.close()
    }
  }

  async begin(op: Operation, payload: unknown) {
    const result = await this.journal.begin(op, payload)
    if (result.dispatch) await this.save()
    return result
  }

  async transition(row: Receipt, event: ReceiptEvent) {
    const next = this.journal.transition(row, event)
    await this.save()
    return next
  }

  async query(scope: Parameters<ReceiptJournal['query']>[0]) { return this.journal.query(scope) }
  async close() {}
}
