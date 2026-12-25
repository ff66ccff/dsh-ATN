/**
 * VAF evidence graph and scoped read/search.
 *
 * Provenance closure is pure and deterministic. Evidence access evaluates the
 * policy before ranking candidates or reading bytes, then authorizes every
 * transitive input so a derivative cannot disclose an unreadable dependency.
 *
 * @module dsh-atn/vaf/evidence
 */

import {
  artifactHashSchema,
  canFlow,
  commandId,
  commandSchema,
  labelSetSchema,
  VafError,
  type ArtifactHash,
  type ArtifactMetadata,
  type LabelSet,
  type PrincipalId,
  type ProvenanceEdge,
  type VafCommand,
  type VafErrorCode,
  type VafSnapshot,
} from './protocol.ts'
import { evaluateCommand, evaluatePolicy } from './policy.ts'
import type { ArtifactStore } from './artifact-store.ts'

export interface EvidenceClosure {
  readonly rootHash: ArtifactHash
  readonly artifacts: readonly ArtifactMetadata[]
  readonly edges: readonly ProvenanceEdge[]
}

export interface EvidenceAccess {
  readonly principal: PrincipalId
  readonly labels: Readonly<LabelSet>
  readonly epoch?: number
}

export interface EvidenceContent {
  readonly artifact: ArtifactMetadata
  readonly bytes: Uint8Array
}

export interface EvidenceReadResult {
  readonly root: EvidenceContent
  readonly closure: readonly EvidenceContent[]
  readonly provenance: readonly ProvenanceEdge[]
}

export interface EvidenceSearchHit {
  readonly artifact: ArtifactMetadata
  readonly snippet: string
  readonly score: number
  readonly closure: EvidenceClosure
}

type ReadCommand = Extract<VafCommand, { type: 'artifact.read' }>
type SearchCommand = Extract<VafCommand, { type: 'artifact.search' }>
type ArtifactAuthorizer = (artifact: ArtifactMetadata) => void

const accessDenialCodes = new Set<VafErrorCode>([
  'not-live-principal',
  'epoch-stale',
  'capability-revoked',
  'capability-expired',
  'invalid-request',
  'label-denied',
  'capability-missing',
  'unknown-resource',
])

function invalidRequest(message: string): never {
  throw new VafError('invalid-request', message)
}

function corrupt(message: string): never {
  throw new VafError('journal-corrupt', message)
}

function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function compareHashes(left: ArtifactHash, right: ArtifactHash): number {
  return compareStrings(left, right)
}

function compareEdges(left: ProvenanceEdge, right: ProvenanceEdge): number {
  return compareHashes(left.artifactHash, right.artifactHash)
    || compareStrings(left.inputArtifactHashes.join(','), right.inputArtifactHashes.join(','))
    || (left.contractId < right.contractId ? -1 : left.contractId > right.contractId ? 1 : 0)
    || (left.producer < right.producer ? -1 : left.producer > right.producer ? 1 : 0)
    || left.at - right.at
}

function cloneArtifact(artifact: ArtifactMetadata): ArtifactMetadata {
  return { ...artifact, labels: { ...artifact.labels } }
}

function cloneEdge(edge: ProvenanceEdge): ProvenanceEdge {
  return { ...edge, inputArtifactHashes: [...edge.inputArtifactHashes] }
}

function assertHash(hash: string): asserts hash is ArtifactHash {
  if (!artifactHashSchema.safeParse(hash).success) invalidRequest('Invalid artifact hash')
}

function assertNow(now: number): void {
  if (!Number.isInteger(now) || now < 0) invalidRequest('Invalid evidence time')
}

function assertAccess(access: EvidenceAccess): void {
  if (access === null || typeof access !== 'object'
    || typeof access.principal !== 'string' || access.principal.length === 0
    || !labelSetSchema.safeParse(access.labels).success
    || (access.epoch !== undefined && (!Number.isInteger(access.epoch) || access.epoch < 0))) {
    invalidRequest('Invalid evidence access scope')
  }
}

function isVisible(artifact: ArtifactMetadata): boolean {
  return artifact.status === undefined || artifact.status === 'admitted' || artifact.status === 'verified'
}

/**
 * Return the unique transitive provenance closure for one artifact. Inputs are
 * emitted before their derivatives, with hash ordering breaking independent
 * branches. Missing inputs and cycles fail closed.
 */
function walkProvenanceClosure(
  snapshot: VafSnapshot,
  rootHash: ArtifactHash,
  authorize?: ArtifactAuthorizer,
): EvidenceClosure {
  assertHash(rootHash)
  const state = new Map<ArtifactHash, 'visiting' | 'done'>()
  const artifacts: ArtifactMetadata[] = []
  const edges: ProvenanceEdge[] = []

  const visit = (hash: ArtifactHash): void => {
    assertHash(hash)
    const status = state.get(hash)
    if (status === 'visiting') corrupt('Cycle in artifact provenance')
    if (status === 'done') return
    state.set(hash, 'visiting')

    const artifact = own(snapshot.artifacts, hash)
    if (artifact === undefined) throw new VafError('artifact-missing', 'Provenance artifact is missing')
    if (artifact.hash !== hash) corrupt('Provenance artifact hash does not match its record key')
    authorize?.(cloneArtifact(artifact))
    const artifactEdges = [...(own(snapshot.provenance, hash) ?? [])].sort(compareEdges)
    for (const edge of artifactEdges) {
      if (edge.artifactHash !== hash || edge.producer !== artifact.producer) {
        corrupt('Provenance edge does not match its artifact')
      }
      for (const input of [...edge.inputArtifactHashes].sort(compareHashes)) visit(input)
    }

    state.set(hash, 'done')
    artifacts.push(cloneArtifact(artifact))
    edges.push(...artifactEdges.map(cloneEdge))
  }

  visit(rootHash)
  return { rootHash, artifacts, edges }
}

/** Return a pure transitive provenance closure without applying policy. */
export function provenanceClosure(snapshot: VafSnapshot, rootHash: ArtifactHash): EvidenceClosure {
  return walkProvenanceClosure(snapshot, rootHash)
}

function artifactBelongsToMission(snapshot: VafSnapshot, hash: ArtifactHash, missionId: string): boolean {
  return (own(snapshot.provenance, hash) ?? []).some((edge) => (
    own(snapshot.contracts, edge.contractId)?.missionId === missionId
  ))
}

function deny(reasonCode: VafErrorCode | null, message: string): never {
  throw new VafError(reasonCode ?? 'capability-missing', message)
}

function snippet(text: string, offset: number, queryLength: number): string {
  const start = Math.max(0, offset - 40)
  const end = Math.min(text.length, offset + queryLength + 80)
  return text.slice(start, end)
}

function occurrences(text: string, query: string): { count: number; first: number } {
  let count = 0
  let first = -1
  let offset = 0
  while (offset <= text.length - query.length) {
    const found = text.indexOf(query, offset)
    if (found === -1) break
    if (first === -1) first = found
    count += 1
    offset = found + query.length
  }
  return { count, first }
}

/** Policy-enforced evidence access over an immutable journal view. */
export class Evidence {
  constructor(
    readonly snapshot: VafSnapshot,
    readonly store: ArtifactStore,
    readonly now: number,
  ) {
    assertNow(now)
  }

  /** Read one artifact together with its fully authorized provenance closure. */
  async read(command: ReadCommand, access: EvidenceAccess): Promise<EvidenceReadResult> {
    assertAccess(access)
    if (command === null || typeof command !== 'object' || command.type !== 'artifact.read') {
      invalidRequest('Expected an artifact.read command')
    }
    const parsed = commandSchema.safeParse(command)
    if (!parsed.success) invalidRequest('Invalid artifact.read command')
    const value = parsed.data as ReadCommand
    const receipt = evaluateCommand(this.snapshot, value, access.principal, this.now)
    if (!receipt.allowed) deny(receipt.reasonCode, 'Evidence read denied')
    this.assertEpoch(access)

    const rootArtifact = own(this.snapshot.artifacts, value.artifactHash)
    if (rootArtifact === undefined) throw new VafError('artifact-missing', 'Evidence artifact is missing')
    const closure = walkProvenanceClosure(this.snapshot, value.artifactHash, (artifact) => {
      this.authorizeArtifact(value, artifact, access)
    })
    const contents: EvidenceContent[] = []
    for (const artifact of closure.artifacts) {
      const bytes = await this.store.get(artifact.hash)
      if (bytes === undefined || !this.store.verify(artifact.hash, bytes)) {
        throw new VafError('artifact-missing', 'Evidence bytes are missing or corrupt')
      }
      contents.push({ artifact, bytes })
    }
    const root = contents.find((content) => content.artifact.hash === value.artifactHash)
    if (root === undefined) throw new VafError('artifact-missing', 'Evidence root is missing from its closure')
    return { root, closure: contents, provenance: closure.edges }
  }

  /** Search only authorized, mission-scoped evidence and return bounded hits. */
  async search(command: SearchCommand, access: EvidenceAccess): Promise<readonly EvidenceSearchHit[]> {
    assertAccess(access)
    if (command === null || typeof command !== 'object' || command.type !== 'artifact.search') {
      invalidRequest('Expected an artifact.search command')
    }
    const parsed = commandSchema.safeParse(command)
    if (!parsed.success) invalidRequest('Invalid artifact.search command')
    const value = parsed.data as SearchCommand
    const query = value.query.trim().toLowerCase()
    if (query.length === 0) invalidRequest('Artifact search query must not be empty')

    const receipt = evaluatePolicy(this.snapshot, {
      commandId: value.id,
      principal: access.principal,
      action: 'artifact.search',
      resource: value.missionId,
      labels: access.labels,
      epoch: access.epoch,
      missionId: value.missionId,
    }, this.now)
    if (!receipt.allowed) deny(receipt.reasonCode, 'Evidence search denied')

    const hits: EvidenceSearchHit[] = []
    for (const artifact of Object.values(this.snapshot.artifacts)) {
      if (!isVisible(artifact)
        || !artifactBelongsToMission(this.snapshot, artifact.hash, value.missionId)
        || !canFlow(artifact.labels, access.labels)) continue

      let closure: EvidenceClosure
      try {
        closure = walkProvenanceClosure(this.snapshot, artifact.hash, (item) => {
          this.authorizeArtifact(value, item, access)
        })
      } catch (error) {
        if (error instanceof VafError && accessDenialCodes.has(error.code)) continue
        throw error
      }

      const contents: EvidenceContent[] = []
      for (const item of closure.artifacts) {
        const bytes = await this.store.get(item.hash)
        if (bytes === undefined || !this.store.verify(item.hash, bytes)) {
          throw new VafError('artifact-missing', 'Evidence bytes are missing or corrupt')
        }
        contents.push({ artifact: item, bytes })
      }
      const root = contents.find((content) => content.artifact.hash === artifact.hash)
      if (root === undefined) throw new VafError('artifact-missing', 'Evidence root is missing from its closure')
      const text = new TextDecoder().decode(root.bytes)
      const match = occurrences(text.toLowerCase(), query)
      if (match.count === 0) continue
      hits.push({
        artifact: cloneArtifact(artifact),
        snippet: snippet(text, match.first, query.length),
        score: match.count,
        closure,
      })
    }

    hits.sort((left, right) => right.score - left.score || compareHashes(left.artifact.hash, right.artifact.hash))
    return hits.slice(0, value.limit ?? 20)
  }

  private assertEpoch(access: EvidenceAccess): void {
    if (access.epoch === undefined) return
    const principal = own(this.snapshot.principals, access.principal)
    if (principal === undefined) throw new VafError('not-live-principal', 'Evidence principal is not live')
    if (principal.epoch !== access.epoch) throw new VafError('epoch-stale', 'Evidence principal epoch is stale')
  }

  private authorizeArtifact(command: ReadCommand | SearchCommand, artifact: ArtifactMetadata, access: EvidenceAccess): void {
    if (!artifactBelongsToMission(this.snapshot, artifact.hash, command.missionId)) {
      throw new VafError('unknown-resource', 'Evidence belongs to another mission')
    }
    if (!canFlow(artifact.labels, access.labels)) {
      throw new VafError('label-denied', 'Evidence labels do not flow to the requested scope')
    }
    const read: ReadCommand = {
      type: 'artifact.read',
      id: commandId(command.id + ':closure:' + artifact.hash),
      at: command.at,
      missionId: command.missionId,
      artifactHash: artifact.hash,
    }
    const receipt = evaluateCommand(this.snapshot, read, access.principal, this.now)
    if (!receipt.allowed) deny(receipt.reasonCode, 'Evidence closure read denied')
  }
}
