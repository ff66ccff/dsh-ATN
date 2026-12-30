import assert from 'node:assert/strict'
import { spawnSync, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const PYTHON_IMPORT_TIMEOUT_MS = 10_000
const PYTHON_COMMAND_TIMEOUT_MS = 30_000

type Spawn = (
  command: string,
  args: string[],
  options: SpawnSyncOptionsWithStringEncoding
) => SpawnSyncReturns<string>

interface PythonEnvironment {
  python?: string
  evidence: string[]
}

function describeSpawnFailure(result: SpawnSyncReturns<string>, timeoutMs: number): string {
  const errorCode = (result.error as NodeJS.ErrnoException | undefined)?.code
  const reason = errorCode === 'ETIMEDOUT'
    ? `timed out after ${timeoutMs}ms (ETIMEDOUT)`
    : errorCode
      ? `error ${errorCode}`
      : `exit ${result.status ?? 'unknown'}`
  const signal = result.signal ? `signal ${result.signal}` : ''
  const stderr = typeof result.stderr === 'string' ? result.stderr.trim() : ''
  return [reason, signal, stderr && `stderr: ${stderr}`].filter(Boolean).join('; ')
}

function probePythonWithParquet(spawn: Spawn = spawnSync): PythonEnvironment {
  const candidates = [process.env.SWEBENCH_TEST_PYTHON, 'E:\\dsh-ATN\\.artifacts\\vaf\\swebench\\.venv\\Scripts\\python.exe', 'python']
  const evidence: string[] = []
  for (const candidate of candidates) {
    if (!candidate) continue
    const result = spawn(candidate, ['-c', 'import pandas, pyarrow'], {
      encoding: 'utf8',
      timeout: PYTHON_IMPORT_TIMEOUT_MS,
      killSignal: 'SIGKILL',
    })
    if (!result.error && result.status === 0) {
      return { python: candidate, evidence: [...evidence, `${candidate}: import ok`] }
    }
    evidence.push(`${candidate}: ${describeSpawnFailure(result, PYTHON_IMPORT_TIMEOUT_MS)}`)
  }
  return { evidence }
}

let cachedPythonEnvironment: PythonEnvironment | undefined

function pythonWithParquet(): PythonEnvironment {
  cachedPythonEnvironment ??= probePythonWithParquet()
  return cachedPythonEnvironment
}

function runPython(python: string, args: string[], spawn: Spawn = spawnSync): { status: number | null; stdout: string; stderr: string } {
  const result = spawn(python, args, {
    encoding: 'utf8',
    timeout: PYTHON_COMMAND_TIMEOUT_MS,
    killSignal: 'SIGKILL',
  })
  if (result.error || result.status === null) {
    throw new Error(`Python command failed: ${describeSpawnFailure(result, PYTHON_COMMAND_TIMEOUT_MS)}; command: ${python} ${args.join(' ')}`)
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

function run(python: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
  return runPython(python, args)
}

test('Python import probes enforce a bounded timeout', () => {
  const calls: Array<{ command: string; options?: { timeout?: number; killSignal?: string } }> = []
  const spawn = ((command: string, _args: string[], options?: { timeout?: number; killSignal?: string }) => {
    calls.push({ command, options })
    return { status: 0, stdout: '', stderr: '', signal: null }
  }) as unknown as Spawn

  const environment = probePythonWithParquet(spawn)

  assert.equal(calls.length, 1)
  assert.ok(calls[0]?.options?.timeout && calls[0].options.timeout > 0 && calls[0].options.timeout <= 60_000, 'Python import probe must set a bounded timeout')
  assert.equal(calls[0]?.options?.killSignal, 'SIGKILL')
  assert.equal(environment.python, calls[0]?.command)
})

test('Python hung imports return skip evidence', () => {
  const error = Object.assign(new Error('spawnSync python ETIMEDOUT'), { code: 'ETIMEDOUT' })
  const spawn = (() => ({ status: null, stdout: '', stderr: '', signal: 'SIGKILL', error })) as unknown as Spawn

  const environment = probePythonWithParquet(spawn)

  assert.equal(environment.python, undefined)
  assert.match(environment.evidence.join('\n'), /ETIMEDOUT/)
  assert.match(environment.evidence.join('\n'), /SIGKILL/)
})

test('Python import probe records ENOENT and falls back', () => {
  const error = Object.assign(new Error('spawnSync python ENOENT'), { code: 'ENOENT' })
  const commands: string[] = []
  const spawn = ((command: string) => {
    commands.push(command)
    return commands.length === 1
      ? { status: null, stdout: undefined, stderr: undefined, signal: null, error }
      : { status: 0, stdout: '', stderr: '', signal: null }
  }) as unknown as Spawn

  const environment = probePythonWithParquet(spawn)

  assert.equal(commands.length, 2)
  assert.equal(environment.python, commands[1])
  assert.match(environment.evidence.join('\n'), /ENOENT/)
})

test('Python import probe falls back after a hung candidate', () => {
  const error = Object.assign(new Error('spawnSync python ETIMEDOUT'), { code: 'ETIMEDOUT' })
  const commands: string[] = []
  const spawn = ((command: string) => {
    commands.push(command)
    return commands.length === 1
      ? { status: null, stdout: '', stderr: '', signal: 'SIGKILL', error }
      : { status: 0, stdout: '', stderr: '', signal: null }
  }) as unknown as Spawn

  const environment = probePythonWithParquet(spawn)

  assert.equal(commands.length, 2)
  assert.equal(environment.python, commands[1])
  assert.match(environment.evidence.join('\n'), /ETIMEDOUT/)
})

test('Python commands fail with evidence on timeout', () => {
  const error = Object.assign(new Error('spawnSync python ETIMEDOUT'), { code: 'ETIMEDOUT' })
  let observedTimeout: number | undefined
  const spawn = ((_command: string, _args: string[], options?: { timeout?: number }) => {
    observedTimeout = options?.timeout
    return { status: null, stdout: '', stderr: '', signal: 'SIGKILL', error }
  }) as unknown as Spawn

  assert.throws(() => runPython('python', ['-c', 'import pandas'], spawn), /ETIMEDOUT/)
  assert.ok(observedTimeout && observedTimeout > 0 && observedTimeout <= 60_000, 'Python command must set a bounded timeout')
})

test('Windows LF patch is idempotent and validates both write_text sites', async t => {
  const environment = pythonWithParquet()
  if (!environment.python) return t.skip(`requires Python with pandas/pyarrow; ${environment.evidence.join(' | ')}`)
  const python = environment.python
  const directory = await mkdtemp(join(tmpdir(), 'vaf-lf-patch-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const harnessRoot = join(directory, 'SWE-bench')
  const target = join(harnessRoot, 'swebench', 'harness', 'run_evaluation.py')
  await mkdir(join(harnessRoot, 'swebench', 'harness'), { recursive: true })
  await writeFile(target, [
    'patch_file.write_text(pred["model_patch"] or "")',
    'eval_file.write_text(_inject_asset_restore(test_spec.eval_script, restore_cmds))',
  ].join('\n'), 'utf8')
  const script = 'scripts/vaf/patch_swebench_lf.py'
  const first = run(python, [script, '--harness-root', harnessRoot])
  assert.equal(first.status, 0, first.stderr)
  assert.equal(JSON.parse(first.stdout).changed, true)
  const second = run(python, [script, '--harness-root', harnessRoot])
  assert.equal(second.status, 0, second.stderr)
  assert.equal(JSON.parse(second.stdout).changed, false)
  const patched = await readFile(target, 'utf8')
  assert.ok(patched.includes('newline="\\n"'))
  assert.equal(patched.includes('\r\n'), false)
})

test('normalized dataset preparation removes CRLF and is idempotent', async t => {
  const environment = pythonWithParquet()
  if (!environment.python) return t.skip(`requires Python with pandas/pyarrow; ${environment.evidence.join(' | ')}`)
  const python = environment.python
  const directory = await mkdtemp(join(tmpdir(), 'vaf-normalized-data-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const source = join(directory, 'source.parquet')
  const output = join(directory, 'normalized.parquet')
  const create = run(python, ['-c', `import pandas as pd; pd.DataFrame({'instance_id':['a','b'],'problem_statement':['x'+chr(13)+chr(10)+'y','z']}).to_parquet(r'${source}', index=False)`])
  assert.equal(create.status, 0, create.stderr)
  const script = 'scripts/vaf/prepare_verified_dataset.py'
  const first = run(python, [script, '--source', source, '--output', output])
  assert.equal(first.status, 0, first.stderr)
  const firstReport = JSON.parse(first.stdout)
  assert.equal(firstReport.changed, true)
  assert.equal(firstReport.crlfColumns.length, 0)
  const second = run(python, [script, '--source', source, '--output', output])
  assert.equal(second.status, 0, second.stderr)
  assert.equal(JSON.parse(second.stdout).changed, false)
  const verify = run(python, ['-c', `import pandas as pd, json; df=pd.read_parquet(r'${output}'); print(json.dumps({'rows':len(df),'value':df.loc[0,'problem_statement'],'crlf':any(chr(13)+chr(10) in str(v) for v in df['problem_statement'])}))`])
  assert.equal(verify.status, 0, verify.stderr)
  assert.deepEqual(JSON.parse(verify.stdout), { rows: 2, value: 'x\ny', crlf: false })
})
