/** Pure workflow proposal/approval presentation; transport and authorization stay outside. */
import type { ReactNode } from 'react'
import type { VafWorkflowView } from './types.ts'
import { isVafEndpointPermissionDenied, vafPermissionDenialCode } from './permission.ts'
import { vafDefaultTranslate, type VafTranslate } from './locales.ts'

export interface WorkflowListProps {
  readonly workflows: readonly VafWorkflowView[]
  readonly loading?: boolean
  readonly stale?: boolean
  readonly error?: unknown
  readonly permissionDenied?: boolean
  readonly partial?: boolean
  readonly disabled?: boolean
  readonly showStateBanners?: boolean
  readonly actionError?: unknown
  readonly pendingProposalId?: string
  readonly pendingMissionId?: string
  readonly onRetry?: () => void
  readonly onApprove?: (missionId: string, proposalId: string) => void
  readonly t?: VafTranslate
}

function safeJson(value: unknown, fallback: string): string {
  try {
    const json = JSON.stringify(value, null, 2)
    return json ?? fallback
  } catch {
    return fallback
  }
}

function errorMessage(error: unknown, fallback: string): string {
  if (typeof error === 'string') return error
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') return error.message
  return fallback
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>
}

function DenialCode({ error, endpoint, t }: { error: unknown; endpoint: string; t: VafTranslate }) {
  const code = vafPermissionDenialCode(error, endpoint)
  return code === undefined ? null : <p>{t('denialCode')}: <code data-vaf-denial-code>{code}</code></p>
}

export function WorkflowList({ workflows, loading = false, stale = false, error, permissionDenied = false,
  partial = false, disabled = false, showStateBanners = true, actionError, pendingProposalId, pendingMissionId, onRetry, onApprove, t = vafDefaultTranslate }: WorkflowListProps) {
  const denied = permissionDenied || isVafEndpointPermissionDenied(error, 'vaf/workflows') || isVafEndpointPermissionDenied(actionError, 'vaf/approve')
  const pending = pendingProposalId !== undefined
  const isPending = (workflow: VafWorkflowView) => pendingProposalId === workflow.proposalId
    && (pendingMissionId === undefined || pendingMissionId === workflow.missionId)
  const controlsDisabled = disabled || loading || stale || Boolean(error) || partial
  const state = denied ? 'permission-denied' : error ? 'error' : loading ? 'loading' : stale ? 'stale' : 'ready'
  const retry = onRetry ? <button type="button" className="vaf-retry" onClick={onRetry}>{t('retry')}</button> : null

  return <section className="vaf-partition vaf-workflows" aria-label={t('workflows')} data-vaf-state={state} aria-busy={loading || pending || undefined}>
    <h3>{t('workflows')}</h3>
    {denied ? <div className="vaf-banner vaf-permission" role="alert" data-vaf-banner="permission-denied">
      <strong>{t('permissionDenied')}</strong><p>{t('permissionDeniedHelp')}</p>
      <DenialCode error={error} endpoint="vaf/workflows" t={t} />
      <DenialCode error={actionError} endpoint="vaf/approve" t={t} />{retry}
    </div> : <>
      {showStateBanners && error && <div className="vaf-banner vaf-error" role={workflows.length ? 'status' : 'alert'} data-vaf-banner="error">
        <strong>{t('error')}</strong><p>{errorMessage(error, t('unknownError'))}</p>{retry}
      </div>}
      {showStateBanners && stale && <div className="vaf-banner vaf-stale" role="status" data-vaf-banner="stale">
        <strong>{t('stale')}</strong><p>{t('staleHelp')}</p>{retry}
      </div>}
      {showStateBanners && loading && <div className="vaf-banner" role="status" data-vaf-banner="loading">{t('loading')}</div>}
      {showStateBanners && partial && <div className="vaf-banner vaf-partial" role="status" data-vaf-banner="partial">
        <strong>{t('partial')}</strong><p>{t('partialHelp')}</p>
      </div>}
      {actionError && <div className="vaf-banner vaf-error" role="alert" data-vaf-banner="action-error">
        <strong>{t('actionError')}</strong><p>{errorMessage(actionError, t('unknownError'))}</p>
      </div>}
      {workflows.length === 0 && !loading && !error && !stale && !partial && <p role="status">{t('noWorkflows')}</p>}
      {workflows.length > 0 && <ul className="vaf-workflow-list">
        {workflows.map(workflow => <li key={`${workflow.missionId}:${workflow.proposalId}`}>
          <article aria-label={workflow.proposalId}>
            <h4><code>{workflow.proposalId}</code></h4>
            <dl className="vaf-facts">
              <Fact label={t('missionId')}>{workflow.missionId}</Fact>
              <Fact label={t('status')}>{workflow.status === 'pending' ? t('workflowPending') : t('workflowApproved')}</Fact>
            </dl>
            <h5>{t('payload')}</h5>
            <pre className="vaf-payload">{safeJson(workflow.payload, t('unknown'))}</pre>
            {workflow.status === 'pending' && onApprove && <button type="button"
              aria-label={`${t('approve')} ${workflow.proposalId}`}
              aria-busy={isPending(workflow) || undefined}
              disabled={controlsDisabled || pending}
              onClick={() => onApprove(workflow.missionId, workflow.proposalId)}>
              {isPending(workflow) ? t('approving') : t('approve')}
            </button>}
          </article>
        </li>)}
      </ul>}
    </>}
  </section>
}