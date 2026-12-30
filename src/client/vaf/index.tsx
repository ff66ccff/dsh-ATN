/** Effect-owned VAF client registration: locale, styles, Session stores, header, and optional Sidebar. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from 'dsh-better-sidebar/client/service'
import { registerVafHeader, type VafStoreAcquirer } from './VafAction.tsx'
import { registerVafSidebar } from './VafSidebar.tsx'
import { vafEn, vafZh, type VafKey } from './locales.ts'
import { createVafStore, type VafStore, type VafStoreState } from './store.tsx'
import type { VafPollScheduler } from './snapshot-source.ts'
import { createVafClient, vafTransportInject, type VafClient } from './transport.ts'

export const vafNamespace = 'vaf'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { vaf: VafKey }
}

/** Better Sidebar is deliberately absent: the header/Modal path is the primary acceptance surface. */
export const inject = ['slots', 'locale', 'sessions', ...vafTransportInject] as const

export interface VafStoreRegistry {
  readonly acquire: VafStoreAcquirer
  readonly dispose: () => void
}

export interface VafStoreRegistryOptions {
  readonly client: VafClient
  readonly scheduler?: VafPollScheduler
}

const pendingStoreState: VafStoreState = {
  loading: true, stale: false, permissionDenied: false, partial: false, actionPending: false,
}

/** One store per Session; real stores are created only when a React subscription commits. */
export function createVafStoreRegistry(options: VafStoreRegistryOptions): VafStoreRegistry {
  const entries = new Map<string, { store: VafStore; consumers: number }>()
  let disposed = false

  const acquireReal = (sessionId: string) => {
    let entry = entries.get(sessionId)
    if (entry === undefined) {
      entry = { store: createVafStore({ sessionId, client: options.client, scheduler: options.scheduler }), consumers: 0 }
      entries.set(sessionId, entry)
    }
    const current = entry
    current.consumers++
    let released = false
    return {
      store: current.store,
      release() {
        if (released || disposed) return
        released = true
        current.consumers--
        if (current.consumers > 0) return
        if (entries.get(sessionId) === current) entries.delete(sessionId)
        current.store.dispose()
      },
    }
  }

  const acquire: VafStoreAcquirer = sessionId => {
    if (disposed) throw new Error('VAF client registration is disposed')
    let real: ReturnType<typeof acquireReal> | undefined
    let released = false
    const ensure = (replay = false) => {
      if (disposed || (released && !replay)) return undefined
      real ??= acquireReal(sessionId)
      released = false
      return real
    }
    const release = () => {
      const current = real
      real = undefined
      released = true
      current?.release()
    }
    const store: VafStore = {
      getState: () => real?.store.getState() ?? pendingStoreState,
      getServerSnapshot: () => real?.store.getState() ?? pendingStoreState,
      subscribe(listener) {
        const current = ensure(true)
        return current === undefined ? () => {} : current.store.subscribe(listener)
      },
      acquire: () => ensure(true)?.store.acquire() ?? (() => {}),
      retry: () => ensure()?.store.retry() ?? Promise.resolve(),
      poll: () => ensure()?.store.poll() ?? Promise.resolve(),
      setSession: nextSessionId => { ensure()?.store.setSession(nextSessionId) },
      createMission: mission => ensure()?.store.createMission(mission) ?? Promise.resolve(),
      pause: missionId => ensure()?.store.pause(missionId) ?? Promise.resolve(),
      cancel: missionId => ensure()?.store.cancel(missionId) ?? Promise.resolve(),
      retryMission: missionId => ensure()?.store.retryMission(missionId) ?? Promise.resolve(),
      approve: (missionId, proposalId) => ensure()?.store.approve(missionId, proposalId) ?? Promise.resolve(),
      dispose: release,
    }
    return { store, release }
  }

  return {
    acquire,
    dispose() {
      if (disposed) return
      disposed = true
      const current = [...entries.values()]
      entries.clear()
      for (const entry of current) entry.store.dispose()
    },
  }
}

const vafStyles = `
.vaf-trigger{font:inherit;cursor:pointer;color:var(--dsw-alias-label-primary);background:transparent;border:1px solid var(--dsw-alias-border-l1);border-radius:5px;padding:5px 8px;font-size:12px}
.vaf-trigger:hover{background:var(--dsw-alias-bg-layer-2)}
.vaf-trigger:focus-visible,.vaf-close:focus-visible,.vaf-view button:focus-visible,.vaf-view input:focus-visible,.vaf-view textarea:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.vaf-modal.vaf-modal{width:min(1100px,100%);height:min(85vh,900px);padding:0;gap:0;position:relative}
.vaf-close{position:absolute;right:12px;top:12px;z-index:1;font:inherit;cursor:pointer;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l1);border-radius:5px;padding:4px 8px}
.vaf-view{display:flex;flex-direction:column;gap:12px;padding:16px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);font:inherit;font-size:13px;line-height:1.5;min-width:0}
.vaf-modal .vaf-view{height:100%;overflow:auto;overscroll-behavior:contain}
.vaf-header{display:grid;grid-template-columns:1fr auto;gap:4px 12px;align-items:start}
.vaf-header h2{margin:0;font-size:18px}.vaf-header p{grid-column:1/-1;margin:0;color:var(--dsw-alias-label-secondary)}
.vaf-banner,.vaf-empty{border:1px solid var(--dsw-alias-border-l1);border-radius:7px;padding:12px;background:var(--dsw-alias-bg-layer-2)}
.vaf-banner p,.vaf-empty p{margin:6px 0 0;color:var(--dsw-alias-label-secondary)}
.vaf-permission{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.vaf-error{border-color:var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-state-warn-label)}
.vaf-stale{border-style:dashed}.vaf-intervention{border-style:dashed}
.vaf-retry,.vaf-view button{font:inherit;cursor:pointer;color:var(--dsw-alias-label-primary);background:transparent;border:1px solid var(--dsw-alias-border-l1);border-radius:5px;padding:5px 8px}
.vaf-view button:disabled{cursor:not-allowed;opacity:.55}
.vaf-partitions{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));gap:12px;align-items:start}
.vaf-partition{border:1px solid var(--dsw-alias-border-l1);border-radius:7px;padding:12px;min-width:0}
.vaf-partition h3,.vaf-partition h4,.vaf-partition h5{margin:0 0 8px}.vaf-partition h4{font-size:13px}.vaf-partition h5{font-size:12px}
.vaf-partition article{border-top:1px solid var(--dsw-alias-border-l1);padding:10px 0}.vaf-partition article:first-of-type{border-top:0;padding-top:0}
.vaf-partition code,.vaf-payload{font-family:ui-monospace,monospace;font-size:11px;overflow-wrap:anywhere}
.vaf-facts{display:grid;gap:6px;margin:8px 0 0}.vaf-facts div{display:grid;grid-template-columns:minmax(90px,34%) 1fr;gap:10px}
.vaf-facts dt{color:var(--dsw-alias-label-secondary)}.vaf-facts dd{margin:0;overflow-wrap:anywhere}.vaf-usage{margin:0}
.vaf-mission-controls,.vaf-form-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.vaf-mission-form{border:1px solid var(--dsw-alias-border-l1);border-radius:7px;padding:12px;display:grid;gap:10px}
.vaf-mission-form h3,.vaf-mission-form h4,.vaf-mission-form p{margin:0}.vaf-mission-form p{color:var(--dsw-alias-label-secondary)}
.vaf-form-grid{display:grid;grid-template-columns:minmax(90px,28%) 1fr;gap:8px 10px;align-items:start}
.vaf-form-grid label{color:var(--dsw-alias-label-secondary);padding-top:5px}
.vaf-form-grid input,.vaf-form-grid textarea{box-sizing:border-box;width:100%;font:inherit;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l1);border-radius:5px;padding:6px 8px}
.vaf-form-grid textarea{min-height:64px;resize:vertical}.vaf-contract-fields{border:1px solid var(--dsw-alias-border-l1);border-radius:6px;padding:10px;margin:0;display:grid;gap:8px}
.vaf-contract-fields legend{color:var(--dsw-alias-label-secondary);font-size:12px}.vaf-form-error{color:var(--dsw-alias-state-error-primary)}
.vaf-primary{background:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-state-business-primary)}
.vaf-workflow-list,.vaf-trace-list{list-style:none;margin:0;padding:0;display:grid;gap:10px}.vaf-payload{white-space:pre-wrap;max-height:240px;overflow:auto;margin:6px 0}
@media(max-width:520px){.vaf-view{padding:10px}.vaf-header{grid-template-columns:1fr}.vaf-facts div,.vaf-form-grid{grid-template-columns:1fr;gap:2px}.vaf-form-grid label{padding-top:0}}
`

/** Install every VAF contribution under this effect scope; unload removes rather than restores old code. */
export function apply(ctx: Context): void {
  const client = createVafClient(ctx)
  const registry = createVafStoreRegistry({ client })
  ctx.effect(() => () => registry.dispose(), 'vaf: session stores')
  ctx.effect(() => ctx.locale.register(vafNamespace, { zh: vafZh, en: vafEn }), 'vaf: dictionaries')
  ctx.effect(() => {
    const sheet = document.createElement('style')
    sheet.dataset.plugin = 'dsh-atn-vaf'
    sheet.textContent = vafStyles
    document.head.appendChild(sheet)
    return () => { sheet.remove() }
  }, 'vaf: styles')
  registerVafHeader(ctx, registry.acquire)
  ctx.inject(['betterSidebar', 'sessions'], inner => registerVafSidebar(inner, registry.acquire))
}