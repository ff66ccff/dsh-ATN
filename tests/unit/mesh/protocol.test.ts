import assert from 'node:assert/strict'
import { createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import test from 'node:test'
import {
  advanceEvidence, canonicalJson, negotiateVersion, parseCommand, readFragment, requestSigningBytes, verifyRequest,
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

test('fixed v1 Ed25519 vector pins canonical UTF-8 bytes, operation key and fingerprint', () => {
  const identity = '{"generation":"g1","grantEpoch":3,"rootId":"r","runId":"run","sessionId":"a","workspaceId":"w"}'
  const body = '{"actor":' + identity + ',"command":{"action":"invite","command":"contact","question":"一起检查？"},'
    + '"grant":{"actor":' + identity + ',"capability":"invite"},"index":0,"requestId":"req","version":1}'
  const key = Buffer.from('MCowBQYDK2VwAyEARqASFaJN3Zzx41QzqdCOnPTLAjSId6WohxFpAyK7hOg=', 'base64')
  const signature = 'Yh6TMyROwRuLk7rw1a2lbsQK8bWdGFXl8SbEVzIDhDETNA9ezu0yYaQYLm-G0kIcH-_ADlAscyDAK9ejPC5eAA'
  const raw = JSON.stringify({ signature, ...JSON.parse(body) })
  const verified = verifyRequest(raw, { ...host, publicKey: createPublicKey({ key, type: 'spki', format: 'der' }) })
  assert.deepEqual(requestSigningBytes(verified.request), Buffer.from('mesh/request/v1\n' + body))
  assert.equal(verified.key, 'ROwDB5jdaUg2Ifq9SLoxMdnuTA4b0o1huG7P9IFbhJE')
  assert.equal(verified.fingerprint, 'nxoo6PyB8Ek5W67TVanUle2dSs33sie1ZX9AYMCoLrU')
})

test('v1 canonical bytes preserve arrays, sort keys recursively and never coerce non-JSON data', () => {
  assert.equal(canonicalJson({ z: [{ b: 2, a: 1 }, '中'], a: true }), '{"a":true,"z":[{"a":1,"b":2},"中"]}')
  for (const value of [Infinity, NaN, undefined, { x: undefined }, [, 1], '\ud800', 2 ** 53, new Date()]) {
    assert.throws(() => canonicalJson(value), { code: 'invalid-input' })
  }
})

test('canonical data excludes proxies, raw JSON, accessors and hidden or lossy state', () => {
  let reads = 0
  const getter = { get text() { reads++; return 'x' } }
  const proxy = new Proxy(command, { getPrototypeOf() { reads++; return Object.prototype } })
  const raw = (JSON as JSON & { rawJSON(text: string): unknown }).rawJSON('1')
  for (const value of [
    proxy, raw, getter, Object.create(command), { [Symbol('extra')]: true },
    Object.defineProperty({}, 'toJSON', { value: () => 'x' }),
    Object.assign([1], { extra: true }), -0, { ['\ud800']: 1 },
  ]) {
    assert.throws(() => canonicalJson(value), { code: 'invalid-input' })
  }
  assert.throws(() => parseCommand(proxy), { code: 'invalid-input' })
  assert.equal(reads, 0)
})

test('negotiation and evidence never read accessors or accept inherited state', () => {
  let reads = 0
  const versions = Object.defineProperty([], '0', { enumerable: true, get() { reads++; return 1 } })
  assert.throws(() => negotiateVersion(versions), { code: 'invalid-input' })
  const received = { actor, state: 'received', pointer: ref }
  const opened = { actor, state: 'opened', fragment }
  for (const bad of [
    Object.create(received), { ...received, get pointer() { reads++; return ref } },
    { ...received, actor: { ...actor, grantEpoch: -0 } },
    { ...received, pointer: Object.create(ref) }, { ...received, actor: { ...actor, runId: '\ud800' } },
  ]) {
    assert.throws(() => advanceEvidence(undefined, bad), { code: 'invalid-transition' })
    assert.throws(() => advanceEvidence(bad, opened), { code: 'invalid-transition' })
  }
  assert.equal(reads, 0)
})

test('prototype properties cannot fill missing fields before parsing, signing checks or admission', () => {
  const ok = signed({ grant: { actor, capability: 'peers' }, command: { command: 'query', view: 'peers' } })
  const missing = ok.replace(',"view":"peers"', '')
  let lookups = 0
  const tracked = { ...host, lookup() { lookups++; return undefined } }
  Object.defineProperty(Object.prototype, 'view', { value: 'peers', writable: true, configurable: true })
  try {
    assert.throws(() => verifyRequest(missing, tracked), { code: 'invalid-input' })
    assert.throws(() => parseCommand({ command: 'query' }), { code: 'invalid-input' })
    assert.throws(() => parseCommand('{"command":"query"}'), { code: 'invalid-input' })
  } finally {
    Reflect.deleteProperty(Object.prototype, 'view')
  }
  assert.equal(lookups, 0)
})

test('inherited optional ranges cannot turn an unowned reference into a valid contact', () => {
  const bare = signed({ grant: { actor, capability: 'send', share: [fragment] } })
  const removed = signed().replace('"opened":' + JSON.stringify([fragment]) + ',', '')
  Object.defineProperty(Object.prototype, 'opened', { value: [fragment], writable: true, configurable: true })
  try {
    assert.throws(() => verifyRequest(removed, host), { code: 'invalid-signature' })
    assert.throws(() => verifyRequest(bare, host), { code: 'evidence-not-owned' })
  } finally {
    Reflect.deleteProperty(Object.prototype, 'opened')
  }
})

test('no accepted projection may expose inherited unsigned fields to the caller', () => {
  const invite = { command: 'contact', action: 'invite', question: 'Check?' }
  const raw = signed({ command: invite, grant: { actor, capability: 'invite' } })
  let calls = 0
  const tracked = { ...host, lookup() { calls++; return undefined } }
  for (const field of ['refs', 'opened', 'share']) {
    Object.defineProperty(Object.prototype, field, { configurable: true, get() { calls++; return [fragment] } })
    try {
      assert.throws(() => verifyRequest(raw, tracked), { code: 'invalid-input' })
      if (field === 'refs') assert.throws(() => parseCommand(invite), { code: 'invalid-input' })
    } finally {
      Reflect.deleteProperty(Object.prototype, field)
    }
  }
  assert.equal(calls, 0)
  assert.deepEqual(verifyRequest(raw, tracked).request.command, invite)
})

test('canonicalization never silently disagrees with an inherited serialization hook', () => {
  let calls = 0
  const raw = JSON.stringify(command)
  for (const proto of [Object.prototype, Array.prototype]) {
    Object.defineProperty(proto, 'toJSON', { configurable: true, get() { calls++; return () => null } })
    try {
      assert.throws(() => canonicalJson({ refs: [fragment] }), { code: 'invalid-input' })
      assert.throws(() => parseCommand(raw), { code: 'invalid-input' })
    } finally {
      Reflect.deleteProperty(proto, 'toJSON')
    }
  }
  assert.equal(calls, 0)
})

test('a prototype accessor cannot swallow a required field during schema projection', () => {
  const query = { command: 'query', view: 'peers' }
  const raw = signed({ command: query, grant: { actor, capability: 'peers' } })
  let calls = 0
  Object.defineProperty(Object.prototype, 'view', {
    configurable: true, get() { calls++; return 'tasks' }, set() { calls++ },
  })
  try {
    assert.throws(() => parseCommand(query), { code: 'invalid-input' })
    assert.throws(() => verifyRequest(raw, host), { code: 'invalid-input' })
  } finally {
    Reflect.deleteProperty(Object.prototype, 'view')
  }
  assert.equal(calls, 0)
})

test('wire ignores no extra fields and accepts only unambiguous integers and signature bytes', () => {
  const raw = signed()
  const signature: string = JSON.parse(raw).signature
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
  const alias = signature.slice(0, -1) + alphabet[alphabet.indexOf(signature.at(-1)!) + 1]
  assert.deepEqual(Buffer.from(alias, 'base64url'), Buffer.from(signature, 'base64url'))
  for (const proof of [alias, signature + '==']) {
    assert.throws(() => verifyRequest(raw.replace(signature, proof), host), { code: 'invalid-signature' })
  }
  for (const name of ['__proto__', 'constructor', 'prototype', 'toJSON']) {
    const extra = JSON.stringify(name) + ':true,'
    for (const field of ['"version":1', '"to":"b"', '"start":1', '"capability":"send"']) {
      assert.throws(() => verifyRequest(raw.replace(field, extra + field), host), { code: 'invalid-input' })
    }
  }
  for (const token of ['-0', '0.0', '0e0', '1e-900', '9007199254740992']) {
    assert.throws(() => verifyRequest(raw.replace('"index":0', '"index":' + token), host), { code: 'invalid-input' })
  }
  const duplicate = raw.replace('"to":"b"', '"\\u0074\\u006f" \n : "x", "to":"b"')
  assert.throws(() => verifyRequest(duplicate, host), { code: 'duplicate-key' })
  const literal = { ...command, text: '🌐\\":{ "to":"x", "to":"b" }\n\u2028' }
  assert.deepEqual(verifyRequest(signed({ command: literal }), host).request.command, literal)
})

test('wire rejects duplicate names before JSON parsing loses them, including escaped nested names', () => {
  const raw = signed()
  for (const duplicate of [
    raw.replace('"version":1', '"version":2,"version":1'),
    raw.replace('"version":1', '"__proto__":0,"__pr\\u006fto__":1,"version":1'),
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

test('contact endpoints need signed character boundaries for this material version before history', () => {
  let lookups = 0
  const tracked = { ...host, lookup() { lookups++; return undefined } }
  const cite = (start: number, end: number, share = [fragment]) => signed({
    command: { ...command, refs: [{ ...ref, start, end }] }, grant: { ...grant, share },
  })
  // A中BZ occupies [0,6). Coverage of [1,5) alone says nothing about interior offsets.
  const wrongVersion = { ...fragment, version: 'v1', start: 2 }
  for (const raw of [cite(2, 5), cite(1, 3), cite(2, 5, [fragment, wrongVersion])]) {
    assert.throws(() => verifyRequest(raw, tracked), { code: 'invalid-range' })
  }
  assert.equal(lookups, 0)
  const split = [{ ...fragment, end: 4 }, { ...fragment, start: 4 }]
  assert.equal(verifyRequest(cite(1, 4, split), tracked).replay, false)
  assert.equal(verifyRequest(cite(4, 5, split), tracked).replay, false)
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

test('only the live root may reassign and the signature binds the task, revision and target', () => {
  const task = { command: 'record', action: 'reassign', id: 't', revision: 2, to: 'b' }
  const reassign = (caller: typeof actor) => signed({
    actor: caller, grant: { actor: caller, capability: 'reassign' }, command: task,
  })
  let lookups = 0
  const tracked = { ...host, lookup() { lookups++; return undefined } }
  assert.throws(() => verifyRequest(reassign(actor), tracked), { code: 'grant-denied' })
  const root = { ...actor, sessionId: actor.rootId }
  const raw = reassign(root)
  const current = { ...tracked, actor: root }
  for (const forged of [
    raw.replace('"id":"t"', '"id":"t2"'), raw.replace('"revision":2', '"revision":3'),
    raw.replace('"to":"b"', '"to":"c"'), raw.replace('"requestId":"req"', '"requestId":"new"'),
  ]) {
    assert.throws(() => verifyRequest(forged, current), { code: 'invalid-signature' })
  }
  assert.equal(lookups, 0)
  assert.deepEqual(verifyRequest(raw, current).request.command, task)
  assert.equal(lookups, 1)
})

function pageRequest(read = fragment, params: object = {}) {
  return signed({
    grant: { actor, capability: 'fragment', read },
    command: { command: 'query', view: 'fragment', ref, offset: 1, ...params },
  })
}

test('rejected reads do not consult history or touch protected snapshot data', () => {
  const calls: string[] = []
  const tracked = { ...host, lookup() { calls.push('history'); return undefined } }
  const source = {
    get id() { calls.push('id'); return ref.id },
    get version() { calls.push('version'); return ref.version },
    get text() { calls.push('text'); return 'A中BZ' },
  }
  for (const [raw, code] of [
    [pageRequest().replace('"offset":1', '"offset":2'), 'invalid-signature'],
    [pageRequest(fragment, { offset: 0 }), 'grant-denied'],
    [pageRequest(fragment, { bytes: 5 }), 'grant-denied'],
    [signed({ grant: { ...grant, opened: [] } }), 'evidence-not-owned'],
    [signed({ grant: { ...grant, share: [{ ...fragment, end: 4 }] } }), 'grant-denied'],
    [signed({ grant: { ...grant, actor: { ...actor, grantEpoch: 2 } } }), 'grant-denied'],
    [signed(), 'grant-denied'],
  ]) {
    assert.throws(() => readFragment(raw, tracked, source), { code })
    assert.deepEqual(calls, [], code)
  }
  const stale = { ...tracked, actor: { ...actor, generation: 'g2' } }
  assert.throws(() => readFragment(pageRequest(), stale, source), { code: 'actor-mismatch' })
  assert.deepEqual(calls, [])
})

test('snapshot identity precedes history, conflict precedes content and a successful read loads text once', () => {
  const calls: string[] = []
  let prior: string | undefined
  const tracked = { ...host, lookup() { calls.push('history'); return prior } }
  const source = { ...ref, get text() { calls.push('text'); return 'A中BZ' } }
  const other = { ...ref, version: 'v3', get text() { calls.push('text'); return '' } }
  const raw = pageRequest()
  for (const invalid of [other, Object.create(source)]) {
    assert.throws(() => readFragment(raw, tracked, invalid), { code: 'grant-denied' })
    assert.deepEqual(calls, [])
  }
  prior = verifyRequest(signed(), host).fingerprint
  assert.throws(() => readFragment(raw, tracked, source), { code: 'operation-conflict' })
  assert.deepEqual(calls.splice(0), ['history'])
  prior = undefined
  assert.deepEqual(readFragment(raw, tracked, source), { fragment, text: '中B' })
  assert.deepEqual(calls, ['history', 'text'])
})

test('a retry cannot change the effective page through an implicit length or wider grant', () => {
  const { key, fingerprint } = verifyRequest(pageRequest(), host)
  const history = { ...host, lookup: (k: string) => k === key ? fingerprint : undefined }
  assert.equal(verifyRequest(pageRequest({ ...fragment, start: 0 }), history).replay, true)
  const wider = pageRequest({ ...fragment, end: 6 })
  assert.throws(() => verifyRequest(wider, history), { code: 'operation-conflict' })
})

test('host failures never leak raw errors or authorize reads without a history decision', () => {
  const fail = (): never => { throw new Error('private host diagnostic') }
  let reads = 0
  const source = { ...ref, get text() { reads++; return fail() } }
  for (const context of [{ ...host, lookup: fail }, { ...host, get actor() { return fail() } }]) {
    assert.throws(() => readFragment(pageRequest(), context, source), { code: 'host-unavailable', message: 'host-unavailable' })
    assert.equal(reads, 0)
  }
  assert.throws(() => readFragment(pageRequest(), host, source), { code: 'host-unavailable', message: 'host-unavailable' })
  assert.equal(reads, 1)
})

test('fragment offsets are bytes including BOM and supplementary code points', () => {
  const source = { ...ref, text: 'A\uFEFF😀Z' }
  const read = { ...fragment, end: 9 }
  assert.equal(readFragment(pageRequest(read), host, source).text, '\uFEFF😀Z')
  assert.equal(readFragment(pageRequest(read, { offset: 4, bytes: 4 }), host, source).text, '😀')
  for (const offset of [2, 3, 5, 6, 7]) {
    assert.throws(() => readFragment(pageRequest(read, { offset }), host, source), { code: 'invalid-range' })
    assert.throws(() => readFragment(pageRequest(read, { bytes: offset - 1 }), host, source), { code: 'invalid-range' })
  }
  assert.throws(() => readFragment(pageRequest(), host, { ...ref, text: 'A\ud800BZ' }), { code: 'invalid-range' })
})

test('an implicit page that splits a character fails without silently moving the signed endpoint', () => {
  const source = { ...ref, text: 'a'.repeat(8191) + '中' }
  const read = { ...ref, start: 0, end: 8194 }
  const raw = pageRequest(read, { offset: 0 })
  assert.equal(verifyRequest(raw, host).range?.end, 8192)
  assert.throws(() => readFragment(raw, host, source), { code: 'invalid-range' })
  const next = pageRequest(read, { offset: 8191 })
  assert.equal(readFragment(next, host, source).text, '中')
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
