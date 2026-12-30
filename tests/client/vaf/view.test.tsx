/** T-9 presentation contract: all VAF partitions and explicit control-plane states. */
import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  artifactHash,
  commandId,
  contractId,
  emptySnapshot,
  eventId,
  missionId,
  principalId,
  type VafCommand,
  type VafEvent,
  type VafSnapshot,
} from '../../../src/vaf/protocol.ts'
import { VafView } from '../../../src/client/vaf/VafView.tsx'
import type { VafWorkflowView } from '../../../src/client/vaf/types.ts'
import { vafEn, vafZh } from '../../../src/client/vaf/locales.ts'

let dom: JSDOM
let root: Root
let mount: HTMLDivElement

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/' })
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
    HTMLButtonElement: dom.window.HTMLButtonElement,
    Event: dom.window.Event,
    MouseEvent: dom.window.MouseEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  mount = document.createElement('div')
  document.body.appendChild(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  dom.window.close()
})

async function render(element: ReactNode): Promise<void> {
  await act(async () => { root.render(element) })
}

function fixture(): VafSnapshot {
  const mission = missionId('mission-1')
  const contract = contractId('contract-1')
  const input = artifactHash('a'.repeat(64))
  const output = artifactHash('b'.repeat(64))
  return {
    ...emptySnapshot(),
    principals: {
      human: { id: principalId('human'), kind: 'human', displayName: 'Operator', epoch: 0 },
      worker: { id: principalId('worker'), kind: 'agent', displayName: 'Worker', epoch: 1 },
    },
    missions: {
      [mission]: {
        id: mission,
        objective: 'Deliver <img src=x onerror=alert(1)> safely',
        successCriteria: 'All checks pass',
        constraints: 'No network writes',
        budget: 100,
        deadlineAt: 2_000,
        status: 'executing',
        contractIds: [contract],
        createdAt: 1_000,
      },
    },
    contracts: {
      [contract]: {
        id: contract,
        missionId: mission,
        description: 'Inspect <svg onload=alert(1)> evidence',
        dependsOn: [],
        budget: 40,
        deadlineAt: 1_900,
        status: 'running',
        lease: { principal: principalId('worker'), expiresAt: 1_800 },
      },
    },
    artifacts: {
      [output]: { hash: output, producer: principalId('worker'), status: 'admitted', labels: { confidentiality: 2, integrity: 3 } },
      [input]: { hash: input, producer: principalId('human'), status: 'verified', labels: { confidentiality: 1, integrity: 3 } },
    },
    attestations: {
      'attestation-1': {
        id: 'attestation-1',
        artifactHash: output,
        contractId: contract,
        issuer: principalId('human'),
        verdict: 'accepted',
        labels: { confidentiality: 2, integrity: 3 },
        createdAt: 1_700,
        expiresAt: 3_000,
      },
    },
    provenance: {
      [output]: [{
        artifactHash: output,
        inputArtifactHashes: [input],
        contractId: contract,
        producer: principalId('worker'),
        at: 1_600,
      }],
    },
    budget: {
      'reservation-1': {
        id: 'reservation-1',
        missionId: mission,
        contractId: contract,
        amount: 40,
        state: 'unknown',
        usage: { inputTokens: 12, outputTokens: 4 },
        outcome: 'unknown',
        createdAt: 1_200,
      },
    },
    lastHash: output,
    eventCount: 1,
  }
}

function workflow(): VafWorkflowView {
  return {
    missionId: 'mission-1',
    proposalId: 'proposal-1',
    status: 'pending',
    payload: { summary: '<img src=x onerror=alert(1)> proposed change', nested: { estimate: 3 } },
  }
}

function event(): VafEvent {
  const payload: VafCommand = {
    type: 'contract.fail',
    id: commandId('command-1'),
    at: 1_500,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    reason: '<img src=x onerror=alert(1)> recorded failure',
  }
  return {
    id: eventId('event-1'),
    commandId: payload.id,
    type: payload.type,
    at: payload.at,
    actor: principalId('worker'),
    actorEpoch: 1,
    payload,
    previousHash: null,
    hash: artifactHash('c'.repeat(64)),
  }
}

const t = (key: string) => `[${key}]`

test('VAF-VIEW: renders missions, contracts, artifacts, attestations, provenance, budget, workflows and trace as safe text', async () => {
  await render(<VafView snapshot={fixture()} workflows={[workflow()]} events={[event()]} loading={false} stale={false} t={t} />)
  for (const key of ['missions', 'contracts', 'artifacts', 'attestations', 'provenance', 'budget', 'workflows', 'trace']) {
    assert.ok(document.querySelector(`section[aria-label="[${key}]"]`), `Missing ${key} partition`)
  }
  const text = document.body.textContent!
  assert.match(text, /Deliver <img src=x onerror=alert\(1\)> safely/)
  assert.match(text, /Inspect <svg onload=alert\(1\)> evidence/)
  assert.match(text, /\[missionExecuting\]/)
  assert.match(text, /\[contractRunning\]/)
  assert.match(text, /\[verdictAccepted\]/)
  assert.match(text, /\[budgetUnknown\]/)
  assert.match(text, /\[artifactAdmitted\]/)
  assert.match(text, /\[artifactVerified\]/)
  assert.match(text, /\[budgetOutcomeUnknown\]/)
  assert.match(text, /\[unknown\]/)
  assert.match(text, /proposal-1/)
  assert.match(text, /proposed change/)
  assert.match(text, /event-1/)
  assert.match(text, /recorded failure/)
  assert.doesNotMatch(text, /undefined/)
  assert.equal(document.querySelector('img'), null)
  assert.equal(document.querySelector('svg'), null)
})

test('VAF-VIEW: loading, empty, stale, error/retry, partial and human-intervention states remain distinct and accessible', async () => {
  await render(<VafView loading stale={false} t={t} />)
  assert.match(document.querySelector('[role="status"]')!.textContent!, /\[loading\]/)
  assert.equal(document.querySelectorAll('[data-vaf-partition]').length, 0)

  await render(<VafView loading={false} stale={false} t={t} />)
  assert.match(document.body.textContent!, /\[empty\]/)

  await render(<VafView loading={false} stale t={t} />)
  assert.doesNotMatch(document.body.textContent!, /\[empty\]/, 'Stale without a snapshot is unavailable, not empty')
  await render(<VafView loading={false} stale={false} partial t={t} />)
  assert.doesNotMatch(document.body.textContent!, /\[empty\]/, 'Partial without a snapshot is unavailable, not empty')

  let retries = 0
  await render(<VafView snapshot={fixture()} loading={false} stale onRetry={() => { retries++ }} t={t} />)
  const stale = document.querySelector('[data-vaf-banner="stale"]')!
  assert.equal(stale.getAttribute('role'), 'status')
  assert.match(stale.textContent!, /\[stale\]/)
  const staleRetry = stale.querySelector<HTMLButtonElement>('button')!
  assert.equal(staleRetry.textContent, '[retry]')
  await act(async () => { staleRetry.click() })
  assert.equal(retries, 1)
  assert.match(document.body.textContent!, /Deliver <img/)

  await render(<VafView snapshot={fixture()} loading={false} stale={false} error="Connection lost" onRetry={() => { retries++ }} t={t} />)
  const error = document.querySelector('[data-vaf-banner="error"]')!
  assert.equal(error.getAttribute('role'), 'status')
  assert.match(error.textContent!, /Connection lost/)
  assert.match(document.body.textContent!, /Deliver <img/)
  const retry = error.querySelector('button')!
  assert.equal(retry.getAttribute('type'), 'button')
  assert.equal(retry.textContent, '[retry]')
  retry.focus()
  assert.equal(document.activeElement, retry)
  await act(async () => { retry.click() })
  assert.equal(retries, 2)

  await render(<VafView snapshot={fixture()} loading={false} stale={false} partial t={t} />)
  assert.match(document.querySelector('[data-vaf-banner="partial"]')!.textContent!, /\[partial\]/)
  assert.match(document.body.textContent!, /Deliver <img/)

  const paused: VafSnapshot = {
    ...fixture(),
    missions: {
      ...fixture().missions,
      [missionId('mission-1')]: { ...fixture().missions[missionId('mission-1')]!, status: 'paused' },
    },
  }
  await render(<VafView snapshot={paused} loading={false} stale={false} humanIntervention
    onPause={() => {}} onCancel={() => {}} t={t} />)
  assert.match(document.querySelector('[data-vaf-banner="human-intervention"]')!.textContent!, /\[humanIntervention\]/)
  assert.ok(document.querySelector('button[aria-label="[pause] mission-1"]'))
  assert.ok(document.querySelector('button[aria-label="[cancel] mission-1"]'))
})

test('VAF-VIEW: nested workflow and trace partitions do not call unavailable reads empty', async () => {
  for (const state of [{ loading: true }, { stale: true }, { error: 'Read failed' }, { partial: true }]) {
    await render(<VafView snapshot={emptySnapshot()} loading={false} stale={false} {...state} t={t} />)
    assert.doesNotMatch(document.body.textContent!, /\[noWorkflows\]|\[noEvents\]/,
      `Nested partitions must not report empty for ${JSON.stringify(state)}`)
  }
})

test('VAF-VIEW: permission denial hides retained snapshot, workflows, trace and write controls', async () => {
  await render(<VafView snapshot={fixture()} workflows={[workflow()]} events={[event()]} loading={false} stale
    error={Object.assign(new Error('secret denied resource'), { code: 'unknown-resource' })}
    onCreateMission={() => {}} onPause={() => {}} onCancel={() => {}} onRetryMission={() => {}} onApprove={() => {}} t={t} />)
  const alert = document.querySelector('[role="alert"]')!
  assert.match(alert.textContent!, /\[permissionDenied\]/)
  assert.match(alert.textContent!, /\[permissionDeniedHelp\]/)
  assert.match(alert.textContent!, /unknown-resource/)
  assert.ok(alert.querySelector('[data-vaf-denial-code]'))
  assert.doesNotMatch(document.body.textContent!, /secret denied resource/)
  assert.doesNotMatch(document.body.textContent!, /Deliver <img/)
  assert.doesNotMatch(document.body.textContent!, /proposal-1|event-1/)
  assert.equal(document.querySelectorAll('[data-vaf-partition]').length, 0)
  assert.equal(document.querySelector('form'), null)
  assert.equal(document.querySelector('button'), null, 'Denied state exposes no write controls')
})

test('VAF-VIEW: permission-denied action failures are sanitized and drop retained state', async () => {
  await render(<VafView snapshot={fixture()} workflows={[workflow()]} events={[event()]} loading={false} stale={false}
    actionError={Object.assign(new Error('secret action resource'), { code: 'capability-revoked' })}
    onCreateMission={() => {}} onPause={() => {}} onCancel={() => {}} onRetryMission={() => {}} onApprove={() => {}} t={t} />)
  const alert = document.querySelector('[role="alert"]')!
  assert.match(alert.textContent!, /\[permissionDenied\]/)
  assert.doesNotMatch(document.body.textContent!, /secret action resource|Deliver <img|proposal-1|event-1/)
  assert.equal(document.querySelector('form'), null)
  assert.equal(document.querySelector('button'), null)
})

test('VAF-VIEW: every write control is disabled while reads are loading, stale, failed or partial', async () => {
  const states = [{ loading: true }, { stale: true }, { error: 'Read failed' }, { partial: true }]
  for (const state of states) {
    await render(<VafView snapshot={fixture()} workflows={[workflow()]} events={[event()]} loading={false} stale={false}
      {...state} onCreateMission={() => {}} onPause={() => {}} onCancel={() => {}} onRetryMission={() => {}} onApprove={() => {}} t={t} />)
    for (const selector of [
      'button[aria-label="[pause] mission-1"]',
      'button[aria-label="[cancel] mission-1"]',
      'button[aria-label="[approve] proposal-1"]',
      'button[aria-label="[addContract]"]',
      'button[type="submit"]',
    ]) {
      const button = document.querySelector<HTMLButtonElement>(selector)
      assert.ok(button, `Missing control ${selector}`)
      assert.equal(button.disabled, true, `Control ${selector} must be disabled for ${JSON.stringify(state)}`)
    }
  }
})

test('VAF-VIEW: mission controls dispatch typed IDs and remain disabled while an action is pending', async () => {
  const calls: string[] = []
  const failed: VafSnapshot = {
    ...fixture(),
    missions: {
      ...fixture().missions,
      [missionId('mission-1')]: { ...fixture().missions[missionId('mission-1')]!, status: 'failed' },
    },
  }
  await render(<VafView snapshot={failed} loading={false} stale={false}
    onPause={id => { calls.push('pause:' + id) }} onCancel={id => { calls.push('cancel:' + id) }}
    onRetryMission={id => { calls.push('retry:' + id) }} t={t} />)
  await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="[retryMission] mission-1"]')!.click() })
  assert.deepEqual(calls, ['retry:mission-1'])

  await render(<VafView snapshot={failed} loading={false} stale={false} actionPending pendingMissionId="mission-1"
    onPause={id => { calls.push('pause:' + id) }} onCancel={id => { calls.push('cancel:' + id) }}
    onRetryMission={id => { calls.push('retry:' + id) }} t={t} />)
  const retry = document.querySelector<HTMLButtonElement>('button[aria-label="[retryMission] mission-1"]')!
  assert.equal(retry.disabled, true)
  assert.equal(retry.getAttribute('aria-busy'), 'true')
  await act(async () => { retry.click() })
  assert.deepEqual(calls, ['retry:mission-1'])
})

test('VAF-VIEW: approval pending identity is retained for the exact proposal', async () => {
  const second: VafWorkflowView = { ...workflow(), proposalId: 'proposal-2' }
  await render(<VafView snapshot={fixture()} workflows={[workflow(), second]} loading={false} stale={false}
    actionPending pendingProposalId="proposal-1" onApprove={() => {}} t={t} />)
  const first = document.querySelector<HTMLButtonElement>('button[aria-label="[approve] proposal-1"]')!
  const other = document.querySelector<HTMLButtonElement>('button[aria-label="[approve] proposal-2"]')!
  assert.equal(first.textContent, '[approving]')
  assert.equal(first.getAttribute('aria-busy'), 'true')
  assert.equal(first.disabled, true)
  assert.equal(other.textContent, '[approve]')
  assert.equal(other.getAttribute('aria-busy'), null)
  assert.equal(other.disabled, true, 'other approvals stay disabled while one action is pending')
})

test('VAF-VIEW: intervention copy does not promise an event for no-op or exact retry', () => {
  assert.doesNotMatch(vafEn.humanInterventionHelp, /Every intervention is recorded as an event/)
  assert.doesNotMatch(vafZh.humanInterventionHelp, /每次干预都会记录为事件/)
  assert.match(vafEn.humanInterventionHelp, /no-op|exact retry/)
})