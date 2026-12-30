import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const CHECK_STATUSES = ['pass', 'fail', 'expected-host-red', 'blocked', 'skipped', 'unverified']
export const CHECK_IDS = Object.freeze([
  'fixed-context',
  'information-boundary',
  'mesh-targeted',
  'bench-v1',
  'bench-v2',
  'eval-corpus',
  'lean',
  'egress-map',
  'custody',
  't4-host-redlights',
  'full-tests',
  'typecheck',
  'build',
  'client',
  'git-diff',
  'poc-patch',
])

const EXPECTED_T4_HOST_RED_TESTS = Object.freeze([
  'T4 host rechecks mode at append after asynchronous native assignee discovery',
  'T4 host projection and cached wire reads hide disabled tasks, including after resume',
  'T4 host stops replaying prior task body into disabled model requests and resumed history',
])
const EXPECTED_MESH_HOST_RED_TESTS = Object.freeze([
  'T1 unread loader@1 rejects the entire response — split claim and tool reference',
  'T1 unread loader@1 rejects the entire response — split claim in final text alone',
  'T1 unread loader@1 rejects the entire response — tool reference alone',
  'T2 host atomicity — unread B send leaves no turn, step, call, retry or delivery',
  'T2 revocation during cold restoration stops inbox acceptance',
  'T2 revocation after a successful tool result blocks history replay to the model',
  'T3 host stop — a late wake cannot turn an in-flight settlement into new root work',
])
const EXPECTED_POC_BASE = 'e018ed8b99eca2bef24dcd5299146e4e9ab002c4'
const EXPECTED_POC_HASH = 'a99600aa77d669beecb7e4150f65ac66be6d7be176c244eed415548d2f23fc94'
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assertCondition(condition, message) {
  if (!condition) throw new Error(message)
}

function commandText(command) {
  return command.map(part => String(part)).join(' ')
}

function spawnInvocation(command, args) {
  if (process.platform !== 'win32' || !String(command).toLowerCase().endsWith('.cmd')) return { command, args }
  const quote = value => {
    const text = String(value)
    return /[\s"&()^|<>]/u.test(text) ? `"${text.replaceAll('^', '^^').replaceAll('"', '^"')}"` : text
  }
  return {
    command: process.env.ComSpec ?? 'cmd.exe',
    args: ['/d', '/s', '/c', [command, ...args].map(quote).join(' ')],
  }
}

function tail(value, limit = 8_000) {
  const text = String(value ?? '')
  return text.length <= limit ? text : `[truncated]${text.slice(-limit)}`
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex')
}

function normalizedPatchBytes(value) {
  return Buffer.from(value.toString('utf8').replaceAll('\r\n', '\n'), 'utf8')
}

function parseLastJson(text) {
  const lines = String(text).trim().split(/\r?\n/u).filter(Boolean)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try { return JSON.parse(lines[index]) } catch { /* keep searching */ }
  }
  throw new Error('command did not emit a JSON object')
}

function npmExecutable() {
  return process.platform === 'win32' ? 'npm.cmd' : 'npm'
}

function spawnCommand(command, args, { cwd = root, env = process.env, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise(resolveResult => {
    const startedAt = Date.now()
    let child
    const invocation = spawnInvocation(command, args)
    try {
      child = spawn(invocation.command, invocation.args, {
        cwd,
        env,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      resolveResult({
        exitCode: null,
        signal: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        spawnError: error,
        durationMs: Date.now() - startedAt,
      })
      return
    }

    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    const finish = result => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveResult({ ...result, stdout, stderr, timedOut, durationMs: Date.now() - startedAt })
    }
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += String(chunk) })
    child.stderr.on('data', chunk => { stderr += String(chunk) })
    child.once('error', error => finish({ exitCode: null, signal: null, spawnError: error }))
    child.once('close', (exitCode, signal) => finish({ exitCode, signal, spawnError: null }))
  })
}

function dependencyMissing(result) {
  if (result.spawnError?.code === 'ENOENT') return true
  const output = `${result.stdout}\n${result.stderr}`
  return /ERR_MODULE_NOT_FOUND|Cannot find package|Cannot find module|Run npm ci|must be installed|version guard/iu.test(output)
}

function makeCheck(id, title, command, {
  status,
  exitCode = null,
  durationMs = 0,
  reason,
  evidence = {},
  details = {},
} = {}) {
  assertCondition(CHECK_IDS.includes(id), `unknown check id ${id}`)
  assertCondition(CHECK_STATUSES.includes(status), `unknown check status ${status}`)
  return {
    id,
    title,
    status,
    command,
    exitCode,
    durationMs,
    reason,
    evidence: {
      stdout: tail(evidence.stdout),
      stderr: tail(evidence.stderr),
    },
    details,
  }
}

export function summarizeChecks(checks, { complete = true } = {}) {
  assertCondition(Array.isArray(checks), 'checks must be an array')
  const counts = Object.fromEntries(CHECK_STATUSES.map(status => [status, 0]))
  for (const check of checks) {
    assertCondition(isRecord(check) && CHECK_STATUSES.includes(check.status), 'check has an invalid status')
    counts[check.status] += 1
  }
  let overall = 'pass'
  if (!complete) overall = 'unverified'
  else if (counts.fail > 0) overall = 'fail'
  else if (counts['expected-host-red'] > 0) overall = 'expected-host-red'
  else if (counts.blocked > 0) overall = 'blocked'
  else if (counts.unverified > 0) overall = 'unverified'
  else if (counts.skipped > 0) overall = 'skipped'
  return { overall, counts }
}

export function validateReport(report) {
  assertCondition(isRecord(report), 'report must be an object')
  assertCondition(report.schemaVersion === 1, 'unsupported report schema')
  assertCondition(typeof report.generatedAt === 'string' && !Number.isNaN(Date.parse(report.generatedAt)), 'generatedAt is required')
  assertCondition(typeof report.commit === 'string' && /^[0-9a-f]{40}$/u.test(report.commit), 'commit must be a full git SHA')
  assertCondition(isRecord(report.options), 'options are required')
  assertCondition(report.options.paidModels === false, 'paid model execution must remain disabled')
  assertCondition(report.options.installDependencies === false, 'dependency installation must remain disabled')
  assertCondition(Array.isArray(report.options.selected) && report.options.selected.length > 0, 'selected checks are required')
  assertCondition(Array.isArray(report.checks) && report.checks.length > 0, 'checks are required')

  const selected = [...report.options.selected]
  assertCondition(new Set(selected).size === selected.length, 'selected checks must be unique')
  assertCondition(selected.every(id => CHECK_IDS.includes(id)), 'selected checks contain an unknown id')
  const ids = report.checks.map(check => check?.id)
  assertCondition(ids.length === selected.length && ids.every((id, index) => id === selected[index]), 'checks must match selected checks')
  assertCondition(new Set(ids).size === ids.length, 'checks must be unique')

  for (const check of report.checks) {
    assertCondition(isRecord(check), 'check must be an object')
    assertCondition(typeof check.id === 'string' && CHECK_IDS.includes(check.id), 'check id is invalid')
    assertCondition(typeof check.title === 'string' && check.title.length > 0, `${check.id} title is required`)
    assertCondition(CHECK_STATUSES.includes(check.status), `${check.id} status is invalid`)
    assertCondition(Array.isArray(check.command) && check.command.length > 0 && check.command.every(part => typeof part === 'string'), `${check.id} command is required`)
    assertCondition(check.exitCode === null || Number.isInteger(check.exitCode), `${check.id} exitCode is invalid`)
    assertCondition(Number.isSafeInteger(check.durationMs) && check.durationMs >= 0, `${check.id} durationMs is invalid`)
    assertCondition(typeof check.reason === 'string' && check.reason.length > 0, `${check.id} reason is required`)
    assertCondition(isRecord(check.evidence), `${check.id} evidence is required`)
    if (check.status === 'pass') assertCondition(check.exitCode === 0, `${check.id} pass requires exitCode 0`)
  }

  const complete = selected.length === CHECK_IDS.length && CHECK_IDS.every(id => selected.includes(id))
  const summary = summarizeChecks(report.checks, { complete })
  assertCondition(isRecord(report.counts), 'counts are required')
  assertCondition(JSON.stringify(report.counts) === JSON.stringify(summary.counts), 'counts do not match checks')
  assertCondition(report.overall === summary.overall, `overall must be ${summary.overall}`)
  return report
}

async function processCheck(context, id, title, command, args, { cwd = root, env = process.env, validate } = {}) {
  const commandParts = [command, ...args]
  if (context.dryRun) return makeCheck(id, title, commandParts, {
    status: 'skipped',
    reason: 'dry-run requested, command was not executed',
  })
  const result = await spawnCommand(command, args, { cwd, env, timeoutMs: context.timeoutMs })
  const evidence = { stdout: result.stdout, stderr: result.stderr }
  if (result.spawnError || result.exitCode === null) {
    return makeCheck(id, title, commandParts, {
      status: dependencyMissing(result) ? 'unverified' : 'fail',
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      reason: result.timedOut ? 'command timed out' : dependencyMissing(result) ? 'required executable or dependency is unavailable' : 'command could not start',
      evidence,
      details: { error: result.spawnError?.message ?? null, timedOut: result.timedOut },
    })
  }
  if (validate) {
    try {
      const verdict = await validate(result)
      return makeCheck(id, title, commandParts, {
        status: verdict.status ?? (result.exitCode === 0 ? 'pass' : 'fail'),
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        reason: verdict.reason,
        evidence,
        details: verdict.details,
      })
    } catch (error) {
      return makeCheck(id, title, commandParts, {
        status: result.exitCode === 0 ? 'fail' : dependencyMissing(result) ? 'unverified' : 'fail',
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        reason: error instanceof Error ? error.message : String(error),
        evidence,
      })
    }
  }
  return makeCheck(id, title, commandParts, {
    status: result.exitCode === 0 ? 'pass' : dependencyMissing(result) ? 'unverified' : 'fail',
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    reason: result.exitCode === 0 ? 'command completed successfully' : result.timedOut ? 'command timed out' : 'command exited non-zero',
    evidence,
    details: { signal: result.signal, timedOut: result.timedOut },
  })
}

function nodeCommand(args) {
  return [process.execPath, ...args]
}

async function listTestFiles(directory, excluded = new Set()) {
  const entries = await readdir(directory, { withFileTypes: true })
  return entries
    .filter(entry => entry.isFile() && entry.name.endsWith('.test.ts') && !excluded.has(entry.name))
    .map(entry => relative(root, join(directory, entry.name)).replaceAll('\\', '/'))
    .sort()
}

async function runFixedContext(context) {
  return processCheck(context, 'fixed-context', 'fixed context byte gates', process.execPath,
    ['--import', 'tsx/esm', '--test', 'tests/integration/fixed-context.test.ts'], {
      validate: result => ({
        reason: 'fixed-context integration tests enforce the live 7,956/5,910 byte gates',
        details: { gate: '8-tool=7956, substrate-off=5910' },
      }),
    })
}

async function runInformationBoundary(context) {
  return processCheck(context, 'information-boundary', 'information-boundary custody tests', process.execPath,
    ['--import', 'tsx/esm', '--test', 'tests/integration/information-boundary.test.ts'])
}

async function runMeshTargeted(context) {
  const unit = await listTestFiles(join(root, 'tests/unit/mesh'), new Set(['corpus.test.ts', 'v2.test.ts', 'custody.test.ts', 'custody-host.test.ts', 'custody-stream.test.ts']))
  const integration = await listTestFiles(join(root, 'tests/integration/mesh'), new Set(['team.test.ts']))
  return processCheck(context, 'mesh-targeted', 'Mesh T1-T3 and observer targeted tests', process.execPath,
    ['--import', 'tsx/esm', '--test', ...unit, ...integration], {
      env: { ...process.env, DSH_HOST_PROBES: '1' },
      validate: result => {
        const failures = failureNames(`${result.stdout}\n${result.stderr}`)
        const expected = new Set(EXPECTED_MESH_HOST_RED_TESTS)
        const onlyExpected = failures.length === expected.size && failures.every(name => expected.has(name))
        if (result.exitCode !== 0 && onlyExpected) {
          return {
            status: 'expected-host-red',
            reason: 'the seven documented T1/T2/T3 host-boundary red lights reproduced and no other targeted test failed',
            details: { failures, expectedHostRedTests: EXPECTED_MESH_HOST_RED_TESTS },
          }
        }
        if (result.exitCode === 0) return { reason: 'all targeted Mesh tests passed', details: { failures } }
        if (dependencyMissing(result)) throw new Error('Mesh fixture dependency or required host version is unavailable')
        throw new Error(`unexpected Mesh targeted failures: ${failures.join(' | ') || 'failure names were not reported'}`)
      },
    })
}

async function runBenchV1(context) {
  return processCheck(context, 'bench-v1', 'Mesh benchmark v1 dry-run', process.execPath,
    ['--import', 'tsx/esm', 'experiments/mesh/run.ts', '--plan', 'experiments/mesh/plan.json', '--dry-run'], {
      validate: result => {
        const preview = parseLastJson(result.stdout)
        assertCondition(!Object.hasOwn(preview, 'apiVersion'), 'v1 preview unexpectedly advertises v2')
        assertCondition(preview.issuedRequests === 0 && Number.isInteger(preview.runs) && preview.runs > 0, 'v1 preview is incomplete')
        assertCondition(typeof preview.sha256 === 'string' && /^[0-9a-f]{64}$/u.test(preview.sha256), 'v1 preview lacks a plan digest')
        return { reason: 'v1 schedule and zero-request dry-run validated', details: { preview } }
      },
    })
}

async function runBenchV2(context) {
  const temporary = await mkdtemp(join(tmpdir(), 'mesh-verify-v2-'))
  const planPath = join(temporary, 'plan-v2.json')
  try {
    const plan = JSON.parse(await readFile(join(root, 'experiments/mesh/plan.json'), 'utf8'))
    const v2 = {
      ...plan,
      version: 2,
      counterexampleInjection: { mode: 'external-time', atMs: 60_000 },
      questions: plan.questions.map(question => ({ ...question, clusterId: question.clusterId ?? `${question.family}-cluster` })),
    }
    await writeFile(planPath, `${JSON.stringify(v2)}\n`, 'utf8')
    return await processCheck(context, 'bench-v2', 'Mesh benchmark v2 dry-run', process.execPath,
      ['--import', 'tsx/esm', 'experiments/mesh/run.ts', '--plan', planPath, '--dry-run'], {
        validate: result => {
          const preview = parseLastJson(result.stdout)
          assertCondition(preview.apiVersion === 2, 'v2 preview does not identify apiVersion 2')
          assertCondition(preview.counterexampleInjection?.mode === 'external-time' && preview.counterexampleInjection?.atMs === 60_000,
            'v2 preview lacks the frozen external injection')
          assertCondition(preview.issuedRequests === 0, 'v2 dry-run issued requests')
          return { reason: 'v2 source-cluster and external-injection dry-run validated', details: { preview } }
        },
      })
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}

async function runEvalCorpus(context) {
  return processCheck(context, 'eval-corpus', 'offline Mesh evaluation corpus', process.execPath,
    ['--import', 'tsx/esm', '--test', 'tests/unit/mesh/corpus.test.ts'])
}

async function runLean(context) {
  const commands = [
    ['lake', ['clean']],
    ['lake', ['build']],
    ['lake', ['env', 'leanchecker', '--verbose', 'Mesh']],
    ['lake', ['env', 'leanchecker', '--fresh', '--verbose', 'Mesh']],
    ['lake', ['env', 'lean', '-DwarningAsError=true', 'Audit.lean']],
  ]
  if (context.dryRun) return makeCheck('lean', 'Lean clean/build/checker/audit', commands.flatMap(([command, args]) => [commandText([command, ...args])]), {
    status: 'skipped',
    reason: 'dry-run requested, Lean toolchain was not executed',
  })
  const outputs = []
  const startedAt = Date.now()
  for (const [command, args] of commands) {
    const result = await spawnCommand(command, args, { cwd: join(root, 'formal'), timeoutMs: context.timeoutMs })
    outputs.push({ command: [command, ...args], result })
    if (result.spawnError || result.exitCode !== 0) {
      const missing = dependencyMissing(result)
      return makeCheck('lean', 'Lean clean/build/checker/audit', commands.map(([name, values]) => commandText([name, ...values])), {
        status: missing ? 'unverified' : 'fail',
        exitCode: result.exitCode,
        durationMs: Date.now() - startedAt,
        reason: missing ? 'Lean executable or tool is unavailable' : `Lean command failed: ${commandText([command, ...args])}`,
        evidence: { stdout: result.stdout, stderr: result.stderr },
        details: { commands: outputs.map(row => ({ command: row.command, exitCode: row.result.exitCode, stdout: tail(row.result.stdout, 2_000), stderr: tail(row.result.stderr, 2_000) })) },
      })
    }
  }
  return makeCheck('lean', 'Lean clean/build/checker/audit', commands.map(([name, values]) => commandText([name, ...values])), {
    status: 'pass',
    exitCode: 0,
    durationMs: Date.now() - startedAt,
    reason: 'Lean clean, build, both leanchecker modes and Audit.lean completed',
    evidence: { stdout: outputs.map(row => row.result.stdout).join('\n'), stderr: outputs.map(row => row.result.stderr).join('\n') },
    details: { commands: outputs.map(row => ({ command: row.command, exitCode: row.result.exitCode })) },
  })
}

async function runEgressMap(context) {
  const dsh = join(context.upstreamDir, 'deepseek-harness')
  const sidebar = join(context.upstreamDir, 'DSH-better-sidebar')
  if (!context.dryRun && (!await exists(dsh) || !await exists(sidebar))) {
    return makeCheck('egress-map', 'egress map and pinned source sites', nodeCommand(['scripts/verify-mesh-egress.mjs']), {
      status: 'unverified',
      reason: 'pinned upstream source trees are unavailable',
      details: { upstreamDir: context.upstreamDir },
    })
  }
  return processCheck(context, 'egress-map', 'egress map and pinned source sites', process.execPath,
    ['scripts/verify-mesh-egress.mjs'], {
      env: { ...process.env, MESH_UPSTREAM_DIR: context.upstreamDir },
    })
}

async function exists(path) {
  try {
    await readFile(join(path, '.git', 'HEAD'), 'utf8')
    return true
  } catch {
    try {
      await readdir(path)
      return true
    } catch { return false }
  }
}

async function runCustody(context) {
  return processCheck(context, 'custody', 'Mesh custody guard unit tests', process.execPath,
    ['--import', 'tsx/esm', '--test',
      'tests/unit/mesh/custody.test.ts',
      'tests/unit/mesh/custody-host.test.ts',
      'tests/unit/mesh/custody-stream.test.ts'])
}

function failureNames(output) {
  const names = []
  for (const line of output.split(/\r?\n/u)) {
    const match = /^not ok \d+ - (.+?)(?:\s+#.*)?$/u.exec(line.trim())
    const unicodeMatch = /^✖ (.+?) \(/u.exec(line.trim())
    if (match) names.push(match[1].trim())
    else if (unicodeMatch) names.push(unicodeMatch[1].trim())
  }
  return [...new Set(names)]
}

async function runT4(context) {
  return processCheck(context, 't4-host-redlights', 'T4 Team and host red-light verification', process.execPath,
    ['--import', 'tsx/esm', '--test', 'tests/integration/mesh/team.test.ts'], {
      env: { ...process.env, DSH_HOST_PROBES: '1' },
      validate: result => {
        const output = `${result.stdout}\n${result.stderr}`
        const failures = failureNames(output)
        const expected = new Set(EXPECTED_T4_HOST_RED_TESTS)
        const onlyExpected = failures.length === expected.size && failures.every(name => expected.has(name))
        if (result.exitCode !== 0 && onlyExpected) {
          return {
            status: 'expected-host-red',
            reason: 'the three documented host-boundary red lights reproduced and no other T4 test failed',
            details: { failures, expectedHostRedTests: EXPECTED_T4_HOST_RED_TESTS },
          }
        }
        if (result.exitCode === 0) return { reason: 'all T4 tests passed, including the formerly documented host boundaries', details: { failures } }
        if (dependencyMissing(result)) throw new Error('T4 fixture dependency or required host version is unavailable')
        throw new Error(`unexpected T4 failures: ${failures.join(' | ') || 'failure names were not reported'}`)
      },
    })
}

async function runFullTests(context) {
  return processCheck(context, 'full-tests', 'full server and client test command', npmExecutable(), ['test'], {
    validate: result => {
      const output = `${result.stdout}\n${result.stderr}`
      if (result.exitCode === 0) return { reason: 'npm test completed successfully' }
      if (dependencyMissing(result)) return { status: 'unverified', reason: 'required test dependency or package version is unavailable' }
      const knownIssues = []
      if (/full-feedback-(?:live|bounded)-20261005|historical.*archive|历史归档/iu.test(output)) knownIssues.push('historical-archive-difference')
      if (/claims-audit\.test\.ts|audit must embed one JSON block/iu.test(output)) knownIssues.push('claims-audit-evidence-fixture')
      if (/simplification-host-failure\.test\.ts/iu.test(output)) knownIssues.push('simplification-host-failure-fixture')
      if (/tests\\integration\\stop\.test\.ts|tests\/integration\/stop\.test\.ts/iu.test(output)) knownIssues.push('root-stop-test-failure')
      const failures = failureNames(output)
      return {
        status: 'fail',
        reason: knownIssues.length > 0 ? `full test command exited non-zero with known conditions: ${knownIssues.join(', ')}` : 'full test command exited non-zero',
        details: { knownIssues, failures },
      }
    },
  })
}

async function runTypecheck(context) {
  return processCheck(context, 'typecheck', 'TypeScript typecheck', npmExecutable(), ['run', 'typecheck'])
}

async function runBuild(context) {
  return processCheck(context, 'build', 'production build', npmExecutable(), ['run', 'build'])
}

async function runClient(context) {
  return processCheck(context, 'client', 'client test suite', npmExecutable(), ['run', 'test:client'])
}

async function runGitDiff(context) {
  return processCheck(context, 'git-diff', 'working-tree diff check', 'git', ['diff', '--check'], {
    validate: async result => {
      assertCondition(result.exitCode === 0, 'git diff --check found whitespace errors')
      const status = await spawnCommand('git', ['status', '--short'], { cwd: root, timeoutMs: context.timeoutMs })
      return { reason: 'git diff --check passed', details: { status: status.stdout.trim().split(/\r?\n/u).filter(Boolean) } }
    },
  })
}

async function runPocPatch(context) {
  const command = ['git', 'read-tree', EXPECTED_POC_BASE, '&&', 'git', 'apply', '--cached', '--check']
  if (context.dryRun) return makeCheck('poc-patch', 'atomic-turn POC patch hash and applicability', command, {
    status: 'skipped',
    reason: 'dry-run requested, patch was not inspected against an upstream tree',
  })
  const patchPath = join(root, 'upstream-patches', 'dsh-atomic-turn.patch')
  const target = join(context.upstreamDir, 'deepseek-harness')
  let patch
  try {
    patch = await readFile(patchPath)
  } catch (error) {
    return makeCheck('poc-patch', 'atomic-turn POC patch hash and applicability', command, {
      status: 'fail', reason: `POC patch is unreadable: ${error instanceof Error ? error.message : String(error)}`,
    })
  }
  const normalized = normalizedPatchBytes(patch)
  const actualHash = digest(normalized)
  if (!await exists(target)) {
    return makeCheck('poc-patch', 'atomic-turn POC patch hash and applicability', command, {
      status: 'unverified',
      reason: 'pinned upstream target tree is unavailable for applicability check',
      details: { expectedHash: EXPECTED_POC_HASH, actualHash, upstreamDir: context.upstreamDir },
    })
  }
  const headResult = await spawnCommand('git', ['-C', target, 'rev-parse', 'HEAD'], { timeoutMs: context.timeoutMs })
  const targetHead = headResult.stdout.trim()
  if (headResult.exitCode !== 0 || targetHead !== EXPECTED_POC_BASE) {
    return makeCheck('poc-patch', 'atomic-turn POC patch hash and applicability', command, {
      status: 'unverified',
      exitCode: headResult.exitCode,
      durationMs: headResult.durationMs,
      reason: `upstream target is not the frozen POC base ${EXPECTED_POC_BASE}`,
      evidence: { stdout: headResult.stdout, stderr: headResult.stderr },
      details: { expectedHash: EXPECTED_POC_HASH, actualHash, targetHead },
    })
  }
  const temporary = await mkdtemp(join(tmpdir(), 'mesh-verify-patch-'))
  const normalizedPath = join(temporary, 'dsh-atomic-turn.patch')
  const indexPath = join(temporary, 'index')
  try {
    await writeFile(normalizedPath, normalized)
    const env = { ...process.env, GIT_INDEX_FILE: indexPath }
    const readTree = await spawnCommand('git', ['-C', target, 'read-tree', EXPECTED_POC_BASE], { env, timeoutMs: context.timeoutMs })
    const apply = readTree.exitCode === 0
      ? await spawnCommand('git', ['-C', target, 'apply', '--cached', '--check', '--whitespace=nowarn', normalizedPath], { env, timeoutMs: context.timeoutMs })
      : readTree
    const hashMatches = actualHash === EXPECTED_POC_HASH
    const applicable = readTree.exitCode === 0 && apply.exitCode === 0
    const status = hashMatches && applicable ? 'pass' : 'fail'
    return makeCheck('poc-patch', 'atomic-turn POC patch hash and applicability', command, {
      status,
      exitCode: apply.exitCode,
      durationMs: readTree.durationMs + apply.durationMs,
      reason: status === 'pass' ? 'normalized patch hash matches the frozen POC and git apply --cached --check passed' :
        `POC patch validation failed${hashMatches ? '' : ' because the normalized SHA-256 mismatched'}${applicable ? '' : ' because applicability failed'}`,
      evidence: { stdout: `${readTree.stdout}\n${apply.stdout}`, stderr: `${readTree.stderr}\n${apply.stderr}` },
      details: { expectedHash: EXPECTED_POC_HASH, actualHash, targetHead, hashMatches, applicable, readTreeExitCode: readTree.exitCode, applyExitCode: apply.exitCode },
    })
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}

function parseArgs(argv) {
  const values = new Map()
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (!token.startsWith('--')) throw new Error(`unexpected argument ${token}`)
    const key = token.slice(2)
    const next = argv[index + 1]
    if (next === undefined || next.startsWith('--')) values.set(key, 'true')
    else { values.set(key, next); index += 1 }
  }
  const only = values.get('only')
  const selected = only === undefined ? [...CHECK_IDS] : only.split(',').map(value => value.trim()).filter(Boolean)
  assertCondition(selected.length > 0 && new Set(selected).size === selected.length, '--only must list unique check ids')
  assertCondition(selected.every(id => CHECK_IDS.includes(id)), '--only contains an unknown check id')
  const timeoutMs = values.has('timeout-ms') ? Number(values.get('timeout-ms')) : DEFAULT_TIMEOUT_MS
  assertCondition(Number.isSafeInteger(timeoutMs) && timeoutMs > 0, '--timeout-ms must be a positive integer')
  return {
    dryRun: values.get('dry-run') === 'true',
    selected,
    timeoutMs,
    out: values.get('out') ?? '.scratch/mesh-verify/latest.json',
    upstreamDir: resolve(values.get('upstream-dir') ?? process.env.MESH_UPSTREAM_DIR ?? join(root, 'upstream')),
  }
}

const runners = {
  'fixed-context': runFixedContext,
  'information-boundary': runInformationBoundary,
  'mesh-targeted': runMeshTargeted,
  'bench-v1': runBenchV1,
  'bench-v2': runBenchV2,
  'eval-corpus': runEvalCorpus,
  lean: runLean,
  'egress-map': runEgressMap,
  custody: runCustody,
  't4-host-redlights': runT4,
  'full-tests': runFullTests,
  typecheck: runTypecheck,
  build: runBuild,
  client: runClient,
  'git-diff': runGitDiff,
  'poc-patch': runPocPatch,
}

async function gitHead() {
  const result = await spawnCommand('git', ['rev-parse', 'HEAD'], { cwd: root, timeoutMs: 30_000 })
  return result.exitCode === 0 && /^[0-9a-f]{40}$/u.test(result.stdout.trim()) ? result.stdout.trim() : null
}

export async function runVerification(options) {
  const context = { ...options, root }
  const checks = []
  for (const id of options.selected) checks.push(await runners[id](context))
  const complete = options.selected.length === CHECK_IDS.length && CHECK_IDS.every(id => options.selected.includes(id))
  const summary = summarizeChecks(checks, { complete })
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    commit: await gitHead(),
    options: {
      dryRun: options.dryRun,
      selected: options.selected,
      timeoutMs: options.timeoutMs,
      upstreamDir: options.upstreamDir,
      paidModels: false,
      installDependencies: false,
      writeArchives: false,
    },
    checks,
    counts: summary.counts,
    overall: summary.overall,
  }
  validateReport(report)
  const outputPath = resolve(root, options.out)
  await mkdir(dirname(outputPath), { recursive: true })
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  return { report, outputPath }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const { report, outputPath } = await runVerification(options)
  console.log(JSON.stringify({ output: outputPath, overall: report.overall, counts: report.counts }, null, 2))
  if (report.overall !== 'pass') process.exitCode = 1
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main()
