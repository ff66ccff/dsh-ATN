/**
 * CCE evidence tests: content addressing, provenance closure, label joins,
 * attestation validation, and trusted-host read boundaries.
 *
 * @module dsh-atn/tests/unit/cce/evidence
 */
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import test from 'node:test'
import {
  artifactHash,
  CceError,
  commandId,
  contractId,
  emptySnapshot,
  missionId,
  principalId,
  type Artifact,
  type ArtifactHash,
  type ArtifactMetadata,
  type CceCommand,
  type CceErrorCode,
  type CceSnapshot,
  type Contract,
  type LabelSet,
  type Principal,
  type PrincipalId,
  type ProvenanceEdge,
} from '../../../src/cce/protocol.ts'
import { InMemoryEvidenceStore } from '../../../src/cce/evidence.ts'

const producer = principalId('producer')
const human: Principal = { id: principalId('human'), kind: 'human', displayName: 'Human', epoch: 0 }
const service: Principal = { id: principalId('service'), kind: 'service', displayName: 'Service', epoch: 0 }
const agent: Principal = { id: principalId('agent'), kind: 'agent', displayName: 'Agent', epoch: 0 }
const mission = missionId('mission-1')
const otherMission = missionId('mission-2')
const contract = contractId('contract-1')
const otherContract = contractId('contract-2')

type AttestationCommand = Extract<CceCommand, { type: 'attestation.issue' }>

function hasErrorCode(code: CceErrorCode): (error: unknown) => boolean {
  return (error) => {
    assert.ok(error instanceof CceError)
    assert.equal(error.code, code)
    return true
  }
}

function sha256(bytes: Uint8Array): ArtifactHash {
  return artifactHash(createHash('sha256').update(bytes).digest('hex'))
}

function makeArtifact(
  text: string,
  labels: LabelSet = { confidentiality: 2, integrity: 3 },
  producerId: PrincipalId = producer,
): Artifact {
  const bytes = new TextEncoder().encode(text)
  return { hash: sha256(bytes), bytes, labels, producer: producerId }
}

function makeEdge(
  artifact: Artifact,
  inputs: readonly ArtifactHash[] = [],
  overrides: Partial<ProvenanceEdge> = {},
): ProvenanceEdge {
  return {
    artifactHash: artifact.hash,
    inputArtifactHashes: inputs,
    contractId: contract,
    producer: artifact.producer,
    at: 10,
    ...overrides,
  }
}

function metadata(artifact: Artifact): ArtifactMetadata {
  return { hash: artifact.hash, labels: artifact.labels, producer: artifact.producer }
}

function makeSnapshot(overrides: Partial<CceSnapshot> = {}): CceSnapshot {
  return {
    ...emptySnapshot(),
    principals: { [human.id]: human, [service.id]: service, [agent.id]: agent },
    ...overrides,
  }
}

const attestationArtifact = makeArtifact('attested artifact')
const submittedContract: Contract = {
  id: contract,
  missionId: mission,
  description: 'Submit evidence',
  dependsOn: [],
  budget: 1,
  deadlineAt: 1_000,
  status: 'submitted',
  submittedArtifactHash: attestationArtifact.hash,
}
const attestationCommand: AttestationCommand = {
  type: 'attestation.issue',
  id: commandId('command-attestation'),
  at: 90,
  missionId: mission,
  contractId: contract,
  artifactHash: attestationArtifact.hash,
  verdict: 'accepted',
  labels: { confidentiality: 2, integrity: 3 },
  expiresAt: 101,
}

function attestationSnapshot(overrides: Partial<CceSnapshot> = {}): CceSnapshot {
  return makeSnapshot({
    artifacts: { [attestationArtifact.hash]: metadata(attestationArtifact) },
    contracts: { [contract]: submittedContract },
    ...overrides,
  })
}

test('put/get/verify use SHA-256 and defensively copy artifact bytes', async () => {
  const store = new InMemoryEvidenceStore()
  const artifact = makeArtifact('abc')
  assert.equal(artifact.hash, artifactHash('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'))

  await store.put(artifact, makeEdge(artifact))
  artifact.bytes[0] = 0

  const first = await store.get(artifact.hash)
  assert.deepEqual(first, new TextEncoder().encode('abc'))
  assert.equal(store.verify(artifact.hash, first!), true)
  assert.equal(store.verify(artifact.hash, new TextEncoder().encode('abd')), false)
  assert.equal(await store.get(artifactHash('f'.repeat(64))), undefined)

  first![0] = 0
  assert.deepEqual(await store.get(artifact.hash), new TextEncoder().encode('abc'))
})

test('put rejects hash mismatches, malformed labels, and inconsistent provenance', async () => {
  const store = new InMemoryEvidenceStore()
  const artifact = makeArtifact('abc')
  const edge = makeEdge(artifact)

  await assert.rejects(
    store.put({ ...artifact, hash: artifactHash('0'.repeat(64)) }, edge),
    hasErrorCode('invalid-request'),
  )
  await assert.rejects(
    store.put({ ...artifact, hash: artifactHash(artifact.hash.toUpperCase()) }, edge),
    hasErrorCode('invalid-request'),
  )
  await assert.rejects(
    store.put({ ...artifact, labels: { confidentiality: -1, integrity: 3 } }, edge),
    hasErrorCode('invalid-request'),
  )
  await assert.rejects(
    store.put(artifact, { ...edge, artifactHash: artifactHash('1'.repeat(64)) }),
    hasErrorCode('invalid-request'),
  )
  await assert.rejects(
    store.put(artifact, { ...edge, producer: principalId('other') }),
    hasErrorCode('invalid-request'),
  )
  await assert.rejects(
    store.put(artifact, { ...edge, inputArtifactHashes: [artifactHash('not-a-sha256')] }),
    hasErrorCode('invalid-request'),
  )
  assert.equal(await store.get(artifact.hash), undefined)
})

test('identical puts are idempotent and same-hash metadata conflicts are atomic', async () => {
  const store = new InMemoryEvidenceStore()
  const artifact = makeArtifact('same bytes')
  const edge = makeEdge(artifact)
  await store.put(artifact, edge)
  await store.put(artifact, edge)

  await assert.rejects(
    store.put({ ...artifact, labels: { confidentiality: 9, integrity: 9 } }, edge),
    hasErrorCode('invalid-transition'),
  )
  await assert.rejects(
    store.put(artifact, { ...edge, contractId: otherContract }),
    hasErrorCode('invalid-transition'),
  )
  await assert.rejects(
    store.put(artifact, { ...edge, inputArtifactHashes: [makeArtifact('input').hash] }),
    hasErrorCode('invalid-transition'),
  )
  assert.deepEqual(await store.get(artifact.hash), artifact.bytes)
})

test('closure recursively deduplicates and sorts the provenance graph', () => {
  const store = new InMemoryEvidenceStore()
  const leafA = makeArtifact('leaf-a')
  const leafB = makeArtifact('leaf-b')
  const middle = makeArtifact('middle')
  const root = makeArtifact('root')
  const snapshot = makeSnapshot({
    artifacts: Object.fromEntries([leafA, leafB, middle, root].map((artifact) => [artifact.hash, metadata(artifact)])),
    provenance: {
      [root.hash]: [makeEdge(root, [middle.hash, leafB.hash])],
      [middle.hash]: [makeEdge(middle, [leafA.hash, leafB.hash])],
    },
  })
  const before = structuredClone(snapshot)

  assert.deepEqual(store.closure(root.hash, snapshot), [root.hash, middle.hash, leafA.hash, leafB.hash].sort())
  assert.deepEqual(snapshot, before)
})

test('closure reports unknown roots and missing transitive inputs', () => {
  const store = new InMemoryEvidenceStore()
  const input = makeArtifact('input')
  const root = makeArtifact('root')
  const snapshot = makeSnapshot({
    artifacts: { [root.hash]: metadata(root) },
    provenance: { [root.hash]: [makeEdge(root, [input.hash])] },
  })

  assert.throws(() => store.closure(artifactHash('f'.repeat(64)), snapshot), hasErrorCode('unknown-resource'))
  assert.throws(() => store.closure(root.hash, snapshot), hasErrorCode('unknown-resource'))
})

test('closure terminates on cycles and retains every reachable artifact once', () => {
  const store = new InMemoryEvidenceStore()
  const first = makeArtifact('first')
  const second = makeArtifact('second')
  const snapshot = makeSnapshot({
    artifacts: { [first.hash]: metadata(first), [second.hash]: metadata(second) },
    provenance: {
      [first.hash]: [makeEdge(first, [second.hash])],
      [second.hash]: [makeEdge(second, [first.hash])],
    },
  })

  assert.deepEqual(store.closure(first.hash, snapshot), [first.hash, second.hash].sort())
})

test('deriveLabels joins input labels and returns zero only for no inputs', () => {
  const store = new InMemoryEvidenceStore()
  const first = makeArtifact('first', { confidentiality: 1, integrity: 4 })
  const second = makeArtifact('second', { confidentiality: 3, integrity: 2 })
  const third = makeArtifact('third', { confidentiality: 2, integrity: 5 })
  const snapshot = makeSnapshot({
    artifacts: Object.fromEntries([first, second, third].map((artifact) => [artifact.hash, metadata(artifact)])),
  })

  assert.deepEqual(store.deriveLabels([], snapshot), { confidentiality: 0, integrity: 0 })
  assert.deepEqual(store.deriveLabels([first.hash, second.hash], snapshot), { confidentiality: 3, integrity: 2 })
  assert.deepEqual(store.deriveLabels([second.hash, first.hash], snapshot), { confidentiality: 3, integrity: 2 })
  assert.deepEqual(store.deriveLabels([first.hash, second.hash, third.hash], snapshot), { confidentiality: 3, integrity: 2 })
  assert.throws(
    () => store.deriveLabels([artifactHash('f'.repeat(64))], snapshot),
    hasErrorCode('unknown-resource'),
  )
})

test('trusted-host evidence reads do not perform broker authorization', async () => {
  const store = new InMemoryEvidenceStore()
  const artifact = makeArtifact('host read')
  await store.put(artifact, makeEdge(artifact))
  const snapshot = makeSnapshot({ artifacts: { [artifact.hash]: metadata(artifact) } })

  assert.deepEqual(snapshot.capabilities, {})
  assert.deepEqual(await store.get(artifact.hash), artifact.bytes)
  assert.deepEqual(store.closure(artifact.hash, snapshot), [artifact.hash])
  assert.deepEqual(store.deriveLabels([artifact.hash], snapshot), artifact.labels)
})

test('validateAttestation accepts live human and service issuers before expiry', () => {
  const store = new InMemoryEvidenceStore()
  const snapshot = attestationSnapshot()
  const before = structuredClone(snapshot)

  assert.doesNotThrow(() => store.validateAttestation(snapshot, attestationCommand, human.id, 100))
  assert.doesNotThrow(() => store.validateAttestation(snapshot, attestationCommand, service.id, 100))
  assert.deepEqual(snapshot, before)
})

test('validateAttestation requires existing artifact and contract resources', () => {
  const store = new InMemoryEvidenceStore()
  assert.throws(
    () => store.validateAttestation(attestationSnapshot({ artifacts: {} }), attestationCommand, human.id, 100),
    hasErrorCode('unknown-resource'),
  )
  assert.throws(
    () => store.validateAttestation(attestationSnapshot({ contracts: {} }), attestationCommand, human.id, 100),
    hasErrorCode('unknown-resource'),
  )
})

test('validateAttestation requires the contract mission and submitted state', () => {
  const store = new InMemoryEvidenceStore()
  assert.throws(
    () => store.validateAttestation(attestationSnapshot(), { ...attestationCommand, missionId: otherMission }, human.id, 100),
    hasErrorCode('invalid-transition'),
  )
  for (const status of ['open', 'leased', 'accepted', 'rejected', 'settled'] as const) {
    assert.throws(
      () => store.validateAttestation(
        attestationSnapshot({ contracts: { [contract]: { ...submittedContract, status } } }),
        attestationCommand,
        human.id,
        100,
      ),
      hasErrorCode('invalid-transition'),
    )
  }
})

test('validateAttestation rejects missing and non-human/service actors', () => {
  const store = new InMemoryEvidenceStore()
  const snapshot = attestationSnapshot()
  assert.throws(
    () => store.validateAttestation(snapshot, attestationCommand, principalId('missing'), 100),
    hasErrorCode('not-live-principal'),
  )
  assert.throws(
    () => store.validateAttestation(snapshot, attestationCommand, agent.id, 100),
    hasErrorCode('invalid-request'),
  )
})

test('validateAttestation enforces expiresAt against host now rather than command.at', () => {
  const store = new InMemoryEvidenceStore()
  const snapshot = attestationSnapshot()
  const command = { ...attestationCommand, at: 1, expiresAt: 50 }

  assert.doesNotThrow(() => store.validateAttestation(snapshot, command, human.id, 49))
  assert.throws(() => store.validateAttestation(snapshot, command, human.id, 50), hasErrorCode('invalid-transition'))
  assert.throws(() => store.validateAttestation(snapshot, command, human.id, 51), hasErrorCode('invalid-transition'))
})

test('validateAttestation rejects malformed commands and host clocks', () => {
  const store = new InMemoryEvidenceStore()
  const snapshot = attestationSnapshot()
  const malformed = { ...attestationCommand, expiresAt: undefined } as unknown as AttestationCommand

  assert.throws(() => store.validateAttestation(snapshot, malformed, human.id, 100), hasErrorCode('invalid-request'))
  for (const now of [-1, 1.5, Number.NaN]) {
    assert.throws(() => store.validateAttestation(snapshot, attestationCommand, human.id, now), hasErrorCode('invalid-request'))
  }
})
