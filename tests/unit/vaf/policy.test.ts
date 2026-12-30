import test from 'node:test'
import assert from 'node:assert/strict'
import * as protocol from '../../../src/vaf/protocol.ts'
import {
  artifactHash,
  canFlow,
  commandId,
  contractId,
  emptySnapshot,
  joinLabels,
  missionId,
  principalId,
  VafError,
  type Action,
  type Capability,
  type LabelSet,
  type Principal,
  type PrincipalId,
  type VafCommand,
  type VafSnapshot,
} from '../../../src/vaf/protocol.ts'
import {
  CapabilityIndex,
  POLICY_VERSION,
  Policy,
  artifactPublishLabels,
  evaluateCommand,
  evaluatePolicy,
  isCapabilitySubset,
  isValidResourceScope,
  resourceMatches,
  validateDelegation,
  type PolicyRequest,
} from '../../../src/vaf/policy.ts'

const host = principalId('host')
const alice = principalId('alice')
const bob = principalId('bob')
const mallory = principalId('mallory')
const artifact = artifactHash('a'.repeat(64))

const principals: Record<string, Principal> = {
  host: { id: host, kind: 'human', displayName: 'Host', epoch: 1 },
  alice: { id: alice, kind: 'agent', displayName: 'Alice', epoch: 2 },
  bob: { id: bob, kind: 'agent', displayName: 'Bob', epoch: 3 },
  mallory: { id: mallory, kind: 'agent', displayName: 'Mallory', epoch: 4 },
}

function capability(overrides: Partial<Capability> = {}): Capability {
  return {
    id: 'cap-alice-read',
    issuer: host,
    principal: alice,
    action: 'artifact.read',
    resource: 'artifact:one',
    labels: { confidentiality: 2, integrity: 3 },
    expiresAt: 100,
    epoch: 2,
    caveats: ['mission:mission-1'],
    status: 'active',
    ...overrides,
  }
}

function snapshot(overrides: Partial<VafSnapshot> = {}): VafSnapshot {
  return {
    ...emptySnapshot(),
    principals,
    ...overrides,
  }
}

function request(overrides: Partial<PolicyRequest> = {}): PolicyRequest {
  return {
    commandId: commandId('command-1'),
    principal: alice,
    action: 'artifact.read',
    resource: 'artifact:one',
    labels: { confidentiality: 2, integrity: 2 },
    missionId: missionId('mission-1'),
    ...overrides,
  }
}

function issueCommand(value: Capability): Extract<VafCommand, { type: 'capability.issue' }> {
  return { type: 'capability.issue', id: commandId('command-issue'), at: 10, capability: value }
}

test('policy reuses the protocol label lattice and provenance closure', () => {
  assert.equal(artifactPublishLabels, protocol.artifactPublishLabels)
  assert.equal(canFlow({ confidentiality: 1, integrity: 2 }, { confidentiality: 2, integrity: 1 }), true)
  assert.deepEqual(joinLabels({ confidentiality: 1, integrity: 4 }, { confidentiality: 3, integrity: 2 }), {
    confidentiality: 3,
    integrity: 2,
  })
})

test('resource scopes accept exact and prefix:* forms only', () => {
  assert.equal(isValidResourceScope('artifact:one'), true)
  assert.equal(isValidResourceScope('artifact:*'), true)
  assert.equal(isValidResourceScope(''), false)
  assert.equal(isValidResourceScope('*'), false)
  assert.equal(isValidResourceScope('artifact:*:one'), false)
  assert.equal(isValidResourceScope('artifact:one*'), false)
  assert.equal(resourceMatches('artifact:one', 'artifact:one'), true)
  assert.equal(resourceMatches('artifact:one', 'artifact:two'), false)
  assert.equal(resourceMatches('artifact:*', 'artifact:one'), true)
  assert.equal(resourceMatches('artifact:*', 'mission:one'), false)
  assert.equal(resourceMatches('artifact:*', 'artifact:*'), false)
})

test('capability subset permits cross-principal attenuation by the parent holder', () => {
  const parent = capability({ resource: 'artifact:*', caveats: ['mission-1', 'no-paid-models'] })
  const child = capability({
    id: 'cap-bob-read',
    issuer: alice,
    principal: bob,
    parentId: parent.id,
    resource: 'artifact:one',
    labels: { confidentiality: 3, integrity: 2 },
    expiresAt: 50,
    epoch: 3,
    caveats: ['mission-1', 'no-paid-models', 'read-only'],
  })
  assert.equal(isCapabilitySubset(child, parent), true)
  assert.doesNotThrow(() => validateDelegation(child, parent))
})

test('capability subset rejects expansion, forged issuer, and dropped caveats', () => {
  const parent = capability({ resource: 'artifact:*', caveats: ['mission-1', 'no-paid-models'] })
  const child = capability({
    id: 'cap-bob-read',
    issuer: alice,
    principal: bob,
    parentId: parent.id,
    resource: 'artifact:one',
    labels: { confidentiality: 3, integrity: 2 },
    expiresAt: 50,
    epoch: 3,
    caveats: ['mission-1', 'no-paid-models'],
  })
  assert.equal(isCapabilitySubset({ ...child, issuer: mallory }, parent), false)
  assert.equal(isCapabilitySubset({ ...child, action: 'artifact.publish' }, parent), false)
  assert.equal(isCapabilitySubset({ ...child, resource: 'mission:*' }, parent), false)
  assert.equal(isCapabilitySubset({ ...child, labels: { confidentiality: 1, integrity: 4 } }, parent), false)
  assert.equal(isCapabilitySubset({ ...child, expiresAt: 101 }, parent), false)
  assert.equal(isCapabilitySubset({ ...child, caveats: ['mission-1'] }, parent), false)
  assert.throws(() => validateDelegation({ ...child, expiresAt: 101 }, parent), VafError)
})

test('capability index returns only matching principal/action/scope candidates in stable id order', () => {
  const caps = [
    capability({ id: 'z-read', resource: 'artifact:*' }),
    capability({ id: 'a-read', resource: 'artifact:one' }),
    capability({ id: 'b-read', principal: bob, epoch: 3, resource: 'artifact:one' }),
    capability({ id: 'c-publish', action: 'artifact.publish', resource: 'artifact:one' }),
    capability({ id: 'd-other', resource: 'artifact:two' }),
  ]
  const source = snapshot({ capabilities: Object.fromEntries(caps.map((cap) => [cap.id, cap])) })
  const before = JSON.stringify(source)
  const index = new CapabilityIndex(source)
  assert.deepEqual(index.find(alice, 'artifact.read', 'artifact:one').map((cap) => cap.id), ['a-read', 'z-read'])
  assert.deepEqual(index.find(alice, 'artifact.read', 'artifact:three').map((cap) => cap.id), ['z-read'])
  assert.deepEqual(index.find(alice, 'artifact.publish', 'artifact:one').map((cap) => cap.id), ['c-publish'])
  assert.equal(index.get('missing'), undefined)
  assert.equal(JSON.stringify(source), before)
})


test('evaluatePolicy returns a stable receipt and never mutates its snapshot', () => {
  const source = snapshot({ capabilities: { 'cap-alice-read': capability() } })
  const before = JSON.stringify(source)
  const receipt = evaluatePolicy(source, request(), 10)
  assert.deepEqual(receipt, {
    id: 'policy-command-1',
    commandId: commandId('command-1'),
    principal: alice,
    action: 'artifact.read',
    resource: 'artifact:one',
    allowed: true,
    reasonCode: null,
    policyVersion: POLICY_VERSION,
    epoch: 2,
    decidedAt: 10,
  })
  assert.equal(JSON.stringify(source), before)
})

test('missing capability is denied without granting a baseline capability', () => {
  const source = snapshot()
  const before = JSON.stringify(source)
  const receipt = evaluatePolicy(source, request(), 10)
  assert.equal(receipt.allowed, false)
  assert.equal(receipt.reasonCode, 'capability-missing')
  assert.equal(JSON.stringify(source), before)
  assert.deepEqual(source.capabilities, {})
})

test('IFC denies confidentiality or integrity expansion', () => {
  const source = snapshot({ capabilities: { 'cap-alice-read': capability() } })
  assert.equal(evaluatePolicy(source, request({ labels: { confidentiality: 1, integrity: 2 } }), 10).reasonCode, 'label-denied')
  assert.equal(evaluatePolicy(source, request({ labels: { confidentiality: 2, integrity: 4 } }), 10).reasonCode, 'label-denied')
  assert.equal(evaluatePolicy(source, request({ labels: { confidentiality: 3, integrity: 2 } }), 10).allowed, true)
})

test('artifact read policy uses artifact labels and fails closed when missing', () => {
  const source = snapshot({
    capabilities: { 'cap-alice-read': capability({ resource: artifact }) },
    artifacts: {
      [artifact]: { hash: artifact, producer: host, labels: { confidentiality: 1, integrity: 4 } },
    },
  })
  const command: VafCommand = {
    type: 'artifact.read',
    id: commandId('command-read'),
    at: 10,
    missionId: missionId('mission-1'),
    artifactHash: artifact,
  }
  assert.equal(evaluateCommand(source, command, alice, 10).reasonCode, 'label-denied')
  const missing = snapshot({ capabilities: { 'cap-alice-read': capability({ resource: artifact }) } })
  assert.equal(evaluateCommand(missing, command, alice, 10).reasonCode, 'label-denied')
})

test('artifact publish joins input labels and rejects a downgrade', () => {
  const input = artifactHash('b'.repeat(64))
  const source = snapshot({
    capabilities: {
      'cap-alice-publish': capability({ id: 'cap-alice-publish', action: 'artifact.publish', resource: artifact }),
    },
    artifacts: {
      [input]: { hash: input, producer: host, labels: { confidentiality: 1, integrity: 4 } },
    },
  })
  const command: VafCommand = {
    type: 'artifact.publish',
    id: commandId('command-publish'),
    at: 10,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    artifactHash: artifact,
    labels: { confidentiality: 1, integrity: 4 },
    inputs: [input],
  }
  const receipt = evaluateCommand(source, command, alice, 10)
  assert.equal(receipt.allowed, false)
  assert.equal(receipt.reasonCode, 'label-denied')
  const missing = snapshot({ capabilities: source.capabilities })
  assert.equal(evaluateCommand(missing, command, alice, 10).reasonCode, 'label-denied')
})

test('artifact publish policy retains admission-effective transitive labels', () => {
  const base = artifactHash('b'.repeat(64))
  const derived = artifactHash('d'.repeat(64))
  const source = snapshot({
    capabilities: {
      'cap-alice-publish': capability({
        id: 'cap-alice-publish', action: 'artifact.publish', resource: artifact,
        labels: { confidentiality: 3, integrity: 1 },
      }),
    },
    artifacts: {
      [base]: { hash: base, producer: host, labels: { confidentiality: 3, integrity: 1 } },
      [derived]: { hash: derived, producer: host, labels: { confidentiality: 3, integrity: 0 } },
    },
  })
  const command: VafCommand = {
    type: 'artifact.publish', id: commandId('command-publish-transitive'), at: 10,
    missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: artifact,
    labels: { confidentiality: 0, integrity: 1 }, inputs: [derived],
  }
  const before = JSON.stringify(source)
  assert.deepEqual(artifactPublishLabels(source, command), { confidentiality: 3, integrity: 0 })
  assert.equal(evaluateCommand(source, command, alice, 10).allowed, true)
  assert.equal(JSON.stringify(source), before)
})

test('epoch, expiry, and explicit status denials are stable', () => {
  const source = snapshot({ capabilities: { 'cap-alice-read': capability() } })
  assert.equal(evaluatePolicy(source, request(), 100).reasonCode, 'capability-expired')
  assert.equal(evaluatePolicy(snapshot({
    capabilities: { 'cap-alice-read': capability({ epoch: 1 }) },
  }), request(), 10).reasonCode, 'epoch-stale')
  assert.equal(evaluatePolicy(snapshot({
    capabilities: { 'cap-alice-read': capability({ status: 'revoked' }) },
  }), request(), 10).reasonCode, 'capability-revoked')
  assert.equal(evaluatePolicy(snapshot({
    capabilities: { 'cap-alice-read': capability({ status: 'issued' }) },
  }), request(), 10).reasonCode, 'capability-missing')
})

test('revocation propagates through delegated capability ancestry', () => {
  const parent = capability({ resource: 'artifact:*' })
  const child = capability({
    id: 'cap-bob-read',
    issuer: alice,
    principal: bob,
    parentId: parent.id,
    resource: 'artifact:one',
    epoch: 3,
  })
  const source = snapshot({
    capabilities: { [parent.id]: parent, [child.id]: child },
    revokedCapabilities: { [parent.id]: 2 },
  })
  const receipt = evaluatePolicy(source, request({ principal: bob, epoch: 3 }), 10)
  assert.equal(receipt.allowed, false)
  assert.equal(receipt.reasonCode, 'capability-revoked')
})

test('cross-principal delegated capability can be issued by the parent holder', () => {
  const parent = capability({ resource: 'artifact:*', caveats: ['mission:mission-1'] })
  const child = capability({
    id: 'cap-bob-read',
    issuer: alice,
    principal: bob,
    parentId: parent.id,
    resource: 'artifact:one',
    labels: { confidentiality: 3, integrity: 2 },
    expiresAt: 50,
    epoch: 3,
    caveats: ['mission:mission-1', 'artifact:one'],
  })
  const source = snapshot({ capabilities: { [parent.id]: parent } })
  const receipt = evaluateCommand(source, issueCommand(child), alice, 10)
  assert.equal(receipt.allowed, true)
  assert.equal(evaluatePolicy(snapshot({ capabilities: { [parent.id]: parent, [child.id]: child } }), request({
    principal: bob,
    resource: 'artifact:one',
    labels: { confidentiality: 3, integrity: 1 },
  }), 10).allowed, true)
  assert.equal(evaluateCommand(source, issueCommand(child), mallory, 10).reasonCode, 'invalid-request')
})


test('root capability issuance requires a live host and never self-grants an agent capability', () => {
  const source = snapshot()
  const root = capability()
  assert.equal(evaluateCommand(source, issueCommand(root), host, 10).allowed, true)
  assert.equal(evaluateCommand(source, issueCommand(root), alice, 10).reasonCode, 'invalid-request')
  assert.equal(evaluateCommand(source, issueCommand({ ...root, issuer: alice }), host, 10).reasonCode, 'invalid-request')
  assert.equal(evaluateCommand(source, issueCommand({ ...root, principal: mallory, epoch: 3 }), host, 10).reasonCode, 'epoch-stale')
})

test('delegated issuance rejects an expanded or revoked parent', () => {
  const parent = capability({ resource: 'artifact:*' })
  const child = capability({
    id: 'cap-bob-read',
    issuer: alice,
    principal: bob,
    parentId: parent.id,
    resource: 'artifact:one',
    epoch: 3,
  })
  const source = snapshot({ capabilities: { [parent.id]: parent } })
  assert.equal(evaluateCommand(source, issueCommand({ ...child, expiresAt: 101 }), alice, 10).reasonCode, 'invalid-request')
  const revoked = snapshot({
    capabilities: { [parent.id]: parent },
    revokedCapabilities: { [parent.id]: 2 },
  })
  assert.equal(evaluateCommand(revoked, issueCommand(child), alice, 10).reasonCode, 'capability-revoked')
})

test('capability holders and issuers may revoke, unrelated agents may not', () => {
  const source = snapshot({ capabilities: { 'cap-alice-read': capability() } })
  const revoke = (epoch: number): VafCommand => ({
    type: 'capability.revoke',
    id: commandId('command-revoke'),
    at: 10,
    capabilityId: 'cap-alice-read',
    epoch,
  })
  assert.equal(evaluateCommand(source, revoke(2), alice, 10).allowed, true)
  assert.equal(evaluateCommand(source, revoke(2), host, 10).allowed, true)
  assert.equal(evaluateCommand(source, revoke(2), mallory, 10).reasonCode, 'invalid-request')
  assert.equal(evaluateCommand(source, revoke(1), alice, 10).reasonCode, 'epoch-stale')
})

test('denial priority and candidate order do not depend on record insertion order', () => {
  const expired = capability({ id: 'a-expired', expiresAt: 5 })
  const wrongLabels = capability({ id: 'b-labels', labels: { confidentiality: 0, integrity: 0 } })
  const first = snapshot({ capabilities: { [expired.id]: expired, [wrongLabels.id]: wrongLabels } })
  const second = snapshot({ capabilities: { [wrongLabels.id]: wrongLabels, [expired.id]: expired } })
  const left = evaluatePolicy(first, request(), 10)
  const right = evaluatePolicy(second, request(), 10)
  assert.equal(left.reasonCode, 'capability-expired')
  assert.deepEqual(left, right)
})

test('invalid requests throw stable errors without side effects', () => {
  const source = snapshot({ capabilities: { 'cap-alice-read': capability() } })
  const before = JSON.stringify(source)
  assert.throws(() => evaluatePolicy(source, request({ resource: '*' }), 10), (error: unknown) => {
    assert.ok(error instanceof VafError)
    assert.equal(error.code, 'invalid-request')
    return true
  })
  assert.throws(() => evaluateCommand(source, { type: 'artifact.read' } as VafCommand, alice, 10), (error: unknown) => {
    assert.ok(error instanceof VafError)
    assert.equal(error.code, 'invalid-request')
    return true
  })
  assert.equal(JSON.stringify(source), before)
})

test('Policy facade binds host time and exposes its capability index', () => {
  const source = snapshot({ capabilities: { 'cap-alice-read': capability() } })
  const policy = new Policy(source, 10)
  assert.ok(policy.index instanceof CapabilityIndex)
  assert.equal(policy.decide(request()).decidedAt, 10)
  assert.equal(policy.decide(request()).allowed, true)
  assert.equal(evaluatePolicy(source, request({ principal: principalId('unknown') }), 10).reasonCode, 'not-live-principal')
})

test('command policy mapping covers mission, contract, search, agent, and workflow scopes', () => {
  const cases: readonly { readonly action: Action; readonly command: VafCommand; readonly resource: string }[] = [
    {
      action: 'mission.create',
      resource: 'mission-1',
      command: {
        type: 'mission.create', id: commandId('m-create'), at: 10, missionId: missionId('mission-1'),
        objective: 'x', successCriteria: 'x', constraints: 'x', budget: 1, deadlineAt: 100, contracts: [],
      },
    },
    {
      action: 'mission.pause',
      resource: 'mission-1',
      command: { type: 'mission.pause', id: commandId('m-pause'), at: 10, missionId: missionId('mission-1') },
    },
    {
      action: 'contract.create',
      resource: 'contract-1',
      command: {
        type: 'contract.create', id: commandId('c-create'), at: 10, missionId: missionId('mission-1'),
        contract: { id: contractId('contract-1'), description: 'x', budget: 1, deadlineAt: 100 },
      },
    },
    {
      action: 'artifact.search',
      resource: 'mission-1',
      command: { type: 'artifact.search', id: commandId('a-search'), at: 10, missionId: missionId('mission-1'), query: 'x' },
    },
    {
      action: 'agent.spawn',
      resource: 'mission-1',
      command: { type: 'agent.spawn', id: commandId('agent-spawn'), at: 10, missionId: missionId('mission-1'), payload: {} },
    },
    {
      action: 'workflow.approve',
      resource: 'mission-1',
      command: { type: 'workflow.approve', id: commandId('w-approve'), at: 10, missionId: missionId('mission-1'), payload: {} },
    },
  ]
  for (const entry of cases) {
    const cap = capability({ action: entry.action, resource: entry.resource, labels: { confidentiality: 0, integrity: 0 } })
    const source = snapshot({ capabilities: { [cap.id]: cap } })
    const receipt = evaluateCommand(source, entry.command, alice, 10)
    assert.equal(receipt.allowed, true, entry.action)
    assert.equal(receipt.resource, entry.resource, entry.action)
  }
})

test('policy accepts a caller-provided request epoch and rejects a stale one', () => {
  const source = snapshot({ capabilities: { 'cap-alice-read': capability() } })
  assert.equal(evaluatePolicy(source, request({ epoch: 2 }), 10).allowed, true)
  assert.equal(evaluatePolicy(source, request({ epoch: 1 }), 10).reasonCode, 'epoch-stale')
})


test('command evaluation rejects malformed actors and empty capability ids', () => {
  const source = snapshot({
    capabilities: {
      'cap-pause': capability({ action: 'mission.pause', resource: 'mission-1', labels: { confidentiality: 0, integrity: 0 } }),
    },
  })
  const command: VafCommand = {
    type: 'mission.pause',
    id: commandId('command-pause'),
    at: 10,
    missionId: missionId('mission-1'),
  }
  assert.throws(() => evaluateCommand(source, command, '' as PrincipalId, 10), (error: unknown) => {
    assert.ok(error instanceof VafError)
    assert.equal(error.code, 'invalid-request')
    return true
  })
  assert.equal(evaluateCommand(snapshot(), issueCommand(capability({ id: '' })), host, 10).reasonCode, 'invalid-request')
})


test('foreign or stale capability indexes cannot authorize against the current snapshot', () => {
  const foreign = capability()
  const foreignIndex = new CapabilityIndex({ [foreign.id]: foreign })
  assert.equal(evaluatePolicy(snapshot(), request(), 10, foreignIndex).reasonCode, 'capability-missing')

  const current = capability({ expiresAt: 5 })
  const source = snapshot({ capabilities: { [current.id]: current } })
  assert.equal(evaluatePolicy(source, request(), 10, foreignIndex).reasonCode, 'capability-missing')
})

test('capability issuance checks the snapshot even when given a stale index', () => {
  const existing = capability()
  const source = snapshot({ capabilities: { [existing.id]: existing } })
  const staleIndex = new CapabilityIndex(snapshot())
  assert.equal(evaluateCommand(source, issueCommand(existing), host, 10, staleIndex).reasonCode, 'invalid-transition')
})

test('artifact existence is not revealed to principals without a matching capability', () => {
  const command: VafCommand = {
    type: 'artifact.read',
    id: commandId('command-read-oracle'),
    at: 10,
    missionId: missionId('mission-1'),
    artifactHash: artifact,
  }
  const existing = snapshot({
    artifacts: {
      [artifact]: { hash: artifact, producer: host, labels: { confidentiality: 1, integrity: 4 } },
    },
  })
  assert.equal(evaluateCommand(existing, command, alice, 10).reasonCode, 'capability-missing')
  assert.equal(evaluateCommand(snapshot(), command, alice, 10).reasonCode, 'capability-missing')
})

test('delegation checks parent ownership before parent status and rejects empty command ids', () => {
  const parent = capability({ id: 'parent', resource: 'artifact:*' })
  const child = capability({
    id: 'child',
    issuer: mallory,
    principal: bob,
    parentId: parent.id,
    resource: 'artifact:one',
    epoch: 3,
  })
  const revoked = snapshot({
    capabilities: { [parent.id]: parent },
    revokedCapabilities: { [parent.id]: parent.epoch },
  })
  assert.equal(evaluateCommand(revoked, issueCommand(child), mallory, 10).reasonCode, 'invalid-request')
  assert.throws(() => evaluateCommand(snapshot(), { ...issueCommand(capability()), id: commandId('') }, host, 10), (error: unknown) => {
    assert.ok(error instanceof VafError)
    assert.equal(error.code, 'invalid-request')
    return true
  })
})


test('capability caveats constrain the mission context of direct and command requests', () => {
  const cap = capability({ resource: artifact, labels: { confidentiality: 0, integrity: 0 }, caveats: ['mission:mission-1'] })
  const source = snapshot({
    capabilities: { [cap.id]: cap },
    artifacts: {
      [artifact]: { hash: artifact, producer: host, labels: { confidentiality: 0, integrity: 0 } },
    },
  })
  const read = (mission: string): VafCommand => ({
    type: 'artifact.read',
    id: commandId('command-read-caveat'),
    at: 10,
    missionId: missionId(mission),
    artifactHash: artifact,
  })
  assert.equal(evaluateCommand(source, read('mission-1'), alice, 10).allowed, true)
  assert.equal(evaluateCommand(source, read('mission-2'), alice, 10).reasonCode, 'invalid-request')
  assert.equal(evaluatePolicy(source, request({ resource: artifact, labels: { confidentiality: 0, integrity: 0 }, missionId: missionId('mission-1') }), 10).allowed, true)
  assert.equal(evaluatePolicy(source, request({ resource: artifact, labels: { confidentiality: 0, integrity: 0 }, missionId: missionId('mission-2') }), 10).reasonCode, 'invalid-request')
})


test('caveats enforce mission, contract, artifact, exact resource, and unknown-caveat denial', () => {
  const otherArtifact = artifactHash('c'.repeat(64))
  const cap = capability({
    resource: 'artifact:*',
    caveats: ['mission:mission-1', 'contract:contract-1', `artifact:${artifact}`, 'artifact:one'],
  })
  const source = snapshot({ capabilities: { [cap.id]: cap } })
  const allowed = request({
    resource: 'artifact:one',
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    artifactHash: artifact,
  })
  assert.equal(evaluatePolicy(source, allowed, 10).allowed, true)
  const denied: readonly Partial<PolicyRequest>[] = [
    { missionId: missionId('mission-2') },
    { contractId: contractId('contract-2') },
    { artifactHash: otherArtifact },
    { resource: 'artifact:two' },
  ]
  for (const override of denied) {
    assert.equal(evaluatePolicy(source, request({ ...allowed, ...override }), 10).reasonCode, 'invalid-request')
  }
  const unknown = snapshot({ capabilities: { [cap.id]: capability({ caveats: ['no-paid-models'] }) } })
  assert.equal(evaluatePolicy(unknown, allowed, 10).reasonCode, 'invalid-request')
})

test('capability index does not confuse a capability id with a snapshot field', () => {
  const cap = capability({ id: 'capabilities' })
  const index = new CapabilityIndex({ [cap.id]: cap })
  assert.deepEqual(index.find(alice, 'artifact.read', 'artifact:one').map((entry) => entry.id), ['capabilities'])
})


test('attestation artifact visibility does not distinguish missing from label-denied', () => {
  const cap = capability({ id: 'cap-attest', action: 'attestation.issue', resource: artifact })
  const command: VafCommand = {
    type: 'attestation.issue',
    id: commandId('command-attest-oracle'),
    at: 10,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    artifactHash: artifact,
    verdict: 'accepted',
    labels: { confidentiality: 1, integrity: 4 },
    expiresAt: 100,
  }
  const existing = snapshot({
    capabilities: { [cap.id]: cap },
    artifacts: {
      [artifact]: { hash: artifact, producer: host, labels: { confidentiality: 1, integrity: 4 } },
    },
  })
  const missing = snapshot({ capabilities: { [cap.id]: cap } })
  assert.equal(evaluateCommand(existing, command, alice, 10).reasonCode, 'label-denied')
  assert.equal(evaluateCommand(missing, command, alice, 10).reasonCode, 'label-denied')
})


test('capability issuance rejects unrecognized caveats instead of creating unusable authority', () => {
  const source = snapshot()
  const receipt = evaluateCommand(source, issueCommand(capability({ caveats: ['no-paid-models'] })), host, 10)
  assert.equal(receipt.allowed, false)
  assert.equal(receipt.reasonCode, 'invalid-request')
})

test('label types remain structurally reusable by policy callers', () => {
  const labels: LabelSet = { confidentiality: 2, integrity: 2 }
  const source = snapshot({ capabilities: { 'cap-alice-read': capability({ labels }) } })
  assert.equal(evaluatePolicy(source, request({ labels }), 10).allowed, true)
  const principal: PrincipalId = alice
  assert.equal(evaluatePolicy(source, request({ principal }), 10).principal, principal)
})
