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
