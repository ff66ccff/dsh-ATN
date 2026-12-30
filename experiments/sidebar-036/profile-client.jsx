// Test-only client loaded by the real Web profile. Never register over an existing tab.
import { createRoot } from 'react-dom/client'
import * as mesh from '../../src/client/mesh/index.tsx'
import { isSidebar036 } from './detector.mjs'

export const inject = ['betterSidebar', 'sessions']

export async function apply(ctx) {
  const sidebar = ctx.betterSidebar
  const get = () => sidebar.getTab('dsh-atn:mesh')
  const result = { version: sidebar.version, recognized: isSidebar036(sidebar), reads: 0 }
  try {
    if (!result.recognized || get()) throw Error('unexpected provider or occupied Mesh id')
    const pending = await ctx.plugin(mesh)
    result.closedWithoutObserver = !get()
    await pending.dispose()
    if (!result.closedWithoutObserver) throw Error('unexpected observer binding')

    const local = ctx.isolate('meshObserver')
    let subscriptions = 0
    // Activate the provider before its consumer. Never provide this fixture to the host scope.
    const provider = await local.plugin({
      apply(inner) {
        inner.provide('meshObserver', {
          subscribe() {
            subscriptions++
            return () => { subscriptions-- }
          },
          async snapshot({ sessionId }) {
            result.reads++
            if (sessionId !== 'probe') throw Error('unexpected session')
            return { contacts: [], reads: [{ by: 'fixture', material: 'visible-036', version: 'rev-1' }] }
          },
        })
      },
    })
    const fiber = await local.plugin(mesh)
    const tab = get()
    result.registered = tab?.single === true && tab.title === '协作' && result.reads === 0
    if (!result.registered) throw Error('missing single Mesh tab')
    try { sidebar.registerTab({ ...tab })() }
    catch (error) { result.duplicateRejected = /already registered/.test(error.message) }

    // Exercise the descriptor directly. The profile has no autonomous-mesh session.
    const el = document.createElement('div')
    const root = createRoot(el)
    try {
      root.render(<tab.component ctx={local} visible scope={{ sessionId: 'probe' }}
        tab={{ id: 'probe', type: tab.id, title: tab.title }} />)
      for (let i = 0; i < 100 && !el.textContent.includes('visible-036'); i++)
        await new Promise(resolve => setTimeout(resolve, 20))
      result.rendered = el.textContent.includes('visible-036') && subscriptions === 1
    } finally {
      root.unmount()
      await fiber.dispose()
    }
    result.unmounted = !get() && subscriptions === 0
    const next = await local.plugin(mesh)
    result.remounted = !!get() && get() !== tab
    await next.dispose()
    await provider.dispose()
    result.released = !get() && subscriptions === 0
  } catch (error) {
    result.error = error.message
  }
  console.log('MESH_036_WITNESS ' + JSON.stringify(result))
}
