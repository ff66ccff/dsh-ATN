Status: draft (2026-12-25)

# T2 native peer routing report

## Scope

This slice exercises the DSH 0.4.0-alpha.1 native subagent, inbox, spawn,
message and cold-resume services with Team disabled. The fixture does not call
a private scheduling function. The three model-facing controls call the native
services through the minimal Mesh adapter.

The isolated fixture package has a clean dependency tree under
`tests/integration/mesh`. It uses the locked DSH 0.4.0-alpha.1 packages,
`@deepseek-ai/dsh-session-query`, and
`@deepseek-ai/dsh-subagent-spawn-in-process`. The current worktree is
`E:\dsh-ATN-t2` on `feat/mesh-t2`.

## Native baseline

Command

```powershell
node --import tsx/esm --test --test-name-pattern="native control" tests/integration/mesh/peers.test.ts tests/integration/mesh/recovery.test.ts
```

Observed baseline

- R created A and B through native `startActivation`.
- B sent a directed native message to A.
- A created C through native `startActivation`.
- C sent directly to B, and B sent directly to R.
- C reached delegation depth 2 with Team disabled.
- Cold A resumed with the same session id and a different activation id.
- A raw id from another root was rejected by the native service.
- Native delivery records included accepted inbox message ids and automatic
  settlement notices. They did not include read or adoption facts.

The baseline passed 3 tests.

## Red commit

Commit `be9ae244d8c1bc2477b4047b832b5f9392989076`

```text
test(mesh): add native T2 peer routing red fixture [red]
```

The first red command was

```powershell
npm run typecheck
npm ls --all --prefix tests/integration/mesh
node --import tsx/esm --test tests/integration/mesh/peers.test.ts tests/integration/mesh/recovery.test.ts
```

The dependency check and typecheck passed. The behavior test collected 13
tests, passed 3 native-baseline cases, and failed 10 T2 assertions. The
failures were real behavior failures. The fixture resolved the native packages
and executed the native services.

## Minimal adapter result

`src/mesh/runtime.ts` now adds only the plugin-side checks that can be made
before the native call

- a reference must have been opened by the sending agent
- the recipient must be in the allowed audience
- the caller and recipient must remain in the same workspace scope
- the current grant epoch must remain valid
- opened, accepted and invited facts stay separate
- invite, name resolution and message delivery remain DSH native operations

The positive route, unread-reference rejection, unauthorized-recipient
rejection, same-directory workspace isolation, accepted-versus-opened facts,
Team-off behavior, cold resume and ordinary revocation all pass. The focused
green command produced 10 passes.

## Remaining host red cases

The full T2 command still has 3 red tests. Their assertions remain unchanged.

1. An unread B send still creates `turn/start`, `step/start`, model request,
   tool call, tool result, retry step and `turn/end` events. The native guard
   rejects the operation, but it cannot provide the required no-step,
   no-retry, no-persistence atomic refusal.
2. Revocation during cold restoration can still accept B's message to A before
   the second activation is published. The plugin cannot make inbox admission
   and activation publication one host transaction.
3. After a successful read, revocation still leaves the old material in A's
   next model request. The plugin cannot remove already committed history or
   filter it before the host model request.

These failures require host support for pre-step admission, atomic inbox and
activation publication, and grant-epoch filtering of restored model context.
They are not converted to skips and do not enable a production Mesh preset.

## Verification

```text
npm run typecheck                         PASS
npm run build                             PASS
fixed-context + information-boundary     29/29 PASS
T2 focused policy cases                   10/10 PASS
T2 complete slice                         10/13 PASS, 3 host-blocked RED
git diff --check                          PASS
```
