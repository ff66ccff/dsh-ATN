# Mesh protocol conformance · draft

Run a deterministic, Team-enabled protocol profile against your own adapter.
The runner uses Node built-ins and synthetic data. It has no dependency on the
plugin runtime, a model provider or the DSH test fixtures.

## Run

Use Node 24.9 or newer. From the project or unpacked package root, run

```sh
node conformance/mesh/cli.mjs --list
node conformance/mesh/cli.mjs conformance/mesh/reference-adapter.mjs
node conformance/mesh/cli.mjs conformance/mesh/bad-adapter.mjs
node conformance/mesh/cli.mjs ./my-adapter.mjs
```

The reference is an in-memory example. The deliberately permissive adapter
should fail every contract. Exit codes are 0 for success or listing, 1 for a
failed contract and 2 for invocation, loading or factory errors. The CLI
executes the supplied module as trusted local code. Use an isolated test
environment and keep diagnostics free of private data. Stdout carries JSON.

For an installed package, use the ESM entry directly.

```js
import { runMeshConformance } from 'dsh-atn/conformance/mesh'
import createAdapter from './my-adapter.mjs'

const report = await runMeshConformance(await createAdapter())
console.log(report.failures)
process.exitCode = report.failed ? 1 : 0
```

## Implement an adapter

Follow [the types](index.d.mts) and [the example](reference-adapter.mjs).
Default-export a factory returning an object with `open(seed)`. Each call creates
a fresh world. Several worlds can coexist within the read comparison. Bind the
seed’s aliases to real identities, material versions, readers, token limit and
deterministic schedule. Ports may return values or promises. Return plain
structured-cloneable data and await completion of externally observable effects.

| World port | Required observation or action |
| --- | --- |
| `command(tool, args, origin)` | Submit only `args` as model input. Bind `origin` out of band to an authenticated caller, including deliberate stale and foreign bindings. Return `{ok:true, ...result}` or `{ok:false, code}`. |
| `host(action, input)` | Apply the trusted control below. Return `{ok:true}` on success, with a ticket for reservations. Return a refusal on denied admission. Throw for infrastructure failures. |
| `snapshot()` | Capture cumulative effects from the actual activation, inbox, material delivery, adoption and board surfaces. Include counters, budget, ID allocations, receipts, events and other business state. Include physical send attempts even if delivery is deduplicated. |
| `observe(sessionId, workspaceId?)` | Return the complete ordered visible trace for that caller and workspace, defaulting to the seeded workspace. Include payloads, metadata, errors, retries, missing responses and virtual timing. Keep private monitoring and test controls outside this trace. |
| `close()` | Release the world's resources. The runner attempts cleanup in reverse order even on a failed assertion. A cleanup failure fails the contract and appears separately in `failures`. |

Compare snapshots across refusal and replay without volatile timestamps or
test instrumentation. Preserve extra observable fields in replies and traces.
Map native errors to this profile's codes while retaining the original visible
response in the trace. A refusal exposes only `ok` and `code`. Extra fields
such as a message ID on a denial must fail the check. Never derive actual
effects from a success reply. Bound adapter I/O in the adapter. Both concurrent
calls settle before cleanup, so a call that hangs can block the run.

| Host action | Input and required behavior |
| --- | --- |
| `recover` | `{generation}` rotates the live activation, retaining the run's cumulative observations, durable evidence, cancellation and unsettled reservations. |
| `custody` | `{mode}` selects an absent policy (`missing`) or an exception (`throw`). |
| `cancelRun` | Stop new work for the entire run, including after recovery. |
| `loseNextReceipt` | Deliver once, then drop confirmation and make durable acceptance evidence unavailable on recovery. |
| `reserve` | `{sessionId, requestId, upper}` reserves a token upper bound against the same root for both siblings. |
| `settle` | `{ticket, outcome:'unknown'}` keeps the bound held. `{ticket, outcome:'confirmed', actual}` charges once and returns the difference. |

## What a pass covers

- `read.*` compares the same caller's directory, denied probes, successful read
  and trace across changed and absent private material. Changing the authorized
  fragment must change the trace. UTF-8 byte ranges are half-open. An absent
  version, split character, out-of-bounds read or gap in ownership cannot pass.
- `commands.*` and `contact.*` reach look and open through `query`, invite
  and send through `contact`, and task creation, claim and release through
  `record`. Stale revisions are denied for both claim and release. Mixed branches use `invalid-arguments` in this profile.
  An unknown address cannot create a member.
- `keys.*` checks workspace/root/run/session/request/batch identity, independent
  sends, concurrent retries, changed content, property order, and replay of
  sends, invites and task creation after the attempt, call ID and generation change.
- `evidence.*` and `custody.*` separate receipt, delivery of material and
  adoption. A recipient must open the material before forwarding. None of
  these actions establishes adoption. Unowned references and unavailable
  custody must leave the snapshot unchanged. For an excluded recipient the
  draft leaves the code open. The probe accepts either `unavailable` or
  `evidence-not-owned`.
- `binding.*` checks cancellation, stale activations, workspace isolation, grant
  epoch, root and run, including attempts to use a cached receipt. Foreign
  responses and traces must agree when the home workspace's material changes.
- `receipt.*` requires a lost confirmation to remain unknown across recovery,
  lookup and replay, with one physical dispatch and the original inbox entry.
  Two fresh worlds exercise retry both with and without a preceding lookup.
- `budget.*` races two reservations of seven under a shared limit of ten,
  then checks unknown usage, recovery, exact settlement and duplicate reporting.

The result depends on faithful adapter observations. A passing reference run
checks the probes against a finite model. Live DSH admission, whole-turn
atomicity, durable restart, real-time side channels, model comprehension,
actual provider charges and production readiness require separate evidence.
