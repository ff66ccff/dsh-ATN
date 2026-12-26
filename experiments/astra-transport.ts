import { spawn } from 'node:child_process'

export const ASTRA_MODEL = 'ccs-pirte-copy/gpt-6.3-astra'
export const ASTRA_REASONING_EFFORT = 'max' as const
export const DEFAULT_ASTRA_MAX_CONCURRENCY = 8
export const DEFAULT_ASTRA_TIMEOUT_MS = 180_000

export type AstraReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra' | 'persistent'
export type AstraResultStatus = 'succeeded' | 'failed' | 'timed-out' | 'aborted'
export type AstraErrorCode = 'timeout' | 'aborted' | 'spawn-error' | 'invalid-jsonl' | 'process-exit'

export interface AstraRequest {
  readonly id: string
  readonly prompt: string
  readonly cwd?: string
  readonly model?: string
  readonly reasoningEffort?: AstraReasoningEffort
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}

export interface CodexRunResult {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number | null
  readonly signal: string | null
}

export interface CodexRunContext {
  readonly id: string
  readonly prompt: string
  readonly model: string
  readonly reasoningEffort: AstraReasoningEffort
  readonly cwd: string
  readonly args: readonly string[]
  readonly signal: AbortSignal
}

export type CodexRunner = (context: CodexRunContext) => Promise<CodexRunResult>

export interface AstraUsage {
  readonly inputTokens: number | null
  readonly cachedInputTokens: number | null
  readonly cacheWriteInputTokens: number | null
  readonly outputTokens: number | null
  readonly reasoningOutputTokens: number | null
  readonly totalTokens: number | null
  readonly knownInputPlusOutputTokens: number | null
  readonly source: 'codex.exec'
}

export interface AstraCostUnknown {
  readonly status: 'unknown'
  readonly reason: 'No provider-reported cost or matching price entry'
}

export interface AstraError {
  readonly code: AstraErrorCode
  readonly message: string
  readonly retryable: boolean
}

export interface AstraResult {
  readonly requestId: string
  readonly status: AstraResultStatus
  readonly model: string
  readonly reasoningEffort: AstraReasoningEffort
  readonly startedAt: string
  readonly endedAt: string
  readonly latencyMs: number
  readonly jsonLines: number
  readonly eventTypes: readonly string[]
  readonly output: string | null
  readonly stderr: string
  readonly usage: AstraUsage | null
  readonly cost: AstraCostUnknown
  readonly error: AstraError | null
}

export interface AstraTransportOptions {
  readonly runner?: CodexRunner
  readonly maxConcurrency?: number
  readonly timeoutMs?: number
  readonly model?: string
  readonly reasoningEffort?: AstraReasoningEffort
  readonly cwd?: string
  readonly codexCommand?: string
}

const REDACTED = '<REDACTED>'
const SECRET_KEY = /(?:api[_-]?key|token|secret|password|credential|authorization|bearer|private[_-]?key)/i

export function redactSecrets(value: unknown): unknown {
  if (typeof value === 'string') return redactText(value)
  if (Array.isArray(value)) return value.map(item => redactSecrets(item))
  if (value !== null && typeof value === 'object') {
    const output: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) output[key] = SECRET_KEY.test(key) ? REDACTED : redactSecrets(item)
    return output
  }
  return value
}

function redactText(value: string): string {
  return value
    .replace(/(Bearer\s+)[^\s,;]+/gi, `$1${REDACTED}`)
    .replace(/(api[_-]?key|token|secret|password|credential)(\s*[=:]\s*)[^\s,;]+/gi, `$1$2${REDACTED}`)
}

function isPositiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function pickNumber(value: Record<string, unknown>, ...keys: string[]): number | null {
  for (const key of keys) {
    const candidate = asNumber(value[key])
    if (candidate !== null) return candidate
  }
  return null
}

function parseJsonl(stdout: string): { events: Record<string, unknown>[]; malformed: boolean } {
  const events: Record<string, unknown>[] = []
  let malformed = false
  for (const line of stdout.split(/\r?\n/).map(value => value.trim()).filter(Boolean)) {
    try {
      const event: unknown = JSON.parse(line)
      if (event === null || typeof event !== 'object' || Array.isArray(event)) malformed = true
      else events.push(event as Record<string, unknown>)
    } catch {
      malformed = true
    }
  }
  return { events, malformed }
}

function extractOutput(events: readonly Record<string, unknown>[]): string | null {
  let output: string | null = null
  for (const event of events) {
    const item = event.item
    if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
      const itemObject = item as Record<string, unknown>
      if (itemObject.type === 'agent_message' && typeof itemObject.text === 'string') output = itemObject.text
    }
  }
  return output === null ? null : redactText(output)
}

function extractUsage(events: readonly Record<string, unknown>[]): AstraUsage | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const candidate = events[index]!.usage
    if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) continue
    const usage = candidate as Record<string, unknown>
    const inputTokens = pickNumber(usage, 'input_tokens', 'inputTokens')
    const cachedInputTokens = pickNumber(usage, 'cached_input_tokens', 'cachedInputTokens', 'cache_read_input_tokens', 'cacheReadInputTokens')
    const cacheWriteInputTokens = pickNumber(usage, 'cache_write_input_tokens', 'cacheWriteInputTokens')
    const outputTokens = pickNumber(usage, 'output_tokens', 'outputTokens')
    const reasoningOutputTokens = pickNumber(usage, 'reasoning_output_tokens', 'reasoningOutputTokens')
    const totalTokens = pickNumber(usage, 'total_tokens', 'totalTokens')
    if ([inputTokens, cachedInputTokens, cacheWriteInputTokens, outputTokens, reasoningOutputTokens, totalTokens].every(value => value === null)) continue
    return {
      inputTokens,
      cachedInputTokens,
      cacheWriteInputTokens,
      outputTokens,
      reasoningOutputTokens,
      totalTokens,
      knownInputPlusOutputTokens: inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null,
      source: 'codex.exec',
    }
  }
  return null
}

function error(code: AstraErrorCode, message: string, retryable: boolean): AstraError {
  return { code, message: redactText(message), retryable }
}

export function buildCodexArgs(request: Pick<AstraRequest, 'prompt' | 'cwd' | 'model' | 'reasoningEffort'>): readonly string[] {
  const cwd = request.cwd ?? process.cwd()
  const model = request.model ?? ASTRA_MODEL
  const reasoningEffort = request.reasoningEffort ?? ASTRA_REASONING_EFFORT
  return [
    'exec',
    '--json',
    '--ephemeral',
    '--no-subagents',
    '--skip-git-repo-check',
    '--sandbox', 'read-only',
    '--color', 'never',
    '--cd', cwd,
    '--model', model,
    '--config', `model_reasoning_effort=${reasoningEffort}`,
    request.prompt,
  ]
}

export function createCodexRunner(command = process.platform === 'win32' ? 'codex.exe' : 'codex'): CodexRunner {
  return context => new Promise<CodexRunResult>((resolve, reject) => {
    if (context.signal.aborted) {
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      return
    }
    const child = spawn(command, context.args, { cwd: context.cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (callback: () => void): void => {
      if (settled) return
      settled = true
      context.signal.removeEventListener('abort', abort)
      callback()
    }
    const abort = (): void => {
      if (!settled) child.kill()
    }
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.once('error', childError => finish(() => reject(childError)))
    child.once('close', (exitCode, signal) => finish(() => resolve({ stdout, stderr, exitCode, signal })))
    context.signal.addEventListener('abort', abort, { once: true })
  })
}

export class AstraTransport {
  readonly #runner: CodexRunner
  readonly #maxConcurrency: number
  readonly #timeoutMs: number
  readonly #model: string
  readonly #reasoningEffort: AstraReasoningEffort
  readonly #cwd: string

  constructor(options: AstraTransportOptions = {}) {
    const maxConcurrency = options.maxConcurrency ?? DEFAULT_ASTRA_MAX_CONCURRENCY
    const timeoutMs = options.timeoutMs ?? DEFAULT_ASTRA_TIMEOUT_MS
    if (!isPositiveInteger(maxConcurrency)) throw new TypeError('maxConcurrency must be a positive integer')
    if (!isPositiveInteger(timeoutMs)) throw new TypeError('timeoutMs must be a positive integer')
    this.#runner = options.runner ?? createCodexRunner(options.codexCommand)
    this.#maxConcurrency = maxConcurrency
    this.#timeoutMs = timeoutMs
    this.#model = options.model ?? ASTRA_MODEL
    this.#reasoningEffort = options.reasoningEffort ?? ASTRA_REASONING_EFFORT
    this.#cwd = options.cwd ?? process.cwd()
  }

  async runBatch(requests: readonly AstraRequest[]): Promise<AstraResult[]> {
    const results = new Array<AstraResult>(requests.length)
    let next = 0
    const worker = async (): Promise<void> => {
      while (true) {
        const index = next
        next += 1
        const request = requests[index]
        if (request === undefined) return
        results[index] = await this.run(request)
      }
    }
    await Promise.all(Array.from({ length: Math.min(this.#maxConcurrency, requests.length) }, () => worker()))
    return results
  }

  async run(request: AstraRequest): Promise<AstraResult> {
    if (request.id.length === 0) throw new TypeError('request id must not be empty')
    if (request.prompt.length === 0) throw new TypeError('request prompt must not be empty')
    const model = request.model ?? this.#model
    const reasoningEffort = request.reasoningEffort ?? this.#reasoningEffort
    const cwd = request.cwd ?? this.#cwd
    const started = Date.now()
    const startedAt = new Date(started).toISOString()
    const timeoutController = new AbortController()
    const timeout = setTimeout(() => timeoutController.abort(), request.timeoutMs ?? this.#timeoutMs)
    const signal = request.signal === undefined
      ? timeoutController.signal
      : AbortSignal.any([timeoutController.signal, request.signal])
    const base = (overrides: Partial<AstraResult>): AstraResult => ({
      requestId: request.id,
      status: 'failed',
      model,
      reasoningEffort,
      startedAt,
      endedAt: new Date().toISOString(),
      latencyMs: Date.now() - started,
      jsonLines: 0,
      eventTypes: [],
      output: null,
      stderr: '',
      usage: null,
      cost: { status: 'unknown', reason: 'No provider-reported cost or matching price entry' },
      error: null,
      ...overrides,
    })
    try {
      const runResult = await this.#runner({
        id: request.id,
        prompt: request.prompt,
        model,
        reasoningEffort,
        cwd,
        args: buildCodexArgs({ prompt: request.prompt, cwd, model, reasoningEffort }),
        signal,
      })
      const parsed = parseJsonl(runResult.stdout)
      const eventTypes = parsed.events.flatMap(event => typeof event.type === 'string' ? [event.type] : [])
      const stderr = redactText(runResult.stderr).trim()
      if (parsed.malformed) return base({ status: 'failed', jsonLines: parsed.events.length, eventTypes, stderr, error: error('invalid-jsonl', 'Codex emitted malformed JSONL', false) })
      if (runResult.exitCode !== 0) {
        const suffix = runResult.exitCode === null ? 'terminated by signal' : `exited with code ${runResult.exitCode}`
        return base({ status: 'failed', jsonLines: parsed.events.length, eventTypes, output: extractOutput(parsed.events), stderr, usage: extractUsage(parsed.events), error: error('process-exit', `Codex ${suffix}`, true) })
      }
      return base({ status: 'succeeded', jsonLines: parsed.events.length, eventTypes, output: extractOutput(parsed.events), stderr, usage: extractUsage(parsed.events) })
    } catch (caught) {
      const timedOut = timeoutController.signal.aborted
      const externallyAborted = request.signal?.aborted ?? false
      if (timedOut) return base({ status: 'timed-out', error: error('timeout', 'Request timed out', true) })
      if (externallyAborted || signal.aborted) return base({ status: 'aborted', error: error('aborted', 'Request aborted', true) })
      const message = caught instanceof Error ? caught.message : String(caught)
      return base({ status: 'failed', error: error('spawn-error', message, true) })
    } finally {
      clearTimeout(timeout)
    }
  }
}

export function serializeAstraJsonl(result: AstraResult): string {
  return `${JSON.stringify(redactSecrets(result))}\n`
}
