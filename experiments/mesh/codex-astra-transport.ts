import { spawn, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import type { ModelClient as ArmS } from './astra-arm-s.ts'

const model = 'ccs-pirte-copy/gpt-6.3-astra'
const count = z.int().nonnegative()
const meter = z.object({
  input_tokens: count, cached_input_tokens: count, cache_write_input_tokens: count,
  output_tokens: count, reasoning_output_tokens: count,
})

function decode(stdout: string) {
  let text: string | undefined
  let usage: z.infer<typeof meter> | undefined
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue
    const { type, item, usage: raw } = JSON.parse(line)
    if (type === 'turn.failed' || type === 'error' || usage) throw new Error()
    // Codex may emit an error item before a successful turn. Only take assistant text.
    if (type === 'item.completed' && item.type === 'agent_message') text = item.text
    if (type === 'turn.completed') usage = meter.parse(raw)
  }
  if (!usage || typeof text !== 'string' || !text.trim()) throw new Error()
  const { input_tokens: inputTokens, cached_input_tokens: cacheReadTokens, cache_write_input_tokens: cacheWriteTokens,
    output_tokens: outputTokens, reasoning_output_tokens: reasoningTokens } = usage
  if (!inputTokens || !outputTokens || cacheReadTokens + cacheWriteTokens > inputTokens ||
      reasoningTokens > outputTokens) throw new Error()
  return { text, usage: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens } }
}

type Options = {
  concurrency?: number
  timeoutMs?: number
  executable?: string
  spawn?: (file: string, args: string[], options: SpawnOptionsWithoutStdio) => ChildProcessWithoutNullStreams
}
type Request = { prompt: string, signal?: AbortSignal, timeoutMs?: number, model?: typeof model, reasoning?: 'max' }

/** Share one instance across cells and adapters. The deadline includes FIFO wait time. */
export function createCodexAstraTransport({
  concurrency = 8, timeoutMs = 120_000, executable = process.env.CODEX_APP_RUNTIME_CLI_PATH ?? 'codex',
  spawn: launch = spawn,
}: Options = {}) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) throw new Error('invalid-concurrency')
  const queue = new Set<() => void>()
  let free = concurrency

  async function acquire(signal: AbortSignal) {
    signal.throwIfAborted()
    if (free) {
      free--
      return
    }
    await new Promise<void>((resolve, reject) => {
      const cancel = () => {
        queue.delete(grant)
        reject()
      }
      const grant = () => {
        signal.removeEventListener('abort', cancel)
        resolve()
      }
      queue.add(grant)
      signal.addEventListener('abort', cancel, { once: true })
    })
  }

  async function send(request: Request) {
    const start = performance.now()
    const ms = Math.min(timeoutMs, request.timeoutMs ?? timeoutMs)
    if (!Number.isInteger(ms) || ms < 1 || ms > 2_147_483_647) throw new Error('astra-timeout')
    const deadline = AbortSignal.timeout(ms)
    const signal = request.signal ? AbortSignal.any([request.signal, deadline]) : deadline
    try {
      if (request.model !== undefined && request.model !== model ||
          request.reasoning !== undefined && request.reasoning !== 'max') throw new Error()
      await acquire(signal)
      try {
        signal.throwIfAborted()
        using cwd = mkdtempDisposableSync(join(tmpdir(), 'codex-astra-'))
        const child = launch(executable, [
          'exec', '--json', '--model', model, '--effort', 'max', '--ephemeral', '--sandbox', 'read-only',
          '--skip-git-repo-check', '--no-subagents', '--no-read-memories', '--web-search', 'disabled',
          '--disable', 'shell_tool', '--disable', 'hooks', '-',
        ], { cwd: cwd.path, windowsHide: true })
        const kill = () => {
          child.kill('SIGKILL')
          // A helper can inherit the pipes and delay 'close' after the CLI exits.
          child.stdin.destroy()
          child.stdout.destroy()
          child.stderr.destroy()
        }
        signal.addEventListener('abort', kill, { once: true })
        try {
          const closed = once(child, 'close')
          let stdout = ''
          child.stderr.resume()
          child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
          child.stdin.on('error', kill).end(request.prompt)
          const [code] = await closed
          if (code !== 0 || signal.aborted) throw new Error()
          return { status: 'ok' as const, ...decode(stdout), costMicroUsd: null,
            elapsedMs: Math.floor(performance.now() - start) }
        } finally {
          signal.removeEventListener('abort', kill)
        }
      } finally {
        const next = queue.values().next().value
        if (next) {
          queue.delete(next)
          next()
        } else free++
      }
    } catch {
      if (request.signal?.aborted) throw new Error('astra-aborted')
      if (deadline.aborted) throw new Error('astra-timeout')
      throw new Error('astra-transport-failed')
    }
  }

  const armS: ArmS = ({ system, input, timeoutMs, model, reasoning }, signal) =>
    send({ prompt: system + '\n\n' + input, timeoutMs, signal, model, reasoning })

  // Reservation bounds come from the runner. Never infer prices or cap the observed meter.
  function runner({ maxInputTokens, maxOutputTokens }: { maxInputTokens: number, maxOutputTokens: number }) {
    return { quote: () => ({ maxInputTokens, maxOutputTokens, maxCostMicroUsd: null }), send }
  }
  return { send, armS, runner }
}
