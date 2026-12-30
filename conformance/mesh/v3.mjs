/** Portable probe oracles. No application imports, I/O, or observation data in failure messages. */
import { isDeepStrictEqual as same } from 'node:util'

function requireProbe(ok, name) {
  if (!ok) throw new Error('Mesh v3 contract failed: ' + name)
}
const id = s => typeof s === 'string' && s.trim().length > 0
const nat = n => Number.isSafeInteger(n) && n >= 0
const amount = n => Number.isFinite(n) && n >= 0
const close = (a, b) => Number.isFinite(a) && Number.isFinite(b) &&
  Math.abs(a - b) <= 8 * Number.EPSILON * Math.max(Math.abs(a), Math.abs(b))
const distinct = a => Array.isArray(a) && a.every(id) && new Set(a).size === a.length

// Deliver every criterion, then revert one ancestor. Score only surviving deliveries.
export function assertChecklist(o) {
  const items = o.frozen
  requireProbe(Array.isArray(items) && same(items, o.final) && distinct(items.map(x => x.id)) &&
    items.every(x => amount(x.weight) && x.weight > 0 && distinct(x.depends)), 'checklist.freeze')
  const byId = new Map(items.map(x => [x.id, x]))
  const active = new Set()
  const valid = new Map()
  function survives(key) {
    if (valid.has(key)) return valid.get(key)
    requireProbe(byId.has(key) && !active.has(key), 'checklist.dependency')
    active.add(key)
    const parents = byId.get(key).depends.map(survives)
    active.delete(key)
    valid.set(key, key !== o.reverted && parents.every(Boolean))
    return valid.get(key)
  }
  const kept = items.filter(x => survives(x.id))
  const weight = list => list.reduce((sum, x) => sum + x.weight, 0)
  requireProbe(byId.has(o.reverted) && kept.length < items.length - 1 && kept.length > 0 &&
    distinct(o.retained) && same(new Set(o.retained), new Set(kept.map(x => x.id))) &&
    o.intermediateY === 0 && close(o.deliveredY, weight(items)) && close(o.finalY, weight(kept)),
  'checklist.credit')
}

// Observed totals exclude missing attempts. Preserve their upper bounds separately.
export function assertAccounting(o) {
  requireProbe(amount(o.p0) && o.p0 > 0 && amount(o.tools) && amount(o.compute) &&
    Array.isArray(o.attempts) && distinct(o.attempts.map(a => a.id)), 'accounting.attempts')
  let T = 0, bill = 0, held = 0, known = 0
  for (const { usage, prices, hold } of o.attempts) {
    if (usage === null) {
      requireProbe(nat(hold) && hold > 0, 'accounting.missing')
      held += hold
      continue
    }
    const { U, H, W, O, reasoning } = usage
    requireProbe([U, H, W, O, reasoning].every(nat) && reasoning <= O &&
      Array.isArray(prices) && prices.length === 4 && prices.every(amount), 'accounting.usage')
    T += U + H + W + O
    bill += U * prices[0] + H * prices[1] + W * prices[2] + O * prices[3]
    known++
  }
  requireProbe(known > 0 && held > 0 && nat(T + held) && o.observed.T === T &&
    close(o.observed.Teq, bill / o.p0) && close(o.observed.C, bill / 1e6 + o.tools + o.compute) &&
    close(o.coverage, known / o.attempts.length) && o.held === held &&
    same(o.range, [T, T + held]) && o.total === null, 'accounting.ledgers')
}

export function assertRouting(o) {
  // refute_ratio_partition, in thirds of a unit. Check against every feasible assignment.
  const totals = { LL: [1, 2], LH: [2, 5], HL: [3, 5], HH: [4, 8] }
  requireProbe(Array.isArray(o.route) && o.route.length === 2 &&
    o.route.every(x => x === 'L' || x === 'H'), 'routing.route')
  const [value, tokens] = totals[o.route.join('')]
  requireProbe(o.Y === value / 3 && o.T === tokens && o.rho === o.Y / o.T &&
    o.greedyRate === 2 / 15 && Object.values(totals).every(([v, t]) => v * tokens <= value * t),
  'routing.margin')
}

export function assertPartition({ mixed, short }) {
  // Enumerate all compositions independently of the candidate's bestChunks DP.
  function minimum(n, cost) {
    if (n === 0) return 0
    let best = Infinity
    for (let k = 1; k <= n; k++) best = Math.min(best, cost(k) + minimum(n - k, cost))
    return best
  }
  for (const [plan, s] of [[mixed, 4], [short, 1]]) {
    const cost = k => 8 + 10 * k + s * k * (k - 1) / 2
    requireProbe(Array.isArray(plan.chunks) && plan.chunks.every(n => nat(n) && n > 0) &&
      plan.chunks.reduce((n, k) => n + k, 0) === 4 &&
      plan.chunks.reduce((n, k) => n + cost(k), 0) === plan.cost &&
      plan.cost === minimum(4, cost), 'partition.minimum')
  }
  requireProbe(short.mode === 'solo' && short.schemaBytes === 0 && same(short.chunks, [4]), 'partition.short')
}

export function assertTransport({ edges, demand, delivered }) {
  const modes = new Set()
  for (const e of edges) {
    requireProbe([e.full, e.reads, e.ref, e.refReads, e.slice, e.extra, e.encoding].every(nat) &&
      e.full > 0 && e.reads > 0 && amount(e.probability) && e.probability <= 1, 'transport.input')
    const push = e.full * e.reads
    const ref = e.encoding + e.refReads * e.ref + e.probability * (e.slice + e.extra)
    requireProbe(e.mode === (push <= ref ? 'push' : 'ref') && close(e.tokens, Math.min(push, ref)),
      'transport.bill')
    modes.add(e.mode)
  }
  requireProbe(modes.size === 2 && Array.isArray(demand) && Array.isArray(delivered) &&
    demand.length === delivered.length && demand.some(d => d.length === 0) &&
    demand.some(d => new Set(d).size > 4), 'transport.degree')
  for (const [i, readers] of demand.entries()) {
    requireProbe(Array.isArray(readers) && distinct(delivered[i]) &&
      same(new Set(readers), new Set(delivered[i])), 'transport.coverage')
  }
}

export function assertCutoffs(o) {
  // Published rational witnesses, including equality at both thresholds.
  requireProbe(same(o.cascadeBeatsBoth, [false, true]) &&
    same(o.escalation, ['direct', 'tie', 'cascade']), 'cutoffs.cascade')
  requireProbe(o.ceiling === 7 && same(o.verifier, ['cross', 'tie', 'self']), 'cutoffs.verifier')
  requireProbe(o.fanoutRate === 3 / 8 && o.copies === 1, 'cutoffs.fanout')
}

export function assertWaiting(o) {
  requireProbe(nat(o.waits) && o.waits > 0 && o.sleepCalls === 0, 'waiting')
}

export function assertWrites(o) {
  const covered = new Set()
  for (const { paths, logical, granted, writes } of o.probes) {
    requireProbe([paths, logical].every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(id)),
      'writes.resources')
    const [a, b] = paths
    const physical = a === b || a.startsWith(b + '/') || b.startsWith(a + '/')
    const shared = logical[0] === logical[1]
    const allowed = !physical && !shared
    requireProbe(granted === allowed && writes === Number(allowed), 'writes.exclusion')
    if (physical !== shared) covered.add(physical ? 'path' : 'logical')
    if (allowed) covered.add('free')
  }
  requireProbe(covered.size === 3 && same(o.events, ['lease', 'recheck', 'write', 'review', 'cas']),
    'writes.preflight')
  requireProbe(id(o.run) && /^[a-zA-Z0-9_-]+$/.test(o.run) &&
    o.ref === 'refs/mesh-v3/' + o.run + '/integration' && id(o.before) && o.expected === o.before &&
    id(o.approved) && o.before !== o.approved && o.after === o.approved &&
    o.staleRejected === true && o.afterStale === o.after, 'writes.cas')
}

export function assertEvidence(o) {
  requireProbe(o.code === 'evidence-not-owned' && o.businessCommits === 0 && o.sends === 0 &&
    o.published === 0 && o.dependentReady === false, 'evidence')
}

export function assertQuarantine(o) {
  requireProbe(o.state === 'unknown' && o.retries === 0 && nat(o.beforeHold) && o.beforeHold > 0 &&
    o.afterHold === o.beforeHold && o.acknowledged === false, 'quarantine')
}

export function assertSidebar(o) {
  // Probe uses opaque local handles. A hidden event must not advance the visible cursor.
  const opaque = s => id(s) && /^[A-Za-z0-9_-]+$/.test(s) && !/^\d+$/.test(s)
  requireProbe(o.namespace === 'meshv3' && opaque(o.snapshot) && o.afterHidden === o.snapshot &&
    Array.isArray(o.frames) && o.frames.length >= 3, 'sidebar.snapshot')
  let cursor = o.snapshot
  const seen = new Set([cursor])
  let denied = 0
  for (const frame of o.frames) {
    requireProbe(frame.checked === true && frame.previous === cursor, 'sidebar.frame')
    if (frame.revoked === true) {
      requireProbe(frame.visible === false && frame.cursor === null, 'sidebar.revocation')
      denied++
    } else {
      requireProbe(frame.revoked === false && !denied && frame.visible === true &&
        opaque(frame.cursor) && !seen.has(frame.cursor), 'sidebar.cursor')
      cursor = frame.cursor
      seen.add(cursor)
    }
  }
  requireProbe(seen.size > 1 && denied >= 2 && o.replayAllowed === false &&
    o.controlsAllowed === false && o.cleared === true, 'sidebar.lockout')
}

export function assertBoundary(o) {
  requireProbe(o.tier === 'B' && o.wholeTurnAtomicRollback === false, 'boundary')
}

const cases = {
  checklist: assertChecklist, accounting: assertAccounting, routing: assertRouting,
  partition: assertPartition, transport: assertTransport, cutoffs: assertCutoffs,
  waiting: assertWaiting, writes: assertWrites, evidence: assertEvidence,
  quarantine: assertQuarantine, sidebar: assertSidebar, boundary: assertBoundary,
}
export const meshV3Cases = Object.freeze(Object.keys(cases))

export function checkMeshV3(name, observation) {
  requireProbe(typeof name === 'string' && Object.hasOwn(cases, name), 'unknown')
  requireProbe(observation && typeof observation === 'object', name)
  cases[name](observation)
}

export function runMeshV3Conformance(observations) {
  for (const name of meshV3Cases) {
    requireProbe(observations && Object.hasOwn(observations, name), name)
    checkMeshV3(name, observations[name])
  }
}
