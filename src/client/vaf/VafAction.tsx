/** Native header action and Modal fallback for the VAF control plane. */
import { useEffect, useMemo, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { VafStore } from './store.tsx'
import { useVafViewProps } from './store.tsx'
import { VafView, type VafViewProps } from './VafView.tsx'
import type { VafTranslate } from './locales.ts'

/** One reference-counted Session store lease shared by the header and optional Sidebar. */
export interface VafStoreLease {
  readonly store: VafStore
  readonly release: () => void
}

export type VafStoreAcquirer = (sessionId: string) => VafStoreLease

export interface VafActionInjected {
  readonly acquireStore: VafStoreAcquirer
}

export type VafActionProps = PropsRuntime<'conversation.session.header.actions'>
  & PropsLocale<'vaf'> & VafActionInjected

/** The preset check is presentation gating only; RPC authorization remains server-owned. */
export function VafAction(props: VafActionProps) {
  const isVaf = props.useSessions(state => state.byId[props.sessionId]?.projectionValues?.agentPreset === 'vaf')
  return isVaf ? <VafActionHost key={props.sessionId} {...props} /> : null
}

function VafActionHost({ sessionId, acquireStore, t }: VafActionProps) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="vaf-trigger" aria-label={t('title')} title={t('title')}
      aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>{t('title')}</button>
    <Modal open={open} onClose={() => setOpen(false)} title={t('title')} className="vaf-modal" headless>
      <button type="button" className="vaf-close" aria-label={t('cancel')} onClick={() => setOpen(false)}>×</button>
      {open && <VafActionPanel sessionId={sessionId} acquireStore={acquireStore} t={t} />}
    </Modal>
  </>
}

function VafActionPanel({ sessionId, acquireStore, t }: {
  readonly sessionId: string
  readonly acquireStore: VafStoreAcquirer
  readonly t: VafTranslate
}) {
  const lease = useMemo(() => acquireStore(sessionId), [acquireStore, sessionId])
  useEffect(() => () => lease.release(), [lease])
  const viewProps: VafViewProps = { ...useVafViewProps(lease.store), t }
  return <VafView {...viewProps} />
}

/** Register the primary header fallback independently of the optional Better Sidebar service. */
export function registerVafHeader(ctx: Context, acquireStore: VafStoreAcquirer): void {
  ctx.effect(() => ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
    name: 'conversation.session.header.actions', id: 'vaf-control-plane', order: 12, locale: 'vaf',
    inject: (): VafActionInjected => ({ acquireStore }),
  }, VafAction)), 'vaf: header fallback')
}
