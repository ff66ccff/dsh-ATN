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
