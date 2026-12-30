/**
 * Durable content-addressed artifact store tests: SHA-256 verification,
 * temp/fsync/rename commits, crash orphans, recovery, and fail-closed reads.
 *
 * @module dsh-atn/tests/unit/vaf/artifact-store
 */

import { strict as assert } from 'node:assert'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  FileArtifactStore,
  createArtifactStore,
  hashArtifactBytes,
  type ArtifactStore,
} from '../../../src/vaf/artifact-store.ts'
import {
  artifactHash,
  principalId,
  VafError,
  type ArtifactHash,
  type ArtifactMeta,
} from '../../../src/vaf/protocol.ts'

function metadata(hash: ArtifactHash): ArtifactMeta {
  return {
    hash,
    labels: { confidentiality: 1, integrity: 2 },
    producer: principalId('producer'),
    status: 'admitted',
  }
}

function tempRoot(t: test.TestContext): { dir: string; root: string } {
  const dir = mkdtempSync(join(tmpdir(), 'vaf-artifacts-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, root: join(dir, 'store') }
}

function hasCode(code: string): (error: unknown) => boolean {
  return (error) => error instanceof VafError && error.code === code
}

test('hashArtifactBytes uses SHA-256 and put/get survives a new store instance', async (t) => {
  const { root } = tempRoot(t)
  const bytes = new TextEncoder().encode('hello')
  const hash = hashArtifactBytes(bytes)
  assert.equal(hash, artifactHash('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'))
  assert.equal(hashArtifactBytes(new TextEncoder().encode('hello')), hash)

  const store = new FileArtifactStore(root)
  await store.put(hash, bytes, metadata(hash))
  assert.deepEqual(new Uint8Array(readFileSync(join(root, hash))), bytes)
  assert.deepEqual(readdirSync(root), [hash])

  const recovered = createArtifactStore(root)
  const loaded = await recovered.get(hash)
  assert.deepEqual(loaded, bytes)
  assert.equal(recovered.verify(hash, bytes), true)
  assert.equal(recovered.verify(hash, new TextEncoder().encode('hello!')), false)
  assert.equal(recovered.verify(artifactHash('0'.repeat(64)), bytes), false)
  assert.equal(await recovered.get(artifactHash('0'.repeat(64))), undefined)
})

test('put validates hash, bytes, and metadata before creating any storage side effect', async (t) => {
  const { root } = tempRoot(t)
  const store = new FileArtifactStore(root)
  const bytes = new TextEncoder().encode('payload')
  const hash = hashArtifactBytes(bytes)

  await assert.rejects(store.put(artifactHash('0'.repeat(64)), bytes, metadata(artifactHash('0'.repeat(64)))), hasCode('invalid-request'))
  await assert.rejects(store.put(hash, bytes, metadata(artifactHash('0'.repeat(64)))), hasCode('invalid-request'))
  await assert.rejects(store.put(hash, new TextEncoder().encode('different'), metadata(hash)), hasCode('invalid-request'))
  await assert.rejects(store.put(hash, 'not-bytes' as unknown as Uint8Array, metadata(hash)), hasCode('invalid-request'))
  assert.equal(existsSync(root), false)
})

test('failed temp writes leave neither final content nor orphan temp files', async (t) => {
  class FaultyStore extends FileArtifactStore {
    failNext = false

    protected override writeAndSync(path: string, bytes: Uint8Array): void {
      if (this.failNext) {
        this.failNext = false
        writeFileSync(path, bytes.slice(0, 3))
        throw new Error('injected artifact write failure')
      }
      super.writeAndSync(path, bytes)
    }
  }

  const { root } = tempRoot(t)
  const store = new FaultyStore(root)
  const bytes = new TextEncoder().encode('durable')
  const hash = hashArtifactBytes(bytes)
  store.failNext = true

  await assert.rejects(store.put(hash, bytes, metadata(hash)), /injected artifact write failure/)
  assert.equal(existsSync(join(root, hash)), false)
  assert.deepEqual(readdirSync(root), [])

  await store.put(hash, bytes, metadata(hash))
  assert.deepEqual(await new FileArtifactStore(root).get(hash), bytes)
})

test('idempotent and concurrent puts serialize across handles without temp leftovers', async (t) => {
  const { root } = tempRoot(t)
  const first = new FileArtifactStore(root)
  const second = new FileArtifactStore(root)
  const entries = Array.from({ length: 12 }, (_, index) => {
    const bytes = new TextEncoder().encode(`content-${index}`)
    return { bytes, hash: hashArtifactBytes(bytes) }
  })

  await Promise.all([
    ...entries.map(({ bytes, hash }) => first.put(hash, bytes, metadata(hash))),
    ...entries.map(({ bytes, hash }) => second.put(hash, bytes, metadata(hash))),
    ...entries.map(({ bytes, hash }) => first.put(hash, bytes, metadata(hash))),
  ])

  assert.deepEqual(readdirSync(root).sort(), entries.map(({ hash }) => hash).sort())
  for (const { bytes, hash } of entries) assert.deepEqual(await second.get(hash), bytes)
})

test('gc removes unreferenced content and crash temp files but preserves referenced bytes', async (t) => {
  const { root } = tempRoot(t)
  const store = new FileArtifactStore(root)
  const keptBytes = new TextEncoder().encode('keep')
  const droppedBytes = new TextEncoder().encode('drop')
  const kept = hashArtifactBytes(keptBytes)
  const dropped = hashArtifactBytes(droppedBytes)
  await store.put(kept, keptBytes, metadata(kept))
  await store.put(dropped, droppedBytes, metadata(dropped))
  writeFileSync(join(root, '.tmp-stale'), new TextEncoder().encode('partial'))

  assert.equal(await store.gc(new Set([kept])), 2)
  assert.deepEqual(readdirSync(root), [kept])
  assert.deepEqual(await new FileArtifactStore(root).get(kept), keptBytes)
  assert.equal(await store.gc(new Set([kept])), 0)
})

test('gc validates references before deleting and tolerates a missing root', async (t) => {
  const { root } = tempRoot(t)
  const store = new FileArtifactStore(root)
  assert.equal(await store.gc(new Set()), 0)
  const bytes = new TextEncoder().encode('keep')
  const hash = hashArtifactBytes(bytes)
  await store.put(hash, bytes, metadata(hash))

  await assert.rejects(store.gc(new Set([artifactHash('not-a-hash')])), hasCode('invalid-request'))
  assert.deepEqual(await store.get(hash), bytes)
})

test('corrupt content fails closed and a valid put repairs it atomically', async (t) => {
  const { root } = tempRoot(t)
  const store = new FileArtifactStore(root)
  const bytes = new TextEncoder().encode('trusted')
  const hash = hashArtifactBytes(bytes)
  await store.put(hash, bytes, metadata(hash))
  writeFileSync(join(root, hash), new TextEncoder().encode('tampered'))

  await assert.rejects(store.get(hash), hasCode('artifact-missing'))
  await store.put(hash, bytes, metadata(hash))
  assert.deepEqual(await new FileArtifactStore(root).get(hash), bytes)
  assert.deepEqual(readdirSync(root), [hash])
})

test('get honors AbortSignal without changing stored bytes', async (t) => {
  const { root } = tempRoot(t)
  const store = new FileArtifactStore(root)
  const bytes = new TextEncoder().encode('abortable')
  const hash = hashArtifactBytes(bytes)
  await store.put(hash, bytes, metadata(hash))
  const controller = new AbortController()
  controller.abort()

  await assert.rejects(store.get(hash, controller.signal), (error: unknown) => (
    error instanceof Error && error.name === 'AbortError'
  ))
  assert.deepEqual(await store.get(hash), bytes)
})

test('ArtifactStore port accepts the concrete durable implementation', async (t) => {
  const { root } = tempRoot(t)
  const store: ArtifactStore = createArtifactStore(root)
  const bytes = new TextEncoder().encode('port')
  const hash = hashArtifactBytes(bytes)
  await store.put(hash, bytes, metadata(hash))
  assert.deepEqual(await store.get(hash), bytes)
})

test('put snapshots caller bytes before waiting for the commit lock', async (t) => {
  const { root } = tempRoot(t)
  const store = new FileArtifactStore(root)
  const bytes = new TextEncoder().encode('stable snapshot')
  const hash = hashArtifactBytes(bytes)
  const pending = store.put(hash, bytes, metadata(hash))
  bytes.fill(0)

  await pending
  assert.deepEqual(await store.get(hash), new TextEncoder().encode('stable snapshot'))
})

test('an idempotent retry repeats a failed post-rename durability sync', async (t) => {
  class FaultyDirectoryStore extends FileArtifactStore {
    failNextSync = false
    syncCalls = 0

    protected override syncDirectory(path: string): void {
      this.syncCalls += 1
      if (this.failNextSync) {
        this.failNextSync = false
        throw new Error('injected directory sync failure')
      }
      super.syncDirectory(path)
    }
  }

  const { root } = tempRoot(t)
  const store = new FaultyDirectoryStore(root)
  const firstBytes = new TextEncoder().encode('first')
  const first = hashArtifactBytes(firstBytes)
  await store.put(first, firstBytes, metadata(first))
  store.syncCalls = 0

  const bytes = new TextEncoder().encode('second')
  const hash = hashArtifactBytes(bytes)
  store.failNextSync = true
  await assert.rejects(store.put(hash, bytes, metadata(hash)), hasCode('committed-unknown'))
  assert.equal(store.syncCalls, 1)
  assert.deepEqual(await store.get(hash), bytes)

  await store.put(hash, bytes, metadata(hash))
  assert.equal(store.syncCalls, 2)
})

test('commit fsyncs the final file after rename and retries an uncertain sync', async (t) => {
  class FaultyFileStore extends FileArtifactStore {
    failNextSync = false
    syncCalls = 0

    protected override syncFile(path: string): void {
      this.syncCalls += 1
      if (this.failNextSync) {
        this.failNextSync = false
        throw new Error('injected final file sync failure')
      }
      super.syncFile(path)
    }
  }

  const { root } = tempRoot(t)
  const store = new FaultyFileStore(root)
  const firstBytes = new TextEncoder().encode('first')
  const first = hashArtifactBytes(firstBytes)
  await store.put(first, firstBytes, metadata(first))
  assert.equal(store.syncCalls, 1)
  store.syncCalls = 0

  const bytes = new TextEncoder().encode('second')
  const hash = hashArtifactBytes(bytes)
  store.failNextSync = true
  await assert.rejects(store.put(hash, bytes, metadata(hash)), hasCode('committed-unknown'))
  assert.equal(store.syncCalls, 1)

  await store.put(hash, bytes, metadata(hash))
  assert.equal(store.syncCalls, 2)
})
