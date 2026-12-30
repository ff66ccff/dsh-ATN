# Offline runtime verification

## Published alpha.2 Profile and local package

At `c354f18`, `npm run build` and `npm pack --ignore-scripts --pack-destination .scratch/runtime-next` produced dsh-atn-1.0.0-alpha.1.tgz (SHA-256 `10382c5035fbdd6cc47ae99e4281863da3d74ee836a308770f14c4b949ef271b`).
The probe unpacked the tarball unchanged into a fresh Profile's node_modules, with a junction to the isolated CLI installation's @deepseek-ai peers. The installation was reused read-only. No registry installation into a user Profile was attempted.

The local probe ran as `node probe.mjs <isolated-cli-directory>` in ignored scratch storage. Node v24.24.0 launched published @deepseek-ai/dsh, dsh-app-boot and the runtime, all 0.4.0-alpha.2. It used a child environment allowlist, temporary HOME and DSH_HOME, an empty launch environment snapshot, and the CLI's INSTALL_ANCHOR. It called initProfile, loadProfile, runProfile and shutdown. No Sidebar, real model or credential was used.

- Both the loaded layers and startedBundles were `["@deepseek-ai/dsh-base","@deepseek-ai/dsh-web-app","dsh-atn"]`. skippedBundles was empty.
- The atn, preset-atn, cce, preset-cce, vaf and preset-vaf rows all reported disabled=false and fiber state 2. The atn and sessions services were present.
- The first probe exited 1 on an extra assumption that the webServer service would be absent. The diagnostic rerun checked the six enabled rows, services, loaded bundle and skips, then exited 0. It confirmed one TCPServerWrap and webServer present despite disabled web-runtime, remote-connection, modules, HMR and telemetry rows. The CLI arguments included `--no-open --host 127.0.0.1 --port 0`. This proves package boot with no model calls. It does not establish the absence of listeners or validate a live provider.

## Flash binding and single-action scheduler

These checks used the installed Desktop executable in Node mode (Node v24.22.3, DSH 0.4.0-alpha.1). This is a separate runtime from the published alpha.2 package check above. The launcher creates a fresh worktree subdirectory, passes an environment allowlist, and removes the directory on exit. The Desktop child initializes a Profile with startedBundles=[] and an overlay containing only the DSH LLM service. It asserts that no providers are registered before registering one in-memory adapter. The probe blocks Node socket connections and fetch. Neither the daily Profile nor its provider configuration participates.

| Red | Green | Verified change |
| --- | --- | --- |
| `3850e96` | `e377633` | Bind the Profile LLM service and its own message constructor. Consume the binding on first send. Refuse retry-enabled registrations, tool fragments, duplicate usage and events after termination. |
| `6ed6c56` | `d27bfee` | Load a digest-pinned manifest, recheck catalog and taskbank, select one enabled solo-one cell, and meter the first JSON action. |
| `c744d0a` | `e98c430` | Exercise the frozen cell through the installed Desktop runtime. The verifier compares its own corpus sources with the private bank, so the launcher copies those sources beside the bundled probe. |
| `48ab093` | `86fe3f5` | State the single-action limit in the Flash prompt. Keep the Astra sources and their recorded hashes unchanged. Cover cancellation at settlement and simulated FREE_QUOTA. |

The reusable entry points are [bindDesktopFlashProfile](../../../experiments/mesh/desktop-flash-client.ts) and [runFlashSoloOne](../../../experiments/mesh/flash-compare/solo-one.ts). The caller owns Profile shutdown. The scheduler checks the exact requested and effective route, rejects aliases, N and M/C3, and sends only the instruction and public opening brief. It shares the physical attempt pool and uses the frozen 120-second deadline, 4,096 input and output bounds, 16 KiB action limit and corpus read budget. Input tokens are checked against the quote and reported usage. There is no independent provider-side input tokenizer. A send count records client attempts, not billable calls. Invalid or missing usage remains unknown. No price is inferred. A read or submission only describes the first action and does not score a cell.

### Commands and observed results at 86fe3f5

Run from the repository root. Set `DSH_DESKTOP_DIR` to the installed Desktop directory if it differs from the launcher's default. The two smoke commands each create their own synthetic fixture or fixed test message. Neither has a live option.

```powershell
node tests/smoke/desktop-flash-offline.mjs
node --import tsx/esm tests/smoke/desktop-flash-offline.mjs --solo-one
node --import tsx/esm --test tests/unit/mesh/flash-solo-one.test.ts tests/unit/mesh/flash-compare.test.ts tests/unit/mesh/desktop-flash-client.test.ts tests/unit/mesh/flash-compare-runner.test.ts tests/unit/mesh/flash-cost-ledger.test.ts tests/unit/mesh/astra-pilot.test.ts
node --import tsx/esm --test --test-concurrency=5 "tests/unit/mesh/**/*.test.ts"
npm run typecheck
npm run build
git diff --check c354f18..HEAD
```

Both smoke processes exited 0. Each observed one in-memory adapter call, no socket/fetch attempts, empty tools and zero retries. The solo smoke used a test-only generated taskbank and a synthetic catalog. Manifest SHA-256 was `edbfc70b1db1ea19802516ebe440acaed7087ea1c23c373881966fea3e5375f2`. Cell index 1, serial question `serial-cf1dbc9622af3067a38fd88b`, seed 17 returned `read` with 57 admitted bytes. Synthetic usage was 4 input and 2 output tokens. The result retained `costMicroUsd=null` and `costClaimsAllowed=false`.

The focused suite passed 37/37. The broader Mesh unit run passed 436 of 437, with 0 failures and one skip for the separate pinned standard Profile N/P probe requiring a built DSH_SOURCE. The independent integration fixture used its existing alpha.1 lockfile. Typecheck, build and diff checks passed. The suites overlap.

A real Flash provider, quota availability, actual usage, pricing, multi-step completion, external updates, Native Team, M/C3 and T6 remain unverified here. The old live validation script and historical reports were left unchanged.
