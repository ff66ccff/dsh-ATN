import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { createUserMessage, LlmAdapter, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import {
  bindDesktopFlashProfile,
  createDesktopFlashClient,
  resolveDesktopFlashRoute,
  type DesktopFlashLlm,
} from '../../../experiments/mesh/desktop-flash-client.ts'

const prompt = 'Reply with one JSON object.'
const bound = { maxInputTokens: 4_096, maxOutputTokens: 4_096 }
const usage = {
  input_tokens: 3,
  cached_input_tokens: 1,
  output_tokens: 2,
  reasoning_output_tokens: 1,
}

function request(overrides: Record<string, unknown> = {}) {
  return {
    id: 'root',
    kind: 'main' as const,
    prompt,
    model: 'dsh-opencode-go/deepseek-v4.1-flash',
    reasoning: 'max' as const,
    idempotencyKey: 'a'.repeat(64),
    attempt: 1 as const,
    maxCostMicroUsd: null,
    signal: new AbortController().signal,
    ...bound,
    ...overrides,
  }
}

function harness(chunks: unknown[] = [
  { type: 'text-delta', text: '{"ok":' },
  { type: 'text-delta', text: 'true}' },
  { type: 'usage', usage },
  { type: 'finish', reason: { kind: 'stop' } },
]) {
  const calls: any[] = []
  const preparedConfig = {
    provider: 'dsh-opencode-free',
    model: 'deepseek-v4.1-flash-free',
    maxTokens: 4_096,
  }
  const llm: DesktopFlashLlm = {
    listProviders: () => [{ id: 'deepseek-official' }, { id: 'dsh-opencode-free' }],
    async prepareCall(options, signal) {
      calls.push({ stage: 'prepare', options, signal })
      return {
        config: preparedConfig,
        async *stream(streamOptions) {
          calls.push({ stage: 'stream', options: streamOptions })
          for (const chunk of chunks) yield chunk
        },
      }
    },
  }
  const createUserMessage = (value: unknown) => {
    calls.push({ stage: 'message', value })
    return { role: 'user', content: [{ type: 'text', text: prompt }] }
  }
  return { llm, createUserMessage, calls }
}

test('a Profile binding refuses retry-enabled adapters and cannot switch or repeat after a quota failure', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  const calls: string[] = []
  class Offline extends LlmAdapter {
    constructor(private readonly retries: number) { super() }
    override providerRetryPolicy() {
      return resolveRetryPolicy({ mode: 'normal', maxRetries: this.retries }, 'offline')
    }
    override async *stream() {
      calls.push('fixture')
      throw new Error('FREE_QUOTA')
    }
  }
  for (const retries of [1, 0]) {
    const release = ctx.llm.registerAdapter(['dsh-opencode-go', 'dsh-opencode-free'], new Offline(retries))
    const client = bindDesktopFlashProfile(ctx, createUserMessage, bound)
    assert.deepEqual(await client.send(request()), { status: 'failed', text: '' })
    await assert.rejects(client.send(request()), /already-dispatched/)
    assert.equal(calls.length, retries === 1 ? 0 : 1)
    release()
  }
})

test('refuses tool output, duplicate usage and data after a terminal event even with a clean stop', async () => {
  const meter = { type: 'usage', usage }
  const stop = { type: 'finish', reason: { kind: 'stop' } }
  for (const chunks of [
    [{ type: 'block-start', blockType: 'tool-call' }, meter, stop],
    [{ type: 'tool-call-delta' }, meter, stop],
    [{ type: 'block-end', block: { type: 'tool-call' } }, meter, stop],
    [meter, meter, stop],
    [meter, stop, { type: 'text-delta', text: 'late' }],
    [meter, { type: 'finish', reason: { kind: 'error' } }, stop],
  ]) {
    const h = harness(chunks)
    const client = createDesktopFlashClient({ llm: h.llm, createUserMessage: h.createUserMessage, ...bound })
    const reply = await client.send(request())
    assert.equal(reply.status, 'failed')
    if (chunks[0] === meter && chunks[1] === meter) assert.equal(reply.usage, undefined)
    assert.equal(h.calls.filter(c => c.stage === 'stream').length, 1)
  }
})

test('resolves only the observed direct or explicitly mapped Desktop Flash routes', () => {
  assert.deepEqual(resolveDesktopFlashRoute([{ id: 'dsh-opencode-go' }]), {
    requestedProvider: 'dsh-opencode-go',
    requestedModel: 'deepseek-v4.1-flash',
    actualProvider: 'dsh-opencode-go',
    actualModel: 'deepseek-v4.1-flash',
    runtimeAlias: false,
  })
  assert.deepEqual(resolveDesktopFlashRoute([{ id: 'deepseek-official' }, { id: 'dsh-opencode-free' }]), {
    requestedProvider: 'dsh-opencode-go',
    requestedModel: 'deepseek-v4.1-flash',
    actualProvider: 'dsh-opencode-free',
    actualModel: 'deepseek-v4.1-flash-free',
    runtimeAlias: true,
  })
  assert.throws(() => resolveDesktopFlashRoute([{ id: 'deepseek-official' }]), /route-unavailable/)
})

test('performs one tool-free prepared stream on the resolved alias and returns final text and raw usage', async () => {
  const h = harness()
  const client = createDesktopFlashClient({ llm: h.llm, createUserMessage: h.createUserMessage, ...bound })
  assert.equal(client.routeId, 'dsh-opencode-go/deepseek-v4.1-flash')
  assert.deepEqual(client.runtime, {
    requestedProvider: 'dsh-opencode-go',
    requestedModel: 'deepseek-v4.1-flash',
    actualProvider: 'dsh-opencode-free',
    actualModel: 'deepseek-v4.1-flash-free',
    runtimeAlias: true,
  })
  assert.deepEqual(client.quote(request()), bound)

  const reply = await client.send(request())
  assert.deepEqual(reply, { status: 'ok', text: '{"ok":true}', usage })
  assert.deepEqual(h.calls.map(call => call.stage), ['prepare', 'message', 'stream'])
  assert.deepEqual(h.calls[0].options, {
    provider: 'dsh-opencode-free', model: 'deepseek-v4.1-flash-free', maxTokens: 4_096,
  })
  assert.deepEqual(h.calls[1].value, { content: [{ type: 'text', text: prompt }] })
  assert.deepEqual(h.calls[2].options.messages, [{ role: 'user', content: [{ type: 'text', text: prompt }] }])
  assert.deepEqual(h.calls[2].options.tools, [])
  assert.equal(h.calls[2].options.maxTokens, 4_096)
  assert.equal(h.calls[2].options.signal, h.calls[0].signal)
})

test('reports provider errors and incomplete streams as failed without retrying or switching routes', async () => {
  for (const chunks of [
    [{ type: 'finish', reason: { kind: 'error', failure: { code: 'FREE_QUOTA', status: 429 } } }],
    [{ type: 'text-delta', text: 'partial' }],
    [{ type: 'usage', usage }, { type: 'finish', reason: { kind: 'tool-calls' } }],
  ]) {
    const h = harness(chunks)
    const client = createDesktopFlashClient({ llm: h.llm, createUserMessage: h.createUserMessage, ...bound })
    const reply = await client.send(request())
    assert.equal(reply.status, 'failed')
    assert.equal(h.calls.filter(call => call.stage === 'prepare').length, 1)
    assert.equal(h.calls.filter(call => call.stage === 'stream').length, 1)
  }
})

test('preserves measured usage on failed or throwing streams and never reports an unmetered success', async () => {
  const failed = harness([
    { type: 'usage', usage },
    { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT' } } },
  ])
  assert.deepEqual(await createDesktopFlashClient({
    llm: failed.llm, createUserMessage: failed.createUserMessage, ...bound,
  }).send(request()), { status: 'failed', text: '', usage })

  const unmetered = harness([{ type: 'text-delta', text: 'OK' }, { type: 'finish', reason: { kind: 'stop' } }])
  const reply = await createDesktopFlashClient({
    llm: unmetered.llm, createUserMessage: unmetered.createUserMessage, ...bound,
  }).send(request())
  assert.equal(reply.status, 'failed')
  assert.equal(reply.text, 'OK')
  assert.equal(reply.usage, undefined)

  const throwing = harness()
  const broken: DesktopFlashLlm = {
    ...throwing.llm,
    async prepareCall() {
      return {
        config: { provider: 'dsh-opencode-free', model: 'deepseek-v4.1-flash-free', maxTokens: 4_096 },
        stream() { throw new Error('private provider detail') },
      }
    },
  }
  const thrown = await createDesktopFlashClient({
    llm: broken, createUserMessage: throwing.createUserMessage, ...bound,
  }).send(request())
  assert.deepEqual(thrown, { status: 'failed', text: '' })
})

test('rejects route, config, limits or request mismatches before opening a provider stream', async () => {
  for (const mutate of [
    (h: ReturnType<typeof harness>) => { h.calls.length = 0; return { config: { provider: 'other', model: 'deepseek-v4.1-flash-free', maxTokens: 4_096 }, async *stream() { throw new Error('must not stream') } } },
    (h: ReturnType<typeof harness>) => { h.calls.length = 0; return { config: { provider: 'dsh-opencode-free', model: 'other', maxTokens: 4_096 }, async *stream() { throw new Error('must not stream') } } },
    (h: ReturnType<typeof harness>) => { h.calls.length = 0; return { config: { provider: 'dsh-opencode-free', model: 'deepseek-v4.1-flash-free', maxTokens: 32 }, async *stream() { throw new Error('must not stream') } } },
  ]) {
    const h = harness()
    const original = h.llm.prepareCall
    h.llm.prepareCall = async (options, signal) => {
      await original(options, signal)
      return mutate(h)
    }
    const reply = await createDesktopFlashClient({
      llm: h.llm, createUserMessage: h.createUserMessage, ...bound,
    }).send(request())
    assert.deepEqual(reply, { status: 'failed', text: '' })
    assert.equal(h.calls.filter(call => call.stage === 'stream').length, 0)
  }

  const h = harness()
  const client = createDesktopFlashClient({ llm: h.llm, createUserMessage: h.createUserMessage, ...bound })
  for (const bad of [
    request({ model: 'other' }),
    request({ prompt: 7 }),
    request({ maxInputTokens: 1 }),
    request({ maxOutputTokens: 1 }),
    request({ signal: AbortSignal.abort() }),
  ]) {
    await assert.rejects(client.send(bad as any), /invalid-desktop-flash-request/)
  }
  assert.equal(h.calls.length, 0)
})
