import assert from 'node:assert/strict'
import test from 'node:test'
import * as entry from '../../../src/index.ts'
import { LedgerError, operationKey, ResourceLedger } from '../../../src/mesh/ledger/index.ts'

test('mesh public entry exposes the ledger required by host adapters', () => {
  assert.equal(entry.ResourceLedger, ResourceLedger)
  assert.equal(entry.LedgerError, LedgerError)
  assert.equal(entry.operationKey, operationKey)
})

function barrier() {
  let resolve!: () => void
  const promise = new Promise<void>(release => { resolve = release })
  return { promise, resolve }
}

function runtime(messageId = 'accepted', bindLedger = true) {
  const ledger = new entry.ResourceLedger({
    limits: { tokens: 0, requests: 3, derivations: 1, childSlots: 1, externalCost: 0 },
  })
  const actor = (id: string) => ({ id, rootId: 'root', runId: 'run', generation: '1', workspaceId: 'w', grantEpoch: 1 })
  const activation = barrier()
  const child = barrier()
  const refusal = new Error('not admitted')
  let sends = 0
  let allowed = true
  const mesh = new entry.MeshRuntime<string>({
    async resolveName() { return 'peer' },
    async sendMessage() { sends++; return messageId },
    async startActivation() {
      activation.resolve()
      return { name: 'peer', result: child.promise }
    },
  }, {
    resources: {
      root: 'root', runId: 'run', stopSignal: new AbortController().signal,
      // Exercise a legacy JavaScript host that supplies only invitation limits.
      ...(bindLedger ? { ledger } : { maxStarts: 1, maxActiveChildren: 1, ledger: undefined! }),
      rootOf: () => 'root', capacityOf: () => ({ running: 0, limit: 1 }),
      isStartRefusal: error => error === refusal, async drain() {},
    },
    actorOf: actor, currentActor: actor, actorById: actor, currentActorById: actor,
    isCurrent: () => true, canRead: () => true, canShare: () => true, canInvite: () => true,
    canShareText: () => allowed, read: () => undefined,
  })
  const send = (id: string) => mesh.send('root', 'peer', 'hello', undefined, new AbortController().signal, id, 'message')
  return { mesh, ledger, activation, child, refusal, send, sends: () => sends, revoke() { allowed = false } }
}

test('invitation limits alone cannot authorize a runtime without a shared request ledger', () => {
  assert.throws(() => runtime('accepted', false), /unavailable/)
})

test('ledger replay rechecks the recipient audience without repeating delivery', async () => {
  const k = runtime()
  assert.equal((await k.send('first')).messageId, 'accepted')
  k.revoke()
  await assert.rejects(k.send('first'), /evidence-not-owned/)
  assert.equal(k.sends(), 1)
  assert.equal(k.ledger.snapshot().spent.requests, 1)
})

test('ledger retains an admitted child even if a later abort looks like a native refusal', async () => {
  const k = runtime()
  const controller = new AbortController()
  const invite = k.mesh.invite('root', [], 1, controller.signal, 'start')
  await k.activation.promise
  controller.abort(k.refusal)
  await assert.rejects(invite, k.refusal)
  assert.equal(k.ledger.snapshot().spent.derivations, 1)
  assert.equal(k.ledger.snapshot().held.childSlots, 1)
  k.child.resolve()
  await k.child.promise
  assert.equal(k.ledger.snapshot().held.childSlots, 0)
})

test('an empty host receipt remains unknown on a second request with the same message key', async () => {
  const k = runtime('')
  await assert.rejects(k.send('first'), /unavailable/)
  await assert.rejects(k.send('second'), /unavailable/)
  assert.equal(k.sends(), 1)
  assert.equal(k.ledger.snapshot().spent.requests, 1)
})
