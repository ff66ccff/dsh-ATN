/** Native header action and Modal fallback for the read-only CCE projection. */
import { useEffect, useMemo, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { CceSnapshot } from '../../cce/protocol.ts'
import { CceStoreView, createCceStore } from './store.tsx'
import { createCceEventReader, createCceSnapshotReader, type CceEventReader } from './transport.ts'

export interface CceActionInjected {
  readSnapshot: (sessionId: string, signal: AbortSignal) => Promise<CceSnapshot | undefined>
  readEvents: CceEventReader
}

export type CceActionProps = PropsRuntime<'conversation.session.header.actions'>
  & PropsLocale<'cce'> & CceActionInjected

/** The preset check is presentation gating only; RPC authorization remains server-owned. */
export function CceAction(props: CceActionProps) {
  const isCce = props.useSessions(state => state.byId[props.sessionId]?.projectionValues?.agentPreset === 'cce')
  return isCce ? <CceActionHost key={props.sessionId} {...props} /> : null
}

function CceActionHost({ sessionId, readSnapshot, readEvents, t }: CceActionProps) {
  const [open, setOpen] = useState(false)
  const store = useMemo(() => createCceStore(
    signal => readSnapshot(sessionId, signal),
    (cursor, signal) => readEvents(sessionId, cursor, signal),
  ), [sessionId, readSnapshot, readEvents])
  useEffect(() => () => store.dispose(), [store])
  return <>
    <button type="button" className="cce-trigger" aria-label={t('title')} title={t('title')}
      aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>{t('title')}</button>
    <Modal open={open} onClose={() => setOpen(false)} title={t('title')} className="cce-modal" headless>
      <button type="button" className="cce-close" aria-label={t('close')} onClick={() => setOpen(false)}>×</button>
      <CceStoreView store={store} active={open} t={t} />
    </Modal>
  </>
}

/** Register the CCE header fallback independently of the optional Better Sidebar service. */
export function registerCceHeader(ctx: Context): void {
  const readSnapshot = createCceSnapshotReader(ctx)
  const readEvents = createCceEventReader(ctx)
  ctx.effect(() => ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
    name: 'conversation.session.header.actions', id: 'cce-mesh', order: 11, locale: 'cce',
    inject: (): CceActionInjected => ({ readSnapshot, readEvents }),
  }, CceAction)), 'cce: header fallback')
}
