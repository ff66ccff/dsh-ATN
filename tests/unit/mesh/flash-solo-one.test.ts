import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { frozenSoloFixture } from '../../fixtures/flash-compare.ts'
import { loadFlashCompareManifest } from '../../../experiments/mesh/flash-compare/protocol.ts'
import { runFlashSoloOne } from '../../../experiments/mesh/flash-compare/solo-one.ts'
import { loadTaskbank } from '../../../experiments/mesh/corpus/taskbank.ts'
import { register } from '../../../experiments/mesh/corpus/index.ts'
import { FLASH_ROUTE, type FlashCompareClient } from '../../../experiments/mesh/flash-compare-runner.ts'
import { resolveDesktopFlashRoute } from '../../../experiments/mesh/desktop-flash-client.ts'

const limits = { maxInputTokens: 4096, maxOutputTokens: 4096 }
const usage = { inputTokens: 8, outputTokens: 3, totalTokens: 11, cacheReadTokens: 2, reasoningTokens: 1 }
const runtime = resolveDesktopFlashRoute([{ id: 'dsh-opencode-go' }])

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'flash-solo-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const input = frozenSoloFixture(root)
  const manifest = loadFlashCompareManifest(input.manifestFile, input.manifestSha256)
  const cell = manifest.cells[input.cellIndex]
  const { fixtures } = loadTaskbank(input.bank, manifest.bankSha256)
  const fixture = fixtures.find(f => register(f).sha256 === cell.questionSha256)!
  const calls: Parameters<FlashCompareClient['send']>[0][] = []
  const client = {
    runtime, routeId: FLASH_ROUTE.id, quote: () => limits,
    async send(request) {
      calls.push(request)
      const text = JSON.stringify({ action: 'read', refs: [fixture.brief.index[0]] })
      return { status: 'ok', usage, text }
    },
  } satisfies FlashCompareClient & { runtime: typeof runtime }
  return { input, manifest, fixture, cell, client, calls }
}

test('one pinned solo opening request exposes just the public brief and meters one legal read', async t => {
  const { input, cell, client, fixture, calls } = setup(t)
  const result = await runFlashSoloOne({ ...input, client })
  assert.equal(calls.length, 1)
  const [request] = calls
  assert.equal(request.model, FLASH_ROUTE.id)
  assert.equal(request.kind, 'main')
  assert.equal(request.attempt, 1)
  assert.equal(request.maxInputTokens, 4096)
  assert.equal(request.maxOutputTokens, 4096)
  assert.equal(request.maxCostMicroUsd, null)
  assert.match(request.prompt, /只执行首个动作/)
  assert.doesNotMatch(request.prompt, /若收到更新|重新读取/)
  assert.match(request.prompt, /"action":"read"/)
  assert.ok(request.prompt.includes(JSON.stringify(fixture.brief.task)))
  assert.ok(request.prompt.includes(JSON.stringify(fixture.brief.index)))
  assert.ok(!request.prompt.includes(JSON.stringify(fixture.oracle)))
  for (const material of fixture.materials) assert.ok(!request.prompt.includes(JSON.stringify(material.body)))
  assert.equal(result.status, 'read')
  assert.equal(result.readBytes, Buffer.byteLength(JSON.stringify(fixture.materials[0].body)))
  assert.equal(result.requests, 1)
  assert.equal(result.cell.questionSha256, cell.questionSha256)
  assert.equal(result.cell.seed, cell.seed)
  assert.equal(result.costClaimsAllowed, false)
  assert.equal(result.costMicroUsd, null)
  assert.deepEqual(result.usage, { inputTokens: 8, outputTokens: 3, cacheReadTokens: 2, cacheWriteTokens: 0, reasoningTokens: 1 })
  assert.ok(!JSON.stringify(result).includes(fixture.brief.index[0].id))
})

test('cancellation at reply settlement retains measured usage without applying the action', async t => {
  const { input, client, calls } = setup(t)
  const stop = new AbortController()
  const result = await runFlashSoloOne({
    ...input, signal: stop.signal,
    client: { ...client, async send(request) {
      const reply = await client.send(request)
      stop.abort()
      return reply
    } },
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].signal.aborted, true)
  assert.equal(result.status, 'cancelled')
  assert.equal(result.usage?.inputTokens, 8)
  assert.equal(result.readBytes, 0)
})

test('wrong pin, catalog, bank, reserved arms, alias and bounds all stop before dispatch', async t => {
  const { input, client, manifest, calls } = setup(t)
  const bad = { ...input, client }
  for (const cellIndex of [-1, 0.5, 36, ...manifest.cells.flatMap((cell, i) => cell.arm === 'solo-one' ? [] : [i])]) {
    await assert.rejects(runFlashSoloOne({ ...bad, cellIndex }))
  }
  await assert.rejects(runFlashSoloOne({ ...bad, manifestSha256: 'a'.repeat(64) }))
  await assert.rejects(runFlashSoloOne({ ...bad, bank: input.catalogFile }))
  await assert.rejects(runFlashSoloOne({ ...bad, client: { ...client, routeId: 'other' } }))
  await assert.rejects(runFlashSoloOne({ ...bad, client: { ...client, runtime: resolveDesktopFlashRoute([{ id: 'dsh-opencode-free' }]) } }))
  await assert.rejects(runFlashSoloOne({ ...bad, client: { ...client, quote: () => ({ ...limits, maxInputTokens: 4097 }) } }))
  await assert.rejects(runFlashSoloOne({ ...bad, signal: AbortSignal.abort() }))
  writeFileSync(input.catalogFile, '{}')
  await assert.rejects(runFlashSoloOne(bad))
  assert.equal(calls.length, 0)
})

test('invalid usage, oversized actions, failed providers and quota errors cannot retry or disclose output', async t => {
  const { input, client, fixture } = setup(t)
  const text = '{"action":"submit","answer":{"hidden":"private-reply"}}'
  const ok = { status: 'ok', usage, text } as const
  const cases: [Awaited<ReturnType<FlashCompareClient['send']>>, string][] = [
    [ok, 'submitted'],
    [{ ...ok, usage: undefined }, 'unknown-usage'],
    [{ ...ok, usage: { ...usage, totalTokens: 12 } }, 'unknown-usage'],
    [{ ...ok, usage: { ...usage, cacheWriteTokens: 8 } }, 'unknown-usage'],
    [{ ...ok, usage: { ...usage, reasoningTokens: 4 } }, 'unknown-usage'],
    [{ ...ok, usage: { inputTokens: 4097, outputTokens: 1 } }, 'bound-exceeded'],
    [{ ...ok, usage: { inputTokens: 1, outputTokens: 4097 } }, 'bound-exceeded'],
    [{ ...ok, status: 'retryable' }, 'provider-failed'],
    [{ ...ok, status: 'failed' }, 'provider-failed'],
    [{ ...ok, text: text + ' '.repeat(16384) }, 'invalid-action'],
    [{ ...ok, text: '{"action":"read","action":"submit","answer":{}}' }, 'invalid-action'],
    [{ ...ok, text: JSON.stringify({ action: 'read', refs: [...fixture.brief.index, ...fixture.brief.index] }) }, 'invalid-action'],
    [{ ...ok, text: JSON.stringify({ action: 'read', refs: [{ id: '0'.repeat(24), version: 'r1' }] }) }, 'denied'],
  ]
  let calls = 0
  for (const [reply, expected] of cases) {
    const result = await runFlashSoloOne({ ...input, client: { ...client, send: async () => { calls++; return reply } } })
    assert.equal(result.status, expected)
    assert.equal(result.requests, 1)
    assert.equal(result.costClaimsAllowed, false)
    assert.equal(result.costMicroUsd, null)
    assert.equal(result.usage === null, expected === 'unknown-usage')
    assert.doesNotMatch(JSON.stringify(result), /private-reply/)
  }
  const error = await runFlashSoloOne({ ...input, client: { ...client, send: async () => {
    calls++
    throw new Error('FREE_QUOTA private-reply')
  } } })
  assert.equal(error.status, 'unknown-usage')
  assert.equal(error.usage, null)
  assert.doesNotMatch(JSON.stringify(error), /private-reply/)
  assert.equal(calls, cases.length + 1)
})
