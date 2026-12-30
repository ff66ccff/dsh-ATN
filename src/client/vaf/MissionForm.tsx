/** Static Mission creation form. It never plans, spawns Agents, or starts execution. */
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { missionFormSchema, type MissionInput } from './types.ts'
import { isVafPermissionDenied } from './permission.ts'
import { vafDefaultTranslate, type VafTranslate } from './locales.ts'

export interface MissionFormProps {
  readonly onCreate: (mission: MissionInput) => void | Promise<void>
  readonly disabled?: boolean
  readonly submitting?: boolean
  readonly t?: VafTranslate
}

interface ContractRow {
  readonly key: number
  readonly id: string
  readonly description: string
  readonly dependsOn: string
  readonly budget: string
  readonly deadlineAt: string
}

function blankContract(key: number): ContractRow {
  return { key, id: '', description: '', dependsOn: '', budget: '', deadlineAt: '' }
}

function deadlineValue(value: string): number | undefined {
  if (value.trim() === '') return undefined
  const at = new Date(value).getTime()
  return Number.isFinite(at) ? at : undefined
}

function numberValue(value: string): number | undefined {
  if (value.trim() === '') return undefined
  const amount = Number(value)
  return Number.isFinite(amount) ? amount : undefined
}

function dependencies(value: string): string[] {
  return value.split(/[\n,]+/).map(item => item.trim()).filter(Boolean)
}

function errorMessage(error: unknown, fallback: string): string {
  if (typeof error === 'string') return error
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') return error.message
  return fallback
}

/** Controlled fields keep the submitted DTO explicit and make validation announceable. */
export function MissionForm({ onCreate, disabled = false, submitting = false, t = vafDefaultTranslate }: MissionFormProps) {
  const prefix = useId()
  const nextKey = useRef(1)
  const alertRef = useRef<HTMLDivElement>(null)
  const [contracts, setContracts] = useState<ContractRow[]>(() => [blankContract(0)])
  const [missionId, setMissionId] = useState('')
  const [objective, setObjective] = useState('')
  const [successCriteria, setSuccessCriteria] = useState('')
  const [constraints, setConstraints] = useState('')
  const [budget, setBudget] = useState('')
  const [deadlineAt, setDeadlineAt] = useState('')
  const [invalid, setInvalid] = useState(false)
  const [error, setError] = useState<string>()
  const [errorRevision, setErrorRevision] = useState(0)
  const [pending, setPending] = useState(false)
  const busy = submitting || pending
  const inactive = disabled || busy

  useEffect(() => {
    if (error) alertRef.current?.focus()
  }, [error, errorRevision])

  function updateContract(key: number, patch: Partial<ContractRow>): void {
    setContracts(rows => rows.map(row => row.key === key ? { ...row, ...patch } : row))
  }

  function addContract(): void {
    const row = blankContract(nextKey.current++)
    setContracts(rows => [...rows, row])
  }

  function removeContract(key: number): void {
    setContracts(rows => rows.length <= 1 ? rows : rows.filter(row => row.key !== key))
  }

  function fail(message: string): void {
    setInvalid(true)
    setError(message)
    setErrorRevision(revision => revision + 1)
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (inactive) return
    setError(undefined)
    setInvalid(false)

    const missionBudget = numberValue(budget)
    const missionDeadline = deadlineValue(deadlineAt)
    if (missionId.trim() === '' || objective.trim() === '' || successCriteria.trim() === ''
      || missionBudget === undefined || missionBudget < 0 || missionDeadline === undefined || contracts.length === 0) {
      fail(t('invalidForm'))
      return
    }

    const ids = contracts.map(row => row.id.trim())
    if (ids.some(id => id === '') || new Set(ids).size !== ids.length) {
      fail(ids.some(id => id === '') ? t('invalidForm') : t('duplicateContractId'))
      return
    }

    const staticContracts: MissionInput['contracts'][number][] = []
    for (const row of contracts) {
      const contractBudget = numberValue(row.budget)
      const contractDeadline = deadlineValue(row.deadlineAt)
      if (row.description.trim() === '' || contractBudget === undefined || contractBudget < 0 || contractDeadline === undefined) {
        fail(t('invalidForm'))
        return
      }
      const dependsOn = dependencies(row.dependsOn)
      staticContracts.push({
        id: row.id.trim(),
        description: row.description.trim(),
        budget: contractBudget,
        deadlineAt: contractDeadline,
        ...(dependsOn.length > 0 ? { dependsOn } : {}),
      })
    }

    const candidate: MissionInput = {
      missionId: missionId.trim(),
      objective: objective.trim(),
      successCriteria: successCriteria.trim(),
      constraints: constraints.trim(),
      budget: missionBudget,
      deadlineAt: missionDeadline,
      contracts: staticContracts,
    }
    const parsed = missionFormSchema.safeParse(candidate)
    if (!parsed.success) {
      fail(t('invalidForm'))
      return
    }

    setPending(true)
    try {
      await onCreate(parsed.data)
    } catch (cause) {
      fail(isVafPermissionDenied(cause) ? t('permissionDenied') : errorMessage(cause, t('actionError')))
    } finally {
      setPending(false)
    }
  }

  const id = (name: string) => `${prefix}-${name}`
  const invalidProps = invalid ? { 'aria-invalid': true as const } : {}

  return <form className="vaf-mission-form" onSubmit={submit} noValidate aria-busy={busy || undefined}>
    <h3>{t('missionFormTitle')}</h3>
    <p>{t('staticMissionHelp')}</p>
    <p>{t('noAutonomousPlanning')}</p>
    {error && <div ref={alertRef} className="vaf-form-error" role="alert" tabIndex={-1}>{error}</div>}
    <div className="vaf-form-grid">
      <label htmlFor={id('mission-id')}>{t('missionId')}</label>
      <input id={id('mission-id')} name="missionId" value={missionId} onChange={event => setMissionId(event.target.value)}
        disabled={inactive} required aria-required="true" {...invalidProps} />

      <label htmlFor={id('objective')}>{t('objective')}</label>
      <textarea id={id('objective')} name="objective" value={objective} onChange={event => setObjective(event.target.value)}
        disabled={inactive} required aria-required="true" {...invalidProps} />

      <label htmlFor={id('success-criteria')}>{t('successCriteria')}</label>
      <textarea id={id('success-criteria')} name="successCriteria" value={successCriteria} onChange={event => setSuccessCriteria(event.target.value)}
        disabled={inactive} required aria-required="true" {...invalidProps} />

      <label htmlFor={id('constraints')}>{t('constraints')}</label>
      <textarea id={id('constraints')} name="constraints" value={constraints} onChange={event => setConstraints(event.target.value)}
        disabled={inactive} />

      <label htmlFor={id('mission-budget')}>{t('missionBudget')}</label>
      <input id={id('mission-budget')} name="budget" type="number" min="0" step="any" value={budget}
        onChange={event => setBudget(event.target.value)} disabled={inactive} required aria-required="true" {...invalidProps} />

      <label htmlFor={id('mission-deadline')}>{t('deadline')}</label>
      <input id={id('mission-deadline')} name="deadlineAt" type="datetime-local" value={deadlineAt}
        onChange={event => setDeadlineAt(event.target.value)} disabled={inactive} required aria-required="true" {...invalidProps} />
    </div>

    <h4>{t('contracts')}</h4>
    {contracts.map((row, index) => <fieldset key={row.key} className="vaf-contract-fields" disabled={inactive}>
      <legend>{t('contract')} {index + 1}</legend>
      <div className="vaf-form-grid">
        <label htmlFor={id(`contract-${row.key}-id`)}>{t('contractId')}</label>
        <input id={id(`contract-${row.key}-id`)} name={`contract-${row.key}-id`} value={row.id}
          onChange={event => updateContract(row.key, { id: event.target.value })} required aria-required="true" {...invalidProps} />

        <label htmlFor={id(`contract-${row.key}-description`)}>{t('description')}</label>
        <textarea id={id(`contract-${row.key}-description`)} name={`contract-${row.key}-description`} value={row.description}
          onChange={event => updateContract(row.key, { description: event.target.value })} required aria-required="true" {...invalidProps} />

        <label htmlFor={id(`contract-${row.key}-depends-on`)}>{t('dependsOn')}</label>
        <textarea id={id(`contract-${row.key}-depends-on`)} name={`contract-${row.key}-depends-on`} value={row.dependsOn}
          onChange={event => updateContract(row.key, { dependsOn: event.target.value })} />

        <label htmlFor={id(`contract-${row.key}-budget`)}>{t('contractBudget')}</label>
        <input id={id(`contract-${row.key}-budget`)} name={`contract-${row.key}-budget`} type="number" min="0" step="any" value={row.budget}
          onChange={event => updateContract(row.key, { budget: event.target.value })} required aria-required="true" {...invalidProps} />

        <label htmlFor={id(`contract-${row.key}-deadline`)}>{t('deadline')}</label>
        <input id={id(`contract-${row.key}-deadline`)} name={`contract-${row.key}-deadline`} type="datetime-local" value={row.deadlineAt}
          onChange={event => updateContract(row.key, { deadlineAt: event.target.value })} required aria-required="true" {...invalidProps} />
      </div>
      <button type="button" aria-label={`${t('removeContract')} ${index + 1}`} disabled={inactive || contracts.length <= 1}
        onClick={() => removeContract(row.key)}>{t('removeContract')}</button>
    </fieldset>)}

    <div className="vaf-form-actions">
      <button type="button" aria-label={t('addContract')} disabled={inactive} onClick={addContract}>{t('addContract')}</button>
      <button type="submit" className="vaf-primary" disabled={inactive}>{busy ? t('submitting') : t('createMission')}</button>
    </div>
  </form>
}
