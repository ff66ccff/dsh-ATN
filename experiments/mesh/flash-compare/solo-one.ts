import { createHash } from 'node:crypto'
import { parseAction } from '../astra-pilot/protocol.ts'
import { register, start } from '../corpus/index.ts'
import type { DesktopFlashRuntime } from '../desktop-flash-client.ts'
import { FLASH_ROUTE, type FlashCompareClient } from '../flash-compare-runner.ts'
import { runPilotAttempt } from '../live-runner.ts'
import { mapDshProviderUsage, type CanonicalUsage } from '../provider-usage.ts'
import { loadFlashCompareManifest, loadFlashFixtures, verifyFlashCompareCatalog } from './protocol.ts'

type SoloInput = {
  manifestFile: string
  manifestSha256: string
  catalogFile: string
  bank: string
  cellIndex: number
  client: FlashCompareClient & { readonly runtime: DesktopFlashRuntime }
  signal?: AbortSignal
}

type Status = 'unknown-usage' | 'bound-exceeded' | 'provider-failed' | 'invalid-action' |
  'timeout' | 'cancelled' | 'read' | 'denied' | 'submitted'

/** Dispatch only the opening action. No follow-up, external update, hidden score or price claim. */
export async function runFlashSoloOne(input: SoloInput) {
  const { client, cellIndex, manifestSha256 } = input
  input.signal?.throwIfAborted()
  const manifest = loadFlashCompareManifest(input.manifestFile, manifestSha256)
  const cell = manifest.cells[cellIndex]
  if (!Number.isSafeInteger(cellIndex) || cell?.arm !== 'solo-one' || cell.status !== 'enabled' ||
      cell.execution !== 'offline-solo-one') throw new Error('invalid-flash-solo-cell')
  const { runtime } = client
  const { provider, id } = manifest.model
  if (client.routeId !== FLASH_ROUTE.id || runtime.runtimeAlias ||
      runtime.requestedProvider !== provider || runtime.requestedModel !== id ||
      runtime.actualProvider !== provider || runtime.actualModel !== id) throw new Error('flash-route-mismatch')
  verifyFlashCompareCatalog(manifest, input.catalogFile)
  const fixture = loadFlashFixtures(manifest, input.bank).find(f => register(f).id === cell.questionId)
  if (!fixture) throw new Error('missing-flash-fixture')
  const { limits } = manifest
  let readBytes = 0
  const trial = start(fixture, cell.questionSha256, bytes => {
    if (bytes > limits.readBytes) return false
    readBytes = bytes
    return true
  })
  const { task, index } = trial.brief
  const prompt = [
    '只执行首个动作。仅输出一个 JSON 对象，不加解释。',
    '读取一份材料用 {"action":"read","refs":[{"id":"…","version":"…"}]}，只使用 index 中的定位符。',
    '直接提交完整答案用 {"action":"submit","answer":{}}。',
    JSON.stringify({ task, index, reads: [], last: null }),
  ].join('\n')
  const request = Object.freeze({
    model: FLASH_ROUTE.id, reasoning: FLASH_ROUTE.reasoning,
    kind: 'main' as const, prompt, attempt: 1,
    idempotencyKey: createHash('sha256').update(JSON.stringify([manifestSha256, cellIndex, 1])).digest('hex'),
  })
  const quote = client.quote(request)
  if (quote?.maxInputTokens !== limits.maxInputTokens || quote.maxOutputTokens !== limits.maxOutputTokens) {
    throw new Error('flash-bound-mismatch')
  }

  const deadline = AbortSignal.timeout(limits.requestMs)
  const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline
  let requests = 0
  let usage: CanonicalUsage | null = null
  const report = (status: Status) => ({
    manifestSha256, cellIndex, cell, status, requests, usage, readBytes, costMicroUsd: null, costClaimsAllowed: false,
  })
  let reply: Awaited<ReturnType<FlashCompareClient['send']>>
  try {
    reply = await runPilotAttempt(signal, () => {
      requests++
      return client.send(Object.freeze({
        ...request, signal, maxInputTokens: limits.maxInputTokens, maxOutputTokens: limits.maxOutputTokens,
        maxCostMicroUsd: null,
      }))
    })
    usage = mapDshProviderUsage(reply.usage)
  } catch {
    if (signal.aborted) return report(deadline.aborted ? 'timeout' : 'cancelled')
    return report('unknown-usage')
  }
  if (signal.aborted) return report(deadline.aborted ? 'timeout' : 'cancelled')
  if (usage.inputTokens > limits.maxInputTokens || usage.outputTokens > limits.maxOutputTokens) {
    return report('bound-exceeded')
  }
  if (reply.status !== 'ok') return report('provider-failed')
  if (typeof reply.text !== 'string' || Buffer.byteLength(reply.text) > limits.actionBytes) return report('invalid-action')
  let action: ReturnType<typeof parseAction>
  try { action = parseAction('solo-one', reply.text) } catch { return report('invalid-action') }
  if (action.action === 'submit') {
    trial.submit(action.answer)
    return report('submitted')
  }
  return report(trial.read(action.refs[0]) === null ? 'denied' : 'read')
}
