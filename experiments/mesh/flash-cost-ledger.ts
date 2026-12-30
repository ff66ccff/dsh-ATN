import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'

export const FLASH_PROVIDER = 'dsh-opencode-go' as const
export const FLASH_MODEL = 'deepseek-v4.1-flash' as const

export interface FlashPriceSnapshot {
  readonly provider: typeof FLASH_PROVIDER
  readonly model: typeof FLASH_MODEL
  readonly checkedAt: string
  readonly source: string
  readonly usdPerMillion: {
    readonly input: string
    readonly output: string
    readonly cacheRead: string
    readonly cacheWrite: string
  }
}

export interface FlashUsage {
  readonly provider: typeof FLASH_PROVIDER
  readonly model: typeof FLASH_MODEL
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly reasoningTokens?: number
  readonly totalTokens?: number
}

export type FlashCostBlock =
  | 'unknown-price'
  | 'unknown-usage'
  | 'cache-overlap'
  | 'overflow'

export type FlashCostResult = {
  readonly costMicroUsd: number | null
  readonly blocked: FlashCostBlock | null
}

const count = z.number().int().nonnegative()
const rate = z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/)
const snapshotSchema = z.strictObject({
  provider: z.literal(FLASH_PROVIDER),
  model: z.literal(FLASH_MODEL),
  checkedAt: z.string().min(1),
  source: z.string().min(1),
  usdPerMillion: z.strictObject({
    input: rate, output: rate, cacheRead: rate, cacheWrite: rate,
  }),
})
const dshUsageSchema = z.object({
  inputTokens: count,
  outputTokens: count,
  totalTokens: count.optional(),
  cacheReadTokens: count.optional(),
  cacheWriteTokens: count.optional(),
  reasoningTokens: count.optional(),
})
const dshProjectionSchema = z.strictObject({
  provider: z.literal(FLASH_PROVIDER),
  model: z.literal(FLASH_MODEL),
  usage: dshUsageSchema,
})
const flashUsageSchema = z.strictObject({
  provider: z.literal(FLASH_PROVIDER),
  model: z.literal(FLASH_MODEL),
  inputTokens: count,
  outputTokens: count,
  cacheReadTokens: count,
  cacheWriteTokens: count,
  reasoningTokens: count.optional(),
  totalTokens: count.optional(),
})

export type DshFlashUsageInput = {
  readonly provider: string
  readonly model: string
  readonly usage: TokenUsage
}

type Rate = { numerator: bigint, scale: number }
type CompiledPrice = {
  snapshot: FlashPriceSnapshot
  denominator: bigint
  input: bigint
  output: bigint
  cacheRead: bigint
  cacheWrite: bigint
}

function parseRate(value: string): Rate | null {
  const [whole, fraction = ''] = value.split('.')
  if (fraction.length > 18) return null
  return { numerator: BigInt(whole + fraction), scale: fraction.length }
}

function compilePrice(value: unknown): CompiledPrice | null {
  const parsed = snapshotSchema.safeParse(value)
  if (!parsed.success) return null
  const rates = Object.fromEntries(
    Object.entries(parsed.data.usdPerMillion).map(([key, value]) => [key, parseRate(value)]),
  ) as Record<keyof FlashPriceSnapshot['usdPerMillion'], Rate | null>
  if (Object.values(rates).some(rate => rate === null)) return null
  const scale = Math.max(...Object.values(rates).map(rate => rate!.scale))
  const denominator = 10n ** BigInt(scale)
  const scaleRate = (value: Rate) => value.numerator * 10n ** BigInt(scale - value.scale)
  return {
    snapshot: Object.freeze({
      ...parsed.data,
      usdPerMillion: Object.freeze({ ...parsed.data.usdPerMillion }),
    }),
    denominator,
    input: scaleRate(rates.input!),
    output: scaleRate(rates.output!),
    cacheRead: scaleRate(rates.cacheRead!),
    cacheWrite: scaleRate(rates.cacheWrite!),
  }
}

function blocked(blocked: FlashCostBlock): FlashCostResult {
  return { costMicroUsd: null, blocked }
}

function validTotal(usage: FlashUsage): boolean {
  return usage.totalTokens === undefined || BigInt(usage.totalTokens) ===
    BigInt(usage.inputTokens) + BigInt(usage.cacheReadTokens) +
    BigInt(usage.cacheWriteTokens) + BigInt(usage.outputTokens)
}

export function projectDshFlashUsage(value: DshFlashUsageInput): FlashUsage | null
export function projectDshFlashUsage(value: unknown): FlashUsage | null
export function projectDshFlashUsage(value: unknown): FlashUsage | null {
  const parsed = dshProjectionSchema.safeParse(value)
  if (!parsed.success) return null
  const { usage } = parsed.data
  if (usage.cacheReadTokens === undefined || usage.cacheWriteTokens === undefined) return null
  if (usage.reasoningTokens !== undefined && usage.reasoningTokens > usage.outputTokens) return null
  const projected: FlashUsage = {
    provider: FLASH_PROVIDER,
    model: FLASH_MODEL,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    ...usage.reasoningTokens === undefined ? {} : { reasoningTokens: usage.reasoningTokens },
    ...usage.totalTokens === undefined ? {} : { totalTokens: usage.totalTokens },
  }
  return validTotal(projected) ? projected : null
}

export function createFlashCostLedger(snapshot: unknown) {
  const price = compilePrice(snapshot)
  return Object.freeze({
    snapshot: price?.snapshot ?? null,
    cost(usage: FlashUsage | null | unknown): FlashCostResult {
      if (!price) return blocked('unknown-price')
      const parsed = flashUsageSchema.safeParse(usage)
      if (!parsed.success) return blocked('unknown-usage')
      const normalized = parsed.data
      if (normalized.cacheReadTokens > 0 && normalized.cacheWriteTokens > 0) {
        return blocked('cache-overlap')
      }
      if (normalized.reasoningTokens !== undefined && normalized.reasoningTokens > normalized.outputTokens) {
        return blocked('unknown-usage')
      }
      if (!validTotal(normalized)) return blocked('unknown-usage')
      const total = BigInt(normalized.inputTokens) * price.input +
        BigInt(normalized.outputTokens) * price.output +
        BigInt(normalized.cacheReadTokens) * price.cacheRead +
        BigInt(normalized.cacheWriteTokens) * price.cacheWrite
      const cost = (total + price.denominator - 1n) / price.denominator
      if (cost > BigInt(Number.MAX_SAFE_INTEGER)) return blocked('overflow')
      return { costMicroUsd: Number(cost), blocked: null }
    },
  })
}
