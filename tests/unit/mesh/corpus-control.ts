// Red control only. Three hand-written fixtures behind a flat directory and a
// permissive answer checker, without trusted read or injection receipts.
import { createHash } from 'node:crypto'

export function generate(family: string, _seed: string) {
  const ref = (id: string, version = 'r1') => ({ id, version })
  const base = { format: 1, family, clusterId: family, injection: null }
  const a = ref('a'), b = ref('b'), c = ref('c')
  const brief = { task: 'Inspect the release manifests.', index: [a] }
  if (family === 'serial') {
    const current = { state: 'current', version: '2', endpoint: 'east' }
    const prior = { state: 'retired', version: '1', endpoint: 'west' }
    return { ...base, family: 'serial' as const, brief, materials: [
      { ref: a, body: { next: b } }, { ref: b, body: { next: c } },
      { ref: c, body: { releases: [prior, current] } },
    ], oracle: { version: '2', endpoint: 'east', sources: [a, b, c] } }
  }
  if (family === 'parallel') {
    const x = { item: 'x', location: 'packages/x/file', before: '1', after: '2', origin: 'A' }
    const y = { item: 'y', location: 'packages/y/file', before: '1', after: '3', origin: 'B' }
    const materials = [x, x, y, { ...y, origin: 'C' }, { ...x, location: 'examples/x/file' },
      { ...y, after: '1' }].map((body, i) => ({ ref: ref(String(i)), body }))
    return { ...base, family: 'parallel' as const, brief: { ...brief, index: materials.map(m => m.ref) }, materials, oracle: { changes: [
      { item: 'x', location: x.location, version: '2', sources: [{ origin: 'A', reports: [ref('0'), ref('1')] }] },
      { item: 'y', location: y.location, version: '3', sources: [
        { origin: 'B', reports: [ref('2')] }, { origin: 'C', reports: [ref('3')] },
      ] },
    ] } }
  }
  const source = ref('probe', 'r2'), other = ref('other', 'r2')
  const old = { target: 'panel', loader: true, dependencies: true, renderCount: 1 }
  return { ...base, family: 'counterexample' as const, brief, injection: { mode: 'external-time', atMs: 60_000, version: 'r2', index: [source, other] },
    materials: [{ ref: a, body: old }, { ref: source, body: { ...old, renderCount: 0 } },
      { ref: other, body: { ...old, target: 'elsewhere' } }],
    oracle: { source, supersedes: a, loader: true, dependencies: true, mounted: false, verdict: 'failure' } }
}

export function register(fixture: any) {
  const { family, clusterId } = fixture
  const sha256 = createHash('sha256').update(family).digest('hex')
  return { id: family, family, clusterId, sha256 }
}

export function start(fixture: ReturnType<typeof generate>, _pin: string) {
  const { brief, materials, injection } = fixture
  const oracle: any = fixture.oracle
  let submitted: any
  return {
    brief,
    read: (ref: unknown) => materials.find(m => m.ref.id === (ref as any)?.id)?.body ?? null,
    inject: (_atMs: number, _version: string) => injection,
    submit(value: unknown) { submitted = value },
    finish() {
      const success = fixture.family === 'serial' ? submitted?.endpoint === oracle.endpoint
        : fixture.family === 'parallel' ? submitted?.changes?.length === oracle.changes.length
        : submitted?.verdict === oracle.verdict
      return { outcome: success ? 'success' : 'failure' }
    },
  }
}
