import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import type { TestContext } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { bootKernel, createHostAgent } from '../../fixtures/kernel.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    't5-reader': { readonly kind: 't5-reader', readonly id: string }
  }
}

export const endpoint = 'meshObserver/snapshot'
export const target = { sessionId: SessionId('selected') }
const cwd = '/same-directory'
const workspaceId = 'workspace-1'

function history(sessionId: string, workspace: string) {
  return {
    sessionId, rootId: 'root', runId: 'run-1', workspaceId: workspace, cwd,
    contacts: [
      { from: 'B', to: 'A', acceptedAt: 17, body: 'PRIVATE-MESSAGE' },
    ],
    reads: [
      { by: 'A', material: 'manifest', version: '1', text: 'PRIVATE-BODY' },
    ],
  }
}

function proof(origin: 'local' | 'remote' | 'api', loginEpoch: number) {
  return {
    origin, loginEpoch, grantEpoch: 1, workspaceId, cwd, rootId: 'root', runId: 'run-1',
    sessions: new Set<string>(['root', target.sessionId, 'A', 'B', 'other-workspace']),
    materials: new Map([['manifest', new Set(['1'])]]),
  }
}

export async function observerHost(t: TestContext, mode: 'production' | 'unbound' = 'production') {
  const require = createRequire(import.meta.url)
  for (const name of ['api-gateway', 'api-remote-access', 'client-connection', 'typert-protocol', 'typert-registry']) {
    assert.equal(require(`@deepseek-ai/dsh-${name}/package.json`).version, '0.4.1-alpha.1', name)
  }
  const scratch = await mkdtemp(join(tmpdir(), 'mesh-observer-'))
  let kernel: Awaited<ReturnType<typeof bootKernel>> | undefined
  t.after(async () => {
    try { await kernel?.ctx.fiber.dispose() } finally { await rm(scratch, { recursive: true, force: true }) }
  })
  kernel = await bootKernel(scratch, { presets: true })
  const { ctx } = kernel
  await ctx.agentPresets.register({ id: 'autonomous-mesh', plugins: [] })
  const agent = await createHostAgent(kernel, target.sessionId, 'standard')
  await ctx.agentPresets.select(agent, 'autonomous-mesh')
  await ctx.plugin(Connection)

  const state = { loginEpoch: 2, grantEpoch: 1, loads: [] as string[], afterRead: undefined as (() => void | Promise<void>) | undefined }
  const bindings = new WeakMap<PeerScope, ReturnType<typeof proof>>()
  function peer(origin: 'local' | 'remote' | 'api', reader?: string) {
    const client = ctx.connection.createPeer({
      principal: reader ? { kind: 't5-reader', id: reader } : { kind: 'owner' },
    })
    bindings.set(client, proof(origin, state.loginEpoch))
    return client
  }
  const owner = peer('local')
  const granted = peer('local', 'granted')
  const denied = peer('local', 'denied')
  ctx.remoteAccess.registerPolicy('t5-reader', {
    bindings: principal => principal.id !== 'granted' ? [] : [{
      role: { name: 't5-session', resource: 'session', actions: [endpoint, 't5Probe/matches'] },
      resource: { kind: 'session', id: target.sessionId },
    }],
  })

  const selected = history(target.sessionId, workspaceId)
  const records = new Map([selected, history('guessed', workspaceId), history('other-workspace', 'workspace-2')]
    .map(record => [record.sessionId, record]))
  const source = {
    connectionOf: (client: PeerScope) => bindings.get(client),
    currentEpochs: () => ({ loginEpoch: state.loginEpoch, grantEpoch: state.grantEpoch }),
    async load(sessionId: string) {
      state.loads.push(sessionId)
      const record = records.get(sessionId)
      await Promise.resolve()
      const interleave = state.afterRead
      state.afterRead = undefined
      await interleave?.()
      return record
    },
  }
  if (mode === 'production') await ctx.plugin(inner => { inner.provide('meshObserverSource', source) })
  assert.ok(ctx.get('atn'), 'the real host plugin must be active')

  // The real Connection dispatcher selects Gateway's /api interceptor and
  // serializes both encodeRpcResult and rpcFailure, including the RPC envelope.
  const transport = ctx.connection.createSharedFetchHandler('/api')
  async function rpc(client: PeerScope, args: object = { target }, method = endpoint) {
    const request = new Request('http://localhost/api/' + method, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 't5', method, payload: { args } }),
    })
    const response = await transport.fetch(request, client)
    const raw = await response.text()
    assert.equal(response.status, 200, raw)
    assert.match(response.headers.get('content-type') ?? '', /^application\/json/)
    return raw
  }
  return { ctx, agent, rpc, owner, peer, granted, denied, state, bindings, selected, records, source }
}
