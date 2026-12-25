import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import {
  SWEBENCH_HARNESS_COMMIT,
  SWEBENCH_TASK_REPO_COMMIT,
  VERIFIED_DATASET_REVISION,
  assertCanonicalVerifiedDataset,
  assertOfficialManifest,
  hashDatasetIds,
  createVerified30Manifest,
  hashInstanceIds,
  selectVerified30,
  validateVerified30Manifest,
} from '../../../bench/vaf/swebench-manifest.ts'

function records(count: number): { instance_id: string }[] {
  return Array.from({ length: count }, (_, index) => ({ instance_id: `repo__project-${index + 1}` }))
}

function expectedSelection(input: readonly { instance_id: string }[], revision: string): string[] {
  return input.map(row => ({
    id: row.instance_id,
    hash: createHash('sha256').update(`dsh-atn-v2-verified-30-v1\n${revision}\n${row.instance_id}`, 'utf8').digest('hex'),
  })).sort((a, b) => a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    .slice(0, 30).map(row => row.id)
}

test('Verified-30 selection is the specified SHA-256 order and is deterministic', () => {
  const input = records(80)
  const selected = selectVerified30(input)
  assert.deepEqual(selected, expectedSelection(input, VERIFIED_DATASET_REVISION))
  assert.deepEqual(selectVerified30([...input].reverse()), selected)
  assert.equal(new Set(selected).size, 30)
})

test('Verified-30 selection rejects insufficient or duplicate task ids', () => {
  assert.throws(() => selectVerified30(records(29)), /at least 30/)
  assert.throws(() => selectVerified30([...records(30), { instance_id: 'repo__project-1' }]), /duplicate/)
})

test('manifest pins revisions, algorithm and canonical JSON-array SHA-256', () => {
  const manifest = createVerified30Manifest(records(80))
  assert.equal(manifest.dataset.revision, VERIFIED_DATASET_REVISION)
  assert.equal(manifest.harnessCommit, SWEBENCH_HARNESS_COMMIT)
  assert.equal(manifest.taskRepoCommit, SWEBENCH_TASK_REPO_COMMIT)
  assert.equal(manifest.instanceIdsSha256, hashInstanceIds(manifest.instanceIds))
  assert.deepEqual(validateVerified30Manifest(manifest), manifest)
})

test('freeze anchors the complete sorted 500-ID dataset and the official 30-ID manifest', () => {
  const dataset = records(500)
  const digest = hashDatasetIds(dataset)
  assert.doesNotThrow(() => assertCanonicalVerifiedDataset(dataset, digest))
  assert.throws(() => assertCanonicalVerifiedDataset(dataset, '0'.repeat(64)), /canonical/)
  assert.throws(() => assertOfficialManifest(createVerified30Manifest(records(80))), /official/)
})

test('manifest validation rejects tampered ids, hashes, revisions and ordering', () => {
  const manifest = createVerified30Manifest(records(80))
  assert.throws(() => validateVerified30Manifest({ ...manifest, instanceIdsSha256: '0'.repeat(64) }), /SHA-256/)
  assert.throws(() => validateVerified30Manifest({ ...manifest, dataset: { ...manifest.dataset, revision: 'other' } }), /revision/)
  const reordered = [...manifest.instanceIds]
  reordered.reverse()
  assert.throws(() => validateVerified30Manifest({ ...manifest, instanceIds: reordered }), /order|SHA-256/)
})
