/**
 * Explicit VAF price book and provider-usage costing. No reference price is
 * inferred or cached: an unverified route or incomplete usage remains unknown.
 *
 * @module dsh-atn/vaf/price-book
 */

import {
  VafError,
  modelUsageSchema,
  type ModelUsage,
} from './protocol.ts'

/** Verified USD rates per one million tokens. */
export interface Price {
  readonly inputUsdPerMillionTokens: number
  readonly outputUsdPerMillionTokens: number
  readonly cacheReadUsdPerMillionTokens: number
  readonly cacheWriteUsdPerMillionTokens: number
}

export interface PriceEntry extends Price {
  readonly provider: string
  readonly model: string
}

export interface PriceBook {
  resolve(provider: string, model: string): Promise<Price | undefined>
}

/** Known input/cache usage plus the maximum output tokens for a planned call. */
export interface UsageEstimate {
  readonly inputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly maxOutputTokens: number
}

function invalidRequest(message: string): never {
  throw new VafError('invalid-request', message)
}

function routeKey(provider: string, model: string): string {
  return JSON.stringify([provider, model])
}

function assertRoute(provider: string, model: string): void {
  if (typeof provider !== 'string' || provider.length === 0) invalidRequest('Invalid price provider')
  if (typeof model !== 'string' || model.length === 0) invalidRequest('Invalid price model')
}

function assertPrice(price: Price): void {
  const rates = [
    price.inputUsdPerMillionTokens,
    price.outputUsdPerMillionTokens,
    price.cacheReadUsdPerMillionTokens,
    price.cacheWriteUsdPerMillionTokens,
  ]
  if (rates.some((rate) => !Number.isFinite(rate) || rate < 0)) {
    invalidRequest('Invalid token price')
  }
}

function assertTokenCount(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) invalidRequest('Invalid token count')
}

/** Price book populated only with explicitly verified provider/model routes. */
export class StaticPriceBook implements PriceBook {
  private readonly prices = new Map<string, Price>()

  constructor(entries: readonly PriceEntry[] = []) {
    for (const entry of entries) {
      assertRoute(entry.provider, entry.model)
      assertPrice(entry)
      const key = routeKey(entry.provider, entry.model)
      if (this.prices.has(key)) invalidRequest('Duplicate provider/model price')
      this.prices.set(key, Object.freeze({
        inputUsdPerMillionTokens: entry.inputUsdPerMillionTokens,
        outputUsdPerMillionTokens: entry.outputUsdPerMillionTokens,
        cacheReadUsdPerMillionTokens: entry.cacheReadUsdPerMillionTokens,
        cacheWriteUsdPerMillionTokens: entry.cacheWriteUsdPerMillionTokens,
      }))
    }
  }

  async resolve(provider: string, model: string): Promise<Price | undefined> {
    const price = this.prices.get(routeKey(provider, model))
    return price === undefined ? undefined : { ...price }
  }
}

/**
 * Return provider-reported amount when present, otherwise price a complete
 * token usage record. Missing prices and partial token usage return undefined,
 * never a fabricated zero.
 */
export function priceUsage(price: Price | undefined, usage: ModelUsage): number | undefined {
  if (price === undefined) return undefined
  assertPrice(price)
  const parsed = modelUsageSchema.safeParse(usage)
  if (!parsed.success) invalidRequest('Invalid model usage')
  const value = parsed.data
  if (value.amount !== undefined) return value.amount

  const inputTokens = value.inputTokens
  const outputTokens = value.outputTokens
  const cacheReadTokens = value.cacheReadTokens
  const cacheWriteTokens = value.cacheWriteTokens
  if (
    inputTokens === undefined
    || outputTokens === undefined
    || cacheReadTokens === undefined
    || cacheWriteTokens === undefined
  ) return undefined

  assertTokenCount(inputTokens)
  assertTokenCount(outputTokens)
  assertTokenCount(cacheReadTokens)
  assertTokenCount(cacheWriteTokens)
  const cost = (
    inputTokens * price.inputUsdPerMillionTokens
    + outputTokens * price.outputUsdPerMillionTokens
    + cacheReadTokens * price.cacheReadUsdPerMillionTokens
    + cacheWriteTokens * price.cacheWriteUsdPerMillionTokens
  ) / 1_000_000
  if (!Number.isFinite(cost)) invalidRequest('Model usage cost is not finite')
  return cost
}

/** Resolve and price usage, failing closed when the route is not verified. */
export async function resolveUsageCost(
  priceBook: PriceBook,
  provider: string,
  model: string,
  usage: ModelUsage,
): Promise<number | undefined> {
  const price = await priceBook.resolve(provider, model)
  if (price === undefined) return undefined
  return priceUsage(price, usage)
}

/**
 * Conservatively price a planned call by charging all known input/cache tokens
 * and the full output cap. A missing route returns undefined so callers can
 * refuse the paid call before dispatch.
 */
export async function estimateUsageCost(
  priceBook: PriceBook,
  provider: string,
  model: string,
  estimate: UsageEstimate,
): Promise<number | undefined> {
  const price = await priceBook.resolve(provider, model)
  if (price === undefined) return undefined
  if (estimate === null || typeof estimate !== 'object') invalidRequest('Invalid usage estimate')
  assertTokenCount(estimate.inputTokens)
  assertTokenCount(estimate.cacheReadTokens)
  assertTokenCount(estimate.cacheWriteTokens)
  assertTokenCount(estimate.maxOutputTokens)
  return priceUsage(price, {
    inputTokens: estimate.inputTokens,
    outputTokens: estimate.maxOutputTokens,
    cacheReadTokens: estimate.cacheReadTokens,
    cacheWriteTokens: estimate.cacheWriteTokens,
  })
}
