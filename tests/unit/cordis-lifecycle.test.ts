import assert from 'node:assert/strict'
import test from 'node:test'
import { fiberIsDisposed, fiberIsLive } from '../../src/cordis-lifecycle.ts'

test('RC Cordis permits effects only on a live, owned fiber', () => {
  for (const state of [0, 1, 2, 3, 4, 5] as const) {
    assert.equal(fiberIsLive({ uid: 0, state }), state === 1 || state === 2)
    assert.equal(fiberIsLive({ uid: null, state }), false)
  }
  assert.equal(fiberIsDisposed({ uid: 0 }), false)
  assert.equal(fiberIsDisposed({ uid: null }), true)
})

test('alpha lifecycle flags take precedence, including during disposal', () => {
  const fiber = { state: 2 as const, uid: null, isLive: true, isDisposed: true }
  assert.equal(fiberIsLive(fiber), true)
  assert.equal(fiberIsDisposed(fiber), true)
  assert.equal(fiberIsLive({ state: 2, uid: 1, isLive: false }), false)
})
