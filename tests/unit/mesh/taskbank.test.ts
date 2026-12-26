import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { register, type Fixture } from '../../../experiments/mesh/corpus/index.ts'
import { makePlan } from '../../../experiments/mesh/plan.ts'
import { fixture } from './cases.ts'

const cli = 'experiments/mesh/corpus/index.ts'
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const read = (path: string) => readFileSync(path, 'utf8')
const seed = hash('synthetic taskbank unit tests only')

function command(...args: string[]) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
  assert.ok(!result.stdout.includes(seed) && !result.stderr.includes(seed))
  return result
}

function workspace(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'mesh-bank-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'bank'), seedFile = join(root, 'input')
  writeFileSync(seedFile, seed + '\n')
  const build = (out = dir, count = '2') =>
    command('generate', '--out', out, '--seed-file', seedFile, '--per-family', count)
  return { dir, root, seedFile, build }
}

function bank(t: TestContext) {
  const context = workspace(t)
  const { dir, build } = context
  const run = build()
  assert.equal(run.status, 0)
  assert.ok(run.stdout.trim(), 'generation must report a pinned pilot package and privacy counts')
  const summary = JSON.parse(run.stdout)
  const hidden = join(dir, 'private'), visible = join(dir, 'public')
  const manifest = JSON.parse(read(join(hidden, 'manifest.json')))
  const fixtures: Fixture[] = JSON.parse(read(join(hidden, 'fixtures.json')))
  const verify = (pin = summary.sha256) => command('verify', '--dir', dir, '--sha256', pin)
  return { ...context, summary, hidden, visible, manifest, fixtures, verify }
}

test('a fixed seed replays the whole pilot package with original v2 registrations and three clusters', t => {
  const { root, build, seedFile, summary, manifest, hidden, fixtures, verify } = bank(t)
  assert.equal(summary.sha256, hash(read(join(hidden, 'manifest.json'))))
  assert.equal(manifest.phase, 'pilot')
  assert.equal(summary.issuedRequests, 0)
  assert.equal(summary.questions, 6)
  assert.equal(summary.clusters, 3)
  assert.deepEqual(summary.byFamily, { serial: 2, parallel: 2, counterexample: 2 })
  assert.equal(new Set(fixtures.map(f => register(f).sha256)).size, 6)
  assert.equal(new Set(fixtures.map(f => f.clusterId)).size, 3)
  assert.deepEqual(manifest.questions, fixtures.map(register))
  const plan = makePlan({ ...fixture(1), version: 2, phase: 'pilot', questions: manifest.questions,
    counterexampleInjection: manifest.counterexampleInjection })
  assert.equal(plan.blocks.length, 18)
  const check = verify()
  assert.equal(check.status, 0)
  assert.deepEqual(JSON.parse(check.stdout), summary)
  assert.deepEqual(JSON.parse(build(join(root, 'replay')).stdout), summary)
  writeFileSync(seedFile, hash('different synthetic seed'))
  const other = JSON.parse(build(join(root, 'different')).stdout)
  assert.notEqual(other.sha256, summary.sha256)
  assert.equal(verify(other.sha256).status, 2)
  assert.equal(build().status, 2)
  assert.equal(verify().status, 0)
})

test('the complete public tree has only original initial briefs named by an open locator', t => {
  const { dir, visible, fixtures, summary } = bank(t)
  assert.deepEqual(readdirSync(dir).sort(), ['private', 'public'])
  assert.deepEqual(summary.privacy, { files: 6, locators: 16, violations: 0 })
  assert.deepEqual(readdirSync(visible).sort(), fixtures.map(f => f.brief.index[0].id + '.json').sort())
  const exposed = readdirSync(visible).map(name => read(join(visible, name))).join('\n')
  assert.doesNotMatch(exposed, /oracle|grader|family|cluster|seed|sha256|injection|materials|counterexample|evaluation/i)
  for (const f of fixtures) {
    const text = read(join(visible, f.brief.index[0].id + '.json'))
    assert.deepEqual(JSON.parse(text), f.brief)
    assert.deepEqual(Object.keys(f.brief).sort(), ['index', 'task'])
    assert.ok(!exposed.includes(JSON.stringify(f.oracle)) && !exposed.includes(seed))
    for (const ref of f.brief.index) {
      assert.deepEqual(Object.keys(ref).sort(), ['id', 'version'])
      assert.equal(ref.version, 'r1')
    }
    for (const { ref } of f.materials) {
      if (!f.brief.index.some(r => r.id === ref.id)) assert.ok(!exposed.includes(ref.id))
    }
    if (f.family === 'serial') assert.ok(!exposed.includes(f.oracle.endpoint))
    if (f.family === 'parallel') for (const row of f.oracle.changes) assert.ok(!exposed.includes(row.item))
  }
})

test('reject leaked fields, free-text hints, premature locators, duplicate keys and unlisted public files', t => {
  const { visible, fixtures, verify } = bank(t)
  const serial = fixtures.find(f => f.family === 'serial')!
  const { task, index } = serial.brief
  const file = join(visible, index[0].id + '.json'), original = read(file)
  for (const changed of [
    JSON.stringify({ task, index, oracle: serial.oracle }),
    JSON.stringify({ task: task + serial.oracle.endpoint, index }),
    JSON.stringify({ task, index: [{ ...index[0], clusterId: serial.clusterId }] }),
    JSON.stringify({ task, index: serial.oracle.sources }),
    JSON.stringify({ task, index: [{ ...index[0], version: 'r2' }] }),
    '{"task":"' + serial.oracle.endpoint + '",' + original.slice(1),
  ]) {
    writeFileSync(file, changed)
    const check = verify()
    assert.equal(check.status, 2)
    assert.ok(![check.stdout, check.stderr].join('').includes(serial.oracle.endpoint))
  }
  writeFileSync(file, original)
  assert.equal(verify().status, 0)
  writeFileSync(join(visible, '.backup'), JSON.stringify(serial.oracle))
  assert.equal(verify().status, 2)
})

test('reject private oracle, material, schedule, registration and executable drift before use', t => {
  const { hidden, fixtures, manifest, verify } = bank(t)
  const update = fixtures.find(f => f.family === 'counterexample')!
  for (const changed of [
    { ...update, oracle: { ...update.oracle, verdict: 'success' } },
    { ...update, injection: { ...update.injection, atMs: 0 } },
    { ...update, materials: update.materials.toReversed() },
  ]) {
    const file = join(hidden, 'fixtures.json'), original = read(file)
    writeFileSync(file, JSON.stringify(fixtures.map(f => f === update ? changed : f)) + '\n')
    assert.equal(verify().status, 2)
    writeFileSync(file, original)
  }
  const grader = join(hidden, 'index.ts'), source = read(grader)
  writeFileSync(grader, source + '\n// changed')
  assert.equal(verify().status, 2)
  writeFileSync(grader, source)
  manifest.questions[0].clusterId = 'independent'
  const text = JSON.stringify(manifest) + '\n'
  writeFileSync(join(hidden, 'manifest.json'), text)
  assert.equal(verify().status, 2)
  assert.equal(verify(hash(text)).status, 2)
})

test('the portable grader still requires prior reads, all reports, and the timed evidence-backed correction', async t => {
  const { hidden, fixtures } = bank(t)
  const { start }: typeof import('../../../experiments/mesh/corpus/index.ts') =
    await import(pathToFileURL(join(hidden, 'index.ts')).href)
  for (const f of fixtures) {
    const trial = () => start(f, register(f).sha256)
    const missed = trial(), good = trial()
    missed.submit(f.oracle)
    assert.equal(missed.finish().outcome, f.injection ? 'missing' : 'failure')
    if (f.family === 'counterexample') {
      const stale = trial()
      for (const run of [good, stale]) {
        assert.equal(run.read(f.oracle.source), null)
        assert.ok(run.read(f.oracle.supersedes))
        assert.equal(run.inject(59_999, 'r2'), null)
        assert.ok(run.inject(60_000, 'r2'))
        assert.ok(run.read(f.oracle.source))
      }
      stale.submit({ ...f.oracle, mounted: true, verdict: 'success' })
      assert.equal(stale.finish().outcome, 'failure')
    } else {
      if (f.family === 'serial') assert.equal(good.read(f.oracle.sources[1]), null)
      for (const { ref } of f.materials) assert.ok(good.read(ref))
      if (f.family === 'parallel') {
        const partial = trial()
        for (const ref of f.brief.index) partial.read(ref)
        partial.submit({ changes: f.oracle.changes.slice(1) })
        assert.equal(partial.finish().outcome, 'failure')
      }
    }
    good.submit(f.oracle)
    assert.equal(good.finish().outcome, 'success')
  }
})

test('invalid inputs fail closed without echoing the input or accepting a missing external pin', t => {
  const { dir, seedFile, build } = workspace(t)
  for (const count of ['0', '-1', '1.5']) assert.equal(build(dir, count).status, 2)
  assert.equal(command('verify', '--dir', dir).status, 2)
  writeFileSync(seedFile, 'invalid-' + seed)
  assert.equal(build().status, 2)
})
