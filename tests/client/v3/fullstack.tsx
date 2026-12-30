import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import * as Gateway from '@deepseek-ai/dsh-api-gateway/client'
import { installConnection, type ClientTransportHooks } from '@deepseek-ai/dsh-client-connection/client'
import * as Typert from '@deepseek-ai/dsh-typert-registry/client'
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { loadSidebar } from '../mesh/registry.ts'
import { registerMeshV3Sidebar } from '../../../src/client/v3/index.tsx'

export async function mountV3(t: TestContext, projection: unknown, transport: ClientTransportHooks) {
  const { service, store } = await loadSidebar(process.env.SIDEBAR_PACKAGE_DIR!)
  const dom = new JSDOM('<main></main>', { url: 'http://localhost/' })
  const saved = globalThis.FormData
  Object.assign(globalThis, { window: dom.window, document: dom.window.document,
    FormData: dom.window.FormData, IS_REACT_ACT_ENVIRONMENT: true })
  const main = document.querySelector('main')!
  const root = createRoot(main)
  const ctx = new Context()
  const id = 'dsh-atn:mesh-v3'
  const list = { byId: { root: { projectionValues: { agentPreset: 'mesh-v3', [id]: projection } },
    other: { projectionValues: { agentPreset: 'standard' } } } }
  const listeners = new Set<() => void>()
  t.after(async () => {
    await act(async () => root.unmount())
    await ctx.fiber.dispose()
    dom.window.close()
    globalThis.FormData = saved
    for (const key of ['document', 'window', 'IS_REACT_ACT_ENVIRONMENT']) Reflect.deleteProperty(globalThis, key)
    assert.equal(listeners.size, 0)
    assert.equal(service.getTab(id), undefined)
  })
  ctx.provide('sessions', { list: {
    getSnapshot: () => list,
    subscribe(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn) },
  } })
  ctx.provide('betterSidebar', service)
  installConnection(ctx, { interactions: 'none', transport })
  await ctx.plugin(Typert)
  await ctx.plugin(Gateway)
  await ctx.plugin({ apply: registerMeshV3Sidebar })
  const tab = service.getTab(id)!
  assert.ok(tab)
  assert.equal(tab.available?.(ctx, { sessionId: 'other' }, store), false)
  const Panel = tab.component
  await act(async () => root.render(<Panel ctx={ctx} store={store} scope={{ sessionId: 'root' }}
    tab={{ id: 'page', type: id, title: id }} visible />))
  const text = () => main.textContent ?? ''
  async function until(ready: () => boolean) {
    const end = Date.now() + 20000
    while (!ready()) {
      assert.ok(Date.now() < end, 'sidebar state did not arrive')
      await act(async () => { await delay(10) })
    }
  }
  const click = (name: string) => act(async () => {
    const button = [...main.querySelectorAll('button')].find(b => b.textContent === name)
    assert.ok(button && !button.disabled, name)
    button.click()
  })
  return {
    text, until, click,
    async start(criteria: { id: string, weight: number }[]) {
      await until(() => text().includes('新运行'))
      await click('可靠性')
      for (let i = 1; i < criteria.length; i++) await click('添加一项')
      criteria.forEach((c, i) => {
        main.querySelectorAll<HTMLInputElement>('[name=id]')[i].value = c.id
        main.querySelectorAll<HTMLInputElement>('[name=weight]')[i].value = String(c.weight)
      })
      await click('启动')
    },
  }
}
