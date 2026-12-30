import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'

const provider = 'dsh-opencode-go'
const model = 'deepseek-v4.1-flash'
const entry = 'experiments/mesh/flash-pilot.ts'
const subject = () => import('../../../experiments/mesh/flash-pilot.ts')
function scratch(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'flash-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function fake(fault = '') {
  const requests: GenerateOptions[] = []
  const homes: string[] = []
  let discoveries = 0
  class Adapter extends LlmAdapter {
    override providerRetryPolicy() {
      return { mode: 'normal' as const, maxRetries: fault === 'retry' ? 1 : 0,
        retryableCodes: [], initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 }
    }
    override async *stream(request: GenerateOptions): AsyncIterable<StreamChunk> {
      requests.push(request)
      if (fault === 'throw') throw new Error('private-never-echo')
      for (const [index, block] of ([
        { type: 'reasoning', text: 'private-never-echo' },
        { type: 'text', text: 'unmounted' },
      ] as const).entries()) {
        yield { type: 'block-start', index, blockType: block.type }
        yield { type: 'block-end', index, block }
      }
      if (fault !== 'missing') {
        const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 3, reasoningTokens: 2,
          totalTokens: fault === 'bad' ? 1 : 18, privateField: 'private-never-echo' }
        yield { type: 'usage', usage }
      }
      yield { type: 'finish', reason: { kind: fault === 'truncated' ? 'max-tokens' : 'stop' } }
    }
  }
  return {
    requests, homes, discoveries: () => discoveries,
    mount(ctx: Context) {
      homes.push(process.env.DSH_HOME!)
      ctx.llm.registerModelDiscovery('llm-opencode-go', async request => {
        discoveries++
        assert.equal(request.provider, provider)
        if (fault === 'catalog') throw new Error('private-never-echo')
        return [{ id: fault === 'alias' ? model + '-free' : model }]
      })
      ctx.llm.registerAdapter([provider], new Adapter())
    },
  }
}

test('isolated DSH profile pins one tool-free Flash call, cleans its home and retains only metering', async t => {
  const { runOfflineFlash } = await subject()
  const root = scratch(t), previous = process.env.DSH_HOME
  const adapter = fake()
  for (const sub of ['a', 'b']) {
    const out = join(root, sub)
    await runOfflineFlash(out, adapter.mount)
    assert.equal(process.env.DSH_HOME, previous)
    assert.deepEqual(readdirSync(out), ['result.json'])
    const raw = readFileSync(join(out, 'result.json'), 'utf8')
    assert.doesNotMatch(raw, /private-never-echo|unmounted|renderCount/)
    const row = JSON.parse(raw)
    assert.equal(row.status, 'ok')
    assert.equal(row.mode, 'offline-fake')
    assert.equal(row.provider, provider)
    assert.equal(row.model, model)
    assert.equal(row.dispatched, 1)
    assert.equal(row.exact, true)
    assert.equal(row.costMicroUsd, null)
    assert.deepEqual(row.usage, { inputTokens: 10, outputTokens: 5, cacheReadTokens: 3,
      cacheWriteTokens: null, reasoningTokens: 2, totalTokens: 18 })
    assert.deepEqual(row.limits, { requests: 1, tools: 0, maxOutputTokens: 64, timeoutMs: 45_000, retries: 0 })
    await assert.rejects(runOfflineFlash(out, adapter.mount))
  }
  assert.equal(adapter.discoveries(), 2)
  assert.equal(adapter.requests.length, 2)
  assert.equal(new Set(adapter.homes).size, 2)
  for (const home of adapter.homes) {
    assert.ok(home && home !== previous)
    assert.ok(!existsSync(home))
  }
  for (const r of adapter.requests) {
    assert.equal(r.provider, provider)
    assert.equal(r.model, model)
    assert.equal(r.maxTokens, 64)
    assert.deepEqual(r.tools, [])
    assert.ok(r.signal)
    assert.deepEqual(r.messages, adapter.requests[0].messages)
  }
})

test('unavailable exact model or retries block before dispatch and failures never retry', async t => {
  const { runOfflineFlash } = await subject()
  const root = scratch(t)
  for (const fault of ['catalog', 'alias', 'retry', 'throw', 'bad', 'missing', 'truncated']) {
    const adapter = fake(fault)
    const out = join(root, fault)
    await runOfflineFlash(out, adapter.mount)
    const raw = readFileSync(join(out, 'result.json'), 'utf8')
    assert.doesNotMatch(raw, /private-never-echo/)
    const row = JSON.parse(raw)
    const before = ['catalog', 'alias', 'retry'].includes(fault)
    assert.equal(row.status, before ? 'blocked' : 'failed', fault)
    assert.equal(row.dispatched, before ? 0 : 1, fault)
    assert.equal(adapter.requests.length, row.dispatched)
    if (fault === 'missing' || fault === 'bad') assert.equal(row.usage.inputTokens, null)
  }
})

test('CLI requires explicit smoke, fresh output and a credential before any live activity', t => {
  const root = scratch(t), out = join(root, 'blocked')
  const env = { ...process.env, OPENCODE_API_KEY: '', DSH_HOME: join(root, 'untouched') }
  function call(...args: string[]) {
    const r = spawnSync(process.execPath, ['--import', 'tsx/esm', entry, '--out', out, ...args],
      { env, encoding: 'utf8', timeout: 10_000 })
    assert.doesNotMatch(r.stdout + r.stderr, /never-echo/)
    return r
  }
  assert.equal(call('--model', 'never-echo').status, 2)
  assert.equal(call().status, 2)
  assert.ok(!existsSync(out))
  const r = call('--smoke')
  assert.equal(r.status, 1)
  const row = JSON.parse(readFileSync(join(out, 'result.json'), 'utf8'))
  assert.equal(row.reason, 'missing-credential')
  assert.equal(row.dispatched, 0)
  assert.equal(row.mode, 'live-smoke')
  assert.ok(!existsSync(env.DSH_HOME))
  assert.equal(call('--smoke').status, 2)
})

// Real plugin and DSH runtime, synthetic directory and SSE only. No socket or real credential.
test('OpenCode Go 0.5.4 sends one capped chat request and projects usage through DSH', t => {
  const out = join(scratch(t), 'offline-wire')
  const preload = String.raw`
    import { Socket } from 'node:net'
    import { randomUUID } from 'node:crypto'
    Socket.prototype.connect = function () { throw Error('network forbidden') }
    process.env.OPENCODE_API_KEY = randomUUID()
    let gets = 0, posts = 0
    const model = 'deepseek-v4.1-flash'
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init)
      if (request.method === 'GET' && request.url.endsWith('/models')) {
        gets++
        return Response.json({ data: [{ id: model, type: 'chat', family: 'deepseek',
          api: { 'chat-completions': {} }, modalities: { input: ['text'] },
          limit: { context: 8192, output: 256 },
          cost: { text: { input: { price: 1 }, output: { price: 2 } } },
        }] })
      }
      posts++
      const body = await request.json()
      if (!request.url.endsWith('/chat/completions') || request.method !== 'POST' ||
        body.model !== model || body.max_tokens !== 64 || body.tools?.length || body.messages.length !== 1) {
        throw Error('unexpected request')
      }
      const events = [
        { choices: [{ index: 0, delta: { role: 'assistant', content: 'unmounted' }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
        { choices: [], usage: { prompt_tokens: 9, completion_tokens: 2, total_tokens: 11 } },
      ]
      const data = events.map(e => 'data: ' + JSON.stringify({ ...e, model, id: 'fake' }) + '\n\n').join('')
      return new Response(data + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    }
    process.on('exit', () => console.log('offline-counts', gets, posts))
  `
  const r = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload),
    '--import', 'tsx/esm', entry, '--out', out, '--smoke'],
    { env: { ...process.env, OPENCODE_API_KEY: '' }, encoding: 'utf8', timeout: 12_000 })
  assert.ok(r.stdout.includes('offline-counts 1 1'), 'expected one fake catalog GET and one fake inference POST')
  assert.equal(r.status, 0)
  const row = JSON.parse(readFileSync(join(out, 'result.json'), 'utf8'))
  assert.equal(row.usage.totalTokens, 11)
  assert.equal(row.exact, true)
  assert.equal(row.dispatched, 1)
})
