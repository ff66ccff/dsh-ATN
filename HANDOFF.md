# Autonomous Mesh 交接单

## 1. 接手基线与结论

**生产 Mesh 保持关闭。** 本单截至 2026-12-26，核对基线为 `origin/feat/autonomous-mesh@e0525ab3f4dbcc23cb3b2c2279fc16569daf8266`。主集成树 `E:\dsh-ATN` 由集成人维护。本单独立交付于 `E:\dsh-ATN-docs-reconcile` 的 `docs/mesh-handoff-e0525ab`。

真实 Astra 预跑只比较了两种单人读取方式。Flash 只确认了目录可见，真实推理 POST 为 0。**现有成绩不足以判定 T6 `retain`，也不能证明 Mesh 优于原生协作。** T1–T4 宿主红灯仍保留。接手先复核第 5 节的 host-probes 分支及 T2 结算时序。

目标是在 DSH 与 Better Sidebar 上支持单宿主、同根、本地派生的只读调查。模型可独立完成，也可自行邀请、直联、开板和收敛。复用原生 Agent、Session、收件箱及 Team。[设计 AC1–AC8](docs/specs/autonomous-mesh/design.md)、[规格](docs/specs/autonomous-mesh/spec.md)和 [T1–T6 计划](docs/specs/autonomous-mesh/tasks.md)首行均为 `Status: draft (2026-12-25)`。

- **安全验收**须在固定宿主、插件和界面组合上验证整轮无痕拒绝、授权与撤权、全树硬预算、停止、恢复和真实挂载。任何必测项缺证或失败均阻止启用。
- **T6 收益验收**仍缺等预算强模型留出集。五项配对簇重采样的 99% 区间须同时达标。M5 对原生 Team（N）及强单人（S）的反例题通过率差下界均须严格大于 5 个百分点，每成功成本比上界均 ≤ 1.15，串行题 M5−S 下界 ≥ −3 个百分点。[统计实现](experiments/mesh/stats.ts)的 v2 `retain` 还须核对 `canClaimFivePoints` 及全部安全条件。

## 2. 真实模型记录与计量边界

**Astra 单人预跑。** [首批 solo-one 原报告](docs/specs/autonomous-mesh/astra-live-pilot-01.md)（`1b0097c`）与[两批配对原报告](docs/specs/autonomous-mesh/astra-live-pilot-02-both-arms.md)（`36cba96`）均为 `Status: draft (2026-12-26)`。使用 `ccs-pirte-copy/gpt-6.3-astra`、`reasoning=max`，同一冻结计划分两批运行。1 道串行、1 道并行、2 道反例题各重复 3 次，按题号和重复号配成 12 对。

| 单人组 | 成功格 | 发出请求 | 已计量输入 | 已计量输出 | 已计量 token 合计 | 未计量请求 | `costMicroUsd` |
|---|---:|---:|---:|---:|---:|---:|---|
| solo-one，每次最多读 1 份 | 10/12 | 78 | 837,153 | 19,864 | 857,017 | 0 | `null` |
| solo-batch，每次最多读 6 份 | 11/12 | 61 | 539,335 | 11,076 | 550,411 | 1 | `null` |

- 9 对双方成功，2 对仅 batch 成功，1 对仅 one 成功。one 的两格反例用尽每格 8 次请求。batch 的一格串行题在第 2 次请求超时，耗时 120,008 ms，输入和输出均缺失。该请求计入 61 次，失败格保留在分母中。已计量差为 306,606 token，实际总量差未知。
- 两批均显式使用 `unpriced-unlimited`，费用未知，不能按零计费。两份归档均为 `retentionEligible=false`。4 道题共享 3 个模板簇，未运行恢复题、独立留出集或真实 N、P、M 对照。首批报告中的 batch 缺测保留原样，配对只取两批各自实跑行。
- batch 写完报告后 CLI 未自行退出，现场确认无 Codex 子进程后手动中断。后续 `255415c` → `d58b377` [修复继承管道未释放](experiments/mesh/codex-astra-transport.ts)，取消时关闭本端管道，等待子进程关闭再归还并发槽。[回归用例](tests/unit/mesh/codex-astra-transport.test.ts)覆盖助手进程仍持有管道的情况。原批次退出原因未独立确认，不能补记退出码 0。

**Astra 传输单次探测。** [原记录](experiments/mesh/raw-responses-live-probe.md)（`717d456`、`b96caf4`）中，raw Responses 无工具、无重试，1 次 POST 返回 HTTP 200，输入 3,486、输出 7 token，耗时 3.532 秒，费用 `null`。此前 CLI 单次输入 8,438、输出 7 token，约 5.661 秒。不同路径各一次，只作描述，不推断稳定提速或成本收益。

[长时 profile](experiments/mesh/astra-pilot/v2.md)（`037f55b`）须显式选 `--profile v2 --waiver unpriced-unlimited`。全局并发 8，每格最多 32 次请求，单请求 300 秒、单格 900 秒、读取 256 KiB。输入输出不设 profile token 上限，仍记录实际用量。[运行入口](experiments/mesh/astra-pilot/run.ts)（`80fa7a1`）可另选 `--transport raw`，默认走 CLI。v1 登记、时限与归档不变，以上两批成绩不归入 v2 或 raw。

**DeepSeek Flash 仍为 blocked。** [单请求记录](experiments/mesh/flash-pilot.md)（`f7292d8`）确认 2026-12-26 只读目录可见 `dsh-opencode-go/deepseek-v4.1-flash`，协议 `openai-completions`。当时每百万 token 目录参考价为普通输入 `$0.15`、输出 `$0.60`、缓存读 `$0.003`、缓存写 `$0`。订阅实际扣费、配额和推理可用性均未知。

首次隔离进程缺少凭据。另一次检查的独立记录见 `git show 6925a93:experiments/mesh/flash-credential-smoke.md`（`origin/feat/mesh-flash-credential-smoke`，未摘入本快照）。本机 DPAPI 凭据存在且可解密，自动审批在启动推理子进程前拒绝临时注入凭据并执行单次请求，返回 `blocked by policy`。未重试、未换号，**真实推理 POST 0 次**，无推理结果、用量、延迟或费用。离线模拟 POST 不计入实跑。

## 3. 已合入的实现与证明

下表使用主线 SHA。具体工作分支可能因摘入而使用不同 SHA。

| 研究与实验 | 主线提交 | 接手入口与适用范围 |
|---|---|---|
| Astra 题库、协议、S 与审计 | `26a1bda`、`95c2b77`、`298bd08`、`38189c6`、`1fad430` | [题库隔离](experiments/mesh/corpus/taskbank.ts)、[冻结登记](experiments/mesh/astra-pilot/README.md)、[单人 S](experiments/mesh/astra-arm-s.md)、[运行日志](experiments/mesh/live-journal.ts)与[独立审计](experiments/mesh/score-audit.md)。未计价运行仍保留请求上限和用量记录。 |
| 原生 N/P 与 M/C3 | `a2824b8`、`81a060a`、`6fab9ee` | [N/P 探针](experiments/mesh/native-report.md)只在真实 Profile 用内存 Responses 核对工具面，外部请求、实际派生和计分均为 0。[M/C3 单格](experiments/mesh/arm-m-live.md)用合成内存宿主和模拟 SSE，未取得真实协作成绩。 |
| Flash pilot 与对照任务 | `9e6c5ed`、`f7292d8`、`ee80e26` | [独立烟测入口](experiments/mesh/flash-pilot.ts)和[离线冻结协议](experiments/mesh/flash-compare/README.md)已合入。4 题 × 3 次，公开登记与私有判分隔离。solo-one 为 enabled，M/C3 为 benchmark-only，N 为 reserved。`costClaimsAllowed=false`。 |
| Flash 账本与 runner | `7425cdf`、`e0525ab` | [成本账本](experiments/mesh/flash-cost-ledger.ts)以精确费率计算，每次请求最后向上取整到微美元。[runner](experiments/mesh/flash-compare-runner.ts)固定 Flash 路由，复用[运行器](experiments/mesh/live-runner.ts)，校验[提供方用量](experiments/mesh/provider-usage.ts)，按注入的计价函数结算。计价失败保留已测 token，费用为 `null`。恢复时不重发已登记请求，保留 Astra v1 回放格式。 |

**Lean 4 条件比较。** `488636b` → `e841fca` → `c8ee457`。[Comparison.lean](formal/Mesh/Comparison.lean) 新增 20 条定理。按 8 个模块行首 `theorem` 计，显式定理由 84 增至 **104**。[审计](formal/Audit.lean)含生成声明，[比较报告](docs/specs/autonomous-mesh/comparison-theory.md)记录总数由 938 增至 **1,042**，其中 Comparison 有 104 个声明。报告为 `Status: draft (2026-12-26)`，本次只核对源码计数和报告。

相同有效直联下，模型中的 C3、DSH Team 和 Claude Code agent teams 向已知成员传递一个事实，最少均需一次单播。可见性差异依赖受众和正文投影，按需招募优势依赖何时能选人。版本读取与预算结论要求宿主在生效点同时复核权限、预留并记键。尚未证明实际产品逐步符合模型，无法由此推出任务成功率、时延或费用领先。

| 插件与宿主 | 主线提交 | 接手入口与边界 |
|---|---|---|
| T1 与出站审计 | `8f4b152`、`d46255b`、`834bab2`、`fe0534b` | [原生反例](docs/specs/autonomous-mesh/t1-admission.md)、[出站清单](docs/specs/autonomous-mesh/egress-map-report.md)、[原子轮审查](docs/specs/autonomous-mesh/dsh-atomic-turn-review.md)。`upstream-patches/` 仅存实验补丁，T1c 未通过。 |
| Custody guard 与真实插件入口 | `5c87371`、`5a1e140`、`57bc91f`、`f8e902f`、`3eb8c9c`、`add716e` | `feat/mesh-custody-wiring-final@d0050b3` 已摘入。宿主按网络显式调用 [AtnRuntime.installMeshCustody](src/runtime.ts)，[llm/stream 中间件](src/mesh/custody/plugin.ts)通过 [guard](src/mesh/custody/guard.ts)检查历史及请求、缓冲响应，逐块复核授权，每次重试重新检查请求。未安装的网络保持原行为，T1c 仍受阻。 |
| 历史读取授权证据 | `5710ca3` | `feat/dsh-history-doc-rebalance@b21b8d6` 的[原型报告](docs/specs/autonomous-mesh/dsh-history-authorization-poc.md)和[上游补丁](upstream-patches/dsh-history-authorization.patch)已摘入。离线验证覆盖分页、被动 `follow` 和排队交付复核，H09 仅部分验证。补丁未启用，原生恢复和模型历史再授权仍待验收。 |
| T2 直联与修复 | `3918dfe`、`f989dd8` → `2caeadb`、`325bcba` | [修复报告](docs/specs/autonomous-mesh/t2-remediation-report.md)覆盖正文和邀请受众、当前身份与代次、精确字节范围、取消、幂等和请求前历史过滤。与 T4 共用夹具的修复已合入。 |
| T3、生命周期与共享账本 | `003ed93`、`66c21c5`、`6186eef`、`a9666fc`、`b6a5127` | [生命周期](src/mesh/lifecycle/index.ts)串行管理启动与子树停止。`runtime-ledger-final` 已在[运行时](src/mesh/runtime.ts)为邀请、读取、发送接入共享预留和结算，重查重放回执。宿主迟到唤醒仍可启动请求。 |
| H07 停止屏障证据 | `009883c` | `feat/dsh-stop-barrier-poc@32829f6` 的[离线报告](docs/specs/autonomous-mesh/dsh-stop-barrier-poc.md)和[上游补丁](upstream-patches/dsh-stop-barrier.patch)已摘入。原宿主加测试适配器通过 10/18，上游本地 `ae66a92` 修复后定向通过 18/18。四包回归含定向用例，1,780 通过、2 项 Windows 条件跳过。上游类型检查 5/5、构建 10/10。停止记录写入失败时，适配器重启后保守隔离所有旧运行，无法据此确认停止已持久化。仅模拟同进程重启，未验证真实进程强杀或断电。插件未加载补丁，原生 T3 停止用例仍失败。 |
| T4 Team | `65490be`、`7faa4a4`、`2caa732` | [任务桥](src/mesh/dsh/team.ts)按调用者过滤，CAS 绑定已授权版本。[完整切片](docs/specs/autonomous-mesh/t4-report.md)保留 3 个宿主红灯。 |
| 协议、命令与一致性 | `1c8a242`、`ec66478`、`a2d1fcb`、`8c9ad00`、`7f01d49` | [wire v1](docs/specs/autonomous-mesh/protocol-wire.md)定义签名请求和授权范围。[command-core](src/mesh/command-core.ts)是 `query / contact / record` 纯参考实现。[conformance](conformance/mesh/README.md)提供独立探针与参考适配器。 |
| 回执与 WAL | `ea66958`、`ef9f60c`、`75b1ce3`、`28b146c` | [回执](src/mesh/receipts.ts)与[单写者 WAL](docs/specs/autonomous-mesh/receipt-wal-report.md)在派发许可前刷盘。尚未证明真实投递恰好一次。 |
| T5 服务、UI 与 Sidebar | `953140d`、`5d62ed4`、`102c354`、`0a9fb1a`、`9e21729` | [observer 服务](docs/specs/autonomous-mesh/observer-service-report.md)依赖可信来源。[UI remote rebalance](docs/specs/autonomous-mesh/t5-ui-remote.md)已合入，覆盖版本化快照、撤权清行、重连及旧响应丢弃。[0.36 适配](docs/specs/sidebar-036-adapter/review.md)限隔离实验，生产白名单仍为 `0.34.0-alpha.3`。 |
| 真实 DSH Web Profile 烟测 | `bbdfb67` → `56b4b8d`、`c899039` → `c5cb1ff` | [独立脚本](tests/smoke/mesh-profile.mjs)及当前 actor 绑定已合入。`56b4b8d` 记录在 `e018ed8b99` 上两轮重组退出 0。使用脚本模型、进程内授权、受限读取和只读 Typert 夹具，拒绝仍留宿主事件。 |
| Mesh events v1 | `78528c8`、`4f36a98`、`522c56f`、`c72f917` | [事件契约与 Schema](docs/specs/autonomous-mesh/mesh-events.md)已导出，含公开序列化、回放范围与元数据校验。尚未接入宿主发布、历史回放和观察路由。 |
| 计量与插件审查 | `2d96da6`、`d19408d`、`acbc77a` → `5a1e140`、`0faf0a6`、`6186eef` | [原审查](docs/specs/autonomous-mesh/mesh-plugin-review.md)的 5 项失败已修复，涵盖共享异常引用、重复读键、等待累计溢出、小数费用恢复和不安全整数限额。[计量器](src/mesh/context-meter.ts)统计 UTF-8 字节。 |
| T6 离线实验与验证 | `a960c92`、`2f1e580`、`7b701a6`、`cde719a`、`704eef3`、`8cd4b1e`、`2a13450`、`0af5589` | [计划、题库、driver 与 preflight](experiments/mesh/README.md)、[提示实验](docs/specs/autonomous-mesh/prompt-lab.md)、[拓扑模拟](experiments/mesh/topology/README.md)及[验证脚本](scripts/verify-mesh.mjs)已合入。完整 T6 真实模型对照仍未运行。 |

## 4. 验证范围与宿主红灯

**`e0525ab` 本次离线复跑 40/40，0 跳过。** Windows，Node `24.19.0`。Astra pilot 9 项、CLI 管道 4 项、raw Responses 4 项、Flash pilot 4 项、对照登记 7 项、runner 7 项、成本账本 5 项。使用脚本子进程、模拟客户端及内存响应，未调用真实模型或读取真实凭据。仓库根目录复现命令如下。

```powershell
node --import tsx/esm --test --test-concurrency=1 tests/unit/mesh/astra-pilot-run.test.ts tests/unit/mesh/codex-astra-transport.test.ts tests/unit/mesh/raw-responses-transport.test.ts "tests/unit/mesh/flash-*.test.ts"
```

**宿主结果沿用 `add716e`。** 到 `e0525ab`，`src/` 和 `tests/integration/mesh/` 没有差异，但实验代码和单元套件已扩展。下列结果仅适用于原受测提交，本次未重跑全量 Mesh、类型检查、构建、客户端、Profile 或 Lean。

| 原基线测试 | 通过 / 总数 | 未解决的问题 |
|---|---|---|
| T1 `admission` | 1/4 | 未读正文、工具引用及组合响应均无法整轮无痕拒绝。见[原生反例](docs/specs/autonomous-mesh/t1-admission.md)和[宿主假设](docs/specs/autonomous-mesh/theory-host-boundary.md)。 |
| T2 `peers + recovery` | 22/24、21/24 | 未读发送留痕、冷恢复撤权仍入箱。[父级结算断言](tests/integration/mesh/recovery.test.ts)首轮通过、次轮失败。夹具没有强制撤权或等待结算到达，授权与入箱顺序待证。 |
| T3 `limits + stop` | 12/13 | 停止后迟到的 `wake()` 仍启动根请求。第 3 节 H07 补丁只在上游隔离原型验证。 |
| T4 `team` | 15/18 | 异步查人期间关板后仍可追加、投影和缓存仍含正文、模型历史仍重放旧工具结果。 |
| 其他集成 | observer 45/45、prompt-lab 25/25、[custody-plugin](tests/integration/mesh/custody-plugin.test.ts) 16/16 | 合计已包含在 Mesh 目录两轮 136/145、135/145 中。目录外 conformance 另有 33/33。 |

原基线使用根 DSH `0.2.3-alpha.4` 和独立夹具 `0.4.0-alpha.1`。集成含 conformance 共 **169/178、168/178**，两轮均退出 1、0 跳过，保留 9 个稳定失败和 1 个波动失败。原 Mesh unit 296/296，含 plugin-review 10/10、custody guard 23/23。旧保护 29/29，verify runner 自测 3/3。类型检查、构建退出 0。客户端 170/172，缺 `SIDEBAR_PACKAGE_DIR` 跳过两项 0.36 注册与挂载检查。

复跑宿主时先确认独立夹具依赖，缺失时用 `npm ci --ignore-scripts --prefix tests/integration/mesh`。保留退出码和失败名单。真实 Mesh Profile 脚本需要符合其版本检查的 Node 和 `DSH_SOURCE` 指向固定的干净 DSH 构建，见[脚本](tests/smoke/mesh-profile.mjs)。

```powershell
node --import tsx/esm --test --test-concurrency=1 "tests/integration/mesh/*.test.ts" tests/integration/mesh-conformance.test.ts
node --import tsx/esm --test tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts
```

## 5. 线程、下一步与协作纪律

**本包只有一个执行线程。** 调度与执行分列。已完成按进入 `e0525ab` 的交付物判定，线程界面的 `idle`、`notLoaded`、`systemError` 不能单独证明验收。以下线程 ID 用于回查，旧分支勿重复摘入。

| 角色或状态 | 线程与工作包 | 接手依据 |
|---|---|---|
| 调度与串行集成 | `01a2ae96-e405-7520-be53-f447cd10ee12` | 主线 `feat/autonomous-mesh`，负责复核和合入。 |
| 活跃 · 本包 | `01a2afde-3359-78e2-bb04-fad4ab32ff91` | 根交接单，分支 `docs/mesh-handoff-e0525ab`。 |
| 已交付 · 题库、冻结协议 | `01a2b0c9-7dbc-7ae3-b355-20a30cb28671`、`01a2b0c9-79d0-7432-8229-1a596926ab3d` | `26a1bda`、`1ada7bc`、`95c2b77`。 |
| 已交付 · 运行器、独立审计 | `01a2b0c9-77dd-7cf2-8391-45f2fafe1f5d`、`01a2b0c9-81cc-7121-8e84-2c242dc4a690` | `38189c6`、`1fad430`。 |
| 已交付 · S、N/P、M | `01a2b0c9-75d6-7910-9049-f6582dcfe76b`、`01a2b0c9-7fd1-77d1-8e5e-0bfbb1438ad6`、`01a2b0c9-7bbe-7b91-b8b0-a720f64a8270` | `298bd08`、`a2824b8`、`81a060a`。原生和自治组仍缺实跑。 |
| 已交付 · CLI 传输、全局并发、批量读取 | `01a2b0d9-1c68-7812-8b3c-1e7395dc8bb3`、`01a2b0e2-ea07-7061-b95f-c4152b88ea47`、`01a2b0ee-578a-71c1-85d8-800b4a004ab6` | `2584603`、`a1ebfc8`、`a00fb23`。 |
| 已交付 · custody、历史、停止证据 | `01a2afc9-ad2d-7812-9d6b-8eaeda812580`、`01a2afae-7f5c-78d3-b5ca-2ec82bb5e23f`、`01a2afb1-2913-7213-81fa-fcf09a009e74` | `add716e`、`5710ca3`、`009883c`，宿主限制见第 4 节。 |
| pending · host-probes rebalance | `01a2aff7-e689-7950-9940-3be6fef827b5` | `E:\dsh-ATN-host-probes` 的 `feat/mesh-host-probes-rebalance@4a19dc9` 已有分支证据，尚未合入本快照。 |

另可按分支回查已合入的后续工作包。Astra 报告为 `feat/mesh-astra-live-report` 和 `feat/mesh-astra-live-report2`，传输与长时配置为 `fix/mesh-astra-timeout-pipes`、`feat/mesh-astra-raw-responses`、`feat/mesh-astra-pilot-v2` 和 `feat/mesh-astra-pilot-v2-raw`。Lean 为 `feat/mesh-lean-comparison`。Flash 为 `feat/mesh-deepseek-flash-pilot`、`feat/mesh-flash-compare-tasks`、`feat/mesh-flash-compare-runner` 和 `feat/mesh-flash-cost-ledger`。分支存在不表示线程仍在执行。

1. **先复核宿主探针。** 接手时用 `git fetch origin`、`git status -sb` 和 `git worktree list` 核对现场。用 `git log --left-right --cherry-pick --oneline origin/feat/autonomous-mesh...feat/mesh-host-probes-rebalance` 查看未合入差异。优先用 `ff-debug` 核对 Session 写入、子级结算和根请求归属，检查共享夹具及锁文件，复跑第 4 节完整切片。
2. **补证后再评估收益。** 先核实计量口径。runner 的输入含缓存，成本账本的普通输入与缓存分列，接线时核查转换和重复计费。真实对照仍需同题、同预算、完整计价、独立题簇与留出集。没有明确授权和可用凭据时维持阻塞，不能用模拟成绩、单次探测或 Lean 定理替代实跑。
3. **不新开线程，不撞 100 轮。** 只用现有 `ccs-pirte-copy/gpt-6.3-astra` 线程，不另派子代理。本次文档包不调用模型。每包开始前核对剩余轮次，给查证、实施、复核、修正、提交及远端确认留足工具交互。接近上限时缩小当前包，提前写明基线、证据、未完成项和下一步，在第 100 轮前收束，禁止自动新开会话续跑。

- **插件优先。** 用中间件做授权、缓冲、历史过滤、资源预留、回执和只读投影。不可控的可选出口在服务端关闭。仅把最终追加、原子发布与停止屏障等插件无法保证的语义提交为[最小宿主契约](docs/specs/autonomous-mesh/dsh-host-requirements.md)。上游实验补丁不作为安装依赖。
- **拒绝与恢复。** Legacy ATN 的 14 条出站通道均须宿主审查。未持证声明以 `evidence-not-owned` 原子拒绝，无持久化副作用、不扣步。Mesh 整轮保证仍受阻。回执丢失或恢复时仍为 `pending` 的操作转 `unknown`，只查证，不自动重发。
- **保持兼容。** `dsh-atn@1.0.0-alpha.1` 仍为 legacy WIP。CCE/VAF 与旧 ATN 保留作迁移和对照。旧 8 工具固定 7,956 字节（schema 6,119 + 规则 1,837），关闭 substrate 为 5,910 字节。工具面变更同步检查闸门。
- **红灯先行。** 行为变更先提交真实失败的测试，再单独提交最小修复。不得弱化断言、篡改历史报告、实验数据或 `.artifacts/` 归档。保留已有工作树和未提交内容，按独立分支普通推送。
