# DSH 0.4.0-alpha.2 core compatibility

## First run at b80054e

Node v24.19.0 and npm 11.17.0 installed 175 packages with
`npm install --ignore-scripts --legacy-peer-deps --no-audit --no-fund`.
The manifest and lockfile stayed clean. `npm run typecheck` exited 1 at
`tsc -p tsconfig.json --noEmit` before the client pass. All 14 diagnostics follow.

```text
experiments/native-team-runtime.ts(32,20): error TS2339: Property 'prepareContinuable' does not exist on type 'SubagentProvider'.
experiments/native-team-runtime.ts(33,30): error TS2339: Property 'prepareContinuable' does not exist on type 'SubagentProvider'.
experiments/native-team-runtime.ts(36,13): error TS2353: Object literal may only specify known properties, and 'prepareContinuable' does not exist in type 'SubagentProvider'.
experiments/native-team-runtime.ts(36,32): error TS7006: Parameter 'request' implicitly has an 'any' type.
src/runtime.ts(1171,11): error TS2554: Expected 3 arguments, but got 2.
tests/integration/cce/dsh-adapter.test.ts(134,24): error TS2554: Expected 2 arguments, but got 1.
tests/integration/cce/dsh-adapter.test.ts(402,24): error TS2554: Expected 2 arguments, but got 1.
tests/integration/mesh/custody-plugin.test.ts(277,12): error TS2345: Argument of type '"agent/request-error"' is not assignable to parameter of type 'keyof Events'.
tests/integration/mesh/custody-plugin.test.ts(277,44): error TS7031: Binding element 'failure' implicitly has an 'any' type.
tests/integration/mesh/custody-plugin.test.ts(277,55): error TS7006: Parameter 'next' implicitly has an 'any' type.
tests/integration/mesh/custody-plugin.test.ts(296,12): error TS2345: Argument of type '"agent/request-error"' is not assignable to parameter of type 'keyof Events'.
tests/integration/mesh/custody-plugin.test.ts(296,36): error TS7006: Parameter '_' implicitly has an 'any' type.
tests/integration/mesh/custody-plugin.test.ts(296,39): error TS7006: Parameter 'next' implicitly has an 'any' type.
tests/integration/vaf/dsh-adapter.test.ts(156,50): error TS2339: Property 'viewCheckpoint' does not exist on type 'SessionProjectionRegistry'.
```

The earlier missing peers and SessionAgent.create diagnostic did not recur.
This run targets core APIs only. Sidebar 0.36.0 declares
`>=0.3.0-rc.1 <0.4.0` and remains outside the supported joint matrix.
No change to production Mesh activation or historical results is intended.

## Offline integration imports

`node --import tsx/esm --test tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts tests/integration/cce/dsh-adapter.test.ts tests/integration/vaf/dsh-adapter.test.ts tests/integration/mesh/custody-plugin.test.ts tests/integration/experiment-telemetry.test.ts` failed to load all six files before any test ran. The published dsh-app-boot imports @deepseek-ai/cordis-plugin-group and dsh-session-query imports @deepseek-ai/dsh-session-title. Both raised ERR_MODULE_NOT_FOUND with the legacy peer install. A separate import of dsh-api-session-controller covers the controller-side dependencies.

## Run after installing host imports at dc76989

The six-file command now reached 109 tests. 91 passed and 18 failed (including nested cases). Three independent reproductions in addition to the delegation failures were:

- `TELEMETRY-TEAM-BOUND` failed with `Missing official continuable spawn provider`.
- The Mesh retry test observed no failure callback for `provider unavailable`.
- The VAF host-only projection test threw `viewCheckpoint is not a function`.

Both new execution-host cases in `tests/integration/agent.test.ts` failed with the old two-argument delegation call. The CCE restore calls only failed compilation, so their constructor migration is tracked by the first run.

## Final core checks at e11a714

| Red | Green | Scope |
| --- | --- | --- |
| `3125f71` | `dc76989` | Added the dev peers required by the published boot, query and controller modules. The three module imports succeeded and the upstream manifest tests passed 2/2. |
| `0721530` | `884b261` | Pass the actual child context into delegated policy setup. Restore the selected execution host through the child's working directory. Refuse a remote selection when that service is absent. The host selection tests use an in-memory policy double and the real working-directory service. |
| `d48a94d`, `0721530` | `ab5391f` | Bind the CCE array restore to the kernel sessionData service (constructor-only migration). Check VAF cached rows through the persisted state decoder and projection registry. Exercise retry and denied failure handling through agent/request-finish. |
| `bfbd820` | `e11a714` | Run official continuable spawn and fork tools. In the native-team experiment only, reserve the child identity synchronously in persisted session data creation before storage. Opening an existing session consumes no birth. Failure from creation onward retains the reservation. The cancellation, concurrent creation, startup failure, settled child and cold resume tests passed. New runs identify the alpha.2 baseline. |
| `d48a94d` | `e11a714` | Both typecheck passes and the production build succeeded. |

`npm run typecheck` succeeded both before and after installing the isolated fixture. `npm run build` succeeded twice. `npm run pack:tarball` produced `dsh-atn-1.0.0-alpha.1.tgz` with 334 files, SHA-1 `0e89387815f3828fef8e9d9507ff772d1aecb54c`. The archive is ignored. `git diff --check b80054e..e11a714` passed.

### Offline test matrix

Use `node --import tsx/esm --test` followed by the paths below. All listed files use the `.test.ts` suffix. The groups overlap. Tests used scratch home and temporary directories under the worktree and scripted providers.

| Runtime and files | Observed result |
| --- | --- |
| Root alpha.2, `tests/integration/{fixed-context,information-boundary}` | 29/29 passed. The unchanged context gates remain 7,956 and 5,910 bytes. |
| Root alpha.2, `tests/integration/{agent,preset,cce/dsh-adapter,vaf/dsh-adapter}` | 70/70 passed |
| Root alpha.2, `tests/integration/{experiment-telemetry,equal-budget-runner}` | 20/20 passed |
| Root alpha.2 via `tests/fixtures/kernel.ts`, `tests/integration/mesh/custody-plugin` | 16/16 passed |
| `tests/unit/mesh/{custody,custody-host,custody-stream}` with the pinned alpha.1 integration kernel | 23/23 passed |
| `--test-concurrency=5 "tests/unit/mesh/**/*.test.ts"` with the isolated fixture installed | 430 passed, 0 failed, 1 skipped out of 431. The native Profile probe requires a pinned built DSH_SOURCE. |
| Alpha.1 fixture, `tests/integration/mesh/{admission,peers,stop,recovery,limits}` | 35/41 passed. Three T1 whole-response refusals, T2 send atomicity and revocation during cold restore, and T3 late wake remain red. |
| Alpha.1 fixture, `tests/integration/mesh/team` | 15/18 passed. Append-time mode recheck, disabled task projection/cache visibility and disabled task history replay remain red. |

The first Mesh unit pass had 423 passes, 7 failures and 1 skip. The seven failures were version checks in the independent host fixture resolving the root alpha.2 installation. Running `npm ci --ignore-scripts --no-audit --no-fund --prefix tests/integration/mesh` restored its locked alpha.1 dependency tree. No fixture pin or acceptance expectation was relaxed. The alpha.1 host outcomes do not establish alpha.2 host acceptance.

### Limits and handoff

The system Node is v24.19.0. The npm CLI on PATH reported 0.3.0-rc.3 and the Desktop launcher reported 0.4.0-alpha.1. Published CLI 0.4.0-alpha.2 declares Node `^24.22.3 || >=26.13.1`. Automatic approval rejected the temporary CLI and Node installation command with “blocked by policy”. The target CLI was absent from the local npm cache. The alpha.2 Profile smoke is blocked and no Profile was started. No daily Profile was modified, no real model was called and no production Mesh activation is claimed.

The review was performed in this worker in two passes covering scope and state handling. The change leaves Sidebar files, historical reports and experimental archives untouched. Sidebar 0.36.0 remains blocked for joint support by its declared engine range. The first follow-up is to run the packed core in an isolated offline Profile with a provisioned alpha.2 CLI and supported Node, separately from Sidebar.
