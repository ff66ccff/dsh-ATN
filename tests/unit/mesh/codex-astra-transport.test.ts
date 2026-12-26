import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { ModelClient as ArmS } from '../../../experiments/mesh/astra-arm-s.ts'
import type { ModelClient as Runner } from '../../../experiments/mesh/live-runner.ts'
import { createCodexAstraTransport } from '../../../experiments/mesh/codex-astra-transport.ts'

const route = { model: 'ccs-pirte-copy/gpt-6.3-astra', reasoning: 'max' } as const

// Exercise real pipes, exit codes and process cancellation without calling Codex.
const script = `
  let prompt = ''
  process.stdin.setEncoding('utf8').on('data', s => prompt += s).on('end', () => {
    if (prompt === 'hang') return setInterval(() => {}, 1000)
    if (prompt === 'exit') { console.error('private-error'); process.exitCode = 1; return }
    const log = event => console.log(JSON.stringify(event))
    log({ type: 'item.completed', item: { type: 'error', message: 'private-warning' } })
    log({ type: 'turn.started' })
    log({ type: 'item.completed', item: { type: 'agent_message', text: 'interim' } })
    log({ type: 'item.completed', item: { type: 'agent_message', text: prompt } })
    if (prompt === 'malformed') return console.log('private-malformed')
    if (prompt === 'failed') return log({ type: 'turn.failed', error: 'private-error' })
    if (prompt === 'truncated') return
    const usage = {
      input_tokens: 8438, cached_input_tokens: 30, cache_write_input_tokens: 11,
      output_tokens: 7, reasoning_output_tokens: 2,
    }
    if (prompt === 'invalid') usage.output_tokens = -1
    log({ type: 'turn.completed', usage })
  })
`

function fake() {
  const starts: string[][] = []
  const transport = createCodexAstraTransport({
    spawn(_file, args, options) {
      starts.push(args)
      return spawn(process.execPath, ['-e', script], options)
    },
  })
  return { transport, starts }
}

test('runner and S share fixed Astra max, stdin, final text, inclusive usage and null cost', async () => {
  const { transport, starts } = fake()
  const bounds = { maxInputTokens: 9000, maxOutputTokens: 100 }
  const runner: Runner = transport.runner(bounds)
  const armS: ArmS = transport.armS
  const signal = new AbortController().signal
  const request = { ...route, prompt: '私密输入', kind: 'main', attempt: 1, idempotencyKey: 'key' } as const
  assert.deepEqual(runner.quote(request), { ...bounds, maxCostMicroUsd: null })
  const result = await transport.send({ ...request, signal })
  assert.equal(result.status, 'ok')
  assert.equal(result.text, request.prompt)
  assert.equal(result.costMicroUsd, null)
  assert.deepEqual(result.usage, {
    inputTokens: 8438, outputTokens: 7, cacheReadTokens: 30, cacheWriteTokens: 11, reasoningTokens: 2,
  })
  assert.ok(Number.isSafeInteger(result.elapsedMs) && result.elapsedMs >= 0)
  const reply = await armS({ ...route, system: '指令', input: '{}', timeoutMs: 5000, remainingTokens: 9000 }, signal)
  assert.equal(reply.text, '指令\n\n{}')
  assert.equal(starts.length, 2)
  for (const args of starts) {
    assert.deepEqual(args.slice(0, 6), ['exec', '--json', '--model', route.model, '--effort', 'max'])
    assert.equal(args.at(-1), '-')
    assert.doesNotMatch(args.join(' '), /私密输入|指令/)
  }
})

test('CLI, JSONL and usage failures never echo private content or return partial text', async () => {
  const { transport } = fake()
  for (const prompt of ['exit', 'failed', 'malformed', 'truncated', 'invalid']) {
    await assert.rejects(transport.send({ prompt }), { message: 'astra-transport-failed' })
  }
})

test('abort closes inherited pipes without waiting for a helper after the CLI exits', async () => {
  const stop = new AbortController()
  const helper = `
    const pulse = setInterval(() => process.stdout.write('.'), 25)
    process.stdout.on('error', () => clearInterval(pulse))
    setTimeout(() => clearInterval(pulse), 2500).unref()
  `
  const launcher = `
    require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(helper)}], {
      cwd: require('node:os').tmpdir(), detached: true, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'],
    })
  `
  let exitedAt = 0
  const transport = createCodexAstraTransport({
    spawn(_file, _args, options) {
      const child = spawn(process.execPath, ['-e', launcher], options)
      child.stdout.once('data', () => stop.abort())
      child.once('exit', () => { exitedAt = performance.now() })
      return child
    },
  })
  await assert.rejects(transport.send({ prompt: 'hang', signal: stop.signal }), { message: 'astra-aborted' })
  assert.ok(exitedAt > 0, 'the physical slot must be held until the CLI exits')
  assert.ok(performance.now() - exitedAt < 1000, 'inherited pipes kept the transport open after exit')
})

test('eight physical slots, queued timeout and abort, running cancellation and permit recovery', async () => {
  const { transport, starts } = fake()
  const active = new AbortController()
  const running = Array.from({ length: 8 }, () =>
    assert.rejects(transport.send({ prompt: 'hang', signal: active.signal }), { message: 'astra-aborted' }))
  try {
    await setImmediate()
    assert.equal(starts.length, 8)
    const queued = new AbortController()
    const waiting = transport.send({ prompt: 'never', signal: queued.signal })
    queued.abort(new Error('private-reason'))
    await assert.rejects(waiting, { message: 'astra-aborted' })
    await assert.rejects(transport.send({ prompt: 'never', timeoutMs: 30 }), { message: 'astra-timeout' })
    assert.equal(starts.length, 8)
  } finally {
    active.abort()
    await Promise.all(running)
  }
  await assert.rejects(transport.send({ prompt: 'hang', timeoutMs: 50 }), { message: 'astra-timeout' })
  assert.equal((await transport.send({ prompt: 'again' })).text, 'again')
  assert.equal(starts.length, 10)
})
