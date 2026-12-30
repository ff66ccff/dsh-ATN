/**
 * VAF price book tests: explicit verified prices, provider usage arithmetic,
 * immutable lookups, and fail-closed missing/incomplete price data.
 *
 * @module dsh-atn/tests/unit/vaf/price-book
 */

import { strict as assert } from 'node:assert'
import test from 'node:test'
import {
  StaticPriceBook,
  estimateUsageCost,
  priceUsage,
  resolveUsageCost,
  type Price,
  type PriceEntry,
  type UsageEstimate,
} from '../../../src/vaf/price-book.ts'
import { VafError } from '../../../src/vaf/protocol.ts'

const price: Price = {
  inputUsdPerMillionTokens: 1,
  outputUsdPerMillionTokens: 2,
  cacheReadUsdPerMillionTokens: 0.5,
  cacheWriteUsdPerMillionTokens: 0.25,
}

const entry: PriceEntry = { provider: 'provider', model: 'model', ...price }

function hasCode(code: string): (error: unknown) => boolean {
  return (error: unknown) => error instanceof VafError && error.code === code
}

test('an empty price book has no guessed or cached fallback price', async () => {
  const book = new StaticPriceBook()

  assert.equal(await book.resolve('provider', 'model'), undefined)
  assert.equal(await book.resolve('dsh-opencode-go', 'muse-spark-1.3-contributor'), undefined)
})

test('resolve matches exact provider and model and returns a detached price', async () => {
  const book = new StaticPriceBook([entry])
  const resolved = await book.resolve('provider', 'model')
  assert.deepEqual(resolved, price)

  ;(resolved as unknown as { inputUsdPerMillionTokens: number }).inputUsdPerMillionTokens = 999
  assert.deepEqual(await book.resolve('provider', 'model'), price)
  assert.equal(await book.resolve('other-provider', 'model'), undefined)
  assert.equal(await book.resolve('provider', 'other-model'), undefined)
})

test('price book rejects invalid rates and duplicate routes', () => {
  assert.throws(
    () => new StaticPriceBook([{ ...entry, inputUsdPerMillionTokens: -1 }]),
    hasCode('invalid-request'),
  )
  assert.throws(
    () => new StaticPriceBook([{ ...entry, outputUsdPerMillionTokens: Number.NaN }]),
    hasCode('invalid-request'),
  )
  assert.throws(() => new StaticPriceBook([entry, entry]), hasCode('invalid-request'))
})

test('priceUsage charges input, output, cache read, and cache write tokens', () => {
  assert.equal(priceUsage(price, {
    inputTokens: 1_000_000,
    outputTokens: 500_000,
    cacheReadTokens: 2_000_000,
    cacheWriteTokens: 4_000_000,
  }), 4)
})

test('provider amount is authoritative when present', () => {
  assert.equal(priceUsage(price, {
    amount: 0.125,
    inputTokens: 1_000_000,
    outputTokens: 1_000_000,
    cacheReadTokens: 1_000_000,
    cacheWriteTokens: 1_000_000,
  }), 0.125)
})

test('missing or partial token usage is unknown rather than zero', () => {
  assert.equal(priceUsage(price, {}), undefined)
  assert.equal(priceUsage(price, { inputTokens: 1_000_000 }), undefined)
  assert.equal(priceUsage(price, {
    inputTokens: 1_000_000,
    outputTokens: 0,
    cacheReadTokens: 0,
  }), undefined)
})

test('explicit zero usage is a known zero cost', () => {
  assert.equal(priceUsage(price, {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  }), 0)
})

test('invalid usage counts fail with invalid-request', () => {
  assert.throws(() => priceUsage(price, {
    inputTokens: -1,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  }), hasCode('invalid-request'))
  assert.throws(() => priceUsage(price, {
    inputTokens: 1.5,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  }), hasCode('invalid-request'))
})

test('resolveUsageCost fails closed without a verified route', async () => {
  const usage = {
    amount: 1,
    inputTokens: 1_000_000,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  }

  assert.equal(await resolveUsageCost(new StaticPriceBook(), 'provider', 'model', usage), undefined)
  assert.equal(await resolveUsageCost(new StaticPriceBook([entry]), 'provider', 'model', usage), 1)
})

test('estimateUsageCost reserves input/cache usage plus the output cap', async () => {
  const estimate: UsageEstimate = {
    inputTokens: 1_000_000,
    cacheReadTokens: 2_000_000,
    cacheWriteTokens: 4_000_000,
    maxOutputTokens: 500_000,
  }

  assert.equal(await estimateUsageCost(new StaticPriceBook([entry]), 'provider', 'model', estimate), 4)
  assert.equal(await estimateUsageCost(new StaticPriceBook(), 'provider', 'model', estimate), undefined)
})

test('estimateUsageCost rejects incomplete or unsafe estimates', async () => {
  const book = new StaticPriceBook([entry])
  const complete: UsageEstimate = {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    maxOutputTokens: 0,
  }

  await assert.rejects(
    estimateUsageCost(book, 'provider', 'model', { ...complete, maxOutputTokens: -1 }),
    hasCode('invalid-request'),
  )
  await assert.rejects(
    estimateUsageCost(book, 'provider', 'model', { ...complete, inputTokens: 1.5 }),
    hasCode('invalid-request'),
  )
  await assert.rejects(
    estimateUsageCost(book, 'provider', 'model', { inputTokens: 0 } as UsageEstimate),
    hasCode('invalid-request'),
  )
})
