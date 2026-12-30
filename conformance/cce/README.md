# CCE conformance (Phase 1)

This directory ships in the `dsh-atn` npm tarball. It needs only Node 24; it imports no
repository internals, test fixtures, model provider or test runner.

```sh
node node_modules/dsh-atn/conformance/cce/cli.mjs --list
node node_modules/dsh-atn/conformance/cce/cli.mjs ./cce-adapter.mjs
```

## Adapter contract

`cce-adapter.mjs` default-exports an async factory returning:

```js
export default async function () {
  return {
    ids: { principalId, missionId, contractId, commandId, artifactHash },
    errorCode(error) { return error?.code },
    // Restore is required by the two restore contracts.
    restore(events) {
      const journal = new InMemoryJournal(events)
      return { journal, runtime: new CceRuntime(journal, new InMemoryEvidenceStore(), { now: () => 100 }) }
    },
    async open() {
      const journal = new InMemoryJournal()
      const runtime = new CceRuntime(journal, new InMemoryEvidenceStore(), { now: () => 100 })
      return { journal, runtime, close() {} }
    },
  }
}
```

Supply your own Journal / Runtime / Evidence implementations to test a real host
deployment; the contracts only use the public API listed below.

| Contract | What it proves |
|---|---|
| `journal.hash-chain` | sequential ids, sha-256 hashes, previous-hash links |
| `journal.replay-determinism` | `replay(events)` equals the live snapshot |
| `journal.idempotency` | retries reuse the first event; conflicts append nothing |
| `journal.restore-fail-closed` | a broken or reordered log is refused, not adopted |
| `journal.restore-continues` | after restore, ids and the hash chain continue |
| `events.cursor` | cursor tails match the full log; invalid cursors are refused |
| `policy.capability` | missing capabilities are refused atomically |
| `policy.revocation` | revoked capabilities stop authorizing, atomically |
| `market.dependency` | unmet dependencies cannot be claimed and take no lease |
| `market.lease` | submissions after expiry are refused |
| `budget.conservative` | over-reservation is refused; unknown keeps its amount occupied |
| `mission.derivation` | open -> executing -> verifying -> settled by projection |
| `refusal.atomicity` | every refusal leaves events and snapshot byte-identical |

Any refusal must use the stable `CceError.code` vocabulary from `dsh-atn/cce`.
