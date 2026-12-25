/**
 * Measurement-only control-plane baseline for dsh-atn 0.7.0.
 *
 * The script boots the real deterministic Harness kernel, seeds one NetworkRecord,
 * and times public runtime operations. It never calls a paid model and never
 * changes product source. Per-sample state reset and GC are outside the timer.
 */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { cpus, tmpdir, totalmem } from 'node:os'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { bootKernel, createHostAgent } from '../tests/fixtures/kernel.ts'
import { makeChain, makeTask, testConfig } from '../tests/fixtures/network.ts'
import { limitsFromConfig } from '../src/config.ts'
import { MemoryNetworkStore } from '../src/domain.ts'
import { appendSubstrate } from '../src/substrate.ts'
import type { NetworkRecord } from '../src/schema.ts'

interface Args {
  nodes: number
  tasks: number
  messages: number
  samples: number
  warmup: number
  output?: string
  operations: string[]
}

interface Stats {
  count: number
  minMs: number
  p50Ms: number
  p95Ms: number
  p99Ms: number
  meanMs: number
  stddevMs: number
  opsPerSecond: number
  medianHeapDeltaBytes: number
}

const sourceFiles = [
  'src/runtime.ts', 'src/domain.ts', 'src/topology.ts', 'src/substrate.ts',
  'src/substrate-ranking.ts', 'src/information-boundary.ts', 'src/tasks.ts',
  'src/mailbox.ts', 'src/requester-feedback.ts', 'src/local-feedback.ts',
  'src/verified-feedback.ts', 'src/topology-feedback.ts', 'src/knowledge.ts',
  'src/schema.ts', 'src/config.ts', 'tests/fixtures/kernel.ts', 'tests/fixtures/network.ts',
] as const

function parseArgs(argv: string[]): Args {
  const values = new Map<string, string>()
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!
    if (!token.startsWith('--')) continue
    const key = token.slice(2)
    const next = argv[index + 1]
    if (next === undefined || next.startsWith('--')) {
      values.set(key, 'true')
      continue
    }
    values.set(key, next)
    index += 1
  }
  const number = (key: string, fallback: number): number => {
    const raw = values.get(key)
    if (raw === undefined) return fallback
    const parsed = Number(raw)
    if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(`--${key} must be a positive integer`)
    return parsed
  }
  const operations = values.get('operations')?.split(',').map(value => value.trim()).filter(Boolean)
    ?? ['network.read', 'tasks.read', 'peers.read', 'peers.discover', 'status.read',
      'substrate.search', 'substrate.visit', 'substrate.publish', 'topology.rewire', 'step.admit', 'scheduler.tick', 'observer.export']
  return {
    nodes: number('nodes', 8),
    tasks: number('tasks', 64),
    messages: number('messages', 128),
    samples: number('samples', 100),
    warmup: number('warmup', 5),
    output: values.get('output'),
    operations,
  }
}

function percentile(sorted: number[], fraction: number): number {
  if (sorted.length === 0) return 0
  const rank = Math.max(0, Math.ceil(sorted.length * fraction) - 1)
  return sorted[Math.min(rank, sorted.length - 1)]!
}

function summarize(samples: number[], heapDeltas: number[]): Stats {
  const sorted = [...samples].sort((left, right) => left - right)
  const count = sorted.length
  const mean = count === 0 ? 0 : samples.reduce((sum, value) => sum + value, 0) / count
  const variance = count === 0 ? 0 : samples.reduce((sum, value) => sum + (value - mean) ** 2, 0) / count
  const medianHeap = [...heapDeltas].sort((left, right) => left - right)
  return {
    count,
    minMs: sorted[0] ?? 0,
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    p99Ms: percentile(sorted, 0.99),
    meanMs: mean,
    stddevMs: Math.sqrt(variance),
    opsPerSecond: mean === 0 ? 0 : 1000 / mean,
    medianHeapDeltaBytes: percentile(medianHeap, 0.5),
  }
}

async function sourceHashes(): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {}
  for (const file of sourceFiles) {
    const bytes = await readFile(file)
    hashes[file] = createHash('sha256').update(bytes).digest('hex')
  }
  return hashes
}

async function gitHead(): Promise<string> {
  try {
    const head = (await readFile('.git/HEAD', 'utf8')).trim()
    if (!head.startsWith('ref: ')) return head
    const ref = head.slice(5)
    try { return (await readFile(`.git/${ref}`, 'utf8')).trim() } catch { return head }
  } catch { return 'unknown' }
}

function buildRecord(nodes: number, tasks: number, messages: number, samples: number, warmup: number): NetworkRecord {
  const ids = Array.from({ length: nodes }, (_, index) => index === 0 ? 'A' : `N${index}`)
  const config = testConfig({
    maxTasks: Math.max(256, tasks * 2),
    stepBudget: 1_000_000,
    networkDeadlineMs: 7 * 24 * 60 * 60 * 1000,
    maxSubstrateMessages: Math.max(128, messages + samples + warmup + 16),
    maxSubstrateTotalBytes: 16 * 1024 * 1024,
    maxSubstrateMessageBytes: 4096,
  })
  let record = makeChain(ids, {
    id: 'bench-network',
    entrySessionId: 'session-A',
    limits: limitsFromConfig(config),
    deadlineAt: 1_000_000 + config.networkDeadlineMs,
  })
  ids.forEach((id, index) => {
    const node = record.nodes[id]!
    const neighbours = [ids[(index + 1) % nodes]!, ids[(index - 1 + nodes) % nodes]!]
      .filter(candidate => candidate !== id)
    node.peerIds = [...new Set(neighbours)].slice(0, 4)
  })
  for (let index = 0; index < tasks; index += 1) {
    const id = `task-${index + 1}`
    record.tasks[id] = makeTask(id, {
      holderId: ids[index % nodes]!,
      requesterId: 'A',
      description: `benchmark task ${index + 1}`,
      context: 'Deterministic control-plane fixture.',
      createdAt: index + 1,
    })
  }
  record.sequence = Math.max(record.sequence, tasks)
  for (let index = 0; index < messages; index += 1) {
    record = appendSubstrate(record, ids[index % nodes]!, {
      sub_task: `benchmark shard ${index + 1}`,
      artifact: `artifact-${index + 1}`,
      rationale: `benchmark evidence ${index + 1}`,
    })
  }
  return record
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const root = resolve('.')
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-bench-'))
  const startedAt = new Date().toISOString()
  const bootStart = performance.now()
  const initial = buildRecord(args.nodes, args.tasks, args.messages, args.samples, args.warmup)
  const snapshot = structuredClone(initial)
  const store = new MemoryNetworkStore([initial])
  const config = testConfig({
    maxTasks: Math.max(256, args.tasks * 2),
    stepBudget: 1_000_000,
    networkDeadlineMs: 7 * 24 * 60 * 60 * 1000,
    maxSubstrateMessages: Math.max(128, args.messages + args.samples + args.warmup + 16),
    maxSubstrateTotalBytes: 16 * 1024 * 1024,
    maxSubstrateMessageBytes: 4096,
  })
  const kernel = await bootKernel(scratch, { store, clock: () => 1_000_000, cleanupTimeoutMs: 50, config })
  const agent = await createHostAgent(kernel, 'session-A')
  await kernel.atn.network(initial.id)
  const bootMs = performance.now() - bootStart
  const cpuBefore = process.cpuUsage()
  const addresses = Array.from({ length: Math.min(8, args.messages) }, (_, index) => `msg:${index + 1}`)
  const operations: Record<string, () => Promise<unknown>> = {
    'network.read': () => kernel.atn.network(initial.id),
    'tasks.read': () => kernel.atn.tasks(agent),
    'peers.read': () => kernel.atn.peers(agent),
    'peers.discover': () => kernel.atn.peers(agent, 'benchmark'),
    'status.read': () => kernel.atn.status(agent),
    'substrate.search': () => kernel.atn.search(agent, { query: 'benchmark' }),
    'substrate.visit': () => kernel.atn.visit(agent, { addresses }),
    'substrate.publish': () => kernel.atn.publish(agent, {
      sub_task: 'benchmark publish', artifact: 'artifact-publish', rationale: 'benchmark publish evidence',
    }),
    'topology.rewire': () => kernel.atn.rewire(agent, { peers: [] }),
    'step.admit': () => kernel.atn.admitStep(initial.id, agent.id),
    'scheduler.tick': () => kernel.atn.tick(),
    'observer.export': () => kernel.atn.exportSubstrate(initial.id),
  }
  const results: Record<string, { stats: Stats; samplesMs: number[]; heapDeltasBytes: number[] }> = {}
  try {
    for (const name of args.operations) {
      const operation = operations[name]
      if (operation === undefined) throw new Error(`unknown operation ${name}`)
      const samplesMs: number[] = []
      const heapDeltasBytes: number[] = []
      for (let index = 0; index < args.warmup + args.samples; index += 1) {
        await store.update(initial.id, () => structuredClone(snapshot))
        const gc = (globalThis as { gc?: () => void }).gc
        if (gc !== undefined && index % 10 === 0) gc()
        const heapBefore = process.memoryUsage().heapUsed
        const start = performance.now()
        await operation()
        const elapsed = performance.now() - start
        const heapAfter = process.memoryUsage().heapUsed
        if (index >= args.warmup) {
          samplesMs.push(elapsed)
          heapDeltasBytes.push(heapAfter - heapBefore)
        }
      }
      results[name] = { stats: summarize(samplesMs, heapDeltasBytes), samplesMs, heapDeltasBytes }
    }
  } finally {
    await kernel.atn.shutdown()
    await kernel.ctx.fiber.dispose()
  }
  const cpuAfter = process.cpuUsage()
  const report = {
    schema: 'dsh-atn-control-plane-baseline/v1',
    startedAt,
    finishedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpu: cpus()[0]?.model ?? 'unknown',
      totalMemoryBytes: totalmem(),
      maxRssBytes: typeof process.resourceUsage === 'function' ? process.resourceUsage().maxRSS * 1024 : 0,
      cpuMicros: {
        user: cpuAfter.user - cpuBefore.user,
        system: cpuAfter.system - cpuBefore.system,
      },
    },
    repository: { root, head: await gitHead(), sourceHashes: await sourceHashes() },
    fixture: { nodes: args.nodes, tasks: args.tasks, messages: args.messages, samples: args.samples, warmup: args.warmup },
    bootMs,
    results,
  }
  const output = args.output ?? join('.artifacts', 'bench', `control-plane-${startedAt.replace(/[:.]/g, '-')}.json`)
  await mkdir(join(root, '.artifacts', 'bench'), { recursive: true })
  await writeFile(resolve(root, output), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  const summary = Object.fromEntries(Object.entries(results).map(([name, result]) => [name, {
    p50Ms: Number(result.stats.p50Ms.toFixed(4)),
    p95Ms: Number(result.stats.p95Ms.toFixed(4)),
    p99Ms: Number(result.stats.p99Ms.toFixed(4)),
    opsPerSecond: Number(result.stats.opsPerSecond.toFixed(2)),
    medianHeapDeltaBytes: result.stats.medianHeapDeltaBytes,
  }]))
  console.log(JSON.stringify({ output, bootMs, summary }, null, 2))
  await rm(scratch, { recursive: true, force: true })
}

await main()
