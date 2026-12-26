import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { Socket } from 'node:net'
import { dirname, join } from 'node:path'
import { bindDesktopFlashProfile } from '../../experiments/mesh/desktop-flash-client.ts'
import { runFlashSoloOne } from '../../experiments/mesh/flash-compare/solo-one.ts'

assert.equal(process.env.DSH_HOME, join(process.cwd(), 'dsh'))
assert.equal(process.env.ELECTRON_RUN_AS_NODE, '1')
let network = 0
function blocked() { network++; throw new Error('network-disabled') }
Socket.prototype.connect = blocked
globalThis.fetch = blocked
syncBuiltinESMExports()
const require = createRequire(join(dirname(process.execPath), 'resources/app.asar/dsh/package.json'))
const { runProfile } = require('@deepseek-ai/dsh/lib/profile-boot.js')
const { initProfile, resolveProfileDir, getDshRuntimeVersion } = require('@deepseek-ai/dsh-app-boot')
const { createLaunchEnvironmentSnapshot } = require('@deepseek-ai/dsh-launch-environment')
const { LlmAdapter, createUserMessage, resolveRetryPolicy } = require('@deepseek-ai/dsh-llm')
const profile = 'flash-offline'
const dir = resolveProfileDir(profile)
assert.equal(dir, join(process.env.DSH_HOME, 'profiles', profile))
initProfile(dir, [])
const patch = join(process.cwd(), 'llm.patch.yml')
writeFileSync(patch, JSON.stringify([{ insert: [{ id: 'llm', name: '@deepseek-ai/dsh-llm' }] }]))
const { ctx, shutdown } = await runProfile({
  profile, environment: createLaunchEnvironmentSnapshot([]), patchFiles: [patch], args: ['--no-open'],
})
const usage = { inputTokens: 4, outputTokens: 2, totalTokens: 6 }
const provider = 'dsh-opencode-go'
const model = 'deepseek-v4.1-flash'
const job = existsSync('job.json') ? JSON.parse(readFileSync('job.json', 'utf8')) : null
let calls = 0
class Offline extends LlmAdapter {
  providerRetryPolicy() { return resolveRetryPolicy({ mode: 'normal', maxRetries: 0 }, 'offline') }
  async resolveModel() { return { provider, id: model, name: model } }
  async *stream(options) {
    calls++
    assert.equal(options.provider, provider)
    assert.equal(options.model, model)
    assert.equal(options.maxTokens, 4096)
    assert.deepEqual(options.tools, [])
    assert.equal(options.messages.length, 1)
    assert.equal(options.messages[0].role, 'user')
    assert.ok(options.messages[0].id)
    let text = 'OK'
    if (job) {
      const prompt = options.messages[0].content[0].text
      const brief = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1))
      assert.deepEqual(Object.keys(brief).sort(), ['index', 'last', 'reads', 'task'])
      assert.deepEqual(brief.reads, [])
      text = JSON.stringify({ action: 'read', refs: [brief.index[0]] })
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'usage', usage }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}
try {
  assert.deepEqual(ctx.llm.listProviders(), [])
  ctx.llm.registerAdapter([provider], new Offline())
  console.log('FLASH_OFFLINE adapter-ready')
  const limits = { maxInputTokens: 4096, maxOutputTokens: 4096 }
  const client = bindDesktopFlashProfile(ctx, createUserMessage, limits)
  const request = { ...limits, model: provider + '/' + model, prompt: 'Offline fixture', signal: AbortSignal.timeout(5000) }
  const solo = job ? await runFlashSoloOne({ ...job, client }) : undefined
  if (!job) assert.deepEqual(await client.send(request), { status: 'ok', text: 'OK', usage })
  await assert.rejects(client.send(request), /already-dispatched/)
  assert.equal(calls, 1)
  assert.equal(network, 0)
  console.log('FLASH_OFFLINE ' + JSON.stringify({
    node: process.version, runtime: getDshRuntimeVersion(), startedBundles: ctx.profileContext.startedBundles,
    calls, network, tools: 0, retries: 0, usage, costClaimsAllowed: false, solo,
  }))
} finally {
  await shutdown.shutdown(0)
}
console.log('FLASH_OFFLINE complete')
