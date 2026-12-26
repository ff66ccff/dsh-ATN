/** Isolated child of native.mjs. Only the in-memory Responses fixture can answer. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const cwd = process.cwd()
assert.equal(process.env.DSH_HOME, resolve(cwd, '../home/dsh'))
const result = resolve(cwd, '../probe.json')
const model = 'ccs-pirte-copy/gpt-6.3-astra'
const provider = 'offline-responses'
const selection = { provider, model, reasoningEffort: 'max' }
const matches = options => options.provider === provider && options.model === model && options.reasoningEffort === 'max'
const baseURL = 'http://127.0.0.1:1/v1'
const usage = { input_tokens: 3, output_tokens: 1, total_tokens: 4 }
const item = { type: 'message', id: 'msg_fixture', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }
const events = [
  { type: 'response.created', response: { id: 'resp_fixture' } },
  { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } },
  { type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: 'ok' },
  { type: 'response.output_item.done', output_index: 0, item },
  { type: 'response.completed', response: { id: 'resp_fixture', status: 'completed', output: [item], usage } },
]

let phase = 'boot'
let arm
let active = 0
// No passthrough. Validate the serialized provider payload, including the full prefixed slug.
globalThis.fetch = async (url, init) => {
  assert.equal(String(url), baseURL + '/responses')
  assert.equal(active, 1)
  const call = arm.calls.at(-1)
  assert.equal(call.model, undefined)
  const body = JSON.parse(init.body)
  assert.equal(body.model, model)
  assert.equal(body.reasoning?.effort, 'max')
  call.model = body.model
  call.effort = body.reasoning.effort
  call.tools = body.tools.map(tool => tool.name)
  return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''), {
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

async function probe() {
  const cli = join(process.env.DSH_SOURCE, 'apps/cli')
  const require = createRequire(join(cli, 'package.json'))
  const { runProfile } = await import(pathToFileURL(join(cli, 'lib/profile-boot.js')))
  const { loadLayeredEnv } = require('@deepseek-ai/dsh-app-boot')
  const { isAgentLoopRequest, createUserMessage } = require('@deepseek-ai/dsh-llm')
  const { resolveChildAgentOptions } = require('@deepseek-ai/dsh-subagent')
  const patch = join(cwd, 'offline.patch.yml')
  const disabled = ['web-runtime', 'harness-dev-context', 'remote-connection', 'modules', 'client-hmr', 'hmr',
    'session-title-llm', 'llm-retry']
  process.env.NATIVE_FAKE_ONLY = randomUUID()
  writeFileSync(patch, JSON.stringify([
    ...disabled.map(id => ({ id, disabled: true })),
    { id: 'ui-cua', config: { enabled: false } },
    { id: 'llm-pi-ai', config: { providers: { [provider]: {
      api: 'openai-responses', baseURL, apiKeyEnv: 'NATIVE_FAKE_ONLY', transport: 'sse',
      reasoning: 'max', models: [{ id: model, reasoningEfforts: { max: 'max' } }],
      retryPolicy: { mode: 'normal', maxRetries: 0 },
    } } } },
  ]))
  const { ctx, shutdown } = await runProfile({
    profile: 'native-probe', fromDefaultProfile: 'web', environment: loadLayeredEnv('dsh'),
    patchFiles: [patch], args: ['--no-open', '--port', '0'],
  })
  try {
    const dshVersion = ctx.profileContext.runtimeVersion
    assert.equal(dshVersion, '0.4.0-alpha.1')
    assert.equal(ctx.profileContext.home, process.env.DSH_HOME)
    assert.equal(ctx.agentPresets.defaultId, 'standard')
    const arms = []
    const errors = []
    ctx.on('agent/error', () => { errors.push('agent') })
    ctx.on('tools/execute', async () => { throw new Error('tools disabled in offline probe') })
    ctx.on('subagent/start', () => { arm.spawns++ })
    ctx.on('agent/inbox/inserted', ({ agent, message: { source } }) => {
      if (source.kind === 'agent-message' || source.kind === 'subagent-settled') {
        arm.communication.push({ kind: source.kind, from: source.senderSessionId, to: agent.id })
      }
    })
    ctx.on('llm/stream', async function* (request, next) {
      phase = 'request'
      assert.ok(isAgentLoopRequest(request) && matches(request))
      assert.equal(active, 0)
      assert.equal(arm.calls.length, 0)
      const agent = ctx.agents.get(request.sessionId)
      assert.equal(agent.id, 'root-' + arm.arm)
      const call = {
        member: 'root', permission: ctx.permissionPresets.current(agent.session),
        childDefaultsMatch: matches(resolveChildAgentOptions(agent, undefined, 1)),
        teamPolicy: JSON.stringify(request.messages).includes('team:policy'),
      }
      arm.calls.push(call)
      arm.peakRequests = Math.max(arm.peakRequests, ++active)
      phase = 'transport'
      try {
        for await (const chunk of next()) {
          if (chunk.type === 'usage') {
            const { inputTokens, outputTokens, totalTokens } = chunk.usage
            call.usage = { inputTokens, outputTokens, totalTokens }
          }
          yield chunk
        }
      } finally { active-- }
    })
    for (const id of ['N', 'P']) {
      phase = 'mount'
      const handle = await ctx.agents.create({
        sessionId: 'root-' + id, meta: { cwd, agentPreset: 'standard' }, agentOptions: selection,
        setup: async agentCtx => { await ctx.agentPresets.mount(agentCtx, 'standard') },
      })
      try {
        const { agent } = handle
        await ctx.agentTeams.setEnabled(agent, id === 'N')
        arm = {
          arm: id, preset: 'standard', team: ctx.agentTeams.isEnabled(agent),
          maxDepth: ctx.subagents.resolveMaxDepth(), maxActiveSubagents: ctx.subagents.maxActiveSubagents,
          calls: [], communication: [], spawns: 0, peakRequests: 0,
        }
        phase = 'dispatch'
        agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Offline fixture.' }], source: { kind: 'user' } }))
        await agent.whenIdle()
        assert.equal(errors.length, 0)
        assert.equal(arm.calls.length, 1)
        assert.equal(arm.spawns, 0)
        assert.ok(arm.calls[0].usage && arm.calls[0].model)
        arms.push(arm)
      } finally { await handle.dispose() }
    }
    return { dshVersion, arms }
  } finally { await shutdown.shutdown(0) }
}

try { writeFileSync(result, JSON.stringify(await probe())) }
catch {
  writeFileSync(result, JSON.stringify({ reason: phase }))
  process.exitCode = 1
}
