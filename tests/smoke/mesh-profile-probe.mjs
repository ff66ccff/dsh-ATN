/** Child of mesh-profile.mjs. Use the CLI's own installation anchor, never the root's legacy peers. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { buildSync } from 'esbuild'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const cwd = process.cwd()
assert.equal(process.env.DSH_HOME, resolve(cwd, '../home/dsh'), 'Run mesh-profile.mjs')
const cli = join(process.env.DSH_SOURCE, 'apps/cli')
const require = createRequire(join(cli, 'package.json'))
const { runProfile } = await import(pathToFileURL(join(cli, 'lib/profile-boot.js')))
const { loadLayeredEnv, loadOverlayPatches, composeEntries, readProfilePatches, recomposeProfile } =
  require('@deepseek-ai/dsh-app-boot')
const { LlmAdapter, createUserMessage, isAgentLoopRequest } = require('@deepseek-ai/dsh-llm')
const log = value => console.log('MESH_PROFILE ' + JSON.stringify(value))
const preset = 'autonomous-mesh'
const profile = 'mesh-smoke'
const patch = join(cwd, 'smoke.patch.yml')
const base = ['web-runtime', 'harness-dev-context', 'remote-connection', 'modules', 'client-hmr', 'hmr']
  .map(id => ({ id, disabled: true }))
base.push({ id: 'ui-cua', config: { enabled: false } })
// Compile only the local decorator. The Service and the Gateway must share the host's Typert module.
const observer = join(cwd, 'profile-observer.mjs')
const protocol = join(process.env.DSH_SOURCE, 'packages/typert/protocol/lib/index.js')
buildSync({
  entryPoints: [resolve(import.meta.dirname, '../integration/mesh/profile-observer.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'es2023', outfile: observer,
  alias: { '@deepseek-ai/dsh-typert-protocol': pathToFileURL(protocol).href }, external: ['file:*'],
})
const toolsUrl = new URL('./mesh-profile-tools.mjs', import.meta.url).href
const experimental = {
  insert: [
    { id: 'mesh-observer-smoke', name: pathToFileURL(observer).href },
    { id: 'preset-mesh-smoke', name: '@deepseek-ai/dsh-agent-preset',
      config: { id: preset, name: 'Mesh (smoke only)', plugins: [
        { id: 'mesh-tools', name: toolsUrl },
      ] } },
  ],
}
const bundle = composeEntries([loadOverlayPatches('dsh', resolve(import.meta.dirname, '../../cordis.patch.yml'))])
assert.deepEqual(bundle.map(row => row.id).sort(), ['atn', 'cce', 'preset-atn', 'preset-cce', 'preset-vaf', 'vaf'])
assert.doesNotMatch(JSON.stringify(bundle), /autonomous-mesh|meshObserver|dsh-atn\/mesh|mesh_open/)
writeFileSync(patch, JSON.stringify(base))
const { ctx, shutdown } = await runProfile({
  profile, fromDefaultProfile: 'web', environment: loadLayeredEnv('dsh'),
  patchFiles: [patch], args: ['--no-open', '--port', '0'],
})

class LocalScript extends LlmAdapter {
  requests = []
  async resolveModel(provider, id) {
    return { provider, id, name: id, context: { contextWindow: 100000 } }
  }
  async *stream(request) {
    this.requests.push(request)
    const invoke = isAgentLoopRequest(request) && request.tools?.some(tool => tool.name === 'mesh_open')
      && !this.requests.slice(0, -1).some(previous => previous.sessionId === request.sessionId && isAgentLoopRequest(previous))
    const denied = invoke && request.sessionId.startsWith('denied-')
    const block = invoke
      ? { type: 'tool-call', id: 'read-1', name: 'mesh_open', arguments: '{"ref":{"id":"fixture","version":"1"}}' }
      : { type: 'text', text: 'done' }
    // Keep the same valid tool call. Only the preceding split, unowned claim differs.
    if (denied) {
      yield { type: 'block-start', blockType: 'text', index: 0 }
      for (const text of ['[source:un', 'read@1]']) yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: '[source:unread@1]' } }
    }
    const index = denied ? 1 : 0
    yield { type: 'block-start', blockType: block.type, index }
    yield invoke
      ? { type: 'tool-call-delta', index, id: block.id, name: block.name, argumentsDelta: block.arguments }
      : { type: 'text-delta', index, text: block.text }
    yield { type: 'block-end', index, block }
    yield { type: 'finish', reason: { kind: invoke ? 'tool-calls' : 'stop' } }
  }
}

const adapter = new LocalScript()
const streams = []
const calls = []
async function roster(enabled) {
  const rows = await ctx.agentPresets.list()
  const mesh = rows.filter(row => row.id === preset)
  log({ presets: rows.map(row => row.id), broken: rows.filter(row => row.broken).map(row => row.id) })
  assert.equal(ctx.agentPresets.defaultId, 'standard')
  assert.equal(mesh.length, enabled ? 1 : 0)
  assert.equal(mesh[0]?.broken, undefined)
  const active = ctx.agentPresets.inspectCompositions().filter(row => row.id === preset)
  assert.equal(active.length, mesh.length)
  if (enabled) {
    assert.deepEqual(active[0].modules.map(row => row.moduleName), [toolsUrl])
    assert.deepEqual(active[0].leakedServices, [])
  }
  assert.equal(ctx.tools.getAll().some(tool => tool.name.startsWith('mesh_')), false)
  if (!enabled) assert.equal(ctx.get('meshObserver'), undefined)
}

async function turn(sessionId, id) {
  const handle = await ctx.agents.create({
    sessionId, meta: { cwd, agentPreset: id },
    agentOptions: { provider: 'profile-smoke', model: 'local-script' },
    setup: async agentCtx => { await ctx.agentPresets.mount(agentCtx, id) },
  })
  try {
    handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Read fixture.' }], source: { kind: 'user' } }))
    await handle.agent.whenIdle()
    const requests = adapter.requests.filter(request => request.sessionId === sessionId && isAgentLoopRequest(request))
    assert.ok(requests.length, 'missing AgentLoop adapter request for ' + sessionId)
    const tools = requests[0].tools ?? []
    const names = tools.map(tool => tool.name).sort()
    const schema = JSON.stringify(tools)
    log({ sessionId, names, bytes: Buffer.byteLength(schema), sha256: createHash('sha256').update(schema).digest('hex'),
      requests: requests.length, streams: streams.filter(value => value === sessionId).length,
      meshDispatches: calls.filter(value => value === sessionId).length })
    assert.equal(streams.filter(value => value === sessionId).length, requests.length)
    if (id === 'standard') {
      assert.ok(names.length > 0)
      assert.deepEqual(names.filter(name => name.startsWith('mesh_')), [])
    } else {
      assert.deepEqual(names, ['mesh_open'], 'experimental tool missing or leaked extra tools')
      assert.deepEqual(tools[0].parameters.required, ['ref'])
      if (sessionId.startsWith('denied-')) {
        const events = handle.agent.session.snapshotEvents()
        const types = events.map(event => event.type)
        log({ sessionId, rejectedEvents: types })
        assert.equal(requests.length, 1)
        assert.equal(calls.includes(sessionId), false)
        assert.equal(types.includes('tool/call'), false)
        const end = events.findLast(event => event.type === 'turn/end')
        assert.equal(end?.data.reason.error?.message, 'evidence-not-owned')
        assert.ok(!JSON.stringify(events).includes('unread'))
        return
      }
      assert.equal(requests.length, 2)
      const result = requests[1].messages.find(message => message.role === 'tool')
      assert.ok(result && !result.isError, 'expected successful tool result in next request')
      assert.deepEqual(result.content, [{ type: 'text', text: 'PROFILE_READ_OK' }])
      assert.deepEqual(calls.filter(value => value === sessionId), [sessionId])
      const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
      const other = ctx.connection.createPeer({ principal: { kind: 'owner' } })
      const snapshot = (peer, target = sessionId) => ctx.typertGateway.invoke({
        peer, namespace: 'meshObserver', method: 'snapshot', args: { target: { sessionId: target } },
      })
      const visitor = ctx.connection.createPeer({ principal: { kind: 'smoke-visitor' } })
      await assert.rejects(snapshot(visitor), { code: 'remote-access/denied' })
      const observer = ctx.get('meshObserver')
      assert.ok(observer, 'missing test observer')
      const revoke = observer.bindReader(owner, sessionId)
      assert.deepEqual(await snapshot(owner), { contacts: [], reads: [{ by: sessionId, material: 'fixture', version: '1' }] })
      assert.equal(await snapshot(other), null)
      assert.equal(await snapshot(owner, 'standard-before'), null)
      await assert.rejects(ctx.typertGateway.invoke({ peer: owner, namespace: 'meshObserver', method: 'bindReader', args: {} }),
        { code: 'gateway/invocation-unavailable' })
      revoke()
      assert.equal(await snapshot(owner), null)
      log({ sessionId, readOnly: true, observer: 'test peer grant, unbound, wrong session, revoked' })
    }
  } finally { await handle.dispose() }
}

try {
  assert.equal(ctx.profileContext.home, process.env.DSH_HOME)
  assert.equal(ctx.profileContext.cwd, cwd)
  assert.equal(ctx.profileContext.runtimeVersion, '0.4.0-alpha.1')
  log({ bundles: ctx.profileContext.startedBundles, productionRows: bundle.map(row => row.id) })
  ctx.llm.registerAdapter(['profile-smoke'], adapter)
  ctx.on('llm/stream', async function* (request, next) {
    if (isAgentLoopRequest(request)) streams.push(request.sessionId)
    yield* next()
  })
  ctx.on('tools/execute', async (exec, next) => {
    if (exec.name === 'mesh_open') calls.push(exec.agent.id)
    return next()
  })
  await roster(false)
  await turn('standard-before', 'standard')
  for (const pass of [1, 2]) {
    for (const enabled of [true, false]) {
      writeFileSync(patch, JSON.stringify(enabled ? [...base, experimental] : base))
      const result = await recomposeProfile(ctx, readProfilePatches('dsh', ctx.profileContext), 'dsh')
      log({ pass, enabled, warnings: result.warnings.length })
      assert.deepEqual(result.warnings, [])
      await roster(enabled)
      await turn((enabled ? 'mesh-' : 'standard-') + pass, enabled ? preset : 'standard')
      if (enabled) {
        await turn('denied-' + pass, preset)
        await turn('standard-during-' + pass, 'standard')
      } else {
        const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
        await assert.rejects(ctx.typertGateway.invoke({
          peer, namespace: 'meshObserver', method: 'snapshot', args: { target: { sessionId: 'mesh-' + pass } },
        }), { code: 'gateway/invocation-unavailable' })
      }
    }
  }
  console.log('MESH_PROFILE complete')
} finally {
  await shutdown.shutdown(0)
}
