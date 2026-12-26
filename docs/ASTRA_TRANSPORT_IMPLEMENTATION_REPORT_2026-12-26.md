# Astra provider transport implementation report

Status: draft (2026-12-26)

## Scope

This change adds `experiments/astra-transport.ts`. `AstraTransport` runs Codex JSONL calls with the fixed route `ccs-pirte-copy/gpt-6.3-astra` and `reasoning=max` by default. It provides a fake-runner injection point for offline tests, an eight-request default concurrency cap, per-request timeout and abort handling, redacted output and diagnostics, provider usage projection, structured result serialization, and an explicit unknown-cost result when no price is available.

The exact programmatic entry points are `AstraTransport.run()` for one request, `AstraTransport.runBatch()` for an ordered batch, `buildCodexArgs()` for the CLI argument vector, `createCodexRunner()` for the child-process runner, and `serializeAstraJsonl()` for one JSONL result record.

## Real smoke evidence

The local Codex configuration selected the custom provider with a loopback endpoint at `127.0.0.1:15720`. A metadata-only `GET /v1/models` returned HTTP 200 in 92 ms. The returned catalog contained the custom model entry and no price fields.

Two concurrent calls were issued with this command shape. Credential values were read by the local Codex configuration and were never printed.

```text
codex.exe exec --json --ephemeral --no-subagents --skip-git-repo-check --sandbox read-only --color never --cd E:\dsh-ATN-astra-transport --model ccs-pirte-copy/gpt-6.3-astra --config model_reasoning_effort=max "Reply with exactly READY-A and no other text."
```

Both calls exited with code 0 and emitted five valid JSONL events. Their observed latencies were 7,042 ms and 7,841 ms. The processes started within 44 ms and overlapped for about 6,998 ms. Each `turn.completed` event exposed these provider usage fields.

| Field | Value per call |
| --- | ---: |
| `input_tokens` | 15,143 |
| `cached_input_tokens` | 3,712 |
| `cache_write_input_tokens` | 0 |
| `output_tokens` | 6 |
| `reasoning_output_tokens` | 0 |

The real JSONL events did not include a price or a model identity field. The adapter preserves the requested route and reports cost as `unknown` with the reason `No provider-reported cost or matching price entry`.

## Verification and limits

The offline transport suite passes 4/4 tests. It covers ordered eight-wide scheduling, usage extraction, JSONL serialization, secret redaction, timeout, malformed JSONL, and stable failure shapes. A targeted TypeScript check for the new module and test passes.

`npm ci --ignore-scripts` could not complete because the repository lockfile currently conflicts with the `dsh-opencode-go` peer declaration for `@deepseek-ai/schemastery`. Validation used a junction to the existing local `node_modules`. The full repository typecheck still reports six pre-existing mesh integration errors for `Agent.wake` and `SessionProjectionRegistry.getProjections`. Those errors are outside this transport change. No real error response was generated because both authorized model probes succeeded. Error formats are covered by the offline fake runner tests.
