/** T-9 workflow approval list contract: safe payloads, explicit states, accessible controls. */
import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { WorkflowList } from '../../../src/client/vaf/WorkflowList.tsx'
import type { VafWorkflowView } from '../../../src/client/vaf/types.ts'

let dom: JSDOM
let root: Root
let mount: HTMLDivElement

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/' })
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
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

const t = (key: string) => `[${key}]`
const pending: VafWorkflowView = {
  missionId: 'mission-1',
  proposalId: 'proposal-1',
  status: 'pending',
  payload: { summary: '<img src=x onerror=alert(1)> change', estimate: 3 },
}
const approved: VafWorkflowView = {
  missionId: 'mission-1',
  proposalId: 'proposal-2',
  status: 'approved',
  payload: { summary: 'Already approved' },
}

test('VAF-WORKFLOWS: renders pending and approved proposals with safe text and an accessible approval control', async () => {
  await render(<WorkflowList workflows={[pending, approved]} onApprove={() => {}} t={t} />)
  const section = document.querySelector('section[aria-label="[workflows]"]')!
  assert.match(section.textContent!, /proposal-1/)
  assert.match(section.textContent!, /proposal-2/)
  assert.match(section.textContent!, /\[workflowPending\]/)
  assert.match(section.textContent!, /\[workflowApproved\]/)
  assert.match(section.textContent!, /<img src=x onerror=alert\(1\)> change/)
  assert.equal(section.querySelector('img'), null)
  const approve = section.querySelector<HTMLButtonElement>('button[aria-label="[approve] proposal-1"]')!
  assert.equal(approve.type, 'button')
  assert.equal(approve.textContent, '[approve]')
  assert.equal(section.querySelectorAll('button').length, 1, 'Approved proposals expose no repeated approval control')
})

test('VAF-WORKFLOWS: approval dispatches mission and proposal IDs and announces the pending action', async () => {
  const calls: string[][] = []
  await render(<WorkflowList workflows={[pending]} pendingProposalId="proposal-1"
    onApprove={(missionId, proposalId) => { calls.push([missionId, proposalId]) }} t={t} />)
  const button = document.querySelector<HTMLButtonElement>('button[aria-label="[approve] proposal-1"]')!
  assert.equal(button.disabled, true)
  assert.equal(button.textContent, '[approving]')
  assert.equal(button.getAttribute('aria-busy'), 'true')
  await act(async () => { button.click() })
  assert.equal(calls.length, 0)

  await render(<WorkflowList workflows={[pending]} onApprove={(missionId, proposalId) => { calls.push([missionId, proposalId]) }} t={t} />)
  await act(async () => { document.querySelector<HTMLButtonElement>('button')!.click() })
  assert.deepEqual(calls, [['mission-1', 'proposal-1']])
})

test('VAF-WORKFLOWS: loading, empty, stale, generic error/retry, partial and action errors are visible without hiding authorized rows', async () => {
  await render(<WorkflowList workflows={[]} loading t={t} />)
  assert.match(document.querySelector('[role="status"]')!.textContent!, /\[loading\]/)

  await render(<WorkflowList workflows={[]} t={t} />)
  assert.match(document.querySelector('[role="status"]')!.textContent!, /\[noWorkflows\]/)

  await render(<WorkflowList workflows={[]} stale t={t} />)
  assert.doesNotMatch(document.body.textContent!, /\[noWorkflows\]/)
  await render(<WorkflowList workflows={[]} partial t={t} />)
  assert.doesNotMatch(document.body.textContent!, /\[noWorkflows\]/)

  let staleRetries = 0
  await render(<WorkflowList workflows={[pending]} stale onRetry={() => { staleRetries++ }} t={t} />)
  const stale = document.querySelector('[data-vaf-banner="stale"]')!
  assert.match(stale.textContent!, /\[stale\]/)
  await act(async () => { stale.querySelector('button')!.click() })
  assert.equal(staleRetries, 1)
  assert.match(document.body.textContent!, /proposal-1/)

  await render(<WorkflowList workflows={[pending]} partial t={t} />)
  assert.match(document.querySelector('[data-vaf-banner="partial"]')!.textContent!, /\[partial\]/)
  assert.match(document.body.textContent!, /proposal-1/)

  await render(<WorkflowList workflows={[pending]} actionError="Approval failed" t={t} />)
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /Approval failed/)

  let retries = 0
  await render(<WorkflowList workflows={[pending]} error="Workflow read failed" onRetry={() => { retries++ }} t={t} />)
  const error = document.querySelector('[data-vaf-banner="error"]')!
  assert.equal(error.getAttribute('role'), 'status')
  assert.match(error.textContent!, /Workflow read failed/)
  assert.match(document.body.textContent!, /proposal-1/)
  await act(async () => { error.querySelector('button')!.click() })
  assert.equal(retries, 1)
})

test('VAF-WORKFLOWS: read-state disabling and permission-denied action errors fail closed', async () => {
  await render(<WorkflowList workflows={[pending]} disabled onApprove={() => {}} t={t} />)
  assert.equal(document.querySelector<HTMLButtonElement>('button')!.disabled, true)
  for (const state of [{ loading: true }, { stale: true }, { error: 'Read failed' }, { partial: true }]) {
    await render(<WorkflowList workflows={[pending]} {...state} onApprove={() => {}} t={t} />)
    assert.equal(document.querySelector<HTMLButtonElement>('button')!.disabled, true,
      `Approval must be disabled for ${JSON.stringify(state)}`)
  }

  await render(<WorkflowList workflows={[pending]}
    actionError={Object.assign(new Error('secret approval resource'), { code: 'epoch-stale' })}
    onApprove={() => {}} t={t} />)
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /\[permissionDenied\]/)
  assert.doesNotMatch(document.body.textContent!, /secret approval resource|proposal-1|<img src=x/)
  assert.equal(document.querySelector('button'), null)
})

test('VAF-WORKFLOWS: permission denial never renders retained proposals or payloads', async () => {
  await render(<WorkflowList workflows={[pending]} permissionDenied error="permission-denied" t={t} />)
  const alert = document.querySelector('[role="alert"]')!
  assert.match(alert.textContent!, /\[permissionDenied\]/)
  assert.doesNotMatch(document.body.textContent!, /proposal-1|<img src=x/)
  assert.equal(document.querySelectorAll('li').length, 0)
  assert.equal(document.querySelector('button'), null)
})

test('VAF-WORKFLOWS: masked unknown-resource is a stable sanitized denial in VAF context', async () => {
  await render(<WorkflowList workflows={[pending]} error={Object.assign(new Error('secret resource'), { code: 'unknown-resource' })} t={t} />)
  const alert = document.querySelector('[role="alert"]')!
  assert.match(alert.textContent!, /\[permissionDenied\]/)
  assert.match(alert.textContent!, /unknown-resource/)
  assert.doesNotMatch(document.body.textContent!, /secret resource|proposal-1|<img src=x>/)
})
