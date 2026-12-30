import { createHash } from 'node:crypto'
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  VERIFIED_30_MANIFEST_PATH,
  VERIFIED_DATASET_REVISION,
  assertCanonicalVerifiedDataset,
  assertOfficialManifest,
  createVerified30Manifest,
  validateVerified30Manifest,
  type VerifiedTaskRecord,
  type SwebenchVerified30Manifest,
} from '../../bench/vaf/swebench-manifest.ts'
import {
  HARD_BUDGET_USD,
  emptyBudget,
  evaluateBudget,
  type BudgetSnapshot,
} from '../../bench/vaf/swebench-budget.ts'
import {
  assertTaskRepoLineEndings,
  harnessRuntimeIdentity,
  buildPythonInvocation,
  ensureWindowsLfPatch,
  prepareNormalizedDataset,
  normalizeTaskRepoTextFiles,
  reserveRunId,
  defaultHarnessRuntime,
  runDatasetCheck,
  runGoldSmoke,
  runHarnessEval,
  runProcess,
  toWslPath,
  verifyRuntimeCommits,
  withHarnessCleanup,
  type HarnessRuntime,
  type HarnessRuntimeIdentity,
  type SwebenchHarnessResults,
} from '../../bench/vaf/swebench-harness.ts'

export type SwebenchMode = 'freeze' | 'gold-smoke' | 'execute'

export interface CliOptions {
  mode: SwebenchMode
  datasetPath?: string
  manifestPath: string
  outputRoot: string
  runId: string
  workers: number
  tasks: number
  timeoutMs?: number
  predictionsPath?: string
  budgetStatePath: string
  budgetUsd: number
  runtime: HarnessRuntime
}

export interface FreezeDependencies {
  canonicalDatasetSha256?: string
  taskRepoValidator?: () => void | Promise<void>
  environmentPreparer?: (options: CliOptions, signal?: AbortSignal) => Promise<void>
}

export interface PredictionRow {
  instance_id: string
  model_name_or_path: string
  model_patch: string
}

export interface GoldSmokeGate {
  passed: boolean
  runId: string
  manifestSha256: string
  harnessCommit: string
  taskRepoCommit: string
  runtimeMode: HarnessRuntime['mode']
  runtimeIdentity: HarnessRuntimeIdentity
  resultsPath: string
  resultsSha256: string
}

const DEFAULT_TIMEOUT_MS = 6 * 60 * 60 * 1000

const VALUE_OPTIONS = new Set([
  '--dataset', '--manifest', '--output-root', '--run-id', '--workers', '--tasks', '--timeout-ms', '--predictions',
  '--budget-state', '--budget-usd', '--harness-mode', '--wsl-distro', '--python',
  '--harness-cwd', '--task-repo', '--host-harness-cwd', '--host-task-repo',
])

function requiredValue(argv: readonly string[], index: number, option: string): { value: string; next: number } {
  const value = argv[index + 1]
  if (!value || value.startsWith('--')) throw new Error(`${option} requires a value`)
  return { value, next: index + 2 }
}

export function parseCliArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): CliOptions {
  const modes = argv.filter(arg => arg === '--freeze' || arg === '--gold-smoke' || arg === '--execute')
  if (modes.length !== 1) throw new Error('expected exactly one of --freeze, --gold-smoke, --execute')
  const mode = modes[0]!.slice(2) as SwebenchMode
  const values = new Map<string, string>()
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!
    if (arg === '--freeze' || arg === '--gold-smoke' || arg === '--execute') continue
    if (!VALUE_OPTIONS.has(arg)) throw new Error(`unknown option: ${arg}`)
    const parsed = requiredValue(argv, index, arg)
    values.set(arg, parsed.value)
    index = parsed.next - 1
  }
  const outputRoot = values.get('--output-root') ?? '.artifacts/vaf/benchmarks'
  const budgetUsd = Number(values.get('--budget-usd') ?? HARD_BUDGET_USD)
  if (!Number.isFinite(budgetUsd) || budgetUsd <= 0 || budgetUsd > HARD_BUDGET_USD) {
    throw new Error('budget must be greater than zero and no more than $30')
  }
  const workers = Number(values.get('--workers') ?? '1')
  if (!Number.isInteger(workers) || workers < 1) throw new Error('workers must be a positive integer')
  const tasks = Number(values.get('--tasks') ?? '30')
  if (tasks !== 30) throw new Error('tasks must be exactly 30 for the frozen Verified-30 subset')
  const timeoutMs = Number(values.get('--timeout-ms') ?? DEFAULT_TIMEOUT_MS)
  if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 1)) throw new Error('timeout-ms must be a positive integer')
  const base = defaultHarnessRuntime({
    ...env,
    ...(values.has('--harness-mode') ? { SWEBENCH_HARNESS_MODE: values.get('--harness-mode') } : {}),
    ...(values.has('--wsl-distro') ? { SWEBENCH_WSL_DISTRO: values.get('--wsl-distro') } : {}),
  })
  const runtime: HarnessRuntime = {
    ...base,
    python: values.get('--python') ?? base.python,
    harnessCwd: values.get('--harness-cwd') ?? base.harnessCwd,
    taskRepo: values.get('--task-repo') ?? base.taskRepo,
    hostHarnessCwd: values.get('--host-harness-cwd') ?? (values.has('--harness-cwd') && base.mode === 'windows' ? values.get('--harness-cwd')! : base.hostHarnessCwd),
    hostTaskRepo: values.get('--host-task-repo') ?? (values.has('--task-repo') && base.mode === 'windows' ? values.get('--task-repo')! : base.hostTaskRepo),
  }
  return {
    mode,
    datasetPath: values.get('--dataset'),
    manifestPath: values.get('--manifest') ?? VERIFIED_30_MANIFEST_PATH,
    outputRoot,
    runId: values.get('--run-id') ?? `vaf-swebench-${mode}-${Date.now()}`,
    workers,
    tasks,
    timeoutMs,
    predictionsPath: values.get('--predictions'),
    budgetStatePath: values.get('--budget-state') ?? resolve(outputRoot, 'budget.json'),
    budgetUsd,
    runtime,
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

export async function writeJsonNoReplace(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
}

async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await rename(temporary, path)
}

export function assertManifestForPath(path: string, manifest: SwebenchVerified30Manifest, allowSynthetic = false): void {
  if (!allowSynthetic || resolve(path) === resolve(VERIFIED_30_MANIFEST_PATH)) assertOfficialManifest(manifest)
}

async function loadManifest(path: string, allowSynthetic = false): Promise<SwebenchVerified30Manifest> {
  const manifest = validateVerified30Manifest(JSON.parse(await readFile(path, 'utf8')))
  assertManifestForPath(path, manifest, allowSynthetic)
  return manifest
}

async function loadDatasetRecords(path: string): Promise<VerifiedTaskRecord[]> {
  const text = (await readFile(path, 'utf8')).trim()
  if (!text) throw new Error('dataset snapshot is empty')
  const parsed: unknown = text.startsWith('[') ? JSON.parse(text) : text.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
  if (!Array.isArray(parsed)) throw new Error('dataset snapshot must be a JSON array or JSONL')
  return parsed.map(row => {
    if (!row || typeof row !== 'object' || typeof (row as { instance_id?: unknown }).instance_id !== 'string') {
      throw new Error('dataset snapshot contains an invalid row')
    }
    return { instance_id: (row as { instance_id: string }).instance_id }
  })
}

async function loadRemoteRecords(runtime: HarnessRuntime, timeoutMs?: number, signal?: AbortSignal): Promise<VerifiedTaskRecord[]> {
  const hostHelper = resolve('scripts/vaf/load_verified_dataset.py')
  const helper = runtime.mode === 'wsl' ? toWslPath(hostHelper) : hostHelper
  const result = await runProcess(buildPythonInvocation(runtime, ['--revision', VERIFIED_DATASET_REVISION], runtime.harnessCwd, helper, timeoutMs), { timeoutMs, signal })
  if (result.exitCode !== 0) {
    throw new Error(`verified-dataset-load-failed: ${result.stderr || result.stdout || `exit ${result.exitCode}`}`)
  }
  const parsed = JSON.parse(result.stdout) as unknown
  if (!Array.isArray(parsed)) throw new Error('verified dataset loader returned a non-array')
  return parsed.map(row => {
    if (!row || typeof row !== 'object' || typeof (row as { instance_id?: unknown }).instance_id !== 'string') {
      throw new Error('verified dataset loader returned an invalid row')
    }
    return { instance_id: (row as { instance_id: string }).instance_id }
  })
}

export function validatePredictions(text: string, expectedIds: readonly string[]): PredictionRow[] {
  const lines = text.split(/\r?\n/).filter(line => line.trim().length > 0)
  if (lines.length !== expectedIds.length || expectedIds.length !== 30) {
    throw new Error(`predictions must contain exactly 30 rows, received ${lines.length}`)
  }
  const expected = new Set(expectedIds)
  const seen = new Set<string>()
  const rows = lines.map(line => {
    const row = JSON.parse(line) as Record<string, unknown>
    for (const field of ['patch', 'test_patch', 'FAIL_TO_PASS', 'PASS_TO_PASS']) {
      if (field in row) throw new Error('predictions must not contain gold answer fields')
    }
    if (typeof row.instance_id !== 'string' || typeof row.model_name_or_path !== 'string' || typeof row.model_patch !== 'string') {
      throw new Error('prediction row requires instance_id, model_name_or_path and model_patch strings')
    }
    if (!expected.has(row.instance_id)) throw new Error(`prediction instance id is not frozen: ${row.instance_id}`)
    if (seen.has(row.instance_id)) throw new Error(`duplicate prediction instance id: ${row.instance_id}`)
    seen.add(row.instance_id)
    return { instance_id: row.instance_id, model_name_or_path: row.model_name_or_path, model_patch: row.model_patch }
  })
  if (seen.size !== expected.size) throw new Error('prediction instance id set does not match the frozen manifest')
  return rows
}

async function sha256File(path: string): Promise<string> {
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

export async function invalidateGoldSmokeGate(path: string): Promise<void> {
  await rm(path, { force: true })
}

export async function validateGoldSmokeGateFile(
  path: string,
  manifest: SwebenchVerified30Manifest,
  runtime: HarnessRuntime,
): Promise<{ gate: GoldSmokeGate; results: SwebenchHarnessResults }> {
  const gate = JSON.parse(await readFile(path, 'utf8')) as GoldSmokeGate
  if (gate.passed !== true
    || gate.manifestSha256 !== manifest.instanceIdsSha256
    || gate.harnessCommit !== manifest.harnessCommit
    || gate.taskRepoCommit !== manifest.taskRepoCommit
    || gate.runtimeMode !== runtime.mode
    || JSON.stringify(gate.runtimeIdentity) !== JSON.stringify(harnessRuntimeIdentity(runtime))) {
    throw new Error('gold-smoke-required: no passing gold smoke for this manifest and runtime')
  }
  const expectedResultsPath = join(runtime.hostHarnessCwd, 'logs', 'evaluation', gate.runId, 'results.json')
  if (resolve(gate.resultsPath) !== resolve(expectedResultsPath)) {
    throw new Error('gold-smoke-results: results path is not bound to this runtime and run id')
  }
  const resultsText = await readFile(gate.resultsPath, 'utf8')
  if (createHash('sha256').update(resultsText).digest('hex') !== gate.resultsSha256) {
    throw new Error('gold-smoke-results: results file hash does not match the gold smoke gate')
  }
  const results = JSON.parse(resultsText) as SwebenchHarnessResults
  if (results.total_instances !== 1
    || results.submitted_instances !== 1
    || results.resolved_instances !== 1
    || results.error_instances !== 0
    || results.submitted_ids?.length !== 1
    || results.submitted_ids[0] !== 'sympy__sympy-20590'
    || results.resolved_ids?.length !== 1
    || results.resolved_ids[0] !== 'sympy__sympy-20590') {
    throw new Error('gold-smoke-results: official gold sample was not FULL resolved')
  }
  return { gate, results }
}

export async function writePredictionsFile(path: string, rows: readonly PredictionRow[]): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const content = rows.map(row => JSON.stringify({
    instance_id: row.instance_id,
    model_name_or_path: row.model_name_or_path,
    model_patch: row.model_patch,
  })).join('\n') + '\n'
  await writeFile(path, content, { encoding: 'utf8', flag: 'wx' })
}

export async function loadBudget(path: string): Promise<BudgetSnapshot> {
  if (!(await exists(path))) return emptyBudget()
  const value = JSON.parse(await readFile(path, 'utf8')) as Partial<BudgetSnapshot>
  if (typeof value.reservedUsd !== 'number' || typeof value.settledUsd !== 'number'
    || typeof value.unknownUsd !== 'number' || typeof value.closed !== 'boolean') {
    throw new Error('budget state is invalid')
  }
  return { reservedUsd: value.reservedUsd, settledUsd: value.settledUsd, unknownUsd: value.unknownUsd, closed: value.closed }
}

async function prepareTaskRepo(options: CliOptions, validator?: () => void | Promise<void>, signal?: AbortSignal): Promise<void> {
  if (validator) return validator()
  const datasetReport = await prepareNormalizedDataset(options.runtime, { timeoutMs: options.timeoutMs, signal })
  await writeJsonAtomic(resolve(options.outputRoot, 'dataset-normalization.json'), datasetReport)
  if (options.runtime.mode === 'windows') {
    const identity = harnessRuntimeIdentity(options.runtime)
    if (!(await exists(identity.shimDirectory))) throw new Error('windows-runtime-required: resource shim directory is missing')
    const patchReport = await ensureWindowsLfPatch(options.runtime, { timeoutMs: options.timeoutMs, signal })
    await writeJsonAtomic(resolve(options.outputRoot, 'windows-lf-patch.json'), patchReport)
  }
  const report = normalizeTaskRepoTextFiles(options.runtime.hostTaskRepo)
  assertTaskRepoLineEndings(options.runtime.hostTaskRepo)
  await writeJsonAtomic(resolve(options.outputRoot, 'task-repo-normalization.json'), report)
  console.log(JSON.stringify({ mode: 'normalize-task-repo', scannedFiles: report.scannedFiles, normalizedFiles: report.normalizedFiles }))
}

async function freeze(options: CliOptions, dependencies: FreezeDependencies, signal?: AbortSignal): Promise<void> {
  if (!options.datasetPath && await exists(options.manifestPath)) {
    const existing = await loadManifest(options.manifestPath, true)
    console.log(JSON.stringify({ mode: 'freeze', manifestPath: options.manifestPath, instanceIdsSha256: existing.instanceIdsSha256, count: existing.instanceIds.length, offline: true }))
    return
  }
  await prepareTaskRepo(options, dependencies.taskRepoValidator, signal)
  const records = options.datasetPath ? await loadDatasetRecords(options.datasetPath) : await loadRemoteRecords(options.runtime, options.timeoutMs, signal)
  assertCanonicalVerifiedDataset(records, dependencies.canonicalDatasetSha256)
  const manifest = validateVerified30Manifest(createVerified30Manifest(records))
  if (resolve(options.manifestPath) === resolve(VERIFIED_30_MANIFEST_PATH)) assertOfficialManifest(manifest)
  try {
    await writeJsonNoReplace(options.manifestPath, manifest)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    const existing = await loadManifest(options.manifestPath, true)
    if (JSON.stringify(existing) !== JSON.stringify(manifest)) {
      throw new Error('frozen manifest mismatch: refusing to replace the pre-registered Verified-30 selection')
    }
  }
  console.log(JSON.stringify({ mode: 'freeze', manifestPath: options.manifestPath, instanceIdsSha256: manifest.instanceIdsSha256, count: manifest.instanceIds.length }))
}

async function goldSmoke(options: CliOptions, env: NodeJS.ProcessEnv, signal?: AbortSignal, dependencies: FreezeDependencies = {}): Promise<void> {
  if (env.VAF_ALLOW_GOLD_SMOKE !== '1') throw new Error('gold-smoke-not-authorized: set VAF_ALLOW_GOLD_SMOKE=1 only after root approval')
  const manifest = await loadManifest(options.manifestPath)
  await invalidateGoldSmokeGate(resolve(options.outputRoot, 'gold-smoke.json'))
  await (dependencies.environmentPreparer ?? ((opts, sig) => prepareTaskRepo(opts, undefined, sig)))(options, signal)
  await verifyRuntimeCommits(options.runtime, manifest)
  reserveRunId(options.runtime, options.runId)
  await mkdir(resolve(options.outputRoot, options.runId), { recursive: true })
  await runDatasetCheck(options.runtime, { timeoutMs: options.timeoutMs, signal })
  const { results, resultsPath } = await withHarnessCleanup(
    options.runtime,
    options.runId,
    () => runGoldSmoke(options.runtime, options.runId, { timeoutMs: options.timeoutMs, signal }),
    { timeoutMs: options.timeoutMs },
  )
  const passed = results.total_instances === 1 && results.resolved_instances === 1 && results.error_instances === 0
  const gate: GoldSmokeGate = {
    passed,
    runId: options.runId,
    manifestSha256: manifest.instanceIdsSha256,
    harnessCommit: manifest.harnessCommit,
    taskRepoCommit: manifest.taskRepoCommit,
    runtimeMode: options.runtime.mode,
    runtimeIdentity: harnessRuntimeIdentity(options.runtime),
    resultsPath,
    resultsSha256: await sha256File(resultsPath),
  }
  await writeJsonAtomic(resolve(options.outputRoot, options.runId, 'gold-smoke.json'), { gate, results })
  await writeJsonAtomic(resolve(options.outputRoot, 'gold-smoke.json'), gate)
  if (!passed) throw new Error('gold-smoke-failed: official gold sample was not FULL resolved')
  console.log(JSON.stringify({ mode: 'gold-smoke', ...gate }))
}

async function execute(options: CliOptions, signal?: AbortSignal, dependencies: FreezeDependencies = {}): Promise<void> {
  const manifest = await loadManifest(options.manifestPath)
  const gatePath = resolve(options.outputRoot, 'gold-smoke.json')
  if (!(await exists(gatePath))) throw new Error('gold-smoke-required: run --gold-smoke before --execute')
  await (dependencies.environmentPreparer ?? ((opts, sig) => prepareTaskRepo(opts, undefined, sig)))(options, signal)
  await validateGoldSmokeGateFile(gatePath, manifest, options.runtime)
  await verifyRuntimeCommits(options.runtime, manifest)
  const budget = await loadBudget(options.budgetStatePath)
  const decision = evaluateBudget(budget, options.budgetUsd)
  if (!decision.allowed) throw new Error(decision.reason === 'budget-invalid' ? 'budget-invalid' : 'budget-hard-stop')
  if (!options.predictionsPath) throw new Error('--execute requires --predictions')
  reserveRunId(options.runtime, options.runId)
  const predictionsText = await readFile(options.predictionsPath, 'utf8')
  const predictions = validatePredictions(predictionsText, manifest.instanceIds)
  const hostPredictionsPath = resolve(options.outputRoot, options.runId, 'predictions.jsonl')
  await writePredictionsFile(hostPredictionsPath, predictions)
  const predictionsPath = options.runtime.mode === 'wsl' ? toWslPath(hostPredictionsPath) : hostPredictionsPath
  const { results, resultsPath } = await withHarnessCleanup(
    options.runtime,
    options.runId,
    () => runHarnessEval({
      runtime: options.runtime,
      predictionsPath,
      runId: options.runId,
      instanceIds: manifest.instanceIds,
      workers: options.workers,
      timeoutMs: options.timeoutMs,
      signal,
    }),
    { timeoutMs: options.timeoutMs },
  )
  const report = {
    mode: 'execute',
    runId: options.runId,
    manifestPath: options.manifestPath,
    manifestSha256: manifest.instanceIdsSha256,
    predictionsPath,
    predictionCount: predictions.length,
    resultsPath,
    results,
    budget,
    budgetDecision: decision,
  }
  await writeJsonAtomic(resolve(options.outputRoot, options.runId, 'execute.json'), report)
  console.log(JSON.stringify(report))
}

export async function runCli(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  dependencies: FreezeDependencies = {},
  signal?: AbortSignal,
): Promise<void> {
  const options = parseCliArgs(argv, env)
  if (options.mode === 'freeze') return freeze(options, dependencies, signal)
  if (options.mode === 'gold-smoke') return goldSmoke(options, env, signal, dependencies)
  return execute(options, signal, dependencies)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const controller = new AbortController()
  const onSignal = (): void => controller.abort()
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)
  runCli(process.argv.slice(2), process.env, {}, controller.signal).catch(error => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 2
  }).finally(() => {
    process.removeListener('SIGINT', onSignal)
    process.removeListener('SIGTERM', onSignal)
  })
}
