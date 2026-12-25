/** Copied into the disposable profile so imports use its installed packages. */
import { strict as assert } from 'node:assert'
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'

export const inject = ['appReady', 'appExit', 'agentPresets', 'agents', 'llm', 'atn', 'cce']

class ScriptedAdapter extends LlmAdapter {
  requests = []
  atnCommands = [
    { name: 'atn_start', args: { objective: 'Verify the installed ATN mode.', successCriteria: 'A worker inherits ATN tools.', constraints: 'No external model requests.' } },
    { name: 'atn_spawn', args: { task: 'Check inherited capabilities.', context: 'Disposable profile smoke.' } },
    { name: 'atn_publish', args: { sub_task: 'parser intermediate result', artifact: 'Reusable lead', rationale: 'Local scripted fixture' } },
    { name: 'atn_search', args: { query: 'parser' } },
    { name: 'atn_visit', args: { addresses: ['msg:1'] } },
  ]
  cceCommands = [
    {
      name: 'cce_create_mission',
      args: {
        missionId: 'mission-profile-smoke',
        objective: 'Verify the installed CCE mode.',
        successCriteria: 'Mission and step budget are durable.',
        constraints: 'No external model requests.',
        budget: 10,
        deadlineAt: Date.now() + 60_000,
        contracts: [{
          id: 'contract-profile-smoke',
          description: 'Exercise the installed CCE tool path.',
          budget: 10,
          deadlineAt: Date.now() + 60_000,
        }],
      },
    },
  ]
  sequence = 0

  async *stream(options) {
    options.signal?.throwIfAborted()
    this.requests.push(options)
    // The Web profile also makes auxiliary title/summary requests on the same
    // session. Only the agent's tool-bearing requests consume its script.
    const atn = options.sessionId === 'atn-smoke-entry'
      && options.tools?.some(tool => tool.name === this.atnCommands[0]?.name)
    const cce = options.sessionId === 'cce-smoke-entry'
      && options.tools?.some(tool => tool.name === this.cceCommands[0]?.name)
    const command = atn ? this.atnCommands.shift() : cce ? this.cceCommands.shift() : undefined
    if (command) {
      const id = `profile-smoke-${++this.sequence}`
      const args = JSON.stringify(command.args)
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id, name: command.name, argumentsDelta: args }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: command.name, arguments: args } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    } else {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: 'Smoke check complete.' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Smoke check complete.' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
}

async function run(ctx) {
  const roster = await ctx.agentPresets.remoteExportList()
  const atn = roster.presets.find(row => row.id === 'atn')
  const cce = roster.presets.find(row => row.id === 'cce')
  assert.ok(atn, 'ATN appears in the same roster the Agent presets page reads')
  assert.ok(cce, 'CCE appears in the same roster the Agent presets page reads')
  assert.equal(atn.name, 'ATN')
  assert.equal(cce.name, 'CCE Mesh')
  assert.equal(atn.broken, undefined, atn.broken)
  assert.equal(cce.broken, undefined, cce.broken)
  assert.equal(atn.isDefault, false)
  assert.equal(cce.isDefault, false)
  assert.equal(roster.presets.find(row => row.isDefault)?.id, 'standard')
  const atnDocument = await ctx.agentPresets.readDocument('atn')
  const cceDocument = await ctx.agentPresets.readDocument('cce')
  assert.match(atnDocument.content, /dsh-atn\/tools/)
  assert.match(cceDocument.content, /dsh-atn\/cce\/tools/)
  assert.match(cceDocument.content, /dsh-atn\/cce\/model-guard/)

  const adapter = new ScriptedAdapter()
  ctx.llm.registerAdapter(['profile-smoke'], adapter)
  const handles = []
  try {
    for (const id of ['standard', 'atn', 'cce']) {
      const handle = await ctx.agents.create({
        sessionId: id === 'atn' ? 'atn-smoke-entry' : id === 'cce' ? 'cce-smoke-entry' : 'profile-smoke-standard',
        meta: { agentPreset: id, cwd: process.cwd() },
        agentOptions: { provider: 'profile-smoke', model: 'deterministic' },
        setup: async agentCtx => { await ctx.agentPresets.mount(agentCtx, id) },
      })
      handles.push(handle)
      handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Verify this mode.' }], source: { kind: 'user' } }))
      await handle.agent.whenIdle()
    }
    for (let pass = 0; pass < 20; pass++) {
      const running = ctx.agents.list().filter(agent => agent.status === 'running')
      if (!running.length) break
      await Promise.all(running.map(agent => agent.whenIdle()))
    }

    const record = await ctx.atn.network((await ctx.atn.networkIds())[0])
    const child = Object.values(record.nodes).find(node => !node.isEntry)
    assert.ok(child, 'ATN mode called atn_start and atn_spawn in the installed profile: ' + JSON.stringify({
      nodes: record.nodes,
      results: handles.at(-1).agent.session.snapshotEvents().filter(event => ['tool/result', 'turn/error'].includes(event.type)),
      pendingCommands: adapter.atnCommands,
      recentEvents: handles.at(-1).agent.session.snapshotEvents().slice(-8),
    }))
    assert.equal(child.presetId, 'atn')
    assert.equal(record.substrate.messages.length, 1, 'real installed profile executed atn_publish')
    assert.equal(record.substrate.metrics.readCalls, 2, 'real installed profile executed search and visit')
    const tools = id => adapter.requests.filter(request => request.sessionId === id && request.tools?.length).at(-1)?.tools.map(tool => tool.name).sort()
    assert.ok(!tools('profile-smoke-standard').some(name => name.startsWith('atn_') || name.startsWith('cce_')))
    assert.ok(!JSON.stringify(adapter.requests.find(request => request.sessionId === 'profile-smoke-standard').messages).includes('You are in ATN mode'))
    assert.deepEqual(tools(child.sessionId), tools('atn-smoke-entry'))
    assert.deepEqual(tools(child.sessionId).filter(name => name.startsWith('atn_')), [
      'atn_finish', 'atn_publish', 'atn_search', 'atn_send', 'atn_spawn', 'atn_start', 'atn_status', 'atn_visit',
    ])
    assert.ok(JSON.stringify(adapter.requests.find(request => request.sessionId === child.sessionId).messages).includes('You are in ATN mode'))

    const cceHandle = handles.find(handle => handle.agent.session.id === 'cce-smoke-entry')
    assert.ok(cceHandle)
    const cceTools = tools('cce-smoke-entry').filter(name => name.startsWith('cce_'))
    assert.deepEqual(cceTools, ['cce_claim', 'cce_create_mission', 'cce_publish', 'cce_status', 'cce_submit'])
    assert.ok(!tools('cce-smoke-entry').some(name => name.startsWith('atn_')), 'the CCE preset must not advertise ATN tools')
    let cceSnapshot = ctx.cce.snapshot(cceHandle.agent.session)
    for (let pass = 0; pass < 50 && Object.values(cceSnapshot.budget).some(row => row.state === 'reserved'); pass++) {
      await new Promise(resolve => setTimeout(resolve, 10))
      cceSnapshot = ctx.cce.snapshot(cceHandle.agent.session)
    }
    assert.equal(cceSnapshot.missions['mission-profile-smoke']?.status, 'open')
    assert.equal(cceSnapshot.contracts['contract-profile-smoke']?.status, 'open')
    const reservations = Object.values(cceSnapshot.budget)
    assert.equal(reservations.length, 1)
    assert.equal(reservations[0]?.state, 'settled')
    assert.equal(reservations[0]?.usage?.amount, 1)

    await ctx.atn.stop(record.id, 'smoke complete')
    console.log('ATN_PRESET_SMOKE ' + JSON.stringify({
      presets: roster.presets.map(row => ({ id: row.id, name: row.name, isDefault: row.isDefault, broken: row.broken })),
      tools: tools(child.sessionId), childPreset: child.presetId, nodes: Object.keys(record.nodes).length,
      substratePublished: record.substrate.messages.length, substrateReads: record.substrate.metrics.readCalls,
    }))
    console.log('CCE_PRESET_SMOKE ' + JSON.stringify({
      tools: tools('cce-smoke-entry'),
      mission: cceSnapshot.missions['mission-profile-smoke']?.id,
      contract: cceSnapshot.contracts['contract-profile-smoke']?.id,
      reservationState: reservations[0]?.state,
      settledAmount: reservations[0]?.usage?.amount,
    }))
  } finally { await Promise.all(handles.map(handle => handle.dispose())) }
}

export function apply(ctx) {
  ctx.effect(() => ctx.appReady.onReady(() => {
    void run(ctx).then(() => ctx.appExit(0), error => {
      console.error('ATN_CCE_PRESET_SMOKE_FAILED', error)
      ctx.appExit(1)
    })
  }))
}
