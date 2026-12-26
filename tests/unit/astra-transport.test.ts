import assert from 'node:assert/strict'
import test from 'node:test'
import {
  AstraTransport,
  DEFAULT_ASTRA_MAX_CONCURRENCY,
  serializeAstraJsonl,
  type CodexRunResult,
} from '../../experiments/astra-transport.ts'

function jsonl(events: unknown[]): string {
  return `${events.map(event => JSON.stringify(event)).join('\n')}\n`
}

function completedOutput(output = 'READY'): CodexRunResult {
  return {
    stdout: jsonl([
      { type: 'thread.started', thread_id: 'thread_1' },
      { type: 'item.completed', item: { type: 'agent_message', text: output } },
      {
        type: 'turn.completed',
        usage: {
          input_tokens: 100,
          cached_input_tokens: 20,
          cache_write_input_tokens: 0,
          output_tokens: 30,
          reasoning_output_tokens: 12,
        },
      },
    ]),
    stderr: '',
    exitCode: 0,
    signal: null,
  }
}

test('ASTRA-T1: batch preserves request order and caps fake provider concurrency at eight', async () => {
  assert.equal(DEFAULT_ASTRA_MAX_CONCURRENCY, 8)
  let active = 0
  let peak = 0
  const transport = new AstraTransport({
    runner: async request => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise(resolve => setTimeout(resolve, 5))
      active -= 1
      return completedOutput(request.id)
    },
  })

  const results = await transport.runBatch(Array.from({ length: 17 }, (_, index) => ({
    id: `request-${index}`,
    prompt: `prompt-${index}`,
  })))

  assert.equal(peak, 8)
  assert.deepEqual(results.map(result => result.requestId), Array.from({ length: 17 }, (_, index) => `request-${index}`))
  assert.ok(results.every(result => result.status === 'succeeded'))
})

test('ASTRA-T2: completed JSONL exposes redacted output, provider usage, and unknown cost', async () => {
  const transport = new AstraTransport({
    runner: async () => completedOutput('Authorization: Bearer super-secret-value'),
  })

  const [result] = await transport.runBatch([{ id: 'usage', prompt: 'probe' }])

  assert.equal(result.status, 'succeeded')
  assert.equal(result.output, 'Authorization: Bearer <REDACTED>')
  assert.deepEqual(result.usage, {
    inputTokens: 100,
    cachedInputTokens: 20,
    cacheWriteInputTokens: 0,
    outputTokens: 30,
    reasoningOutputTokens: 12,
    totalTokens: null,
    knownInputPlusOutputTokens: 130,
    source: 'codex.exec',
  })
  assert.deepEqual(result.cost, {
    status: 'unknown',
    reason: 'No provider-reported cost or matching price entry',
  })
  assert.match(serializeAstraJsonl(result), /\n$/)
  assert.doesNotMatch(serializeAstraJsonl(result), /super-secret-value/)
})

test('ASTRA-T3: timeout becomes a stable structured failure', async () => {
  const transport = new AstraTransport({
    timeoutMs: 10,
    runner: async context => {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 100)
        context.signal.addEventListener('abort', () => {
          clearTimeout(timer)
          reject(Object.assign(new Error('aborted by timeout'), { name: 'AbortError' }))
        }, { once: true })
      })
      return completedOutput()
    },
  })

  const [result] = await transport.runBatch([{ id: 'timeout', prompt: 'probe' }])

  assert.equal(result.status, 'timed-out')
  assert.deepEqual(result.error, {
    code: 'timeout',
    message: 'Request timed out',
    retryable: true,
  })
})

test('ASTRA-T4: malformed JSONL and nonzero exits preserve a redacted error shape', async () => {
  const transport = new AstraTransport({
    runner: async () => ({
      stdout: '{"type":"turn.completed"}\nnot-json\n',
      stderr: 'api_key=super-secret-value',
      exitCode: 1,
      signal: null,
    }),
  })

  const [result] = await transport.runBatch([{ id: 'bad-json', prompt: 'probe' }])

  assert.equal(result.status, 'failed')
  assert.deepEqual(result.error, {
    code: 'invalid-jsonl',
    message: 'Codex emitted malformed JSONL',
    retryable: false,
  })
  assert.equal(result.stderr, 'api_key=<REDACTED>')
})
