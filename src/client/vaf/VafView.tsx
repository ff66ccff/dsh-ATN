/** Pure VAF control-plane view. Transport and authorization stay outside. */
import type { ReactNode } from 'react'
import type {
  ArtifactMetadata,
  Attestation,
  BudgetReservation,
  Contract,
  Mission,
  MissionInput,
  VafEvent,
  VafSnapshot,
  VafWorkflowView,
} from './types.ts'
import { isVafEndpointPermissionDenied, vafPermissionDenialCode } from './permission.ts'
import { vafDefaultTranslate, type VafKey, type VafTranslate } from './locales.ts'
import { MissionForm } from './MissionForm.tsx'
import { WorkflowList } from './WorkflowList.tsx'
import { TraceList } from './TraceList.tsx'

export interface VafViewProps {
  readonly snapshot?: VafSnapshot
  readonly workflows?: readonly VafWorkflowView[]
  readonly events?: readonly VafEvent[]
  readonly loading: boolean
  readonly stale: boolean
  readonly error?: unknown
  readonly permissionDenied?: boolean
  readonly partial?: boolean
  readonly humanIntervention?: boolean
  readonly actionPending?: boolean
  readonly actionError?: unknown
  readonly pendingProposalId?: string
  readonly pendingMissionId?: string
  readonly onRetry?: () => void
  readonly onCreateMission?: (mission: MissionInput) => void | Promise<void>
  readonly onPause?: (missionId: string) => void | Promise<void>
  readonly onCancel?: (missionId: string) => void | Promise<void>
  readonly onRetryMission?: (missionId: string) => void | Promise<void>
  readonly onApprove?: (missionId: string, proposalId: string) => void | Promise<void>
  readonly t?: VafTranslate
}

const missionStatusKeys: Record<Mission['status'], VafKey> = {
  draft: 'missionDraft',
  planning: 'missionPlanning',
  executing: 'missionExecuting',
  verifying: 'missionVerifying',
  settled: 'missionSettled',
  paused: 'missionPaused',
  cancelled: 'missionCancelled',
  failed: 'missionFailed',
}
const contractStatusKeys: Record<Contract['status'], VafKey> = {
  open: 'contractOpen',
  assigned: 'contractAssigned',
  running: 'contractRunning',
  submitted: 'contractSubmitted',
  accepted: 'contractAccepted',
  rejected: 'contractRejected',
  settled: 'contractSettled',
}
const budgetStateKeys: Record<BudgetReservation['state'], VafKey> = {
  reserved: 'budgetReserved',
  settled: 'budgetSettled',
  released: 'budgetReleased',
  unknown: 'budgetUnknown',
}
const artifactStatusKeys: Record<NonNullable<ArtifactMetadata['status']>, VafKey> = {
  proposed: 'artifactProposed', admitted: 'artifactAdmitted', verified: 'artifactVerified',
  rejected: 'artifactRejected', superseded: 'artifactSuperseded', quarantined: 'artifactQuarantined',
}
const budgetOutcomeKeys: Record<NonNullable<BudgetReservation['outcome']>, VafKey> = {
  completed: 'budgetOutcomeCompleted', failed: 'budgetOutcomeFailed', unknown: 'budgetOutcomeUnknown',
}
const verdictKeys: Record<Attestation['verdict'], VafKey> = {
  accepted: 'verdictAccepted',
  rejected: 'verdictRejected',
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

function Labels({ labels, t }: { labels: ArtifactMetadata['labels']; t: VafTranslate }) {
  return <span>{t('confidentiality')} {labels.confidentiality} · {t('integrity')} {labels.integrity}</span>
}

function Usage({ usage, t }: { usage: BudgetReservation['usage']; t: VafTranslate }) {
  if (!usage) return <>{t('unknown')}</>
  return <dl className="vaf-usage">
    {usage.inputTokens !== undefined && <Fact label={t('inputTokens')}>{usage.inputTokens}</Fact>}
    {usage.outputTokens !== undefined && <Fact label={t('outputTokens')}>{usage.outputTokens}</Fact>}
    {usage.cacheReadTokens !== undefined && <Fact label={t('cacheReadTokens')}>{usage.cacheReadTokens}</Fact>}
    {usage.cacheWriteTokens !== undefined && <Fact label={t('cacheWriteTokens')}>{usage.cacheWriteTokens}</Fact>}
    <Fact label={t('usageAmount')}>{usage.amount ?? t('unknown')}</Fact>
  </dl>
}

function Retry({ label, onRetry }: { label: string; onRetry: () => void }) {
  return <button type="button" className="vaf-retry" onClick={onRetry}>{label}</button>
}

function DenialCode({ error, endpoint, t }: { error: unknown; endpoint: string; t: VafTranslate }) {
  const code = vafPermissionDenialCode(error, endpoint)
  return code === undefined ? null : <p>{t('denialCode')}: <code data-vaf-denial-code>{code}</code></p>
}

export function VafView({ snapshot, workflows = [], events = [], loading, stale, error, permissionDenied = false,
  partial = false, humanIntervention = false, actionPending = false, actionError, pendingProposalId, pendingMissionId, onRetry, onCreateMission,
  onPause, onCancel, onRetryMission, onApprove, t = vafDefaultTranslate }: VafViewProps) {
  const denied = permissionDenied || isVafEndpointPermissionDenied(error, 'vaf/snapshot') || isVafEndpointPermissionDenied(actionError, 'vaf/approve')
  const controlsDisabled = loading || stale || Boolean(error) || partial || actionPending
  const state = denied ? 'permission-denied' : error ? 'error' : loading ? 'loading' : stale ? 'stale' : snapshot ? 'ready' : 'empty'
  const missions = Object.values(snapshot?.missions ?? {})
  const needsIntervention = humanIntervention || missions.some(mission => mission.status === 'paused' || mission.status === 'failed')
    || workflows.some(workflow => workflow.status === 'pending')
  const retry = onRetry ? <Retry label={t('retry')} onRetry={onRetry} /> : null

  return <div className="vaf-view" data-vaf-state={state} aria-busy={loading || actionPending || undefined}>
    <header className="vaf-header">
      <h2>{t('title')}</h2>
      <p>{t('viewDescription')}</p>
    </header>
    {denied ? <div className="vaf-banner vaf-permission" role="alert" data-vaf-banner="permission-denied">
      <strong>{t('permissionDenied')}</strong><p>{t('permissionDeniedHelp')}</p>
      <DenialCode error={error} endpoint="vaf/snapshot" t={t} />
      <DenialCode error={actionError} endpoint="vaf/approve" t={t} />{retry}
    </div> : <>
      {error && <div className="vaf-banner vaf-error" role={snapshot ? 'status' : 'alert'} data-vaf-banner="error">
        <strong>{t('error')}</strong><p>{errorMessage(error, t('unknownError'))}</p>{retry}
      </div>}
      {stale && <div className="vaf-banner vaf-stale" role="status" data-vaf-banner="stale">
        <strong>{t('stale')}</strong><p>{t('staleHelp')}</p>{retry}
      </div>}
      {loading && <div className="vaf-banner" role="status" data-vaf-banner="loading">{t('loading')}</div>}
      {partial && <div className="vaf-banner vaf-partial" role="status" data-vaf-banner="partial">
        <strong>{t('partial')}</strong><p>{t('partialHelp')}</p>
      </div>}
      {needsIntervention && <div className="vaf-banner vaf-intervention" role="status" data-vaf-banner="human-intervention">
        <strong>{t('humanIntervention')}</strong><p>{t('humanInterventionHelp')}</p>
      </div>}
      {actionError && <div className="vaf-banner vaf-error" role="alert" data-vaf-banner="action-error">
        <strong>{t('actionError')}</strong><p>{errorMessage(actionError, t('unknownError'))}</p>
      </div>}
      {!snapshot && !loading && !error && !stale && !partial && <div className="vaf-empty" role="status">
        <h3>{t('empty')}</h3><p>{t('emptyHelp')}</p>
      </div>}
      {snapshot && <div className="vaf-partitions">
        <Missions snapshot={snapshot} t={t} actionPending={actionPending} pendingMissionId={pendingMissionId} controlsDisabled={controlsDisabled} onPause={onPause} onCancel={onCancel} onRetryMission={onRetryMission} />
        <Contracts snapshot={snapshot} t={t} />
        <Artifacts snapshot={snapshot} t={t} />
        <Attestations snapshot={snapshot} t={t} />
        <Provenance snapshot={snapshot} t={t} />
        <Budget snapshot={snapshot} t={t} />
        <div data-vaf-partition="workflows"><WorkflowList workflows={workflows} onApprove={onApprove}
          loading={loading} stale={stale} error={error} partial={partial} showStateBanners={false}
          disabled={controlsDisabled} pendingProposalId={pendingProposalId} pendingMissionId={pendingMissionId} t={t} /></div>
        <div data-vaf-partition="trace"><TraceList events={events} loading={loading} stale={stale} error={error}
          partial={partial} showStateBanners={false} t={t} /></div>
      </div>}
      {onCreateMission && <MissionForm onCreate={onCreateMission}
        disabled={controlsDisabled} t={t} />}
    </>}
  </div>
}

interface MissionControls {
  readonly t: VafTranslate
  readonly actionPending: boolean
  readonly pendingMissionId?: string
  readonly controlsDisabled: boolean
  readonly onPause?: (missionId: string) => void | Promise<void>
  readonly onCancel?: (missionId: string) => void | Promise<void>
  readonly onRetryMission?: (missionId: string) => void | Promise<void>
}

function Missions({ snapshot, t, actionPending, pendingMissionId, controlsDisabled, onPause, onCancel, onRetryMission }: { snapshot: VafSnapshot } & MissionControls) {
  const missions = Object.values(snapshot.missions)
  return <section className="vaf-partition" aria-label={t('missions')} data-vaf-partition="missions">
    <h3>{t('missions')}</h3>
    {missions.length === 0 && <p>{t('noMissions')}</p>}
    {missions.map(mission => {
      const terminal = mission.status === 'settled' || mission.status === 'cancelled'
      const controlProps = { disabled: controlsDisabled, 'aria-busy': actionPending && pendingMissionId === mission.id || undefined }
      return <article key={mission.id} aria-label={mission.id}>
        <h4><code>{mission.id}</code></h4>
        <dl className="vaf-facts">
          <Fact label={t('status')}>{t(missionStatusKeys[mission.status])}</Fact>
          <Fact label={t('objective')}>{mission.objective}</Fact>
          <Fact label={t('successCriteria')}>{mission.successCriteria}</Fact>
          <Fact label={t('constraints')}>{mission.constraints}</Fact>
          <Fact label={t('missionBudget')}>{mission.budget}</Fact>
          <Fact label={t('deadline')}><Time at={mission.deadlineAt} /></Fact>
          <Fact label={t('createdAt')}><Time at={mission.createdAt} /></Fact>
          <Fact label={t('contractIds')}>{mission.contractIds.join(', ') || t('none')}</Fact>
        </dl>
        <div className="vaf-mission-controls">
          {onPause && !terminal && <button type="button" aria-label={`${t('pause')} ${mission.id}`} {...controlProps}
            onClick={() => { void onPause(mission.id) }}>{t('pause')}</button>}
          {onCancel && !terminal && <button type="button" aria-label={`${t('cancel')} ${mission.id}`} {...controlProps}
            onClick={() => { void onCancel(mission.id) }}>{t('cancel')}</button>}
          {onRetryMission && (mission.status === 'failed' || mission.status === 'paused') && <button type="button"
            aria-label={`${t('retryMission')} ${mission.id}`} {...controlProps}
            onClick={() => { void onRetryMission(mission.id) }}>{t('retryMission')}</button>}
        </div>
      </article>
    })}
  </section>
}

function Contracts({ snapshot, t }: { snapshot: VafSnapshot; t: VafTranslate }) {
  const contracts = Object.values(snapshot.contracts)
  return <section className="vaf-partition" aria-label={t('contracts')} data-vaf-partition="contracts">
    <h3>{t('contracts')}</h3>
    {contracts.length === 0 && <p>{t('noContracts')}</p>}
    {contracts.map(contract => <article key={contract.id} aria-label={contract.id}>
      <h4><code>{contract.id}</code></h4>
      <dl className="vaf-facts">
        <Fact label={t('missionId')}>{contract.missionId}</Fact>
        <Fact label={t('description')}>{contract.description}</Fact>
        <Fact label={t('status')}>{t(contractStatusKeys[contract.status])}</Fact>
        <Fact label={t('dependsOn')}>{contract.dependsOn.join(' → ') || t('none')}</Fact>
        <Fact label={t('contractBudget')}>{contract.budget}</Fact>
        <Fact label={t('deadline')}><Time at={contract.deadlineAt} /></Fact>
        <Fact label={t('lease')}>{contract.lease
          ? <>{contract.lease.principal} · <Time at={contract.lease.expiresAt} /></>
          : t('noLease')}</Fact>
      </dl>
    </article>)}
  </section>
}

function Artifacts({ snapshot, t }: { snapshot: VafSnapshot; t: VafTranslate }) {
  const artifacts = Object.values(snapshot.artifacts)
  return <section className="vaf-partition" aria-label={t('artifacts')} data-vaf-partition="artifacts">
    <h3>{t('artifacts')}</h3>
    {artifacts.length === 0 && <p>{t('noArtifacts')}</p>}
    {artifacts.map(artifact => <article key={artifact.hash} aria-label={artifact.hash}>
      <h4><code>{artifact.hash}</code></h4>
      <dl className="vaf-facts">
        <Fact label={t('producer')}>{artifact.producer}</Fact>
        <Fact label={t('status')}>{artifact.status === undefined ? t('unknown') : t(artifactStatusKeys[artifact.status])}</Fact>
        <Fact label={t('labels')}><Labels labels={artifact.labels} t={t} /></Fact>
      </dl>
    </article>)}
  </section>
}

function Attestations({ snapshot, t }: { snapshot: VafSnapshot; t: VafTranslate }) {
  const attestations = Object.values(snapshot.attestations)
  return <section className="vaf-partition" aria-label={t('attestations')} data-vaf-partition="attestations">
    <h3>{t('attestations')}</h3>
    {attestations.length === 0 && <p>{t('noAttestations')}</p>}
    {attestations.map(attestation => <article key={attestation.id} aria-label={attestation.id}>
      <h4><code>{attestation.id}</code></h4>
      <dl className="vaf-facts">
        <Fact label={t('artifactHash')}>{attestation.artifactHash}</Fact>
        <Fact label={t('contractId')}>{attestation.contractId}</Fact>
        <Fact label={t('issuer')}>{attestation.issuer}</Fact>
        <Fact label={t('verdict')}>{t(verdictKeys[attestation.verdict])}</Fact>
        <Fact label={t('labels')}><Labels labels={attestation.labels} t={t} /></Fact>
        <Fact label={t('createdAt')}><Time at={attestation.createdAt} /></Fact>
        <Fact label={t('expiresAt')}><Time at={attestation.expiresAt} /></Fact>
      </dl>
    </article>)}
  </section>
}

function Provenance({ snapshot, t }: { snapshot: VafSnapshot; t: VafTranslate }) {
  const edges = Object.values(snapshot.provenance).flat()
  return <section className="vaf-partition" aria-label={t('provenance')} data-vaf-partition="provenance">
    <h3>{t('provenance')}</h3>
    {edges.length === 0 && <p>{t('noProvenance')}</p>}
    {edges.map((edge, index) => <article key={`${edge.artifactHash}:${edge.contractId}:${edge.at}:${index}`} aria-label={edge.artifactHash}>
      <h4><code>{edge.artifactHash}</code></h4>
      <dl className="vaf-facts">
        <Fact label={t('inputs')}>{edge.inputArtifactHashes.join(' → ') || t('none')}</Fact>
        <Fact label={t('contractId')}>{edge.contractId}</Fact>
        <Fact label={t('producer')}>{edge.producer}</Fact>
        <Fact label={t('recordedAt')}><Time at={edge.at} /></Fact>
      </dl>
    </article>)}
  </section>
}

function Budget({ snapshot, t }: { snapshot: VafSnapshot; t: VafTranslate }) {
  const reservations = Object.values(snapshot.budget)
  return <section className="vaf-partition" aria-label={t('budget')} data-vaf-partition="budget">
    <h3>{t('budget')}</h3>
    {reservations.length === 0 && <p>{t('noReservations')}</p>}
    {reservations.map(reservation => <article key={reservation.id} aria-label={reservation.id}>
      <h4><code>{reservation.id}</code></h4>
      <dl className="vaf-facts">
        <Fact label={t('missionId')}>{reservation.missionId}</Fact>
        <Fact label={t('contractId')}>{reservation.contractId ?? t('notApplicable')}</Fact>
        <Fact label={t('amount')}>{reservation.amount}</Fact>
        <Fact label={t('state')}>{t(budgetStateKeys[reservation.state])}</Fact>
        <Fact label={t('usage')}><Usage usage={reservation.usage} t={t} /></Fact>
        {reservation.settledUsd !== undefined && <Fact label={t('settledUsd')}>{reservation.settledUsd}</Fact>}
        {reservation.outcome !== undefined && <Fact label={t('outcome')}>{t(budgetOutcomeKeys[reservation.outcome])}</Fact>}
        <Fact label={t('createdAt')}><Time at={reservation.createdAt} /></Fact>
        {reservation.settledAt !== undefined && <Fact label={t('settledAt')}><Time at={reservation.settledAt} /></Fact>}
      </dl>
    </article>)}
  </section>
}