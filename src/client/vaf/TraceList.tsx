/** Pure causal trace presentation; event payloads are always rendered as text. */
import type { ReactNode } from 'react'
import type { VafEvent } from './types.ts'
import { isVafPermissionDenied } from './permission.ts'
import { vafDefaultTranslate, type VafTranslate } from './locales.ts'

export interface TraceListProps {
  readonly events: readonly VafEvent[]
  readonly loading?: boolean
  readonly stale?: boolean
  readonly error?: unknown
  readonly permissionDenied?: boolean
  readonly partial?: boolean
  readonly showStateBanners?: boolean
  readonly onRetry?: () => void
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

function Time({ at }: { at: number }) {
  const date = new Date(at)
  const iso = Number.isNaN(date.getTime()) ? String(at) : date.toISOString()
  return <time dateTime={iso}>{iso}</time>
}

export function TraceList({ events, loading = false, stale = false, error, permissionDenied = false,
  partial = false, showStateBanners = true, onRetry, t = vafDefaultTranslate }: TraceListProps) {
  const denied = permissionDenied || isVafPermissionDenied(error)
  const state = denied ? 'permission-denied' : error ? 'error' : loading ? 'loading' : stale ? 'stale' : 'ready'
  const ordered = [...events].reverse()
  const retry = onRetry ? <button type="button" className="vaf-retry" onClick={onRetry}>{t('retry')}</button> : null

  return <section className="vaf-partition vaf-trace" aria-label={t('trace')} data-vaf-state={state} aria-busy={loading || undefined}>
    <h3>{t('trace')}</h3>
    {denied ? <div className="vaf-banner vaf-permission" role="alert" data-vaf-banner="permission-denied">
      <strong>{t('permissionDenied')}</strong><p>{t('permissionDeniedHelp')}</p>{retry}
    </div> : <>
      {showStateBanners && error && <div className="vaf-banner vaf-error" role="alert" data-vaf-banner="error">
        <strong>{t('error')}</strong><p>{errorMessage(error, t('unknownError'))}</p>{retry}
      </div>}
      {showStateBanners && stale && <div className="vaf-banner vaf-stale" role="status" data-vaf-banner="stale">
        <strong>{t('stale')}</strong><p>{t('staleHelp')}</p>
      </div>}
      {showStateBanners && loading && <div className="vaf-banner" role="status" data-vaf-banner="loading">{t('loading')}</div>}
      {showStateBanners && partial && <div className="vaf-banner vaf-partial" role="status" data-vaf-banner="partial">
        <strong>{t('partial')}</strong><p>{t('partialHelp')}</p>
      </div>}
      {events.length === 0 && !loading && !error && !stale && !partial && <p role="status">{t('noEvents')}</p>}
      {ordered.length > 0 && <ol className="vaf-trace-list">
        {ordered.map(event => <li key={event.id}>
          <article aria-label={event.id}>
            <h4><code>{event.id}</code></h4>
            <dl className="vaf-facts">
              <Fact label={t('eventType')}>{event.type}</Fact>
              <Fact label={t('recordedAt')}><Time at={event.at} /></Fact>
              <Fact label={t('actor')}>{event.actor}</Fact>
              <Fact label={t('actorEpoch')}>{event.actorEpoch}</Fact>
              <Fact label={t('commandId')}>{event.commandId}</Fact>
              <Fact label={t('previousHash')}>{event.previousHash ?? t('none')}</Fact>
              <Fact label={t('hash')}>{event.hash}</Fact>
            </dl>
            <h5>{t('payload')}</h5>
            <pre className="vaf-payload">{safeJson(event.payload, t('unknown'))}</pre>
          </article>
        </li>)}
      </ol>}
    </>}
  </section>
}
