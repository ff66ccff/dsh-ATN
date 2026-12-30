Status: draft (2026-12-30)

# SOTA Mesh v2 collaboration kernel

The ESM entry point is `src/mesh/kernel/index.ts`. One trusted host owns a
`SotaMeshKernel` per run. The host supplies the clock, authenticated scope,
grant checks, evidence ownership, model policy and independent verifier.
Direct service methods are host APIs. Expose only authorized projections and
actions to clients. Production activation, TeamService wiring and provider
dispatch remain host responsibilities.

## Decisions and state

- **Routing** — `routeTask(estimate, preference)` counts independent ready
  writes, reserves verifier capacity, and caps workers at four. Unknown costs,
  serial work or insufficient capacity select solo. Auto requires at least 20%
  projected time savings after overhead. The mesh preference retains hard
  bounds. `feedback` ranks visible active peers within the existing topology
  limit of `min(ceiling, 8, ceil(log2(max(1, N))) + 1)`.
- **Tasks** — `TaskDag` derives reverse edges and readiness from `blockedBy`.
  Claim, start, heartbeat, submit and verify compare the expected revision.
  The default claim TTL is 60 seconds. Submission freezes versioned evidence.
  An independent verifier rechecks ownership before accepting. Rejection keeps
  successors blocked. `TeamTaskBridgePort.read` and `compareAndSwap` bind a
  native snapshot to a graph revision. Call `reconcile()` on a stale write.
  Without a bridge the projection is in memory.
- **Board and wakeups** — `SharedBoard` intersects the original thread
  audience with current topic grants on every read and replay. Claims need
  owned `{ id, version, start?, end? }` references. Inline source, artifact
  and receipt tags use `[source:id@version]` syntax. The host defines what
  constitutes a claim outside these formats. Invalid evidence throws
  `evidence-not-owned` before mutation. A post admits at most four citations
  and 4 KiB of text. Subscriptions, mentions and explicit `watchTask`
  notifications coalesce by eligible recipient in `processWakes()`.
- **Roster and monitoring** — `Roster.runnable()` excludes sleeping workers.
  At a committed boundary, `switchModel` or `reroute` keeps the conversation and
  task, advances the route epoch and records a reason. The host supplies
  alternatives in preference order. Feed committed events and deadlines to
  `inspect` or `MeshMonitor.observe`. Closed wait cycles, orphans, missed
  progress, overdue receipts, retry storms and ledger pressure yield
  cooldown-limited interventions. The monitor starts no timers or model calls.

## Write and delivery boundaries

`WorkspaceLeases.createWorkspace` supports inherited directories, detached
linked trees and named branches. Acquire all write patterns together and call
`authorizeWrite` on every target, including both ends of a rename. Glob locks
conservatively reserve literal prefixes. Managers in one process share locks
by Git common directory. The host must mediate filesystem effects, drain old
writers and coordinate independent processes. A pre-tool check alone cannot
isolate shell commands or eliminate filesystem races.

Commit a candidate in its linked tree, then call `inspectDiff` and
`detectMergeConflicts`. `mergeReviewed` compares the approved base, head,
target, merge tree, paths and lease fence, then advances only
`refs/mesh/<run>/integration` with Git compare-and-swap. `abortMerge` revokes
the lease. `disposeWorkspace` preserves dirty or unmerged candidates. Review
branches remain available after successful worktree removal.

`ReceiptDispatch.connect` takes a dedicated single-writer `ReceiptWal`,
`ResourceLedger`, run scope and delivery callback. `assign` and `handoff`
send task or board pointers. The operation key includes the actor and
`operationId`. The fingerprint binds the payload and assignment revision.
Reserve one external request before WAL admission. A pre-delivery refusal
releases the hold and closes the operation. Actual delivery attempts consume
the reservation. Only the recipient can `mark` a delivery read and then
acknowledged. Reopen the WAL and restore the ledger on restart. Interrupted
claims remain unknown until trusted `reconcile` evidence arrives. Never
automatically retry an ambiguous delivery. The WAL records receipts. The host
persists task, board, roster and ledger state and coordinates their recovery.

## Mission Control and tool budget

`getMissionControlSnapshot(viewerScope)` filters roster, peers, task edges,
posts, workspaces and budget. `executeControlAction(actorScope, action)`
checks the `sota-mesh-v2` preset and fresh host authorization for every
pause, resume, wake, retire, switchModel, approveMerge, abortMerge, postBoard,
stopAll or overrideRoute. The host must bind the scope to the live caller.

`toolSurface(mode, team, write)` projects the ordered definitions. Solo adds
no tools or guidance. The regression gate counts serialized UTF-8 bytes with
array punctuation and standing guidance using `meterContext`.

| Mesh projection | Tools | Schema | Guidance | Total |
| --- | ---: | ---: | ---: | ---: |
| Team off | 4 | 1,270 | 127 | 1,397 |
| Team read | 5 | 1,709 | 127 | 1,836 |
| Team write | 6 | 2,036 | 127 | 2,163 |

The kernel projection is capped at 4,352 bytes. Provider-specific envelopes,
history, dynamic outputs and model usage require separate measurements.
The legacy 7,956-byte gate remains unchanged.

## Local verification

```sh
npm run typecheck
npm run build
node --import tsx/esm --test "tests/unit/mesh/kernel/**/*.test.ts" "tests/integration/mesh/kernel/**/*.test.ts" tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts
```

The 32 kernel and 29 legacy cases passed locally. Integration fixtures use
temporary Git repositories and real WAL files. For the separate legacy host
custody suite install its pinned dependencies with
`npm ci --ignore-scripts --prefix tests/integration/mesh`. No real-provider
benchmark, production host conformance or competitive performance claim is
part of this verification.
