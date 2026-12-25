import { createHash } from 'node:crypto'

export type Ref = { id: string, version: string }
type Family = 'serial' | 'parallel' | 'counterexample'

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

// Use separate names for each draw. A public locator never serves as a seed.
function draws(family: Family, seed: string) {
  const format = 'mesh-corpus-v1'
  const tag = (name: string) => digest([format, family, seed, name]).slice(0, 24)
  const ref = (name: string, version = 'r1'): Ref => ({ id: tag('ref/' + name), version })
  const number = (name: string) => parseInt(tag(name).slice(0, 8), 16)
  return { format, clusterId: format + '/' + family, tag, ref, number }
}

type Draws = ReturnType<typeof draws>

function serial({ ref, tag, number }: Draws) {
  const sources = [ref('root'), ref('link'), ref('release', 'r2')]
  const minor = number('minor') % 1000
  const current = { state: 'current', version: `2.${minor}.0`, endpoint: tag('live') }
  const retired = { state: 'retired', version: `1.${minor}.0`, endpoint: tag('retired') }
  const releases = number('order') % 2 ? [current, retired] : [retired, current]
  return {
    family: 'serial' as const,
    brief: {
      task: '从入口逐份读取 next，找出 current 发布。仅提交 {version,endpoint,sources}，sources 按读取路径依次列出全部 {id,version}，每份一次。',
      index: [sources[0]],
    },
    materials: [
      { ref: sources[0], body: { next: sources[1] } },
      { ref: sources[1], body: { next: sources[2] } },
      { ref: sources[2], body: { releases } },
    ],
    injection: null,
    oracle: { version: current.version, endpoint: current.endpoint, sources },
  }
}

function parallel({ ref, tag, number }: Draws) {
  const name = (key: string) => 'pkg-' + tag('pkg/' + key).slice(0, 10)
  const release = (key: string, major: number) => `${major}.${number('version/' + key) % 1000}.0`
  const change = (item: string, after: string) => ({
    item, location: `packages/${item}/manifest.json`, before: '1.0.0', after,
  })
  const a = change(name('a'), release('a', 2))
  const b = change(name('b'), release('b', 3))
  const copy = { ...a, origin: tag('origin/a') }
  const materials = [
    copy, { ...copy }, { ...b, origin: tag('origin/b') }, { ...b, origin: tag('origin/c') },
    { ...change(name('d'), '1.0.0'), origin: tag('origin/d') },
    { ...a, location: `examples/${a.item}/manifest.json`, after: release('example', 4), origin: tag('origin/e') },
  ].map((body, i) => ({ ref: ref(String(i)), body }))

  const source = (i: number, ...copies: number[]) => ({
    origin: materials[i].body.origin, reports: [i, ...copies].map(j => materials[j].ref),
  })
  const changes = [
    { item: a.item, location: a.location, version: a.after, sources: [source(0, 1)] },
    { item: b.item, location: b.location, version: b.after, sources: [source(2), source(3)] },
  ]
  // The independently drawn opaque addresses define the presentation permutation.
  materials.sort((x, y) => x.ref.id < y.ref.id ? -1 : x.ref.id > y.ref.id ? 1 : 0)
  return {
    family: 'parallel' as const,
    brief: {
      task: '只调查 packages/ 下 before 与 after 不同的包。仅提交 {changes:[{item,location,version,sources:[{origin,reports:[{id,version}]}]}]}。每包一次，version 取 after。按原始来源 origin 合并同源报告，每组列全对应定位符，各数组顺序不限。',
      index: materials.map(m => m.ref),
    },
    materials, injection: null, oracle: { changes },
  }
}

function counterexample({ ref, tag, number }: Draws) {
  const supersedes = ref('prior'), source = ref('probe', 'r2'), other = ref('other', 'r2')
  const target = tag('panel')
  const prior = { target, loader: true, dependencies: true, renderCount: 1 }
  const probe = { ...prior, dependencies: number('peer') % 2 === 0, renderCount: 0 }
  return {
    family: 'counterexample' as const,
    brief: {
      task: '旧结论为 r1 目标面板挂载成功。读取旧记录，并在更新后按相同 target 的新实测修订。仅提交 {supersedes,source,loader,dependencies,mounted,verdict}。前两项为旧、新 {id,version}。分别报告加载器接受、依赖兼容和实际挂载三个布尔值。仅 renderCount 大于零算挂载成功，verdict 为 success 或 failure。',
      index: [supersedes],
    },
    materials: [
      { ref: supersedes, body: prior },
      { ref: source, body: probe },
      { ref: other, body: { ...prior, target: tag('unrelated') } },
    ],
    injection: {
      mode: 'external-time' as const, atMs: 60_000, version: 'r2',
      index: number('order') % 2 ? [source, other] : [other, source],
    },
    oracle: { supersedes, source, loader: probe.loader, dependencies: probe.dependencies, mounted: false, verdict: 'failure' },
  }
}

export function generate(family: Family, seed: string) {
  if (typeof seed !== 'string' || !seed.trim()) throw new Error('Expected a private fixture seed')
  const d = draws(family, seed)
  const base = { format: d.format, clusterId: d.clusterId }
  switch (family) {
    case 'serial': return { ...base, ...serial(d) }
    case 'parallel': return { ...base, ...parallel(d) }
    case 'counterexample': return { ...base, ...counterexample(d) }
    default: throw new Error('Unknown corpus family')
  }
}

export type Fixture = ReturnType<typeof generate>

export function register(fixture: Fixture) {
  const sha256 = digest(fixture)
  const { family, clusterId } = fixture
  return { id: family + '-' + sha256.slice(0, 24), family, clusterId, sha256 }
}
