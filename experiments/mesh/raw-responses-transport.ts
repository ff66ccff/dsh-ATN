import { z } from 'zod'
import type { ModelClient as ArmS } from './astra-arm-s.ts'
import type { ModelClient as Runner } from './live-runner.ts'

const defaultEndpoint = 'http://127.0.0.1:15720/v1/responses'
const model = 'ccs-pirte-copy/gpt-6.3-astra'
const count = z.int().nonnegative()
const usageSchema = z.object({
  input_tokens: count,
  output_tokens: count,
  input_tokens_details: z.object({ cached_tokens: count }).partial().optional(),
  output_tokens_details: z.object({ reasoning_tokens: count }).partial().optional(),
})

type RawUsage = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  reasoningTokens: number
}

export type RawResponsesRequest = {
  prompt: string
  signal?: AbortSignal
  timeoutMs?: number
  maxOutputTokens?: number
  model?: typeof model
  reasoning?: 'max'
}

export type RawResponsesResult = {
  status: 'ok'
  text: string
  usage: RawUsage
  costMicroUsd: null
  elapsedMs: number
}

type Options = {
  endpoint?: string
  concurrency?: number
  timeoutMs?: number
  fetch?: typeof globalThis.fetch
}

function parseUsage(value: unknown): RawUsage {
  const usage = usageSchema.parse(value)
  return {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheReadTokens: usage.input_tokens_details?.cached_tokens ?? 0,
    reasoningTokens: usage.output_tokens_details?.reasoning_tokens ?? 0,
  }
}

async function parseSse(body: ReadableStream<Uint8Array>): Promise<{ text: string, usage: RawUsage }> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let text = ''
  let usage: RawUsage | undefined
  let complete = false
  const dataLines: string[] = []

  function consumeData() {
    if (!dataLines.length) return
    const data = dataLines.join('\n')
    dataLines.length = 0
    if (data === '[DONE]') return
    const event = JSON.parse(data) as {
      type?: unknown
      delta?: unknown
      response?: { usage?: unknown, status?: unknown }
      error?: unknown
    }
    if (event.type === 'error' || event.type === 'response.failed') throw new Error()
    if (event.type === 'response.output_text.delta') {
      if (typeof event.delta !== 'string') throw new Error()
      text += event.delta
    }
    if (event.type === 'response.completed') {
      if (event.response?.status !== undefined && event.response.status !== 'completed') throw new Error()
      usage = parseUsage(event.response?.usage)
    }
  }

  function consumeLines(final: boolean) {
    for (;;) {
      const end = buffer.indexOf('\n')
      if (end < 0) break
      let line = buffer.slice(0, end)
      buffer = buffer.slice(end + 1)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      if (!line) consumeData()
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
    }
    if (final) {
      if (buffer) {
        const line = buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer
        if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
        buffer = ''
      }
      consumeData()
    }
  }

  try {
    for (;;) {
      const next = await reader.read()
      buffer += decoder.decode(next.value, { stream: !next.done })
      consumeLines(Boolean(next.done))
      if (next.done) break
    }
    if (!usage || !text) throw new Error()
    complete = true
    return { text, usage }
  } finally {
    if (!complete) await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

export function createAstraRawResponsesTransport({
  endpoint = defaultEndpoint,
  concurrency = 8,
  timeoutMs = 120_000,
  fetch: requestFetch = globalThis.fetch,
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
      const grant = () => {
        queue.delete(grant)
        signal.removeEventListener('abort', cancel)
        resolve()
      }
      const cancel = () => {
        queue.delete(grant)
        reject()
      }
      queue.add(grant)
      signal.addEventListener('abort', cancel, { once: true })
    })
  }

  async function send(request: RawResponsesRequest): Promise<RawResponsesResult> {
    const startedAt = performance.now()
    const requestTimeout = Math.min(timeoutMs, request.timeoutMs ?? timeoutMs)
    if (!Number.isInteger(requestTimeout) || requestTimeout < 1 || requestTimeout > 2_147_483_647) {
      throw new Error('astra-timeout')
    }
    const deadline = AbortSignal.timeout(requestTimeout)
    const signal = request.signal ? AbortSignal.any([request.signal, deadline]) : deadline

    try {
      if (request.model !== undefined && request.model !== model ||
          request.reasoning !== undefined && request.reasoning !== 'max' ||
          typeof request.prompt !== 'string') throw new Error()
      if (request.maxOutputTokens !== undefined &&
          (!Number.isSafeInteger(request.maxOutputTokens) || request.maxOutputTokens < 1)) throw new Error()

      await acquire(signal)
      try {
        signal.throwIfAborted()
        const body: Record<string, unknown> = {
          model, input: request.prompt, stream: true, tools: [], reasoning: { effort: 'max' },
        }
        if (request.maxOutputTokens !== undefined) body.max_output_tokens = request.maxOutputTokens
        const response = await requestFetch(endpoint, {
          method: 'POST',
          headers: { accept: 'text/event-stream', 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal,
        })
        if (!response.ok || !response.body) throw new Error()
        const parsed = await parseSse(response.body)
        return {
          status: 'ok', ...parsed, costMicroUsd: null,
          elapsedMs: Math.floor(performance.now() - startedAt),
        }
      } finally {
        const next = queue.values().next().value
        if (next) {
          queue.delete(next)
          next()
        } else {
          free++
        }
      }
    } catch {
      if (request.signal?.aborted) throw new Error('astra-aborted')
      if (deadline.aborted) throw new Error('astra-timeout')
      throw new Error('astra-transport-failed')
    }
  }

  const armS: ArmS = async ({ system, input, timeoutMs: armTimeout, remainingTokens, model: requestedModel, reasoning }, signal) => {
    const result = await send({
      prompt: system + '\n\n' + input,
      signal,
      timeoutMs: armTimeout,
      maxOutputTokens: remainingTokens,
      model: requestedModel,
      reasoning,
    })
    return {
      text: result.text,
      usage: { inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens },
      costMicroUsd: null,
    }
  }

  function runner(bounds: { maxInputTokens: number, maxOutputTokens: number }): Runner {
    return {
      quote: () => ({ ...bounds, maxCostMicroUsd: null }),
      send: request => send({
        prompt: request.prompt,
        signal: request.signal,
        maxOutputTokens: request.maxOutputTokens,
        model: request.model,
        reasoning: request.reasoning,
      }),
    }
  }

  return { send, armS, runner }
}
