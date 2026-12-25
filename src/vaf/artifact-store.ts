/**
 * Durable SHA-256 content-addressed artifact storage.
 *
 * Bytes are committed through a same-directory temporary file, fsync, rename,
 * final-file fsync, and directory fsync where supported. Windows cannot fsync
 * directory entries through Node, so its power-loss rename guarantee remains
 * platform-dependent; process-restart recovery is deterministic. The journal
 * remains the authority for metadata, and gc removes unreferenced content.
 *
 * @module dsh-atn/vaf/artifact-store
 */

import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
  artifactHash,
  artifactHashSchema,
  artifactMetadataSchema,
  VafError,
  type ArtifactHash,
  type ArtifactMeta,
} from './protocol.ts'

/** The durable artifact byte port defined by the ATN v2 specification. */
export interface ArtifactStore {
  put(hash: ArtifactHash, bytes: Uint8Array, meta: ArtifactMeta): Promise<void>
  get(hash: ArtifactHash, signal?: AbortSignal): Promise<Uint8Array | undefined>
  verify(hash: ArtifactHash, bytes: Uint8Array): boolean
  gc(referenced: ReadonlySet<ArtifactHash>): Promise<number>
}

function invalidRequest(message: string): never {
  throw new VafError('invalid-request', message)
}

function assertHash(value: string): asserts value is ArtifactHash {
  if (!artifactHashSchema.safeParse(value).success) invalidRequest('Invalid artifact hash')
}

/** Return the canonical SHA-256 content hash for artifact bytes. */
export function hashArtifactBytes(bytes: Uint8Array): ArtifactHash {
  if (!(bytes instanceof Uint8Array)) invalidRequest('Artifact bytes must be a Uint8Array')
  return artifactHash(createHash('sha256').update(bytes).digest('hex'))
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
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

/**
 * File-backed artifact store. Content files are named by their lowercase
 * SHA-256 hash; interrupted writes use a dot-prefixed temporary name.
 */
export class FileArtifactStore implements ArtifactStore {
  private static readonly tails = new Map<string, Promise<void>>()

  readonly root: string
  private readonly lockKey: string

  constructor(root: string) {
    if (typeof root !== 'string' || root.trim().length === 0) invalidRequest('Artifact root is required')
    this.root = resolve(root)
    this.lockKey = this.root
  }

  async put(hash: ArtifactHash, bytes: Uint8Array, meta: ArtifactMeta): Promise<void> {
    assertHash(hash)
    const parsed = artifactMetadataSchema.safeParse(meta)
    if (!parsed.success || parsed.data.hash !== hash) invalidRequest('Artifact metadata does not match its hash')
    if (!(bytes instanceof Uint8Array)) invalidRequest('Artifact bytes must be a Uint8Array')
    const content = new Uint8Array(bytes)
    if (hashArtifactBytes(content) !== hash) invalidRequest('Artifact bytes do not match their hash')

    await this.withLock(() => {
      const finalPath = this.contentPath(hash)
      if (existsSync(finalPath)) {
        const existing = readFileSync(finalPath)
        if (hashArtifactBytes(existing) === hash) {
          try {
            this.syncCommit(finalPath)
          } catch (error) {
            throw new VafError('committed-unknown', 'Artifact durability could not be confirmed on retry', {
              cause: String(error),
            })
          }
          return
        }
      }

      this.ensureRoot()
      const tempPath = join(this.root, '.tmp-' + process.pid + '-' + randomUUID())
      try {
        this.writeAndSync(tempPath, content)
        renameSync(tempPath, finalPath)
        this.syncCommit(finalPath)
      } catch (error) {
        try { rmSync(tempPath, { force: true }) } catch { /* gc can collect a failed cleanup */ }
        let committed = false
        try {
          committed = existsSync(finalPath) && hashArtifactBytes(readFileSync(finalPath)) === hash
        } catch {
          committed = false
        }
        if (committed) {
          throw new VafError('committed-unknown', 'Artifact rename completed but durability could not be confirmed', {
            cause: String(error),
          })
        }
        throw error
      }
    })
  }

  async get(hash: ArtifactHash, signal?: AbortSignal): Promise<Uint8Array | undefined> {
    assertHash(hash)
    let stored: Buffer
    try {
      stored = await readFile(this.contentPath(hash), signal === undefined ? undefined : { signal })
    } catch (error) {
      if (isMissing(error)) return undefined
      throw error
    }
    const bytes = new Uint8Array(stored)
    if (hashArtifactBytes(bytes) !== hash) {
      throw new VafError('artifact-missing', 'Stored artifact content failed SHA-256 verification')
    }
    return bytes
  }

  verify(hash: ArtifactHash, bytes: Uint8Array): boolean {
    try {
      assertHash(hash)
      return hashArtifactBytes(bytes) === hash
    } catch {
      return false
    }
  }

  async gc(referenced: ReadonlySet<ArtifactHash>): Promise<number> {
    for (const hash of referenced) assertHash(hash)
    return this.withLock(() => {
      if (!existsSync(this.root)) return 0
      let removed = 0
      for (const entry of readdirSync(this.root, { withFileTypes: true })) {
        if (!entry.isFile()) continue
        const temporary = entry.name.startsWith('.tmp-')
        const content = artifactHashSchema.safeParse(entry.name).success
        if (!temporary && (!content || referenced.has(artifactHash(entry.name)))) continue
        rmSync(join(this.root, entry.name), { force: true })
        removed += 1
      }
      this.syncDirectory(this.root)
      return removed
    })
  }

  /** Narrow durable I/O seam used by fault-injection tests and adapters. */
  protected writeAndSync(path: string, bytes: Uint8Array): void {
    const descriptor = openSync(path, 'wx')
    try {
      writeFileSync(descriptor, bytes)
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
  }

  private contentPath(hash: ArtifactHash): string {
    return join(this.root, hash)
  }

  private ensureRoot(): void {
    const created = missingDirectories(this.root)
    if (created.length === 0) return
    mkdirSync(this.root, { recursive: true })
    const highest = created.at(-1)!
    for (const directory of [...created, dirname(highest)]) this.syncDirectory(directory)
  }

  protected syncDirectory(path: string): void {
    // Node cannot portably open directories on Windows; the final file is also
    // fsynced after rename there, while POSIX flushes directory entries too.
    if (process.platform === 'win32') return
    const descriptor = openSync(path, 'r')
    try {
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
  }

  protected syncFile(path: string): void {
    const descriptor = openSync(path, 'r+')
    try {
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
  }

  private syncCommit(finalPath: string): void {
    this.syncDirectory(this.root)
    this.syncFile(finalPath)
  }

  private withLock<T>(operation: () => T | Promise<T>): Promise<T> {
    const previous = FileArtifactStore.tails.get(this.lockKey) ?? Promise.resolve()
    const run = previous.then(operation, operation)
    const tail = run.then(() => undefined, () => undefined)
    FileArtifactStore.tails.set(this.lockKey, tail)
    void tail.then(() => {
      if (FileArtifactStore.tails.get(this.lockKey) === tail) FileArtifactStore.tails.delete(this.lockKey)
    })
    return run
  }
}

/** Create a durable file-backed artifact store at the supplied root. */
export function createArtifactStore(root: string): ArtifactStore {
  return new FileArtifactStore(root)
}
