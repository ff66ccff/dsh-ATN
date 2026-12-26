import assert from 'node:assert/strict'
import { join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { host, Script, type FixtureScope } from './kernel.ts'
import { PointReads } from './peer-kernel.ts'

const agentOptions = { provider: 'fixture', model: 'script' }
const input = () => createUserMessage({
  source: { kind: 'user' }, content: [{ type: 'text', text: 'Public question' }],
})

async function registry(t: FixtureScope) {
  const { ctx, cwd } = await host(t)
  await ctx.plugin((await import('@deepseek-ai/dsh-storage')).default)
  await ctx.plugin(await import('@deepseek-ai/dsh-storage-json'), { root: join(cwd, 'registry') })
  await ctx.plugin(await import('@deepseek-ai/dsh-storage-domain'), { backend: 'json' })
  await ctx.plugin((await import('@deepseek-ai/dsh-workspace')).default)
  const model = new Script()
  ctx.llm.registerAdapter(['fixture'], model)
  const create = async (id: string) => (await ctx.agents.create({
    sessionId: SessionId(id), meta: { cwd }, agentOptions,
  })).agent
  return { ctx, cwd, create, model }
}

export async function workspaces(t: FixtureScope) {
  const { ctx, cwd, create } = await registry(t)
  const registryService = ctx.workspaceRegistry
  const w1 = await registryService.create(cwd, 'First')
  // create() reuses the first record at the same path. Converge two real environments afterwards.
  const w2 = await registryService.create(join(cwd, 'registry'), 'Second')
  const envs = registryService.environments
  await envs.setResources(w2.defaultEnvironmentId, envs.require(w1.defaultEnvironmentId).resources)
  assert.equal(envs.mainDirectory(w1.defaultEnvironmentId), envs.mainDirectory(w2.defaultEnvironmentId))
  const a = await create('first')
  const b = await create('second')
  for (const root of [a, b]) {
    root.send(input(), 'next-turn', false)
    assert.ok(await ctx.sessions.flush(root.session))
  }
  await w1.attachSession(a.id)
  await w2.attachSession(b.id)
  const resolve = (agent: typeof a) => registryService.resolveBySession(ctx.subagents.rootOf(agent).id)?.id
  const distinctWorkspaces = w1.id !== w2.id && resolve(a) === w1.id && resolve(b) === w2.id
  const [collision] = await Promise.allSettled([w2.attachSession(a.id)])
  const duplicateDenied = collision.status === 'rejected' && collision.reason?.code === 'WORKSPACE_SESSION_OWNED'
  if (collision.status === 'rejected' && !duplicateDenied) throw collision.reason
  await w1.detachSession(a.id)
  const detached = resolve(a) === undefined
  await w2.attachSession(a.id)
  const events = (await Promise.all([a, b].map(async root =>
    (await root.session.readEvents()).map(({ seq, type }) => ({ session: root.id, seq, type }))))).flat()
  return { events, evidence: { distinctWorkspaces, duplicateDenied, detached, rebound: resolve(a) === w2.id } }
}

export async function authentication(t: FixtureScope) {
  const { observerHost } = await import('./observer-host.ts')
  const { rpc, owner, granted, peer, state, selected, ctx, bindings } = await observerHost(t)
  const read = async (client: typeof owner) => {
    const raw = await rpc(client)
    const { result } = JSON.parse(raw)
    assert.equal(result.ok, true)
    return { raw, value: result.value }
  }
  const allowed = await read(owner)
  assert.equal(allowed.value.contacts[0].acceptedAt, 17)
  assert.equal(allowed.value.reads[0].material, 'manifest')
  const remoteDenied = (await read(peer('remote'))).value === null
  const apiDenied = (await read(peer('api'))).value === null
  const readerDenied = (await read(granted)).value === null
  const unboundDenied = (await read(ctx.connection.browserPeer)).value === null
  selected.contacts[0].body = 'PRIVATE-CHANGED'
  selected.reads[0].text = 'PRIVATE-CHANGED'
  const stableWire = allowed.raw === (await read(owner)).raw && !allowed.raw.includes('PRIVATE-')
  bindings.get(owner)!.materials.delete('manifest')
  ctx.remoteAccess.invalidate()
  const filtered = await read(owner)
  const revokedReadHidden = filtered.value?.reads.length === 0 && filtered.value.contacts.length === 1 &&
    !filtered.raw.includes('manifest')
  let crossed = false
  state.afterRead = () => { state.loginEpoch++; crossed = true }
  const staleDenied = (await read(owner)).value === null
  assert.ok(crossed)
  // RPC does not append Session events. acceptedAt is synthetic source data, never a Session seq.
  return { events: [], evidence: {
    ownerContacts: allowed.value.contacts.length, remoteDenied, apiDenied, readerDenied, unboundDenied,
    stableWire, revokedReadHidden, staleDenied,
  } }
}

export async function history(t: FixtureScope) {
  const { ctx, cwd, create, model } = await registry(t)
  const { default: AttachmentStore } = await import('@deepseek-ai/dsh-attachment')
  // The controller requires an attachment store even on passive text-only routes.
  class NoImages extends AttachmentStore {
    imageLimits = { maxImagesPerMessage: 1, maxImageBytes: 1, maxMessageImageBytes: 1,
      maxImagePixels: 1, maxImageDimension: 1, mediaTypes: [] }
    validateImage(): never { throw new Error('unexpected image') }
    saveImage(): never { throw new Error('unexpected image') }
    readImage(): never { throw new Error('unexpected image') }
  }
  await ctx.plugin(PointReads)
  await ctx.plugin((await import('@deepseek-ai/dsh-typert-registry')).default)
  await ctx.plugin((await import('@deepseek-ai/dsh-api-remote-access')).default)
  await ctx.plugin((await import('@deepseek-ai/dsh-api-gateway')).default)
  await ctx.plugin(await import('@deepseek-ai/dsh-client-connection'))
  await ctx.plugin((await import('@deepseek-ai/dsh-agent-default-model')).default, agentOptions)
  await ctx.plugin(NoImages)
  await ctx.plugin((await import('@deepseek-ai/dsh-commands')).default)
  await ctx.plugin((await import('@deepseek-ai/dsh-client-file-upload')).default)
  const { TYPERT } = await import('@deepseek-ai/dsh-api-session-controller/typert')
  ctx.typert.register(TYPERT as import('@deepseek-ai/dsh-typert-registry').TypertContribution)
  await ctx.plugin((await import('@deepseek-ai/dsh-api-session-controller')).default)

  const workspace = await ctx.workspaceRegistry.create(cwd)
  const root = await create('selected')
  const sessionId = root.id
  await ctx.sessions.flush(root.session)
  await workspace.attachSession(sessionId)
  const marker = 'T4-BOARD-BODY'
  await ctx.agentTeams.setEnabled(root, true)
  await ctx.agentTeams.createTask(root, { subject: 'Private task', description: marker })
  await ctx.agentTeams.setEnabled(root, false)
  assert.equal(ctx.agentTeams.isEnabled(root), false)
  model.queue.push({ text: ['Public answer'] })
  root.send(input(), 'next-turn', true)
  await root.whenIdle()
  const before = model.requests.length
  assert.equal(before, 1)
  const address = { kind: 'session', sessionId }
  const peer = ctx.connection.createPeer({ principal: { kind: 't5-reader', id: 'history' } })
  let allowed = true
  ctx.remoteAccess.registerPolicy('t5-reader', {
    bindings: () => !allowed ? [] : [{
      role: { name: 'history-reader', resource: 'session', actions: ['session/events', 'session/follow'] },
      resource: { kind: 'session', id: sessionId },
    }],
  })
  const page = async (cuts: { throughSeq?: number, beforeSeq?: number } = {}) => await ctx.typertGateway.invoke({
    peer, namespace: 'session', method: 'events',
    args: { request: { address, maxMessages: 1, ...cuts } },
  }) as import('@deepseek-ai/dsh-api-session-controller').SessionEventsPage
  const first = await page()
  assert.ok(JSON.stringify(first).includes('Public answer'))
  const pages = [first]
  let current = first
  let boundary = first.cursor + 1
  while (current.hasMore) {
    const beforeSeq = current.records[0].event.seq
    assert.ok(beforeSeq > 0 && beforeSeq < boundary)
    boundary = beforeSeq
    current = await page({ throughSeq: first.cursor, beforeSeq })
    pages.push(current)
  }
  const replay = await page({ throughSeq: first.cursor, beforeSeq: boundary })
  const stream = await ctx.typertGateway.stream({
    peer, namespace: 'session', method: 'follow',
    args: { request: { address, assistantStream: true, activate: false } },
  })
  const iterator = stream[Symbol.asyncIterator]()
  const opening = await iterator.next().finally(() => iterator.return?.())
  const frame = opening.value as import('@deepseek-ai/dsh-api-session-controller').SessionFollowFrame
  assert.ok(!opening.done && frame.type === 'snapshot')
  assert.ok(JSON.stringify(frame.records).includes('Public answer'))
  allowed = false
  ctx.remoteAccess.invalidate()
  const [revoked] = await Promise.allSettled([page({ throughSeq: first.cursor, beforeSeq: boundary })])
  const revokedCursorDenied = revoked.status === 'rejected' && revoked.reason?.code === 'remote-access/denied'
  if (revoked.status === 'rejected' && !revokedCursorDenied) throw revoked.reason
  const events = (await root.session.readEvents()).map(({ seq, type }) => ({ session: sessionId, seq, type }))
  return { events, evidence: {
    cursor: first.cursor, pages: pages.length, revokedCursorDenied,
    sameCut: [...pages, replay, frame].every(p => p.cursor === first.cursor),
    historyBody: JSON.stringify(pages).includes(marker), replayBody: JSON.stringify(replay.records).includes(marker),
    followBody: JSON.stringify(frame.records).includes(marker),
    followProjection: JSON.stringify(frame.projections).includes(marker), refreshRequests: model.requests.length - before,
  } }
}
