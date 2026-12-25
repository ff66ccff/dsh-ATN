/** T-9 static Mission form contract; no planning or autonomous execution is implied. */
import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Simulate } from 'react-dom/test-utils'
import { MissionForm } from '../../../src/client/vaf/MissionForm.tsx'
import type { MissionInput } from '../../../src/client/vaf/types.ts'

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

const t = (key: string) => `[${key}]`

function field(label: string, within: ParentNode = document): HTMLInputElement | HTMLTextAreaElement {
  const element = [...within.querySelectorAll('label')].find(node => node.textContent === label)
  assert.ok(element, `Missing label ${label}`)
  const id = element.getAttribute('for')
  assert.ok(id, `Label ${label} is not associated`)
  const control = document.getElementById(id)
  assert.ok(control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement)
  return control
}

async function setValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  await act(async () => {
    const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value)
    Simulate.change(element)
  })
}

async function submit(): Promise<void> {
  await act(async () => {
    document.querySelector('form')!.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }))
  })
}

async function fillMissionAndFirstContract(): Promise<void> {
  await setValue(field('[missionId]'), 'mission-static')
  await setValue(field('[objective]'), 'Ship safely')
  await setValue(field('[successCriteria]'), 'Tests pass')
  await setValue(field('[constraints]'), 'Read only')
  await setValue(field('[missionBudget]'), '12.5')
  await setValue(field('[deadline]'), '2026-12-09T10:00')
  const contract = document.querySelector('fieldset')!
  await setValue(field('[contractId]', contract), 'contract-1')
  await setValue(field('[description]', contract), 'Produce evidence')
  await setValue(field('[contractBudget]', contract), '4')
  await setValue(field('[deadline]', contract), '2026-12-09T09:00')
}

test('VAF-MISSION-FORM: is explicitly static, accessible, and cannot remove its final required contract', async () => {
  await render(<MissionForm onCreate={() => {}} t={t} />)
  assert.match(document.body.textContent!, /\[staticMissionHelp\]/)
  assert.match(document.body.textContent!, /\[noAutonomousPlanning\]/)
  assert.equal(document.querySelectorAll('fieldset').length, 1)
  assert.equal(document.querySelector('form')!.getAttribute('aria-busy'), null)
  for (const label of ['[missionId]', '[objective]', '[successCriteria]', '[constraints]', '[missionBudget]', '[deadline]', '[contractId]', '[description]', '[contractBudget]']) {
    assert.ok(field(label))
  }
  const remove = document.querySelector<HTMLButtonElement>('button[aria-label="[removeContract] 1"]')!
  assert.equal(remove.type, 'button')
  assert.equal(remove.disabled, true, 'The UI cannot produce a Mission with zero static contracts')
  assert.equal([...document.querySelectorAll('button')].some(button => /plan/i.test(button.textContent ?? '')), false)
})

test('VAF-MISSION-FORM: blocks an invalid empty submission with an accessible error', async () => {
  let calls = 0
  await render(<MissionForm onCreate={() => { calls++ }} t={t} />)
  await submit()
  assert.equal(calls, 0)
  const alert = document.querySelector('[role="alert"]')!
  assert.match(alert.textContent!, /\[invalidForm\]/)
  assert.equal(field('[missionId]').getAttribute('aria-invalid'), 'true')
  assert.equal(field('[contractId]').getAttribute('aria-invalid'), 'true')
})

test('VAF-MISSION-FORM: repeated validation failures restore focus to the alert', async () => {
  await render(<MissionForm onCreate={() => {}} t={t} />)
  await submit()
  const alert = document.querySelector<HTMLDivElement>('[role="alert"]')!
  assert.equal(document.activeElement, alert)
  alert.blur()
  await submit()
  assert.equal(document.activeElement, alert, 'An unchanged error is re-announced and refocused')
})

test('VAF-MISSION-FORM: internal async submission is announced and recovers after completion', async () => {
  let resolve!: () => void
  const pending = new Promise<void>(yes => { resolve = yes })
  const submissions: MissionInput[] = []
  await render(<MissionForm onCreate={mission => { submissions.push(mission); return pending }} t={t} />)
  await fillMissionAndFirstContract()
  await submit()
  assert.equal(submissions.length, 1)
  const button = document.querySelector<HTMLButtonElement>('button[type="submit"]')!
  assert.equal(button.disabled, true)
  assert.equal(button.textContent, '[submitting]')
  assert.equal(document.querySelector('form')!.getAttribute('aria-busy'), 'true')
  await act(async () => { resolve() })
  assert.equal(button.disabled, false)
  assert.equal(button.textContent, '[createMission]')
  assert.equal(document.querySelector('form')!.getAttribute('aria-busy'), null)
})

test('VAF-MISSION-FORM: permission-denied submission errors are sanitized and pending state clears', async () => {
  await render(<MissionForm onCreate={() => {
    throw Object.assign(new Error('secret mission resource'), { code: 'label-denied' })
  }} t={t} />)
  await fillMissionAndFirstContract()
  await submit()
  const alert = document.querySelector('[role="alert"]')!
  assert.match(alert.textContent!, /\[permissionDenied\]/)
  assert.doesNotMatch(document.body.textContent!, /secret mission resource/)
  assert.equal(document.activeElement, alert)
  assert.equal(document.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled, false)
})

test('VAF-MISSION-FORM: submits one typed static Contract and no command or planning fields', async () => {
  const submissions: MissionInput[] = []
  await render(<MissionForm onCreate={mission => { submissions.push(mission) }} t={t} />)
  await fillMissionAndFirstContract()
  await submit()
  assert.equal(submissions.length, 1)
  assert.deepEqual(submissions[0], {
    missionId: 'mission-static',
    objective: 'Ship safely',
    successCriteria: 'Tests pass',
    constraints: 'Read only',
    budget: 12.5,
    deadlineAt: new Date('2026-12-09T10:00').getTime(),
    contracts: [{
      id: 'contract-1',
      description: 'Produce evidence',
      budget: 4,
      deadlineAt: new Date('2026-12-09T09:00').getTime(),
    }],
  })
  assert.equal('type' in submissions[0]!, false)
  assert.equal('plan' in submissions[0]!, false)
})

test('VAF-MISSION-FORM: supports adding and removing static Contracts with explicit dependencies', async () => {
  const submissions: MissionInput[] = []
  await render(<MissionForm onCreate={mission => { submissions.push(mission) }} t={t} />)
  await fillMissionAndFirstContract()
  await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="[addContract]"]')!.click() })
  assert.equal(document.querySelectorAll('fieldset').length, 2)
  const second = document.querySelectorAll('fieldset')[1]!
  await setValue(field('[contractId]', second), 'contract-2')
  await setValue(field('[description]', second), 'Verify evidence')
  await setValue(field('[dependsOn]', second), 'contract-1')
  await setValue(field('[contractBudget]', second), '2')
  await setValue(field('[deadline]', second), '2026-12-09T09:30')
  await submit()
  assert.equal(submissions[0]!.contracts.length, 2)
  assert.deepEqual(submissions[0]!.contracts[1]!.dependsOn, ['contract-1'])

  await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="[removeContract] 2"]')!.click() })
  assert.equal(document.querySelectorAll('fieldset').length, 1)
})

test('VAF-MISSION-FORM: duplicate static Contract IDs are rejected before submission', async () => {
  let calls = 0
  await render(<MissionForm onCreate={() => { calls++ }} t={t} />)
  await fillMissionAndFirstContract()
  await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="[addContract]"]')!.click() })
  const second = document.querySelectorAll('fieldset')[1]!
  await setValue(field('[contractId]', second), 'contract-1')
  await setValue(field('[description]', second), 'Duplicate')
  await setValue(field('[contractBudget]', second), '2')
  await setValue(field('[deadline]', second), '2026-12-09T09:30')
  await submit()
  assert.equal(calls, 0)
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /\[duplicateContractId\]/)
})

test('VAF-MISSION-FORM: pending submission is announced and disabled, and a disabled form cannot submit', async () => {
  let resolve!: () => void
  const pending = new Promise<void>(yes => { resolve = yes })
  const submissions: MissionInput[] = []
  await render(<MissionForm submitting onCreate={mission => { submissions.push(mission); return pending }} t={t} />)
  await fillMissionAndFirstContract()
  const button = document.querySelector<HTMLButtonElement>('button[type="submit"]')!
  assert.equal(button.disabled, true)
  assert.equal(button.textContent, '[submitting]')
  assert.equal(document.querySelector('form')!.getAttribute('aria-busy'), 'true')
  await submit()
  assert.equal(submissions.length, 0)

  await render(<MissionForm disabled onCreate={() => {}} t={t} />)
  assert.equal(document.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled, true)
  assert.equal(field('[missionId]').disabled, true)
  resolve()
})
