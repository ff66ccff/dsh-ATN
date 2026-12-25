/**
 * VAF evidence tests: deterministic provenance closure, mission-scoped and
 * label-scoped read/search, authorization-before-disclosure, and missing bytes.
 *
 * @module dsh-atn/tests/unit/vaf/evidence
 */

import { strict as assert } from 'node:assert'
import test from 'node:test'
import {
  Evidence,
  provenanceClosure,
  type EvidenceAccess,
} from '../../../src/vaf/evidence.ts'
import type { ArtifactStore } from '../../../src/vaf/artifact-store.ts'
import {
  artifactHash,
  commandId,
  contractId,
  emptySnapshot,
  missionId,
  principalId,
  VafError,
  type ArtifactHash,
  type ArtifactMetadata,
  type Capability,
  type Contract,
  type LabelSet,
  type Mission,
  type Principal,
  type ProvenanceEdge,
  type VafCommand,
  type VafSnapshot,
} from '../../../src/vaf/protocol.ts'

const host = principalId('host')
const alice = principalId('alice')
const bob = principalId('bob')
const m1 = missionId('mission-1')
const m2 = missionId('mission-2')
const c1 = contractId('contract-1')
const c2 = contractId('contract-2')
const c3 = contractId('contract-3')
const input = artifactHash('a'.repeat(64))
const middle = artifactHash('b'.repeat(64))
const rootHash = artifactHash('c'.repeat(64))
const foreign = artifactHash('d'.repeat(64))
const secret = artifactHash('e'.repeat(64))

class MemoryStore implements ArtifactStore {
  readonly contents = new Map<ArtifactHash, Uint8Array>()
  getCalls = 0

  async put(hash: ArtifactHash, bytes: Uint8Array): Promise<void> {
    this.contents.set(hash, new Uint8Array(bytes))
  }

  async get(hash: ArtifactHash): Promise<Uint8Array | undefined> {
    this.getCalls += 1
    const bytes = this.contents.get(hash)
    return bytes === undefined ? undefined : new Uint8Array(bytes)
  }

  verify(hash: ArtifactHash, bytes: Uint8Array): boolean {
    return this.contents.get(hash) !== undefined && Buffer.from(this.contents.get(hash)!).equals(Buffer.from(bytes))
  }

  async gc(): Promise<number> {
    return 0
  }
}

function artifact(hash: ArtifactHash, labels: LabelSet, producer = host): ArtifactMetadata {
  return { hash, labels, producer, status: 'admitted' }
}

function edge(hash: ArtifactHash, inputs: readonly ArtifactHash[], contract: Contract, producer = host): ProvenanceEdge {
  return { artifactHash: hash, inputArtifactHashes: inputs, contractId: contract.id, producer, at: 10 }
}

function capability(id: string, hash: ArtifactHash, labels: LabelSet): Capability {
  return {
    id,
    issuer: host,
    principal: alice,
    action: 'artifact.read',
    resource: hash,
    labels,
    expiresAt: 1_000,
    epoch: 2,
    caveats: ['mission:mission-1'],
    status: 'active',
  }
}

function fixture(): { snapshot: VafSnapshot; store: MemoryStore; access: EvidenceAccess } {
  const principals: Record<string, Principal> = {
    host: { id: host, kind: 'human', displayName: 'Host', epoch: 1 },
    alice: { id: alice, kind: 'agent', displayName: 'Alice', epoch: 2 },
    bob: { id: bob, kind: 'agent', displayName: 'Bob', epoch: 3 },
  }
  const mission: Mission = {
    id: m1,
    objective: 'Build evidence',
    successCriteria: 'Readable closure',
    constraints: 'No leaks',
    budget: 10,
    deadlineAt: 1_000,
    status: 'executing',
    contractIds: [c1, c2],
    createdAt: 1,
  }
  const otherMission: Mission = { ...mission, id: m2, contractIds: [c3] }
  const contract1: Contract = {
    id: c1, missionId: m1, description: 'Input', dependsOn: [], budget: 1, deadlineAt: 900, status: 'running',
  }
  const contract2: Contract = {
    id: c2, missionId: m1, description: 'Derived', dependsOn: [c1], budget: 1, deadlineAt: 900, status: 'running',
  }
  const contract3: Contract = {
    id: c3, missionId: m2, description: 'Foreign', dependsOn: [], budget: 1, deadlineAt: 900, status: 'running',
  }
  const artifacts: Record<string, ArtifactMetadata> = {
    [input]: artifact(input, { confidentiality: 1, integrity: 2 }),
    [middle]: artifact(middle, { confidentiality: 1, integrity: 2 }, alice),
    [rootHash]: artifact(rootHash, { confidentiality: 2, integrity: 2 }, alice),
    [foreign]: artifact(foreign, { confidentiality: 0, integrity: 3 }),
    [secret]: artifact(secret, { confidentiality: 3, integrity: 1 }),
  }
  const provenance: Record<string, readonly ProvenanceEdge[]> = {
    [input]: [edge(input, [], contract1)],
    [middle]: [edge(middle, [input], contract2, alice)],
    [rootHash]: [edge(rootHash, [middle], contract2, alice)],
    [foreign]: [edge(foreign, [], contract3)],
    [secret]: [edge(secret, [], contract1)],
  }
  const capabilities: Record<string, Capability> = {
    'read-input': capability('read-input', input, { confidentiality: 1, integrity: 2 }),
    'read-middle': capability('read-middle', middle, { confidentiality: 1, integrity: 2 }),
    'read-root': capability('read-root', rootHash, { confidentiality: 2, integrity: 2 }),
    'read-secret': capability('read-secret', secret, { confidentiality: 3, integrity: 1 }),
    search: {
      id: 'search',
      issuer: host,
      principal: alice,
      action: 'artifact.search',
      resource: m1,
      labels: { confidentiality: 0, integrity: 3 },
      expiresAt: 1_000,
      epoch: 2,
      caveats: ['mission:mission-1'],
      status: 'active',
    },
  }
  const snapshot: VafSnapshot = {
    ...emptySnapshot(),
    principals,
    missions: { [m1]: mission, [m2]: otherMission },
    contracts: { [c1]: contract1, [c2]: contract2, [c3]: contract3 },
    artifacts,
    provenance,
    capabilities,
  }
  const store = new MemoryStore()
  store.contents.set(input, new TextEncoder().encode('alpha'))
  store.contents.set(middle, new TextEncoder().encode('beta alpha'))
  store.contents.set(rootHash, new TextEncoder().encode('alpha alpha beta'))
  store.contents.set(foreign, new TextEncoder().encode('foreign alpha'))
  store.contents.set(secret, new TextEncoder().encode('secret alpha'))
  return { snapshot, store, access: { principal: alice, labels: { confidentiality: 2, integrity: 2 } } }
}

function readCommand(hash: ArtifactHash, mission = m1): Extract<VafCommand, { type: 'artifact.read' }> {
  return { type: 'artifact.read', id: commandId('read-1'), at: 20, missionId: mission, artifactHash: hash }
}

function searchCommand(query: string, limit?: number): Extract<VafCommand, { type: 'artifact.search' }> {
  return {
    type: 'artifact.search',
    id: commandId('search-1'),
    at: 20,
    missionId: m1,
    query,
    ...(limit === undefined ? {} : { limit }),
  }
}

function hasCode(code: string): (error: unknown) => boolean {
  return (error) => error instanceof VafError && error.code === code
}

test('provenance closure is transitive, deduplicated, and inputs precede derivatives', () => {
  const { snapshot } = fixture()
  const closure = provenanceClosure(snapshot, rootHash)
  assert.equal(closure.rootHash, rootHash)
  assert.deepEqual(closure.artifacts.map((item) => item.hash), [input, middle, rootHash])
  assert.deepEqual(closure.edges.map((item) => item.artifactHash), [input, middle, rootHash])
  assert.deepEqual(closure.edges[2]?.inputArtifactHashes, [middle])
})

test('provenance closure fails closed on missing inputs and cycles', () => {
  const { snapshot } = fixture()
  const missing = { ...snapshot, artifacts: { ...snapshot.artifacts } }
  delete missing.artifacts[input]
  assert.throws(() => provenanceClosure(missing, rootHash), hasCode('artifact-missing'))

  const cyclic = { ...snapshot, provenance: { ...snapshot.provenance } }
  cyclic.provenance[input] = [edge(input, [rootHash], cyclic.contracts[c1]!)]
  assert.throws(() => provenanceClosure(cyclic, rootHash), hasCode('journal-corrupt'))
})

test('scoped read authorizes the entire closure before reading any bytes', async () => {
  const { snapshot, store, access } = fixture()
  const evidence = new Evidence(snapshot, store, 100)
  const result = await evidence.read(readCommand(rootHash), access)

  assert.equal(result.root.artifact.hash, rootHash)
  assert.equal(new TextDecoder().decode(result.root.bytes), 'alpha alpha beta')
  assert.deepEqual(result.closure.map((item) => item.artifact.hash), [input, middle, rootHash])
  assert.deepEqual(result.provenance.map((item) => item.artifactHash), [input, middle, rootHash])
  assert.equal(store.getCalls, 3)
})

test('denied root read and denied closure read have zero store side effects', async () => {
  const { snapshot, store, access } = fixture()
  const evidence = new Evidence(snapshot, store, 100)
  await assert.rejects(
    evidence.read(readCommand(rootHash), { principal: bob, labels: access.labels }),
    hasCode('capability-missing'),
  )
  assert.equal(store.getCalls, 0)

  const withoutInputCapability = { ...snapshot, capabilities: { ...snapshot.capabilities } }
  delete withoutInputCapability.capabilities['read-input']
  const restricted = new Evidence(withoutInputCapability, store, 100)
  await assert.rejects(restricted.read(readCommand(rootHash), access), hasCode('capability-missing'))
  assert.equal(store.getCalls, 0)
})

test('read rejects cross-mission artifacts and missing bytes after authorization', async () => {
  const { snapshot, store, access } = fixture()
  const withForeignCapability = { ...snapshot, capabilities: { ...snapshot.capabilities } }
  withForeignCapability.capabilities['read-foreign'] = {
    ...capability('read-foreign', foreign, { confidentiality: 0, integrity: 3 }),
    caveats: ['mission:mission-1'],
  }
  const evidence = new Evidence(withForeignCapability, store, 100)
  await assert.rejects(evidence.read(readCommand(foreign, m1), access), hasCode('unknown-resource'))
  assert.equal(store.getCalls, 0)

  store.contents.delete(rootHash)
  await assert.rejects(evidence.read(readCommand(rootHash), access), hasCode('artifact-missing'))
})

test('search denies before sorting or reading and validates empty queries', async () => {
  const { snapshot, store, access } = fixture()
  const evidence = new Evidence(snapshot, store, 100)
  await assert.rejects(
    evidence.search(searchCommand('alpha'), { principal: bob, labels: access.labels }),
    hasCode('capability-missing'),
  )
  assert.equal(store.getCalls, 0)
  await assert.rejects(evidence.search(searchCommand('   '), access), hasCode('invalid-request'))
  assert.equal(store.getCalls, 0)
  await assert.rejects(
    evidence.read(readCommand(rootHash), { ...access, labels: { confidentiality: -1, integrity: 0 } }),
    hasCode('invalid-request'),
  )
  assert.equal(store.getCalls, 0)
})

test('search is mission/label scoped, relevance ranked, deterministic, and bounded', async () => {
  const { snapshot, store, access } = fixture()
  const evidence = new Evidence(snapshot, store, 100)
  const hits = await evidence.search(searchCommand('alpha', 2), access)
  assert.deepEqual(hits.map((hit) => hit.artifact.hash), [rootHash, input])
  assert.deepEqual(hits.map((hit) => hit.score), [2, 1])
  assert.match(hits[0]!.snippet, /alpha/)
  assert.deepEqual(hits[0]!.closure.artifacts.map((item) => item.hash), [input, middle, rootHash])

  const labelScoped = await evidence.search(searchCommand('alpha'), {
    ...access,
    labels: { confidentiality: 1, integrity: 2 },
  })
  assert.deepEqual(labelScoped.map((hit) => hit.artifact.hash), [input, middle])
  assert.equal(labelScoped.some((hit) => hit.artifact.hash === foreign), false)
  assert.equal(labelScoped.some((hit) => hit.artifact.hash === secret), false)
})

test('search omits candidates whose provenance cannot be read and fails on missing content', async () => {
  const { snapshot, store, access } = fixture()
  const withoutInputCapability = { ...snapshot, capabilities: { ...snapshot.capabilities } }
  delete withoutInputCapability.capabilities['read-input']
  const evidence = new Evidence(withoutInputCapability, store, 100)
  const hits = await evidence.search(searchCommand('alpha'), access)
  assert.deepEqual(hits, [])

  store.contents.delete(middle)
  const complete = new Evidence(snapshot, store, 100)
  await assert.rejects(complete.search(searchCommand('alpha'), access), hasCode('artifact-missing'))
})

test('search authorizes a candidate before traversing inaccessible provenance', async () => {
  const { snapshot, store, access } = fixture()
  const inaccessible = {
    ...snapshot,
    capabilities: { ...snapshot.capabilities },
    provenance: { ...snapshot.provenance },
  }
  delete inaccessible.capabilities['read-root']
  inaccessible.provenance[rootHash] = [edge(rootHash, [artifactHash('f'.repeat(64))], inaccessible.contracts[c2]!, alice)]

  const evidence = new Evidence(inaccessible, store, 100)
  const hits = await evidence.search(searchCommand('alpha'), access)
  assert.deepEqual(hits.map((hit) => hit.artifact.hash), [input, middle])
})

test('search propagates provenance corruption after the root is authorized', async () => {
  const { snapshot, store, access } = fixture()
  const missing = { ...snapshot, provenance: { ...snapshot.provenance } }
  missing.provenance[middle] = [edge(middle, [artifactHash('f'.repeat(64))], missing.contracts[c2]!, alice)]
  await assert.rejects(
    new Evidence(missing, store, 100).search(searchCommand('alpha'), access),
    hasCode('artifact-missing'),
  )

  const cyclic = { ...snapshot, provenance: { ...snapshot.provenance } }
  cyclic.provenance[input] = [edge(input, [rootHash], cyclic.contracts[c1]!)]
  await assert.rejects(
    new Evidence(cyclic, store, 100).search(searchCommand('alpha'), access),
    hasCode('journal-corrupt'),
  )
})
