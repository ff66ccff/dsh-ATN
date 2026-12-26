import assert from 'node:assert/strict'
import test from 'node:test'
import * as entry from '../../../src/index.ts'
import { LedgerError, operationKey, ResourceLedger } from '../../../src/mesh/ledger/index.ts'

test('mesh public entry exposes the ledger required by host adapters', () => {
  assert.equal(entry.ResourceLedger, ResourceLedger)
  assert.equal(entry.LedgerError, LedgerError)
  assert.equal(entry.operationKey, operationKey)
})
