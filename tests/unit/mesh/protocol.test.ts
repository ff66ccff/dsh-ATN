import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import test from 'node:test'
import {
  advanceEvidence, canonicalJson, negotiateVersion, parseCommand, readFragment, verifyRequest,
} from '../../../src/mesh/protocol/index.ts'

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const actor = {
  workspaceId: 'w', rootId: 'r', runId: 'run', sessionId: 'a', generation: 'g1', grantEpoch: 3,
}
const host = { actor, publicKey, lookup: (_key: string): string | undefined => undefined }
const ref = { id: 'manifest', version: 'v2' }
const fragment = { ...ref, start: 1, end: 5 }
const grant = { actor, capability: 'send', opened: [fragment], share: [fragment] }
const command = { command: 'contact', action: 'send', to: 'b', text: '核对', refs: [fragment] }
const request = { version: 1, actor, requestId: 'req', index: 0, grant, command }

// Independent wire producer. All fixture keys are nonnumeric ASCII.
function signed(overrides: object = {}) {
  const payload = { ...request, ...overrides }
  const sorted = JSON.stringify(payload, (_, v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v
    return Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]]))
  })
  const signature = sign(null, Buffer.from('mesh/request/v1\n' + sorted), privateKey).toString('base64url')
  return JSON.stringify({ ...payload, signature })
}

test('v1 negotiates a mutual version and rejects ambiguous or unsupported versions', () => {
  assert.equal(negotiateVersion([3, 1, 2]), 1)
  for (const versions of [[], [2], [3, 4]]) {
    assert.throws(() => negotiateVersion(versions), { code: 'unsupported-version' })
  }
  for (const versions of [[1, '1'], [0, 1], [1, 1], null]) {
    assert.throws(() => negotiateVersion(versions), { code: 'invalid-input' })
  }
  assert.throws(() => verifyRequest(signed({ version: 2 }), host), { code: 'unsupported-version' })
})

test('v1 canonical bytes preserve arrays, sort keys recursively and never coerce non-JSON data', () => {
  assert.equal(canonicalJson({ z: [{ b: 2, a: 1 }, '中'], a: true }), '{"a":true,"z":[{"a":1,"b":2},"中"]}')
  for (const value of [Infinity, NaN, undefined, { x: undefined }, [, 1], '\ud800', 2 ** 53, new Date()]) {
    assert.throws(() => canonicalJson(value), { code: 'invalid-input' })
  }
})

test('wire rejects duplicate names before JSON parsing loses them, including escaped nested names', () => {
  const raw = signed()
  for (const duplicate of [
    raw.replace('"version":1', '"version":2,"version":1'),
    raw.replace('"to":"b"', '"\\u0074o":"a","to":"b"'),
    raw.replace('"start":1', '"start":0,"start":1'),
  ]) {
    assert.throws(() => verifyRequest(duplicate, host), { code: 'duplicate-key' })
  }
  assert.throws(() => parseCommand('{"command":"query","view":"peers","view":"tasks"}'), { code: 'duplicate-key' })
  assert.throws(() => verifyRequest('{', host), { code: 'invalid-input' })
  assert.throws(() => verifyRequest(raw.replace('"index":0', '"index":1e-500'), host), { code: 'invalid-input' })
  assert.deepEqual(parseCommand(JSON.stringify(command)), command)
  const text = 'text, "to":"b" } { "to":"a"'
  assert.deepEqual(parseCommand(JSON.stringify({ ...command, text })), { ...command, text })
})

test('only a trusted signature over the full command, actor, grant and stable identity is accepted', () => {
  const raw = signed()
  assert.deepEqual(verifyRequest(raw, host).request, request)
  const other = generateKeyPairSync('ed25519')
  assert.throws(() => verifyRequest(raw, { ...host, publicKey: other.publicKey }), { code: 'invalid-signature' })
  for (const forged of [
    raw.replace('"to":"b"', '"to":"c"'), raw.replace('"index":0', '"index":1'),
    raw.replace('"grantEpoch":3', '"grantEpoch":4'), raw.replace('"end":5', '"end":6'),
  ]) {
    assert.throws(() => verifyRequest(forged, host), { code: 'invalid-signature' })
  }
  for (const extra of [{ sender: 'root' }, { actor: { ...actor, admin: true } }, { grant: { ...grant, admin: true } }]) {
    assert.throws(() => verifyRequest(signed(extra), host), { code: 'invalid-input' })
  }
  assert.throws(() => verifyRequest(JSON.stringify(request), host), { code: 'invalid-signature' })
  assert.throws(() => verifyRequest(signed({ command: { ...command, grant } }), host), { code: 'invalid-input' })
})

test('signed history cannot cross a live workspace, root, run, session, generation or grant epoch', () => {
  for (const change of [
    { workspaceId: 'w2' }, { rootId: 'old' }, { runId: 'old' },
    { sessionId: 'b' }, { generation: 'g0' }, { grantEpoch: 2 },
  ]) {
    const stale = { ...actor, ...change }
    assert.throws(() => verifyRequest(signed(), { ...host, actor: stale }), { code: 'actor-mismatch' })
    assert.throws(() => verifyRequest(signed({ grant: { ...grant, actor: stale } }), host), { code: 'grant-denied' })
  }
})

test('a pointer grants nothing and a signed capability for another action cannot authorize this one', () => {
  for (const wrong of [undefined, { ...grant, capability: 'invite' }, { ...grant, share: [] }]) {
    assert.throws(() => verifyRequest(signed({ grant: wrong }), host), { code: 'grant-denied' })
  }
  for (const opened of [
    [], [{ ...fragment, version: 'v1' }],
    [{ ...fragment, end: 2 }, { ...fragment, start: 3 }],
  ]) {
    assert.throws(() => verifyRequest(signed({ grant: { ...grant, opened } }), host), { code: 'evidence-not-owned' })
  }
  const opened = [{ ...fragment, start: 4 }, { ...fragment, end: 4 }]
  assert.equal(verifyRequest(signed({ grant: { ...grant, opened } }), host).replay, false)
})

test('the host key survives reactivation, detects a changed payload, and checks grants before lookup', () => {
  const { key, fingerprint, replay } = verifyRequest(signed(), host)
  assert.equal(replay, false)
  const history = { ...host, lookup: (k: string) => k === key ? fingerprint : undefined }
  const current = { ...actor, generation: 'g2', grantEpoch: 4 }
  const { text, ...rest } = command
  const retry = signed({ actor: current, grant: { ...grant, actor: current }, command: { text, ...rest } })
  const again = verifyRequest(retry, { ...history, actor: current })
  assert.equal(again.key, key)
  assert.equal(again.replay, true)
  assert.throws(() => verifyRequest(signed({ command: { ...command, text: '变更' } }), history), { code: 'operation-conflict' })
  assert.throws(() => verifyRequest(signed({ grant: undefined }), {
    ...host, lookup: () => assert.fail('denied operations must not consult history'),
  }), { code: 'grant-denied' })
  for (const patch of [{ requestId: 'req2' }, { index: 1 }]) {
    assert.notEqual(verifyRequest(signed(patch), history).key, key)
  }
  for (const field of ['workspaceId', 'rootId', 'runId', 'sessionId']) {
    const other = { ...actor, [field]: 'other' }
    const raw = signed({ actor: other, grant: { ...grant, actor: other } })
    assert.notEqual(verifyRequest(raw, { ...history, actor: other }).key, key)
  }
  for (const patch of [{ requestId: '' }, { index: -1 }, { index: 1.5 }, { index: 2 ** 53 }]) {
    assert.throws(() => verifyRequest(signed(patch), host), { code: 'invalid-input' })
  }
})

test('grants distinguish directory, receipt, invitation and board actions', () => {
  for (const input of [
    { command: 'query', view: 'peers' }, { command: 'query', view: 'receipt', key: 'a' },
    { command: 'contact', action: 'invite', question: '一起检查？' },
    { command: 'record', action: 'claim', id: 't', revision: 1 },
  ]) {
    const capability = input.view ?? input.action
    const ok = signed({ command: input, grant: { actor, capability } })
    assert.deepEqual(verifyRequest(ok, host).request.command, input)
    assert.throws(() => verifyRequest(signed({ command: input }), host), { code: 'grant-denied' })
  }
})

test('controlled reads bind the exact version, grant and UTF-8 half-open byte boundaries', () => {
  const source = { ...ref, text: 'A中BZ' }
  const read = (params: object = {}) => signed({
    grant: { actor, capability: 'fragment', read: fragment },
    command: { command: 'query', view: 'fragment', ref, offset: 1, bytes: 4, ...params },
  })
  assert.deepEqual(readFragment(read(), host, source), { fragment, text: '中B' })
  assert.throws(() => readFragment(read(), host, { ...source, version: 'v3' }), { code: 'grant-denied' })
  for (const params of [{ offset: 0 }, { bytes: 5 }, { ref: { ...ref, id: 'other' } }]) {
    assert.throws(() => verifyRequest(read(params), host), { code: 'grant-denied' })
  }
  for (const params of [{ offset: 2, bytes: 3 }, { bytes: 2 }]) {
    assert.throws(() => readFragment(read(params), host, source), { code: 'invalid-range' })
  }
  assert.throws(() => readFragment(read(), host, { ...source, text: 'A中' }), { code: 'invalid-range' })
  const page = signed({ grant: { actor, capability: 'fragment', read: { ...fragment, start: 0 } },
    command: { command: 'query', view: 'fragment', ref } })
  assert.equal(readFragment(page, host, source).text, 'A中B')
  assert.throws(() => readFragment(signed(), host, source), { code: 'grant-denied' })
})

test('received, opened and self-reported adoption stay distinct and cannot change evidence identity', () => {
  const received = { actor, state: 'received', pointer: ref }
  const opened = { actor, state: 'opened', fragment }
  const adopted = { actor, state: 'adopted', fragment, source: 'self-report' }
  assert.deepEqual(advanceEvidence(undefined, received), received)
  assert.deepEqual(advanceEvidence(received, opened), opened)
  assert.deepEqual(advanceEvidence(opened, adopted), adopted)
  for (const [from, to] of [
    [received, adopted], [opened, received], [adopted, opened],
    [opened, { ...adopted, source: 'inferred' }], [received, { ...opened, state: 'done' }],
    [received, { ...opened, actor: { ...actor, generation: 'g2' } }],
    [received, { ...opened, fragment: { ...fragment, version: 'v3' } }],
    [opened, { ...adopted, fragment: { ...fragment, start: 0 } }],
  ]) {
    assert.throws(() => advanceEvidence(from, to), { code: 'invalid-transition' })
  }
})
