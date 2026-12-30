/** Independent black-box acceptance checks for observations from a candidate host. */
import assert from 'node:assert/strict'

const cases = {
  routing({ solo, mesh }) {
    assert.deepEqual(solo, [])
    assert.deepEqual(mesh, ['mesh_look', 'mesh_invite', 'mesh_send', 'mesh_open', 'mesh_task', 'mesh_patch'])
  },
  dag({ blocked, native, row, ready }) {
    assert.equal(blocked, true)
    assert.equal(ready, true)
    assert.ok(native.id && native.revision > 0)
    assert.equal(native.status, 'completed')
    assert.equal(row.id, native.id)
    assert.equal(row.revision, native.revision)
    assert.equal(row.state, 'done')
    assert.ok(row.owner && row.verifier && row.owner !== row.verifier)
    assert.ok(row.evidence.length && row.evidence.every(r => r.id && r.version))
  },
  leases({ deniedBodies, allowed }) {
    assert.equal(deniedBodies, 0)
    assert.equal(allowed, true)
  },
  board({ visible, hidden, wakes }) {
    assert.deepEqual(hidden, [])
    assert.equal(wakes, 1)
    assert.ok(visible.some(p => /@\w+/.test(p.text) && p.refs.some(r => r.id && r.version)))
  },
  switch({ before, after }) {
    assert.ok(before.conversationId && before.id)
    for (const key of ['id', 'task', 'conversationId', 'state']) assert.equal(after[key], before[key])
    assert.equal(after.epoch, before.epoch + 1)
    assert.notDeepEqual(after.route, before.route)
  },
  barrier(observed) {
    assert.deepEqual(observed, { steps: 1, tokens: 1, cost: 1, deadlock: 0, stalled: 0, stop: 0 })
  },
  wal({ before, after }) {
    assert.ok(before.some(r => r.state === 'opened' && r.key && r.fingerprint))
    assert.deepEqual(after, before)
    assert.equal(new Set(after.map(r => r.key)).size, after.length)
  },
  lockout({ allowed, denied }) {
    assert.ok(allowed.length >= 3 && allowed.every(Boolean))
    assert.deepEqual(denied, allowed.map(() => null))
  },
  capabilities({ tierA, tierB }) {
    for (const key of ['preStepRejection', 'modelStreamInterception', 'preToolDenialOrApproval',
      'postToolBlockOrReplace', 'sessionProjections', 'typertControls', 'subagents', 'agentTeams']) {
      assert.equal(tierA[key], true, key)
    }
    assert.equal(tierB.wholeTurnAtomicRollback, false)
    assert.deepEqual(tierB.unsupported, Array.from({ length: 9 }, (_, i) => 'H0' + (i + 1)))
  },
}

export const meshV2Cases = Object.freeze(Object.keys(cases))

export function checkMeshV2(name, observation) {
  assert.ok(Object.hasOwn(cases, name), 'unknown Mesh v2 case')
  cases[name](observation)
}

export async function runMeshV2Conformance(observe) {
  for (const name of meshV2Cases) checkMeshV2(name, await observe(name))
}
