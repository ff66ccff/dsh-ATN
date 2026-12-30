import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MESH_V2_PROJECTION_KEY, MESH_V2_REMOTE_RESOURCE, MESH_SIDEBAR_TAB_ID,
  meshMissionControlSnapshotSchema, validateControlAction,
  type MeshMissionControlAction, type MeshMissionControlSnapshot,
} from '../../../src/mesh/mission-control-protocol.ts'

const actions: MeshMissionControlAction[] = [
  { type: 'pause', actorId: 'alpha' },
  { type: 'resume', actorId: 'alpha' },
  { type: 'wake', actorId: 'alpha' },
  { type: 'retire', actorId: 'alpha' },
  { type: 'switchModel', actorId: 'alpha', model: 'lab/v2', effort: 'high', reason: 'Review' },
  { type: 'postBoard', channel: 'dev', body: 'Ready', mentions: ['alpha'], evidenceIds: ['r1'] },
  { type: 'approveMerge', workspaceId: 'branch-1' },
  { type: 'abortMerge', workspaceId: 'branch-1' },
  { type: 'overrideRoute', mode: 'mesh' },
  { type: 'stopAll' },
]

test('Mesh v2 resource, projection and native tab have independent stable names', () => {
  assert.equal(MESH_V2_PROJECTION_KEY, 'dsh-atn:mesh-v2')
  assert.equal(MESH_V2_REMOTE_RESOURCE, 'dsh-atn/mesh-v2')
  assert.equal(MESH_SIDEBAR_TAB_ID, 'dsh-atn:mesh')
})

test('the type guard accepts all ten control payloads without mutations', () => {
  for (const action of [...actions, { type: 'overrideRoute', mode: 'solo' },
    { type: 'postBoard', channel: 'ops', body: 'Ready', mentions: [], evidenceIds: [] }]) {
    const input: unknown = Object.freeze(action)
    assert.ok(validateControlAction(input))
    const narrowed: MeshMissionControlAction = input
    assert.deepEqual(narrowed, action)
  }
})

test('control validation rejects extra keys, missing fields, blanks and invalid lists', () => {
  for (const action of actions) {
    for (const key of Object.keys(action)) {
      const partial = { ...action } as Record<string, unknown>
      delete partial[key]
      assert.equal(validateControlAction(partial), false)
      assert.equal(validateControlAction({ ...action, [key]: '   ' }), false)
    }
    assert.equal(validateControlAction({ ...action, sessionId: 'other' }), false)
  }
  for (const invalid of [null, false, 12, 'wake', {}, [], { type: 'unknown' },
    { type: 'pause', actorId: 10 }, { type: 'overrideRoute', mode: 'auto' },
    { ...actions[5], mentions: ['ok', ' '] }, { ...actions[5], evidenceIds: [null] },
    { ...actions[5], body: [] }, { type: 'stopAll', actorId: 'alpha' }]) {
    assert.equal(validateControlAction(invalid), false)
  }
})

test('snapshot validation preserves zero and unknown costs and cannot promote Tier B', () => {
  const empty: MeshMissionControlSnapshot = {
    schemaVersion: 'mesh-v2.1', sessionId: 'A', presetId: 'autonomous-mesh', authorized: true,
    generatedAt: '2026-12-29T10:00:00Z',
    route: { mode: 'solo', reason: 'small', degreeCeiling: 0, activeDegree: 0, autoRouted: true },
    capabilities: {
      tierA: { preStep: true, modelStream: false, preTool: false, postTool: true, batchAppend: true,
        projections: true, remoteControls: false },
      tierB: { wholeTurnAtomicRollback: false, unsupported: ['rollback'] },
    },
    roster: [], topology: { nodes: [], edges: [] }, tasks: [], board: [], workspaces: [],
    custody: { activeGuards: [], totalRefusals: 0, recentRefusals: [], pendingReceipts: 0, ackedReceipts: 0 },
    budget: { tokensUsed: 0, tokenCap: 0, stepsUsed: 0, stepCap: 0, costMicroUsd: 0, costCapMicroUsd: null, stopBarrierActive: false },
    monitor: { health: 'healthy', alerts: [] },
  }
  const schema = meshMissionControlSnapshotSchema
  assert.deepEqual(schema.parse(empty), empty)
  for (const bad of [{ schemaVersion: 'mesh-v2' }, { authorized: 'yes' },
    { capabilities: { ...empty.capabilities, tierB: { wholeTurnAtomicRollback: true, unsupported: [] } } },
    { budget: { ...empty.budget, unexpected: true } }, { monitor: { health: 'ok', alerts: [] } },
    { board: [{ body: 'incomplete' }] }, { tasks: [{}] }]) {
    assert.equal(schema.safeParse({ ...empty, ...bad }).success, false)
  }
})
