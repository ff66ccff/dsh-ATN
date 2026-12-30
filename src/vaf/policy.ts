/**
 * Deterministic VAF capability, delegation, and information-flow policy.
 *
 * Policy evaluation is pure: it never mutates the journal snapshot and never
 * creates capabilities. Callers append accepted commands to the journal.
 *
 * @module dsh-atn/vaf/policy
 */

import {
  actions as protocolActions,
  artifactPublishLabels,
  canFlow,
  capabilitySchema,
  commandSchema,
  joinLabels,
  labelSetSchema,
  VafError,
  type Action,
  type Capability,
  type CommandId,
  type LabelSet,
  type PrincipalId,
  type VafCommand,
  type VafErrorCode,
  type VafSnapshot,
} from './protocol.ts'

export { artifactPublishLabels, canFlow, joinLabels } from './protocol.ts'

export const POLICY_VERSION = 'vaf-policy-v1'

const protocolActionSet = new Set<Action>(protocolActions)

const hostActions = new Set<Action>([
  'principal.register',
  'capability.issue',
  'capability.revoke',
])

export interface PolicyRequest {
  readonly commandId: CommandId
  readonly principal: PrincipalId
  readonly action: Action
  readonly resource: string
  readonly labels: Readonly<LabelSet>
  readonly epoch?: number
  readonly missionId?: string
  readonly contractId?: string
  readonly artifactHash?: string
}

export interface PolicyReceipt {
  readonly id: string
  readonly commandId: CommandId
  readonly principal: PrincipalId
  readonly action: Action
  readonly resource: string
  readonly allowed: boolean
  readonly reasonCode: VafErrorCode | null
  readonly policyVersion: string
  readonly epoch: number
  readonly decidedAt: number
}

type CapabilitySource = VafSnapshot | Readonly<Record<string, Capability>>

interface ScopeNode {
  readonly exact: Capability[]
  readonly prefix: Capability[]
  readonly children: Map<string, ScopeNode>
}

function createScopeNode(): ScopeNode {
  return { exact: [], prefix: [], children: new Map() }
}

function isSnapshot(source: CapabilitySource): source is VafSnapshot {
  return 'capabilities' in source && 'principals' in source && 'eventCount' in source
}

function compareCapabilityIds(left: Capability, right: Capability): number {
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}

function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

/** Return whether a scope is a concrete resource or a non-global prefix:* scope. */
export function isValidResourceScope(scope: string): boolean {
  if (typeof scope !== 'string' || scope.length === 0) return false
  if (!scope.includes('*')) return true
  return scope.length > 2 && scope.endsWith(':*') && scope.indexOf('*') === scope.length - 1
}

/** Match a concrete resource against an exact or prefix:* capability scope. */
export function resourceMatches(scope: string, resource: string): boolean {
  if (!isValidResourceScope(scope)) return false
  if (typeof resource !== 'string' || resource.length === 0 || resource.includes('*')) return false
  if (!scope.endsWith(':*')) return scope === resource
  return resource.startsWith(scope.slice(0, -1))
}

function resourceScopeIsSubset(child: string, parent: string): boolean {
  if (!isValidResourceScope(child) || !isValidResourceScope(parent)) return false
  if (child === parent) return true
  if (!parent.endsWith(':*')) return false
  return child.startsWith(parent.slice(0, -1))
}

/**
 * Index capabilities by principal/action and a character trie of resource
 * scopes. Exact and prefix candidates are returned in stable id order.
 */
export class CapabilityIndex {
  private readonly byId = new Map<string, Capability>()
  private readonly byPrincipalAction = new Map<string, ScopeNode>()

  constructor(source: CapabilitySource) {
    const capabilities = isSnapshot(source) ? source.capabilities : source
    for (const capability of Object.values(capabilities)) this.add(capability)
  }

  static fromSnapshot(snapshot: VafSnapshot): CapabilityIndex {
    return new CapabilityIndex(snapshot)
  }

  get size(): number {
    return this.byId.size
  }

  get(id: string): Capability | undefined {
    return this.byId.get(id)
  }

  values(): readonly Capability[] {
    return [...this.byId.values()].sort(compareCapabilityIds)
  }

  find(principal: PrincipalId, action: Action, resource: string): readonly Capability[] {
    if (typeof resource !== 'string' || resource.length === 0 || resource.includes('*')) return []
    const root = this.byPrincipalAction.get(JSON.stringify([principal, action]))
    if (root === undefined) return []
    const matches: Capability[] = []
    let node: ScopeNode | undefined = root
    for (const character of resource) {
      node = node.children.get(character)
      if (node === undefined) break
      matches.push(...node.prefix)
    }
    if (node !== undefined) matches.push(...node.exact)
    return matches.sort(compareCapabilityIds)
  }

  candidates(principal: PrincipalId, action: Action, resource: string): readonly Capability[] {
    return this.find(principal, action, resource)
  }

  private add(capability: Capability): void {
    this.byId.set(capability.id, capability)
    if (!isValidResourceScope(capability.resource)) return
    const key = JSON.stringify([capability.principal, capability.action])
    let root = this.byPrincipalAction.get(key)
    if (root === undefined) {
      root = createScopeNode()
      this.byPrincipalAction.set(key, root)
    }
    const prefix = capability.resource.endsWith(':*')
    const scope = prefix ? capability.resource.slice(0, -1) : capability.resource
    let node = root
    for (const character of scope) {
      let child = node.children.get(character)
      if (child === undefined) {
        child = createScopeNode()
        node.children.set(character, child)
      }
      node = child
    }
    if (prefix) node.prefix.push(capability)
    else node.exact.push(capability)
  }
}

/** True when child attenuates every constrained dimension of parent. */
export function isCapabilitySubset(child: Capability, parent: Capability): boolean {
  if (!capabilitySchema.safeParse(child).success || !capabilitySchema.safeParse(parent).success) return false
  if (child.id.length === 0 || parent.id.length === 0 || child.id === parent.id) return false
  if (child.parentId !== parent.id) return false
  if (child.issuer !== parent.principal) return false
  if (child.action !== parent.action) return false
  if (!resourceScopeIsSubset(child.resource, parent.resource)) return false
  if (!canFlow(parent.labels, child.labels)) return false
  if (child.expiresAt > parent.expiresAt) return false
  const childCaveats = new Set(child.caveats)
  return parent.caveats.every((caveat) => childCaveats.has(caveat))
}

/** Throw the stable policy error when a delegation would expand its parent. */
export function validateDelegation(child: Capability, parent: Capability): void {
  if (!isCapabilitySubset(child, parent)) {
    throw new VafError('invalid-request', 'Delegation must attenuate the parent capability')
  }
}


function makeReceipt(
  request: PolicyRequest,
  epoch: number,
  reasonCode: VafErrorCode | null,
  now: number,
): PolicyReceipt {
  return {
    id: `policy-${request.commandId}`,
    commandId: request.commandId,
    principal: request.principal,
    action: request.action,
    resource: request.resource,
    allowed: reasonCode === null,
    reasonCode,
    policyVersion: POLICY_VERSION,
    epoch,
    decidedAt: now,
  }
}

function assertNow(now: number): void {
  if (!Number.isInteger(now) || now < 0) throw new VafError('invalid-request', 'Invalid policy time')
}

function assertPrincipal(principal: PrincipalId): void {
  if (typeof principal !== 'string' || principal.length === 0) {
    throw new VafError('invalid-request', 'Invalid policy principal')
  }
}

function assertRequest(request: PolicyRequest, now: number): void {
  assertNow(now)
  if (request === null || typeof request !== 'object'
    || typeof request.commandId !== 'string' || request.commandId.length === 0
    || typeof request.principal !== 'string' || request.principal.length === 0
    || !protocolActionSet.has(request.action)
    || typeof request.resource !== 'string' || request.resource.length === 0 || request.resource.includes('*')
    || !labelSetSchema.safeParse(request.labels).success
    || (request.missionId !== undefined && (typeof request.missionId !== 'string' || request.missionId.length === 0))
    || (request.contractId !== undefined && (typeof request.contractId !== 'string' || request.contractId.length === 0))
    || (request.artifactHash !== undefined && (typeof request.artifactHash !== 'string' || request.artifactHash.length === 0))
    || (request.epoch !== undefined && (!Number.isInteger(request.epoch) || request.epoch < 0))) {
    throw new VafError('invalid-request', 'Invalid policy request')
  }
}

function capabilityDenial(
  snapshot: VafSnapshot,
  capability: Capability,
  now: number,
): VafErrorCode | null {
  const seen = new Set<string>()
  let current: Capability | undefined = capability
  while (current !== undefined) {
    if (seen.has(current.id)) return 'capability-missing'
    seen.add(current.id)
    if (own(snapshot.capabilities, current.id) !== current) return 'capability-missing'
    if (!capabilitySchema.safeParse(current).success) return 'invalid-request'
    const principal = own(snapshot.principals, current.principal)
    if (principal === undefined) return 'not-live-principal'
    if (current.epoch !== principal.epoch) return 'epoch-stale'
    if (current.status === 'revoked') return 'capability-revoked'
    const revokedEpoch = own(snapshot.revokedCapabilities, current.id)
    if (revokedEpoch !== undefined && revokedEpoch >= current.epoch) return 'capability-revoked'
    if (current.status === 'expired' || current.expiresAt <= now) return 'capability-expired'
    if (current.status === 'issued') return 'capability-missing'
    if (current.parentId === undefined) return null
    const parent: Capability | undefined = own(snapshot.capabilities, current.parentId)
    if (parent === undefined) return 'capability-missing'
    if (!isCapabilitySubset(current, parent)) return 'invalid-request'
    current = parent
  }
  return 'capability-missing'
}

function isRecognizedCaveat(caveat: string): boolean {
  if (caveat.startsWith('mission:')) return caveat.length > 'mission:'.length
  if (caveat.startsWith('contract:')) return caveat.length > 'contract:'.length
  if (caveat.startsWith('artifact:') && /^[0-9a-f]{64}$/.test(caveat.slice('artifact:'.length))) return true
  return caveat.includes(':') && isValidResourceScope(caveat) && !caveat.endsWith(':*')
}

function caveatsMatch(capability: Capability, request: PolicyRequest): boolean {
  for (const caveat of capability.caveats) {
    if (!isRecognizedCaveat(caveat)) return false
    if (caveat.startsWith('mission:')) {
      if (request.missionId !== caveat.slice('mission:'.length)) return false
      continue
    }
    if (caveat.startsWith('contract:')) {
      if (request.contractId !== caveat.slice('contract:'.length)) return false
      continue
    }
    if (caveat.startsWith('artifact:')) {
      const hash = caveat.slice('artifact:'.length)
      if (/^[0-9a-f]{64}$/.test(hash)) {
        if (request.artifactHash !== hash) return false
        continue
      }
    }
    if (caveat.includes(':') && isValidResourceScope(caveat) && !caveat.endsWith(':*')) {
      if (request.resource !== caveat) return false
      continue
    }
    return false
  }
  return true
}

const denialPriority: readonly VafErrorCode[] = [
  'not-live-principal',
  'epoch-stale',
  'capability-revoked',
  'capability-expired',
  'invalid-request',
  'label-denied',
  'capability-missing',
]

/** Evaluate one concrete action at a host-supplied time without changing state. */
export function evaluatePolicy(
  snapshot: VafSnapshot,
  request: PolicyRequest,
  now: number,
  index: CapabilityIndex = new CapabilityIndex(snapshot),
): PolicyReceipt {
  assertRequest(request, now)
  const principal = own(snapshot.principals, request.principal)
  if (principal === undefined) return makeReceipt(request, 0, 'not-live-principal', now)
  if (request.epoch !== undefined && request.epoch !== principal.epoch) {
    return makeReceipt(request, principal.epoch, 'epoch-stale', now)
  }

  if (hostActions.has(request.action)) {
    const allowed = principal.kind === 'human' || principal.kind === 'service'
    return makeReceipt(request, principal.epoch, allowed ? null : 'invalid-request', now)
  }

  const candidates = index.find(request.principal, request.action, request.resource)
  if (candidates.length === 0) return makeReceipt(request, principal.epoch, 'capability-missing', now)

  const denials = new Set<VafErrorCode>()
  for (const capability of candidates) {
    const denial = capabilityDenial(snapshot, capability, now)
    if (denial !== null) {
      denials.add(denial)
      continue
    }
    if (!caveatsMatch(capability, request)) {
      denials.add('invalid-request')
      continue
    }
    if (!canFlow(capability.labels, request.labels)) {
      denials.add('label-denied')
      continue
    }
    return makeReceipt(request, principal.epoch, null, now)
  }

  for (const code of denialPriority) {
    if (denials.has(code)) return makeReceipt(request, principal.epoch, code, now)
  }
  return makeReceipt(request, principal.epoch, 'capability-missing', now)
}


function commandResource(command: VafCommand): string {
  switch (command.type) {
    case 'principal.register':
      return command.principal.id
    case 'mission.create':
    case 'mission.pause':
    case 'mission.resume':
    case 'mission.cancel':
      return command.missionId
    case 'contract.create':
      return command.contract.id
    case 'contract.claim':
    case 'contract.submit':
    case 'contract.fail':
    case 'contract.reopen':
      return command.contractId
    case 'artifact.publish':
    case 'artifact.read':
    case 'attestation.issue':
      return command.artifactHash
    case 'artifact.search':
      return command.missionId
    case 'budget.reserve':
      return command.contractId ?? command.missionId
    case 'budget.settle':
      return command.reservationId
    case 'capability.issue':
      return command.capability.id
    case 'capability.revoke':
      return command.capabilityId
    case 'agent.spawn':
    case 'agent.wake':
    case 'workflow.propose':
    case 'workflow.approve':
      return command.missionId
  }
}

interface CommandLabels {
  readonly labels: LabelSet
  readonly reasonCode: VafErrorCode | null
}

function commandLabels(snapshot: VafSnapshot, command: VafCommand): CommandLabels {
  if (command.type === 'artifact.read') {
    const artifact = own(snapshot.artifacts, command.artifactHash)
    return artifact === undefined
      ? { labels: { confidentiality: 0, integrity: 0 }, reasonCode: 'label-denied' }
      : { labels: artifact.labels, reasonCode: null }
  }
  if (command.type === 'artifact.publish') {
    try {
      return { labels: artifactPublishLabels(snapshot, command), reasonCode: null }
    } catch (error) {
      if (error instanceof VafError && error.code === 'label-denied') {
        return { labels: { confidentiality: 0, integrity: 0 }, reasonCode: 'label-denied' }
      }
      throw error
    }
  }
  if (command.type === 'attestation.issue') {
    const artifact = own(snapshot.artifacts, command.artifactHash)
    return artifact === undefined
      ? { labels: { confidentiality: 0, integrity: 0 }, reasonCode: 'label-denied' }
      : { labels: joinLabels(command.labels, artifact.labels), reasonCode: null }
  }
  return { labels: { confidentiality: 0, integrity: 0 }, reasonCode: null }
}

function decideCapabilityIssue(
  snapshot: VafSnapshot,
  command: Extract<VafCommand, { type: 'capability.issue' }>,
  actor: PrincipalId,
  now: number,
): PolicyReceipt {
  const capability = command.capability
  const request: PolicyRequest = {
    commandId: command.id,
    principal: actor,
    action: command.type,
    resource: capability.id,
    labels: { confidentiality: 0, integrity: 0 },
  }
  const issuer = own(snapshot.principals, actor)
  if (issuer === undefined) return makeReceipt(request, 0, 'not-live-principal', now)
  const target = own(snapshot.principals, capability.principal)
  if (target === undefined) return makeReceipt(request, issuer.epoch, 'not-live-principal', now)
  if (capability.epoch !== target.epoch) return makeReceipt(request, issuer.epoch, 'epoch-stale', now)
  if (capability.issuer !== actor) return makeReceipt(request, issuer.epoch, 'invalid-request', now)
  if (capability.id.length === 0) return makeReceipt(request, issuer.epoch, 'invalid-request', now)
  if (own(snapshot.capabilities, capability.id) !== undefined) return makeReceipt(request, issuer.epoch, 'invalid-transition', now)
  if (!isValidResourceScope(capability.resource)) return makeReceipt(request, issuer.epoch, 'invalid-request', now)
  if (!capability.caveats.every(isRecognizedCaveat)) return makeReceipt(request, issuer.epoch, 'invalid-request', now)
  if (capability.status === 'revoked') return makeReceipt(request, issuer.epoch, 'capability-revoked', now)
  if (capability.status === 'expired' || capability.expiresAt <= now) {
    return makeReceipt(request, issuer.epoch, 'capability-expired', now)
  }

  if (capability.parentId !== undefined) {
    const parent = own(snapshot.capabilities, capability.parentId)
    if (parent === undefined) return makeReceipt(request, issuer.epoch, 'capability-missing', now)
    if (parent.principal !== actor) return makeReceipt(request, issuer.epoch, 'invalid-request', now)
    const parentDenial = capabilityDenial(snapshot, parent, now)
    if (parentDenial !== null) return makeReceipt(request, issuer.epoch, parentDenial, now)
    if (!isCapabilitySubset(capability, parent)) return makeReceipt(request, issuer.epoch, 'invalid-request', now)
  } else if (issuer.kind !== 'human' && issuer.kind !== 'service') {
    return makeReceipt(request, issuer.epoch, 'invalid-request', now)
  }

  return makeReceipt(request, issuer.epoch, null, now)
}

function decideCapabilityRevoke(
  snapshot: VafSnapshot,
  command: Extract<VafCommand, { type: 'capability.revoke' }>,
  actor: PrincipalId,
  now: number,
): PolicyReceipt {
  const request: PolicyRequest = {
    commandId: command.id,
    principal: actor,
    action: command.type,
    resource: command.capabilityId,
    labels: { confidentiality: 0, integrity: 0 },
  }
  const principal = own(snapshot.principals, actor)
  if (principal === undefined) return makeReceipt(request, 0, 'not-live-principal', now)
  if (command.capabilityId.length === 0) return makeReceipt(request, principal.epoch, 'invalid-request', now)
  const capability = own(snapshot.capabilities, command.capabilityId)
  if (capability === undefined) return makeReceipt(request, principal.epoch, 'capability-missing', now)
  const host = principal.kind === 'human' || principal.kind === 'service'
  if (!host && capability.principal !== actor && capability.issuer !== actor) {
    return makeReceipt(request, principal.epoch, 'invalid-request', now)
  }
  if (command.epoch < capability.epoch) return makeReceipt(request, principal.epoch, 'epoch-stale', now)
  return makeReceipt(request, principal.epoch, null, now)
}

/** Map a validated command to its policy action and evaluate it without side effects. */
export function evaluateCommand(
  snapshot: VafSnapshot,
  command: VafCommand,
  principal: PrincipalId,
  now: number,
  index: CapabilityIndex = new CapabilityIndex(snapshot),
): PolicyReceipt {
  const parsed = commandSchema.safeParse(command)
  if (!parsed.success) throw new VafError('invalid-request', 'Invalid VAF command')
  assertNow(now)
  assertPrincipal(principal)
  const value = parsed.data
  if (value.id.length === 0) throw new VafError('invalid-request', 'Invalid VAF command id')
  if (value.type === 'capability.issue') return decideCapabilityIssue(snapshot, value, principal, now)
  if (value.type === 'capability.revoke') return decideCapabilityRevoke(snapshot, value, principal, now)

  const request: PolicyRequest = {
    commandId: value.id,
    principal,
    action: value.type,
    resource: commandResource(value),
    labels: { confidentiality: 0, integrity: 0 },
    missionId: 'missionId' in value ? value.missionId : undefined,
    contractId: 'contractId' in value ? value.contractId : undefined,
    artifactHash: 'artifactHash' in value ? value.artifactHash : undefined,
  }
  assertRequest(request, now)
  const preauthorized = evaluatePolicy(snapshot, {
    ...request,
    labels: { confidentiality: Number.MAX_SAFE_INTEGER, integrity: 0 },
  }, now, index)
  if (!preauthorized.allowed) return preauthorized
  const actor = own(snapshot.principals, principal)
  if (actor === undefined) return makeReceipt(request, 0, 'not-live-principal', now)
  const labels = commandLabels(snapshot, value)
  if (labels.reasonCode !== null) return makeReceipt(request, actor.epoch, labels.reasonCode, now)
  return evaluatePolicy(snapshot, { ...request, labels: labels.labels }, now, index)
}

/** Pure policy facade; now must come from the host clock, never command.at. */
export class Policy {
  readonly index: CapabilityIndex

  constructor(
    readonly snapshot: VafSnapshot,
    readonly now: number,
  ) {
    assertNow(now)
    this.index = new CapabilityIndex(snapshot)
  }

  decide(request: PolicyRequest): PolicyReceipt {
    return evaluatePolicy(this.snapshot, request, this.now, this.index)
  }

  decideCommand(command: VafCommand, principal: PrincipalId): PolicyReceipt {
    return evaluateCommand(this.snapshot, command, principal, this.now, this.index)
  }
}
