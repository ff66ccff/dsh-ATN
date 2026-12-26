import { createHash } from 'node:crypto'
import { integer, makePlan } from './plan.ts'
import { accounting, hardStop, type Cell } from './live-budget.ts'
import { kindSchema, openJournal, quoteSchema, replySchema, tokenBoundsSchema, type LiveEvent } from './live-journal.ts'
import { mapDshProviderUsage, type CanonicalUsage, type ReportedUsage } from './provider-usage.ts'
import type { Run } from './stats.ts'

export const ASTRA_ROUTE = Object.freeze({ id: 'ccs-pirte-copy/gpt-6.3-astra', reasoning: 'max' } as const)
export const FLASH_ROUTE = Object.freeze({ id: 'dsh-opencode-go/deepseek-v4.1-flash', reasoning: 'max' } as const)
type RouteProfile = typeof ASTRA_ROUTE | typeof FLASH_ROUTE

type Call = { id: string, kind: 'main' | 'title' | 'auxiliary', prompt: string }
type LiveRequest<R extends RouteProfile = RouteProfile> = Omit<Call, 'id'> & {
  model: R['id'], reasoning: R['reasoning'], idempotencyKey: string, attempt: number
}
type TokenBounds = { maxInputTokens: number, maxOutputTokens: number }

export interface ModelClient<R extends RouteProfile = typeof ASTRA_ROUTE> {
  readonly routeId?: string
  // Pure, local upper bound for ONE physical attempt, including all fixed charges.
  quote(request: Readonly<LiveRequest<R>>): (TokenBounds & { maxCostMicroUsd?: number | null }) | null
  send(request: Readonly<LiveRequest<R> & TokenBounds & { maxCostMicroUsd: number | null, signal: AbortSignal }>): Promise<{
    status: 'ok' | 'retryable' | 'failed'
    text?: string
    usage?: R extends typeof FLASH_ROUTE ? ReportedUsage : { inputTokens: number, outputTokens: number }
    costMicroUsd?: number | null
  }>
}

export interface LiveHost extends Cell {
  readonly signal: AbortSignal
  request(call: Call): Promise<string>
  spawn(count: number): void
  read(bytes: number): void
}

interface Schedule<R extends RouteProfile> {
  manifest: unknown
  registeredSha256: string
  journalPath: string
  mode: 'create' | 'resume'
  client: ModelClient<R>
  runCell(host: LiveHost): Promise<'success' | 'failure' | 'missing'>
  priorCostMicroUsd?: number
  concurrency?: number
  signal?: AbortSignal
  onWarning?(exposureMicroUsd: number): void
  price?(usage: CanonicalUsage, request: Readonly<LiveRequest<R>>): number | null
}

// Waive money only. The registered tree limits and usage receipts remain mandatory.
export type LiveOptions<R extends RouteProfile = typeof ASTRA_ROUTE> = Schedule<R> & (
  | { waiver?: never, maxCellCostMicroUsd: number }
  | { waiver: 'unpriced-unlimited', maxCellCostMicroUsd?: number }
)

type LiveResult<Cost> = {
  reason: 'complete' | 'cancelled' | Extract<LiveEvent, { type: 'stop' }>['reason']
  warned: boolean
  spentMicroUsd: Cost
  heldMicroUsd: Cost
  rows: Run[]
}

const stopped = new Error('cell-stopped')

// FIFO permits are handed directly to the next waiter. A cancelled transport
// retains its physical slot until its promise settles, even after the run exits.
class Semaphore {
  private available: number
  private readonly queue = new Set<() => void>()

  constructor(width: number) { this.available = width }

  acquire(signal: AbortSignal) {
    return new Promise<() => void>((resolve, reject) => {
      const cancel = () => {
        this.queue.delete(grant)
        reject(stopped)
      }
      const grant = () => {
        this.queue.delete(grant)
        signal.removeEventListener('abort', cancel)
        resolve(() => {
          const next = this.queue.values().next().value
          if (next) next()
          else this.available++
        })
      }
      if (signal.aborted) cancel()
      else if (this.available) {
        this.available--
        grant()
      } else {
        this.queue.add(grant)
        signal.addEventListener('abort', cancel, { once: true })
      }
    })
  }
}
const physical = new Semaphore(8)

// Pilot v1 has its own two-arm schedule and allows unpriced calls. Share the
// physical pool with v2, keeping the permit until even a cancelled send settles.
export async function runPilotAttempt<T>(signal: AbortSignal, send: () => Promise<T>) {
  const release = await physical.acquire(signal)
  if (signal.aborted) {
    release()
    throw stopped
  }
  const work = Promise.resolve().then(() => {
    if (signal.aborted) throw stopped
    return send()
  })
  work.then(release, release)
  return interruptible(work, signal)
}

function interruptible<T>(work: Promise<T>, signal: AbortSignal) {
  // Allow an abort-aware client to supply its final usage before giving up.
  return new Promise<T>((resolve, reject) => {
    const cancel = () => setImmediate(() => reject(stopped))
    if (signal.aborted) cancel()
    else signal.addEventListener('abort', cancel, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel))
  })
}

type RoutedOptions = LiveOptions<RouteProfile> & { route?: RouteProfile }

function configure(options: RoutedOptions) {
  try {
    const { manifest, registeredSha256, mode, waiver, route = ASTRA_ROUTE } = options
    if (waiver !== undefined && waiver !== 'unpriced-unlimited') throw new Error()
    if (route !== ASTRA_ROUTE && route !== FLASH_ROUTE) throw new Error()
    if (typeof registeredSha256 !== 'string' || !['create', 'resume'].includes(mode)) throw new Error()
    const plan = makePlan(manifest, registeredSha256)
    integer(plan.manifest.limits.elapsedMs, 1, 2_147_483_647)
    const header = {
      version: 1, planSha256: plan.sha256, model: route.id, reasoning: route.reasoning,
      ...(waiver ? { waiver, priorCostMicroUsd: null, maxCellCostMicroUsd: null } : {
        priorCostMicroUsd: integer(options.priorCostMicroUsd === undefined ? 0 : options.priorCostMicroUsd),
        maxCellCostMicroUsd: integer(options.maxCellCostMicroUsd),
      }),
      concurrency: integer(options.concurrency === undefined ? 8 : options.concurrency, 1, 8),
    }
    return { plan, header, route }
  } catch {
    throw new Error('invalid-live-config')
  }
}

export function runLive(options: LiveOptions & { waiver?: never }): Promise<LiveResult<number>>
export function runLive(options: LiveOptions & { waiver: 'unpriced-unlimited' }): Promise<LiveResult<null>>
export function runLive(options: LiveOptions): Promise<LiveResult<number | null>>
export function runLive(options: LiveOptions<typeof FLASH_ROUTE> & { route: typeof FLASH_ROUTE }): Promise<LiveResult<number | null>>
export async function runLive(options: RoutedOptions): Promise<LiveResult<number | null>> {
  const { plan, header, route } = configure(options)
  const { client, runCell, signal: external, onWarning, price } = options
  const flash = route === FLASH_ROUTE
  if (client.routeId !== undefined && client.routeId !== route.id) throw new Error('route-mismatch')
  const { limits, maxMicroUsdPerToken } = plan.manifest
  const waived = header.maxCellCostMicroUsd === null
  const cellLimit = waived ? null : Math.min(header.maxCellCostMicroUsd, limits.tokens * (maxMicroUsdPerToken ?? 0))
  const book = accounting(plan, cellLimit, header.priorCostMicroUsd ?? 0)
  const { total, cells, trees } = book
  const journal = openJournal(options.journalPath, options.mode, header, book.apply)
  const controller = new AbortController()
  const cancel = () => controller.abort()
  const slots = new Semaphore(header.concurrency)
  let failed = false
  function record(event: LiveEvent) {
    if (failed) throw stopped
    try {
      journal.append(event)
      book.apply(event)
    } catch {
      failed = true
      cancel()
      throw stopped
    }
  }
  function stop(reason: NonNullable<typeof total.stop>) {
    if (!total.stop) record({ type: 'stop', reason })
    cancel()
  }
  function warn() {
    try { onWarning?.(total.spentMicroUsd + total.heldMicroUsd) } catch { cancel() }
  }

  async function runTree(index: number) {
    const start = performance.now()
    record({ type: 'start', index })
    const tree = trees.get(index)!
    const local = new Semaphore(Math.min(limits.concurrency, header.concurrency))
    const calls = new Map<string, { prompt: string, kind: string, result: Promise<string> }>()
    const root = new AbortController()
    const signal = AbortSignal.any([root.signal, controller.signal])
    let outcome: Run['outcome'] | undefined
    let closed = false
    function halt(reason: Run['outcome']) {
      outcome ??= reason
      root.abort()
    }
    function active() {
      if (performance.now() - start >= limits.elapsedMs) halt('timeout')
      if (closed || signal.aborted) throw stopped
    }
    const remaining = limits.elapsedMs - (performance.now() - start)
    const timer = setTimeout(() => halt('timeout'), Math.ceil(remaining))
    function meter(metric: 'readBytes' | 'spawns', amount: number) {
      active()
      if (!Number.isSafeInteger(amount) || amount < 0 || amount > limits[metric] - tree.usage[metric]) {
        halt('over-budget')
        throw stopped
      }
      record({ type: 'meter', index, metric, amount })
    }

    async function dispatch(request: Readonly<LiveRequest>) {
      const releases: Array<() => void> = []
      const key = request.idempotencyKey
      try {
        for (const pool of [local, slots, physical]) releases.push(await pool.acquire(signal))
        active()
        let quote
        try {
          const bounds = client.quote(request)
          quote = waived ? { ...tokenBoundsSchema.parse(bounds), maxCostMicroUsd: null } : quoteSchema.parse(bounds)
        } catch {
          stop('unknown-price')
          throw stopped
        }
        active()
        const reservation = {
          type: 'reserve', index, key, kind: request.kind, attempt: request.attempt, ...quote,
        } as const
        const refusal = book.check(reservation)
        if (refusal) {
          halt('over-budget')
          if (refusal === 'hard-stop') stop(refusal)
          throw stopped
        }

        const warned = total.warned
        record(reservation)
        if (!warned && total.warned) warn()
        try { active() } catch {
          record({ type: 'release', index, key })
          throw stopped
        }

        // Never assume a thrown request was free, or that abort cancelled billing.
        const send = Object.freeze({ ...request, ...quote, signal })
        let reply: ReturnType<typeof replySchema.parse>
        let usage: ReturnType<typeof replySchema.parse>['usage']
        let costMicroUsd: number | null
        try {
          const work = Promise.resolve(client.send(send))
          const release = releases.pop()!
          work.then(release, release)
          const raw = await interruptible(work, signal)
          const mapped = flash ? mapDshProviderUsage(raw.usage) : undefined
          reply = replySchema.parse(mapped ? { ...raw, usage: mapped } : raw)
          usage = mapped ?? reply.usage
          const tokens = integer(usage.inputTokens + usage.outputTokens)
          integer(tree.usage.tokens + tokens)
          if (!tokens && reply.status === 'ok') throw stopped
          costMicroUsd = waived ? null : reply.costMicroUsd
          if (!waived && mapped) {
            // Keep the measured tokens and the reservation even if the tariff fails.
            try { costMicroUsd = price?.(mapped, request) ?? null } catch { costMicroUsd = null }
          }
          if (!waived && (costMicroUsd === null || costMicroUsd < 0 || !Number.isSafeInteger(costMicroUsd) ||
              !Number.isSafeInteger(total.spentMicroUsd + costMicroUsd))) {
            record({ type: 'unpriced', index, key, ...usage })
            throw stopped
          }
        } catch {
          stop('unknown-usage')
          throw stopped
        }
        const { status } = reply
        record({ type: 'settle', index, key, status, ...usage, costMicroUsd })
        if (tree.breached) {
          halt('over-budget')
          cancel()
        }
        active()
        if (status === 'retryable' && request.attempt === 1) return
        if (status !== 'ok' || typeof reply.text !== 'string') {
          halt('failure')
          throw stopped
        }
        return reply.text
      } finally {
        for (const release of releases.reverse()) release()
      }
    }

    async function request({ id, prompt, kind }: Call): Promise<string> {
      active()
      const prior = calls.get(id)
      if (typeof id !== 'string' || !id || typeof prompt !== 'string' || !kindSchema.safeParse(kind).success ||
          prior && (prior.prompt !== prompt || prior.kind !== kind)) {
        halt('failure')
        throw stopped
      }
      if (prior) return prior.result
      const idempotencyKey = createHash('sha256').update(JSON.stringify([plan.sha256, index, id])).digest('hex')
      const base = { model: route.id, reasoning: route.reasoning, idempotencyKey, kind, prompt }
      const result = (async () => {
        const first = await dispatch(Object.freeze({ ...base, attempt: 1 }))
        if (first !== undefined) return first
        active()
        return (await dispatch(Object.freeze({ ...base, attempt: 2 })))!
      })()
      calls.set(id, { prompt, kind, result })
      return result
    }

    const host: LiveHost = Object.freeze({
      ...cells[index], signal, request,
      spawn: (n: number) => meter('spawns', n),
      read: (n: number) => meter('readBytes', n),
    })
    let grade: Run['outcome'] = 'missing'
    try {
      active()
      const value = await interruptible(runCell(host), signal)
      if (value === 'success' || value === 'failure') grade = value
    } catch {
      if (!signal.aborted) halt('failure')
    } finally {
      closed = true
      await Promise.allSettled([...calls.values()].map(call => call.result))
      clearTimeout(timer)
    }
    const elapsedMs = Math.min(limits.elapsedMs, Math.floor(performance.now() - start))
    if (elapsedMs >= limits.elapsedMs) halt('timeout')
    if (signal.aborted || !tree.usage.requests || tree.pending.size) grade = 'missing'
    record({ type: 'finish', index, outcome: outcome ?? grade, elapsedMs })
  }

  try {
    if (external?.aborted) cancel()
    else external?.addEventListener('abort', cancel, { once: true })
    if (total.warned && options.mode === 'create') warn()
    if (total.stop) cancel()
    if (total.spentMicroUsd >= hardStop) stop('hard-stop')
    if (!waived && (maxMicroUsdPerToken === null || flash && !price)) stop('unknown-price')
    for (const [index, tree] of trees) {
      if (tree.pending.size) {
        stop('unknown-usage')
        // A timed-out Flash dispatch can still be in flight. Keep its durable
        // timeout and hold, but do not grade an unsettled call on recovery.
        if (flash && tree.outcome) tree.outcome = 'missing'
      }
      if (!tree.outcome) record({ type: 'finish', index, outcome: 'missing', elapsedMs: tree.usage.elapsedMs })
    }

    let next = 0
    async function worker() {
      while (!controller.signal.aborted && next < cells.length) {
        const index = next++
        if (!trees.has(index)) await runTree(index)
      }
    }
    const workers = await Promise.allSettled(Array.from({ length: header.concurrency }, worker))
    if (failed || workers.some(w => w.status === 'rejected')) throw stopped
    const reason = total.stop ?? (controller.signal.aborted ? 'cancelled' : 'complete')
    return {
      reason, warned: total.warned, spentMicroUsd: waived ? null : total.spentMicroUsd,
      heldMicroUsd: waived ? null : total.heldMicroUsd, rows: book.rows(),
    }
  } catch {
    throw new Error('journal-unavailable')
  } finally {
    external?.removeEventListener('abort', cancel)
    journal.close()
  }
}
