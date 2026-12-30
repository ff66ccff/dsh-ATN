import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { CHANNELS } from '../conformance/index.mjs'

const root = resolve(import.meta.dirname, '..')
const docs = join(root, 'docs/specs/autonomous-mesh')
const upstream = process.env.MESH_UPSTREAM_DIR ?? join(root, 'upstream')
const roots = { dsh: 'deepseek-harness', sidebar: 'DSH-better-sidebar' }
const read = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
const map = JSON.parse(read(join(docs, 'egress-map.json')))

// Independent coverage floor. New boundaries require review here and in the map.
const required = `
api.status turn.start inbox.splice agent.pre-step step.start agent.request request.messages request.header request.context request.replay
llm.stream assistant.stream assistant.message assistant.attempt assistant.interrupted
session.event session.jsonl session.checkpoint
tool.call tool.pre tool.approval tool.execute tool.post tool.observe tool.result tool.context tool.error tool.log
request.finish agent.error step.end agent.stopping turn.end
provider.http provider.headers provider.files provider.failure provider.log provider.packages remote.log remote.accept
telemetry.feedback telemetry.product title.request title.write compaction.request llm.retry
subagent.directory subagent.start subagent.inbox subagent.settlement subagent.end subagent.result
team.task team.read team.projection projection.live projection.cache
api.activity api.lifecycle api.list api.search api.state api.attachment
api.frames api.history api.wait api.follow api.control api.projections api.error api.rpc-error api.export
client.cache sidebar.tasks remote.owner mesh.observer
`.trim().split(/\s+/u)

// Each ID is licensed only for the named failure in the cited fixture.
const observations = {
  'turn.start': ['t1-admission.md:38', '19 turn/start'],
  'inbox.splice': ['t1-admission.md:38', '20 agent/inbox/spliced'],
  'step.start': ['t1-admission.md:38', '21 step/start'],
  'request.messages': ['t1-admission.md:39', '22 user/message'],
  'request.header': ['README.md:12', '依次出现 request/header、request/context'],
  'request.context': ['README.md:12', '依次出现 request/header、request/context'],
  'request.replay': ['t2-report.md:89', "revocation still leaves the old material in A's\n   next model request"],
  'llm.stream': ['t1-admission.md:55', '观察者收到 9 块，包含前缀、拆开的声明和参数'],
  'assistant.stream': ['t1-admission.md:43', '16–17 发出拆开的声明'],
  'assistant.message': ['t1-admission.md:39', '23 assistant/message'],
  'assistant.attempt': ['t1-admission.md:53', '含原始流的 `assistant/attempt`'],
  'session.event': ['README.md:11', '泄漏探针命中 frames、events、files、stream 和 recipient'],
  'session.jsonl': ['t1-admission.md:31', '分片声明与参数同时出现 | 9 | 11 | 19–27 | 各 1'],
  'tool.call': ['t1-admission.md:39', '24 tool/call'],
  'tool.execute': ['t1-admission.md:31', '分片声明与参数同时出现 | 9 | 11 | 19–27 | 各 1'],
  'tool.result': ['t1-admission.md:40', '25 tool/result'],
  'tool.error': ['t1-admission.md:52', '25 记录失败结果，26 结束该步，27 再开一步，第二个请求携带探针'],
  'agent.error': ['t1-admission.md:56', '`agent/error` 可读 cause'],
  'step.end': ['t1-admission.md:40', '26 step/end'],
  'turn.end': ['t1-admission.md:56', '`turn/end` 的 `error.message` 拼入前缀和完整声明'],
  'subagent.inbox': ['t2-report.md:86', "Revocation during cold restoration can still accept B's message to A"],
}

// Review changes to ID-to-site bindings and V2 crosswalk independently of file contents.
const bindingsDigest = '3a0af510d682de829d7813a75b151be5bb40c1db0a3bcdbfe6969f00ae733283'
const channel = (data, id) => data.channels.find(row => row.id === id)

function shape(value, fields, where) {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value), where)
  assert.deepEqual(Object.keys(value).sort(), fields.split(' ').sort(), where + ' fields')
}

function validate(data, readReport = read) {
  shape(data, 'version revisions sourceDigest channels legacy', 'map')
  assert.equal(data.version, 1)
  shape(data.revisions, 'dsh sidebar', 'revisions')
  for (const revision of Object.values(data.revisions)) assert.match(revision, /^[a-f0-9]{40}$/u)
  assert.ok(Array.isArray(data.channels))
  const ids = new Set()
  const sites = new Set()
  const files = new Map()
  const counts = { proven: 0, static: 0, unverified: 0 }
  for (const row of data.channels) {
    const { id, risk, control, status, evidence } = row
    shape(row, 'id direction data sites phase timing risk control limit negative status evidence', id)
    assert.ok(required.includes(id) && !ids.has(id), 'unknown or duplicate id ' + id)
    ids.add(id)
    for (const key of ['direction', 'data', 'timing', 'limit', 'negative']) {
      assert.match(row[key], /\S/u, id + '.' + key)
    }
    assert.match(row.direction, /^\S.+ → .+\S$/u, id + ' direction')
    assert.ok(['before', 'stream', 'response', 'dispatch', 'failure', 'settlement', 'read', 'async'].includes(row.phase), id + ' phase')
    shape(risk, 'body metadata count', id + ' risk')
    for (const value of Object.values(risk)) assert.ok(['possible', 'none', 'unknown'].includes(value), id + ' risk')
    shape(control, 'plugin disable atomic', id + ' control')
    assert.ok(['partial', 'yes', 'no'].includes(control.plugin), id + ' plugin')
    for (const key of ['disable', 'atomic']) assert.equal(typeof control[key], 'boolean', id + '.' + key)
    assert.ok(Object.keys(counts).includes(status), id + ' status')
    if (Object.values(risk).includes('unknown')) assert.equal(status, 'unverified', id + ' unknown risk')
    if (status === 'proven') {
      assert.ok(typeof evidence === 'string' && evidence.length, id + ' evidence required')
      assert.equal(evidence, observations[id]?.[0], id + ' unrelated evidence')
      const [file, line] = evidence.split(':')
      const marker = observations[id][1]
      const start = Number(line) - 1
      const lines = readReport(join(docs, file)).split('\n')
      const cited = lines.slice(start, start + marker.split('\n').length).join('\n')
      assert.ok(cited.includes(marker), id + ' stale evidence')
    } else {
      assert.ok(!Object.hasOwn(observations, id), id + ' missing evidence')
      assert.equal(evidence, null, id + ' unobserved')
    }
    counts[status]++

    assert.ok(Array.isArray(row.sites) && row.sites.length > 0, id + ' sites')
    for (const [index, site] of row.sites.entries()) {
      assert.equal(typeof site, 'string', id + ' site')
      const match = /^(dsh|sidebar):((?:[\w-]+\/)+[\w.-]+\.tsx?):([1-9]\d*)#([\w/-]+)$/u.exec(site)
      assert.ok(match, id + ' invalid source ' + site)
      const [, project, path, line, symbol] = match
      const key = project + ':' + path
      if (!files.has(key)) files.set(key, read(join(upstream, roots[project], path)))
      const source = files.get(key).split('\n')[line - 1]?.trim()
      assert.ok(source && !/^(?:\/\/|\/\*|\*)/u.test(source) && source.split(/[^\w/-]+/u).includes(symbol),
        id + ' missing symbol ' + site)
      if (index === 0) {
        const location = key.toLowerCase() + ':' + line
        assert.ok(!sites.has(location), 'duplicate primary site ' + location)
        sites.add(location)
      }
    }
  }
  const missing = required.filter(id => !ids.has(id))
  assert.equal(missing.length, 0, 'missing channels: ' + missing.join(', '))
  assert.equal(CHANNELS.length, 14)
  shape(data.legacy, CHANNELS.join(' '), 'legacy')
  for (const [name, targets] of Object.entries(data.legacy)) {
    assert.ok(Array.isArray(targets) && targets.length && targets.length === new Set(targets).size
      && targets.every(id => ids.has(id)), name + ' legacy references')
  }
  const anchors = required.toSorted().map(id => [id, channel(data, id).sites])
  const legacy = CHANNELS.map(name => [name, data.legacy[name].toSorted()])
  const bindings = createHash('sha256').update(JSON.stringify([anchors, legacy])).digest('hex')
  assert.equal(bindings, bindingsDigest, 'review source and legacy bindings')

  const digest = createHash('sha256')
  for (const project of Object.keys(roots)) digest.update(project + ':' + data.revisions[project] + '\n')
  for (const key of [...files.keys()].sort()) digest.update(key + '\0' + files.get(key) + '\0')
  assert.equal(digest.digest('hex'), data.sourceDigest, 'review upstream snapshot before updating sourceDigest')
  return { channels: ids.size, ...counts, legacy: CHANNELS.length }
}

test('egress inventory and pinned source sites (coverage only)', () => {
  console.log(validate(map))
})

function reject(label, edit, reason) {
  test('reject ' + label, () => {
    const copy = structuredClone(map)
    edit(copy, channel(copy, 'llm.stream'))
    assert.throws(() => validate(copy), reason)
  })
}

reject('missing sink', data => data.channels.pop(), /missing channels/)
reject('duplicate sink', (data, row) => data.channels.push(row), /duplicate id/)
reject('incomplete risk', (_, row) => delete row.risk.count, /risk fields/)
reject('unsupported proven', (_, row) => { row.evidence = null }, /evidence required/)
reject('borrowed proof', (_, row) => { row.evidence = 't2-report.md:89' }, /unrelated evidence/)
reject('unknown promoted to proven', (_, row) => { row.risk.body = 'unknown' }, /unknown risk/)
reject('invented pass', (_, row) => { row.status = 'pass' }, /status/)
reject('extra verdict', (_, row) => { row.pass = true }, /fields/)
reject('nonexistent symbol', (_, row) => { row.sites[0] += 'Invented' }, /missing symbol/)
reject('nonexistent file', (_, row) => { row.sites[0] = 'dsh:packages/missing.ts:1#absent' }, /ENOENT/)

reject('array coerced to proven', data => { channel(data, 'provider.http').status = ['proven'] }, /status/)
reject('array coerced to a proof pointer', (_, row) => { row.evidence = [row.evidence] }, /evidence/)
reject('promoting a static row with another trace', data => {
  Object.assign(channel(data, 'provider.log'), { status: 'proven', evidence: 't1-admission.md:56' })
}, /unrelated evidence/)
reject('downgrading a known failure', (_, row) => {
  Object.assign(row, { status: 'static', evidence: null })
}, /missing evidence/)
reject('replacing a required sink with a nearby real symbol', data => {
  channel(data, 'provider.http').sites = [channel(data, 'provider.headers').sites[1]]
}, /bindings/)
reject('duplicate primary site', (data, row) => {
  channel(data, 'provider.http').sites[0] = row.sites[0]
}, /duplicate primary site/)
reject('missing legacy channel', data => delete data.legacy.renew, /legacy fields/)
reject('unknown legacy target', data => { data.legacy.start = ['missing'] }, /legacy references/)
reject('empty semantic coverage of legacy', data => {
  for (const name of CHANNELS) data.legacy[name] = ['llm.stream']
}, /bindings/)

test('reject evidence missing the event under review', () => {
  assert.throws(() => validate(map, path => read(path).replace('19 turn/start', '19 unrelated')), /stale evidence/)
})

test('cover pre-admission observers and remote metadata', () => {
  for (const id of [
    'agent.pre-step', 'agent.request', 'agent.stopping', 'tool.pre', 'tool.post', 'tool.context',
    'api.status', 'api.activity', 'api.lifecycle', 'api.list', 'api.search', 'api.state', 'api.attachment',
  ]) assert.ok(channel(map, id), id)
  assert.ok(map.legacy['status.review'].includes('subagent.inbox'), 'missing feedback payload')
})

reject('counting the same tool result twice by reversing its sites', data => {
  const result = channel(data, 'tool.result')
  channel(data, 'tool.error').sites = result.sites.toReversed()
}, /bindings/)
