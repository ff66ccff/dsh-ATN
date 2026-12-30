/** Stable structural classification for VAF authorization denials. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isVafEndpointPermissionDenied, isVafPermissionDenied, vafPermissionDeniedCodes } from '../../../src/client/vaf/permission.ts'

test('VAF-PERMISSION: recognizes every declared denial code structurally', () => {
  for (const code of vafPermissionDeniedCodes) {
    assert.equal(isVafPermissionDenied(code), true, code)
    assert.equal(isVafPermissionDenied({ code }), true, code)
  }
})

test('VAF-PERMISSION: recognizes carrier authorization failures and HTTP denial statuses', () => {
  assert.equal(isVafPermissionDenied({ code: 'remote-access/denied', details: { action: 'vaf/snapshot' } }), true)
  assert.equal(isVafPermissionDenied({ status: 401 }), true)
  assert.equal(isVafPermissionDenied({ status: 403 }), true)
  assert.equal(isVafPermissionDenied({ statusCode: 401 }), true)
  assert.equal(isVafPermissionDenied({ statusCode: 403 }), true)
})

test('VAF-PERMISSION: does not infer authorization from messages or unrelated failures', () => {
  const falseValues: unknown[] = [
    undefined,
    null,
    401,
    'permission denied',
    new Error('capability-missing'),
    { code: 'invalid-request' },
    { code: 'invalid-transition' },
    { code: 'budget-hard-stop' },
    { code: 'committed-unknown' },
    { code: 'gateway/internal' },
    { status: 500 },
    { statusCode: 404 },
  ]
  for (const value of falseValues) assert.equal(isVafPermissionDenied(value), false)
})

test('VAF-PERMISSION: masked unknown-resource is denial only in a VAF Remote endpoint context', () => {
  const denial = { code: 'unknown-resource', message: 'Resource is not available' }
  assert.equal(isVafPermissionDenied(denial), false)
  for (const endpoint of ['vaf/snapshot', 'vaf/events', 'vaf/workflows', 'vaf/pause', 'vaf/cancel', 'vaf/create-mission', 'vaf/retry', 'vaf/approve']) {
    assert.equal(isVafEndpointPermissionDenied(denial, endpoint), true, endpoint)
  }
  assert.equal(isVafEndpointPermissionDenied(denial, 'session/read'), false)
  assert.equal(isVafEndpointPermissionDenied({ code: 'invalid-request' }, 'vaf/snapshot'), false)
})
