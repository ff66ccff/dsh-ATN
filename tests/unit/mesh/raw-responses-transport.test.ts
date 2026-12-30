import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { ModelClient as ArmS } from '../../../experiments/mesh/astra-arm-s.ts'
import type { ModelClient as Runner } from '../../../experiments/mesh/live-runner.ts'
import { createAstraRawResponsesTransport } from '../../../experiments/mesh/raw-responses-transport.ts'

const model = 'ccs-pirte-copy/gpt-6.3-astra' as const

function response(events: unknown[]) {
  const source = events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')
  return new Response(source, { headers: { 'content-type': 'text/event-stream' } })
}

const completed = {
  type: 'response.completed',
  response: {
    status: 'completed',
    usage: {
      input_tokens: 1234,
      output_tokens: 17,
      total_tokens: 1251,
      input_tokens_details: { cached_tokens: 56 },
      output_tokens_details: { reasoning_tokens: 9 },
    },
  },
}

test('posts one tool-free Astra Responses request and parses SSE text and usage', async () => {
  const calls: Array<{ url: string, init: RequestInit }> = []
  const transport = createAstraRawResponsesTransport({
    fetch: async (url, init) => {
      assert.ok(init)
      calls.push({ url: String(url), init })
      return response([
        { type: 'response.created', response: { id: 'private-id' } },
        { type: 'response.output_text.delta', delta: 'raw ' },
        { type: 'response.output_text.delta', delta: 'reply' },
        completed,
      ])
    },
  })
  const request = {
    model, reasoning: 'max' as const, prompt: 'private prompt', kind: 'main' as const,
    attempt: 1, idempotencyKey: 'private-key', maxInputTokens: 4096, maxOutputTokens: 512,
    maxCostMicroUsd: null, signal: new AbortController().signal,
  } as const
  const result = await transport.runner({ maxInputTokens: 4096, maxOutputTokens: 512 }).send(request)
  assert.equal(result.status, 'ok')
  assert.equal(result.text, 'raw reply')
  assert.deepEqual(result.usage, { inputTokens: 1234, outputTokens: 17, cacheReadTokens: 56, reasoningTokens: 9 })
  assert.equal(result.costMicroUsd, null)
  assert.equal(calls.length, 1)
  const body = JSON.parse(String(calls[0].init.body))
  assert.equal(calls[0].url, 'http://127.0.0.1:15720/v1/responses')
  assert.deepEqual(body, {
    model, input: 'private prompt', stream: true, tools: [],
    reasoning: { effort: 'max' }, max_output_tokens: 512,
  })
  assert.equal(calls[0].init.headers && new Headers(calls[0].init.headers).get('authorization'), null)
})

test('S adapter uses the same raw request and preserves compatibility', async () => {
  let body: Record<string, unknown> | undefined
  const transport = createAstraRawResponsesTransport({
    fetch: async (_url, init) => {
      assert.ok(init)
      body = JSON.parse(String(init.body))
      return response([{ type: 'response.output_text.delta', delta: 'ok' }, completed])
    },
  })
  const client: ArmS = transport.armS
  const result = await client({
    model, reasoning: 'max', system: 'system', input: '{}',
    remainingTokens: 512, timeoutMs: 1000,
  }, new AbortController().signal)
  assert.equal(result.text, 'ok')
  assert.deepEqual(result.usage, { inputTokens: 1234, outputTokens: 17 })
  assert.equal(result.costMicroUsd, null)
  assert.deepEqual(body, {
    model, input: 'system\n\n{}', stream: true, tools: [],
    reasoning: { effort: 'max' }, max_output_tokens: 512,
  })
})

test('HTTP, malformed SSE and abort errors are sanitized', async () => {
  const bad = createAstraRawResponsesTransport({
    fetch: async () => new Response('secret-key', { status: 429 }),
  })
  await assert.rejects(bad.send({ prompt: 'private' }), { message: 'astra-transport-failed' })

  const malformed = createAstraRawResponsesTransport({
    fetch: async () => new Response('data: not-json\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    }),
  })
  await assert.rejects(malformed.send({ prompt: 'private' }), { message: 'astra-transport-failed' })

  const controller = new AbortController()
  const blocked = createAstraRawResponsesTransport({
    fetch: async (_url, init) => new Promise<Response>((_resolve, reject) => {
      assert.ok(init)
      init.signal?.addEventListener('abort', () => reject(new DOMException('private', 'AbortError')), { once: true })
    }),
  })
  const pending = blocked.send({ prompt: 'private', signal: controller.signal })
  controller.abort(new Error('private reason'))
  await assert.rejects(pending, { message: 'astra-aborted' })

  const timed = createAstraRawResponsesTransport({
    fetch: async (_url, init) => new Promise<Response>((_resolve, reject) => {
      assert.ok(init)
      init.signal?.addEventListener('abort', () => reject(new DOMException('private', 'AbortError')), { once: true })
    }),
  })
  await assert.rejects(timed.send({ prompt: 'private', timeoutMs: 5 }), { message: 'astra-timeout' })
})

test('default semaphore is eight and releases queued work', async () => {
  const resolvers: Array<(value: Response) => void> = []
  let active = 0
  let peak = 0
  const transport = createAstraRawResponsesTransport({
    fetch: async () => {
      active++
      peak = Math.max(peak, active)
      return new Promise<Response>(resolve => resolvers.push(value => {
        active--
        resolve(value)
      }))
    },
  })
  const calls = Array.from({ length: 9 }, (_, i) => transport.send({ prompt: String(i) }))
  await setImmediate()
  assert.equal(peak, 8)
  for (const resolve of resolvers.splice(0, 8)) resolve(response([{ type: 'response.output_text.delta', delta: 'ok' }, completed]))
  await setImmediate()
  assert.equal(peak, 8)
  assert.equal(resolvers.length, 1)
  resolvers[0](response([{ type: 'response.output_text.delta', delta: 'ok' }, completed]))
  await Promise.all(calls)
  assert.equal(active, 0)
})
