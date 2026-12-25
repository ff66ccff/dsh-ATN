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
  kind: 'send' | 'publish' | 'read'
  at: number
  end: number
  fact: string
  from: string
  to: string
  result: 'ok' | 'lost' | 'denied'
}

// Red reference only. The naive one-hop estimate treats every row as a fresh,
// successful unicast, without a clock for faults, permissions or shared reads.
export const direct: Strategy = { name: 'direct', via: () => [] }
export const star: Strategy = { name: 'star', via: () => [] }
export const blackboard: Strategy = { name: 'blackboard', via: () => [] }

export function simulate(s: Scenario, strategy: Strategy) {
  const outcomes: Outcome[] = s.requests.map(r => ({ id: r.id, status: 'delivered', latency: 1 }))
  const attempts: Attempt[] = s.requests.map(r => ({
    kind: 'send', at: r.at, end: r.at + 1, fact: r.fact,
    from: s.facts.find(f => f.id === r.fact)!.source, to: r.to, result: 'ok',
  }))
  return {
    strategy: strategy.name, outcomes, attempts, messages: attempts.length, retellings: 0,
    writes: 0, reads: 0, readBytes: 0, repeatReadBytes: 0, duplicates: 0, losses: 0,
    maxLatency: outcomes.length ? 1 : null,
  }
}
