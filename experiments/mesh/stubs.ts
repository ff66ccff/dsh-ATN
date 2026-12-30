import type { Ref } from './corpus/index.ts'
import type { ArmDriver, ArmHost } from './driver.ts'
import type { Arm } from './plan.ts'

// Scripted work units, not measurements. Batches represent concurrent requests.
// The scripts see only the task, public locators and successful reads.
function serial(host: ArmHost, first: Ref, next: Ref) {
  const sources = [first]
  for (;;) {
    host.batch([40], 10)
    const body = host.read(next)
    sources.push(next)
    if (!body) return
    if ('releases' in body && body.releases) {
      const current = body.releases.find(row => row.state === 'current')
      if (current) host.submit({ version: current.version, endpoint: current.endpoint, sources })
      return
    }
    if (!('next' in body && body.next)) return
    next = body.next
  }
}

type Change = {
  item: string, location: string, version: string,
  sources: { origin: string, reports: Ref[] }[]
}

type Report = { ref: Ref, item: string, location: string, version: string, origin: string }

function parallel(host: ArmHost, refs: Ref[], arm: Arm) {
  const workers = arm === 'S' ? 0 : arm === 'fixed' ? 3 : 2
  if (workers) host.spawn(workers)
  if (arm === 'N' || arm === 'M') host.batch([32], 10) // board setup
  const inboxes: Report[][] = Array.from({ length: workers + 1 }, () => [])
  function investigate(member: number, ref: Ref) {
    const body = host.read(ref, member)
    if (!body || !('item' in body)) return
    const { item, location, before, after, origin } = body
    if (location.startsWith('packages/') && before !== after) {
      inboxes[member].push({ ref, item, location, version: after, origin })
    }
  }

  const width = workers || 1
  for (let i = 0; i < refs.length; i += width) {
    const wave = refs.slice(i, i + width)
    host.batch(wave.map(() => 48), 20)
    wave.forEach((ref, j) => investigate(workers ? j + 1 : 0, ref))
  }

  function forward(from: number, to: number) {
    const via = arm === 'text' ? 'text' : arm === 'N' || arm === 'P' ? 'native' : 'ref'
    host.send(from, to, via)
    const reports = inboxes[from].splice(0)
    if (via === 'text') {
      // Only plain locator names survive. Resolve against the public index and reread.
      const names = reports.map(r => r.ref.id)
      for (const ref of refs) if (names.includes(ref.id)) investigate(to, ref)
    } else {
      inboxes[to].push(...reports)
    }
  }
  if (arm === 'fixed') {
    for (let member = 1; member <= workers; member++) forward(member, 0)
  } else if (workers) {
    if (arm === 'tree') {
      forward(1, 0)
      forward(0, 2)
    } else forward(1, 2)
    forward(2, 0)
  }

  const changes = new Map<string, Change>()
  for (const { ref, item, location, version, origin } of inboxes[0]) {
    if (!changes.has(item)) changes.set(item, { item, location, version, sources: [] })
    const { sources } = changes.get(item)!
    const existing = sources.find(s => s.origin === origin)
    if (existing) existing.reports.push(ref)
    else sources.push({ origin, reports: [ref] })
  }
  host.submit({ changes: [...changes.values()] })
}

function script(arm: Arm): ArmDriver {
  return ({ brief }) => {
    const [first] = brief.index
    let target: string | undefined
    return (host, update) => {
      if (update) {
        for (const source of update.index) {
          host.batch([56], 20)
          const probe = host.read(source)
          if (!probe || !('target' in probe) || probe.target !== target) continue
          const mounted = probe.renderCount > 0
          host.submit({
            supersedes: first, source, loader: probe.loader, dependencies: probe.dependencies,
            mounted, verdict: mounted ? 'success' : 'failure',
          })
          return
        }
        return
      }
      host.batch([64], 20)
      if (brief.index.length > 1) return parallel(host, brief.index, arm)
      const initial = host.read(first)
      if (!initial) return
      if ('next' in initial && initial.next) serial(host, first, initial.next)
      if ('target' in initial) target = initial.target
    }
  }
}

export const scriptDrivers: Readonly<Record<Arm, ArmDriver>> = Object.freeze({
  S: script('S'), N: script('N'), P: script('P'), M: script('M'),
  'no-board': script('no-board'), tree: script('tree'), text: script('text'), fixed: script('fixed'),
})
