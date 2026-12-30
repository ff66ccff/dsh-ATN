Status: draft (2026-12-30)

# Clean-Slate v3 D1 契约与统一 Lean 4 审计

`feat/sota-v3-d1-lean4` 从 `8240500` 建立，`e73264a` 以 octopus 策略无冲突合并研究、异构路由与拓扑分支。本文按[蓝图](heterogeneous-deepseek-design.md) §1、§4、§5 记录 D1 及主审计的本地结果。独立 worktree 内仅改动两个 Lean 入口、D1 源码与单测，以及本文。

| 验收项 | 本地实测 |
| --- | --- |
| 类型检查、生产构建 | 两项退出码均为 0 |
| D1 单测 | 17 通过，0 失败，0 跳过 |
| Lean 4.36.0 主库 | 24 个构建任务，主入口 fresh 重放通过 |
| 显式定理 | 214 条，其中公开 202 条、私有 12 条 |
| 内核声明 | 10 个定义模块，1,758 个声明，其中 787 条定理含生成项 |
| 可信边界 | 0 个 `sorry`，三条指定 Lean 命令均为 0 警告，公理依赖仅有 `propext`、`Classical.choice`、`Quot.sound` |

## 红灯与修复

| 顺序 | 证据 |
| --- | --- |
| 合并基线 | 类型检查通过，原有 Mesh kernel 单元与集成测试 32/32 通过。仅导入 `Mesh` 后，`#check Mesh.HeterogeneousTokenOpt.network_optimal_iff` 和 `#check Mesh.NetworkTokenTopology.optimal` 均报 `lean.unknownIdentifier`，退出码 1 |
| `1e820a1` | 先提交 D1 测试。缺少 `contracts.ts` 触发 `ERR_MODULE_NOT_FOUND`，测试文件加载失败，退出码 1，尚未运行单项断言 |
| `df1067a` | D1 初版 15/15 通过。两个新模块从主入口可见，统一审计及主库重放通过 |
| `ab24dc3` | 复查时发现两个可复现的漏检。空对象可以冒充授权引用，只有总量的投影可以携带缓存命中率。先提交回归测试，15 通过，2 失败，均报 `Missing expected exception` |
| `32096ff` | 准入时重验指针，投影核对用量和命中率，17/17 通过 |

## D1 调用约定

### 计分与预留

- 先用 `FrozenChecklist.parse` 固定清单、各项与依赖数组。每个版本内 `criterionId` 和 `effectId` 各自唯一，权重为正，依赖必须闭合且无环。宿主在调用前为同一用户效果分配同一 `effectId`，保留旧版本和独立判据。纯函数无法从不同 ID 推断两个成果在语义上是否重合。
- `computeAcceptedYield(criteria, verdicts, nowMs)` 返回已过观察窗的最终权重。每项取一个当前判决，未知或重复项报错。判据、清单和目标版本须匹配。交付时间等于截止时间、观察时长等于窗口时均可通过。已知撤销或回归即使晚于窗口也会清除该项及失效后继的贡献。清单外的消息、步骤、行数与新权重没有计分入口。宿主负责核验独立验收来源、真实交付和回执时间。
- `checkBudgetVector` 对安全非负整数逐维检查已结算、在途、拟申请和未持有必需尾款之和。等于上限可准入，任一维超额返回 `false`，输入无效抛错。预留金额先由宿主向上取整。持久化、原子占用和释放归 D3。

### 三本账

`computeThreeLedgers(attempts, prices)` 的第一个参数使用 `LedgerRun[]`，每行含 `runId, acceptedYield, attempts, toolMicroUsd, computeMicroUsd`。这样零调用运行也可单独贡献一次 Y。宿主从同一范围的最终判决填入 Y，失败或回退后只修订 Y，保留所有调用、工具和计算支出。第二个参数是 `RoutePriceCard[]`，以 `routeId, priceVersion` 唯一配对，同组共享正参考价。

- 尝试用 `attemptId` 去重。终值取代同路由同价格的 `phase: 'stream'` 样本，省略阶段表示终值。重复终值、跨运行复用尝试 ID 或改价续写均报错。真实重试用新 ID。
- U/H/W/O 互斥。推理量只能是 O 的子集。权威总量与明细同时出现时必须吻合。只有总量时保留 T，价格、等价量及相应比率未知。缺失终值或用量记入 `missingUsageCount`，整组未知分母和相应比率返回 `null`，保留独立工具费和计算费。宿主继续持有缺失尝试的预留，不能用预留替代实测。
- 价格单位为美元每百万 token，数值等于每 token 微美元。按十进制累计模型费，汇总后四舍五入到整微美元。等价量使用取整前的模型费除以参考价。全部支出 C 为结算模型费加工具费和计算费。以合计 Y 和合计分母计算比率。T 为零时三个比率均为 `null`，各自分母为零时该比率也为 `null`。
- 覆盖率按有权威总量或完整明细的尝试数除以全部唯一尝试数，零调用时为 1。`deterministicZeroTokenShare` 为无供应商调用且 Y 为正的运行数占全部运行数的比例，空队列取 0。
- §2 合成复算中，增长量 400 时单组和分组分别用 19,200 和 14,300 token，增长量 40 时分别用 9,120 和 9,980。升级概率为 0.25、0.5、0.75 时级联期望为 3,500、5,000、6,500，直接调用为 5,000，最坏级联预留为 8,000。这些是算术夹具，未测真实供应商。

### 候选与侧栏

`CandidateOutput.parse` 负责五种 `kind` 的互斥结构。发现与异议只能给出局部引用和范围。准入用 `parseCandidateOutput(value, owned)`，逐条解析本次调用获准的 `ArtifactRef` 并检查范围，失败抛出 `evidence-not-owned`。指针及范围冻结。宿主须在每次使用时重验身份、版本、摘要和范围，重建授权表。编辑仅是有限文本提案。

Better Sidebar 0.37.0 的拟议命名空间为 `meshv3`。导出的同名 Zod 值提供 `.parse` 与 `.safeParse`。快照含作用域、代次、修订、游标、五面板和条目。帧采用完整授权投影加 `prevCursor`。命中率按同范围 H/(U+H+W) 校验，输入分母为零或缺明细时为 `null`。启动用 `runId: null`、`expectedRev: 0` 和 `args.criteria`。批准绑定 `reviewVersion`，限路由携带去重的 `allowedRoutes`。暂停、恢复、停止、放弃均用空参数对象。

本次仅验证契约和纯函数。连接授权、游标续接、读后批准、白名单只能缩小、执行器隔离、真实 Profile 联通和旧宿主全树保证仍须由后续模块分别验证。未启用生产 Mesh，未运行全仓 `npm test`、真实模型或 Sidebar 挂载测试。

## Lean 审计口径

`Mesh.lean` 增加两个导入。`Audit.lean` 按定义模块扫描所有声明，拒绝项目自设公理和白名单之外的传递依赖。按模块和名称检查异构路由 31 条、拓扑 67 条公开定理，并在独立作用域运行拓扑算例。显式定理按有源码位置且非结构投影的定理统计。独立扫描 `formal/Mesh/*.lean` 的具名定理声明得到相同的 214 条，其中 12 条带 `private`。主入口和审计的匿名算例不计入这一数量。对主入口、主审计和模块源码搜索 `sorry`、`sorryAx`、`admit` 命中 0 次。

## 验证输出

依赖安装使用系统 Node 24.19.0、npm 11.17.0。安装报告 3 项高危告警，未执行自动修复，未修改清单或锁文件。类型检查、单测与构建使用本机缓存的 Node 24.24.0，满足项目引擎范围。Lean 在 `formal/` 内使用工具链 4.36.0 和 Lake 5.0.0。以下保留验收命令的实际输出，统一换行并省略首尾空行。

<details>
<summary><code>npm ci --ignore-scripts --loglevel=error</code>（退出码 0）</summary>

```text
added 187 packages, and audited 188 packages in 30s

19 packages are looking for funding
  run `npm fund` for details

3 high severity vulnerabilities

To address all issues (including breaking changes), run:
  npm audit fix --force

Run `npm audit` for details.
```

</details>

<details>
<summary><code>npm run typecheck</code>（退出码 0）</summary>

```text
> dsh-atn@1.0.0-alpha.1 typecheck
> tsc -p tsconfig.json --noEmit && tsc -p tsconfig.client-test.json
```

</details>

<details>
<summary><code>node --import tsx/esm --test tests/unit/mesh/v3/contracts.test.ts</code>（退出码 0）</summary>

```text
✔ the frozen checklist rejects duplicate credit, split effects and post-hoc steps (4.1562ms)
✔ criteria require positive finite weights, one version and an acyclic closed graph (0.8653ms)
✔ only an independent verdict for the correct version and on-time delivery survives the window (0.5784ms)
✔ reverts, regressions and missing prerequisites invalidate all descendants in any order (0.6105ms)
✔ three ledgers use disjoint token buckets, keep reasoning inside output and retain reverted spend (4.1679ms)
✔ price versions, retries and stream replacement settle once, with rounding only after aggregation (0.9254ms)
✔ missing and stream-only usage suppress unknown totals but retain coverage and independent charges (0.3936ms)
✔ deterministic delivery enters the pooled numerator and zero denominators yield N/A (0.2637ms)
✔ negative, non-finite, unsafe and incomplete measurements are never silently normalized (0.8418ms)
✔ §2 split and escalation examples reverse direction at equal yield (1.0431ms)
✔ all three budget coordinates include existing holds and the unheld tail exactly once (1.0032ms)
✔ five bounded, mutually exclusive output shapes reject raw claims and nested unknown fields (2.6782ms)
✔ only invocation-local evidence within the authorized immutable pointer range is accepted (0.7536ms)
✔ an unvalidated ownership entry cannot confer evidence rights (0.3354ms)
✔ meshv3 snapshots and frames enforce five strict, bounded, scope-safe panels (4.4453ms)
✔ authoritative totals without details cannot supply cache share or priced ratios (0.357ms)
✔ typed control arguments bind start, approval and route restriction to the operation and revision (2.6333ms)
ℹ tests 17
ℹ suites 0
ℹ pass 17
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 332.9191
```

</details>

<details>
<summary><code>npm run build</code>（退出码 0）</summary>

```text
> dsh-atn@1.0.0-alpha.1 build
> node scripts/clean-build.mjs && tsc -p tsconfig.build.json && node scripts/build-client.mjs


  lib\client.js  614.4kb

Done in 63ms
```

</details>

<details>
<summary><code>lake build</code>（退出码 0）</summary>

```text
Build completed successfully (24 jobs).
```

</details>

<details>
<summary><code>lake env leanchecker --fresh --verbose Mesh</code>（退出码 0）</summary>

```text
replaying Mesh with --fresh
```

</details>

<details>
<summary><code>lake env lean -DautoImplicit=false -DwarningAsError=true Audit.lean</code>（退出码 0）</summary>

```text
Mesh.Admission.allowed_iff  #[propext]
Mesh.Admission.approved_publishes  #[propext]
Mesh.Admission.denied_iff_unchanged  #[propext, Quot.sound]
Mesh.Admission.early_witness  #[propext, Quot.sound]
Mesh.Admission.erase_refusals  #[propext]
Mesh.Admission.mismatch  #[propext, Quot.sound]
Mesh.Admission.publication_frontier  #[propext]
Mesh.Admission.rechunk  #[propext]
Mesh.Admission.refute_unconditional  #[propext]
Mesh.Admission.unowned  #[propext]
Mesh.Boundary.factor  #[propext]
Mesh.Boundary.framing_noninterference  #[propext]
Mesh.Boundary.missing_anywhere  #[propext]
Mesh.Boundary.positive_control  #[propext]
Mesh.Boundary.refute_secret_framing  #[]
Mesh.Boundary.split_claim  #[propext, Quot.sound]
Mesh.Collaboration.bounds_step  #[propext, Classical.choice, Quot.sound]
Mesh.Collaboration.capability_frontier  #[propext, Classical.choice, Quot.sound]
Mesh.Collaboration.delivered_address  #[propext]
Mesh.Collaboration.fresh_only  #[]
Mesh.Collaboration.merged_history  #[]
Mesh.Collaboration.necessary  #[propext, Classical.choice, Quot.sound]
Mesh.Collaboration.no_content  #[propext, Classical.choice, Quot.sound]
Mesh.Collaboration.plan_length  #[]
Mesh.Collaboration.plan_solves  #[propext, Classical.choice, Quot.sound]
Mesh.Collaboration.progress_step  #[propext, Quot.sound]
Mesh.Collaboration.public_message  #[]
Mesh.Collaboration.reachable_bounds  #[propext, Classical.choice, Quot.sound]
Mesh.Collaboration.roundtrip  #[]
Mesh.Collaboration.score_bound  #[propext, Quot.sound]
Mesh.Collaboration.score_step  #[propext, Quot.sound]
Mesh.Collaboration.shortest  #[propext, Quot.sound]
Mesh.Collaboration.unpack_history  #[]
Mesh.Comparison.adaptive_gap  #[propext, Classical.choice, Quot.sound]
Mesh.Comparison.c3_contact  #[propext, Classical.choice, Quot.sound]
Mesh.Comparison.c3_isolated  #[propext, Classical.choice, Quot.sound]
Mesh.Comparison.closed_suffix  #[propext, Quot.sound]
Mesh.Comparison.cut  #[]
Mesh.Comparison.fetch_iff  #[propext]
Mesh.Comparison.filtered_iff  #[propext, Quot.sound]
Mesh.Comparison.isolated_iff  #[propext, Classical.choice, Quot.sound]
Mesh.Comparison.last_slot  #[propext, Quot.sound]
Mesh.Comparison.lead_only  #[propext, Classical.choice, Quot.sound]
Mesh.Comparison.peer_parity  #[propext]
Mesh.Comparison.project  #[propext, Quot.sound]
Mesh.Comparison.read_safety  #[propext, Quot.sound]
Mesh.Comparison.redacted_tie  #[propext, Classical.choice, Quot.sound]
Mesh.Comparison.refute_latest  #[]
Mesh.Comparison.revoked  #[]
Mesh.Comparison.roster_iff  #[propext, Classical.choice, Quot.sound]
Mesh.Comparison.star_minimum  #[propext]
Mesh.Comparison.verifier_and_witness  #[propext, Classical.choice, Quot.sound]
Mesh.Comparison.workflow_tie  #[]
Mesh.HeterogeneousTokenOpt.avoidable_waste  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.cascade_beats_both_iff  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.cascade_requires_uplift  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.decorrelated_gain  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.escalation_threshold  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.excess_overhead  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.fanout_loss_iff  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.fleet_optimum  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.heterogeneous_strict  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.independent_fanout_loss  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.kernel_gain  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.maximize_spec  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.mixed_strict  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.mixture_bound  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.network_optimal_iff  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.no_free_cascade  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.optimal_policy  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.optimal_price_iff  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.policy_loss_iff  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.precision_gain  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.prefix_gain  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.prefix_monotone  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.prefix_multiplier  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.rate_le_iff  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.rate_lt_iff  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.ratio_partition_optimal  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.refute_ratio_partition  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.routing_optimal_iff  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.strong_optimal_iff  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.tier_switch_iff  #[propext, Classical.choice, Quot.sound]
Mesh.HeterogeneousTokenOpt.verifier_bound_iff  #[propext, Classical.choice, Quot.sound]
Mesh.HostBoundary.attainable_iff  #[propext, Classical.choice, Quot.sound]
Mesh.HostBoundary.boundary_iff  #[propext, Classical.choice, Quot.sound]
Mesh.HostBoundary.commit_iff  #[propext, Classical.choice, Quot.sound]
Mesh.HostBoundary.conflict  #[propext]
Mesh.HostBoundary.early_example  #[propext, Classical.choice, Quot.sound]
Mesh.HostBoundary.hidden_iff  #[propext, Classical.choice, Quot.sound]
Mesh.HostBoundary.install_once  #[propext, Classical.choice, Quot.sound]
Mesh.HostBoundary.irreversible_tool  #[propext, Classical.choice, Quot.sound]
Mesh.HostBoundary.late_only  #[propext, Classical.choice, Quot.sound]
Mesh.HostBoundary.maximum  #[propext, Classical.choice, Quot.sound]
Mesh.HostBoundary.minimal_example  #[propext, Classical.choice, Quot.sound]
Mesh.HostBoundary.open_frontier  #[propext, Classical.choice, Quot.sound]
Mesh.HostBoundary.private_prefix  #[propext, Classical.choice, Quot.sound]
Mesh.HostBoundary.publish_after  #[propext, Classical.choice, Quot.sound]
Mesh.HostBoundary.queued_commit  #[propext, Classical.choice, Quot.sound]
Mesh.HostBoundary.reject  #[propext]
Mesh.HostBoundary.rejected_pair  #[propext, Classical.choice, Quot.sound]
Mesh.HostBoundary.rejection_iff  #[propext, Classical.choice, Quot.sound]
Mesh.HostBoundary.strict_iff  #[propext, Classical.choice, Quot.sound]
Mesh.HostBoundary.visible_append  #[propext, Classical.choice, Quot.sound]
Mesh.HostBoundary.witness  #[propext, Classical.choice, Quot.sound]
Mesh.Information.collect_run  #[propext]
Mesh.Information.content_needed  #[propext, Classical.choice, Quot.sound]
Mesh.Information.least_authority  #[propext]
Mesh.Information.maximal_intersection  #[propext]
Mesh.Information.noninterference  #[propext, Quot.sound]
Mesh.Information.owned  #[propext, Quot.sound]
Mesh.Information.pointer_only  #[propext, Quot.sound]
Mesh.Information.refute_global_dependence  #[propext, Quot.sound]
Mesh.Information.refute_unfiltered_count  #[propext, Quot.sound]
Mesh.Information.same_observations  #[propext, Quot.sound]
Mesh.Information.sensitive_bound  #[propext, Classical.choice, Quot.sound]
Mesh.Information.stable  #[propext, Quot.sound]
Mesh.Information.vector_attained  #[propext, Quot.sound]
Mesh.Information.vector_bound  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.argmin_spec  #[propext, Quot.sound]
Mesh.NetworkTokenTopology.batch_floor  #[propext, Quot.sound]
Mesh.NetworkTokenTopology.best_chunks_spec  #[propext, Quot.sound]
Mesh.NetworkTokenTopology.better  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.bill_identity  #[propext, Quot.sound]
Mesh.NetworkTokenTopology.bounded_beats_clique  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.byte_delta  #[]
Mesh.NetworkTokenTopology.cache_reversal  #[]
Mesh.NetworkTokenTopology.cached_crossover  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.cached_surface  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.cached_tail  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.cap_attained  #[propext]
Mesh.NetworkTokenTopology.ceilLogTwo_iff  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.choose_cost  #[propext, Quot.sound]
Mesh.NetworkTokenTopology.chunk_floor  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.clique_loss  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.clique_quadratic  #[propext, Quot.sound]
Mesh.NetworkTokenTopology.coordination_cap  #[propext, Quot.sound]
Mesh.NetworkTokenTopology.copy_lower_bound  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.crossover_iff  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.diameter_bound  #[propext, Quot.sound]
Mesh.NetworkTokenTopology.digit_walk  #[propext, Quot.sound]
Mesh.NetworkTokenTopology.direct_beats_pointer  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.disc_identity  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.exclusive  #[]
Mesh.NetworkTokenTopology.flat_replay  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.free_hits  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.full_price  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.hub_transit  #[propext, Quot.sound]
Mesh.NetworkTokenTopology.kv_break_even  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.lease_better  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.lease_expected_rate  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.legacy_loss  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.logarithmic_diameter  #[propext, Quot.sound]
Mesh.NetworkTokenTopology.maximizer_iff  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.mesh_lt_iff  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.mesh_rate_iff  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.mixed_optimum  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.naive_team_loss  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.no_worse  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.optimal  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.output_iff  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.pointer_iff  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.pointer_saving  #[propext, Quot.sound]
Mesh.NetworkTokenTopology.rate_iff  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.refute_degree_only  #[propext, Quot.sound]
Mesh.NetworkTokenTopology.saved_positive_iff  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.single_session_free_hits  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.singleton_optimal  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.sleep_saving  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.slots_bound  #[propext, Quot.sound]
Mesh.NetworkTokenTopology.smaller_surface  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.solo_append  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.solo_closed  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.solo_lt_iff  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.solo_one  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.solo_small  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.split_iff  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.sqrt_lt_iff  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.square_gap  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.swarm_loss  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.team_loss_iff  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.traffic_min  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.tree_path  #[propext, Quot.sound]
Mesh.NetworkTokenTopology.twice_solo  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.uniform_iff  #[propext, Classical.choice, Quot.sound]
Mesh.NetworkTokenTopology.upper_root  #[propext, Classical.choice, Quot.sound]
Mesh.Resources.at_most_once  #[propext, Classical.choice, Quot.sound]
Mesh.Resources.billed_not_rollback  #[propext, Quot.sound]
Mesh.Resources.lost_receipt  #[propext, Quot.sound]
Mesh.Resources.one_after_stop  #[propext]
Mesh.Resources.preserve  #[propext, Quot.sound]
Mesh.Resources.robust_iff_fits  #[]
Mesh.Resources.root_safety  #[propext, Quot.sound]
Mesh.Resources.silent  #[propext]
Mesh.Resources.stale_snapshot  #[propext, Classical.choice, Quot.sound]
Mesh.Resources.stop_barrier  #[propext]
Mesh.Resources.stopped_can_stall  #[propext, Quot.sound]
Mesh.Routing.direct  #[propext]
Mesh.Routing.distance_bound  #[propext, Quot.sound]
Mesh.Routing.path_minimum  #[propext, Quot.sound]
Mesh.Routing.relay_works  #[propext]
Mesh.Routing.shortcut  #[propext, Quot.sound]
_private.Mesh.HeterogeneousTokenOpt.0.Mesh.HeterogeneousTokenOpt.loses_at_optimum  #[propext, Classical.choice, Quot.sound]
_private.Mesh.HeterogeneousTokenOpt.0.Mesh.HeterogeneousTokenOpt.margin_plus  #[propext, Classical.choice, Quot.sound]
_private.Mesh.HeterogeneousTokenOpt.0.Mesh.HeterogeneousTokenOpt.margin_self  #[propext, Classical.choice, Quot.sound]
_private.Mesh.HeterogeneousTokenOpt.0.Mesh.HeterogeneousTokenOpt.more_mem  #[propext, Classical.choice, Quot.sound]
_private.Mesh.HeterogeneousTokenOpt.0.Mesh.HeterogeneousTokenOpt.pick_spec  #[propext, Classical.choice, Quot.sound]
_private.Mesh.HeterogeneousTokenOpt.0.Mesh.HeterogeneousTokenOpt.price_le_rate  #[propext, Classical.choice, Quot.sound]
_private.Mesh.HeterogeneousTokenOpt.0.Mesh.HeterogeneousTokenOpt.priced_mem  #[propext, Classical.choice, Quot.sound]
_private.Mesh.HeterogeneousTokenOpt.0.Mesh.HeterogeneousTokenOpt.rate_le_price  #[propext, Classical.choice, Quot.sound]
_private.Mesh.HeterogeneousTokenOpt.0.Mesh.HeterogeneousTokenOpt.run_mem  #[propext, Classical.choice, Quot.sound]
_private.Mesh.HeterogeneousTokenOpt.0.Mesh.HeterogeneousTokenOpt.same_cost  #[propext, Classical.choice, Quot.sound]
_private.Mesh.HeterogeneousTokenOpt.0.Mesh.HeterogeneousTokenOpt.separable  #[propext, Classical.choice, Quot.sound]
_private.Mesh.HeterogeneousTokenOpt.0.Mesh.HeterogeneousTokenOpt.strict_union_bound  #[propext, Classical.choice, Quot.sound]
214 explicit theorems (12 private), 787 including generated theorems.
Audited 1758 declarations in [Mesh.HostBoundary,
 Mesh.HeterogeneousTokenOpt,
 Mesh.Boundary,
 Mesh.Admission,
 Mesh.Resources,
 Mesh.Comparison,
 Mesh.NetworkTokenTopology,
 Mesh.Collaboration,
 Mesh.Information,
 Mesh.Routing]. Axiom dependencies [propext, Quot.sound, Classical.choice].
```

</details>

### 补充内核重放

另行尝试一次向 `--fresh` 传入多个模块时，工具报 `--fresh flag is only valid when specifying a single module`，退出码 1。改为逐个指定新增模块后，两次独立重放均成功。

<details>
<summary><code>lake env leanchecker --fresh --verbose Mesh.HeterogeneousTokenOpt</code>（退出码 0）</summary>

```text
replaying Mesh.HeterogeneousTokenOpt with --fresh
```

</details>

<details>
<summary><code>lake env leanchecker --fresh --verbose Mesh.NetworkTokenTopology</code>（退出码 0）</summary>

```text
replaying Mesh.NetworkTokenTopology with --fresh
```

</details>
