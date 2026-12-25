/**
 * Measurement-only CCE control-plane benchmark. It never calls a model.
 * Each sample gets a fresh deterministic fixture; setup and GC are outside the timer.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import {
  artifactHash, commandId, contractId, missionId, principalId,
  type CceCommand, type Principal,
} from '../src/cce/protocol.ts'
import { InMemoryJournal } from '../src/cce/journal.ts'
import { InMemoryEvidenceStore } from '../src/cce/evidence.ts'
import { CceRuntime } from '../src/cce/runtime.ts'

interface Args { nodes: number; samples: number; warmup: number; output?: string; only?: readonly string[] }
interface Stats { count: number; p50Ms: number; p95Ms: number; p99Ms: number; meanMs: number; opsPerSecond: number }

const sourceFiles = [
  'src/cce/protocol.ts', 'src/cce/journal.ts', 'src/cce/policy.ts', 'src/cce/budget.ts',
  'src/cce/evidence.ts', 'src/cce/market.ts', 'src/cce/runtime.ts',
] as const

function parseArgs(argv: string[]): Args {
  const values = new Map<string, string>()
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!
    if (!token.startsWith('--')) continue
    const next = argv[index + 1]
    if (next === undefined || next.startsWith('--')) { values.set(token.slice(2), 'true'); continue }
    values.set(token.slice(2), next)
    index += 1
  }
  const number = (key: string, fallback: number): number => {
    const raw = values.get(key)
    if (raw === undefined) return fallback
    const parsed = Number(raw)
    if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(`--${key} must be a positive integer`)
    return parsed
  }
  const only = values.get('only')
  return { nodes: number('nodes', 8), samples: number('samples', 100), warmup: number('warmup', 5), output: values.get('output'),
    only: only === undefined ? undefined : only.split(',').map((name) => name.trim()).filter((name) => name.length > 0) }
}

function percentile(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) return 0
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1))]!
}

function summarize(samples: readonly number[]): Stats {
  const sorted = [...samples].sort((left, right) => left - right)
  const mean = samples.length === 0 ? 0 : samples.reduce((sum, value) => sum + value, 0) / samples.length
  return {
    count: sorted.length,
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    p99Ms: percentile(sorted, 0.99),
    meanMs: mean,
    opsPerSecond: mean === 0 ? 0 : 1000 / mean,
  }
}

async function sourceHashes(): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {}
  for (const file of sourceFiles) hashes[file] = createHash('sha256').update(await readFile(file)).digest('hex')
  return hashes
}

const host: Principal = { id: principalId('host'), kind: 'human', displayName: 'Host', epoch: 0 }
const worker: Principal = { id: principalId('worker'), kind: 'agent', displayName: 'Worker', epoch: 1 }
const labels = { confidentiality: 0, integrity: 100 } as const
let sequence = 0
const id = (prefix: string) => commandId(`${prefix}-${++sequence}`)

async function base() {
  const journal = new InMemoryJournal()
  const evidence = new InMemoryEvidenceStore()
  let now = 100
  await journal.append({ type: 'principal.register', id: id('host'), at: 0, principal: host }, host.id)
  const runtime = new CceRuntime(journal, evidence, { now: () => now })
  await runtime.registerPrincipal({ type: 'principal.register', id: id('worker'), at: 0, principal: worker }, host.id)
  const benchmarkArtifact = artifactHash(createHash('sha256').update(new TextEncoder().encode('artifact')).digest('hex'))
  const grants: Array<[CceCommand['type'], string]> = [
    ['mission.create', 'mission-1'],
    ['contract.claim', 'contract-1'],
    ['contract.submit', 'contract-1'],
    ['artifact.publish', benchmarkArtifact],
    ['artifact.read', benchmarkArtifact],
    ['budget.reserve', 'mission-1'],
  ]
  for (const [action, resource] of grants) {
    await runtime.admit({
      type: 'capability.issue', id: id('capability'), at: 0,
      capability: { id: `capability-${sequence}`, issuer: host.id, principal: worker.id, action, resource, labels, expiresAt: 1_000_000, epoch: worker.epoch, caveats: [] },
    }, host.id)
  }
  return { journal, evidence, runtime, setNow(value: number) { now = value } }
}

function missionCommand(nodes: number): Extract<CceCommand, { type: 'mission.create' }> {
  const contracts = Array.from({ length: nodes }, (_, index) => ({
    id: contractId(`contract-${index + 1}`),
    description: `Contract ${index + 1}`,
    dependsOn: index === 0 ? [] : [contractId(`contract-${index}`)],
    budget: 1,
    deadlineAt: 900_000,
  }))
  return {
    type: 'mission.create', id: id('mission'), at: 0, missionId: missionId('mission-1'),
    objective: 'Benchmark', successCriteria: 'Correctness', constraints: 'No model calls',
    budget: nodes, deadlineAt: 1_000_000, contracts,
  }
}

type Stage = 'mission' | 'claim' | 'publish' | 'reserve' | 'snapshot' | 'replay' | 'cursor'

async function fixture(nodes: number, stage: Stage) {
  const context = await base()
  if (stage === 'mission') return context
  if (stage === 'cursor') {
    // A long journal with realistic per-event payloads: the read path under test
    // must not clone every earlier event.
    for (let index = 2; index < nodes; index += 1) {
      await context.journal.append({ type: 'principal.register', id: id('principal'), at: 0,
        principal: { id: principalId(`worker-${index}`), kind: 'agent', displayName: `Worker ${index}`, epoch: 1 } }, host.id)
    }
    return { ...context, restoreEvents: context.journal.events() }
  }
  await context.runtime.createMission(missionCommand(nodes), worker.id)
  if (stage === 'publish' || stage === 'snapshot' || stage === 'replay') {
    await context.runtime.claim({ type: 'contract.claim', id: id('claim'), at: 0, missionId: missionId('mission-1'), contractId: contractId('contract-1'), leaseMs: 100_000 }, worker.id)
  }
  if (stage === 'publish') {
    const bytes = new TextEncoder().encode('artifact')
    const hash = artifactHash(createHash('sha256').update(bytes).digest('hex'))
    return { ...context, bytes, hash }
  }
  if (stage === 'claim' || stage === 'reserve') return context
  await context.runtime.publishArtifact({
    type: 'artifact.publish', id: id('publish'), at: 0, missionId: missionId('mission-1'), contractId: contractId('contract-1'),
    artifactHash: artifactHash(createHash('sha256').update(new TextEncoder().encode('artifact')).digest('hex')), labels: { confidentiality: 0, integrity: 0 }, inputs: [],
  }, worker.id, new TextEncoder().encode('artifact'))
  await context.runtime.submit({ type: 'contract.submit', id: id('submit'), at: 0, missionId: missionId('mission-1'), contractId: contractId('contract-1'), artifactHash: artifactHash(createHash('sha256').update(new TextEncoder().encode('artifact')).digest('hex')) }, worker.id)
  return context
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const root = resolve('.')
  const startedAt = new Date().toISOString()
  const results: Record<string, { stats: Stats; samplesMs: number[] }> = {}
  const allOperations = ['mission.create', 'contract.claim', 'artifact.publish', 'budget.reserve', 'snapshot', 'snapshot.view', 'journal.replay', 'events.cursor', 'events.clone-all', 'journal.restore'] as const
  const operations = args.only === undefined ? allOperations : allOperations.filter((name) => args.only!.includes(name))
  for (const operation of operations) {
    const samplesMs: number[] = []
    for (let index = 0; index < args.warmup + args.samples; index += 1) {
      let context
      try {
        context = await fixture(args.nodes, operation === 'mission.create' ? 'mission'
          : operation === 'contract.claim' ? 'claim'
          : operation === 'artifact.publish' ? 'publish'
          : operation === 'budget.reserve' ? 'reserve'
          : operation === 'events.cursor' || operation === 'events.clone-all' || operation === 'journal.restore' ? 'cursor'
          : 'snapshot')
      } catch (error) {
        console.error('benchmark fixture failed', operation, index, error)
        throw error
      }
      const gc = (globalThis as { gc?: () => void }).gc
      if (gc && index % 10 === 0) gc()
      const start = performance.now()
      try {
      switch (operation) {
        case 'mission.create': await context.runtime.createMission(missionCommand(args.nodes), worker.id); break
        case 'contract.claim': await context.runtime.claim({ type: 'contract.claim', id: id('claim'), at: 0, missionId: missionId('mission-1'), contractId: contractId('contract-1'), leaseMs: 100_000 }, worker.id); break
        case 'artifact.publish': await context.runtime.publishArtifact({
          type: 'artifact.publish', id: id('publish'), at: 0, missionId: missionId('mission-1'), contractId: contractId('contract-1'),
          artifactHash: context.hash, labels: { confidentiality: 0, integrity: 0 }, inputs: [],
        }, worker.id, context.bytes); break
        case 'budget.reserve': await context.runtime.reserve({ type: 'budget.reserve', id: id('reserve'), at: 0, missionId: missionId('mission-1'), amount: 1 }, worker.id); break
        case 'snapshot': context.runtime.snapshot(); break
        // The O(1) read: no copy, so observation paths stop paying for the state size.
        case 'snapshot.view': context.runtime.view(); break
        case 'journal.replay': context.journal.replay(context.journal.events()); break
        // Same tail read through the new cursor path and the previous
        // full-clone path, so the difference is attributable.
        case 'events.cursor': context.runtime.eventsSince(1); break
        case 'events.clone-all': context.journal.events().slice(1); break
        // Full cold restore over an already-read log: the constructor validates and
        // replays every event, which is the cost a restart pays.
        case 'journal.restore': new InMemoryJournal(context.restoreEvents); break
      }
      } catch (error) {
        console.error('benchmark operation failed', operation, index, error)
        throw error
      }
      const elapsed = performance.now() - start
      if (index >= args.warmup) samplesMs.push(elapsed)
    }
    results[operation] = { stats: summarize(samplesMs), samplesMs }
  }
  const report = {
    schema: 'dsh-atn-cce-control-plane/v1', startedAt, finishedAt: new Date().toISOString(),
    environment: { node: process.version, platform: process.platform, arch: process.arch },
    repository: { root, sourceHashes: await sourceHashes() },
    fixture: { nodes: args.nodes, samples: args.samples, warmup: args.warmup },
    results,
  }
  const output = args.output ?? join('.artifacts', 'bench', `cce-control-plane-n${args.nodes}-${startedAt.replace(/[:.]/g, '-')}.json`)
  await mkdir(join(root, '.artifacts', 'bench'), { recursive: true })
  await writeFile(resolve(root, output), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  console.log(JSON.stringify({ output, summary: Object.fromEntries(Object.entries(results).map(([name, result]) => [name, result.stats])) }, null, 2))
}

await main()
