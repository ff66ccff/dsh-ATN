/** Run after npm run build with SIDEBAR_PACKAGE_DIR set to the 0.36.0 checkout. */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { installConnection } from '@deepseek-ai/dsh-client-connection/client'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import * as primitives from '../../client/modal-fixture.tsx'
import { loadSidebar } from '../../client/mesh/registry.ts'
import { observerHost, target } from './observer-host.ts'

test('built observer tab reads through Connection and Gateway and discards an old serialized reply', async t => {
  const { ctx, owner, state, bindings, selected } = await observerHost(t)
  const grant = bindings.get(owner)
  grant.viewEpoch = selected.viewEpoch = 'view-1'
  selected.revision = 3
  const api = ctx.connection.createSharedFetchHandler('/api')
  const { service, store } = await loadSidebar(process.env.SIDEBAR_PACKAGE_DIR)
  const dom = new JSDOM('<main></main>', { url: 'http://localhost/' })
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const main = document.querySelector('main')
  const root = createRoot(main)
  const client = new Context()
  t.after(async () => {
    await act(async () => root.unmount())
    await client.fiber.dispose()
    dom.window.close()
  })

  const require = createRequire(import.meta.url)
  let plugin
  window.__ModuleLoader__ = { load({ id, factory }) {
    assert.equal(id, 'dsh-atn')
    plugin = factory(name => name === '@deepseek-ai/dsh-client-ui-primitives' ? primitives : require(name))
  } }
  await import('../../../lib/client.js')

  // Hold the second reply after serialization, even if the client aborts.
  const release = Promise.withResolvers()
  const requests = []
  installConnection(client, { transport: { async fetch(path, init) {
    const request = new Request(new URL(path, document.baseURI), init)
    const response = api.fetch(request, owner)
    requests.push({ request, response })
    if (requests.length === 2) await release.promise
    return response
  } } })
  let notify
  client.provide('meshObserverLifecycle', { currentEpoch: () => grant.viewEpoch, subscribe(listener) {
    notify = listener
    return () => { notify = undefined }
  } })
  client.provide('betterSidebar', service)
  client.provide('sessions', { list: { getSnapshot: () => ({
    byId: { [target.sessionId]: { projectionValues: { agentPreset: 'autonomous-mesh' } } },
  }) } })
  client.provide('slots', { inject: () => () => {} })
  client.provide('locale', { register: () => () => {}, bind: () => key => key })
  const fiber = await client.plugin(plugin)
  const tab = service.getTab('dsh-atn:mesh')
  assert.ok(tab?.available(client, target, {}))
  await act(async () => root.render(createElement(tab.component, {
    ctx: client, store, scope: target, tab, visible: true,
  })))
  assert.match(main.textContent, /B → A.*受理.*查阅.*manifest/)
  assert.doesNotMatch(main.innerHTML, /PRIVATE-/)

  await act(async () => main.querySelector('button').click())
  const stale = await requests[1].response
  const serialized = await stale.clone().text()
  assert.match(serialized, /manifest/)
  assert.deepEqual(JSON.parse(serialized).result.value.view, { sessionId: target.sessionId, epoch: 'view-1', revision: 3 })
  grant.viewEpoch = selected.viewEpoch = 'view-2'
  selected.revision = 1
  grant.grantEpoch = ++state.grantEpoch
  grant.materials.clear()
  await act(async () => notify('revoked'))
  assert.equal(requests[1].request.signal.aborted, true)
  assert.doesNotMatch(main.innerHTML, /manifest|B → A/)
  await act(async () => notify('reconnected'))
  await act(async () => release.resolve())
  assert.match(main.textContent, /B → A/)
  assert.doesNotMatch(main.innerHTML, /manifest|PRIVATE-/)
  assert.deepEqual(state.loads, Array(3).fill(target.sessionId))
  assert.deepEqual(requests.map(r => new URL(r.request.url).pathname), Array(3).fill('/api/meshObserver/snapshot'))
  await act(async () => { await fiber.dispose() })
  assert.equal(service.getTab('dsh-atn:mesh'), undefined)
  assert.equal(notify, undefined)
  assert.equal(main.textContent, '')
})
