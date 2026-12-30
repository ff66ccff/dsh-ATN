/** T-9 causal trace contract: safe event rendering and explicit read states. */
import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  artifactHash,
  commandId,
  contractId,
  eventId,
  missionId,
  principalId,
  type VafCommand,
  type VafEvent,
} from '../../../src/vaf/protocol.ts'
import { TraceList } from '../../../src/client/vaf/TraceList.tsx'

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

function event(number: number): VafEvent {
  const payload: VafCommand = {
    type: 'contract.fail',
    id: commandId('command-' + number),
    at: 1_000 + number,
    missionId: missionId('mission-1'),
    contractId: contractId('contract-1'),
    reason: number === 1 ? '<img src=x onerror=alert(1)> recorded failure' : 'Later failure',
  }
  return {
    id: eventId('event-' + number),
    commandId: payload.id,
    type: payload.type,
    at: payload.at,
    actor: principalId('worker'),
    actorEpoch: 1,
    payload,
    previousHash: number === 1 ? null : artifactHash('a'.repeat(64)),
    hash: artifactHash(String(number).repeat(64)),
  }
}

test('VAF-TRACE: renders newest-first causal facts and payloads as safe text', async () => {
  await render(<TraceList events={[event(1), event(2)]} t={t} />)
  const section = document.querySelector('section[aria-label="[trace]"]')!
  const rows = [...section.querySelectorAll('ol > li')]
  assert.equal(rows.length, 2)
  assert.match(rows[0]!.textContent!, /event-2/)
  assert.match(rows[1]!.textContent!, /event-1/)
  assert.match(section.textContent!, /worker/)
  assert.match(section.textContent!, /\[actorEpoch\]\s*1/)
  assert.match(section.textContent!, /command-1/)
  assert.match(section.textContent!, /contract.fail/)
  assert.match(section.textContent!, /<img src=x onerror=alert\(1\)> recorded failure/)
  assert.equal(section.querySelector('img'), null)
  assert.equal(section.querySelectorAll('time').length, 2)
  assert.equal(section.querySelector('time')!.getAttribute('datetime'), new Date(1_002).toISOString())
})

test('VAF-TRACE: loading, empty, stale, generic error/retry and partial states retain the right evidence', async () => {
  await render(<TraceList events={[]} loading t={t} />)
  assert.match(document.querySelector('[role="status"]')!.textContent!, /\[loading\]/)

  await render(<TraceList events={[]} t={t} />)
  assert.match(document.querySelector('[role="status"]')!.textContent!, /\[noEvents\]/)

  await render(<TraceList events={[]} stale t={t} />)
  assert.doesNotMatch(document.body.textContent!, /\[noEvents\]/)
  await render(<TraceList events={[]} partial t={t} />)
  assert.doesNotMatch(document.body.textContent!, /\[noEvents\]/)

  await render(<TraceList events={[event(1)]} stale t={t} />)
  assert.match(document.querySelector('[data-vaf-banner="stale"]')!.textContent!, /\[stale\]/)
  assert.match(document.body.textContent!, /event-1/)

  await render(<TraceList events={[event(1)]} partial t={t} />)
  assert.match(document.querySelector('[data-vaf-banner="partial"]')!.textContent!, /\[partial\]/)
  assert.match(document.body.textContent!, /event-1/)

  await render(<TraceList events={[event(1)]} error="Trace read failed" t={t} />)
  const error = document.querySelector('[data-vaf-banner="error"]')!
  assert.equal(error.getAttribute('role'), 'alert')
  assert.match(error.textContent!, /Trace read failed/)
  assert.match(document.body.textContent!, /event-1/)

  let retries = 0
  await render(<TraceList events={[event(1)]} error="Trace read failed" onRetry={() => { retries++ }} t={t} />)
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-vaf-banner="error"] button')!.click() })
  assert.equal(retries, 1)
})

test('VAF-TRACE: permission denial hides retained event IDs and payloads', async () => {
  await render(<TraceList events={[event(1)]} permissionDenied error={Object.assign(new Error('secret trace'), { code: 'epoch-stale' })} t={t} />)
  const alert = document.querySelector('[role="alert"]')!
  assert.match(alert.textContent!, /\[permissionDenied\]/)
  assert.doesNotMatch(document.body.textContent!, /event-1|secret trace|recorded failure/)
  assert.equal(document.querySelectorAll('ol > li').length, 0)
})
