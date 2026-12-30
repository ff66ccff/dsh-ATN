import { collaborationPeerLimit, MAX_COLLABORATION_PEERS } from '../../topology.ts'
import type { NetworkLimits } from '../../schema.ts'
import { overlap, type WorkspaceMode } from './workspace-leases.ts'

export type Preference = 'auto' | 'solo' | 'mesh'
export interface Subtask {
  id: string
  paths: readonly string[]
  ms: number
  blockedBy?: readonly string[]
}
export interface TaskEstimate {
  subtasks: readonly Subtask[]
  slots?: number
  starts?: number
  verification?: boolean
  ceiling?: number
  remainingTokens?: number
  tokensPerWorker?: number
  remainingMicros?: number
  projectedSoloMicros?: number
  projectedMeshMicros?: number
  maxCostRatioBps?: number
  overheadMs?: number
  remainingMs?: number
}
export interface RouteChoice {
  mode: 'solo' | 'mesh'
  workers: number
  degree: number
  workspace: WorkspaceMode
  reason: string
}

// The legacy helper reads just the admitted keys and this one frozen limit.
export function degree(ids: readonly string[], ceiling = MAX_COLLABORATION_PEERS) {
  const nodes: Record<string, never> = Object.create(null)
  for (const id of ids) Object.defineProperty(nodes, id, { enumerable: true })
  const limits = { maxCollaborationPeers: Math.min(ceiling, MAX_COLLABORATION_PEERS) } as NetworkLimits
  return collaborationPeerLimit({ nodes, limits })
}

export function routeTask(input: TaskEstimate, preference: Preference = 'auto'): RouteChoice {
  const solo = (reason: string): RouteChoice => ({ mode: 'solo', workers: 1, degree: 0, workspace: 'inherit', reason })
  const { subtasks, verification, ceiling, slots = -1, starts = -1, remainingTokens = -1,
    tokensPerWorker = -1, remainingMicros = -1, projectedSoloMicros = -1, projectedMeshMicros = -1,
    maxCostRatioBps = -1, overheadMs = -1, remainingMs = -1 } = input
  if (preference === 'solo' || subtasks.length < 2) return solo('serial')
  if (![slots, starts, remainingTokens, tokensPerWorker, remainingMicros, projectedSoloMicros,
    projectedMeshMicros, maxCostRatioBps, overheadMs, remainingMs].every(n => Number.isSafeInteger(n) && n >= 0)
    || !projectedSoloMicros || !tokensPerWorker || subtasks.some(t => !Number.isSafeInteger(t.ms) || t.ms <= 0)) {
    return solo('missing-estimate')
  }
  if (projectedMeshMicros > remainingMicros ||
    BigInt(projectedMeshMicros) * 10000n > BigInt(projectedSoloMicros) * BigInt(maxCostRatioBps)) return solo('cost')

  const ready: Subtask[] = []
  const finish = new Map<string, number>()
  let serial = 0
  let critical = 0
  for (const task of subtasks) {
    serial += task.ms
    if (!task.blockedBy?.length && !ready.some(t => t.paths.some(a => task.paths.some(b => overlap(a, b))))) {
      ready.push(task)
    }
  }
  const workers = Math.min(4, ready.length, Math.min(slots, starts, Math.floor(remainingTokens / tokensPerWorker))
    - Number(!!verification))
  if (workers < 2 || !Number.isSafeInteger(serial)) return solo('insufficient-width')
  // Resolve unordered outlines. A missing dependency or a cycle never justifies fan-out.
  while (finish.size < subtasks.length) {
    const before = finish.size
    for (const task of subtasks) {
      const edges = task.blockedBy ?? []
      if (finish.has(task.id) || !edges.every(id => finish.has(id))) continue
      const end = edges.reduce((ms, id) => Math.max(ms, finish.get(id)!), 0) + task.ms
      finish.set(task.id, end)
      critical = Math.max(critical, end)
    }
    if (before === finish.size) return solo('invalid-outline')
  }
  const parallel = Math.max(critical, Math.ceil(serial / workers)) + overheadMs
  if (parallel > remainingMs || (preference === 'auto' && BigInt(parallel) * 5n > BigInt(serial) * 4n)) {
    return solo('overhead')
  }
  const workspace = subtasks.some(t => t.paths.length) ? verification ? 'branch' : 'share' : 'inherit'
  return { mode: 'mesh', workers, degree: degree(ready.slice(0, workers).map(t => t.id), ceiling),
    workspace, reason: 'independent' }
}
