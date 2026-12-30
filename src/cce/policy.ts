/**
 * Deterministic CCE capability and information-flow policy.
 *
 * Policy decisions are pure: callers append accepted commands to the journal,
 * while this module never mutates the snapshot it reads.
 *
 * @module dsh-atn/cce/policy
 */
import {
  CceError,
  canFlow,
  capabilitySchema,
  commandSchema,
  labelSetSchema,
  type Action,
  type Capability,
  type CceCommand,
  type CceErrorCode,
  type CceSnapshot,
  type CommandId,
  type LabelSet,
  type PolicyReceipt,
  type PrincipalId,
} from './protocol.ts'

export { canFlow, joinLabels } from './protocol.ts'

export const POLICY_VERSION = 'cce-policy-v1'

const hostActions = new Set<Action>([
  'principal.register',
  'capability.issue',
  'capability.revoke',
  'attestation.issue',
])

const actions = new Set<Action>([
  'principal.register',
  'mission.create',
  'contract.claim',
  'contract.submit',
  'artifact.read',
  'artifact.publish',
  'attestation.issue',
  'budget.reserve',
  'budget.settle',
  'capability.issue',
  'capability.revoke',
  'observe',
])

export interface PolicyRequest {
  readonly commandId: CommandId
  readonly principal: PrincipalId
  readonly action: Action
  readonly resource: string
  readonly labels: Readonly<LabelSet>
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

/** True when child attenuates every constrained dimension of parent. */
export function isCapabilitySubset(child: Capability, parent: Capability): boolean {
  if (!capabilitySchema.safeParse(child).success || !capabilitySchema.safeParse(parent).success) return false
  if (child.id.length === 0 || parent.id.length === 0 || child.id === parent.id) return false
  if (child.parentId !== parent.id || child.principal !== parent.principal || child.action !== parent.action) return false
  if (!resourceScopeIsSubset(child.resource, parent.resource)) return false
  if (child.labels.confidentiality < parent.labels.confidentiality) return false
  if (child.labels.integrity > parent.labels.integrity) return false
  if (child.expiresAt > parent.expiresAt) return false
  return parent.caveats.every((caveat) => child.caveats.includes(caveat))
}

/** Throw the stable policy error when a delegation would expand its parent. */
export function validateDelegation(child: Capability, parent: Capability): void {
  if (!isCapabilitySubset(child, parent)) {
    throw new CceError('invalid-request', 'Delegation must attenuate the parent capability')
  }
}

function makeReceipt(
  request: PolicyRequest,
  epoch: number,
  reasonCode: CceErrorCode | null,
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

function assertRequest(request: PolicyRequest, now: number): void {
  if (!request || typeof request !== 'object'
    || typeof request.commandId !== 'string' || request.commandId.length === 0
    || typeof request.principal !== 'string' || request.principal.length === 0
    || !actions.has(request.action)
    || typeof request.resource !== 'string' || request.resource.length === 0 || request.resource.includes('*')
    || !labelSetSchema.safeParse(request.labels).success
    || !Number.isInteger(now) || now < 0) {
    throw new CceError('invalid-request', 'Invalid policy request')
  }
}

function capabilityDenial(
  snapshot: CceSnapshot,
  capability: Capability,
  now: number,
): CceErrorCode | null {
  const seen = new Set<string>()
  let current: Capability | undefined = capability
  while (current !== undefined) {
    if (seen.has(current.id)) return 'capability-missing'
    seen.add(current.id)
    const principal = Object.hasOwn(snapshot.principals, current.principal)
      ? snapshot.principals[current.principal]
      : undefined
    if (!principal) return 'not-live-principal'
    if (current.epoch !== principal.epoch) return 'epoch-stale'
    const revokedEpoch = Object.hasOwn(snapshot.revokedCapabilities, current.id)
      ? snapshot.revokedCapabilities[current.id]
      : undefined
    if (revokedEpoch !== undefined && revokedEpoch >= current.epoch) return 'capability-revoked'
    if (current.expiresAt <= now) return 'capability-expired'
    if (current.parentId === undefined) return null
    const parent: Capability | undefined = Object.hasOwn(snapshot.capabilities, current.parentId)
      ? snapshot.capabilities[current.parentId]
      : undefined
    if (!parent) return 'capability-missing'
    current = parent
  }
  return 'capability-missing'
}

const denialPriority: readonly CceErrorCode[] = [
  'epoch-stale',
  'capability-revoked',
  'capability-expired',
  'label-denied',
]

/** Evaluate one concrete action at a host-supplied time without changing state. */
export function evaluatePolicy(
  snapshot: CceSnapshot,
  request: PolicyRequest,
  now: number,
): PolicyReceipt {
  assertRequest(request, now)
  const principal = snapshot.principals[request.principal]
  if (!principal) return makeReceipt(request, 0, 'not-live-principal', now)

  if (hostActions.has(request.action)) {
    const hostKind = principal.kind === 'human' || principal.kind === 'service'
    return makeReceipt(request, principal.epoch, hostKind ? null : 'invalid-request', now)
  }

  const candidates = Object.values(snapshot.capabilities)
    .filter((capability) => capability.principal === request.principal
      && capability.action === request.action
      && resourceMatches(capability.resource, request.resource))
    .sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0)

  if (candidates.length === 0) return makeReceipt(request, principal.epoch, 'capability-missing', now)

  const denials = new Set<CceErrorCode>()
  for (const capability of candidates) {
    const denial = capabilityDenial(snapshot, capability, now)
    if (denial) {
      denials.add(denial)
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

function commandResource(command: CceCommand): string {
  switch (command.type) {
    case 'principal.register':
      return command.principal.id
    case 'mission.create':
      return command.missionId
    case 'contract.claim':
    case 'contract.submit':
      return command.contractId
    case 'artifact.publish':
    case 'attestation.issue':
      return command.artifactHash
    case 'budget.reserve':
      return command.contractId ?? command.missionId
    case 'budget.settle':
      return command.reservationId
    case 'capability.issue':
      return command.capability.id
    case 'capability.revoke':
      return command.capabilityId
  }
}

function commandLabels(command: CceCommand): LabelSet {
  if (command.type === 'artifact.publish' || command.type === 'attestation.issue') return command.labels
  return { confidentiality: 0, integrity: 0 }
}

function decideCapabilityIssue(
  snapshot: CceSnapshot,
  command: Extract<CceCommand, { type: 'capability.issue' }>,
  actor: PrincipalId,
  base: PolicyReceipt,
  now: number,
): PolicyReceipt {
  const capability = command.capability
  const target = snapshot.principals[capability.principal]
  if (!target) return { ...base, allowed: false, reasonCode: 'not-live-principal' }
  if (capability.epoch !== target.epoch) return { ...base, allowed: false, reasonCode: 'epoch-stale' }
  if (capability.issuer !== actor) return { ...base, allowed: false, reasonCode: 'invalid-request' }
  if (snapshot.capabilities[capability.id]) return { ...base, allowed: false, reasonCode: 'invalid-transition' }
  if (!isValidResourceScope(capability.resource)) return { ...base, allowed: false, reasonCode: 'invalid-request' }

  if (capability.parentId !== undefined) {
    const parent = snapshot.capabilities[capability.parentId]
    if (!parent) return { ...base, allowed: false, reasonCode: 'capability-missing' }
    const parentDenial = capabilityDenial(snapshot, parent, now)
    if (parentDenial) return { ...base, allowed: false, reasonCode: parentDenial }
    if (!isCapabilitySubset(capability, parent)) return { ...base, allowed: false, reasonCode: 'invalid-request' }
  }

  return base
}

function decideCapabilityRevoke(
  snapshot: CceSnapshot,
  command: Extract<CceCommand, { type: 'capability.revoke' }>,
  base: PolicyReceipt,
): PolicyReceipt {
  const capability = snapshot.capabilities[command.capabilityId]
  if (!capability) return { ...base, allowed: false, reasonCode: 'capability-missing' }
  if (command.epoch < capability.epoch) return { ...base, allowed: false, reasonCode: 'epoch-stale' }
  return base
}

/** Map a validated command to its policy action and evaluate it without side effects. */
export function evaluateCommand(
  snapshot: CceSnapshot,
  command: CceCommand,
  principal: PrincipalId,
  now: number,
): PolicyReceipt {
  if (!commandSchema.safeParse(command).success) {
    throw new CceError('invalid-request', 'Invalid CCE command')
  }

  const request: PolicyRequest = {
    commandId: command.id,
    principal,
    action: command.type,
    resource: commandResource(command),
    labels: commandLabels(command),
  }
  const base = evaluatePolicy(snapshot, request, now)
  if (!base.allowed) return base

  if (command.type === 'capability.issue') return decideCapabilityIssue(snapshot, command, principal, base, now)
  if (command.type === 'capability.revoke') return decideCapabilityRevoke(snapshot, command, base)
  return base
}

/** Pure policy facade; now must come from the host clock, never command.at. */
export class Policy {
  constructor(
    readonly snapshot: CceSnapshot,
    readonly now: number,
  ) {}

  decide(request: PolicyRequest): PolicyReceipt {
    return evaluatePolicy(this.snapshot, request, this.now)
  }

  decideCommand(command: CceCommand, principal: PrincipalId): PolicyReceipt {
    return evaluateCommand(this.snapshot, command, principal, this.now)
  }
}
