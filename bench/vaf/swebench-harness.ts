import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { delimiter, join, resolve } from 'node:path'

export const DEFAULT_WSL_DISTRO = 'Ubuntu'
export const DEFAULT_WSL_PYTHON = '$HOME/dsh-atn-vaf/venv312/bin/python'
export const DEFAULT_WSL_HARNESS_CWD = '/mnt/e/dsh-ATN/.artifacts/vaf/swebench/SWE-bench'
export const DEFAULT_WSL_TASK_REPO = '/mnt/e/dsh-ATN/.artifacts/vaf/swebench/swe-bench-tasks'
export const DEFAULT_HOST_HARNESS_CWD = 'E:\\dsh-ATN\\.artifacts\\vaf\\swebench\\SWE-bench'
export const DEFAULT_HOST_TASK_REPO = 'E:\\dsh-ATN\\.artifacts\\vaf\\swebench\\swe-bench-tasks'
export const DEFAULT_WINDOWS_SHIMS = 'E:\\dsh-ATN\\.artifacts\\vaf\\swebench\\windows-shims'
export const DEFAULT_HOST_DATASET_PATH = 'E:\\dsh-ATN\\.artifacts\\vaf\\swebench\\verified-normalized.parquet'
export const DEFAULT_WSL_DATASET_PATH = '/mnt/e/dsh-ATN/.artifacts/vaf/swebench/verified-normalized.parquet'
export const PYTHON_HARNESS_ENTRY = 'from swebench.cli.cli import main; main()'

export interface HarnessRuntime {
  mode: 'wsl' | 'windows'
  wslDistro: string
  python: string
  harnessCwd: string
  taskRepo: string
  hostHarnessCwd: string
  hostTaskRepo: string
  datasetPath: string
  hostDatasetPath: string
}

export interface HarnessRuntimeIdentity {
  mode: HarnessRuntime['mode']
  wslDistro: string
  python: string
  harnessCwd: string
  taskRepo: string
  hostHarnessCwd: string
  hostTaskRepo: string
  datasetPath: string
  hostDatasetPath: string
  datasetSha256: string | null
  shimDirectory: string
}

function datasetSha256(path: string): string | null {
  if (!existsSync(path)) return null
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

export function harnessRuntimeIdentity(runtime: HarnessRuntime, env: NodeJS.ProcessEnv = process.env): HarnessRuntimeIdentity {
  return {
    mode: runtime.mode,
    wslDistro: runtime.wslDistro,
    python: runtime.python,
    harnessCwd: runtime.harnessCwd,
    taskRepo: runtime.taskRepo,
    hostHarnessCwd: runtime.hostHarnessCwd,
    hostTaskRepo: runtime.hostTaskRepo,
    datasetPath: runtime.datasetPath,
    hostDatasetPath: runtime.hostDatasetPath,
    datasetSha256: datasetSha256(runtime.hostDatasetPath),
    shimDirectory: env.SWEBENCH_WINDOWS_PYTHONPATH ?? DEFAULT_WINDOWS_SHIMS,
  }
}

export interface ProcessInvocation {
  command: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
}

export interface ProcessResult {
  exitCode: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
  timedOut: boolean
}

export interface ProcessRunOptions {
  timeoutMs?: number
  timeoutGraceMs?: number
  signal?: AbortSignal
}

export interface HarnessEvalConfig {
  runtime: HarnessRuntime
  predictionsPath: string
  runId: string
  instanceIds: readonly string[]
  workers: number
  timeoutMs?: number
  signal?: AbortSignal
}

export interface SwebenchHarnessResults {
  total_instances: number
  submitted_instances: number
  completed_instances: number
  resolved_instances: number
  unresolved_instances: number
  infra_failure_instances: number
  ambiguous_failure_instances: number
  empty_patch_instances: number
  error_instances: number
  submitted_ids: string[]
  resolved_ids: string[]
  unresolved_ids: string[]
  error_ids: string[]
  incomplete_ids: string[]
}

export function defaultHarnessRuntime(env: NodeJS.ProcessEnv = process.env): HarnessRuntime {
  const windows = env.SWEBENCH_HARNESS_MODE === 'windows'
  if (windows) {
    const harnessCwd = env.SWEBENCH_WINDOWS_HARNESS_CWD ?? DEFAULT_HOST_HARNESS_CWD
    const taskRepo = env.SWEBENCH_WINDOWS_TASK_REPO ?? DEFAULT_HOST_TASK_REPO
    return {
      mode: 'windows',
      wslDistro: env.SWEBENCH_WSL_DISTRO ?? DEFAULT_WSL_DISTRO,
      python: env.SWEBENCH_WINDOWS_PYTHON ?? 'E:\\dsh-ATN\\.artifacts\\vaf\\swebench\\.venv\\Scripts\\python.exe',
      harnessCwd,
      taskRepo,
      hostHarnessCwd: harnessCwd,
      hostTaskRepo: taskRepo,
      datasetPath: env.SWEBENCH_WINDOWS_DATASET_PATH ?? DEFAULT_HOST_DATASET_PATH,
      hostDatasetPath: env.SWEBENCH_WINDOWS_DATASET_PATH ?? DEFAULT_HOST_DATASET_PATH,
    }
  }
  return {
    mode: 'wsl',
    wslDistro: env.SWEBENCH_WSL_DISTRO ?? DEFAULT_WSL_DISTRO,
    python: env.SWEBENCH_WSL_PYTHON ?? DEFAULT_WSL_PYTHON,
    harnessCwd: env.SWEBENCH_HARNESS_CWD ?? DEFAULT_WSL_HARNESS_CWD,
    taskRepo: env.SWEBENCH_TASK_REPO ?? DEFAULT_WSL_TASK_REPO,
    hostHarnessCwd: env.SWEBENCH_HOST_HARNESS_CWD ?? DEFAULT_HOST_HARNESS_CWD,
    hostTaskRepo: env.SWEBENCH_HOST_TASK_REPO ?? DEFAULT_HOST_TASK_REPO,
    datasetPath: env.SWEBENCH_WSL_DATASET_PATH ?? DEFAULT_WSL_DATASET_PATH,
    hostDatasetPath: env.SWEBENCH_HOST_DATASET_PATH ?? DEFAULT_HOST_DATASET_PATH,
  }
}

export async function verifyRuntimeCommits(
  runtime: HarnessRuntime,
  expected: { harnessCommit: string; taskRepoCommit: string },
  runner: (invocation: ProcessInvocation) => Promise<ProcessResult> = runProcess,
): Promise<void> {
  const readHead = async (path: string): Promise<string> => {
    const result = await runner({ command: 'git', args: ['-C', path, 'rev-parse', 'HEAD'], cwd: process.cwd(), env: process.env })
    const head = result.stdout.trim()
    if (result.exitCode !== 0 || !/^[0-9a-f]{40}$/i.test(head)) {
      throw new Error(`swebench-runtime-commit: unable to read git HEAD at ${path}`)
    }
    return head
  }
  const expectedHarnessPath = runtime.mode === 'wsl' ? toWslPath(runtime.hostHarnessCwd) : runtime.hostHarnessCwd
  const expectedTaskRepoPath = runtime.mode === 'wsl' ? toWslPath(runtime.hostTaskRepo) : runtime.hostTaskRepo
  const expectedDatasetPath = runtime.mode === 'wsl' ? toWslPath(runtime.hostDatasetPath) : runtime.hostDatasetPath
  if (runtime.harnessCwd !== expectedHarnessPath || runtime.taskRepo !== expectedTaskRepoPath || runtime.datasetPath !== expectedDatasetPath) {
    throw new Error('swebench-runtime-commit: verified host paths do not match execution paths')
  }
  const assertClean = async (path: string, allowEolOnly = false, allowWindowsLfPatch = false): Promise<void> => {
    const result = await runner({ command: 'git', args: ['-C', path, 'status', '--porcelain'], cwd: process.cwd(), env: process.env })
    if (result.exitCode !== 0) throw new Error(`swebench-runtime-commit: unreadable worktree at ${path}`)
    const statusLines = result.stdout.replace(/\r\n/g, '\n').split('\n').filter(line => line.length > 0)
    if (statusLines.length === 0) return
    if (allowWindowsLfPatch) {
      const allowed = ' M swebench/harness/run_evaluation.py'
      const content = readFileSync(join(path, 'swebench', 'harness', 'run_evaluation.py'), 'utf8')
      if (statusLines.every(line => line === allowed) && content.split('newline=').length - 1 === 2) return
    }
    if (!allowEolOnly || statusLines.some(line => !line.startsWith(' M '))) {
      throw new Error(`swebench-runtime-commit: dirty or unreadable worktree at ${path}`)
    }
    const diff = await runner({ command: 'git', args: ['-C', path, 'diff', '--ignore-space-at-eol', '--numstat'], cwd: process.cwd(), env: process.env })
    if (diff.exitCode !== 0 || diff.stdout.trim().length > 0) throw new Error(`swebench-runtime-commit: non-EOL changes in ${path}`)
  }
  const harnessHead = await readHead(runtime.hostHarnessCwd)
  const taskRepoHead = await readHead(runtime.hostTaskRepo)
  if (harnessHead !== expected.harnessCommit || taskRepoHead !== expected.taskRepoCommit) {
    throw new Error('swebench-runtime-commit: harness or task repo commit does not match the frozen manifest')
  }
  await assertClean(runtime.hostHarnessCwd, false, runtime.mode === 'windows')
  await assertClean(runtime.hostTaskRepo, true)
}

export function pythonSubprocessEnv(extra: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...extra, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
}

export function windowsPythonEnv(
  extra: NodeJS.ProcessEnv = process.env,
  shimDirectory: string = process.env.SWEBENCH_WINDOWS_PYTHONPATH ?? DEFAULT_WINDOWS_SHIMS,
): NodeJS.ProcessEnv {
  const env = pythonSubprocessEnv(extra)
  if (existsSync(shimDirectory)) {
    env.PYTHONPATH = env.PYTHONPATH ? `${env.PYTHONPATH}${delimiter}${shimDirectory}` : shimDirectory
  }
  return env
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\"'\"'")}'`
}

function shellPath(value: string): string {
  if (value.startsWith('$HOME/')) {
    return `"$HOME"/${shellQuote(value.slice('$HOME/'.length))}`
  }
  return shellQuote(value)
}

export function buildPythonInvocation(runtime: HarnessRuntime, args: readonly string[], cwd?: string, scriptPath?: string, timeoutMs?: number): ProcessInvocation {
  if (runtime.mode === 'windows') {
    return {
      command: runtime.python,
      args: scriptPath ? [scriptPath, ...args] : ['-c', PYTHON_HARNESS_ENTRY, ...args],
      cwd: cwd ?? runtime.harnessCwd,
      env: windowsPythonEnv(),
    }
  }
  const pythonArgs = scriptPath
    ? `${shellQuote(scriptPath)} ${args.map(shellQuote).join(' ')}`
    : `-c ${shellQuote(PYTHON_HARNESS_ENTRY)} ${args.map(shellQuote).join(' ')}`
  const timeoutSeconds = timeoutMs && timeoutMs > 0 ? Math.max(1, Math.floor(timeoutMs / 1000) - 1) : undefined
  const command = timeoutSeconds
    ? `timeout --signal=TERM --kill-after=5s ${timeoutSeconds}s ${shellPath(runtime.python)} ${pythonArgs}`
    : `${shellPath(runtime.python)} ${pythonArgs}`
  const script = [
    'export PYTHONUTF8=1 PYTHONIOENCODING=utf-8',
    `cd ${shellQuote(runtime.harnessCwd)}`,
    `exec ${command}`,
  ].join(' && ')
  return {
    command: process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'wsl.exe') : 'wsl',
    args: ['-d', runtime.wslDistro, '--', 'bash', '-lc', script],
    cwd: cwd?.startsWith('/') ? process.cwd() : cwd ?? process.cwd(),
    env: pythonSubprocessEnv(),
  }
}

export function toWslPath(windowsPath: string): string {
  const normalized = windowsPath.replaceAll('\\', '/')
  const match = /^([A-Za-z]):(?:\/(.*))?$/.exec(normalized)
  if (!match) {
    throw new Error('Only absolute Windows drive paths can be converted to WSL paths')
  }
  const drive = match[1]!.toLowerCase()
  const suffix = match[2] ? `/${match[2]}` : ''
  return `/mnt/${drive}${suffix}`
}

function killProcessTree(child: ReturnType<typeof spawn>, force: boolean, onFailure?: (message: string) => void): void {
  if (!child.pid) return
  if (process.platform === 'win32') {
    const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' })
    killer.on('error', error => onFailure?.(error.message))
    killer.on('close', code => { if (code !== 0) onFailure?.(`taskkill exited ${code}`) })
    return
  }
  const signal = force ? 'SIGKILL' : 'SIGTERM'
  try {
    process.kill(-child.pid, signal)
  } catch {
    try {
      child.kill(signal)
    } catch (error) {
      onFailure?.(error instanceof Error ? error.message : String(error))
    }
  }
}

export function runProcess(invocation: ProcessInvocation, options: ProcessRunOptions = {}): Promise<ProcessResult> {
  if (options.signal?.aborted) {
    return Promise.reject(new Error('subprocess-aborted'))
  }
  return new Promise((resolve, reject) => {
    const child = spawn(invocation.command, invocation.args, {
      cwd: invocation.cwd,
      env: invocation.env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    let killFailure: string | undefined
    const recordKillFailure = (message: string): void => { killFailure ??= message }
    let timer: ReturnType<typeof setTimeout> | undefined
    let forceTimer: ReturnType<typeof setTimeout> | undefined
    let boundedTimer: ReturnType<typeof setTimeout> | undefined
    const clearTimers = (): void => {
      if (timer) clearTimeout(timer)
      if (forceTimer) clearTimeout(forceTimer)
      if (boundedTimer) clearTimeout(boundedTimer)
    }
    const finish = (result: ProcessResult): void => {
      if (settled) return
      settled = true
      clearTimers()
      options.signal?.removeEventListener('abort', onAbort)
      child.stdout?.destroy()
      child.stderr?.destroy()
      resolve(result)
    }
    const terminate = (): void => {
      if (timedOut) return
      timedOut = true
      killProcessTree(child, false, recordKillFailure)
      forceTimer = setTimeout(() => killProcessTree(child, true, recordKillFailure), 1000)
      boundedTimer = setTimeout(() => {
        killProcessTree(child, true, recordKillFailure)
        try { child.kill('SIGKILL') } catch (error) { recordKillFailure(error instanceof Error ? error.message : String(error)) }
        if (killFailure) stderr += `\nsubprocess-kill-failed: ${killFailure}`
        finish({ exitCode: null, signal: 'SIGTERM', stdout, stderr, timedOut: true })
      }, options.timeoutGraceMs ?? 5000)
    }
    const onAbort = (): void => terminate()
    timer = options.timeoutMs && options.timeoutMs > 0
      ? setTimeout(terminate, options.timeoutMs)
      : undefined
    options.signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', chunk => { stdout += String(chunk) })
    child.stderr?.on('data', chunk => { stderr += String(chunk) })
    child.on('error', error => {
      if (settled) return
      settled = true
      clearTimers()
      options.signal?.removeEventListener('abort', onAbort)
      child.stdout?.destroy()
      child.stderr?.destroy()
      reject(error)
    })
    child.on('close', (exitCode, signal) => finish({ exitCode, signal, stdout, stderr, timedOut }))
  })
}

export function buildEvalArgs(config: HarnessEvalConfig): string[] {
  if (config.instanceIds.length === 0) throw new Error('harness eval requires at least one instance id')
  if (!Number.isInteger(config.workers) || config.workers < 1) throw new Error('harness workers must be a positive integer')
  return [
    'eval', config.runtime.datasetPath, '--task-repo', config.runtime.taskRepo,
    '-p', config.predictionsPath,
    '--run-id', config.runId,
    ...config.instanceIds.flatMap(id => ['-i', id]),
    '-j', String(config.workers),
  ]
}

export function buildGoldSmokeArgs(runtime: HarnessRuntime, runId: string): string[] {
  return [
    'eval', runtime.datasetPath, '--gold', '--task-repo', runtime.taskRepo,
    '--run-id', runId, '-i', 'sympy__sympy-20590', '-j', '1',
  ]
}

async function runHarnessPython(runtime: HarnessRuntime, args: readonly string[], options: ProcessRunOptions): Promise<ProcessResult> {
  const invocation = buildPythonInvocation(runtime, args, runtime.harnessCwd, undefined, options.timeoutMs)
  const result = await runProcess(invocation, options)
  if (result.timedOut) throw new Error('swebench-harness-timeout')
  if (result.exitCode !== 0) {
    throw new Error(`swebench-harness-failed: ${result.stderr || result.stdout || `exit ${result.exitCode}`}`)
  }
  return result
}

export async function runDatasetCheck(runtime: HarnessRuntime, options: ProcessRunOptions = {}): Promise<ProcessResult> {
  return runHarnessPython(runtime, ['dataset', 'check', runtime.taskRepo], options)
}

export interface NormalizedDatasetReport {
  changed: boolean
  source: string | null
  sourceSha256: string | null
  output: string
  outputSha256: string
  rows: number
  columns: number
  crlfColumns: string[]
}

export async function prepareNormalizedDataset(runtime: HarnessRuntime, options: ProcessRunOptions = {}): Promise<NormalizedDatasetReport> {
  const hostScript = resolve('scripts/vaf/prepare_verified_dataset.py')
  const script = runtime.mode === 'wsl' ? toWslPath(hostScript) : hostScript
  const args = ['--output', runtime.datasetPath]
  const source = process.env.SWEBENCH_DATASET_SOURCE
  if (source) args.push('--source', runtime.mode === 'wsl' ? toWslPath(source) : source)
  const result = await runProcess(buildPythonInvocation(runtime, args, runtime.harnessCwd, script, options.timeoutMs), options)
  if (result.exitCode !== 0) throw new Error(`normalized-dataset-failed: ${result.stderr || result.stdout || `exit ${result.exitCode}`}`)
  const report = JSON.parse(result.stdout) as NormalizedDatasetReport
  if (report.rows !== 500 || report.crlfColumns.length > 0) throw new Error('normalized-dataset-failed: expected 500 CRLF-free Verified rows')
  return report
}

export interface WindowsLfPatchReport {
  changed: boolean
  path: string
  patchedSites: number
}

export async function ensureWindowsLfPatch(runtime: HarnessRuntime, options: ProcessRunOptions = {}): Promise<WindowsLfPatchReport> {
  if (runtime.mode !== 'windows') throw new Error('windows-lf-patch: only valid in Windows mode')
  const script = resolve('scripts/vaf/patch_swebench_lf.py')
  const result = await runProcess(buildPythonInvocation(runtime, ['--harness-root', runtime.harnessCwd], runtime.harnessCwd, script, options.timeoutMs), options)
  if (result.exitCode !== 0) throw new Error(`windows-lf-patch-failed: ${result.stderr || result.stdout || `exit ${result.exitCode}`}`)
  const report = JSON.parse(result.stdout) as WindowsLfPatchReport
  if (report.patchedSites !== 2) throw new Error('windows-lf-patch-failed: expected two validated write_text sites')
  return report
}

const TASK_REPO_TEXT_NAMES = new Set(['eval.sh', 'patch.diff', 'test.patch', 'gold.patch', 'task.yaml', 'Dockerfile', 'environment.yml', 'tests.json'])

export interface TaskRepoNormalizationReport {
  root: string
  scannedFiles: number
  normalizedFiles: number
  files: { path: string; beforeSha256: string; afterSha256: string; changed: boolean }[]
}

export function normalizeTaskRepoTextFiles(taskRepoHostPath: string): TaskRepoNormalizationReport {
  const entries = readdirSync(taskRepoHostPath, { recursive: true, encoding: 'utf8' })
  const targets = entries.filter(entry => TASK_REPO_TEXT_NAMES.has(entry.split(/[\\/]/).pop() ?? ''))
  const files: TaskRepoNormalizationReport['files'] = []
  let normalizedFiles = 0
  for (const relative of targets) {
    const path = join(taskRepoHostPath, relative)
    const before = readFileSync(path)
    const after = before.includes(Buffer.from('\r\n')) ? Buffer.from(before.toString('utf8').replaceAll('\r\n', '\n'), 'utf8') : before
    const changed = !after.equals(before)
    if (changed) {
      writeFileSync(path, after)
      normalizedFiles += 1
    }
    files.push({
      path: relative,
      beforeSha256: createHash('sha256').update(before).digest('hex'),
      afterSha256: createHash('sha256').update(after).digest('hex'),
      changed,
    })
  }
  return { root: taskRepoHostPath, scannedFiles: targets.length, normalizedFiles, files }
}

export function assertTaskRepoLineEndings(taskRepoHostPath: string): void {
  const entries = readdirSync(taskRepoHostPath, { recursive: true, encoding: 'utf8' })
  const targets = entries.filter(entry => TASK_REPO_TEXT_NAMES.has(entry.split(/[\\/]/).pop() ?? ''))
  if (targets.length === 0) throw new Error('task-repo-checkout: no eval.sh or patch.diff files found')
  for (const relative of targets) {
    const path = join(taskRepoHostPath, relative)
    if (readFileSync(path).includes(Buffer.from('\r\n'))) {
      throw new Error(`task-repo-crlf: ${path} contains CRLF; re-clone with git -c core.autocrlf=false`)
    }
  }
}

export function reserveRunId(runtime: HarnessRuntime, runId: string): string {
  const parent = join(runtime.hostHarnessCwd, 'logs', 'evaluation')
  mkdirSync(parent, { recursive: true })
  const runPath = join(parent, runId)
  mkdirSync(runPath)
  return runPath
}

export function assertFreshRunId(runtime: HarnessRuntime, runId: string): void {
  const runPath = join(runtime.hostHarnessCwd, 'logs', 'evaluation', runId)
  if (existsSync(runPath)) throw new Error(`swebench-harness-run-id: run id already exists: ${runId}`)
}

export function assertFreshResultsFile(path: string, notBeforeMs: number): void {
  const stat = statSync(path)
  if (!stat.isFile() || stat.mtimeMs < notBeforeMs - 2000) {
    throw new Error('swebench-harness-stale: results file is stale or not a regular file')
  }
}

export function assertHarnessDenominator(
  results: Pick<SwebenchHarnessResults, 'total_instances' | 'submitted_instances' | 'submitted_ids'>,
  expected: number,
  expectedIds?: readonly string[],
): void {
  if (results.total_instances !== expected) {
    throw new Error(`swebench-harness-denominator: expected ${expected} total instances, received ${results.total_instances}`)
  }
  if (results.submitted_instances !== expected) {
    throw new Error(`swebench-harness-submitted: expected ${expected} submitted instances, received ${results.submitted_instances}`)
  }
  if (expectedIds) {
    const actual = [...results.submitted_ids].sort()
    const wanted = [...expectedIds].sort()
    if (actual.length !== wanted.length || actual.some((id, index) => id !== wanted[index])) {
      throw new Error('swebench-harness-instance-id: submitted id set does not match the frozen task set')
    }
  }
}

export async function runHarnessEval(config: HarnessEvalConfig): Promise<{ process: ProcessResult; results: SwebenchHarnessResults; resultsPath: string }> {
  const startedAt = Date.now()
  const processResult = await runHarnessPython(config.runtime, buildEvalArgs(config), { timeoutMs: config.timeoutMs, signal: config.signal })
  const resultsPath = join(config.runtime.hostHarnessCwd, 'logs', 'evaluation', config.runId, 'results.json')
  assertFreshResultsFile(resultsPath, startedAt)
  const results = JSON.parse(await readFile(resultsPath, 'utf8')) as SwebenchHarnessResults
  assertHarnessDenominator(results, config.instanceIds.length, config.instanceIds)
  return { process: processResult, results, resultsPath }
}

export async function runGoldSmoke(runtime: HarnessRuntime, runId: string, options: ProcessRunOptions = {}): Promise<{ process: ProcessResult; results: SwebenchHarnessResults; resultsPath: string }> {
  const startedAt = Date.now()
  const processResult = await runHarnessPython(runtime, buildGoldSmokeArgs(runtime, runId), options)
  const resultsPath = join(runtime.hostHarnessCwd, 'logs', 'evaluation', runId, 'results.json')
  assertFreshResultsFile(resultsPath, startedAt)
  const results = JSON.parse(await readFile(resultsPath, 'utf8')) as SwebenchHarnessResults
  assertHarnessDenominator(results, 1, ['sympy__sympy-20590'])
  return { process: processResult, results, resultsPath }
}

export async function cleanupHarness(runtime: HarnessRuntime, runId: string, options: ProcessRunOptions = {}): Promise<ProcessResult> {
  return runHarnessPython(runtime, ['images', 'clean', '--run-id', runId], options)
}

export interface HarnessCleanupOptions extends ProcessRunOptions {
  cleanup?: () => Promise<unknown>
}

export async function withHarnessCleanup<T>(
  runtime: HarnessRuntime,
  runId: string,
  operation: () => Promise<T>,
  options: HarnessCleanupOptions = {},
): Promise<T> {
  try {
    return await operation()
  } finally {
    await (options.cleanup?.() ?? cleanupHarness(runtime, runId, { timeoutMs: options.timeoutMs ?? 30_000, timeoutGraceMs: options.timeoutGraceMs ?? 5000 })).catch(() => {})
  }
}
