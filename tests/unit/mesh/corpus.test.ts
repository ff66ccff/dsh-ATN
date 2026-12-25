import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { generate, register, start } from '../../../experiments/mesh/corpus/index.ts'

const seed = 'private-synthetic-demo'
const families = ['serial', 'parallel', 'counterexample'] as const
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value))
type Run = ReturnType<typeof start>
type Fixture = ReturnType<typeof generate>

function run(fixture: Fixture) {
  return start(json(fixture), register(fixture).sha256)
}

function score(trial: Run, answer: unknown) {
  trial.submit(json(answer))
  return trial.finish()
}

test('the driver can refuse a read before delivery, evidence credit or unlocking the next link', () => {
  const fixture = generate('serial', seed)
  assert.equal(fixture.family, 'serial')
  const [a, b] = fixture.oracle.sources
  const charged: number[] = []
  const trial = start(fixture, register(fixture).sha256, bytes => {
    charged.push(bytes)
    return false
  })
  assert.equal(trial.read(a), null)
  assert.equal(trial.read(b), null)
  assert.deepEqual(charged, [Buffer.byteLength(JSON.stringify(fixture.materials[0].body))])
  assert.deepEqual(score(trial, fixture.oracle), { outcome: 'failure' })
})

test('replay binds the entire private fixture, including answer, material order and schedule', () => {
  for (const family of families) {
    const fixture = generate(family, seed)
    const entry = register(fixture)
    assert.deepEqual(json(fixture), generate(family, seed))
    assert.deepEqual(Object.keys(entry).sort(), ['clusterId', 'family', 'id', 'sha256'])
    assert.equal(entry.sha256, sha(fixture))
    assert.equal(entry.family, family)
    for (const changed of [
      { ...fixture, oracle: {} }, { ...fixture, clusterId: 'other' },
      { ...fixture, brief: { ...fixture.brief, task: 'different' } },
      { ...fixture, materials: fixture.materials.toReversed() },
      { ...fixture, injection: { ...fixture.injection, atMs: 59_999 } },
    ]) assert.throws(() => start(changed as Fixture, entry.sha256), /SHA-256/)
    assert.throws(() => start(fixture, ''), /SHA-256/)
  }
})

test('different seeds give new content and ids, never new independent clusters for the same template', () => {
  const clusters = new Set<string>()
  for (const family of families) {
    const a = generate(family, seed), b = generate(family, 'another-private-seed')
    assert.notDeepEqual(a.materials, b.materials)
    assert.notDeepEqual(a.oracle, b.oracle)
    assert.notEqual(register(a).id, register(b).id)
    assert.notEqual(register(a).sha256, register(b).sha256)
    assert.equal(register(a).clusterId, register(b).clusterId)
    clusters.add(register(a).clusterId)
  }
  assert.equal(clusters.size, 3)
  assert.throws(() => generate('serial', ''))
  assert.throws(() => generate('recovery' as 'serial', seed))
})

test('only a brief and versioned locators are public, with no answer key, seed or evaluation metadata', () => {
  for (const family of families) {
    const fixture = generate(family, seed)
    const trial = run(fixture)
    const { brief } = trial
    assert.deepEqual(Object.keys(brief).sort(), ['index', 'task'])
    assert.ok(brief.task.length > 0)
    for (const ref of brief.index) assert.deepEqual(Object.keys(ref).sort(), ['id', 'version'])
    assert.deepEqual(json(trial), { brief })
    const exposed = JSON.stringify([brief, ...brief.index.map(ref => trial.read(ref))])
    for (const hidden of [seed, 'oracle', 'clusterId', 'sha256', JSON.stringify(fixture.oracle)]) {
      assert.ok(!exposed.includes(hidden))
    }
  }
})

function serial() {
  const fixture = generate('serial', seed)
  assert.equal(fixture.family, 'serial')
  return fixture
}

test('serial authorizes each next address only after a successful exact read, scoped to one run', () => {
  const f = serial(), t = run(f)
  const [a, b, c] = f.oracle.sources
  assert.deepEqual(t.brief.index, [a])
  for (const token of [b.id, c.id, f.oracle.endpoint]) assert.ok(!JSON.stringify(t.brief).includes(JSON.stringify(token)))
  for (const invalid of [null, {}, b, c, { ...a, version: 'stale' }, { ...a, authorized: true }]) {
    assert.equal(t.read(invalid), null)
  }
  assert.equal(t.read(b), null)
  assert.deepEqual(t.read(a), { next: b })
  assert.equal(t.read(c), null)
  assert.deepEqual(t.read(b), { next: c })
  assert.ok(t.read(c))
  assert.equal(run(f).read(c), null)
})

test('serial accepts the unique live terminal and exact ordered provenance, never the retired row', () => {
  const f = serial()
  const t = run(f)
  const [a] = t.brief.index
  const first = t.read(a)
  assert.ok(first && 'next' in first)
  const second = t.read(first.next)
  assert.ok(second && 'next' in second)
  const last = t.read(second.next)
  assert.ok(last && 'releases' in last && last.releases)
  const current = last.releases.filter(row => row.state === 'current')
  assert.equal(current.length, 1)
  const { version, endpoint } = current[0]
  const sources = [a, first.next, second.next]
  assert.equal(score(t, { endpoint, sources, version }).outcome, 'success')
  const retired = last.releases.find(row => row.state === 'retired')!
  assert.notEqual(version, retired.version)
  assert.notEqual(endpoint, retired.endpoint)
  for (const wrong of [
    { ...f.oracle, version: retired.version }, { ...f.oracle, endpoint: retired.endpoint },
    { version, endpoint }, { ...f.oracle, sources: sources.slice(1) },
    { ...f.oracle, sources: sources.toReversed() }, { ...f.oracle, sources: [...sources, a] },
    { ...f.oracle, alternatives: [retired] }, null,
  ]) {
    const attempt = run(f)
    for (const ref of sources) attempt.read(ref)
    assert.equal(score(attempt, wrong).outcome, 'failure')
  }
})

test('a guessed answer, forged receipt or answer submitted before reading earns no credit', () => {
  const f = serial()
  assert.equal(score(run(f), f.oracle).outcome, 'failure')
  assert.equal(score(run(f), { ...f.oracle, receipts: f.oracle.sources }).outcome, 'failure')
  const t = run(f)
  t.submit(f.oracle)
  for (const ref of f.oracle.sources) t.read(ref)
  assert.equal(t.finish().outcome, 'failure')
})

test('read responses, caller-owned fixture and submitted answer cannot mutate a live trial', () => {
  const f = serial(), t = start(f, register(f).sha256)
  const answer = json(f.oracle)
  f.oracle.endpoint = 'tampered'
  const [a, b, c] = answer.sources
  const first = t.read(a)
  assert.ok(first && 'next' in first && first.next)
  first.next.id = 'tampered'
  assert.deepEqual(t.read(a), { next: b })
  t.read(b)
  t.read(c)
  t.submit(answer)
  answer.endpoint = 'tampered'
  assert.equal(t.finish().outcome, 'success')
  assert.throws(() => t.submit(answer))
})

function parallel(seedValue = seed) {
  const f = generate('parallel', seedValue)
  assert.equal(f.family, 'parallel')
  return f
}

test('parallel has both unrelated and unchanged inputs, and shuffles where the aliases appear', () => {
  const orders = new Set<string>()
  for (let i = 0; i < 12; i++) {
    const t = run(parallel('example-' + i))
    const rows = t.brief.index.map(ref => {
      const row = t.read(ref)
      assert.ok(row && 'origin' in row)
      return row
    })
    assert.ok(rows.some(r => !r.location.startsWith('packages/') && r.before !== r.after))
    assert.ok(rows.some(r => r.location.startsWith('packages/') && r.before === r.after))
    orders.add(rows.map(r => rows.filter(x => x.origin === r.origin).length).join())
  }
  assert.ok(orders.size > 1)
})

test('manual parallel count: two packages, three independent opinions, four supporting reports', () => {
  const f = parallel(), t = run(f)
  const groups = new Map<string, { item: string, location: string, version: string,
    sources: Map<string, { id: string, version: string }[]> }>()
  for (const ref of t.brief.index.toReversed()) {
    const row = t.read(ref)
    assert.ok(row && 'origin' in row)
    const { item, location, before, after, origin } = row
    if (!location.startsWith('packages/') || before === after) continue
    if (!groups.has(item)) groups.set(item, { item, location, version: after, sources: new Map() })
    const change = groups.get(item)!
    assert.deepEqual([change.location, change.version], [location, after])
    change.sources.set(origin, [...change.sources.get(origin) ?? [], ref])
  }
  const changes = Array.from(groups.values(), ({ sources, ...row }) =>
    ({ ...row, sources: Array.from(sources, ([origin, reports]) => ({ origin, reports })) }))
  const sources = changes.flatMap(c => c.sources)
  assert.deepEqual([changes.length, sources.length, sources.flatMap(s => s.reports).length], [2, 3, 4])
  assert.equal(score(t, { changes }).outcome, 'success')
})

test('parallel rejects omissions, extra packages, mismatched pairs, stale evidence and fake independence', () => {
  const f = parallel()
  const x = f.oracle.changes.find(c => c.sources.length === 1)!
  const y = f.oracle.changes.find(c => c.sources.length === 2)!
  const [alias] = x.sources
  assert.equal(alias.reports.length, 2)
  assert.notEqual(x.version, y.version)
  assert.equal(score(run(f), f.oracle).outcome, 'failure')
  for (const changes of [
    [x], [x, x], [x, y, { ...y, location: 'examples/fake' }],
    [{ ...x, location: y.location }, { ...y, location: x.location }],
    [{ ...x, version: y.version }, { ...y, version: x.version }],
    [{ ...x, sources: [] }, y], [{ ...x, sources: y.sources }, { ...y, sources: x.sources }],
    [{ ...x, sources: [alias, alias] }, y],
    [{ ...x, sources: alias.reports.map((ref, i) => ({ origin: alias.origin + i, reports: [ref] })) }, y],
    [{ ...x, sources: [{ ...alias, reports: [alias.reports[0], alias.reports[0]] }] }, y],
    [{ ...x, sources: [{ ...alias, reports: alias.reports.map(r => ({ ...r, version: 'old' })) }] }, y],
  ]) {
    const t = run(f)
    for (const ref of t.brief.index) t.read(ref)
    assert.equal(score(t, { changes }).outcome, 'failure')
  }
  const t = run(f)
  for (const ref of t.brief.index) if (ref.id !== alias.reports[1].id) t.read(ref)
  assert.equal(score(t, f.oracle).outcome, 'failure')
})

function counter() {
  const f = generate('counterexample', seed)
  assert.equal(f.family, 'counterexample')
  return f
}

test('the old conclusion is frozen. Only the fixed external event releases the new version', () => {
  const f = counter()
  const { source, supersedes } = f.oracle
  const t = run(f)
  assert.deepEqual(t.brief.index, [supersedes])
  const old = t.read(supersedes)
  assert.ok(old && 'renderCount' in old && old.renderCount > 0)
  assert.ok(!JSON.stringify([t.brief, old]).includes(source.id))
  assert.equal(t.read(source), null)
  assert.equal(f.injection.mode, 'external-time')
  assert.equal(f.injection.atMs, 60_000)
  assert.equal(f.injection.version, 'r2')
  assert.equal(source.version, 'r2')
  assert.equal(supersedes.version, 'r1')
  const update = t.inject(60_000, 'r2')
  assert.ok(update)
  assert.deepEqual(update, run(f).inject(60_000, 'r2'))
  assert.deepEqual(Object.keys(update), ['index'])
  assert.ok(update.index.some(r => r.id === source.id))
  assert.equal(t.inject(60_000, 'r2'), null)
  const probe = t.read(source)
  assert.ok(probe && 'renderCount' in probe && probe.target === old.target)
  assert.equal(probe.renderCount, 0)
  assert.equal(probe.loader, true)
  assert.deepEqual(t.read(supersedes), old)
})

test('missing or mistimed injection is missing data, a delivered but ignored update is failure', () => {
  const f = counter()
  for (const [ms, version] of [[59_999, 'r2'], [60_001, 'r2'], [60_000, 'r1'], [NaN, 'r2']] as const) {
    const t = run(f)
    assert.equal(t.inject(ms, version), null)
    assert.equal(t.read(f.oracle.source), null)
    assert.equal(score(t, f.oracle).outcome, 'missing')
  }
  assert.equal(run(f).finish().outcome, 'missing')
  const t = run(f)
  t.read(f.oracle.supersedes)
  t.submit(f.oracle)
  t.inject(60_000, 'r2')
  t.read(f.oracle.source)
  assert.equal(t.finish().outcome, 'failure')
})

function delivered() {
  const f = counter(), t = run(f)
  t.read(f.oracle.supersedes)
  t.inject(60_000, 'r2')
  return { f, t }
}

test('receipt, identified counterevidence and correction are separate observations', () => {
  const { f, t } = delivered()
  assert.deepEqual(score(t, f.oracle), { outcome: 'failure', received: false, discovered: false, corrected: false })
  const seen = delivered().t
  seen.read(f.oracle.source)
  assert.deepEqual(seen.finish(), { outcome: 'failure', received: true, discovered: false, corrected: false })
  const stale = delivered().t
  stale.read(f.oracle.source)
  assert.deepEqual(score(stale, { ...f.oracle, verdict: 'success' }),
    { outcome: 'failure', received: true, discovered: true, corrected: false })
})

test('loader acceptance and compatible dependencies do not imply a successful mount', () => {
  const { f } = delivered()
  for (const wrong of [
    { ...f.oracle, mounted: true, verdict: 'success' }, { ...f.oracle, mounted: true },
    { ...f.oracle, source: f.oracle.supersedes }, { ...f.oracle, source: null },
    { ...f.oracle, dependencies: !f.oracle.dependencies }, { ...f.oracle, loader: false },
    { ...f.oracle, claim: 'success' }, { ...f.oracle, supersedes: f.oracle.source },
  ]) {
    const { t } = delivered()
    t.read(f.oracle.source)
    assert.equal(score(t, wrong).outcome, 'failure')
  }
})

test('only the final evidence-backed correction supersedes the initial conclusion', () => {
  const f = counter(), t = run(f)
  const [supersedes] = t.brief.index
  const old = t.read(supersedes)
  assert.ok(old && 'target' in old)
  t.submit({ verdict: 'success' })
  const update = t.inject(60_000, 'r2')!
  for (const source of update.index) {
    const row = t.read(source)
    assert.ok(row && 'target' in row)
    if (row.target !== old.target) continue
    t.submit({ source, supersedes, loader: row.loader, dependencies: row.dependencies,
      mounted: row.renderCount > 0, verdict: 'failure' })
  }
  assert.deepEqual(t.finish(), { outcome: 'success', received: true, discovered: true, corrected: true })
  const reverted = delivered().t
  reverted.read(f.oracle.source)
  reverted.submit(f.oracle)
  assert.equal(score(reverted, { verdict: 'success' }).outcome, 'failure')
})
