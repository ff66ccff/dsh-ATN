import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  DEFAULT_WSL_PYTHON,
  buildEvalArgs,
  buildPythonInvocation,
  assertHarnessDenominator,
  assertFreshResultsFile,
  assertFreshRunId,
  assertTaskRepoLineEndings,
  defaultHarnessRuntime,
  normalizeTaskRepoTextFiles,
  pythonSubprocessEnv,
  reserveRunId,
  runProcess,
  toWslPath,
  verifyRuntimeCommits,
  windowsPythonEnv,
  withHarnessCleanup,
  type HarnessRuntime,
} from '../../../bench/vaf/swebench-harness.ts'

function runtime(mode: 'wsl' | 'windows' = 'wsl'): HarnessRuntime {
  return {
    mode,
    wslDistro: 'Ubuntu',
    python: mode === 'wsl' ? DEFAULT_WSL_PYTHON : 'C:\\Venv\\python.exe',
    harnessCwd: mode === 'wsl' ? '/mnt/e/dsh-ATN/.artifacts/vaf/swebench/SWE-bench' : 'C:\\swebench',
    taskRepo: mode === 'wsl' ? '/mnt/e/dsh-ATN/.artifacts/vaf/swebench/swe-bench-tasks' : 'C:\\swebench\\swe-bench-tasks',
    hostHarnessCwd: mode === 'wsl' ? 'E:\\dsh-ATN\\.artifacts\\vaf\\swebench\\SWE-bench' : 'C:\\swebench',
    hostTaskRepo: mode === 'wsl' ? 'E:\\dsh-ATN\\.artifacts\\vaf\\swebench\\swe-bench-tasks' : 'C:\\swebench\\swe-bench-tasks',
    datasetPath: mode === 'wsl' ? '/mnt/e/dsh-ATN/.artifacts/vaf/swebench/verified-normalized.parquet' : 'E:\\dsh-ATN\\.artifacts\\vaf\\swebench\\verified-normalized.parquet',
    hostDatasetPath: 'E:\\dsh-ATN\\.artifacts\\vaf\\swebench\\verified-normalized.parquet',
  }
}

test('default harness runtime is WSL Ubuntu with a Linux venv and UTF-8 Python environment', () => {
  const value = defaultHarnessRuntime({})
  assert.equal(value.mode, 'wsl')
  assert.equal(value.wslDistro, 'Ubuntu')
  assert.equal(value.python, '$HOME/dsh-atn-vaf/venv312/bin/python')
  const env = pythonSubprocessEnv({ PATH: 'x' })
  assert.equal(env.PYTHONUTF8, '1')
  assert.equal(env.PYTHONIOENCODING, 'utf-8')
  assert.equal(env.PATH, 'x')
})

test('WSL invocation uses wsl bash -lc, fixed cwd, safe quoting and no Windows shell', () => {
  const invocation = buildPythonInvocation(runtime(), ['eval', 'verified', '-p', '/tmp/a b.jsonl'])
  assert.equal(invocation.command, process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'wsl.exe') : 'wsl')
  assert.deepEqual(invocation.args.slice(0, 5), ['-d', 'Ubuntu', '--', 'bash', '-lc'])
  assert.ok(invocation.args[5]!.includes('export PYTHONUTF8=1 PYTHONIOENCODING=utf-8 &&'))
  assert.ok(invocation.args[5]!.includes("cd '/mnt/e/dsh-ATN/.artifacts/vaf/swebench/SWE-bench'"))
  assert.ok(invocation.args[5]!.includes("exec \"$HOME\"/'dsh-atn-vaf/venv312/bin/python'"))
  assert.ok(invocation.args[5]!.includes("'/tmp/a b.jsonl'"))
})

test('WSL harness timeout is enforced inside Linux so child processes are reaped', () => {
  const invocation = buildPythonInvocation(runtime(), ['eval', 'verified'], undefined, undefined, 5000)
  assert.ok(invocation.args[5]!.includes('timeout --signal=TERM --kill-after=5s 4s'))
})

test('WSL outer process never receives a Linux-only cwd on Windows', () => {
  const invocation = buildPythonInvocation(runtime(), ['dataset', 'check'], '/mnt/e/dsh-ATN/.artifacts/vaf/swebench/SWE-bench')
  assert.equal(invocation.cwd, process.cwd())
})

test('Windows Python is an explicit fallback and does not use WSL', () => {
  const invocation = buildPythonInvocation(runtime('windows'), ['eval', 'verified'])
  assert.equal(invocation.command, 'C:\\Venv\\python.exe')
  assert.deepEqual(invocation.args.slice(0, 2), ['-c', 'from swebench.cli.cli import main; main()'])
})

test('Windows Python environment adds an existing resource shim to PYTHONPATH', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'vaf-windows-shim-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const withShim = windowsPythonEnv({ PATH: 'x' }, directory)
  assert.equal(withShim.PYTHONPATH, directory)
  const withoutShim = windowsPythonEnv({ PATH: 'x' }, join(directory, 'missing'))
  assert.equal(withoutShim.PYTHONPATH, undefined)
})

test('Python script invocation runs a helper directly instead of the swebench CLI', () => {
  const invocation = buildPythonInvocation(runtime('windows'), ['--revision', 'x'], undefined, 'C:\\helpers\\load.py')
  assert.deepEqual(invocation.args, ['C:\\helpers\\load.py', '--revision', 'x'])
})

test('harness eval args explicitly pass every frozen instance id', () => {
  const ids = Array.from({ length: 30 }, (_, index) => `repo__project-${index + 1}`)
  const args = buildEvalArgs({ runtime: runtime(), predictionsPath: '/tmp/preds.jsonl', runId: 'run-1', instanceIds: ids, workers: 2 })
  assert.deepEqual(args.slice(0, 4), ['eval', runtime().datasetPath, '--task-repo', runtime().taskRepo])
  assert.equal(args.filter((arg, index) => arg === '-i').length, 30)
  assert.deepEqual(args.slice(-2), ['-j', '2'])
})

test('harness results must preserve the requested task denominator', () => {
  assert.doesNotThrow(() => assertHarnessDenominator({ total_instances: 30, submitted_instances: 30, submitted_ids: [] }, 30))
  assert.throws(() => assertHarnessDenominator({ total_instances: 500, submitted_instances: 30, submitted_ids: [] }, 30), /denominator/)
  assert.throws(() => assertHarnessDenominator({ total_instances: 30, submitted_instances: 29, submitted_ids: [] }, 30), /submitted/)
})

test('harness rejects reused run ids and stale result files', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'vaf-fresh-run-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const freshRuntime = { ...runtime(), hostHarnessCwd: directory }
  assert.doesNotThrow(() => assertFreshRunId(freshRuntime, 'run-1'))
  await mkdir(join(directory, 'logs', 'evaluation', 'run-1'), { recursive: true })
  assert.throws(() => assertFreshRunId(freshRuntime, 'run-1'), /run-id/)
  const resultsPath = join(directory, 'results.json')
  await writeFile(resultsPath, '{}', 'utf8')
  assert.doesNotThrow(() => assertFreshResultsFile(resultsPath, Date.now()))
  const old = new Date(Date.now() - 60_000)
  await utimes(resultsPath, old, old)
  assert.throws(() => assertFreshResultsFile(resultsPath, Date.now()), /stale/)
})

test('run id reservation is atomic and rejects concurrent reuse', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'vaf-reserve-run-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const freshRuntime = { ...runtime(), hostHarnessCwd: directory }
  const reserved = reserveRunId(freshRuntime, 'run-1')
  assert.equal(reserved, join(directory, 'logs', 'evaluation', 'run-1'))
  assert.throws(() => reserveRunId(freshRuntime, 'run-1'), /EEXIST|exists/)
})

test('harness denominator guard validates the exact submitted instance id set', () => {
  const base = { total_instances: 30, submitted_instances: 30, submitted_ids: ['a'] }
  assert.throws(() => assertHarnessDenominator(base, 30, ['b']), /instance[- ]id/)
  assert.doesNotThrow(() => assertHarnessDenominator({ ...base, submitted_ids: ['b'] }, 30, ['b']))
})

test('harness cleanup runs after both successful and failed evaluations', async () => {
  let cleanups = 0
  const cleanup = async (): Promise<void> => { cleanups += 1 }
  const value = await withHarnessCleanup(runtime(), 'run-1', async () => 42, { cleanup })
  assert.equal(value, 42)
  assert.equal(cleanups, 1)
  await assert.rejects(withHarnessCleanup(runtime(), 'run-1', async () => { throw new Error('boom') }, { cleanup }), /boom/)
  assert.equal(cleanups, 2)
})

test('runtime commit verification checks actual git HEAD for harness and task repo', async () => {
  const expected = { harnessCommit: 'a'.repeat(40), taskRepoCommit: 'b'.repeat(40) }
  const runner = async (invocation: { args: string[] }) => ({
    exitCode: 0,
    signal: null,
    stdout: invocation.args[2] === 'status' ? '' : invocation.args[1] === runtime().hostHarnessCwd ? expected.harnessCommit : expected.taskRepoCommit,
    stderr: '',
    timedOut: false,
  })
  await verifyRuntimeCommits(runtime(), expected, runner)
  await assert.rejects(verifyRuntimeCommits(runtime(), { ...expected, harnessCommit: 'c'.repeat(40) }, runner), /commit/)
  await assert.rejects(verifyRuntimeCommits({ ...runtime(), harnessCwd: '/tmp/other' }, expected, runner), /path/)
  const dirtyRunner = async (invocation: { args: string[] }) => ({
    exitCode: 0,
    signal: null,
    stdout: invocation.args[2] === 'status' ? ' M dirty.ts' : invocation.args[1] === runtime().hostHarnessCwd ? expected.harnessCommit : expected.taskRepoCommit,
    stderr: '',
    timedOut: false,
  })
  await assert.rejects(verifyRuntimeCommits(runtime(), expected, dirtyRunner), /dirty/)
})

test('runtime commit check preserves porcelain leading spaces for EOL-only task changes', async () => {
  const expected = { harnessCommit: 'a'.repeat(40), taskRepoCommit: 'b'.repeat(40) }
  const runner = async (invocation: { args: string[] }) => {
    const path = invocation.args[1]
    if (invocation.args[2] === 'status') {
      return { exitCode: 0, signal: null, stdout: path === runtime().hostHarnessCwd ? '' : ' M tasks/repo__project-1/eval.sh\n', stderr: '', timedOut: false }
    }
    if (invocation.args[2] === 'diff') {
      return { exitCode: 0, signal: null, stdout: '', stderr: '', timedOut: false }
    }
    return { exitCode: 0, signal: null, stdout: path === runtime().hostHarnessCwd ? expected.harnessCommit : expected.taskRepoCommit, stderr: '', timedOut: false }
  }
  await verifyRuntimeCommits(runtime(), expected, runner)
})

test('task repo checkout rejects CRLF in eval.sh and patch.diff', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'vaf-task-repo-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const task = join(directory, 'tasks', 'repo__project-1')
  await mkdir(task, { recursive: true })
  await writeFile(join(task, 'eval.sh'), '#!/bin/bash\nset -euo pipefail\n', 'utf8')
  await writeFile(join(task, 'patch.diff'), 'diff --git a/a b/a\n', 'utf8')
  assert.doesNotThrow(() => assertTaskRepoLineEndings(directory))
  await writeFile(join(task, 'eval.sh'), '#!/bin/bash\r\nset -euo pipefail\r\n', 'utf8')
  assert.throws(() => assertTaskRepoLineEndings(directory), /CRLF/)
})

test('task repo normalization converts CRLF text blobs to LF and records hashes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'vaf-normalize-repo-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const task = join(directory, 'tasks', 'repo__project-1')
  await mkdir(task, { recursive: true })
  await writeFile(join(task, 'eval.sh'), '#!/bin/bash\r\nset -euo pipefail\r\n', 'utf8')
  await writeFile(join(task, 'gold.patch'), 'diff --git a/a b/a\r\n', 'utf8')
  await writeFile(join(task, 'problem_statement.md'), 'leave\r\nthis\r\n', 'utf8')
  const report = normalizeTaskRepoTextFiles(directory)
  assert.equal(report.normalizedFiles, 2)
  assert.equal(report.files.length, 2)
  assert.ok(report.files.every(file => file.changed && file.afterSha256 !== file.beforeSha256))
  assert.equal(await readFile(join(task, 'eval.sh'), 'utf8'), '#!/bin/bash\nset -euo pipefail\n')
  assert.equal(await readFile(join(task, 'problem_statement.md'), 'utf8'), 'leave\r\nthis\r\n')
  assert.doesNotThrow(() => assertTaskRepoLineEndings(directory))
})

test('Windows paths convert to WSL mount paths', () => {
  assert.equal(toWslPath('E:\\dsh-ATN\\bench\\vaf'), '/mnt/e/dsh-ATN/bench/vaf')
})

test('subprocess timeout escalates to a bounded result instead of waiting forever', async () => {
  const startedAt = Date.now()
  const result = await runProcess({
    command: process.execPath,
    args: ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'],
    cwd: process.cwd(),
    env: pythonSubprocessEnv(),
  }, { timeoutMs: 200, timeoutGraceMs: 2000 })
  assert.equal(result.timedOut, true)
  assert.ok(Date.now() - startedAt < 10_000)
})

test('AbortSignal terminates a running subprocess through the bounded cleanup path', async () => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 100)
  try {
    const result = await runProcess({
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      cwd: process.cwd(),
      env: pythonSubprocessEnv(),
    }, { signal: controller.signal, timeoutGraceMs: 2000 })
    assert.equal(result.timedOut, true)
  } finally {
    clearTimeout(timer)
  }
})

test('subprocess runner preserves argument boundaries, cwd and UTF-8 environment', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'vaf-subprocess-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const result = await runProcess({
    command: process.execPath,
    args: ['-e', 'process.stdout.write(JSON.stringify({argv:process.argv.slice(1),cwd:process.cwd(),utf8:process.env.PYTHONUTF8,encoding:process.env.PYTHONIOENCODING}))', 'space arg', 'semi;colon'],
    cwd,
    env: pythonSubprocessEnv(),
  })
  assert.equal(result.exitCode, 0)
  const payload = JSON.parse(result.stdout) as { argv: string[]; cwd: string; utf8: string; encoding: string }
  assert.deepEqual(payload.argv, ['space arg', 'semi;colon'])
  assert.equal(payload.cwd, cwd)
  assert.equal(payload.utf8, '1')
  assert.equal(payload.encoding, 'utf-8')
})
