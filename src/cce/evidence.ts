/**
 * In-memory CCE content-addressed evidence store with provenance and
 * attestation validation. Authorization remains the broker's responsibility.
 *
 * @module dsh-atn/cce/evidence
 */
import { createHash } from 'node:crypto'
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import {
  artifactHash,
  CceError,
  commandSchema,
  joinLabels,
  labelSetSchema,
  provenanceEdgeSchema,
  type Artifact,
  type ArtifactHash,
  type CceCommand,
  type CceSnapshot,
  type LabelSet,
  type PrincipalId,
  type ProvenanceEdge,
} from './protocol.ts'

export interface EvidenceStore {
  put(artifact: Artifact, edge: ProvenanceEdge): Promise<void>
  get(hash: ArtifactHash): Promise<Uint8Array | undefined>
  verify(hash: ArtifactHash, bytes: Uint8Array): boolean
  closure(hash: ArtifactHash, snapshot: CceSnapshot): readonly ArtifactHash[]
  deriveLabels(inputs: readonly ArtifactHash[], snapshot: CceSnapshot): LabelSet
  validateAttestation(
    snapshot: CceSnapshot,
    command: Extract<CceCommand, { type: 'attestation.issue' }>,
    actor: PrincipalId,
    now: number,
  ): void
}

interface StoredArtifact {
  readonly bytes: Uint8Array
  readonly labels: LabelSet
  readonly producer: PrincipalId
  readonly edge: ProvenanceEdge
}

const hashPattern = /^[0-9a-f]{64}$/

const storedEvidenceRecordSchema = z.object({
  sessionKey: z.string().regex(hashPattern),
  hash: z.string().regex(hashPattern),
  bytesBase64: z.string(),
  labels: labelSetSchema,
  producer: z.string().min(1),
  edge: provenanceEdgeSchema,
}).strict()

export const cceEvidenceDomain = defineDomain({
  name: 'dsh_atn_cce_evidence',
  version: 1,
  layout: 'per-record',
  tables: { artifacts: domainTable(storedEvidenceRecordSchema) },
})

type StoredEvidenceRecord = z.infer<typeof storedEvidenceRecordSchema>

export type CceEvidenceDomain = Domain<typeof cceEvidenceDomain>

function isArtifactHash(value: unknown): value is ArtifactHash {
  return typeof value === 'string' && hashPattern.test(value)
}

function sha256(bytes: Uint8Array): ArtifactHash {
  return artifactHash(createHash('sha256').update(bytes).digest('hex'))
}

function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index])
}

function sameLabels(left: LabelSet, right: LabelSet): boolean {
  return left.confidentiality === right.confidentiality && left.integrity === right.integrity
}

function sameEdge(left: ProvenanceEdge, right: ProvenanceEdge): boolean {
  return left.artifactHash === right.artifactHash
    && left.contractId === right.contractId
    && left.producer === right.producer
    && left.inputArtifactHashes.length === right.inputArtifactHashes.length
    && left.inputArtifactHashes.every((hash, index) => hash === right.inputArtifactHashes[index])
}

function copyEdge(edge: ProvenanceEdge): ProvenanceEdge {
  return { ...edge, inputArtifactHashes: [...edge.inputArtifactHashes] }
}

function sessionStorageKey(sessionId: string): string {
  return createHash('sha256').update(sessionId, 'utf8').digest('hex')
}

function storedBytes(record: StoredEvidenceRecord): Uint8Array {
  const bytes = Buffer.from(record.bytesBase64, 'base64')
  if (bytes.toString('base64') !== record.bytesBase64) {
    throw new CceError('journal-corrupt', 'Stored Artifact bytes are not canonical base64')
  }
  return new Uint8Array(bytes)
}

export class InMemoryEvidenceStore implements EvidenceStore {
  private readonly artifacts = new Map<ArtifactHash, StoredArtifact>()

  async put(artifact: Artifact, edge: ProvenanceEdge): Promise<void> {
    if (!artifact
      || !(artifact.bytes instanceof Uint8Array)
      || !isArtifactHash(artifact.hash)
      || !labelSetSchema.safeParse(artifact.labels).success
      || typeof artifact.producer !== 'string' || artifact.producer.length === 0
      || !provenanceEdgeSchema.safeParse(edge).success
      || !isArtifactHash(edge.artifactHash) || edge.artifactHash !== artifact.hash
      || edge.producer !== artifact.producer
      || typeof edge.contractId !== 'string' || edge.contractId.length === 0
      || !edge.inputArtifactHashes.every(isArtifactHash)) {
      throw new CceError('invalid-request', 'Invalid artifact or provenance edge')
    }
    if (sha256(artifact.bytes) !== artifact.hash) {
      throw new CceError('invalid-request', 'Artifact hash does not match its content')
    }

    const existing = this.artifacts.get(artifact.hash)
    if (existing) {
      if (!sameBytes(existing.bytes, artifact.bytes)
        || !sameLabels(existing.labels, artifact.labels)
        || existing.producer !== artifact.producer
        || !sameEdge(existing.edge, edge)) {
        throw new CceError('invalid-transition', 'Artifact hash conflicts with existing content')
      }
      return
    }

    this.artifacts.set(artifact.hash, {
      bytes: new Uint8Array(artifact.bytes),
      labels: { ...artifact.labels },
      producer: artifact.producer,
      edge: copyEdge(edge),
    })
  }

  async get(hash: ArtifactHash): Promise<Uint8Array | undefined> {
    const stored = this.artifacts.get(hash)
    return stored ? new Uint8Array(stored.bytes) : undefined
  }

  verify(hash: ArtifactHash, bytes: Uint8Array): boolean {
    return isArtifactHash(hash) && bytes instanceof Uint8Array && sha256(bytes) === hash
  }

  closure(hash: ArtifactHash, snapshot: CceSnapshot): readonly ArtifactHash[] {
    const visited = new Set<ArtifactHash>()
    const visit = (current: ArtifactHash): void => {
      if (visited.has(current)) return
      if (!own(snapshot.artifacts, current)) {
        throw new CceError('unknown-resource', 'Unknown artifact in provenance closure')
      }
      visited.add(current)
      for (const edge of own(snapshot.provenance, current) ?? []) {
        for (const input of edge.inputArtifactHashes) visit(input)
      }
    }
    visit(hash)
    return [...visited].sort()
  }

  deriveLabels(inputs: readonly ArtifactHash[], snapshot: CceSnapshot): LabelSet {
    if (inputs.length === 0) return { confidentiality: 0, integrity: 0 }
    let labels: LabelSet = { confidentiality: 0, integrity: 0 }
    for (let index = 0; index < inputs.length; index += 1) {
      const artifact = own(snapshot.artifacts, inputs[index]!)
      if (!artifact) throw new CceError('unknown-resource', 'Unknown artifact label input')
      labels = index === 0 ? { ...artifact.labels } : joinLabels(labels, artifact.labels)
    }
    return labels
  }

  validateAttestation(
    snapshot: CceSnapshot,
    command: Extract<CceCommand, { type: 'attestation.issue' }>,
    actor: PrincipalId,
    now: number,
  ): void {
    const parsed = commandSchema.safeParse(command)
    if (!parsed.success || parsed.data.type !== 'attestation.issue'
      || !Number.isInteger(now) || now < 0) {
      throw new CceError('invalid-request', 'Invalid attestation command or host time')
    }
    const value = parsed.data
    if (!own(snapshot.artifacts, value.artifactHash)) {
      throw new CceError('unknown-resource', 'Unknown attested artifact')
    }
    const contract = own(snapshot.contracts, value.contractId)
    if (!contract) throw new CceError('unknown-resource', 'Unknown attestation contract')
    if (contract.missionId !== value.missionId || contract.status !== 'submitted') {
      throw new CceError('invalid-transition', 'Attestation contract is not submitted in this mission')
    }
    const principal = own(snapshot.principals, actor)
    if (!principal) throw new CceError('not-live-principal', 'Unknown attestation issuer')
    if (principal.kind !== 'human' && principal.kind !== 'service') {
      throw new CceError('invalid-request', 'Attestation issuer must be a live human or service')
    }
    if (contract.submittedArtifactHash !== value.artifactHash) {
      throw new CceError('invalid-transition', 'Attestation must reference the Artifact submitted for this Contract')
    }
    const artifact = own(snapshot.artifacts, value.artifactHash)
    if (!artifact || !sameLabels(value.labels, artifact.labels)) {
      throw new CceError('label-denied', 'Attestation labels do not match the submitted Artifact')
    }
    if (value.expiresAt <= now) {
      throw new CceError('invalid-transition', 'Attestation has expired')
    }
  }
}

/** Session-scoped durable Artifact bytes backed by the host storage domain. */
export class StorageDomainEvidenceStore implements EvidenceStore {
  private readonly sessionKey: string
  private readonly table: ReturnType<CceEvidenceDomain['table']>
  private readonly memory = new InMemoryEvidenceStore()

  constructor(domain: CceEvidenceDomain, sessionId: string) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      throw new CceError('invalid-request', 'Evidence storage requires a root Session id')
    }
    this.sessionKey = sessionStorageKey(sessionId)
    this.table = domain.table('artifacts')
  }

  private key(hash: ArtifactHash): string {
    return `${this.sessionKey}${hash}`
  }

  /** Rehydrate referenced content and durably remove this Session's orphans. */
  async recover(snapshot: CceSnapshot): Promise<void> {
    const referenced = new Set(Object.keys(snapshot.artifacts))
    for (const [hashKey, metadata] of Object.entries(snapshot.artifacts)) {
      if (!isArtifactHash(hashKey) || metadata.hash !== hashKey) {
        throw new CceError('journal-corrupt', 'Invalid Artifact metadata in the CCE journal')
      }
      const edge = snapshot.provenance[hashKey]?.[0]
      if (edge === undefined) throw new CceError('journal-corrupt', 'Artifact provenance is missing')
      const stored = this.table.get(this.key(metadata.hash))
      if (stored === undefined) throw new CceError('journal-corrupt', 'Referenced Artifact content is missing')
      const bytes = storedBytes(stored)
      if (stored.sessionKey !== this.sessionKey
        || stored.hash !== metadata.hash
        || !sameLabels(stored.labels, metadata.labels)
        || stored.producer !== metadata.producer
        || !sameEdge(stored.edge, edge)
        || !this.memory.verify(metadata.hash, bytes)) {
        throw new CceError('journal-corrupt', 'Stored Artifact does not match its CCE journal metadata')
      }
      await this.memory.put({ ...metadata, bytes }, edge)
    }

    const prefix = this.sessionKey
    for (const key of this.table.keys()) {
      if (!key.startsWith(prefix) || key.length !== prefix.length + 64) continue
      const hash = key.slice(prefix.length)
      if (!referenced.has(hash)) await this.table.delete(key)
    }
  }

  async put(artifact: Artifact, edge: ProvenanceEdge): Promise<void> {
    await this.memory.put(artifact, edge)
    const bytesBase64 = Buffer.from(artifact.bytes).toString('base64')
    const record: StoredEvidenceRecord = {
      sessionKey: this.sessionKey,
      hash: artifact.hash,
      bytesBase64,
      labels: { ...artifact.labels },
      producer: artifact.producer,
      edge: { ...edge, inputArtifactHashes: [...edge.inputArtifactHashes] },
    }
    const key = this.key(artifact.hash)
    const existing = this.table.get(key)
    if (existing !== undefined) {
      if (existing.bytesBase64 !== record.bytesBase64
        || existing.sessionKey !== record.sessionKey
        || existing.hash !== record.hash
        || !sameLabels(existing.labels, record.labels)
        || existing.producer !== record.producer
        || !sameEdge(existing.edge, record.edge)) {
        throw new CceError('invalid-transition', 'Artifact hash conflicts with stored Session content')
      }
      return
    }
    await this.table.put(key, record)
  }

  async get(hash: ArtifactHash): Promise<Uint8Array | undefined> {
    const stored = this.table.get(this.key(hash))
    if (stored === undefined) return undefined
    const bytes = storedBytes(stored)
    if (stored.sessionKey !== this.sessionKey || stored.hash !== hash || !this.memory.verify(hash, bytes)) {
      throw new CceError('journal-corrupt', 'Stored Artifact content failed Session or SHA-256 validation')
    }
    return bytes
  }

  verify(hash: ArtifactHash, bytes: Uint8Array): boolean {
    return this.memory.verify(hash, bytes)
  }

  closure(hash: ArtifactHash, snapshot: CceSnapshot): readonly ArtifactHash[] {
    return this.memory.closure(hash, snapshot)
  }

  deriveLabels(inputs: readonly ArtifactHash[], snapshot: CceSnapshot): LabelSet {
    return this.memory.deriveLabels(inputs, snapshot)
  }

  validateAttestation(
    snapshot: CceSnapshot,
    command: Extract<CceCommand, { type: 'attestation.issue' }>,
    actor: PrincipalId,
    now: number,
  ): void {
    this.memory.validateAttestation(snapshot, command, actor, now)
  }
}

