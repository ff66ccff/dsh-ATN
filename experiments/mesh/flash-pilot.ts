/** One isolated DSH provider call. No agent loop, retry middleware or account switching. */
import type { Context } from '@deepseek-ai/cordis'
import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const provider = 'dsh-opencode-go'
const model = 'deepseek-v4.1-flash'
const pluginVersion = '0.5.4'
const limits = Object.freeze({ requests: 1, tools: 0, maxOutputTokens: 64, timeoutMs: 45_000, retries: 0 })
const prompt = 'Panel probe: loader=true, dependencies=true, renderCount=0. Mounted iff renderCount>0. Reply only mounted or unmounted.'
const promptSha256 = createHash('sha256').update(prompt).digest('hex')
type Mount = (ctx: Context) => void | Promise<void>

async function mountGo(ctx: Context) {
  const require = createRequire(import.meta.url)
  if (require('dsh-opencode-go/package.json').version !== pluginVersion) throw new Error()
  const go = await import('dsh-opencode-go')
  if (go.PROVIDER_ID !== provider || go.name !== 'llm-opencode-go') throw new Error()
  await ctx.plugin(go, {
    apiKeyEnv: 'OPENCODE_API_KEY', autoSwitch: false, freeEnabled: false, usageDisplay: 'off',
    retryPolicy: { mode: 'normal', maxRetries: 0 }, modelLimits: { [model]: { maxTokens: limits.maxOutputTokens } },
    requestTimeoutMs: limits.timeoutMs, streamIdleTimeoutMs: limits.timeoutMs,
  })
}

// The CLI owns its process. Never let two in-process fixtures share the temporary home.
let active = false
async function run(directory: string, fake?: Mount) {
  if (active) throw new Error('flash-pilot-busy')
  active = true
  const previous = process.env.DSH_HOME
  let home: string | undefined
  try {
    await mkdir(directory, { mode: 0o700 })
    home = await mkdtemp(join(tmpdir(), 'dsh-flash-'))
    process.env.DSH_HOME = home
    // Import provider dependencies only after isolation, before discovery or adapter registration.
    const { normalizeUsage } = await import('../telemetry.ts')
    const row = {
      mode: fake ? 'offline-fake' : 'live-smoke', provider, model, pluginVersion, limits, promptSha256,
      startedAt: new Date().toISOString(), elapsedMs: 0, status: 'blocked', reason: 'missing-credential' as string | null,
      dispatched: 0, usage: normalizeUsage(undefined), costMicroUsd: null, exact: null as boolean | null,
    }
    const start = performance.now()
    if (fake || process.env.OPENCODE_API_KEY?.trim()) {
      const signal = AbortSignal.timeout(limits.timeoutMs)
      row.reason = 'profile-unavailable'
      let ctx: Context | undefined
      try {
        const { Context } = await import('@deepseek-ai/cordis')
        const { default: LlmRuntime } = await import('@deepseek-ai/dsh-llm')
        ctx = new Context()
        ctx.baseUrl = import.meta.url
        await ctx.plugin(LlmRuntime)
        await (fake ?? mountGo)(ctx)
        if (!ctx.llm.listProviders().some(p => p.id === provider)) throw new Error()
        // Go 0.5.4 discovery forces a fresh GET and rejects non-live snapshots.
        row.reason = 'catalog-unavailable'
        const catalog = await ctx.llm.discoverModels('llm-opencode-go', { provider }, signal)
        if (!catalog.some(m => m.id === model)) {
          row.reason = 'model-not-visible'
          throw new Error()
        }
        row.reason = 'invalid-route-or-limits'
        const call = await ctx.llm.prepareCall({ provider, model, maxTokens: limits.maxOutputTokens }, signal)
        if (call.config.provider !== provider || call.config.model !== model ||
            call.config.maxTokens !== limits.maxOutputTokens || call.retryPolicy.mode !== 'normal' ||
            call.retryPolicy.maxRetries !== 0) throw new Error()
        signal.throwIfAborted()
        row.dispatched = 1
        row.reason = 'provider-failure'
        let text = '', stopped = false, usage: TokenUsage | undefined
        for await (const chunk of call.stream({
          ...call.config, signal, tools: [], messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
        })) {
          if (chunk.type === 'usage') {
            usage = chunk.usage
            row.usage = normalizeUsage(usage)
          }
          if (chunk.type === 'block-end' && chunk.block.type === 'text') text += chunk.block.text
          if (chunk.type === 'finish') {
            stopped = chunk.reason.kind === 'stop'
            if (chunk.reason.kind === 'max-tokens') row.reason = 'truncated'
            break
          }
        }
        signal.throwIfAborted()
        if (!stopped) throw new Error()
        row.reason = 'invalid-usage'
        if (row.usage.inputTokens === null || row.usage.outputTokens === null ||
            row.usage.outputTokens <= 0 || row.usage.outputTokens > limits.maxOutputTokens) throw new Error()
        row.exact = text.trim() === 'unmounted'
        row.reason = row.exact ? null : 'wrong-answer'
        row.status = row.exact ? 'ok' : 'failed'
      } catch {
        if (signal.aborted) row.reason = 'timeout'
        if (row.dispatched) row.status = 'failed'
      } finally {
        await ctx?.fiber.dispose()
      }
    }
    row.elapsedMs = Math.ceil(performance.now() - start)
    await writeFile(join(directory, 'result.json'), JSON.stringify(row, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    return row
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    active = false
    if (home) await rm(home, { recursive: true, force: true })
  }
}

export function runOfflineFlash(directory: string, mount: Mount) {
  if (typeof mount !== 'function') throw new Error('fake-required')
  return run(directory, mount)
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values } = parseArgs({ options: { smoke: { type: 'boolean' }, out: { type: 'string' } } })
    if (!values.smoke || !values.out) throw new Error()
    const row = await run(resolve(values.out))
    console.log(JSON.stringify(row))
    if (row.status !== 'ok') process.exitCode = 1
  } catch {
    console.error(JSON.stringify({ error: 'invalid-arguments-or-setup' }))
    process.exitCode = 2
  }
}
