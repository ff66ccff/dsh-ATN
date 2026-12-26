import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { JSDOM } from 'jsdom'
import { act, createElement, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { tsImport } from 'tsx/esm/api'
import { observerHost, target } from './observer-host.ts'

const { apply } = await tsImport('../../../src/client/mesh/index.tsx', {
  parentURL: import.meta.url, tsconfig: 'tsconfig.client.json',
})

test('T5 RPC → Mesh sidebar keeps receipts and reads separate and clears revoked facts', async t => {
  const { ctx, rpc, owner, bindings, selected } = await observerHost(t)
  const baseline = await rpc(owner)
  selected.contacts.push({ ...selected.contacts[0], from: 'PRIVATE-MEMBER' })
  selected.reads.push({ ...selected.reads[0], material: 'PRIVATE-MATERIAL' })
  selected.reads.push({ ...selected.reads[0], by: 'PRIVATE-MEMBER' })

  const dom = new JSDOM('<main></main>')
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const main = dom.window.document.querySelector('main')!
  const root = createRoot(main)
  const client = new Context()
  t.after(async () => {
    await act(async () => root.unmount())
    await client.fiber.dispose()
    dom.window.close()
    for (const key of ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT']) Reflect.deleteProperty(globalThis, key)
  })

  type Tab = ComponentType<{ scope: typeof target; visible: boolean }>
  let component: Tab | undefined
  const requests: { request: typeof target; resolve(value: unknown): void }[] = []
  const byId = { [target.sessionId]: { projectionValues: { agentPreset: 'autonomous-mesh' } } }
  client.provide('sessions', { list: { getSnapshot: () => ({ byId }), subscribe: () => () => {} } })
  client.provide('betterSidebar', {
    registerTab(tab: { component: Tab }) { component = tab.component; return () => {} },
  })
  // DSH's owner access baseline does not carry Mesh grants. The provider must
  // signal grant loss separately from Gateway invalidation.
  type Notice = 'revoked' | 'reconnected'
  const listeners = new Set<(notice: Notice) => void>()
  const notify = (notice: Notice) => act(async () => {
    assert.equal(listeners.size, 1)
    for (const listener of listeners) listener(notice)
  })
  client.provide('meshObserver', {
    subscribe(listener: (notice: Notice) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    snapshot: (request: typeof target) => new Promise(resolve => requests.push({ request, resolve })),
  })
  await client.plugin({ apply })
  const Tab = component
  assert.ok(Tab)

  async function reply(expected: unknown) {
    assert.deepEqual(requests.map(r => r.request), [target])
    const { request, resolve } = requests.shift()!
    const raw = await rpc(owner, { target: request })
    assert.doesNotMatch(raw, /PRIVATE-|"(?:body|text|total|count|cursor)"/i)
    const response = JSON.parse(raw)
    assert.deepEqual(response, { type: 'server-response', rpcId: 't5', result: { ok: true, value: expected } })
    await act(async () => resolve(response.result.value))
    const rows = Array.from(main.querySelectorAll('.mesh-sidebar li'), row => row.textContent!)
    return { raw, rows, text: main.textContent! }
  }

  const contacts = [{ from: 'B', to: 'A', acceptedAt: 17 }]
  const reads = [{ by: 'A', material: 'manifest', version: '1' }]
  await act(async () => root.render(createElement(Tab, { scope: target, visible: true })))
  const first = await reply({ contacts, reads })
  assert.equal(first.raw, baseline, 'unauthorized members and materials must not change response bytes')

  // Revoke while both kinds of row are still visible, before a refresh could clear them.
  const grant = bindings.get(owner)!
  assert.match(main.textContent!, /manifest/)
  grant.materials.delete('manifest')
  ctx.remoteAccess.invalidate()
  await notify('revoked')
  assert.doesNotMatch(main.innerHTML, /manifest|已查阅|宿主已接收/)
  assert.equal(requests.length, 0)
  grant.materials.set('manifest', new Set(['1']))
  ctx.remoteAccess.invalidate()
  await notify('reconnected')
  assert.equal((await reply({ contacts, reads })).raw, baseline)

  // Hold a real successful RPC response in transit across invalidation.
  await act(async () => main.querySelector('button')!.click())
  const pending = requests.shift()!
  assert.deepEqual(pending.request, target)
  const late = await rpc(owner, { target: pending.request })
  assert.equal(late, baseline)
  grant.materials.delete('manifest')
  ctx.remoteAccess.invalidate()
  await notify('revoked')
  assert.match(main.textContent!, /无权限/)
  assert.doesNotMatch(main.innerHTML, /manifest|已查阅|宿主已接收/)
  assert.equal(requests.length, 0)
  await notify('reconnected')
  const restricted = await reply({ contacts, reads: [] })
  await act(async () => pending.resolve(JSON.parse(late).result.value))
  assert.equal(main.textContent, restricted.text)

  grant.sessions.delete(target.sessionId)
  ctx.remoteAccess.invalidate()
  await notify('revoked')
  assert.doesNotMatch(main.innerHTML, /宿主已接收|manifest|已查阅/)
  await notify('reconnected')
  const denied = await reply(null)

  assert.equal(first.rows.length, 2, 'expected two .mesh-sidebar rows, rendered: ' + first.text)
  const receipt = /B\s*→\s*A.*宿主已接收/s
  const received = first.rows.find(row => receipt.test(row))
  assert.ok(received)
  assert.doesNotMatch(received, /查阅|manifest/)
  const opened = first.rows.find(row => /A.*已查阅.*manifest.*1/s.test(row))
  assert.ok(opened)
  assert.doesNotMatch(opened, /宿主已接收/)
  assert.doesNotMatch(first.text, /采纳/)
  assert.equal(restricted.rows.length, 1)
  assert.match(restricted.rows[0], receipt)
  assert.doesNotMatch(restricted.text, /manifest|已查阅|采纳/)
  assert.deepEqual(denied.rows, [])
  assert.match(denied.text, /无权限/)
  assert.doesNotMatch(denied.text, /B\s*→\s*A|宿主已接收|manifest|已查阅|采纳/)
})
