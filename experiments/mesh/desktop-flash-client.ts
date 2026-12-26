import type { ReportedUsage } from './provider-usage.ts'
import type { FlashCompareClient } from './flash-compare-runner.ts'
import { FLASH_ROUTE } from './live-runner.ts'

const REQUESTED_PROVIDER = 'dsh-opencode-go'
const REQUESTED_MODEL = 'deepseek-v4.1-flash'
const ALIAS_PROVIDER = 'dsh-opencode-free'
const ALIAS_MODEL = 'deepseek-v4.1-flash-free'

export type DesktopFlashRuntime = Readonly<{
  requestedProvider: typeof REQUESTED_PROVIDER
  requestedModel: typeof REQUESTED_MODEL
  actualProvider: typeof REQUESTED_PROVIDER | typeof ALIAS_PROVIDER
  actualModel: typeof REQUESTED_MODEL | typeof ALIAS_MODEL
  runtimeAlias: boolean
}>

type PrepareCallOptions = { provider: string, model: string, maxTokens: number }
type PreparedConfig = PrepareCallOptions & Record<string, unknown>
type TextPart = { type: 'text', text: string }

export interface DesktopFlashLlm {
  listProviders(): readonly { id: string }[]
  prepareCall(options: PrepareCallOptions, signal: AbortSignal): Promise<{
    config: PreparedConfig
    stream(options: PreparedConfig & {
      messages: readonly unknown[]
      tools: readonly unknown[]
      signal: AbortSignal
    }): AsyncIterable<unknown>
  }>
}

type CreateUserMessage = (input: { content: readonly TextPart[] }) => unknown

// The Desktop profile currently exposes an explicit free-provider alias. Keep
// the logical benchmark route separate from the route the runtime actually uses.
export function resolveDesktopFlashRoute(providers: readonly { id: string }[]): DesktopFlashRuntime {
  const ids = new Set(providers.map(row => row.id))
  if (ids.has(REQUESTED_PROVIDER)) {
    return Object.freeze({
      requestedProvider: REQUESTED_PROVIDER,
      requestedModel: REQUESTED_MODEL,
      actualProvider: REQUESTED_PROVIDER,
      actualModel: REQUESTED_MODEL,
      runtimeAlias: false,
    })
  }
  if (ids.has(ALIAS_PROVIDER)) {
    return Object.freeze({
      requestedProvider: REQUESTED_PROVIDER,
      requestedModel: REQUESTED_MODEL,
      actualProvider: ALIAS_PROVIDER,
      actualModel: ALIAS_MODEL,
      runtimeAlias: true,
    })
  }
  throw new Error('desktop-flash-route-unavailable')
}

type DesktopRequest = {
  model: string
  prompt: string
  maxInputTokens: number
  maxOutputTokens: number
  signal: AbortSignal
}

type DesktopReply = {
  status: 'ok' | 'failed'
  text: string
  usage?: ReportedUsage
}

function reply(status: DesktopReply['status'], text: string, usage?: ReportedUsage): DesktopReply {
  return usage === undefined ? { status, text } : { status, text, usage }
}

export function createDesktopFlashClient(input: {
  llm: DesktopFlashLlm
  createUserMessage: CreateUserMessage
  maxInputTokens: number
  maxOutputTokens: number
}) {
  const { llm, createUserMessage } = input
  if (!Number.isSafeInteger(input.maxInputTokens) || input.maxInputTokens <= 0 ||
      !Number.isSafeInteger(input.maxOutputTokens) || input.maxOutputTokens <= 0) {
    throw new Error('invalid-desktop-flash-limits')
  }
  const bound = Object.freeze({
    maxInputTokens: input.maxInputTokens,
    maxOutputTokens: input.maxOutputTokens,
  })
  const runtime = resolveDesktopFlashRoute(llm.listProviders())

  const client = {
    routeId: FLASH_ROUTE.id,
    runtime,
    quote(_request: unknown) { return bound },
    async send(request: DesktopRequest): Promise<DesktopReply> {
      if (!request || typeof request !== 'object' || request.model !== FLASH_ROUTE.id ||
          typeof request.prompt !== 'string' || request.maxInputTokens !== bound.maxInputTokens ||
          request.maxOutputTokens !== bound.maxOutputTokens ||
          !(request.signal instanceof AbortSignal) || request.signal.aborted) {
        throw new Error('invalid-desktop-flash-request')
      }

      let text = ''
      let usage: ReportedUsage | undefined
      let finish: string | undefined
      try {
        // One preparation and one stream. No provider switching, tools or retries.
        const prepared = await llm.prepareCall({
          provider: runtime.actualProvider,
          model: runtime.actualModel,
          maxTokens: bound.maxOutputTokens,
        }, request.signal)
        const config = prepared.config
        if (!config || config.provider !== runtime.actualProvider || config.model !== runtime.actualModel ||
            config.maxTokens !== bound.maxOutputTokens) return reply('failed', '')

        const message = createUserMessage({ content: [{ type: 'text', text: request.prompt }] })
        for await (const raw of prepared.stream({
          ...config,
          messages: [message],
          tools: [],
          signal: request.signal,
        })) {
          if (!raw || typeof raw !== 'object') continue
          const chunk = raw as { type?: unknown, text?: unknown, usage?: unknown, reason?: { kind?: unknown } }
          if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
          else if (chunk.type === 'usage') usage = chunk.usage as ReportedUsage
          else if (chunk.type === 'finish') finish = typeof chunk.reason?.kind === 'string' ? chunk.reason.kind : 'unknown'
        }
      } catch {
        return reply('failed', text, usage)
      }

      // A nominally successful stream is still unusable if it did not end cleanly
      // or omitted the usage needed to account for the physical request.
      const complete = finish === 'stop' || finish === 'max-tokens'
      return reply(complete && usage !== undefined ? 'ok' : 'failed', text, usage)
    },
  }
  return Object.freeze(client) satisfies FlashCompareClient
}
