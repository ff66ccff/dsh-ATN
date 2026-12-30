export type Fact = {
  id: string
  source: string
  content: string
  allowed?: readonly string[]
}
export type Request = { id: string; at: number; fact: string; to: string; verify?: boolean }
export type Change = { at: number; node: string } & (
  | { kind: 'fail' | 'reconnect' }
  | { kind: 'revoke'; fact: string }
)
export type Scenario = {
  nodes: readonly string[]
  root: string
  facts: readonly Fact[]
  requests: readonly Request[]
  changes?: readonly Change[]
  links?: readonly (readonly [string, string])[]
  ticks?: Partial<Record<'send' | 'publish' | 'read', number>>
}

export type Strategy = {
  name: string
  via: (source: string, to: string, root: string) => readonly string[] | 'board'
}
export type Outcome = {
  id: string
  status: 'delivered' | 'blocked' | 'denied' | 'unreachable'
  latency: number | null
}
export type Attempt = {
  requestId: string | null
  kind: 'send' | 'publish' | 'read'
  at: number
  end: number
  fact: string
  from: string
  to: string
  result: 'ok' | 'lost' | 'denied'
}

export const direct: Strategy = { name: 'direct', via: () => [] }
export const star: Strategy = {
  name: 'star',
  via: (source, to, root) => source === root || to === root ? [] : [root],
}
export const blackboard: Strategy = { name: 'blackboard', via: () => 'board' }

const store = '@store'

type Step = Pick<Attempt, 'kind' | 'from' | 'to' | 'fact'> & { grants: string[]; done?: boolean }
type Flow = { request: Request; path: string[]; steps: Step[]; outcome: Outcome }

function checkTime(n: number) {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('Invalid simulation time')
  return n
}

function prepare(s: Scenario) {
  if (s.links !== undefined && !Array.isArray(s.links)) throw new Error('Invalid links')
  if (s.changes !== undefined && !Array.isArray(s.changes)) throw new Error('Invalid changes')
  const nodes = new Set(s.nodes)
  if (nodes.size !== s.nodes.length || nodes.has(store)) throw new Error('Duplicate or reserved node')
  function checkNode(node: string) {
    if (typeof node !== 'string' || !node || !nodes.has(node)) throw new Error('Unknown node')
  }
  s.nodes.forEach(checkNode)
  checkNode(s.root)
  for (const link of s.links ?? []) {
    if (!Array.isArray(link) || link.length !== 2) throw new Error('Invalid link')
    checkNode(link[0])
    checkNode(link[1])
  }
  const ticks = { send: 1, read: 1, publish: 1, ...s.ticks }
  for (const cost of Object.values(ticks)) if (!checkTime(cost)) throw new Error('Expected positive cost')
  const facts = new Map<string, Fact>()
  const grants = new Map<string, Set<string>>()
  for (const fact of s.facts) {
    if (typeof fact.id !== 'string' || !fact.id || facts.has(fact.id)) throw new Error('Duplicate or invalid fact id')
    if (typeof fact.content !== 'string') throw new Error('Invalid material')
    if (fact.allowed !== undefined && !Array.isArray(fact.allowed)) throw new Error('Invalid grant')
    checkNode(fact.source)
    fact.allowed?.forEach(checkNode)
    facts.set(fact.id, fact)
    grants.set(fact.id, new Set(fact.allowed ?? nodes))
  }
  const changes = [...(s.changes ?? [])].sort((a, b) => a.at - b.at)
  for (const c of changes) {
    checkTime(c.at)
    checkNode(c.node)
    if (!['fail', 'reconnect', 'revoke'].includes(c.kind)) throw new Error('Unknown change')
    if (c.kind === 'revoke' && !facts.has(c.fact)) throw new Error('Unknown revocation')
  }
  const requests = new Map<string, Request>()
  for (const r of [...s.requests].sort((a, b) => a.at - b.at)) {
    checkTime(r.at)
    checkNode(r.to)
    if (typeof r.id !== 'string' || !r.id || !facts.has(r.fact)) throw new Error('Invalid request')
    if (r.verify !== undefined && typeof r.verify !== 'boolean') throw new Error('Invalid verification flag')
    const previous = requests.get(r.id)
    if (!previous) requests.set(r.id, r)
    else if (previous.fact !== r.fact || previous.to !== r.to || !!previous.verify !== !!r.verify) {
      throw new Error('Request id conflict')
    }
  }
  return { ticks, facts, grants, changes, requests: [...requests.values()], checkNode }
}

export function simulate(s: Scenario, strategy: Strategy) {
  const { ticks, facts, grants, changes, requests, checkNode } = prepare(s)
  const publications = new Map<string, Step>()
  const attempts: Attempt[] = []
  const outcomes: Outcome[] = []
  const pending = new Set<Flow>()
  const flight = new Map<Step, Attempt>()
  const offline = new Set<string>()
  const allowed = (fact: string, path: string[]) => path.every(node => grants.get(fact)!.has(node))

  function arrive(request: Request) {
    const { id, fact, to } = request
    const { source } = facts.get(fact)!
    const outcome: Outcome = { id, status: 'blocked', latency: null }
    outcomes.push(outcome)
    const via = source === to ? [] : strategy.via(source, to, s.root)
    const path = source === to ? [source] : [source, ...(via === 'board' ? [] : via), to]
    path.forEach(checkNode)
    if (new Set(path).size !== path.length) throw new Error('Cyclic route')
    if (!allowed(fact, path)) {
      outcome.status = 'denied'
      return
    }
    const steps: Step[] = []
    if (via === 'board') {
      // Publication belongs to the source. Subscribers share this step, never the read receipt.
      if (!publications.has(fact)) {
        publications.set(fact, { kind: 'publish', fact, from: source, to: store, grants: [source] })
      }
      steps.push(publications.get(fact)!)
    } else {
      for (let i = 1; i < path.length; i++) {
        const from = path[i - 1], next = path[i]
        if (s.links && !s.links.some(([a, b]) => a === from && b === next)) {
          outcome.status = 'unreachable'
          return
        }
        steps.push({ kind: 'send', fact, from, to: next, grants: path })
      }
    }
    if (via === 'board' || request.verify) steps.push({ kind: 'read', fact, from: store, to, grants: path })
    pending.add({ request, path, steps, outcome })
  }

  // Jump between external events and deadlines. A failed in-flight attempt expires
  // at its original deadline even if both endpoints are back by then.
  let c = 0, r = 0
  for (;;) {
    let now = Math.min(changes[c]?.at ?? Infinity, requests[r]?.at ?? Infinity)
    for (const a of flight.values()) now = Math.min(now, a.end)
    if (now === Infinity) break
    while (changes[c]?.at === now) {
      const change = changes[c++]
      const { node } = change
      if (change.kind === 'revoke') grants.get(change.fact)!.delete(node)
      if (change.kind === 'reconnect') offline.delete(node)
      if (change.kind === 'fail') {
        offline.add(node)
        for (const a of flight.values()) {
          if (node === s.root || node === a.from || node === a.to) a.result = 'lost'
        }
      }
    }
    for (const [step, a] of flight) {
      if (a.end !== now) continue
      flight.delete(step)
      // Revocation still denies the request, without erasing a physical loss.
      if (a.result !== 'lost' && !allowed(step.fact, step.grants)) a.result = 'denied'
      if (a.result === 'ok') step.done = true
    }
    while (requests[r]?.at === now) arrive(requests[r++])
    for (const flow of pending) {
      const { request, path, steps, outcome } = flow
      const step = steps.find(item => !item.done)
      if (!allowed(request.fact, path)) {
        outcome.status = 'denied'
      } else if (!step) {
        if (offline.has(s.root) || offline.has(request.to)) continue
        outcome.status = 'delivered'
        outcome.latency = now - request.at
      } else {
        const { kind, fact, from, to } = step
        if (flight.has(step) || offline.has(s.root) || offline.has(from) || offline.has(to)) continue
        const end = checkTime(now + ticks[kind])
        const requestId = kind === 'publish' ? null : request.id
        const a: Attempt = { requestId, kind, fact, from, to, at: now, end, result: 'ok' }
        attempts.push(a)
        flight.set(step, a)
        continue
      }
      pending.delete(flow)
    }
  }

  let messages = 0, retellings = 0, repeatMessages = 0, losses = 0
  let writes = 0, reads = 0, readBytes = 0, repeatReadBytes = 0
  const delivered = new Set<string>(), opened = new Set<string>()
  const encoder = new TextEncoder()
  for (const a of attempts) {
    if (a.result === 'lost') losses++
    const fact = facts.get(a.fact)!
    const key = JSON.stringify([a.to, a.fact])
    if (a.kind === 'send') {
      messages++
      if (a.from !== fact.source) retellings++
      if (a.result === 'ok') {
        if (delivered.has(key)) repeatMessages++
        delivered.add(key)
      }
    } else if (a.kind === 'publish') {
      writes++
    } else if (a.result === 'ok') {
      reads++
      const bytes = encoder.encode(fact.content).byteLength
      readBytes += bytes
      if (opened.has(key)) repeatReadBytes += bytes
      opened.add(key)
    }
  }
  let maxLatency: number | null = null
  for (const o of outcomes) if (o.latency !== null) maxLatency = Math.max(maxLatency ?? 0, o.latency)
  return {
    strategy: strategy.name, outcomes, attempts, messages, retellings, repeatMessages, writes, reads, readBytes,
    repeatReadBytes, duplicates: s.requests.length - requests.length, losses, maxLatency,
  }
}
