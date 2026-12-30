import type { MeshMissionControlSnapshot } from '../../../src/mesh/mission-control-protocol.ts'

const at = '2026-12-29T12:00:00Z'

export function mission(sessionId = 'A'): MeshMissionControlSnapshot {
  return {
    schemaVersion: 'mesh-v2.1', sessionId, presetId: 'autonomous-mesh', authorized: true, generatedAt: at,
    route: { mode: 'mesh', reason: 'Independent work', degreeCeiling: 4, activeDegree: 2, autoRouted: true },
    capabilities: {
      tierA: { preStep: true, modelStream: true, preTool: true, postTool: true, batchAppend: true, projections: true, remoteControls: true },
      tierB: { wholeTurnAtomicRollback: false, unsupported: ['H01'] },
    },
    roster: (['working', 'paused', 'waiting', 'retired', 'failed', 'spawning'] as const).map((state, i) => ({
      actorId: 'w' + i, state, role: 'Builder', model: 'lab/base', effort: 'medium',
      workspaceMode: i === 0 ? 'branch' : i === 1 ? 'share' : 'inherit', tokensUsed: 901 + i,
      costUsd: i ? null : 0.021, lastActiveAt: at, activeTaskId: i ? undefined : 'task-0',
      worktreePath: i ? undefined : '/tree/one',
    })),
    topology: {
      nodes: [{ id: 'w0', label: 'Builder', state: 'working', degree: 1 },
        { id: 'w1', label: 'Reviewer', state: 'paused', degree: 1 }],
      edges: [{ from: 'w0', to: 'w1', weight: 0.75, active: true }],
    },
    tasks: (['done', 'blocked', 'pending', 'claimed', 'in_progress', 'verifying', 'rejected'] as const).map((status, i) => ({
      id: 'task-' + i, title: 'Build ' + i, status, revision: i + 1, assigneeId: 'w0',
      blockedBy: i ? ['task-0'] : [], evidenceIds: ['ev-' + i], verifierStatus: i ? 'pending' : 'passed', leaseExpiresAt: at,
    })),
    board: [
      { id: 'one', channel: 'dev', threadId: 'topic', authorId: 'w0', body: 'Review ready', mentions: ['w1'],
        evidenceRefs: [{ receiptId: 'r1', verified: true, summary: 'Build passed' }, { receiptId: 'r2', verified: false }], createdAt: at },
      { id: 'two', channel: 'ops', authorId: 'w1', body: 'Tests running', mentions: ['w0'], evidenceRefs: [], createdAt: at },
      { id: 'three', channel: 'hidden-channel', authorId: 'hidden-author', body: 'hidden-body', mentions: ['hidden-user'],
        evidenceRefs: [{ receiptId: 'hidden-id', verified: true, summary: 'hidden-summary' }], createdAt: at, redacted: true },
    ],
    workspaces: [
      { workspaceId: 'ws1', actorId: 'w0', mode: 'branch', path: '/tree/one', branch: 'feat/one', writeLeases: ['ui/**'],
        dirtyFiles: 2, mergeState: 'pending_review', conflictFiles: [] },
      { workspaceId: 'ws2', actorId: 'w1', mode: 'branch', path: '/tree/two', branch: 'feat/two', writeLeases: [],
        dirtyFiles: 1, mergeState: 'conflict', conflictFiles: ['overlap.ts'] },
      { workspaceId: 'ws3', actorId: 'w2', mode: 'share', path: '/shared', writeLeases: [],
        dirtyFiles: 0, mergeState: 'clean', conflictFiles: [] },
    ],
    custody: { activeGuards: ['receipt-owner', 'write-lease'], totalRefusals: 7, pendingReceipts: 3, ackedReceipts: 18,
      recentRefusals: [{ code: 'evidence-not-owned', channel: 'dev', actorId: 'w0', at, detail: 'Not held' },
        { code: 'lease-denied', channel: 'write', actorId: 'w1', at, detail: 'Overlapping lease' }] },
    budget: { tokensUsed: 250, tokenCap: 1000, stepsUsed: 12, stepCap: 20, costMicroUsd: 125000,
      costCapMicroUsd: 500000, stopBarrierActive: false },
    monitor: { health: 'stalled', alerts: [{ id: 'a1', kind: 'stall', severity: 'warn', message: 'Waiting on review',
      suggestedAction: 'Wake a reviewer', at }] },
  }
}
