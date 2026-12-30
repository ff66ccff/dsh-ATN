/** Pure read-only CCE projection. Transport and authorization stay outside this view. */
import type { ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  ArtifactMetadata,
  Attestation,
  BudgetReservation,
  CceSnapshot,
  ContractStatus,
  MissionStatus,
} from '../../cce/protocol.ts'
import { cceDefaultTranslate, type CceKey, type CceTranslate } from './locales.ts'
import { isCcePermissionDenied } from './permission.ts'

export interface CceViewProps {
  readonly snapshot?: CceSnapshot
  readonly loading: boolean
  readonly stale: boolean
  readonly error?: string
  readonly onRetry?: () => void
  /** Authorization failures are rendered without retaining or exposing the previous snapshot. */
  readonly permissionDenied?: boolean
  /** The DSH locale translator is supplied by the adapter. */
  readonly t?: CceTranslate
}

const missionStatusKeys: Record<MissionStatus, CceKey> = {
  draft: 'missionDraft',
  open: 'missionOpen',
  executing: 'missionExecuting',
  verifying: 'missionVerifying',
  settled: 'missionSettled',
  failed: 'missionFailed',
  cancelled: 'missionCancelled',
}
const contractStatusKeys: Record<ContractStatus, CceKey> = {
  open: 'contractOpen',
  leased: 'contractLeased',
  submitted: 'contractSubmitted',
  accepted: 'contractAccepted',
  rejected: 'contractRejected',
  settled: 'contractSettled',
}
const budgetStateKeys: Record<BudgetReservation['state'], CceKey> = {
  reserved: 'budgetReserved',
  settled: 'budgetSettled',
  released: 'budgetReleased',
  unknown: 'budgetUnknown',
}
const verdictKeys: Record<Attestation['verdict'], CceKey> = {
  accepted: 'verdictAccepted',
  rejected: 'verdictRejected',
}

/** State is always announced in text; color is never the only channel. */
export function CceView({ snapshot, loading, stale, error, onRetry, permissionDenied: denied = false, t = cceDefaultTranslate }: CceViewProps) {
  const permissionDenied = denied || isCcePermissionDenied(error)
  const state = permissionDenied ? 'permission-denied' : error ? 'error' : loading ? 'loading' : stale ? 'stale' : snapshot ? 'ready' : 'empty'
  return <div className="cce-view" data-cce-state={state} aria-busy={loading || undefined}>
    <style>{reducedMotionCss}</style>
    <header className="cce-header">
      <h2>{t('title')}</h2><span className="cce-chip">{t('readOnly')}</span>
      <p>{t('viewDescription')}</p>
    </header>
    {permissionDenied ? <div className="cce-banner cce-permission" role="alert" data-cce-banner="permission-denied">
      <strong>{t('permissionDenied')}</strong><p>{t('permissionDeniedHelp')}</p>
      {error && <p>{error}</p>}
      {loading && <div role="status" data-cce-banner="loading">{t('loading')}</div>}
      {onRetry && <Retry label={t('retry')} onRetry={onRetry} />}
    </div> : <>
      {error && <div className="cce-banner cce-error" role={snapshot ? 'status' : 'alert'} data-cce-banner="error">
        <strong>{t('error')}</strong><p>{error}</p>
        {onRetry && <Retry label={t('retry')} onRetry={onRetry} />}
      </div>}
      {stale && <div className="cce-banner cce-stale" role="status" data-cce-banner="stale">
        <strong>{t('stale')}</strong><p>{t('staleHelp')}</p>
      </div>}
      {loading && <div className="cce-banner" role="status" data-cce-banner="loading">{t('loading')}</div>}
      {!snapshot && !loading && !error && <div className="cce-empty" role="status">
        <h3>{t('empty')}</h3><p>{t('emptyHelp')}</p>
      </div>}
      {snapshot && <div className="cce-partitions">
        <Missions snapshot={snapshot} t={t} />
        <Contracts snapshot={snapshot} t={t} />
        <Evidence snapshot={snapshot} t={t} />
        <Budget snapshot={snapshot} t={t} />
      </div>}
    </>}
  </div>
}

function Retry({ label, onRetry }: { label: string; onRetry: () => void }) {
  return <Button type="button" className="cce-retry" onClick={onRetry}>{label}</Button>
}

function Missions({ snapshot, t }: { snapshot: CceSnapshot; t: CceTranslate }) {
  const missions = Object.values(snapshot.missions)
  return <section className="cce-partition" aria-label={t('mission')}>
    <h3>{t('mission')}</h3>
    {missions.length ? missions.map(mission => <article key={mission.id} aria-label={mission.id}>
      <h4><code>{mission.id}</code></h4>
      <dl className="cce-facts">
        <Fact label={t('status')}>{t(missionStatusKeys[mission.status])}</Fact>
        <Fact label={t('objective')}>{mission.objective}</Fact>
        <Fact label={t('successCriteria')}>{mission.successCriteria}</Fact>
        <Fact label={t('constraints')}>{mission.constraints}</Fact>
        <Fact label={t('missionBudget')}>{mission.budget}</Fact>
        <Fact label={t('deadline')}><Time at={mission.deadlineAt} /></Fact>
        <Fact label={t('createdAt')}><Time at={mission.createdAt} /></Fact>
        <Fact label={t('contractIds')}>{mission.contractIds.join(', ') || t('none')}</Fact>
      </dl>
    </article>) : <p>{t('noMissions')}</p>}
  </section>
}

function Contracts({ snapshot, t }: { snapshot: CceSnapshot; t: CceTranslate }) {
  const contracts = Object.values(snapshot.contracts)
  return <section className="cce-partition" aria-label={t('contract')}>
    <h3>{t('contract')}</h3>
    {contracts.length ? contracts.map(contract => <article key={contract.id} aria-label={contract.id}>
      <h4><code>{contract.id}</code></h4>
      <dl className="cce-facts">
        <Fact label={t('missionId')}>{contract.missionId}</Fact>
        <Fact label={t('description')}>{contract.description}</Fact>
        <Fact label={t('status')}>{t(contractStatusKeys[contract.status])}</Fact>
        <Fact label={t('dependsOn')}>{contract.dependsOn.join(' → ') || t('none')}</Fact>
        <Fact label={t('contractBudget')}>{contract.budget}</Fact>
        <Fact label={t('deadline')}><Time at={contract.deadlineAt} /></Fact>
        <Fact label={t('lease')}>{contract.lease ? <>{contract.lease.principal} · <Time at={contract.lease.expiresAt} /></> : t('noLease')}</Fact>
      </dl>
    </article>) : <p>{t('noContracts')}</p>}
  </section>
}

function Evidence({ snapshot, t }: { snapshot: CceSnapshot; t: CceTranslate }) {
  const artifacts = Object.values(snapshot.artifacts)
  const attestations = Object.values(snapshot.attestations)
  const provenance = Object.values(snapshot.provenance).flat()
  return <section className="cce-partition" aria-label={t('evidence')}>
    <h3>{t('evidence')}</h3>
    <div className="cce-subgroup"><h4>{t('artifactHash')}</h4>
      {artifacts.length ? artifacts.map(artifact => <article key={artifact.hash}>
        <h5><code>{artifact.hash}</code></h5>
        <dl className="cce-facts">
          <Fact label={t('producer')}>{artifact.producer}</Fact>
          <Fact label={t('labels')}><Labels labels={artifact.labels} t={t} /></Fact>
        </dl>
      </article>) : <p>{t('noArtifacts')}</p>}
    </div>
    <div className="cce-subgroup"><h4>{t('attestations')}</h4>
      {attestations.length ? attestations.map(attestation => <article key={attestation.id}>
        <h5><code>{attestation.id}</code></h5>
        <dl className="cce-facts">
          <Fact label={t('artifactHash')}>{attestation.artifactHash}</Fact>
          <Fact label={t('contractId')}>{attestation.contractId}</Fact>
          <Fact label={t('issuer')}>{attestation.issuer}</Fact>
          <Fact label={t('verdict')}>{t(verdictKeys[attestation.verdict])}</Fact>
          <Fact label={t('labels')}><Labels labels={attestation.labels} t={t} /></Fact>
          <Fact label={t('createdAt')}><Time at={attestation.createdAt} /></Fact>
          <Fact label={t('expiresAt')}><Time at={attestation.expiresAt} /></Fact>
        </dl>
      </article>) : <p>{t('noAttestations')}</p>}
    </div>
    <div className="cce-subgroup"><h4>{t('provenance')}</h4>
      {provenance.length ? provenance.map((edge, index) => <article key={`${edge.artifactHash}:${edge.contractId}:${edge.at}:${index}`}>
        <h5><code>{edge.artifactHash}</code></h5>
        <dl className="cce-facts">
          <Fact label={t('inputs')}>{edge.inputArtifactHashes.join(' → ') || t('none')}</Fact>
          <Fact label={t('contractId')}>{edge.contractId}</Fact>
          <Fact label={t('producer')}>{edge.producer}</Fact>
          <Fact label={t('recordedAt')}><Time at={edge.at} /></Fact>
        </dl>
      </article>) : <p>{t('noProvenance')}</p>}
    </div>
  </section>
}

function Budget({ snapshot, t }: { snapshot: CceSnapshot; t: CceTranslate }) {
  const reservations = Object.values(snapshot.budget)
  return <section className="cce-partition" aria-label={t('budget')}>
    <h3>{t('budget')}</h3>
    {reservations.length ? reservations.map(reservation => <article key={reservation.id}>
      <h4><code>{reservation.id}</code></h4>
      <dl className="cce-facts">
        <Fact label={t('missionId')}>{reservation.missionId}</Fact>
        <Fact label={t('contractId')}>{reservation.contractId ?? t('notApplicable')}</Fact>
        <Fact label={t('amount')}>{reservation.amount}</Fact>
        <Fact label={t('state')}>{t(budgetStateKeys[reservation.state])}</Fact>
        <Fact label={t('usage')}><Usage usage={reservation.usage} t={t} /></Fact>
        <Fact label={t('createdAt')}><Time at={reservation.createdAt} /></Fact>
        {reservation.settledAt !== undefined && <Fact label={t('settledAt')}><Time at={reservation.settledAt} /></Fact>}
      </dl>
    </article>) : <p>{t('noReservations')}</p>}
  </section>
}

function Usage({ usage, t }: { usage: BudgetReservation['usage']; t: CceTranslate }) {
  if (!usage) return <>{t('unknown')}</>
  return <dl className="cce-usage">
    {usage.inputTokens !== undefined && <Fact label={t('inputTokens')}>{usage.inputTokens}</Fact>}
    {usage.outputTokens !== undefined && <Fact label={t('outputTokens')}>{usage.outputTokens}</Fact>}
    {usage.cacheReadTokens !== undefined && <Fact label={t('cacheReadTokens')}>{usage.cacheReadTokens}</Fact>}
    {usage.cacheWriteTokens !== undefined && <Fact label={t('cacheWriteTokens')}>{usage.cacheWriteTokens}</Fact>}
    <Fact label={t('usageAmount')}>{usage.amount ?? t('unknown')}</Fact>
  </dl>
}

function Labels({ labels, t }: { labels: ArtifactMetadata['labels']; t: CceTranslate }) {
  return <span>{t('confidentiality')} {labels.confidentiality} · {t('integrity')} {labels.integrity}</span>
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>
}

function Time({ at }: { at: number }) {
  const date = new Date(at)
  const iso = Number.isNaN(date.getTime()) ? String(at) : date.toISOString()
  return <time dateTime={iso}>{iso}</time>
}

const reducedMotionCss = `@media (prefers-reduced-motion: reduce) {
  .cce-view, .cce-view *, .cce-view *::before, .cce-view *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}`
