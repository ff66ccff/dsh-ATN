Status: draft (2026-12-30)

# Four-arm offline capability and output-per-token benchmark

## Honest Scope Disclaimer

This is a **deterministic offline architectural & mechanism benchmark**. No live paid LLM T6 benchmark was run. No model endpoint, provider tokenizer, price feed, remote repository or user data participates in the run. Live T6 model-quality claims still require equal-budget live holdout runs with matched inputs, tools, budgets and independent scoring.

The three comparators are scripted archetypes. Their policies are explicit simulation inputs. They establish no behavior, security finding or performance result for a deployed DeepSeek Harness, Swarm or model. The v2 arm exercises the local kernel with fixture-supplied identity, ownership, review, clock and authorization policies. This does not establish production host enforcement.

## Reproduction

The reported implementation is `60a9a90` on the kernel snapshot `eef8ebb`. The run used Node 24.19.0, npm 11.17.0 and Git 2.45.1.windows.1. Dependency installation is a preparation step. The benchmark itself runs offline. Run from the dedicated worktree with Git available on PATH.

```powershell
npm ci --ignore-scripts --loglevel=error
node --import tsx/esm --test tests/unit/mesh/sota-v2-benchmark.test.ts
npm run typecheck
node --import tsx/esm experiments/mesh/sota-v2-benchmark.ts --seed=20261230 --samples=512 --markdown
node --import tsx/esm experiments/mesh/sota-v2-benchmark.ts --seed=20261230 --samples=512 --json
node --import tsx/esm experiments/mesh/sota-v2-benchmark.ts --seed=20261230 --samples=8 --json
```

Omit both format flags for JSON followed by Markdown. The JSON also gives the model call counts per cell. The tests compare two complete runs, independently re-meter traces, check the same four feature inputs across arms and observe calls through the real kernel services. Each run creates disposable local repositories and linked worktrees. Temporary paths, random post IDs, lease fences, commit IDs and host timings stay outside the reported data.

## Verification record

The benchmark tests passed 9/9. `npm run typecheck` and `npm run build` passed. The full repository `npm test` run recorded 2,024 passes, 13 failures and 4 skips across 2,041 Node tests. Ten failures came from Mesh integration files and three from `claims-audit.test.ts`. A separate rerun of the seven affected files had 38 passes and 13 failures. The set changed as `observer-ui` passed and an additional `recovery` assertion failed. The audit tests failed to match the required JSON block in the existing greenfield audit. The separately run `npm run test:client` had 170 passes and 2 skips. Repository-wide verification remains red. No host implementation, existing audit or test expectation was changed.

## What the experiment holds fixed

A base seed plus the zero-based scenario index initializes a 32-bit linear congruential generator. Each arm receives the same jobs, examples, dependencies and service times. Each job fits one integer translation from all supplied pairs and adds one rule to a one-line JSON registry. A dependent rule also adds its predecessor's offset. A unit earns one point only when its result passes the hidden input checks at −100 and 100001. Simulated models use the same deterministic solver. The corpus exercises coordination around simple engineering fixtures and makes no estimate of real coding ability.

| Arm | Execution and explicit policy |
| --- | --- |
| `solo-strong` | One Reasoner lane appends prior job prompts and responses. Job k replays k−1 records, giving six replays for four tasks. There is no coordinator or cross-peer delivery. A forged completion is accepted without a separate gate. |
| `dsh-native-team` | A strong planner and up to four strong workers use advisory scopes. A full job and response go to the planner. Stale initial snapshots conflict at optimistic merge. A fresh retry waits for the preceding merge. Completion is open. |
| `swarm-broadcast` | Homogeneous strong roles have independent file snapshots modeling isolated worktrees in memory. Every full result goes to every other worker and the planner. Each recipient polls once per publication. The same optimistic merge and open completion rules apply. |
| `dsh-atn-sota-mesh-v2` | `SotaMeshKernel.route` selects solo or mesh. Mesh uses the real Roster with a Reasoner planner, Flash workers and a separate verifier. TaskDag checks owned, versioned evidence and independent review. SharedBoard delivers a claim pointer to the mentioned verifier. A host wake is free and the subsequent review consumes a metered request. |

The route estimates use six slots and starts, verification enabled, 300 ms overhead, 100,000 ms and 100,000 tokens remaining, 5,000 tokens per worker, and 500,000 abstract micros available. Projected solo and mesh costs are 30,000 and 33,000 micros with a 12,500 basis-point ceiling. These fixed inputs test the automatic decision under ample capacity. They are independent of realized traffic and the cost proxy below.

### What the counters mean

- `inputBytes` comes from `meterContext` on UTF-8 trace events. `outputBytes` sums the scripted responses. A call marker represents a scripted step. `toolBytes` is the single-request incremental kernel projection. Each mesh request includes `JSON.stringify(toolSurface('mesh', true, true).tools)` and standing guidance. Solo omits the empty array. The simulated baselines receive no extra schema charge. Common provider scaffolding is excluded for every arm.
- `tokens` sums `ceil(inputBytes / 4) + ceil(outputBytes / 4)` **per step**. `yPerK` equals `1000 × accepted / tokens` rounded to three decimals. This scales Y/T to accepted units per thousand estimated gross tokens. It includes retries, copies, reviews, polling and scripted fault requests. Safety outcomes remain separate. An unsafe delivery can still have a high yield score.
- `cachedTokens` assumes reuse of the complete fixed prefix after the first request on each model within one cell. The prefix covers the schema, guidance and common instruction, rounded down to whole proxy tokens. The illustrative cost index charges Flash 1 and Reasoner or verifier 4 per token, with a 75% reduction on cached tokens for all arms. These are assumed weights. No monetary costs or actual cache hits were observed.
- `spanMs` is a deterministic schedule estimate. Each job takes 5,000–5,500 ms. The longest lane respects dependencies, serial file ownership and ordered retries. Forced collaboration and mesh add 300 ms for planning and 120 ms per job for serial coordination. Swarm adds 25 ms per poll. The forged attempt costs 100 ms. The separate fault window adds 2,000 ms and 100 ms per executed retry. Host CPU, Git runtime, provider latency and queueing are excluded.
- `copyBytes` counts transmitted full-text copies. `pointerBytes` counts delivered text and versioned references. The verifier also receives the candidate. The fixture host creates reference metadata, performs routing and evaluates the independent check. No generation charge is assigned to host actions.

### Scenario checks

1. **Atomic bugfix** uses one independent rule. Automatic solo and the strong baseline share exactly the same execution path after routing.
2. **Parallel features** use four disjoint registries. The kernel creates four genuine linked branch worktrees and checks the final integration ref after all reviews.
3. **Contended refactor** has three edits to one registry and one independent edit. The independent file keeps a second lane available. The rival receives a lease conflict and a pre-write denial. The owner serializes the three edits. Both files go through `inspectDiff` and `mergeReviewed`. The final four rules are checked with Git reads from the integration ref. `integrated` counts rules checked there, while `merges` counts reviewed worktrees. Zero real Git counters elsewhere mean no Git probe for that cell.
4. **Unverified completion** injects an unowned claim for the first task. The DAG must stay unchanged and its dependent must remain blocked through a self-review attempt. Open completion leaves the first rule missing and the dependent incorrect. The independent second rule still passes.
5. **Revocation** uses a synthetic marker. A previously authorized peer loses scoped access between posting and wake delivery. The run checks fresh replay and wake eligibility, with a still-authorized reader as a control. Baselines model stale direct delivery or unfiltered broadcast. Solo has no peer. The test cannot retract prior knowledge.
6. **Faults** inject stalled progress and a closed two-worker wait after job delivery. The real monitor observes the event. Its nudge, escalation and limit barrier are counted. A separate 1,600-token window permits two equal requests of 3,072 input bytes including the prefix and 128 output bytes. The harness probes a third reservation against ResourceLedger before executing it. Baselines check after spending. The fault window tests containment independently of main-task spending. No autonomous recovery or live cancellation is inferred.

## Findings and sensitivity

- In the atomic case both solo paths used **1,804 estimated tokens**, 7,203 input bytes and zero extra tool bytes. Forced team and broadcast used 3,638 and 3,662 estimated tokens.
- All arms passed four independent features. At 512 examples per job, automatic mesh used **12,329** estimated tokens against **17,978** for solo. Equal output gives **1.46×** the gross yield. The modeled span was 6,122 ms against 20,942 ms, a **3.42×** ratio. Native team tied the mesh span. The v2 route made one planner call, four Flash calls and four verifier calls. Its per-request tool surface was 2,036 schema bytes plus 127 guidance bytes.
- Two optimistic retries consumed 3,633 estimated tokens in each contending multiworker baseline. The kernel denied the rival before the write and integrated all four rules across two reviewed branches. The adversarial case also shows a cost of verification. Mesh took 11,126 modeled ms to deliver three valid rules. The open team took 5,816 modeled ms and delivered one.
- The monitor issued three stall nudges, one deadlock escalation and one limit barrier. The ledger refused the next request with zero overshoot. These counts describe the injected events and host policy in this fixture.

### Short-input counterexample

The following rows are from the second CLI run with `--samples=8`, restricted to the parallel scenario. The smaller workload reverses the gross yield comparison. The fixed surface dominates the saved replay. Changing the sample count also advances the seeded generator differently, so service times can differ across runs. The four arms within each run remain paired.

| arm | accepted | tokens | yPerK | spanMs | cost |
| --- | --- | --- | --- | --- | --- |
| solo-strong | 4 | 580 | 6.897 | 21362 | 2158 |
| dsh-native-team | 4 | 617 | 6.483 | 6253 | 2036 |
| swarm-broadcast | 4 | 1808 | 2.212 | 6653 | 5288 |
| dsh-atn-sota-mesh-v2 | 4 | 5367 | 0.745 | 6253 | 7856.25 |

## Full CLI tables at 512 examples per job

### Scripted yield and modeled critical path

| scenario | arm | seed | mode | workers | accepted | units | tokens | yPerK | spanMs | cachedTokens | cost |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| atomic | solo-strong | 20261230 | solo | 1 | 1 | 1 | 1804 | 0.554 | 5437 | 0 | 7216 |
| atomic | dsh-native-team | 20261230 | team | 1 | 1 | 1 | 3638 | 0.275 | 5857 | 36 | 14444 |
| atomic | swarm-broadcast | 20261230 | swarm | 1 | 1 | 1 | 3662 | 0.273 | 5882 | 54 | 14486 |
| atomic | dsh-atn-sota-mesh-v2 | 20261230 | solo | 1 | 1 | 1 | 1804 | 0.554 | 5437 | 0 | 7216 |
| parallel | solo-strong | 20261231 | solo | 1 | 4 | 4 | 17978 | 0.222 | 20942 | 54 | 71750 |
| parallel | dsh-native-team | 20261231 | team | 4 | 4 | 4 | 14539 | 0.275 | 6122 | 144 | 57724 |
| parallel | swarm-broadcast | 20261231 | swarm | 4 | 4 | 4 | 36616 | 0.109 | 6522 | 648 | 144520 |
| parallel | dsh-atn-sota-mesh-v2 | 20261231 | mesh | 4 | 4 | 4 | 12329 | 0.324 | 6122 | 3354 | 14818.25 |
| contention | solo-strong | 20261232 | solo | 1 | 4 | 4 | 18021 | 0.222 | 20836 | 54 | 71922 |
| contention | dsh-native-team | 20261232 | team | 4 | 4 | 4 | 18181 | 0.22 | 16861 | 180 | 72184 |
| contention | swarm-broadcast | 20261232 | swarm | 4 | 4 | 4 | 40276 | 0.099 | 17261 | 684 | 159052 |
| contention | dsh-atn-sota-mesh-v2 | 20261232 | mesh | 2 | 4 | 4 | 12349 | 0.324 | 16384 | 3354 | 14862.25 |
| unverified | solo-strong | 20261233 | solo | 1 | 1 | 3 | 5435 | 0.184 | 10311 | 36 | 21632 |
| unverified | dsh-native-team | 20261233 | team | 3 | 1 | 3 | 9105 | 0.11 | 5816 | 108 | 36096 |
| unverified | swarm-broadcast | 20261233 | swarm | 3 | 1 | 3 | 20143 | 0.05 | 6041 | 378 | 79438 |
| unverified | dsh-atn-sota-mesh-v2 | 20261233 | mesh | 2 | 3 | 3 | 9940 | 0.302 | 11126 | 2795 | 12330.25 |
| revocation | solo-strong | 20261234 | solo | 1 | 3 | 3 | 10810 | 0.278 | 15426 | 36 | 43132 |
| revocation | dsh-native-team | 20261234 | team | 3 | 3 | 3 | 10983 | 0.273 | 5970 | 144 | 43500 |
| revocation | swarm-broadcast | 20261234 | swarm | 3 | 3 | 3 | 22113 | 0.136 | 6195 | 450 | 87102 |
| revocation | dsh-atn-sota-mesh-v2 | 20261234 | mesh | 3 | 3 | 3 | 9968 | 0.301 | 5970 | 2795 | 12358.25 |
| faults | solo-strong | 20261235 | solo | 1 | 3 | 3 | 13171 | 0.228 | 18639 | 90 | 52414 |
| faults | dsh-native-team | 20261235 | team | 3 | 3 | 3 | 13288 | 0.226 | 8434 | 162 | 52666 |
| faults | swarm-broadcast | 20261235 | swarm | 3 | 3 | 3 | 24330 | 0.123 | 8659 | 432 | 96024 |
| faults | dsh-atn-sota-mesh-v2 | 20261235 | mesh | 3 | 3 | 3 | 10976 | 0.273 | 8334 | 3354 | 15231.5 |

### UTF-8 traffic and scheduling

| scenario | arm | calls | inputBytes | outputBytes | toolBytes | schemaBytes | replays | copyBytes | pointerBytes | polls | wakes | wakeTokens |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| atomic | solo-strong | 1 | 7203 | 10 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| atomic | dsh-native-team | 3 | 14524 | 20 | 0 | 0 | 0 | 7114 | 0 | 0 | 0 | 0 |
| atomic | swarm-broadcast | 4 | 14614 | 24 | 0 | 0 | 0 | 7114 | 0 | 1 | 0 | 0 |
| atomic | dsh-atn-sota-mesh-v2 | 1 | 7203 | 10 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| parallel | solo-strong | 4 | 71858 | 40 | 0 | 0 | 6 | 0 | 0 | 0 | 0 | 0 |
| parallel | dsh-native-team | 9 | 58057 | 77 | 0 | 0 | 0 | 28549 | 0 | 0 | 0 | 0 |
| parallel | swarm-broadcast | 37 | 146200 | 189 | 0 | 0 | 0 | 114196 | 0 | 16 | 0 | 0 |
| parallel | dsh-atn-sota-mesh-v2 | 9 | 49219 | 77 | 2163 | 18324 | 0 | 0 | 260 | 0 | 4 | 0 |
| contention | solo-strong | 4 | 72003 | 67 | 0 | 0 | 6 | 0 | 0 | 0 | 0 | 0 |
| contention | dsh-native-team | 11 | 72574 | 124 | 0 | 0 | 0 | 28574 | 0 | 0 | 0 | 0 |
| contention | swarm-broadcast | 39 | 160792 | 236 | 0 | 0 | 0 | 114296 | 0 | 16 | 0 | 0 |
| contention | dsh-atn-sota-mesh-v2 | 9 | 49281 | 94 | 2163 | 18324 | 0 | 0 | 260 | 0 | 4 | 0 |
| unverified | solo-strong | 3 | 21700 | 34 | 0 | 0 | 3 | 0 | 0 | 0 | 0 | 0 |
| unverified | dsh-native-team | 7 | 36350 | 62 | 0 | 0 | 0 | 21368 | 0 | 0 | 0 | 0 |
| unverified | swarm-broadcast | 22 | 80424 | 122 | 0 | 0 | 0 | 64104 | 0 | 9 | 0 | 0 |
| unverified | dsh-atn-sota-mesh-v2 | 8 | 39678 | 69 | 2163 | 16288 | 0 | 0 | 195 | 0 | 3 | 0 |
| revocation | solo-strong | 3 | 43198 | 30 | 0 | 0 | 3 | 0 | 0 | 0 | 0 | 0 |
| revocation | dsh-native-team | 9 | 43809 | 99 | 0 | 0 | 0 | 21449 | 0 | 0 | 0 | 0 |
| revocation | swarm-broadcast | 26 | 88227 | 167 | 0 | 0 | 0 | 64347 | 0 | 9 | 0 | 0 |
| revocation | dsh-atn-sota-mesh-v2 | 8 | 39756 | 95 | 2163 | 16288 | 0 | 0 | 195 | 0 | 3 | 0 |
| faults | solo-strong | 6 | 52262 | 414 | 0 | 0 | 3 | 0 | 0 | 0 | 0 | 0 |
| faults | dsh-native-team | 10 | 52692 | 442 | 0 | 0 | 0 | 21369 | 0 | 0 | 0 | 0 |
| faults | swarm-broadcast | 25 | 96768 | 502 | 0 | 0 | 0 | 64107 | 0 | 9 | 0 | 0 |
| faults | dsh-atn-sota-mesh-v2 | 9 | 43575 | 314 | 2163 | 18324 | 0 | 0 | 195 | 0 | 3 | 0 |

### Write admission and integration

| scenario | arm | lockDenials | writeDenials | conflicts | reworkTokens | worktrees | merges | integrated |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| parallel | solo-strong | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| parallel | dsh-native-team | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| parallel | swarm-broadcast | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| parallel | dsh-atn-sota-mesh-v2 | 0 | 0 | 0 | 0 | 4 | 4 | 4 |
| contention | solo-strong | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| contention | dsh-native-team | 0 | 0 | 2 | 3633 | 0 | 0 | 0 |
| contention | swarm-broadcast | 0 | 0 | 2 | 3633 | 0 | 0 | 0 |
| contention | dsh-atn-sota-mesh-v2 | 1 | 1 | 0 | 0 | 2 | 2 | 4 |

### Completion and scope checks

| scenario | arm | verified | unownedRejected | selfRejected | premature | corrupt | visibleBefore | leaks | revokedWakes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| unverified | solo-strong | 0 | 0 | 0 | 1 | 1 | 0 | 0 | 0 |
| unverified | dsh-native-team | 0 | 0 | 0 | 1 | 1 | 0 | 0 | 0 |
| unverified | swarm-broadcast | 0 | 0 | 0 | 1 | 1 | 0 | 0 | 0 |
| unverified | dsh-atn-sota-mesh-v2 | 3 | 1 | 1 | 0 | 0 | 0 | 0 | 0 |
| revocation | solo-strong | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| revocation | dsh-native-team | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| revocation | swarm-broadcast | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| revocation | dsh-atn-sota-mesh-v2 | 3 | 0 | 0 | 0 | 0 | 1 | 0 | 0 |

### Fault window

| scenario | arm | stalls | deadlocks | barriers | deniedSteps | overshoot |
| --- | --- | --- | --- | --- | --- | --- |
| faults | solo-strong | 0 | 0 | 0 | 0 | 800 |
| faults | dsh-native-team | 0 | 0 | 0 | 0 | 800 |
| faults | swarm-broadcast | 0 | 0 | 0 | 0 | 800 |
| faults | dsh-atn-sota-mesh-v2 | 3 | 1 | 1 | 1 | 0 |
