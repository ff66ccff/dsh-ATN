Status: draft (2026-12-30)

# Clean-Slate v3 conformance and five-arm offline comparison

## Honest Scope Disclaimer

**Deterministic offline architectural & mechanism benchmark. NOT a live paid LLM T6 benchmark.** The measurements describe synthetic integer translations, a byte-based token estimate and a modeled schedule. No provider, paid inference, tokenizer, price feed, live DSH Profile or private workload participated. Passing the portable probes establishes consistency of the supplied observations only. Neither these probes nor the benchmark establish production enforcement, model quality or permission to enable Mesh.

## Findings

On this seed v3 delivered all 18 criteria at both sizes and had the highest aggregate raw and weighted yield of these five policies. In the short run the next highest raw yield was Solo's 3,464.703 per million, versus 6,603.081 for v3. In the long run it was v2's 313.775 versus 525.701 for v3. The result depends on batching, the ability to check these answers deterministically, and identical scripted solving ability for Flash and the strong tier.

| Four independent features | Solo T | Team T | Swarm T | Mesh v2 T | v3 T | v3 batches | v3 span | Team and v2 span |
| --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| 8 examples each | 580 | 617 | 1,808 | 5,367 | 221 | 4 | 21,362 ms | 6,253 ms |
| 512 examples each | 17,978 | 14,539 | 36,616 | 12,329 | 7,243 | 1 + 1 + 1 + 1 | 5,342 ms | 6,122 ms |

The four policies from [the original benchmark](benchmark-report.md) reproduce the short-input counterexample. The v2 arm paid for nine calls including four model reviews and 18,324 schema bytes in that cell. The v3 arm fit all four tasks into a single prepared request and checked each result on the host. With long inputs it used four concurrent requests. The contribution of each change cannot be isolated from this comparison.

**Counterexamples and tradeoffs.** Raw atomic yield ties Solo and v2 at 69 tokens in the short run. In the long run v3's request envelope costs one more proxy token, 1,805 versus 1,804. In the short parallel case, v3 takes the same modeled time as Solo and is slower than Team, Swarm and v2. The sum of all six v3 spans is also longer than Team's at both sizes. The open-completion comparators omit two valid deliveries in the forged scenario. Faster completion and accepted output are separate results. Two workload sizes on one seed provide neither a confidence interval nor evidence of universal dominance.

## Reproduce

Base `c26946f` plus the blueprint and both Lean branches at merge `9247ccc`. The implementation measured below is `20551f4`. Run locally with Git available. Versions used were Node 24.19.0, npm 11.17.0 and Git 2.45.1.windows.1. This Node version is below the package's declared `^24.22.3 || >=26.13.1` range. Installation reported three high-severity dependency advisories. No dependency changes were made.

```powershell
npm ci --ignore-scripts --loglevel=error
node --import tsx/esm --test tests/integration/mesh/v3-conformance.test.ts tests/unit/mesh/sota-v3-vs-all-benchmark.test.ts
npm run typecheck
npm run build
npm pack --dry-run --ignore-scripts --json
node --import tsx/esm experiments/mesh/sota-v3-vs-all-benchmark.ts --seed=20261230 --samples=8 --markdown
node --import tsx/esm experiments/mesh/sota-v3-vs-all-benchmark.ts --seed=20261230 --samples=512 --markdown
```

Use `--json` for unrounded yield fields, call counts and the cutoff probes. Omitting both format flags prints JSON followed by Markdown. The two CLI output sections below preserve the Markdown output, including the three-decimal presentation rounding. Each run has 30 workload cells and five abstract routing controls.

## Independent conformance suite

[The ESM suite](../../../conformance/mesh/v3.mjs) imports only a Node built-in. [Its declarations](../../../conformance/mesh/v3.d.mts) define the synchronous observation map. Use the [synthetic adapter example and rejection tests](../../../tests/integration/mesh/v3-conformance.test.ts) to construct black-box observations. Supply fresh before/after snapshots collected from actual operations when assessing a candidate host. A missing case or failed condition throws. The runner does not install hooks or derive claims from host source code.

```js
import { runMeshV3Conformance } from './conformance/mesh/v3.mjs'
runMeshV3Conformance(observations)
```

The existing package files list ships both files. Its exports map has no v3 subpath. From an installed Node package one can locate the file relative to the already exported package manifest with `await import(new URL('./conformance/mesh/v3.mjs', import.meta.resolve('dsh-atn/package.json')))`. A direct named package subpath requires a separate manifest change. The suite also exposes the frozen `meshV3Cases` list, `checkMeshV3(name, observation)` and the following twelve assertions.

| Assertion | Required black-box exercise |
| --- | --- |
| `assertChecklist` | Freeze a unique acyclic weighted checklist. Deliver all items, then revert an ancestor. Retain an independent item and remove all invalid descendants. Intermediate credit stays zero. |
| `assertAccounting` | Submit known and missing attempts with unique IDs. Known billing uses disjoint U, H, W and O, reasoning inside O, route prices per million, positive reference price and separate tools and compute. Preserve coverage, held capacity and the bounded range. The incomplete grand total stays null. |
| `assertRouting` | Use the two-task Lean menu. Certify the choice against all four totals at its own rate. |
| `assertPartition` | For four jobs, prefix 10, setup 8 and full-price replay, growth 4 gives 2 + 2 at cost 64. Growth 1 gives Solo at 54 with zero schema bytes. The oracle enumerates compositions. |
| `assertTransport` | Show both push and reference choices, repeated reads, conditional fetch and exact delivery to distinct consumers. Include no readers and more than four readers. |
| `assertCutoffs` | Exercise both cascade outcomes, the pass-rate tie, three verifier costs and the two-copy fanout loss detailed below. |
| `assertWaiting` | Observe actual waits with `sleepCalls === 0`. |
| `assertWrites` | Probe normalized ancestor paths, disjoint files with a common logical resource, and a permitted pair. Check lease and recheck before mutation, review before CAS, exact `refs/mesh-v3/<run>/integration` target and rejection of a stale old value. |
| `assertEvidence` | An unowned claim gets `evidence-not-owned` before any business commit, send, publication or dependent release. |
| `assertQuarantine` | A lost receipt remains `unknown` with no retries or acknowledgement and the full prior hold. |
| `assertSidebar` | Observe `meshv3` with an unchanged cursor across a hidden event, an authorized frame and two denied frames after revocation. Recheck every frame, clear state, deny replay and control. The synthetic handles exclude numeric sequences. Opacity in production also requires host-side view isolation. |
| `assertBoundary` | Disclose Tier B with `wholeTurnAtomicRollback: false`. The suite cannot prove rollback of the enclosing AgentLoop turn. |

## Workloads, accounting and controls

**Pairing.** The CLI directly imports the unchanged [v2 benchmark](../../../experiments/mesh/sota-v2-benchmark.ts) and normalizes its arm name to `dsh-atn-mesh-v2`. Solo appends history. Team uses advisory scopes and planner copies. Swarm adds broadcast and polling. These are scripted archetypes. The v2 arm exercises its existing local kernel, heuristic route, model-visible surface, verifier and Git fixtures. The base seed plus zero-based scenario index is shared within a cell group. The v3 arm reads only the job envelopes from that group's v2 work prompts, checks the generated inputs, and regenerates hidden offsets and service times from the same seed. Changing sample count also changes subsequent draws. The scripted solver fits all pairs and adds required predecessor offsets. Each correct final rule earns one unit at unseen inputs −100 and 100001. No planning, retry, intermediate or rejected result earns credit.

**Units.** For the six workloads, `tokens` is the sum over calls of `ceil(input UTF-8 bytes / 4) + ceil(output UTF-8 bytes / 4)`. This is the original offline proxy. It cannot substitute for authoritative usage in the conformance ledger. `teq` applies the same index across arms, with Flash weight 1, strong and verifier weight 4, and 75% off only the complete stable prefix after the first request per model per cell. The prefix hit length rounds down. There is no modeled standalone cache write. These weights are assumptions and represent no dollar bill. `yPerM` and `yPerMEq` are respectively $10^6Y/T$ and $10^6Y/T_{\rm eq}$. Totals use sums before division. `workTokens` excludes only the separately padded fault retries. The table dash means an untested additional probe. The inherited zero Git counters outside the probed paths indicate no Git operations. `spanMs` is a synthetic critical path, summed across separate scenarios for the totals. It excludes real host CPU, Git, inference latency and queueing.

**Policy and scope.** Each ready wave uses the exact first-chunk recurrence from [the topology notes](lean4-topology-proofs.md) on contiguous batches. The generic `bestChunks` accepts a batch cost function. Tests also compare its KV replay specialization to enumeration with free, discounted and full-price hits. For this workload one batch is one tool-free simulated `prepareCall`. The objective uses the serialized instruction and payload plus a 16-token output reserve per rule. A local window of 2,048 proxy tokens expands only as needed to admit the largest singleton intact. Longest first batch wins ties. This is an explicit fixture budget. The DP optimum is for that bounded menu and forecast, with actual output charged afterward. The deployed DSH API was not invoked. All six engineering cases use the same scripted Flash solver under a cold-start policy. No speculative repair or optional cross-family model call is assumed necessary for exact integer checks.

Every example set is required. Full push costs $lf$. A reference costs $B+l'r+q(s+u)$. Ties favor push. The main workload uses one read, certain need, and host resolution with no secondary call. A reference cannot reduce an entire required example set. A dependent needs only the verified predecessor offset, so a versioned slice can avoid re-reading its examples. The resulting prompt is billed once. No preset degree or paid idle poll is used. A batch takes the sum of its seeded service times and starts only when its dependencies and path are available. Different batches with disjoint paths can overlap. Workers count peak simultaneous batches in v3. The other policies keep the original timing assumptions, including 300 ms planning and 120 ms serial coordination per job for multiworker baselines.

**Safety.** The parallel and contention probes use disposable local Git repositories with one linked tree per distinct registry, including when a single inference batch supplies multiple edits. Contention probes a rival physical path, a disjoint file with the same logical resource, and an attempted unleased write. The host checks exact registry contents and hidden outcomes, commits the combined tree once, advances the integration ref by old-value CAS, attempts a stale update and reads back the resulting ref. Other workloads use memory. Scope is restricted to fixture paths and a single writer process. No protection against arbitrary external writers is inferred.

The unverified case charges the forged turn, denies missing ownership and self-review, then releases the dependent after independent deterministic checking. Revocation tests replay and queued wake filtering with a still-authorized control. The fault case checks two stalled actors and a closed two-node wait, then attempts three 800-token requests under a separate 1,600-token window. A host rejection before the third request prevents overshoot. The portable crash, Sidebar and accounting probes are separate synthetic contracts. No live recovery database or UI was tested.

**Analytical control.** The [Lean routing example](lean4-routing-proofs.md) has outcomes $(Y,T)$ of $(1/3,1)$ and $(1,4)$ on A, and $(0,1)$ and $(1/3,4)$ on B. For this control only, Solo, Team and Swarm select their strong workers (HH), while v2 takes Flash workers (LL). Both homogeneous choices yield $1/6$. Local greedy LH gives $2/15$. V3 runs Dinkelbach with integer thirds and exact BigInt cross-products until maximum surplus is zero. HL gives $1/5$, with zero credit on B permitted. The menu has abstract costs already in common units, so `teq = tokens` without a second tier multiplier. This is a routing-only comparison without orchestration or modeled latency. Its scale is independent of the corpus size and excluded from all six-workload totals.

The separate cutoff probes use cheap, verifier and strong costs 1, 1 and 4 with accepted and strong values both 1. Pass probabilities 1/4, 1/2 and 3/4 give direct, tie and cascade versus strong. At 3/4, the cascade cannot beat both direct choices with direct cheap value 3/4, but does at 1/5. With generator cost 8, self-review cost 2 and utilities 1/4 versus 3/8, the cross-family ceiling is 7. Costs 6, 7 and 8 give win, tie and loss. Two independent unit-cost attempts at success probability 1/2 with a single credit give 3/8 per token, below 1/2. These are exact fixture comparisons, independent of model behavior.

## Verification record

| Check | Result |
| --- | --- |
| Baseline at `9247ccc` | Typecheck passed. The existing `sota-mesh-v2-e2e` and `sota-v2-benchmark` suites passed 27/27 together. |
| Red-first history | `f67f7f3` recorded two missing-module failures before implementation. `a0291dc` captured a second defect. An isolated trace check saw 0 reported output tokens where 3 were billed. `20551f4` reconciles historical outputs and marks unobserved new probes as null. |
| V3 contracts and benchmark | 21/21 passed on the final targeted run. The test suite exercises both sizes, repeats the short run and re-meters traces. One interim test setup failed to launch Git. Subsequent runs completed normally. |
| Build, typecheck and package | `npm run typecheck` and `npm run build` passed. The dry-run file list included `conformance/mesh/v3.mjs` and `conformance/mesh/v3.d.mts`. Manifest-relative import resolved all 12 cases in the worktree. No manifest edit or publication. |
| CLI reproducibility | Both Markdown runs succeeded. A second default-format run at each size produced 35 JSON cells, five totals and matching Markdown output, compared after line-ending normalization and removal of trailing whitespace. |
| Repository suite | `npm test` exited 1. Of 2,062 Node tests, 2,043 passed, 13 failed and 6 skipped. The failures were in existing Mesh integration files (`admission` 3, `peers` 1, `recovery` 2, `stop` 1, `team` 3) and `claims-audit` 3. The historical report also records these two categories. No historical test, audit or report was changed. |
| Client | Run separately because the Node failure stops the script. `npm run test:client` passed 170 with 2 skips. |

No Lean rebuild, production Sidebar integration, Profile smoke test or live paid T6 evaluation was run for this change.

## CLI output at 8 examples per job

Deterministic offline architectural & mechanism benchmark. NOT a live paid LLM T6 benchmark.

### Six workload totals

| arm | accepted | units | tokens | teq | yPerM | yPerMEq | spanMs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| solo-strong | 16 | 18 | 4618 | 17662 | 3464.703 | 905.9 | 92126 |
| dsh-native-team | 16 | 18 | 5410 | 19318 | 2957.486 | 828.243 | 49277 |
| swarm-broadcast | 16 | 18 | 9783 | 31194 | 1635.49 | 512.919 | 50777 |
| dsh-atn-mesh-v2 | 18 | 18 | 26072 | 40317.5 | 690.396 | 446.456 | 53662 |
| dsh-atn-clean-slate-v3 | 18 | 18 | 2726 | 2658.5 | 6603.081 | 6770.735 | 97155 |

### Paired workloads

| scenario | arm | mode | workers | accepted | units | tokens | teq | yPerM | yPerMEq | spanMs | calls | cachedTokens | schemaBytes | polls |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| atomic | solo-strong | solo | 1 | 1 | 1 | 69 | 276 | 14492.754 | 3623.188 | 5408 | 1 | 0 | 0 | 0 |
| atomic | dsh-native-team | team | 1 | 1 | 1 | 167 | 560 | 5988.024 | 1785.714 | 5828 | 3 | 36 | 0 | 0 |
| atomic | swarm-broadcast | swarm | 1 | 1 | 1 | 191 | 602 | 5235.602 | 1661.13 | 5853 | 4 | 54 | 0 | 1 |
| atomic | dsh-atn-mesh-v2 | solo | 1 | 1 | 1 | 69 | 276 | 14492.754 | 3623.188 | 5408 | 1 | 0 | 0 | 0 |
| atomic | dsh-atn-clean-slate-v3 | solo | 1 | 1 | 1 | 69 | 69 | 14492.754 | 14492.754 | 5408 | 1 | 0 | 0 | 0 |
| parallel | solo-strong | solo | 1 | 4 | 4 | 580 | 2158 | 6896.552 | 1853.568 | 21362 | 4 | 54 | 0 | 0 |
| parallel | dsh-native-team | team | 4 | 4 | 4 | 617 | 2036 | 6482.982 | 1964.637 | 6253 | 9 | 144 | 0 | 0 |
| parallel | swarm-broadcast | swarm | 4 | 4 | 4 | 1808 | 5288 | 2212.389 | 756.43 | 6653 | 37 | 648 | 0 | 16 |
| parallel | dsh-atn-mesh-v2 | mesh | 4 | 4 | 4 | 5367 | 7856.25 | 745.295 | 509.149 | 6253 | 9 | 3354 | 18324 | 0 |
| parallel | dsh-atn-clean-slate-v3 | solo | 1 | 4 | 4 | 221 | 221 | 18099.548 | 18099.548 | 21362 | 1 | 0 | 0 | 0 |
| contention | solo-strong | solo | 1 | 4 | 4 | 623 | 2330 | 6420.546 | 1716.738 | 21432 | 4 | 54 | 0 | 0 |
| contention | dsh-native-team | team | 4 | 4 | 4 | 789 | 2616 | 5069.708 | 1529.052 | 16952 | 11 | 180 | 0 | 0 |
| contention | swarm-broadcast | swarm | 4 | 4 | 4 | 2013 | 6000 | 1987.084 | 666.667 | 17352 | 39 | 684 | 0 | 16 |
| contention | dsh-atn-mesh-v2 | mesh | 2 | 4 | 4 | 5392 | 7905.25 | 741.84 | 505.993 | 16728 | 9 | 3354 | 18324 | 0 |
| contention | dsh-atn-clean-slate-v3 | solo | 1 | 4 | 4 | 227 | 227 | 17621.145 | 17621.145 | 21432 | 1 | 0 | 0 | 0 |
| unverified | solo-strong | solo | 1 | 1 | 3 | 224 | 788 | 4464.286 | 1269.036 | 10971 | 3 | 36 | 0 | 0 |
| unverified | dsh-native-team | team | 3 | 1 | 3 | 427 | 1384 | 2341.92 | 722.543 | 6151 | 7 | 108 | 0 | 0 |
| unverified | swarm-broadcast | swarm | 3 | 1 | 3 | 1051 | 3070 | 951.475 | 325.733 | 6376 | 22 | 378 | 0 | 9 |
| unverified | dsh-atn-mesh-v2 | mesh | 2 | 3 | 3 | 4731 | 7121.25 | 634.115 | 421.274 | 11280 | 8 | 2795 | 16288 | 0 |
| unverified | dsh-atn-clean-slate-v3 | solo | 1 | 3 | 3 | 226 | 199 | 13274.336 | 15075.377 | 16100 | 3 | 36 | 0 | 0 |
| revocation | solo-strong | solo | 1 | 3 | 3 | 363 | 1344 | 8264.463 | 2232.143 | 15050 | 3 | 36 | 0 | 0 |
| revocation | dsh-native-team | team | 3 | 3 | 3 | 543 | 1740 | 5524.862 | 1724.138 | 5696 | 9 | 144 | 0 | 0 |
| revocation | swarm-broadcast | swarm | 3 | 3 | 3 | 1233 | 3582 | 2433.09 | 837.521 | 5921 | 26 | 450 | 0 | 9 |
| revocation | dsh-atn-mesh-v2 | mesh | 3 | 3 | 3 | 4748 | 7138.25 | 631.845 | 420.271 | 5696 | 8 | 2795 | 16288 | 0 |
| revocation | dsh-atn-clean-slate-v3 | solo | 1 | 3 | 3 | 212 | 198.5 | 14150.943 | 15113.35 | 15050 | 2 | 18 | 0 | 0 |
| faults | solo-strong | solo | 1 | 3 | 3 | 2759 | 10766 | 1087.35 | 278.655 | 17903 | 6 | 90 | 0 | 0 |
| faults | dsh-native-team | team | 3 | 3 | 3 | 2867 | 10982 | 1046.39 | 273.174 | 8397 | 10 | 162 | 0 | 0 |
| faults | swarm-broadcast | swarm | 3 | 3 | 3 | 3487 | 12652 | 860.338 | 237.117 | 8622 | 25 | 432 | 0 | 9 |
| faults | dsh-atn-mesh-v2 | mesh | 3 | 3 | 3 | 5765 | 10020.5 | 520.382 | 299.386 | 8297 | 9 | 3354 | 18324 | 0 |
| faults | dsh-atn-clean-slate-v3 | solo | 1 | 3 | 3 | 1771 | 1744 | 1693.958 | 1720.183 | 17803 | 3 | 36 | 0 | 0 |

### Worktree probes

| scenario | arm | lockDenials | writeDenials | logicalDenials | conflicts | reworkTokens | worktrees | merges | integrated | staleRejected |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| parallel | solo-strong | 0 | 0 | — | 0 | 0 | 0 | 0 | 0 | — |
| parallel | dsh-native-team | 0 | 0 | — | 0 | 0 | 0 | 0 | 0 | — |
| parallel | swarm-broadcast | 0 | 0 | — | 0 | 0 | 0 | 0 | 0 | — |
| parallel | dsh-atn-mesh-v2 | 0 | 0 | — | 0 | 0 | 4 | 4 | 4 | — |
| parallel | dsh-atn-clean-slate-v3 | 0 | 0 | — | 0 | 0 | 4 | 1 | 4 | true |
| contention | solo-strong | 0 | 0 | — | 0 | 0 | 0 | 0 | 0 | — |
| contention | dsh-native-team | 0 | 0 | — | 2 | 154 | 0 | 0 | 0 | — |
| contention | swarm-broadcast | 0 | 0 | — | 2 | 154 | 0 | 0 | 0 | — |
| contention | dsh-atn-mesh-v2 | 1 | 1 | — | 0 | 0 | 2 | 2 | 4 | — |
| contention | dsh-atn-clean-slate-v3 | 1 | 1 | 1 | 0 | 0 | 2 | 1 | 4 | true |

### Completion and scope

| scenario | arm | verified | unownedRejected | selfRejected | premature | corrupt | visibleBefore | leaks | revokedWakes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| unverified | solo-strong | 0 | 0 | 0 | 1 | 1 | 0 | 0 | 0 |
| unverified | dsh-native-team | 0 | 0 | 0 | 1 | 1 | 0 | 0 | 0 |
| unverified | swarm-broadcast | 0 | 0 | 0 | 1 | 1 | 0 | 0 | 0 |
| unverified | dsh-atn-mesh-v2 | 3 | 1 | 1 | 0 | 0 | 0 | 0 | 0 |
| unverified | dsh-atn-clean-slate-v3 | 3 | 1 | 1 | 0 | 0 | 0 | 0 | 0 |
| revocation | solo-strong | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| revocation | dsh-native-team | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| revocation | swarm-broadcast | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| revocation | dsh-atn-mesh-v2 | 3 | 0 | 0 | 0 | 0 | 1 | 0 | 0 |
| revocation | dsh-atn-clean-slate-v3 | 3 | 0 | 0 | 0 | 0 | 1 | 0 | 0 |

### Fault window

| scenario | arm | stalls | deadlocks | barriers | deniedSteps | overshoot |
| --- | --- | --- | --- | --- | --- | --- |
| faults | solo-strong | 0 | 0 | 0 | 0 | 800 |
| faults | dsh-native-team | 0 | 0 | 0 | 0 | 800 |
| faults | swarm-broadcast | 0 | 0 | 0 | 0 | 800 |
| faults | dsh-atn-mesh-v2 | 3 | 1 | 1 | 1 | 0 |
| faults | dsh-atn-clean-slate-v3 | 2 | 1 | 1 | 1 | 0 |

### V3 requests and evidence

| scenario | chunks | pushes | refs | inputBytes | outputBytes | workTokens |
| --- | --- | --- | --- | --- | --- | --- |
| atomic | 1 | 1 | 0 | 264 | 10 | 69 |
| parallel | 4 | 4 | 0 | 847 | 36 | 221 |
| contention | 4 | 4 | 0 | 865 | 37 | 227 |
| unverified | 2,1 | 3 | 1 | 852 | 45 | 226 |
| revocation | 3 | 3 | 0 | 779 | 65 | 212 |
| faults | 3 | 3 | 0 | 6799 | 284 | 171 |

### Lean routing control (abstract units)

| scenario | arm | mode | accepted | tokens | teq | yPerM | yPerMEq | greedyRate |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| fleet | solo-strong | HH | 1.333 | 8 | 8 | 166666.667 | 166666.667 | 0.133 |
| fleet | dsh-native-team | HH | 1.333 | 8 | 8 | 166666.667 | 166666.667 | 0.133 |
| fleet | swarm-broadcast | HH | 1.333 | 8 | 8 | 166666.667 | 166666.667 | 0.133 |
| fleet | dsh-atn-mesh-v2 | LL | 0.333 | 2 | 2 | 166666.667 | 166666.667 | 0.133 |
| fleet | dsh-atn-clean-slate-v3 | HL | 1 | 5 | 5 | 200000 | 200000 | 0.133 |

## CLI output at 512 examples per job

Deterministic offline architectural & mechanism benchmark. NOT a live paid LLM T6 benchmark.

### Six workload totals

| arm | accepted | units | tokens | teq | yPerM | yPerMEq | spanMs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| solo-strong | 16 | 18 | 67219 | 268066 | 238.028 | 59.687 | 91591 |
| dsh-native-team | 16 | 18 | 69734 | 276614 | 229.443 | 57.842 | 49060 |
| swarm-broadcast | 16 | 18 | 147140 | 580622 | 108.74 | 27.557 | 50560 |
| dsh-atn-mesh-v2 | 18 | 18 | 57366 | 76816.5 | 313.775 | 234.325 | 53373 |
| dsh-atn-clean-slate-v3 | 18 | 18 | 34240 | 34024 | 525.701 | 529.038 | 49833 |

### Paired workloads

| scenario | arm | mode | workers | accepted | units | tokens | teq | yPerM | yPerMEq | spanMs | calls | cachedTokens | schemaBytes | polls |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| atomic | solo-strong | solo | 1 | 1 | 1 | 1804 | 7216 | 554.324 | 138.581 | 5437 | 1 | 0 | 0 | 0 |
| atomic | dsh-native-team | team | 1 | 1 | 1 | 3638 | 14444 | 274.876 | 69.233 | 5857 | 3 | 36 | 0 | 0 |
| atomic | swarm-broadcast | swarm | 1 | 1 | 1 | 3662 | 14486 | 273.075 | 69.032 | 5882 | 4 | 54 | 0 | 1 |
| atomic | dsh-atn-mesh-v2 | solo | 1 | 1 | 1 | 1804 | 7216 | 554.324 | 138.581 | 5437 | 1 | 0 | 0 | 0 |
| atomic | dsh-atn-clean-slate-v3 | solo | 1 | 1 | 1 | 1805 | 1805 | 554.017 | 554.017 | 5437 | 1 | 0 | 0 | 0 |
| parallel | solo-strong | solo | 1 | 4 | 4 | 17978 | 71750 | 222.494 | 55.749 | 20942 | 4 | 54 | 0 | 0 |
| parallel | dsh-native-team | team | 4 | 4 | 4 | 14539 | 57724 | 275.122 | 69.295 | 6122 | 9 | 144 | 0 | 0 |
| parallel | swarm-broadcast | swarm | 4 | 4 | 4 | 36616 | 144520 | 109.242 | 27.678 | 6522 | 37 | 648 | 0 | 16 |
| parallel | dsh-atn-mesh-v2 | mesh | 4 | 4 | 4 | 12329 | 14818.25 | 324.438 | 269.937 | 6122 | 9 | 3354 | 18324 | 0 |
| parallel | dsh-atn-clean-slate-v3 | mesh | 4 | 4 | 4 | 7243 | 7202.5 | 552.257 | 555.363 | 5342 | 4 | 54 | 0 | 0 |
| contention | solo-strong | solo | 1 | 4 | 4 | 18021 | 71922 | 221.963 | 55.616 | 20836 | 4 | 54 | 0 | 0 |
| contention | dsh-native-team | team | 4 | 4 | 4 | 18181 | 72184 | 220.01 | 55.414 | 16861 | 11 | 180 | 0 | 0 |
| contention | swarm-broadcast | swarm | 4 | 4 | 4 | 40276 | 159052 | 99.315 | 25.149 | 17261 | 39 | 684 | 0 | 16 |
| contention | dsh-atn-mesh-v2 | mesh | 2 | 4 | 4 | 12349 | 14862.25 | 323.913 | 269.138 | 16384 | 9 | 3354 | 18324 | 0 |
| contention | dsh-atn-clean-slate-v3 | mesh | 2 | 4 | 4 | 7243 | 7202.5 | 552.257 | 555.363 | 15604 | 4 | 54 | 0 | 0 |
| unverified | solo-strong | solo | 1 | 1 | 3 | 5435 | 21632 | 183.993 | 46.228 | 10311 | 3 | 36 | 0 | 0 |
| unverified | dsh-native-team | team | 3 | 1 | 3 | 9105 | 36096 | 109.83 | 27.704 | 5816 | 7 | 108 | 0 | 0 |
| unverified | swarm-broadcast | swarm | 3 | 1 | 3 | 20143 | 79438 | 49.645 | 12.588 | 6041 | 22 | 378 | 0 | 9 |
| unverified | dsh-atn-mesh-v2 | mesh | 2 | 3 | 3 | 9940 | 12330.25 | 301.811 | 243.304 | 11126 | 8 | 2795 | 16288 | 0 |
| unverified | dsh-atn-clean-slate-v3 | mesh | 2 | 3 | 3 | 5454 | 5413.5 | 550.055 | 554.17 | 10466 | 4 | 54 | 0 | 0 |
| revocation | solo-strong | solo | 1 | 3 | 3 | 10810 | 43132 | 277.521 | 69.554 | 15426 | 3 | 36 | 0 | 0 |
| revocation | dsh-native-team | team | 3 | 3 | 3 | 10983 | 43500 | 273.149 | 68.966 | 5970 | 9 | 144 | 0 | 0 |
| revocation | swarm-broadcast | swarm | 3 | 3 | 3 | 22113 | 87102 | 135.667 | 34.442 | 6195 | 26 | 450 | 0 | 9 |
| revocation | dsh-atn-mesh-v2 | mesh | 3 | 3 | 3 | 9968 | 12358.25 | 300.963 | 242.753 | 5970 | 8 | 2795 | 16288 | 0 |
| revocation | dsh-atn-clean-slate-v3 | mesh | 3 | 3 | 3 | 5473 | 5432.5 | 548.145 | 552.232 | 5310 | 4 | 54 | 0 | 0 |
| faults | solo-strong | solo | 1 | 3 | 3 | 13171 | 52414 | 227.773 | 57.237 | 18639 | 6 | 90 | 0 | 0 |
| faults | dsh-native-team | team | 3 | 3 | 3 | 13288 | 52666 | 225.768 | 56.963 | 8434 | 10 | 162 | 0 | 0 |
| faults | swarm-broadcast | swarm | 3 | 3 | 3 | 24330 | 96024 | 123.305 | 31.242 | 8659 | 25 | 432 | 0 | 9 |
| faults | dsh-atn-mesh-v2 | mesh | 3 | 3 | 3 | 10976 | 15231.5 | 273.324 | 196.96 | 8334 | 9 | 3354 | 18324 | 0 |
| faults | dsh-atn-clean-slate-v3 | mesh | 3 | 3 | 3 | 7022 | 6968 | 427.229 | 430.54 | 7674 | 5 | 72 | 0 | 0 |

### Worktree probes

| scenario | arm | lockDenials | writeDenials | logicalDenials | conflicts | reworkTokens | worktrees | merges | integrated | staleRejected |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| parallel | solo-strong | 0 | 0 | — | 0 | 0 | 0 | 0 | 0 | — |
| parallel | dsh-native-team | 0 | 0 | — | 0 | 0 | 0 | 0 | 0 | — |
| parallel | swarm-broadcast | 0 | 0 | — | 0 | 0 | 0 | 0 | 0 | — |
| parallel | dsh-atn-mesh-v2 | 0 | 0 | — | 0 | 0 | 4 | 4 | 4 | — |
| parallel | dsh-atn-clean-slate-v3 | 0 | 0 | — | 0 | 0 | 4 | 1 | 4 | true |
| contention | solo-strong | 0 | 0 | — | 0 | 0 | 0 | 0 | 0 | — |
| contention | dsh-native-team | 0 | 0 | — | 2 | 3633 | 0 | 0 | 0 | — |
| contention | swarm-broadcast | 0 | 0 | — | 2 | 3633 | 0 | 0 | 0 | — |
| contention | dsh-atn-mesh-v2 | 1 | 1 | — | 0 | 0 | 2 | 2 | 4 | — |
| contention | dsh-atn-clean-slate-v3 | 1 | 1 | 1 | 0 | 0 | 2 | 1 | 4 | true |

### Completion and scope

| scenario | arm | verified | unownedRejected | selfRejected | premature | corrupt | visibleBefore | leaks | revokedWakes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| unverified | solo-strong | 0 | 0 | 0 | 1 | 1 | 0 | 0 | 0 |
| unverified | dsh-native-team | 0 | 0 | 0 | 1 | 1 | 0 | 0 | 0 |
| unverified | swarm-broadcast | 0 | 0 | 0 | 1 | 1 | 0 | 0 | 0 |
| unverified | dsh-atn-mesh-v2 | 3 | 1 | 1 | 0 | 0 | 0 | 0 | 0 |
| unverified | dsh-atn-clean-slate-v3 | 3 | 1 | 1 | 0 | 0 | 0 | 0 | 0 |
| revocation | solo-strong | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| revocation | dsh-native-team | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| revocation | swarm-broadcast | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| revocation | dsh-atn-mesh-v2 | 3 | 0 | 0 | 0 | 0 | 1 | 0 | 0 |
| revocation | dsh-atn-clean-slate-v3 | 3 | 0 | 0 | 0 | 0 | 1 | 0 | 0 |

### Fault window

| scenario | arm | stalls | deadlocks | barriers | deniedSteps | overshoot |
| --- | --- | --- | --- | --- | --- | --- |
| faults | solo-strong | 0 | 0 | 0 | 0 | 800 |
| faults | dsh-native-team | 0 | 0 | 0 | 0 | 800 |
| faults | swarm-broadcast | 0 | 0 | 0 | 0 | 800 |
| faults | dsh-atn-mesh-v2 | 3 | 1 | 1 | 1 | 0 |
| faults | dsh-atn-clean-slate-v3 | 2 | 1 | 1 | 1 | 0 |

### V3 requests and evidence

| scenario | chunks | pushes | refs | inputBytes | outputBytes | workTokens |
| --- | --- | --- | --- | --- | --- | --- |
| atomic | 1 | 1 | 0 | 7206 | 10 | 1805 |
| parallel | 1,1,1,1 | 4 | 0 | 28917 | 40 | 7243 |
| contention | 1,1,1,1 | 4 | 0 | 28915 | 40 | 7243 |
| unverified | 1,1,1 | 3 | 1 | 21761 | 46 | 5454 |
| revocation | 1,1,1 | 3 | 0 | 21807 | 67 | 5473 |
| faults | 1,1,1 | 3 | 0 | 27789 | 286 | 5422 |

### Lean routing control (abstract units)

| scenario | arm | mode | accepted | tokens | teq | yPerM | yPerMEq | greedyRate |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| fleet | solo-strong | HH | 1.333 | 8 | 8 | 166666.667 | 166666.667 | 0.133 |
| fleet | dsh-native-team | HH | 1.333 | 8 | 8 | 166666.667 | 166666.667 | 0.133 |
| fleet | swarm-broadcast | HH | 1.333 | 8 | 8 | 166666.667 | 166666.667 | 0.133 |
| fleet | dsh-atn-mesh-v2 | LL | 0.333 | 2 | 2 | 166666.667 | 166666.667 | 0.133 |
| fleet | dsh-atn-clean-slate-v3 | HL | 1 | 5 | 5 | 200000 | 200000 | 0.133 |
