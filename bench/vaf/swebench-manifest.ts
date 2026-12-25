import { createHash } from 'node:crypto'

export const VERIFIED_DATASET_ID = 'SWE-bench/SWE-bench_Verified'
export const VERIFIED_DATASET_REVISION = '78f471bf655a3137b2e8a75af1501690ec009ec3'
export const SWEBENCH_HARNESS_COMMIT = '02e7a74ffd0b707aab73d203fe87bdc7c76afc8e'
export const SWEBENCH_TASK_REPO_COMMIT = '3d07b464b7b311a0cbfb5ed5b2d8a3b96f84a33d'
export const VERIFIED_30_COUNT = 30
export const VERIFIED_30_SELECTION_PREFIX = 'dsh-atn-v2-verified-30-v1\n'
export const VERIFIED_30_MANIFEST_PATH = 'bench/vaf/swebench-verified-30.json'
export const VERIFIED_DATASET_IDS_SHA256 = '33e18be7a9bd9f674790b63ed4d0b3fb17c176994802e3062b7d5a430a4e7d16'
export const VERIFIED_30_EXPECTED_SHA256 = '0bb67b5d724db0a846c3225b3593d9bea4ed526f9b9f962aa8d0ab5ee4d80947'

export interface VerifiedTaskRecord {
  instance_id: string
}

export interface SwebenchVerified30Manifest {
  schema: 'dsh-atn.vaf.swebench-verified-30.v1'
  dataset: {
    id: typeof VERIFIED_DATASET_ID
    revision: string
    split: 'test'
  }
  selection: {
    algorithm: 'sha256-ascending'
    prefix: string
    count: number
    tieBreak: 'instance_id-ascending'
  }
  harnessCommit: string
  taskRepoCommit: string
  instanceIds: string[]
  instanceIdsSha256: string
  hashEncoding: 'utf8-json-array'
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

export function selectionHash(revision: string, instanceId: string): string {
  return createHash('sha256')
    .update(`${VERIFIED_30_SELECTION_PREFIX}${revision}\n${instanceId}`, 'utf8')
    .digest('hex')
}

export function selectVerified30(
  records: readonly VerifiedTaskRecord[],
  revision: string = VERIFIED_DATASET_REVISION,
): string[] {
  if (records.length < VERIFIED_30_COUNT) {
    throw new Error('Verified-30 selection requires at least 30 records')
  }
  const ids = records.map(row => row.instance_id)
  if (ids.some(id => typeof id !== 'string' || id.length === 0)) {
    throw new Error('Verified-30 selection received an invalid instance_id')
  }
  if (new Set(ids).size !== ids.length) {
    throw new Error('Verified-30 selection received duplicate instance_id values')
  }
  return ids
    .map(id => ({ id, hash: selectionHash(revision, id) }))
    .sort((left, right) => compareStrings(left.hash, right.hash) || compareStrings(left.id, right.id))
    .slice(0, VERIFIED_30_COUNT)
    .map(row => row.id)
}

export function hashInstanceIds(instanceIds: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify(instanceIds), 'utf8').digest('hex')
}

export function hashDatasetIds(records: readonly VerifiedTaskRecord[]): string {
  const ids = records.map(row => row.instance_id).sort(compareStrings)
  return createHash('sha256').update(JSON.stringify(ids), 'utf8').digest('hex')
}

export function assertCanonicalVerifiedDataset(
  records: readonly VerifiedTaskRecord[],
  expectedSha256: string = VERIFIED_DATASET_IDS_SHA256,
): void {
  if (hashDatasetIds(records) !== expectedSha256) {
    throw new Error('canonical Verified dataset mismatch: expected the pinned 500 instance IDs')
  }
}

export function assertOfficialManifest(manifest: SwebenchVerified30Manifest): void {
  if (manifest.instanceIdsSha256 !== VERIFIED_30_EXPECTED_SHA256) {
    throw new Error('official Verified-30 manifest mismatch: selection is not the pre-registered 30 IDs')
  }
}

export function createVerified30Manifest(
  records: readonly VerifiedTaskRecord[],
  revision: string = VERIFIED_DATASET_REVISION,
): SwebenchVerified30Manifest {
  const instanceIds = selectVerified30(records, revision)
  return {
    schema: 'dsh-atn.vaf.swebench-verified-30.v1',
    dataset: { id: VERIFIED_DATASET_ID, revision, split: 'test' },
    selection: {
      algorithm: 'sha256-ascending',
      prefix: VERIFIED_30_SELECTION_PREFIX,
      count: VERIFIED_30_COUNT,
      tieBreak: 'instance_id-ascending',
    },
    harnessCommit: SWEBENCH_HARNESS_COMMIT,
    taskRepoCommit: SWEBENCH_TASK_REPO_COMMIT,
    instanceIds,
    instanceIdsSha256: hashInstanceIds(instanceIds),
    hashEncoding: 'utf8-json-array',
  }
}

export function validateVerified30Manifest(value: unknown): SwebenchVerified30Manifest {
  if (!value || typeof value !== 'object') {
    throw new Error('Invalid Verified-30 manifest: expected object')
  }
  const manifest = value as Partial<SwebenchVerified30Manifest>
  if (manifest.schema !== 'dsh-atn.vaf.swebench-verified-30.v1') {
    throw new Error('Invalid Verified-30 manifest schema')
  }
  if (!manifest.dataset || manifest.dataset.id !== VERIFIED_DATASET_ID || manifest.dataset.split !== 'test') {
    throw new Error('Invalid Verified-30 manifest dataset')
  }
  if (manifest.dataset.revision !== VERIFIED_DATASET_REVISION) {
    throw new Error('Invalid Verified-30 manifest dataset revision')
  }
  if (!manifest.selection
    || manifest.selection.algorithm !== 'sha256-ascending'
    || manifest.selection.prefix !== VERIFIED_30_SELECTION_PREFIX
    || manifest.selection.count !== VERIFIED_30_COUNT
    || manifest.selection.tieBreak !== 'instance_id-ascending') {
    throw new Error('Invalid Verified-30 manifest selection algorithm')
  }
  if (manifest.harnessCommit !== SWEBENCH_HARNESS_COMMIT || manifest.taskRepoCommit !== SWEBENCH_TASK_REPO_COMMIT) {
    throw new Error('Invalid Verified-30 manifest harness/task repo commit')
  }
  if (!Array.isArray(manifest.instanceIds)
    || manifest.instanceIds.length !== VERIFIED_30_COUNT
    || manifest.instanceIds.some(id => typeof id !== 'string' || id.length === 0)
    || new Set(manifest.instanceIds).size !== VERIFIED_30_COUNT) {
    throw new Error('Invalid Verified-30 manifest instance ids')
  }
  for (let index = 1; index < manifest.instanceIds.length; index += 1) {
    const previous = manifest.instanceIds[index - 1]!
    const current = manifest.instanceIds[index]!
    const previousHash = selectionHash(manifest.dataset.revision, previous)
    const currentHash = selectionHash(manifest.dataset.revision, current)
    if (compareStrings(previousHash, currentHash) > 0
      || (previousHash === currentHash && compareStrings(previous, current) > 0)) {
      throw new Error('Invalid Verified-30 manifest selection order')
    }
  }
  if (manifest.hashEncoding !== 'utf8-json-array') {
    throw new Error('Invalid Verified-30 manifest hash encoding')
  }
  if (manifest.instanceIdsSha256 !== hashInstanceIds(manifest.instanceIds)) {
    throw new Error('Invalid Verified-30 manifest SHA-256')
  }
  return manifest as SwebenchVerified30Manifest
}
