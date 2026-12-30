import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import * as Gateway from '@deepseek-ai/dsh-api-gateway/client'
import { installConnection, type ClientTransportHooks } from '@deepseek-ai/dsh-client-connection/client'
import * as Typert from '@deepseek-ai/dsh-typert-registry/client'
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import * as mesh from '../../../src/client/mesh/index.tsx'
import { loadSidebar } from './registry.ts'

/** Only the session list and the physical carrier are supplied by the caller. */
export async function mountSidebar(t: TestContext, sessionId: string, preset: string, options: {
  transport?: ClientTransportHooks
  namespace?: object
  resource?: object
  observer?: object
  projection?: unknown
}) {
  const { store, service } = await loadSidebar(process.env.SIDEBAR_PACKAGE_DIR!)
  const dom = new JSDOM('<main></main>', { url: 'http://localhost/' })
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const main = document.querySelector('main')!
  const root = createRoot(main)
  const ctx = new Context()
  const listeners = new Set<() => void>()
  const values = { agentPreset: preset, ...('projection' in options && { 'dsh-atn:mesh-v2': options.projection }) }
  const list = { byId: { [sessionId]: { projectionValues: values } } }
  t.after(async () => {
    await act(async () => root.unmount())
    await ctx.fiber.dispose()
    dom.window.close()
    for (const key of ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT']) Reflect.deleteProperty(globalThis, key)
    assert.equal(listeners.size, 0)
    assert.equal(service.getTab('dsh-atn:mesh'), undefined)
  })
  ctx.provide('sessions', { list: {
    getSnapshot: () => list,
    subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener) },
  } })
  ctx.provide('betterSidebar', service)
  if (options.observer) ctx.provide('meshObserver', options.observer)
  if (options.namespace) ctx.provide('remote:dsh-atn', options.namespace)
  if (options.resource) ctx.provide('remote:dsh-atn/mesh-v2', options.resource)
  if (options.transport) {
    installConnection(ctx, { interactions: 'none', transport: options.transport })
    await ctx.plugin(Typert)
    await ctx.plugin(Gateway)
  }
  await ctx.plugin(mesh)
  const tab = () => service.getTab('dsh-atn:mesh')
  const descriptor = tab()
  assert.ok(descriptor, 'Better Sidebar must register dsh-atn:mesh for ' + preset)
  assert.equal(descriptor.available?.(ctx, { sessionId }, store), true)
  const Panel = descriptor.component
  await act(async () => root.render(<Panel ctx={ctx} store={store} scope={{ sessionId }}
    tab={{ id: 'page', type: descriptor.id, title: '协作' }} visible />))
  return {
    text: () => main.textContent ?? '',
    hide: () => act(async () => root.render(null)),
    tab,
    project: (snapshot: unknown) => act(async () => {
      Object.assign(values, { 'dsh-atn:mesh-v2': snapshot })
      for (const notify of [...listeners]) notify()
    }),
    changePreset: (value: string) => act(async () => {
      values.agentPreset = value
      for (const notify of [...listeners]) notify()
    }),
    click: (label: string) => act(async () => {
      const button = [...main.querySelectorAll('button')].find(b =>
        (b.getAttribute('aria-label') ?? b.textContent?.trim()) === label)
      assert.ok(button && !button.disabled, 'missing or disabled button ' + label)
      button.click()
    }),
    input(label: string, value: string) {
      const field = main.querySelector<HTMLInputElement>('input[aria-label="' + label + '"]')
      assert.ok(field, 'missing input ' + label)
      field.value = value
    },
  }
}
