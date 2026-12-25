# Autonomous Mesh 交接单

## 1. 总目标与验收

**生产 Mesh 保持关闭。** 本单以 `origin/feat/autonomous-mesh@834bab2` 为准（2026-12-26 07:02:30，UTC+8）。主集成树为 `E:\dsh-ATN`。本文单独交付于 `E:\dsh-ATN-docs-reconcile` 的 `feat/mesh-handoff-snapshot-20261226`，快照时尚未合入主线。

在 DeepSeek Harness（DSH）与 Better Sidebar 上实现自治协作插件。先覆盖单宿主、同根、本地派生、只读调查。强模型可独立完成，也可自主选择拓扑、委派、协商、任务板和收敛时机。复用原生 Agent、Session、收件箱和 Team。`query / contact / record` 是候选命令面，工具数由对照实验决定。

- **安全验收**按 [设计 AC1–AC8](docs/specs/autonomous-mesh/design.md)、[技术规格](docs/specs/autonomous-mesh/spec.md) 和 [T1–T6](docs/specs/autonomous-mesh/tasks.md) 执行。用 Lean 4 说明模型内条件，再在固定 DSH、插件、Sidebar 组合上验证正常提交、无痕拒绝、授权与撤权、全树硬预算与停止、可靠恢复及真实挂载。必测项缺证或出现越权、重复效果、拒绝留痕均阻止启用。
- **收益验收**按 T6 预注册等预算的强模型留出集。M5 对原生 Team（N）和强单人（S）的反例题通过率差下界均须严格大于 5 个百分点，两项每成功成本比上界均 ≤ 1.15，串行题 M5−S 下界 ≥ −3 个百分点。五项用配对簇重采样的 99% 区间。`stats.ts` 的 v2 `retain` 允许增益点估计 ≥ 5 且下界 > 0，须另核 `canClaimFivePoints` 和全部硬门。离线模拟不能证明真实收益。

## 2. 主分支已完成文件与提交

表中列出**主线提交**。未注明目录的规格文件均在 [docs/specs/autonomous-mesh/](docs/specs/autonomous-mesh/)。设计、规格和任务首行均为 `Status: draft (2026-12-25)`。报告内的原工作分支 SHA 与摘入主线后的 SHA 可能不同。

| 范围 | 已合入的文件与证据 | 关键提交（按先后） |
|---|---|---|
| 设计、宿主契约与安全 | `research.md`、`design.md`、`spec.md`、`tasks.md`、`review.md`、`dsh-host-requirements.md`、`safety-privacy-model.md` | `a0b5882`、`62f4879`、`a966530`、`7ec780f`、`642e9e0`、`945f911`、`03eef82` |
| Lean 与 T1 宿主反例 | `formal/Mesh/*.lean`、`formal/Audit.lean`、`theory.md`、`theory-host-boundary.md`。`tests/integration/mesh/{kernel,admission.test}.ts`、`t1-admission.md`。显式单步无工具 POC 只归档 `upstream-patches/dsh-atomic-turn.patch` 和 `dsh-atomic-boundary-poc.md` | T1 `bb519b3`、`2083283`、`8f4b152`。证明与报告 `8c6e8db` 至 `147c653`、`77ecc3b`、`f8c1208`。补丁 `9b441bf` |
| T2 直联与授权 | `src/mesh/{index,runtime}.ts`、`tests/integration/mesh/{peer-kernel,peers.test}.ts`、`t2-report.md`、[独立复核](docs/specs/autonomous-mesh/t2-review.md) | `5f0567e` → `a4b894b` → `3918dfe`、`1b6cbd4` |
| T3 邀请、停止与资源 | `src/mesh/runtime.ts`、`tests/integration/mesh/{limits,stop}.test.ts`、`t3-report.md`。独立账本 `src/mesh/ledger/index.ts` 与 `tests/unit/mesh/ledger.test.ts` | `4faae6f` → `fd93688`、`1b0b49a`、`5273529` → `5ab37f2`、`003ed93`。账本 `77cd4d0` → `a6becb6` |
| T4 Team 模式与任务交接 | `src/mesh/dsh/team.ts`、`tests/integration/mesh/{team-kernel,team.test}.ts`、[T4 报告](docs/specs/autonomous-mesh/t4-report.md)。隔离桥按调用者过滤，CAS 绑定已检查版本 | `d58d4cc` → `65490be`、`950269b` → `7faa4a4`、`5ca2ec1`、`2caa732` |
| T5 只读观察 | `src/client/mesh/{MeshSidebar,index}.tsx`、`src/client/index.tsx`、`tests/client/mesh-sidebar.test.tsx`、`tests/client/mesh/`、`tests/integration/mesh/observer*.ts`、`t5-report.md` | `7c515e9` → `bb47499`、`ba86564` → `13c7f67`、`8adc1c5` → `84896c6`、`0195aea`、`002eac4` |
| Custody 与出站清单 | `src/mesh/custody/guard.ts`、`tests/unit/mesh/custody*.test.ts`、[guard 报告](custody-guard-report.md)。`egress-map.json`、`scripts/verify-mesh-egress.mjs`、[出站报告](docs/specs/autonomous-mesh/egress-map-report.md) | `a488163` → `c233cf7`、`3b06885` → `5c87371`。地图 `634ba5a` → `18121c0`、`95528dc` → `fd33679`、`8d2beb5` → `c349a2f`、`d46255b` |
| 回执与恢复 | `src/mesh/receipts.ts`、`tests/unit/mesh/receipts.test.ts`、[回执报告](docs/specs/autonomous-mesh/receipt-journal-report.md)。单写者持有完整日志时同键最多发放一次派发许可 | `8ddfa49` → `c37e030`、`a643230` → `ea66958`、`3cbc4df` |
| T6 计划、计价与离线驱动 | [experiments/mesh/](experiments/mesh/README.md) 下的 `plan.ts`、`stats.ts`、`corpus/`、`run.ts`、`preflight.ts`、`plan.v2.example.json`、`preflight.example.json`、`driver.ts`、`simulate.ts`、`stubs.ts` 及 `tests/unit/mesh/` 对应用例 | v1 `b3c7871` → `e0d0bf2`，v2 `5de47ff` → `a960c92`，题库 `d89456c` → `2f1e580`，计价 `bd503c1` → `f7f1904` → `7b701a6`，驱动 `fd9cf0e`、`7ee29fe` → `cde719a` |
| 上下文计量 | `src/mesh/context-meter.ts`、`src/mesh/index.ts`、`src/index.ts`、`tests/fixtures/mesh/context-*.json`、`tests/unit/mesh/context-meter.test.ts`。按轨迹计量 UTF-8 字节，未调用真实分词器 | `77a82b1` → `2d96da6` |
| 原子轮独立审查 | [dsh-atomic-turn-review.md](docs/specs/autonomous-mesh/dsh-atomic-turn-review.md) 对照签入补丁、上游实验分支和原生 T1。只新增审查文档 | `834bab2` |
| 文档校准 | `AGENTS.md`、`README.md`、`docs/README.md`、`docs/architecture/README.md` | `8183b3b`、`0dacdf7` |

## 3. 实测结果与未验证项

Windows、Node 24.19.0。`834bab2` 相对 `2d96da6` 只新增上表的原子轮审查，以下沿用实际受测提交。各组有重叠，不累加。**`2d96da6` 的 Mesh 集成套件实跑 53/63，10 失败、0 跳过，退出 1。** 本工作树先在 `7b701a6` 分组运行，再在 `cde719a`、`2d96da6` 串行复核整组，失败集合一致。

| 完整切片 | 通过 / 总数 | 失败或适用范围 |
|---|---:|---|
| T1 `admission` | 1/4 | 已读对照通过。未读正文、仅工具引用及组合响应均无法无痕拒绝 |
| T2 `peers + recovery` | 10/13 | 3 项原生对照、7 项适配器通过。未读发送留痕、冷恢复撤权仍入箱、旧正文再入模型。按 `t2-review.md` 保留插件责任及原断言差异 |
| T3 `limits + stop` | 7/8 | 7 项邀请限制通过。停止后迟到的 `root.wake()` 仍启动新请求 |
| **T4 `team`** | **15/18** | **3 个宿主红灯**。① 异步查找受派成员期间关板，仍追加改派事件。② 关板后原生投影、缓存及恢复读取仍含任务正文。③ 关板及恢复后模型历史重放旧工具结果。15/15 仅为排除宿主断言的子集 |
| T5 `observer` | 20/20 | 服务端授权夹具。原生历史分页、固定游标重读、follow 首帧和真实 Web 挂载仍待验收 |

| 其他核验 | 结果 | 证据范围 |
|---|---|---|
| custody guard | **22/22** | `2d96da6` 本树复跑，`tests/unit/mesh/custody*.test.ts`。覆盖受控流、历史、诊断和解析 |
| 旧保护 | **29/29** | `2d96da6` 本树复跑，`tests/integration/{fixed-context,information-boundary}.test.ts` |
| egress | **23/23** | `d46255b` 主线记录及出站报告。本树未访问外部检出，未复跑该项。77 个出口中 21 个有失败证据、47 个仅静态、9 个未验证。校验器通过只支持清单与锚点一致 |
| receipts | **19/19** | `2d96da6` 本树复跑，`tests/unit/mesh/receipts.test.ts`。未验证真实磁盘断电或宿主原子提交 |
| preflight / bench | **25/25** | `2d96da6` 本树复跑 `preflight + plan + stats`。单独的 `v2.test.ts` 另跑 **10/10** |
| 离线驱动与题库 | **52/52** | `2d96da6` 本树复跑 `driver + corpus + preflight + plan + stats`，包含上述 25 项。使用合成题和脚本驱动 |
| 上下文计量 | **44/44** | `2d96da6` 本树复跑 `tests/unit/mesh/context-meter.test.ts` |
| 类型 / 构建 | **均通过** | `2d96da6` 本树 `npm run typecheck` 退出 0。主线集成记录中 `npm run typecheck`、`npm run build` 均退出 0，本树未重建产物 |
| 客户端 / Lean | 分阶段记录 | `002eac4` 集成客户端 143 通过、2 跳过。`f8c1208` 第二轮 Lean 新增 21 条定理、审计 938 个声明，构建和重放通过，无 `sorry` 或自定义公理。均未在本树复跑 |

**复现**　先确认根依赖已就绪。独立夹具必须解析 DSH `0.4.0-alpha.1`。本树最初缺该包，回落到根 `0.2.3-alpha.4` 时 `wake` 和 `getProjections` 报 TS2339。按夹具锁离线安装后类型检查通过。下列命令在仓库根分别执行，保留集成命令的非零退出码。

```powershell
npm ci --ignore-scripts --offline --no-audit --no-fund --prefix tests/integration/mesh
node --import tsx/esm --test --test-concurrency=1 "tests/integration/mesh/*.test.ts"
node --import tsx/esm --test tests/integration/mesh/team.test.ts
node --import tsx/esm --test "tests/unit/mesh/custody*.test.ts"
node --import tsx/esm --test tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts
node --import tsx/esm --test tests/unit/mesh/receipts.test.ts
node --import tsx/esm --test tests/unit/mesh/preflight.test.ts tests/unit/mesh/plan.test.ts tests/unit/mesh/stats.test.ts
node --import tsx/esm --test tests/unit/mesh/driver.test.ts tests/unit/mesh/corpus.test.ts tests/unit/mesh/preflight.test.ts tests/unit/mesh/plan.test.ts tests/unit/mesh/stats.test.ts
node --import tsx/esm --test tests/unit/mesh/v2.test.ts
node --import tsx/esm --test tests/unit/mesh/context-meter.test.ts
npm run typecheck
npm run build
```

夹具首次安装若无缓存，去掉 `--offline`。复测 egress 时令 `MESH_UPSTREAM_DIR` 指向含 `deepseek-harness@e018ed8b99` 与 `DSH-better-sidebar@3116c5f3` 两个固定检出的父目录，再跑 `node --test scripts/verify-mesh-egress.mjs`。

**本基线尚无验收结论**　根目录全新 `npm ci --ignore-scripts`、全量 `npm test`、`npm run pack:tarball`、`npm run verify:sidebar`（需精确 `SIDEBAR_PACKAGE_DIR`）、`npm run smoke:profile`、真实 Sidebar 0.36 注册与卸载、真实模型 T6 均无本基线通过记录，T6 尚未实跑。真实付费运行须另有明确预算。不得用旧全量结果、模拟费用或其他分支的 Profile 证据代签。

## 4. 未完成事项与第一条指令

**接手第一条指令**　在自己的独立工作树执行 `git fetch origin`，随后执行下列只读核对。用 `ff66ccff` 恢复现场，读 `AGENTS.md`，用 `list_threads` 复核本节线程。确认集成人和分支最新状态后，再用 `ff-review` 审查候选提交。

```powershell
git status --short --branch
git log -12 --oneline --decorate origin/feat/autonomous-mesh
git worktree list --porcelain
git log --left-right --cherry-pick --oneline origin/feat/autonomous-mesh...feat/mesh-t2-rebalance
```

1. **优先核对 T2 与 T4 共用夹具。** 旧 `feat/mesh-t2-remediation@e320df3` 的 21/24 属于分支复跑。摘入时 `tests/integration/mesh/peer-kernel.ts` 与 T4 冲突，已中止。保留旧分支，等 `feat/mesh-t2-rebalance` 同时保留双方断言后复跑 T2、完整 T4、旧保护和类型检查。核对受众、身份代次、结构化读取授权、取消传播与历史再注入。
2. **另查账本集成冲突。** `feat/mesh-runtime-ledger@742be53` 的首个红灯提交 `3b9b6b5` 也与 T4 的 `peer-kernel.ts` 冲突，主线已中止摘入。等待 `feat/mesh-runtime-ledger-rebalance`，与 T2 分开审查，后合入的一方须复跑双方用例及 T3/T4。
3. **检查插件接线。** 分别核对协议与一致性、guard、账本与生命周期、回执 WAL、观察服务与 UI。每项先看红灯、实现、报告及工作树差异，再从最新主线验证。上游 POC 独立审查，补丁与主线能力分开记账。
4. **串行合入。** 仅由指定集成人写主集成树。按红灯到修复顺序逐片摘入，复跑相关完整切片、旧保护、类型、构建和 `git diff --check`，涉及前端或证明时加跑客户端或 Lean。保留失败样本，普通推送后核对远端 SHA。T6 先验证离线计费和运行上限，再决定是否满足实跑条件。

**活跃线程与待合入分支**　按 `list_threads` 与 `git worktree list --porcelain` 在快照时交叉核对。前两行是调度和本文，其余是仍在处理的分支。短 SHA 只标当时工作树 HEAD，可能仍在起点或红灯提交，不含未提交内容。上游路径按线程任务记录列出，本次未访问其他工作树。

| 工作 | 活跃线程 ID | 工作树 | 分支与当时 HEAD |
|---|---|---|---|
| 主集成与调度 | `01a2ae96-e405-7520-be53-f447cd10ee12` | `E:\dsh-ATN` | `feat/autonomous-mesh` |
| 本次交接 | `01a2af4a-7a36-7f81-b78d-21d1734d0920` | `E:\dsh-ATN-docs-reconcile` | `feat/mesh-handoff-snapshot-20261226` |
| T2 与 T4 夹具协调 | `01a2af3d-20d5-7621-975d-6b9d3fce18e8` | `E:\dsh-ATN-t2-remediation` | `feat/mesh-t2-rebalance` @ `db06b2f` |
| guard 实际入口 | `01a2af3b-a278-76f1-b462-1dd95808285e` | `E:\dsh-ATN-custody` | `feat/mesh-custody-wiring` @ `5c87371` |
| 三命令线协议 | `01a2af3b-a8cd-79b3-96c6-1794025a3cb3` | `E:\dsh-ATN-wire` | `feat/mesh-protocol-wire` @ `ddcc031` |
| 独立适配器契约 | `01a2af3a-6862-7083-9957-445a5d08d989` | `E:\dsh-ATN-conformance` | `feat/mesh-conformance` @ `c41e0b3` |
| 全树资源预留 | `01a2af3e-f1ac-7c41-b227-84bc9acaf60a` | `E:\dsh-ATN-runtime-ledger` | `feat/mesh-runtime-ledger-rebalance` @ `834bab2` |
| 停止与生命周期 | `01a2af4a-8bb6-72c2-9f3e-a8a875ce3a63` | `E:\dsh-ATN-lifecycle` | `feat/mesh-lifecycle` @ `2645a98` |
| 回执落盘 | `01a2af6e-f3d5-7a82-a26c-e9690ae77872` | `E:\dsh-ATN-receipts` | `feat/mesh-receipt-wal` @ `0cf1cfb` |
| 观察服务授权 | `01a2af3b-9f15-7483-80b0-bb1298bf793c` | `E:\dsh-ATN-observer` | `feat/mesh-observer-service` @ `6cd2522` |
| UI 与观察源 | `01a2af3a-04c8-7121-98d8-6be191a6e1bc` | `E:\dsh-ATN-ui-remote` | `feat/mesh-ui-remote` @ `02fb414` |
| Sidebar 0.36 | `01a2af56-72d1-7e61-b31f-6741d76245af` | `E:\dsh-ATN-sidebar-adapter` | `feat/sidebar-036-adapter` @ `6332a45` |
| 驱动执行前预检 | `01a2af6e-f77a-7c32-9988-d69915bd865a` | `E:\dsh-ATN-driver` | `feat/mesh-driver-preflight` @ `f9428ec` |
| 拓扑模拟 | `01a2af1f-508a-70e3-9669-f546c182555f` | `E:\dsh-ATN-topology` | `feat/mesh-topology-sim` @ `ddb4004` |
| 发布验证脚本 | `01a2af1f-530b-7160-aa04-116c4afa0436` | `E:\dsh-ATN-verify` | `feat/mesh-verify-release` @ `ee79fa9` |
| 原子轮报告已合，续查公开接口 | `01a2af38-f2e5-7eb0-b9aa-8ea3226e5cd6` | `E:\dsh-ATN-poc-review` | `feat/dsh-atomic-poc-review` @ `12440fb` |
| 撤权同步复核 | `01a2af45-642f-7701-91a2-8e827fe80ad3` | `E:\dsh-ATN-revocation-doc` | `feat/dsh-revocation-poc` @ `27655cc` <br>另有 `E:\deepseek-harness-revocation` / `codex/revocation-admission-poc` |
| 历史与 follow | `01a2af4a-85e8-7702-b47e-661e9d84727c` | `E:\dsh-ATN-history-doc` | `feat/dsh-history-authorization-poc` @ `7b701a6` <br>另有 `E:\deepseek-harness-history` / `codex/history-authorization-poc` |
| 停止屏障 | `01a2af5b-3a67-77a3-9480-0d47e4d4d1e2` | `E:\dsh-ATN-stop-doc` | `feat/dsh-stop-barrier-poc` @ `03eef82` <br>另有 `E:\deepseek-harness-stop` / `codex/stop-barrier-poc` |
| 命令与提示字节实验 | `01a2af1f-2abd-7470-aea0-4e64f67b69f5` | `E:\dsh-ATN-prompt-lab` | `feat/mesh-prompt-lab` @ `2d96da6` |

**待复核或续接**　下列线程当时未在运行。先查远端与报告，不能按工作树存在推断已交付。

| 工作与状态 | 最近线程 ID | 工作树 | 分支与当时 HEAD |
|---|---|---|---|
| 状态发布 · `systemError` | `01a2af1f-1416-72a0-8596-fd1c88d4b1c5` | `E:\dsh-ATN-atomic-status` | `feat/dsh-atomic-status-poc` @ `d46255b` <br>另有 `E:\deepseek-harness-atomic` / `codex/atomic-turn-poc` |

另有 `feat/mesh-command-core`、`feat/mesh-events-schema`、`feat/mesh-host-contract-probes`、`feat/mesh-dsh-profile-smoke`、`feat/mesh-sidebar-036-smoke`、`feat/mesh-architecture-visualization` 保留工作树，未计入主线完成项。已摘入的旧任务分支勿按 SHA 差异重复合入。

## 5. 关键约束与已排雷

- **插件优先，减少 DSH 侵入。** 由插件中间层做授权、流缓冲、历史过滤、资源预留、回执与只读视图。优先复用原生 API，无法控制的可选出口在服务端关闭。只有最终追加、原子发布、停止屏障等无法在插件内保证的语义才提最小宿主契约。上游实验补丁不作为默认安装依赖。
- **T1c 仍阻塞。** 工具 guard 介入时可能已有持久事件、计步和原始流，`Error.cause` 也可能外泄。原 POC 14 例通过后，新增探针在签入补丁（对应上游 `a7b3855`）仍观察到 `agent/status` 两次通知和中间状态。审查时上游 `892c36e` 已修该旁路，仓内补丁未更新。两版均复现轮号重复、内存与文件分歧、提交前重入。须在可见效果前暂存，在最后一次异步准备后同步复核授权，再整批提交或丢弃。Lean 结论只在模型假设内成立。
- **拒绝与恢复。** 旧 ATN 的 14 条出站通道均受宿主审查，未持证声明须以 `evidence-not-owned` 原子拒绝，无持久化副作用、不扣步。丢回执或恢复时仍为 `pending` 的操作转 `unknown`，只查证、不自动重放。关板或隐藏 tab 不能撤销已发布正文。
- **兼容与回退。** `dsh-atn@1.0.0-alpha.1` 仍为 legacy WIP。CCE/VAF 与旧 ATN 用于迁移和对照，备份 `origin/codex/wip-legacy-cce-vaf-20261225@69e96ff`。旧 8 工具固定 7,956 字节（schema 6,119 + 规则 1,837），关闭 substrate 为 5,910。工具面改变须同步闸门。旧 Sidebar 白名单 `0.34.0-alpha.3` 不能证明 0.36 挂载。
- **红灯先行，不改历史。** 行为变更先提交实际失败的测试与必要夹具，再另提交最小修复。缺依赖不算行为红灯。不得弱化断言、跳过失败、改写历史报告、实验数据或 `.artifacts/` 归档。保留现有分支和未提交内容，不强推。
- **只派发 `ccs-pirte-copy/gpt-6.3-astra`。** Leader 负责任务调度、复核和串行集成。单会话上限 100 轮、250K 上下文，无自动压缩。接近 78–80 轮准备交接，达到上限或中断时由全新同模型顶层线程在原工作树续作。先复核实际占用，避免重复派发。**生产 Mesh 继续关闭。**
