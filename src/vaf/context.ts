/**
 * Deterministic minimal VAF context compiler.
 *
 * The compiler accepts already-authorized evidence candidates, filters them by
 * acceptance, visibility, and label flow, treats each provenance closure as an
 * atomic unit, deduplicates shared inputs, and never exceeds its token budget.
 *
 * @module dsh-atn/vaf/context
 */

import {
  artifactHashSchema,
  artifactMetadataSchema,
  canFlow,
  contractSchema,
  labelSetSchema,
  missionSchema,
  VafError,
  type ArtifactHash,
  type ArtifactMetadata,
  type Contract,
  type LabelSet,
  type Mission,
} from './protocol.ts'

export interface ContextArtifact {
  readonly artifact: ArtifactMetadata
  readonly text: string
}

export interface ContextCandidate {
  readonly rootHash: ArtifactHash
  readonly closure: readonly ContextArtifact[]
  readonly relevance: number
  readonly accepted: boolean
}

export interface ContextRequest {
  readonly mission: Mission
  readonly contract: Contract
  readonly labels: Readonly<LabelSet>
  readonly tokenBudget: number
  readonly candidates: readonly ContextCandidate[]
}

export interface CompiledContext {
  readonly text: string
  readonly tokenCount: number
  readonly truncated: boolean
  readonly included: readonly ArtifactHash[]
  readonly omitted: readonly ArtifactHash[]
  readonly labels: LabelSet
}

function invalidRequest(message: string): never {
  throw new VafError('invalid-request', message)
}

/** Conservative deterministic estimate: one token per three UTF-8 bytes. */
export function estimateTokens(text: string): number {
  if (typeof text !== 'string') invalidRequest('Context text must be a string')
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 3)
}

function compareHashes(left: ArtifactHash, right: ArtifactHash): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function isVisible(artifact: ArtifactMetadata): boolean {
  return artifact.status === undefined || artifact.status === 'admitted' || artifact.status === 'verified'
}

function assertRequest(request: ContextRequest): void {
  if (request === null || typeof request !== 'object'
    || !Number.isInteger(request.tokenBudget) || request.tokenBudget <= 0
    || !labelSetSchema.safeParse(request.labels).success
    || !missionSchema.safeParse(request.mission).success
    || !contractSchema.safeParse(request.contract).success
    || request.contract.missionId !== request.mission.id
    || !Array.isArray(request.candidates)) {
    invalidRequest('Invalid context request')
  }

  for (const candidate of request.candidates) {
    if (candidate === null || typeof candidate !== 'object'
      || !artifactHashSchema.safeParse(candidate.rootHash).success
      || !Array.isArray(candidate.closure) || candidate.closure.length === 0
      || !Number.isFinite(candidate.relevance) || candidate.relevance < 0
      || typeof candidate.accepted !== 'boolean') {
      invalidRequest('Invalid context candidate')
    }
    const seen = new Set<ArtifactHash>()
    let hasRoot = false
    for (const item of candidate.closure) {
      if (item === null || typeof item !== 'object'
        || !artifactMetadataSchema.safeParse(item.artifact).success
        || typeof item.text !== 'string'
        || seen.has(item.artifact.hash)) {
        invalidRequest('Invalid context closure')
      }
      seen.add(item.artifact.hash)
      if (item.artifact.hash === candidate.rootHash) hasRoot = true
    }
    if (!hasRoot) invalidRequest('Context closure must contain its root artifact')
  }
}

function baseContext(request: ContextRequest): string {
  return [
    'Mission: ' + request.mission.id,
    'Objective: ' + request.mission.objective,
    'Success criteria: ' + request.mission.successCriteria,
    'Constraints: ' + request.mission.constraints,
    'Contract: ' + request.contract.id,
    'Description: ' + request.contract.description,
    'Dependencies: ' + (request.contract.dependsOn.length === 0 ? 'none' : request.contract.dependsOn.join(', ')),
  ].join('\n')
}

function renderContext(base: string, artifacts: ReadonlyMap<ArtifactHash, ContextArtifact>): string {
  if (artifacts.size === 0) return base
  const lines = [base, '', 'Evidence:']
  for (const hash of [...artifacts.keys()].sort(compareHashes)) {
    const item = artifacts.get(hash)!
    lines.push(
      '[' + hash + '] confidentiality=' + item.artifact.labels.confidentiality
        + ' integrity=' + item.artifact.labels.integrity + ' producer=' + item.artifact.producer,
    )
    lines.push(item.text)
  }
  return lines.join('\n')
}

function sameArtifact(left: ContextArtifact, right: ContextArtifact): boolean {
  return left.text === right.text
    && left.artifact.producer === right.artifact.producer
    && left.artifact.status === right.artifact.status
    && left.artifact.labels.confidentiality === right.artifact.labels.confidentiality
    && left.artifact.labels.integrity === right.artifact.labels.integrity
}

/** Compile the smallest deterministic context that fits the requested budget. */
export function compileContext(request: ContextRequest): CompiledContext {
  assertRequest(request)
  const labels = { ...request.labels }
  const eligible = request.candidates.filter((candidate) => (
    candidate.accepted
    && candidate.closure.every((item) => isVisible(item.artifact) && canFlow(item.artifact.labels, labels))
  )).sort((left, right) => right.relevance - left.relevance || compareHashes(left.rootHash, right.rootHash))

  const base = baseContext(request)
  if (estimateTokens(base) > request.tokenBudget) {
    return {
      text: '',
      tokenCount: 0,
      truncated: true,
      included: [],
      omitted: eligible.map((candidate) => candidate.rootHash),
      labels,
    }
  }

  const selected = new Map<ArtifactHash, ContextArtifact>()
  const included: ArtifactHash[] = []
  const omitted: ArtifactHash[] = []
  for (const candidate of eligible) {
    const tentative = new Map(selected)
    for (const item of candidate.closure) {
      const existing = tentative.get(item.artifact.hash)
      if (existing !== undefined && !sameArtifact(existing, item)) {
        invalidRequest('Conflicting content for one artifact hash in context candidates')
      }
      tentative.set(item.artifact.hash, item)
    }
    if (estimateTokens(renderContext(base, tentative)) <= request.tokenBudget) {
      selected.clear()
      for (const [hash, item] of tentative) selected.set(hash, item)
      included.push(candidate.rootHash)
    } else {
      omitted.push(candidate.rootHash)
    }
  }

  const text = renderContext(base, selected)
  return {
    text,
    tokenCount: estimateTokens(text),
    truncated: omitted.length > 0,
    included,
    omitted,
    labels,
  }
}
