import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createVerified30Manifest, hashDatasetIds, validateVerified30Manifest } from '../../../bench/vaf/swebench-manifest.ts'
import { assertManifestForPath, invalidateGoldSmokeGate, loadBudget, parseCliArgs, runCli, validateGoldSmokeGateFile, validatePredictions, writeJsonNoReplace, writePredictionsFile } from '../../../experiments/vaf/swebench.ts'
import { defaultHarnessRuntime, harnessRuntimeIdentity } from '../../../bench/vaf/swebench-harness.ts'

function records(count: number): { instance_id: string }[] {
  return Array.from({ length: count }, (_, index) => ({ instance_id: `repo__project-${index + 1}` }))
}

async function officialManifest() {
  return validateVerified30Manifest(JSON.parse(await readFile('bench/vaf/swebench-verified-30.json', 'utf8')))
}

async function scratch(t: test.TestContext): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'vaf-swebench-cli-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

test('canonical manifest path always enforces the official selection', () => {
  const synthetic = createVerified30Manifest(records(80))
  assert.throws(() => assertManifestForPath('bench/vaf/swebench-verified-30.json', synthetic, true), /official/)
  assert.doesNotThrow(() => assertManifestForPath(join(tmpdir(), 'synthetic.json'), synthetic, true))
})

test('CLI parser requires exactly one mode and caps budget at $30', () => {
  assert.throws(() => parseCliArgs([], {}), /exactly one/)
  assert.throws(() => parseCliArgs(['--freeze', '--gold-smoke'], {}), /exactly one/)
  assert.throws(() => parseCliArgs(['--execute', '--budget-usd', '30.01'], {}), /budget/)
  const executed = parseCliArgs(['--execute', '--tasks', '30', '--budget-usd', '30'], {})
  assert.equal(executed.tasks, 30)
  assert.throws(() => parseCliArgs(['--execute', '--tasks', '29'], {}), /tasks/)
  const parsed = parseCliArgs(['--freeze', '--dataset', 'data.json', '--manifest', 'manifest.json'], {})
  assert.equal(parsed.mode, 'freeze')
  assert.equal(parsed.datasetPath, 'data.json')
  assert.equal(parsed.manifestPath, 'manifest.json')
})

test('freeze writes a valid deterministic manifest and refuses to replace a frozen selection', async t => {
  const directory = await scratch(t)
  const datasetPath = join(directory, 'dataset.json')
  const manifestPath = join(directory, 'manifest.json')
  await writeFile(datasetPath, JSON.stringify(records(80)), 'utf8')
  await runCli(['--freeze', '--dataset', datasetPath, '--manifest', manifestPath], {}, { canonicalDatasetSha256: hashDatasetIds(records(80)), taskRepoValidator: () => {} })
  const manifest = validateVerified30Manifest(JSON.parse(await readFile(manifestPath, 'utf8')))
  assert.equal(manifest.instanceIds.length, 30)
  await runCli(['--freeze', '--dataset', datasetPath, '--manifest', manifestPath], {}, { canonicalDatasetSha256: hashDatasetIds(records(80)), taskRepoValidator: () => {} })
  await writeFile(datasetPath, JSON.stringify(records(200)), 'utf8')
  await assert.rejects(runCli(['--freeze', '--dataset', datasetPath, '--manifest', manifestPath], {}, { canonicalDatasetSha256: hashDatasetIds(records(200)), taskRepoValidator: () => {} }), /frozen manifest mismatch/)
})

test('freeze validates an existing manifest offline when no dataset snapshot is supplied', async t => {
  const directory = await scratch(t)
  const manifestPath = join(directory, 'manifest.json')
  await writeFile(manifestPath, JSON.stringify(createVerified30Manifest(records(80))), 'utf8')
  await runCli(['--freeze', '--manifest', manifestPath], {}, { taskRepoValidator: () => {} })
  const manifest = validateVerified30Manifest(JSON.parse(await readFile(manifestPath, 'utf8')))
  assert.equal(manifest.instanceIds.length, 30)
})

test('manifest first write uses no-replace semantics', async t => {
  const directory = await scratch(t)
  const path = join(directory, 'manifest.json')
  await writeJsonNoReplace(path, { value: 1 })
  await assert.rejects(writeJsonNoReplace(path, { value: 2 }), /EEXIST/)
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { value: 1 })
})

test('gold smoke is blocked without explicit root authorization before any subprocess', async () => {
  await assert.rejects(runCli(['--gold-smoke'], {}), /gold-smoke-not-authorized/)
})

test('gold smoke permits an explicit Windows fallback with the resource shim', () => {
  const options = parseCliArgs(['--gold-smoke', '--harness-mode', 'windows'], { VAF_ALLOW_GOLD_SMOKE: '1' })
  assert.equal(options.runtime.mode, 'windows')
})

test('execute requires a passing gold smoke gate', async t => {
  const directory = await scratch(t)
  const manifestPath = join(directory, 'manifest.json')
  await writeFile(manifestPath, JSON.stringify(await officialManifest()), 'utf8')
  await assert.rejects(runCli(['--execute', '--manifest', manifestPath, '--predictions', join(directory, 'preds.jsonl'), '--output-root', directory], {}, { environmentPreparer: async () => {} }), /gold-smoke-required/)
})

test('execute rejects a gold smoke gate bound to different harness commits', async t => {
  const directory = await scratch(t)
  const manifestPath = join(directory, 'manifest.json')
  const manifest = await officialManifest()
  await writeFile(manifestPath, JSON.stringify(manifest), 'utf8')
  await writeFile(join(directory, 'gold-smoke.json'), JSON.stringify({
    passed: true,
    runId: 'old-run',
    manifestSha256: manifest.instanceIdsSha256,
    harnessCommit: 'other',
    taskRepoCommit: manifest.taskRepoCommit,
    runtimeMode: 'wsl',
  }), 'utf8')
  await assert.rejects(runCli(['--execute', '--manifest', manifestPath, '--predictions', join(directory, 'preds.jsonl'), '--output-root', directory], {}, { environmentPreparer: async () => {} }), /gold-smoke-required/)
})

test('sanitized predictions are written to a fresh JSONL file with only harness fields', async t => {
  const directory = await scratch(t)
  const ids = createVerified30Manifest(records(80)).instanceIds
  const rows = ids.map(instance_id => ({ instance_id, model_name_or_path: 'model', model_patch: 'diff', metadata: { patch: 'nested-gold' } }))
  const validated = validatePredictions(rows.map(row => JSON.stringify(row)).join('\n'), ids)
  const output = join(directory, 'predictions.jsonl')
  await writePredictionsFile(output, validated)
  const written = (await readFile(output, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line) as Record<string, unknown>)
  assert.equal(written.length, 30)
  assert.deepEqual(Object.keys(written[0]!).sort(), ['instance_id', 'model_name_or_path', 'model_patch'])
  await assert.rejects(writePredictionsFile(output, validated), /EEXIST/)
})

test('gold gate validation reads and authenticates the actual per-run results file', async t => {
  const directory = await scratch(t)
  const manifest = await officialManifest()
  const runtime = { ...defaultHarnessRuntime({}), hostHarnessCwd: directory }
  const resultsPath = join(directory, 'logs', 'evaluation', 'run-1', 'results.json')
  await mkdir(join(directory, 'logs', 'evaluation', 'run-1'), { recursive: true })
  const results = {
    total_instances: 1,
    submitted_instances: 1,
    completed_instances: 1,
    resolved_instances: 1,
    unresolved_instances: 0,
    infra_failure_instances: 0,
    ambiguous_failure_instances: 0,
    empty_patch_instances: 0,
    error_instances: 0,
    submitted_ids: ['sympy__sympy-20590'],
    resolved_ids: ['sympy__sympy-20590'],
    unresolved_ids: [],
    error_ids: [],
    incomplete_ids: [],
  }
  const resultsText = JSON.stringify(results)
  await writeFile(resultsPath, resultsText, 'utf8')
  const gatePath = join(directory, 'gold-smoke.json')
  await writeFile(gatePath, JSON.stringify({
    passed: true,
    runId: 'run-1',
    manifestSha256: manifest.instanceIdsSha256,
    harnessCommit: manifest.harnessCommit,
    taskRepoCommit: manifest.taskRepoCommit,
    runtimeMode: 'wsl',
    runtimeIdentity: harnessRuntimeIdentity(runtime),
    resultsPath,
    resultsSha256: createHash('sha256').update(resultsText).digest('hex'),
  }), 'utf8')
  await validateGoldSmokeGateFile(gatePath, manifest, runtime)
  await assert.rejects(validateGoldSmokeGateFile(gatePath, manifest, { ...runtime, python: '/other/python' }), /runtime/)
  await writeFile(resultsPath, JSON.stringify({ ...results, resolved_instances: 0 }), 'utf8')
  await assert.rejects(validateGoldSmokeGateFile(gatePath, manifest, runtime), /results/)
  await invalidateGoldSmokeGate(gatePath)
  await assert.rejects(validateGoldSmokeGateFile(gatePath, manifest, runtime), /ENOENT/)
})

test('budget state path errors fail closed instead of becoming an empty budget', async () => {
  await assert.rejects(loadBudget('\0'), /budget|path|invalid/i)
})

test('prediction validation enforces the frozen id set and rejects answer-field leakage', () => {
  const ids = createVerified30Manifest(records(80)).instanceIds
  const rows = ids.map(instance_id => ({ instance_id, model_name_or_path: 'model', model_patch: 'diff --git a/a b/a' }))
  assert.equal(validatePredictions(rows.map(row => JSON.stringify(row)).join('\n'), ids).length, 30)
  assert.throws(() => validatePredictions(rows.slice(0, 29).map(row => JSON.stringify(row)).join('\n'), ids), /exactly 30/)
  const leaked = { ...rows[0], patch: 'gold' }
  assert.throws(() => validatePredictions([JSON.stringify(leaked), ...rows.slice(1).map(row => JSON.stringify(row))].join('\n'), ids), /answer fields/)
  const wrong = [...rows.slice(1), { instance_id: 'other__repo-1', model_name_or_path: 'model', model_patch: '' }]
  assert.throws(() => validatePredictions(wrong.map(row => JSON.stringify(row)).join('\n'), ids), /instance id/)
})
