Status: draft (2026-12-25)

# T2 P0 remediation report

## Scope and baseline

This remediation starts at `3918dfe3b0514eb5b9899d4a367cf4d234a1c50f`, the
`feat/autonomous-mesh` handoff. The historical `t2-report.md` is unchanged.
The review document named by the handoff was not present in that baseline, so
the implementation follows the P0 findings supplied with the task.

The red test commit is `66e7f63395a55e780e9c98f472edcd81226c67f3`.

## Plugin changes

The Mesh adapter now keeps the following checks in the plugin boundary.

- Invite prompts, message text and reference lists use one policy boundary.
- Actor facts must match a trusted current record for `id`, `rootId`, `runId`,
  `generation`, `workspaceId` and `grantEpoch`.
- Read grants are keyed by the complete actor identity and exact source range.
  Ranges are byte offsets, so a different range of the same version is a new
  grant. A successful read is recorded only after the read and current-actor
  checks complete.
- Send rechecks cancellation and current identity after name resolution and
  before native delivery.
- Optional idempotency keys coalesce identical in-flight or completed sends and
  reject different content under the same key with `idempotency-conflict`.
- A Mesh `llm/stream` middleware entry can reject revoked historical material
  before the provider adapter is called. The regression fixture uses this
  plugin hook and the provider request count stays at zero for the blocked
  request.

## Host contracts that remain open

The plugin cannot make these native operations atomic through the current
public host surface.

1. An unread tool response can still create turn, step, request and retry
   history before the plugin refusal is committed.
2. A message can be admitted during cold restoration before the new activation
   publication observes revocation.
3. Native `subagent-settled` delivery can persist a child closing message in a
   parent inbox without a pre-insertion Mesh custody hook. The new fixture
   proves this with a child whose closing message contains the protected body.

These are retained as red tests. No upstream patch or host dependency was added
to this branch, and the Mesh preset remains unsuitable for default production
enablement while they remain red.

## Verification

The focused Mesh command has 24 tests, with 21 passing and 3 host-contract red
tests. The plugin responsibility cases pass, including body and invite
audience checks, exact UTF-8 ranges, cross-message wide-range rejection,
identity binding, cancellation propagation, idempotency and provider pre-call
history blocking.

```text
node --import tsx/esm --test tests/integration/mesh/peers.test.ts tests/integration/mesh/recovery.test.ts
  21 pass, 3 host-contract red

node --import tsx/esm --test tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts
  29 pass

npm run typecheck
  pass

git diff --check
  pass
```

The root `npm ci --ignore-scripts` command hit an existing peer-resolution
conflict between `dsh-opencode-go@0.5.4` and the locked `schemastery` version.
Validation used `--legacy-peer-deps`, then reused the already-installed main
worktree dependency tree inside the ignored worktree `node_modules` directory.
No lockfile or tracked dependency declaration changed.

## Post-commit verification of `9485e23a65f3c7e2131d267566cd968d4fdaa679`

With Node 24.19.0 and the isolated DSH 0.4.0-alpha.1 fixture, all six
focused runs collected 24 tests with zero skips. The first run passed 22
and failed 2. Each of the next five passed 21 and failed 3.

- The unread-send atomicity check failed in all six runs. The first trace
  showed two model requests, extra history and zero deliveries from B.
- The cold restoration check failed in all six runs. The first trace
  showed the inbox accepted a B-to-A message.
- Five runs observed the protected body in a native `subagent-settled`
  message. The other run passed the absence check. The
  `settlement-body` scenario does not revoke the grant or require evidence
  of a settlement arriving before the check. The observed transfer is
  reproducible, but its ordering relative to revocation remains unverified.

The legacy fixed-context and information-boundary tests passed 29/29.
Type checking, the production build and `git diff --check 3918dfe..9485e23`
passed. The Node stage of `npm test` passed 1,371 of 1,382 tests, with
8 failures and 3 skips. The failures comprised 3 T1 admission cases,
the 2 consistent T2 failures above and 3 claims-audit cases where the
LF-only JSON matcher read a CRLF checkout. The client stage ran separately
and passed 121/121.

The history case registers `llm/stream` in the fixture and exercises
`MeshRuntime.assertModelRequest` before provider dispatch. Production
registration and real Profile behavior remain unverified. The same-key
test covers sequential retries and a content conflict in one runtime.
It leaves concurrent retries and deduplication across restarts unverified.
This check reused installed dependencies and did not run clean installation,
tarball packaging or Sidebar verification.
