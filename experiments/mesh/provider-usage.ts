import { z } from 'zod'

const count = z.int().nonnegative()
const camel = z.object({
  inputTokens: count, outputTokens: count, totalTokens: count.optional(),
  cacheReadTokens: count.optional(), cacheWriteTokens: count.optional(), reasoningTokens: count.optional(),
})
const snake = z.object({
  input_tokens: count, output_tokens: count, total_tokens: count.optional(),
  cached_input_tokens: count.optional(), cache_write_input_tokens: count.optional(),
  reasoning_output_tokens: count.optional(),
  input_tokens_details: z.object({ cached_tokens: count.optional() }).optional(),
  output_tokens_details: z.object({ reasoning_tokens: count.optional() }).optional(),
})

export type ReportedUsage = z.input<typeof camel> | z.input<typeof snake>

function detail(flat?: number, nested?: number) {
  if (flat !== undefined && nested !== undefined && flat !== nested) throw new Error('invalid-usage')
  return flat ?? nested ?? 0
}

// The runner's input count includes cache reads/writes. Reasoning is part of output.
export function mapDshProviderUsage(value: unknown) {
  if (!value || typeof value !== 'object') throw new Error('invalid-usage')
  const hasCamel = Object.keys(camel.shape).some(key => Object.hasOwn(value, key))
  if (hasCamel && Object.keys(snake.shape).some(key => Object.hasOwn(value, key))) throw new Error('invalid-usage')
  const u = hasCamel ? camel.parse(value) : snake.parse(value)
  const usage = 'inputTokens' in u ? {
    inputTokens: u.inputTokens, outputTokens: u.outputTokens,
    cacheReadTokens: u.cacheReadTokens ?? 0, cacheWriteTokens: u.cacheWriteTokens ?? 0,
    reasoningTokens: u.reasoningTokens ?? 0,
  } : {
    inputTokens: u.input_tokens, outputTokens: u.output_tokens,
    cacheReadTokens: detail(u.cached_input_tokens, u.input_tokens_details?.cached_tokens),
    cacheWriteTokens: u.cache_write_input_tokens ?? 0,
    reasoningTokens: detail(u.reasoning_output_tokens, u.output_tokens_details?.reasoning_tokens),
  }
  const total = usage.inputTokens + usage.outputTokens
  const reported = 'inputTokens' in u ? u.totalTokens : u.total_tokens
  if (!Number.isSafeInteger(total) || !total || reported !== undefined && reported !== total ||
      usage.cacheReadTokens + usage.cacheWriteTokens > usage.inputTokens ||
      usage.reasoningTokens > usage.outputTokens) throw new Error('invalid-usage')
  return Object.freeze(usage)
}

export type CanonicalUsage = ReturnType<typeof mapDshProviderUsage>
