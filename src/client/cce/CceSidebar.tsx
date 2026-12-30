/** Optional Better Sidebar adapter for the read-only CCE projection. */
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from 'dsh-better-sidebar/client/service'
import type { CceSnapshot } from '../../cce/protocol.ts'
import type { CceTranslate } from './locales.ts'
import { CceStoreView, createCceStore } from './store.tsx'
import { createCceEventReader, createCceSnapshotReader, type CceEventReader } from './transport.ts'

interface Source<T> { getSnapshot(): T; subscribe(listener: () => void): () => void }

export interface CceSidebarProps {
  sessionId: string
  visible: boolean
  sessions: Source<SessionListState>
  locale: Source<object>
  t: CceTranslate
  readSnapshot: (sessionId: string, signal: AbortSignal) => Promise<CceSnapshot | undefined>
  readEvents?: CceEventReader
}

/** The preset check is presentation gating only; RPC authorization remains server-owned. */
export function CceSidebar({ sessionId, visible, sessions, locale, t, readSnapshot, readEvents }: CceSidebarProps) {
  const sessionState = useSyncExternalStore(listener => sessions.subscribe(listener), () => sessions.getSnapshot())
  useSyncExternalStore(listener => locale.subscribe(listener), () => locale.getSnapshot())
  const isCce = Object.entries(sessionState.byId).some(([id, summary]) =>
    id === sessionId && summary.projectionValues?.agentPreset === 'cce')
  return isCce
    ? <CceSidebarHost key={sessionId} sessionId={sessionId} visible={visible} readSnapshot={readSnapshot} readEvents={readEvents} t={t} />
    : null
}

function CceSidebarHost({ sessionId, visible, readSnapshot, readEvents, t }: Pick<CceSidebarProps, 'sessionId' | 'visible' | 'readSnapshot' | 'readEvents' | 't'>) {
  const store = useMemo(() => createCceStore(
    signal => readSnapshot(sessionId, signal),
    readEvents === undefined ? undefined : (cursor, signal) => readEvents(sessionId, cursor, signal),
  ), [sessionId, readSnapshot, readEvents])
  useEffect(() => () => store.dispose(), [store])
  return <CceStoreView store={store} active={visible} t={t} />
}

/** Register the optional CCE tab inside the caller's betterSidebar + sessions scope. */
export function registerCceSidebar(ctx: Context): void {
  const sessions = ctx.sessions.list
  const locale = ctx.locale
  const readSnapshot = createCceSnapshotReader(ctx)
  const readEvents = createCceEventReader(ctx)
  const t = locale.bind('cce')
  ctx.effect(() => ctx.betterSidebar.registerTab({
    id: 'cce-mesh',
    title: () => t('title'),
    description: () => t('viewDescription'),
    order: 51,
    single: true,
    available: (_ctx, scope) => Object.entries(sessions.getSnapshot().byId).some(([id, summary]) =>
      id === scope.sessionId && summary.projectionValues?.agentPreset === 'cce'),
    component: ({ scope, visible }) => <CceSidebar sessionId={scope.sessionId} visible={visible}
      sessions={sessions} locale={locale} t={t} readSnapshot={readSnapshot} readEvents={readEvents} />,
  }), 'cce: optional sidebar tab')
}
