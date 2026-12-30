/** Optional Better Sidebar adapter for the VAF control plane. */
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from 'dsh-better-sidebar/client/service'
import type { VafStoreAcquirer } from './VafAction.tsx'
import type { VafTranslate } from './locales.ts'
import { useVafViewProps } from './store.tsx'
import { VafView, type VafViewProps } from './VafView.tsx'

interface Source<T> { getSnapshot(): T; subscribe(listener: () => void): () => void }

export interface VafSidebarProps {
  readonly sessionId: string
  readonly visible: boolean
  readonly sessions: Source<SessionListState>
  readonly locale: Source<object>
  readonly t: VafTranslate
  readonly acquireStore: VafStoreAcquirer
}

/** The preset check is presentation gating only; RPC authorization remains server-owned. */
export function VafSidebar({ sessionId, visible, sessions, locale, t, acquireStore }: VafSidebarProps) {
  const sessionState = useSyncExternalStore(listener => sessions.subscribe(listener), () => sessions.getSnapshot())
  useSyncExternalStore(listener => locale.subscribe(listener), () => locale.getSnapshot())
  const isVaf = sessionState.byId[sessionId as SessionListState['ids'][number]]?.projectionValues?.agentPreset === 'vaf'
  return isVaf && visible
    ? <VafSidebarHost key={sessionId} sessionId={sessionId} acquireStore={acquireStore} t={t} />
    : null
}

function VafSidebarHost({ sessionId, acquireStore, t }: Pick<VafSidebarProps, 'sessionId' | 'acquireStore' | 't'>) {
  const lease = useMemo(() => acquireStore(sessionId), [acquireStore, sessionId])
  useEffect(() => () => lease.release(), [lease])
  const viewProps: VafViewProps = { ...useVafViewProps(lease.store), t }
  return <VafView {...viewProps} />
}

/** Register the optional VAF tab inside the caller's betterSidebar + sessions scope. */
export function registerVafSidebar(ctx: Context, acquireStore: VafStoreAcquirer): void {
  const sessions = ctx.sessions.list
  const locale = ctx.locale
  const t = locale.bind('vaf')
  try {
    ctx.effect(() => ctx.betterSidebar.registerTab({
      id: 'vaf-control-plane',
      title: () => t('title'),
      description: () => t('viewDescription'),
      order: 52,
      single: true,
      available: (_ctx, scope) => sessions.getSnapshot().byId[scope.sessionId as SessionListState['ids'][number]]?.projectionValues?.agentPreset === 'vaf',
      component: ({ scope, visible }) => <VafSidebar sessionId={scope.sessionId} visible={visible}
        sessions={sessions} locale={locale} t={t} acquireStore={acquireStore} />,
    }), 'vaf: optional sidebar tab')
  } catch {
    // Better Sidebar is optional: a failed capability probe or registration must not remove the header fallback.
  }
}
