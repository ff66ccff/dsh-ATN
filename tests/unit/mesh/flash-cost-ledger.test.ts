import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createFlashCostLedger,
  projectDshFlashUsage,
  type FlashPriceSnapshot,
} from '../../../experiments/mesh/flash-cost-ledger.ts'

const snapshot: FlashPriceSnapshot = {
  provider: 'dsh-opencode-go',
  model: 'deepseek-v4.1-flash',
  checkedAt: '2026-12-26T00:00:00Z',
  source: 'user-observed-directory-price',
  usdPerMillion: {
    input: '0.15',
    output: '0.60',
    cacheRead: '0.003',
    cacheWrite: '0',
  },
}

test('prices one Flash request with exact integer microUSD and one final ceiling', () => {
  const ledger = createFlashCostLedger(snapshot)
  const usage = projectDshFlashUsage({
    provider: 'dsh-opencode-go',
    model: 'deepseek-v4.1-flash',
    usage: {
      inputTokens: 1,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 1,
    },
  })
  assert.ok(usage)
  assert.equal(ledger.cost(usage).costMicroUsd, 1)
  assert.equal(ledger.cost(usage).blocked, null)

  const million = projectDshFlashUsage({
    provider: 'dsh-opencode-go',
    model: 'deepseek-v4.1-flash',
    usage: {
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      cacheReadTokens: 2_000_000,
      cacheWriteTokens: 0,
      reasoningTokens: 500_000,
    },
  })
  assert.ok(million)
  assert.equal(ledger.cost(million).costMicroUsd, 456_000)

  const writeOnly = projectDshFlashUsage({
    provider: 'dsh-opencode-go',
    model: 'deepseek-v4.1-flash',
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 1 },
  })
  assert.ok(writeOnly)
  assert.deepEqual(ledger.cost(writeOnly), { costMicroUsd: 0, blocked: null })
})

test('cache read and cache write are mutually exclusive per request', () => {
  const ledger = createFlashCostLedger(snapshot)
  const usage = projectDshFlashUsage({
    provider: 'dsh-opencode-go',
    model: 'deepseek-v4.1-flash',
    usage: {
      inputTokens: 10,
      outputTokens: 10,
      cacheReadTokens: 1,
      cacheWriteTokens: 1,
    },
  })
  assert.ok(usage)
  assert.deepEqual(ledger.cost(usage), { costMicroUsd: null, blocked: 'cache-overlap' })
})

test('DSH projection binds the exact Flash route and rejects Astra-shaped or incomplete usage', () => {
  assert.deepEqual(projectDshFlashUsage({
    provider: 'dsh-opencode-go',
    model: 'deepseek-v4.1-flash',
    usage: { inputTokens: 2, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0 },
  }), {
    provider: 'dsh-opencode-go',
    model: 'deepseek-v4.1-flash',
    inputTokens: 2,
    outputTokens: 3,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  })
  assert.equal(projectDshFlashUsage({
    provider: 'ccs-pirte-copy',
    model: 'gpt-6.3-astra',
    usage: { inputTokens: 2, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0 },
  }), null)
  assert.equal(projectDshFlashUsage({
    provider: 'dsh-opencode-go',
    model: 'deepseek-v4.1-flash',
    usage: { inputTokens: 2, outputTokens: 3 },
  }), null)
  assert.equal(projectDshFlashUsage({
    provider: 'dsh-opencode-go',
    model: 'deepseek-v4.1-flash',
    usage: { input_tokens: 2, output_tokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0 },
  } as never), null)
})

test('unknown price and unknown usage are blocked without becoming free', () => {
  const unknown = createFlashCostLedger(undefined)
  assert.deepEqual(unknown.cost(null), { costMicroUsd: null, blocked: 'unknown-price' })
  const ledger = createFlashCostLedger(snapshot)
  assert.deepEqual(ledger.cost(null), { costMicroUsd: null, blocked: 'unknown-usage' })
  assert.deepEqual(ledger.cost(projectDshFlashUsage({
    provider: 'dsh-opencode-go',
    model: 'deepseek-v4.1-flash',
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
  })), { costMicroUsd: 0, blocked: null })
})

test('price snapshots retain checkedAt and source and reject floating rates', () => {
  const ledger = createFlashCostLedger(snapshot)
  assert.deepEqual(ledger.snapshot, snapshot)
  assert.deepEqual(createFlashCostLedger({
    ...snapshot,
    usdPerMillion: { ...snapshot.usdPerMillion, input: 0.15 },
  }).cost(null), { costMicroUsd: null, blocked: 'unknown-price' })
})
