/**
 * Minimal context compiler tests: deterministic token estimates, label and
 * acceptance filtering, provenance-closure deduplication, and hard budgets.
 *
 * @module dsh-atn/tests/unit/vaf/context
 */

import { strict as assert } from 'node:assert'
import test from 'node:test'
import {
  compileContext,
  estimateTokens,
  type ContextArtifact,
  type ContextCandidate,
  type ContextRequest,
} from '../../../src/vaf/context.ts'
import {
  artifactHash,
  contractId,
  missionId,
  principalId,
  VafError,
  type ArtifactMetadata,
  type Contract,
  type LabelSet,
  type Mission,
} from '../../../src/vaf/protocol.ts'

const mission: Mission = {
  id: missionId('mission-1'),
  objective: 'Ship the vertical slice',
  successCriteria: 'All focused tests pass',
  constraints: 'No paid model calls',
  budget: 10,
  deadlineAt: 1_000,
  status: 'executing',
  contractIds: [contractId('contract-1')],
  createdAt: 1,
}
const contract: Contract = {
  id: contractId('contract-1'),
  missionId: mission.id,
  description: 'Implement evidence context',
  dependsOn: [],
  budget: 1,
  deadlineAt: 900,
  status: 'running',
}
const destination: LabelSet = { confidentiality: 2, integrity: 1 }

function item(hash: string, labels: LabelSet, text: string, status: ArtifactMetadata['status'] = 'admitted'): ContextArtifact {
  return {
    artifact: {
      hash: artifactHash(hash.repeat(64)),
      labels,
      producer: principalId('producer'),
      status,
    },
    text,
  }
}

function candidate(rootHash: string, closure: readonly ContextArtifact[], relevance = 0, accepted = true): ContextCandidate {
  return { rootHash: artifactHash(rootHash.repeat(64)), closure, relevance, accepted }
}

function request(candidates: readonly ContextCandidate[], tokenBudget = 100_000): ContextRequest {
  return { mission, contract, labels: destination, tokenBudget, candidates }
}

function hasCode(code: string): (error: unknown) => boolean {
  return (error) => error instanceof VafError && error.code === code
}

test('estimateTokens is deterministic, UTF-8 based, and zero for empty text', () => {
  assert.equal(estimateTokens(''), 0)
  assert.equal(estimateTokens('abc'), 1)
  assert.equal(estimateTokens('abcd'), 2)
  assert.equal(estimateTokens('😀'), 2)
  assert.equal(estimateTokens('😀'), estimateTokens('😀'))
})

test('compileContext emits required mission and contract context within budget', () => {
  const compiled = compileContext(request([], 1_000))
  assert.match(compiled.text, /Ship the vertical slice/)
  assert.match(compiled.text, /All focused tests pass/)
  assert.match(compiled.text, /No paid model calls/)
  assert.match(compiled.text, /Implement evidence context/)
  assert.equal(compiled.tokenCount, estimateTokens(compiled.text))
  assert.ok(compiled.tokenCount <= 1_000)
  assert.deepEqual(compiled.included, [])
  assert.deepEqual(compiled.omitted, [])
  assert.equal(compiled.truncated, false)
  assert.deepEqual(compiled.labels, destination)
})

test('a budget too small for required context returns a fail-closed empty result', () => {
  const only = candidate('a', [item('a', { confidentiality: 1, integrity: 2 }, 'evidence')])
  const compiled = compileContext(request([only], 1))
  assert.equal(compiled.text, '')
  assert.equal(compiled.tokenCount, 0)
  assert.equal(compiled.truncated, true)
  assert.deepEqual(compiled.included, [])
  assert.deepEqual(compiled.omitted, [only.rootHash])
})

test('only accepted, visible, label-flowing evidence enters context', () => {
  const valid = candidate('a', [item('a', { confidentiality: 1, integrity: 2 }, 'valid evidence')])
  const tooSecret = candidate('b', [item('b', { confidentiality: 3, integrity: 1 }, 'secret evidence')])
  const untrusted = candidate('c', [item('c', { confidentiality: 1, integrity: 0 }, 'untrusted evidence')])
  const unaccepted = candidate('d', [item('d', { confidentiality: 1, integrity: 2 }, 'unaccepted evidence')], 0, false)
  const rejected = candidate('e', [item('e', { confidentiality: 1, integrity: 2 }, 'rejected evidence', 'rejected')])
  const compiled = compileContext(request([tooSecret, untrusted, unaccepted, rejected, valid]))

  assert.deepEqual(compiled.included, [valid.rootHash])
  assert.match(compiled.text, /valid evidence/)
  assert.doesNotMatch(compiled.text, /secret evidence|untrusted evidence|unaccepted evidence|rejected evidence/)
  assert.deepEqual(compiled.omitted, [])
})

test('relevance ranking skips an oversized closure and includes a later smaller one', () => {
  const small = candidate('a', [item('a', { confidentiality: 1, integrity: 2 }, 'small')], 1)
  const large = candidate('b', [item('b', { confidentiality: 1, integrity: 2 }, 'x'.repeat(2_000))], 10)
  const smallOnly = compileContext(request([small]))
  const largeOnly = compileContext(request([large]))
  assert.ok(largeOnly.tokenCount > smallOnly.tokenCount)

  const compiled = compileContext(request([large, small], smallOnly.tokenCount))
  assert.deepEqual(compiled.included, [small.rootHash])
  assert.deepEqual(compiled.omitted, [large.rootHash])
  assert.equal(compiled.truncated, true)
  assert.equal(compiled.tokenCount, smallOnly.tokenCount)
})

test('shared provenance inputs are deduplicated and candidate order does not affect output', () => {
  const shared = item('a', { confidentiality: 1, integrity: 2 }, 'shared input')
  const first = candidate('b', [shared, item('b', { confidentiality: 1, integrity: 2 }, 'first derivative')], 2)
  const second = candidate('c', [shared, item('c', { confidentiality: 1, integrity: 2 }, 'second derivative')], 1)
  const forward = compileContext(request([first, second]))
  const reverse = compileContext(request([second, first]))

  assert.equal(forward.text, reverse.text)
  assert.deepEqual(forward.included, [first.rootHash, second.rootHash])
  assert.equal(forward.text.split(shared.artifact.hash).length - 1, 1)
  assert.equal(forward.tokenCount, estimateTokens(forward.text))
})

test('a derivative is omitted when any provenance input cannot flow to the destination', () => {
  const unsafe = candidate('b', [
    item('a', { confidentiality: 3, integrity: 1 }, 'secret input'),
    item('b', { confidentiality: 1, integrity: 2 }, 'derived output'),
  ])
  const compiled = compileContext(request([unsafe]))
  assert.deepEqual(compiled.included, [])
  assert.deepEqual(compiled.omitted, [])
  assert.doesNotMatch(compiled.text, /secret input|derived output/)
})

test('compileContext validates budgets, labels, mission binding, and closure shape', () => {
  const valid = candidate('a', [item('a', { confidentiality: 1, integrity: 2 }, 'evidence')])
  assert.throws(() => compileContext(request([valid], 0)), hasCode('invalid-request'))
  assert.throws(() => compileContext({ ...request([valid]), labels: { confidentiality: -1, integrity: 1 } }), hasCode('invalid-request'))
  assert.throws(() => compileContext({
    ...request([valid]),
    contract: { ...contract, missionId: missionId('mission-2') },
  }), hasCode('invalid-request'))
  assert.throws(() => compileContext(request([candidate('a', [item('b', { confidentiality: 1, integrity: 2 }, 'missing root')])])), hasCode('invalid-request'))
  assert.throws(() => compileContext(request([candidate('a', [
    item('a', { confidentiality: 1, integrity: 2 }, 'one'),
    item('a', { confidentiality: 1, integrity: 2 }, 'two'),
  ])])), hasCode('invalid-request'))
})
