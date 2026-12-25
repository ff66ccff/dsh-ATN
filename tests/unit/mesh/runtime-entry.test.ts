import assert from 'node:assert/strict'
import test from 'node:test'
import * as entry from '../../../src/index.ts'

test('mesh public entry exposes the ledger required by host adapters', () => {
  const exported = entry as unknown as { readonly ResourceLedger?: unknown }
  assert.equal(typeof exported.ResourceLedger, 'function')
})
