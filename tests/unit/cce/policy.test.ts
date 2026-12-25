/**
 * CCE policy tests: label lattice, capability attenuation, epochs, revocation,
 * expiry, stable receipts/errors, and side-effect-free rejection.
 *
 * @module dsh-atn/tests/unit/cce/policy
 */
import { strict as assert } from 'node:assert'
import test from 'node:test'
import {
  CceError,
  artifactHash,
  canFlow,
  commandId,
  contractId,
  emptySnapshot,
  joinLabels,
  missionId,
  principalId,
  type Capability,
  type CceCommand,
  type CceSnapshot,
  type PolicyReceipt,
  type Principal,
} from '../../../src/cce/protocol.ts'
import {
  POLICY_VERSION,
  Policy,
  evaluatePolicy,
  isCapabilitySubset,
  resourceMatches,
  validateDelegation,
  type PolicyRequest,
} from '../../../src/cce/policy.ts'

const host: Principal = {
  id: principalId('host'),
  kind: 'human',
  displayName: 'Host',
  epoch: 1,
}
const worker: Principal = {
  id: principalId('worker'),
  kind: 'agent',
  displayName: 'Worker',
  epoch: 2,
}
const service: Principal = {
  id: principalId('service'),
  kind: 'service',
  displayName: 'Service',
  epoch: 4,
}

function makeCapability(overrides: Partial<Capability> = {}): Capability {
  return {
    id: 'capability-1',
    issuer: host.id,
    principal: worker.id,
    action: 'artifact.read',
    resource: 'artifact:artifact-1',
    labels: { confidentiality: 1, integrity: 3 },
    expiresAt: 100,
    epoch: worker.epoch,
    caveats: ['mission-1'],
    ...overrides,
  }
}

function makeSnapshot(overrides: Partial<CceSnapshot> = {}): CceSnapshot {
  return {
    ...emptySnapshot(),
    principals: {
      [host.id]: host,
      [worker.id]: worker,
      [service.id]: service,
    },
    ...overrides,
  }
}

function makeRequest(overrides: Partial<PolicyRequest> = {}): PolicyRequest {
  return {
    commandId: commandId('command-1'),
    principal: worker.id,
    action: 'artifact.read',
    resource: 'artifact:artifact-1',
    labels: { confidentiality: 2, integrity: 2 },
    ...overrides,
  }
}

function issueCommand(capability: Capability): CceCommand {
  return {
    type: 'capability.issue',
    id: commandId('command-issue'),
    at: 10,
    capability,
  }
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child)
  }
  return value
}

test('policy exposes the specified label lattice', () => {
  const left = { confidentiality: 1, integrity: 4 }
  const right = { confidentiality: 3, integrity: 2 }
  assert.deepEqual(joinLabels(left, right), { confidentiality: 3, integrity: 2 })
  assert.deepEqual(joinLabels(right, left), joinLabels(left, right))
  assert.equal(canFlow({ confidentiality: 1, integrity: 3 }, { confidentiality: 2, integrity: 1 }), true)
  assert.equal(canFlow({ confidentiality: 1, integrity: 3 }, { confidentiality: 2, integrity: 4 }), false)
  assert.equal(canFlow({ confidentiality: 3, integrity: 1 }, { confidentiality: 2, integrity: 1 }), false)
})

test('resource matching accepts exact and prefix scopes but rejects global wildcards', () => {
  assert.equal(resourceMatches('artifact:1', 'artifact:1'), true)
  assert.equal(resourceMatches('artifact:1', 'artifact:2'), false)
  assert.equal(resourceMatches('artifact:*', 'artifact:1'), true)
  assert.equal(resourceMatches('artifact:*', 'artifact:nested:1'), true)
  assert.equal(resourceMatches('artifact:*', 'artifact-other:1'), false)
  for (const scope of ['', '*', ':*', '*:*', 'artifact:**', 'artifact:*:suffix']) {
    assert.equal(resourceMatches(scope, 'artifact:1'), false, scope)
  }
})

test('capability subset permits only same-principal attenuation', () => {
  const parent = makeCapability({ resource: 'artifact:*', caveats: ['mission-1', 'read-only'] })
  const child = makeCapability({
    id: 'capability-child',
    parentId: parent.id,
    resource: 'artifact:child:1',
    labels: { confidentiality: 4, integrity: 0 },
    expiresAt: 90,
    caveats: ['read-only', 'mission-1', 'child'],
  })
  assert.equal(isCapabilitySubset(child, parent), true)
  assert.equal(isCapabilitySubset({ ...child, resource: parent.resource }, parent), true)
  assert.equal(isCapabilitySubset({ ...child, expiresAt: parent.expiresAt }, parent), true)
})

test('capability subset rejects every expansion dimension', () => {
  const parent = makeCapability({ resource: 'artifact:*', caveats: ['mission-1'] })
  const child = makeCapability({
    id: 'capability-child',
    parentId: parent.id,
    resource: 'artifact:child:1',
    caveats: ['mission-1', 'child'],
  })
  const expanded: Capability[] = [
    { ...child, parentId: undefined },
    { ...child, parentId: child.id },
    { ...child, action: 'artifact.publish' },
    { ...child, principal: service.id },
    { ...child, resource: 'mission:*' },
    { ...child, labels: { confidentiality: 0, integrity: 1 } },
    { ...child, labels: { confidentiality: 1, integrity: 4 } },
    { ...child, expiresAt: 101 },
    { ...child, caveats: ['child'] },
  ]
  for (const candidate of expanded) assert.equal(isCapabilitySubset(candidate, parent), false)
})

test('validateDelegation throws a stable CceError without capability details', () => {
  const parent = makeCapability({ resource: 'artifact:*' })
  const child = makeCapability({ id: 'child', parentId: parent.id, resource: 'mission:*' })
  assert.throws(
    () => validateDelegation(child, parent),
    (error: unknown) => error instanceof CceError
      && error.name === 'CceError'
      && error.code === 'invalid-request'
      && error.details === undefined,
  )
})

test('allowed decisions return a complete stable PolicyReceipt', () => {
  const capability = makeCapability()
  const snapshot = makeSnapshot({ capabilities: { [capability.id]: capability } })
  const request = makeRequest()
  const receipt = evaluatePolicy(snapshot, request, 50)
  assert.deepEqual(receipt, {
    id: 'policy-command-1',
    commandId: request.commandId,
    principal: request.principal,
    action: request.action,
    resource: request.resource,
    allowed: true,
    reasonCode: null,
    policyVersion: POLICY_VERSION,
    epoch: worker.epoch,
    decidedAt: 50,
  } satisfies PolicyReceipt)
  assert.deepEqual(new Policy(snapshot, 50).decide(request), receipt)
})

test('label denial is stable and does not reveal hidden resources', () => {
  const capability = makeCapability()
  const snapshot = makeSnapshot({ capabilities: { [capability.id]: capability } })
  const denied = evaluatePolicy(snapshot, makeRequest({ labels: { confidentiality: 0, integrity: 2 } }), 50)
  assert.equal(denied.allowed, false)
  assert.equal(denied.reasonCode, 'label-denied')

  const hidden = evaluatePolicy(snapshot, makeRequest({ resource: 'artifact:hidden' }), 50)
  const unknown = evaluatePolicy(snapshot, makeRequest({ resource: 'unknown:resource' }), 50)
  assert.equal(hidden.reasonCode, 'capability-missing')
  assert.equal(unknown.reasonCode, hidden.reasonCode)
})

test('delegated capability cannot authorize requests denied by its parent', () => {
  const parent = makeCapability({ id: 'parent', resource: 'artifact:*', labels: { confidentiality: 3, integrity: 1 } })
  const child = makeCapability({
    id: 'child',
    parentId: parent.id,
    resource: 'artifact:child',
    labels: { confidentiality: 4, integrity: 0 },
  })
  const request = makeRequest({ resource: 'artifact:child', labels: { confidentiality: 3, integrity: 1 } })
  assert.equal(evaluatePolicy(makeSnapshot({ capabilities: { [parent.id]: parent } }), request, 50).allowed, true)
  assert.equal(evaluatePolicy(makeSnapshot({ capabilities: { [child.id]: child } }), request, 50).reasonCode, 'capability-missing')
  assert.equal(evaluatePolicy(makeSnapshot({ capabilities: { [parent.id]: parent, [child.id]: child } }), request, 50).allowed, true)
  assert.equal(evaluatePolicy(makeSnapshot({ capabilities: { [parent.id]: parent, [child.id]: child } }), makeRequest({
    resource: 'artifact:child', labels: { confidentiality: 2, integrity: 2 },
  }), 50).reasonCode, 'label-denied')
})

test('missing principals and missing capabilities use stable denial codes', () => {
  const snapshot = makeSnapshot()
  assert.equal(evaluatePolicy(snapshot, makeRequest(), 50).reasonCode, 'capability-missing')
  assert.equal(evaluatePolicy(snapshot, makeRequest({ principal: principalId('missing') }), 50).reasonCode, 'not-live-principal')
})

test('epoch mismatch rejects stale capabilities', () => {
  const capability = makeCapability({ epoch: 1 })
  const snapshot = makeSnapshot({ capabilities: { [capability.id]: capability } })
  const receipt = evaluatePolicy(snapshot, makeRequest(), 50)
  assert.equal(receipt.allowed, false)
  assert.equal(receipt.reasonCode, 'epoch-stale')
  assert.equal(receipt.epoch, worker.epoch)
})

test('revocation at or above capability epoch rejects; lower epoch does not', () => {
  const capability = makeCapability()
  const revoked = makeSnapshot({
    capabilities: { [capability.id]: capability },
    revokedCapabilities: { [capability.id]: capability.epoch },
  })
  assert.equal(evaluatePolicy(revoked, makeRequest(), 50).reasonCode, 'capability-revoked')

  const older = makeSnapshot({
    capabilities: { [capability.id]: capability },
    revokedCapabilities: { [capability.id]: capability.epoch - 1 },
  })
  assert.equal(evaluatePolicy(older, makeRequest(), 50).allowed, true)
})

test('capabilities expire at expiresAt and remain valid immediately before', () => {
  const capability = makeCapability({ expiresAt: 50 })
  const snapshot = makeSnapshot({ capabilities: { [capability.id]: capability } })
  assert.equal(evaluatePolicy(snapshot, makeRequest(), 49).allowed, true)
  assert.equal(evaluatePolicy(snapshot, makeRequest(), 50).reasonCode, 'capability-expired')
})

test('parent revocation, expiry, and epoch failure deny the full descendant lineage', () => {
  const parent = makeCapability({ id: 'parent', resource: 'artifact:*' })
  const child = makeCapability({ id: 'child', parentId: parent.id, resource: 'artifact:child' })
  const grandchild = makeCapability({ id: 'grandchild', parentId: child.id, resource: 'artifact:child' })
  const capabilities = { [parent.id]: parent, [child.id]: child, [grandchild.id]: grandchild }
  const request = makeRequest({ resource: 'artifact:child' })

  const revoked = makeSnapshot({
    capabilities,
    revokedCapabilities: { [parent.id]: parent.epoch },
  })
  assert.equal(evaluatePolicy(revoked, request, 50).reasonCode, 'capability-revoked')

  const expired = makeSnapshot({
    capabilities: { ...capabilities, [parent.id]: { ...parent, expiresAt: 50 } },
  })
  assert.equal(evaluatePolicy(expired, request, 50).reasonCode, 'capability-expired')

  const stale = makeSnapshot({
    capabilities: { ...capabilities, [parent.id]: { ...parent, epoch: 1 } },
  })
  assert.equal(evaluatePolicy(stale, request, 50).reasonCode, 'epoch-stale')

  const missingParent = makeSnapshot({ capabilities: { [grandchild.id]: grandchild } })
  assert.equal(evaluatePolicy(missingParent, request, 50).reasonCode, 'capability-missing')
})

test('cyclic capability lineage fails closed', () => {
  const first = makeCapability({ id: 'first', parentId: 'second' })
  const second = makeCapability({ id: 'second', parentId: 'first' })
  const snapshot = makeSnapshot({ capabilities: { [first.id]: first, [second.id]: second } })

  const receipt = evaluatePolicy(snapshot, makeRequest(), 50)
  assert.equal(receipt.allowed, false)
  assert.equal(receipt.reasonCode, 'capability-missing')
})

test('command timestamps cannot backdate authorization past expiry', () => {
  const capability = makeCapability({ action: 'artifact.publish', resource: 'artifact:*', expiresAt: 40 })
  const snapshot = makeSnapshot({ capabilities: { [capability.id]: capability } })
  const command: CceCommand = {
    type: 'artifact.publish',
    id: commandId('command-backdated'),
    at: 39,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    artifactHash: artifactHash('artifact:1'),
    labels: { confidentiality: 2, integrity: 2 },
  }
  assert.equal(new Policy(snapshot, 50).decideCommand(command, worker.id).reasonCode, 'capability-expired')
})

test('a valid capability wins over stale or revoked alternatives deterministically', () => {
  const stale = makeCapability({ id: 'a-stale', epoch: 1 })
  const valid = makeCapability({ id: 'b-valid' })
  const snapshot = makeSnapshot({ capabilities: { [stale.id]: stale, [valid.id]: valid } })
  assert.equal(evaluatePolicy(snapshot, makeRequest(), 50).allowed, true)

  const onlyStale = makeSnapshot({ capabilities: { [stale.id]: stale } })
  assert.equal(evaluatePolicy(onlyStale, makeRequest(), 50).reasonCode, 'epoch-stale')
})

test('host-only commands require a live human or service principal', () => {
  const snapshot = makeSnapshot()
  const policy = new Policy(snapshot, 10)
  const register: CceCommand = {
    type: 'principal.register',
    id: commandId('command-register'),
    at: 10,
    principal: { ...worker, id: principalId('worker-2') },
  }
  assert.equal(policy.decideCommand(register, host.id).allowed, true)
  assert.equal(policy.decideCommand(register, service.id).allowed, true)
  assert.equal(policy.decideCommand(register, worker.id).reasonCode, 'invalid-request')
  assert.equal(policy.decideCommand(register, principalId('missing')).reasonCode, 'not-live-principal')
})

test('attestation minting is host-only even with a matching agent capability', () => {
  const capability = makeCapability({ action: 'attestation.issue', resource: 'artifact:*' })
  const snapshot = makeSnapshot({ capabilities: { [capability.id]: capability } })
  const command: CceCommand = {
    type: 'attestation.issue',
    id: commandId('command-attestation'),
    at: 10,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    artifactHash: artifactHash('artifact:1'),
    verdict: 'accepted',
    labels: { confidentiality: 2, integrity: 2 },
    expiresAt: 100,
  }
  assert.equal(new Policy(snapshot, 10).decideCommand(command, host.id).allowed, true)
  assert.equal(new Policy(snapshot, 10).decideCommand(command, worker.id).reasonCode, 'invalid-request')
})

test('capability issuance validates live target, issuer, scope, and delegation', () => {
  const parent = makeCapability({ resource: 'artifact:*' })
  const snapshot = makeSnapshot({ capabilities: { [parent.id]: parent } })
  const policy = new Policy(snapshot, 10)
  const child = makeCapability({
    id: 'child',
    parentId: parent.id,
    resource: 'artifact:child',
    issuer: host.id,
  })
  assert.equal(policy.decideCommand(issueCommand(child), host.id).allowed, true)
  assert.equal(policy.decideCommand(issueCommand(child), worker.id).reasonCode, 'invalid-request')
  assert.equal(policy.decideCommand(issueCommand({ ...child, issuer: service.id }), host.id).reasonCode, 'invalid-request')
  assert.equal(policy.decideCommand(issueCommand({ ...child, principal: principalId('missing') }), host.id).reasonCode, 'not-live-principal')
  assert.equal(policy.decideCommand(issueCommand({ ...child, epoch: 1 }), host.id).reasonCode, 'epoch-stale')
  assert.equal(policy.decideCommand(issueCommand({ ...child, parentId: 'missing' }), host.id).reasonCode, 'capability-missing')
  assert.equal(policy.decideCommand(issueCommand({ ...child, resource: 'mission:*' }), host.id).reasonCode, 'invalid-request')
  assert.equal(policy.decideCommand(issueCommand({ ...child, resource: '*' }), host.id).reasonCode, 'invalid-request')
})

test('delegation cannot use a revoked, expired, or stale parent', () => {
  const parent = makeCapability({ resource: 'artifact:*', expiresAt: 20 })
  const child = makeCapability({ id: 'child', parentId: parent.id, resource: 'artifact:child', expiresAt: 15 })
  const command = issueCommand(child)
  const revoked = new Policy(makeSnapshot({
    capabilities: { [parent.id]: parent },
    revokedCapabilities: { [parent.id]: parent.epoch },
  }), 10)
  assert.equal(revoked.decideCommand(command, host.id).reasonCode, 'capability-revoked')

  const expired = new Policy(makeSnapshot({ capabilities: { [parent.id]: parent } }), 20)
  assert.equal(expired.decideCommand({ ...command, at: 20 }, host.id).reasonCode, 'capability-expired')

  const stale = new Policy(makeSnapshot({
    capabilities: { [parent.id]: { ...parent, epoch: 1 } },
  }), 10)
  assert.equal(stale.decideCommand(command, host.id).reasonCode, 'epoch-stale')
})

test('capability revocation is host-only and rejects stale revocation epochs', () => {
  const capability = makeCapability()
  const snapshot = makeSnapshot({ capabilities: { [capability.id]: capability } })
  const policy = new Policy(snapshot, 30)
  const command: CceCommand = {
    type: 'capability.revoke',
    id: commandId('command-revoke'),
    at: 30,
    capabilityId: capability.id,
    epoch: capability.epoch,
  }
  const receipt = policy.decideCommand(command, host.id)
  assert.equal(receipt.allowed, true)
  assert.equal(receipt.action, 'capability.revoke')
  assert.equal(receipt.resource, capability.id)
  assert.equal(policy.decideCommand(command, worker.id).reasonCode, 'invalid-request')
  assert.equal(policy.decideCommand({ ...command, epoch: 1 }, host.id).reasonCode, 'epoch-stale')
  assert.equal(policy.decideCommand({ ...command, capabilityId: 'missing' }, host.id).reasonCode, 'capability-missing')
})

test('command decisions map action, resource, labels, and time into receipts', () => {
  const capability = makeCapability({ action: 'artifact.publish', resource: 'artifact:*' })
  const snapshot = makeSnapshot({ capabilities: { [capability.id]: capability } })
  const command: CceCommand = {
    type: 'artifact.publish',
    id: commandId('command-publish'),
    at: 25,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    artifactHash: artifactHash('artifact:1'),
    labels: { confidentiality: 2, integrity: 2 },
  }
  const receipt = new Policy(snapshot, 25).decideCommand(command, worker.id)
  assert.equal(receipt.allowed, true)
  assert.equal(receipt.action, 'artifact.publish')
  assert.equal(receipt.resource, 'artifact:1')
  assert.equal(receipt.decidedAt, 25)
})

test('malformed commands throw the stable invalid-request CceError', () => {
  const policy = new Policy(makeSnapshot(), 10)
  assert.throws(
    () => policy.decideCommand({ type: 'unknown' } as unknown as CceCommand, host.id),
    (error: unknown) => error instanceof CceError && error.code === 'invalid-request',
  )
})

test('malformed policy requests throw the stable invalid-request CceError', () => {
  assert.throws(
    () => evaluatePolicy(makeSnapshot(), null as unknown as PolicyRequest, 50),
    (error: unknown) => error instanceof CceError && error.code === 'invalid-request',
  )
})

test('allowed and denied decisions have zero side effects on snapshots and capabilities', () => {
  const capability = makeCapability()
  const snapshot = deepFreeze(makeSnapshot({ capabilities: { [capability.id]: capability } }))
  const before = structuredClone(snapshot)
  const policy = new Policy(snapshot, 50)
  assert.equal(policy.decide(makeRequest()).allowed, true)
  assert.equal(policy.decide(makeRequest({ resource: 'artifact:hidden' })).reasonCode, 'capability-missing')
  assert.equal(policy.decide(makeRequest({ labels: { confidentiality: 0, integrity: 0 } })).reasonCode, 'label-denied')
  assert.equal(policy.decideCommand(issueCommand({
    ...capability,
    id: 'expanded',
    parentId: capability.id,
    resource: 'mission:*',
  }), host.id).reasonCode, 'invalid-request')
  assert.deepEqual(snapshot, before)
  assert.equal(snapshot.capabilities[capability.id], capability)
})
