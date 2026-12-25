import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import type { TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import { SessionId } from '@deepseek-ai/dsh-session'
import { Remote, TypertRemoteService, type PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { z } from 'zod'
import { readMeshSnapshot } from '../../../src/mesh/observer.ts'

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

// Test receiver for the plugin projection. Connection proof is supplied by the fixture.
async function registerSessionBaseline(
  ctx: Context,
  load: (id: string) => Promise<ReturnType<typeof history> | undefined>,
  connectionOf: (client: PeerScope) => ReturnType<typeof proof> | undefined,
  currentLoginEpoch: () => number,
) {
  class SessionBaseline extends TypertRemoteService {
    constructor(ctx: Context) { super(ctx, 'meshObserver') }

    @Remote({ resources: { session: request => request.sessionId } })
    async snapshot(request: typeof target) {
      const invocation = this.ctx.invocation
      const access = this.ctx.get('remoteAccess')
      return readMeshSnapshot(request.sessionId, () => {
        if (!invocation || invocation.peer.principal.kind !== 'owner' || !access
          || !access.allows({ kind: 'session', id: request.sessionId })) return
        const grant = connectionOf(invocation.peer)
        if (grant?.origin === 'local' && grant.loginEpoch === currentLoginEpoch()) return grant
      }, load)
    }
  }
  await ctx.plugin(SessionBaseline)
  ctx.typert.register({
    package: 't5-request', face: 'host', schemas: [], model: { services: [], events: [], objects: [] },
    invocations: [{
      id: 't5-request#meshObserver/snapshot', service: 'meshObserver', namespace: 'meshObserver',
      method: 'snapshot', invocation: { kind: 'direct' },
      parameters: [{
        name: 'request', wire: 'target', source: 'json',
        codec: { mode: 'strict', typeSymbol: 't5-request#Target',
          create: () => z.strictObject({ sessionId: z.string().min(1) }) },
      }],
      result: { mode: 'src-json' },
    }],
  })
}

export async function observerHost(t: TestContext) {
  const require = createRequire(import.meta.url)
  for (const name of ['api-gateway', 'api-remote-access', 'client-connection', 'typert-protocol', 'typert-registry']) {
    assert.equal(require(`@deepseek-ai/dsh-${name}/package.json`).version, '0.4.0-alpha.1', name)
  }
  const ctx = new Context()
  t.after(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccess)
  await ctx.plugin(TypertGateway)
  await ctx.plugin(Connection)

  const state = { loginEpoch: 2, afterRead: undefined as (() => void) | undefined }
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
    currentLoginEpoch: () => state.loginEpoch,
    async load(sessionId: string) {
      const record = records.get(sessionId)
      await Promise.resolve()
      const interleave = state.afterRead
      state.afterRead = undefined
      interleave?.()
      return record
    },
  }
  await registerSessionBaseline(ctx, source.load, source.connectionOf, source.currentLoginEpoch)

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
  return { ctx, rpc, owner, peer, granted, denied, state, bindings, selected, records }
}
