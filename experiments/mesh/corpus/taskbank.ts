import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { generate, register, type Fixture } from './generate.ts'

const format = 'mesh-astra-taskbank-v1'
const families = ['serial', 'parallel', 'counterexample'] as const
const sources = ['generate.ts', 'index.ts', 'taskbank.ts']
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const json = (value: unknown) => JSON.stringify(value) + '\n'

// Pin the reviewed public text independently of the generator. A valid shape
// alone would allow an answer or evaluation instructions inside task.
const taskHashes = {
  serial: 'aabe4fb8ed8c744a079837eace6efa2694800850a2d900915588f435ca3e42b0',
  parallel: 'e39bc7c6fac46b41fd438fbeafd16dd3fa069a17908de42940365605649c6335',
  counterexample: '397ff5c088609c63d7cfd6f376ee2c0319cda86d244efa7b18e5cc3d17b9e46e',
}

function publicBrief(f: Fixture) {
  const { task, index } = f.brief
  const entries = f.family === 'parallel' ? 6 : 1
  if (sha(task) !== taskHashes[f.family] || index.length !== entries ||
      !index.every(({ id, version }) => /^[0-9a-f]{24}$/.test(id) && version === 'r1')) {
    throw new Error('Unreviewed public input')
  }
  const brief = { task, index: index.map(({ id, version }) => ({ id, version })) }
  if (!isDeepStrictEqual(brief, f.brief) ||
      !isDeepStrictEqual(brief.index, f.materials.slice(0, entries).map(m => m.ref))) {
    throw new Error('Unexpected public fields or entry points')
  }
  return brief
}

function prepare(seed: string, perFamily: number) {
  if (!/^[0-9a-f]{64}$/.test(seed) || !Number.isSafeInteger(perFamily) || perFamily < 1 || perFamily > 1000) {
    throw new Error('Invalid pilot recipe')
  }
  const fixtures = Array.from({ length: perFamily }, (_, i) =>
    families.map(family => generate(family, JSON.stringify([format, seed, i])))).flat()
  const questions = fixtures.map(register)
  const visible = new Map<string, string>()
  let locators = 0
  for (const fixture of fixtures) {
    const brief = publicBrief(fixture)
    visible.set(brief.index[0].id + '.json', json(brief))
    locators += brief.index.length
  }
  if (visible.size !== fixtures.length || new Set(questions.map(q => q.id)).size !== fixtures.length) {
    throw new Error('Duplicate pilot entry')
  }

  const hidden = new Map<string, string>([
    ['package.json', json({ type: 'module', private: true })],
    ['seed.txt', seed + '\n'], ['fixtures.json', json(fixtures)],
  ])
  for (const name of sources) {
    hidden.set(name, readFileSync(join(import.meta.dirname, name), 'utf8').replaceAll('\r\n', '\n'))
  }
  const hashes = (files: Map<string, string>) => Object.fromEntries(
    Array.from(files, ([name, content]) => [name, sha(content)]))
  const manifest = {
    format, phase: 'pilot', perFamily, questions,
    counterexampleInjection: { mode: 'external-time', atMs: 60_000 },
    publicSha256: hashes(visible), privateSha256: hashes(hidden),
  }
  hidden.set('manifest.json', json(manifest))
  const summary = {
    sha256: sha(json(manifest)), questions: fixtures.length, clusters: new Set(questions.map(q => q.clusterId)).size,
    byFamily: Object.fromEntries(families.map(f => [f, fixtures.filter(row => row.family === f).length])),
    privacy: { files: visible.size, locators, violations: 0 }, issuedRequests: 0,
  }
  return { manifest, fixtures, summary, files: { private: hidden, public: visible } }
}

function file(path: string) {
  if (!lstatSync(path).isFile()) throw new Error('Expected regular file')
  return readFileSync(path)
}

function directory(path: string, names: string[]) {
  if (!lstatSync(path).isDirectory() || !isDeepStrictEqual(readdirSync(path).sort(), names.sort())) {
    throw new Error('Unexpected package layout')
  }
}

// Use the trusted checkout and a separately registered digest. Never execute
// files from the bundle, or use its paths to discover what needs checking.
export function loadTaskbank(dir: string, registeredSha256: string) {
  directory(dir, ['public', 'private'])
  const hidden = join(dir, 'private')
  if (!lstatSync(hidden).isDirectory()) throw new Error('Expected private directory')
  const raw = file(join(hidden, 'manifest.json'))
  if (sha(raw) !== registeredSha256) throw new Error('Taskbank SHA-256 mismatch')
  const { perFamily } = JSON.parse(raw.toString('utf8'))
  const seed = file(join(hidden, 'seed.txt')).toString('utf8').trim()
  const { files, manifest, fixtures, summary } = prepare(seed, perFamily)
  for (const [part, contents] of Object.entries(files)) {
    const path = join(dir, part)
    directory(path, [...contents.keys()])
    for (const [name, expected] of contents) {
      if (!file(join(path, name)).equals(Buffer.from(expected))) throw new Error('Taskbank content mismatch')
    }
  }
  return { manifest, fixtures, summary }
}

function build(dir: string, seedFile: string, count: string) {
  if (!/^[1-9]\d*$/.test(count)) throw new Error('Invalid count')
  const { files, summary } = prepare(file(seedFile).toString('utf8').trim(), Number(count))
  mkdirSync(dirname(dir), { recursive: true })
  mkdirSync(dir, { mode: 0o700 })
  for (const [part, contents] of Object.entries(files)) {
    mkdirSync(join(dir, part), { mode: 0o700 })
    for (const [name, content] of contents) {
      writeFileSync(join(dir, part, name), content, { flag: 'wx', mode: 0o600 })
    }
  }
  return loadTaskbank(dir, summary.sha256)
}

export function main() {
  try {
    const [action, ...args] = process.argv.slice(2)
    const names = action === 'generate' ? ['out', 'seed-file', 'per-family'] : ['dir', 'sha256']
    const options = Object.fromEntries(names.map(name => [name, { type: 'string' as const }]))
    const { values, tokens } = parseArgs({ args, options, tokens: true })
    if (tokens.length !== names.length || names.some(name => !values[name])) throw new Error('Invalid options')
    if (action === 'generate') {
      console.log(JSON.stringify(build(values.out!, values['seed-file']!, values['per-family']!).summary))
    } else if (action === 'verify') {
      console.log(JSON.stringify(loadTaskbank(values.dir!, values.sha256!).summary))
    } else throw new Error('Invalid action')
  } catch {
    // Never echo rejected input, file paths, seed, private data or CLI arguments.
    console.error(JSON.stringify({ error: 'invalid-taskbank', issuedRequests: 0 }))
    process.exitCode = 2
  }
}
