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
const cell = job?.mode === 'cell'
const actions = []
let bodyBytes = 0
let calls = 0

// Derive the serial answer entirely from the materials in the current user message.
function serialAction({ index, reads, last, results }) {
  assert.equal(reads.length, calls - 1)
  assert.equal(last, reads.length ? 'read' : null)
  assert.deepEqual(results, reads.length ? [reads.at(-1).ref] : [])
  const next = reads.length ? reads.at(-1).body.next : index[0]
  if (next) {
    assert.deepEqual(index.at(-1), next)
    return { action: 'read', refs: [next] }
  }
  const { version, endpoint } = reads.at(-1).body.releases.find(row => row.state === 'current')
  bodyBytes = reads.reduce((sum, row) => sum + Buffer.byteLength(JSON.stringify(row.body)), 0)
  return { action: 'submit', answer: { version, endpoint, sources: reads.map(row => row.ref) } }
}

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
      if (cell) {
        assert.deepEqual(Object.keys(brief).sort(), ['index', 'last', 'reads', 'results', 'task'])
        const action = serialAction(brief)
        actions.push(action.action)
        text = JSON.stringify(action)
      } else {
        assert.deepEqual(Object.keys(brief).sort(), ['index', 'last', 'reads', 'task'])
        assert.deepEqual(brief.reads, [])
        text = JSON.stringify({ action: 'read', refs: [brief.index[0]] })
      }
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
  const bind = () => bindDesktopFlashProfile(ctx, createUserMessage, limits)
  const first = bind()
  const bindings = [first]
  const client = cell ? {
    ...first,
    async send(request) {
      const binding = calls === 0 ? first : bind()
      assert.deepEqual(binding.runtime, first.runtime)
      if (binding !== first) bindings.push(binding)
      return binding.send(request)
    },
  } : first
  const request = { ...limits, model: provider + '/' + model, prompt: 'Offline fixture', signal: AbortSignal.timeout(5000) }
  const solo = job ? await runFlashSoloOne({ ...job, client }) : undefined
  if (!job) assert.deepEqual(await client.send(request), { status: 'ok', text: 'OK', usage })
  for (const binding of bindings) await assert.rejects(binding.send(request), /already-dispatched/)
  assert.equal(calls, cell ? 4 : 1)
  assert.equal(bindings.length, calls)
  assert.equal(network, 0)
  console.log('FLASH_OFFLINE ' + JSON.stringify({
    node: process.version, runtime: getDshRuntimeVersion(), startedBundles: ctx.profileContext.startedBundles,
    calls, network, tools: 0, retries: 0, costClaimsAllowed: false, solo,
    ...(cell ? { actions, bodyBytes, usagePerRequest: usage } : { usage }),
  }))
} finally {
  await shutdown.shutdown(0)
}
assert.equal(network, 0)
console.log('FLASH_OFFLINE complete')
