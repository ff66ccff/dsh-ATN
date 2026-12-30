# Latest upstream compatibility audit

Status: red (2026-12-26)

## Fixed upstream evidence

| Component | Default branch | Commit | Commit time | Source version | Tag | Published evidence |
|---|---|---|---|---|---|---|
| DeepSeek Harness | `master` | `22f5e5ba5fe4990824a6d5101e75d752763d9ac0` | `2026-12-26T04:53:28Z` | root `0.4.0-alpha.2` | `dsh-v0.4.0-alpha.2` | npm `alpha` is `0.4.0-alpha.2`, npm `latest` is `0.1.0-rc.6` |
| DSH Better Sidebar | `main` | `3116c5f34f2a6d439efc7deca474c8474c7b0f9a` | `2026-12-22T18:09:37+08:00` | `0.36.0` | `v0.36.0` | npm `latest` is `0.36.0` |

The source checkouts live below `upstream/` and are ignored by Git. Their remotes are `origin-dsh` and `origin-sidebar`.

## Runtime and installable evidence

- The published DSH alpha package line is `0.4.0-alpha.2`. The public `latest` dist-tag remains `0.1.0-rc.6`.
- The local DSH CLI resolves to `@deepseek-ai/dsh@0.3.0-rc.3`. `dsh --version` returned `0.3.0-rc.3`.
- The local shell is Node `v24.19.0`. The installed DSH CLI declares `^24.22.3 || >=26.13.1`. The Desktop runtime evidence already recorded in `experiments/results/desktop-flash-runtime-validation-20261226.json` uses the installed Desktop profile path and reports the real started bundle list. This worker does not call a model or alter that profile.
- The current plugin manifest still pins DSH development packages at `0.2.3-alpha.4` and Better Sidebar at `0.34.0-alpha.3`.
- The current worktree has no `node_modules`. The baseline `npm run typecheck` therefore stopped at the missing `tsc` executable. This is an environment failure and is retained separately from compatibility failures.

## Joint compatibility boundary

Better Sidebar `0.36.0` declares `engines.dsh` as `>=0.3.0-rc.1 <0.4.0`. DSH source `master` and the published alpha package are `0.4.0-alpha.2`. The latest DSH source and latest Sidebar source therefore cannot be claimed as a supported joint installation from their own manifests.

The adaptation will keep two explicit matrices.

1. DSH source HEAD `0.4.0-alpha.2` with a Sidebar host-blocked result.
2. The latest DSH release line accepted by Sidebar `0.36.0`, starting with the installed `0.3.0-rc.3`, for real plugin type, build, contract, and offline Profile checks.

Production autonomous Mesh remains disabled. No real model request, paid alias, account change, or credential inspection is part of this work.

## Current failure points

- The manifest is stale against both fixed upstream versions.
- The source tree imports the old DSH package surface across agent, LLM, session, tools, Typert, Cordis, and client packages. API drift must be measured after installing the selected package matrix.
- The Sidebar contract and registry checks intentionally reject `0.36.0` because the allowlist still contains only `0.34.0-alpha.3`.
- DSH `0.4.0-alpha.2` packages were installed with `npm install --ignore-scripts --legacy-peer-deps --no-audit --no-fund`.
- The compatibility manifest test passed after the manifest pin update.
- `npm run typecheck` is red on the new package surface. The observed failures are `SubagentProvider.prepareContinuable` removal, `appendDelegatedPolicyOverrides` gaining a context argument, removal of the `agent/request-error` event, removal of `SessionProjectionRegistry.viewCheckpoint`, a changed `SessionAgent.create` callback contract, and missing explicit peers for `dsh-session-data`, `dsh-session-search`, and `dsh-workspace`.

## Planned red to green slices

1. Record the upstream pins and fail a manifest compatibility test.
2. Install and typecheck the latest compatible DSH `0.3.x` plus Sidebar `0.36.0`, then fix only observed API and manifest breaks.
3. Run the same checks against the DSH `0.4.0-alpha.2` source package surface and retain any Sidebar engine blocker.
4. Update Sidebar contract and registry checks only when the real `0.36.0` source passes. Keep the old `0.34.0-alpha.3` historical fact in existing reports.
5. Run the Profile smoke with a scratch or offline fake HOME. Record `startedBundles`, version, and exit code without loading a real model.

## Evidence rules

This audit does not claim production activation, real-model success, T1 to T5 acceptance, or autonomous Mesh readiness. Historical reports and experiment archives remain unchanged.

