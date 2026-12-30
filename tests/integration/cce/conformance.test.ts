/** The shipped CCE conformance suite: passes a real host and rejects broken ones. */
import { strict as assert } from 'node:assert'
import test from 'node:test'
import { CCE_CONTRACTS, runCceConformance } from '../../../conformance/cce/index.mjs'
import { NEGATIVE_CASES, assertSuiteDetects, brokenAdapter } from '../../../conformance/cce/negative-fixtures.mjs'
import {
  artifactHash, commandId, contractId, missionId, principalId, type CceError,
} from '../../../src/cce/protocol.ts'
import { InMemoryJournal } from '../../../src/cce/journal.ts'
import { InMemoryEvidenceStore } from '../../../src/cce/evidence.ts'
import { CceRuntime } from '../../../src/cce/runtime.ts'

const base = {
  ids: { principalId, missionId, contractId, commandId, artifactHash },
  errorCode: (error: unknown) => (error as CceError | undefined)?.code,
  async open() {
    const journal = new InMemoryJournal()
    const runtime = new CceRuntime(journal, new InMemoryEvidenceStore(), { now: () => 100 })
    return { journal, runtime }
  },
  restore(events: readonly [] ) {
    const journal = new InMemoryJournal(events as never)
    const runtime = new CceRuntime(journal, new InMemoryEvidenceStore(), { now: () => 100 })
    return { journal, runtime }
  },
}

test('the portable CCE conformance suite passes a correct host', async () => {
  const result = await runCceConformance(base)
  assert.deepEqual(result.failures, [], JSON.stringify(result.failures))
  assert.equal(result.passedContracts, CCE_CONTRACTS.length)
  assert.equal(result.contracts, 13)
})

test('every negative fixture makes the suite fail', async () => {
  for (const contract of NEGATIVE_CASES) {
    const result = await assertSuiteDetects(runCceConformance, base, contract)
    assert.deepEqual(result.failures.map((row: { contract: string }) => row.contract).includes(contract), true,
      contract + ': the broken host must fail its own contract')
  }
})

test('a host that swaps in the shipped adapter still passes, proving portability', async () => {
  const alternate = {
    ids: base.ids,
    errorCode: base.errorCode,
    async open() {
      const journal = new InMemoryJournal()
      const runtime = new CceRuntime(journal, new InMemoryEvidenceStore(), { now: () => 424_242 })
      return { journal, runtime, close() {} }
    },
    restore(events: readonly [] ) {
      const journal = new InMemoryJournal(events as never)
      return { journal, runtime: new CceRuntime(journal, new InMemoryEvidenceStore(), { now: () => 424_242 }) }
    },
  }
  const result = await runCceConformance(alternate)
  assert.deepEqual(result.failures, [], JSON.stringify(result.failures))
})

test('brokenAdapter leaves the base adapter untouched between contracts', async () => {
  const broken = brokenAdapter(base, 'journal.hash-chain')
  const surfaces = await broken.open()
  await surfaces.close?.()
  const clean = await runCceConformance(base)
  assert.equal(clean.failed, 0)
})
