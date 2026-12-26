# Autonomous Mesh 交接单

## 1. 接手基线与验收目标

**生产 Mesh 保持关闭。** 本单截至 2026-12-26，按 `origin/feat/autonomous-mesh@cd529433bdd3d796f86a625b0f32de985ed72be7` 核实。主集成树 `E:\dsh-ATN` 由集成人维护。本文在 `E:\dsh-ATN-docs-reconcile` 的 `docs/mesh-handoff-cd52943` 单独交付。先核对第 4 节的宿主探针，再按第 3 节复跑宿主红灯。

目标是在 DSH 与 Better Sidebar 上支持单宿主、同根、本地派生的只读调查。模型可独立完成，也可自行邀请、直联、开板和收敛。复用原生 Agent、Session、收件箱及 Team。[设计 AC1–AC8](docs/specs/autonomous-mesh/design.md)、[规格](docs/specs/autonomous-mesh/spec.md)和 [T1–T6 计划](docs/specs/autonomous-mesh/tasks.md)首行均为 `Status: draft (2026-12-25)`。

- **安全验收**须在固定宿主、插件和界面组合上验证整轮无痕拒绝、授权与撤权、全树硬预算、停止、恢复和真实挂载。任何必测项缺证或失败均阻止启用。
- **T6 收益验收**仍缺等预算强模型留出集。五项配对簇重采样的 99% 区间须同时达标。M5 对原生 Team（N）及强单人（S）的反例题通过率差下界均须严格大于 5 个百分点，每成功成本比上界均 ≤ 1.15，串行题 M5−S 下界 ≥ −3 个百分点。[统计实现](experiments/mesh/stats.ts)的 v2 `retain` 还须核对 `canClaimFivePoints` 及全部安全条件。

## 2. 已合入的代码与证据

下表使用主线 SHA。原工作分支经摘入后可能有不同 SHA。已合入的范围限于表中所述，宿主仍待验收。

| 范围 | 主线提交 | 接手入口与边界 |
|---|---|---|
| 设计与 Lean 4 | `62f4879`、`a966530`、`7ec780f`、`642e9e0`、`77ecc3b`、`f8c1208` | [证明](formal/Mesh/)与[宿主假设](docs/specs/autonomous-mesh/theory-host-boundary.md)。第二轮报告记录新增 21 条定理、审计 938 个声明。结论限于模型假设，本轮未重跑 Lean。 |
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
| T6 离线实验与验证 | `a960c92`、`2f1e580`、`7b701a6`、`cde719a`、`704eef3`、`8cd4b1e`、`2a13450`、`0af5589` | [计划、题库、driver 与 preflight](experiments/mesh/README.md)、[提示实验](docs/specs/autonomous-mesh/prompt-lab.md)、[拓扑模拟](experiments/mesh/topology/README.md)及[验证脚本](scripts/verify-mesh.mjs)已合入。尚未运行真实模型 benchmark。 |

## 3. 实测与复现

`add716e` 至 `cd52943` 仅新增停止屏障报告、补丁并更新交接单。以下沿用 `add716e` 实测结果，本次未复跑。

Windows，Node `24.19.0`，npm `11.17.0`。根 DSH `0.2.3-alpha.4`，独立集成夹具 `0.4.0-alpha.1`。下表各组有重叠。**Mesh 集成含 conformance 串行跑了两轮，首轮 169/178，次轮 168/178，分别失败 9 项和 10 项，均为 0 跳过、退出 1。** 唯一变化是 T2 父级结算，首轮通过、次轮失败。

| 本树复跑 | 结果 | 范围 |
|---|---:|---|
| Mesh unit | **296/296** | `tests/unit/mesh/*.test.ts`，含新增的 `refs` 参数声明与凭证区分用例 |
| plugin-review、custody guard | **10/10、23/23** | 分别单跑，均包含在上行。审查回归全部通过 |
| Mesh 集成目录 | **136/145、135/145** | 两轮合跑中 `tests/integration/mesh/*.test.ts` 的结果，已含新增的 16 项接线测试 |
| custody-plugin | **16/16** | 另单跑[真实 Agent 接线测试](tests/integration/mesh/custody-plugin.test.ts)，覆盖网络隔离、流缓冲、撤权、卸载和重试 |
| 独立 conformance | **33/33** | `tests/integration/mesh-conformance.test.ts` 在目录外，已计入 178 项 |
| 旧固定上下文与信息边界 | **29/29** | 两个 legacy 保护文件 |
| verify runner 自测 | **3/3** | `test:verify-mesh`。未运行完整 `verify:mesh` |
| 类型检查、构建 | **均退出 0** | 本树 typecheck，构建与客户端在本树内从同一提交提取的隔离副本运行 |
| 客户端 | **170/172** | 0 失败。未设置 `SIDEBAR_PACKAGE_DIR`，跳过 2 项 Sidebar 0.36 注册与挂载检查 |

**次轮 10 项宿主红灯**分布在 T1–T4。T1 `admission` 1/4，未读正文、工具引用、组合响应均留痕。T2 `peers + recovery` 21/24，未读发送留痕、冷恢复撤权仍入箱、父级结算可能携带受保护正文。T3 `limits + stop` 12/13，停止后迟到的 `wake()` 启动新请求。T4 `team` 15/18，异步查人后关板仍可追加、投影和缓存仍含正文、模型历史仍重放。T5 `observer*` 45/45，`prompt-lab` 25/25。

[父级结算断言](tests/integration/mesh/recovery.test.ts)只查收件箱。`settlement-body` 没有强制撤权或等待结算到达，偶尔通过仍须保留反例，撤权与入箱的顺序待证。上一基线 `c72f917` 的 Mesh 单元为 295/295，集成含 conformance 为 152/162。此次新增 1 项 guard 单元测试和 16 项插件接线集成测试。

在仓库根目录分别执行，保留集成测试的非零退出码。缺夹具时先执行 `npm ci --ignore-scripts --prefix tests/integration/mesh`，避免回落到根 DSH。

```powershell
node --import tsx/esm --test "tests/unit/mesh/*.test.ts"
node --import tsx/esm --test tests/unit/mesh/plugin-review.test.ts
node --import tsx/esm --test "tests/unit/mesh/custody*.test.ts"
node --import tsx/esm --test tests/integration/mesh/custody-plugin.test.ts
node --import tsx/esm --test --test-concurrency=1 "tests/integration/mesh/*.test.ts" tests/integration/mesh-conformance.test.ts
node --import tsx/esm --test tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts
npm run test:verify-mesh
npm run typecheck
npm run build
npm run test:client
```

`c72f917` 上的 `node tests/smoke/mesh-profile.mjs` 在 Node 版本检查处退出 3，未启动宿主。`add716e` 未复跑该烟测。复跑需 `^24.22.3 || >=26.13.1`、已构建的插件及 `DSH_SOURCE` 指向脚本固定的干净 DSH 构建。全量 `npm test`、打包、生产 Sidebar 契约、egress 校验及真实付费模型均未在此基线复跑。

## 4. 活跃工作树与下一步

**仅宿主探针分支仍待合入，未计入 `cd52943` 快照。** 下表沿用上次核对的本地 HEAD，接手时重新确认。

| 状态 | 工作树与分支 | 下一步 |
|---|---|---|
| pending · host probes rebalance | `E:\dsh-ATN-host-probes` · `feat/mesh-host-probes-rebalance@51d58ee` | 对照 Session 写入、子级结算与根请求计数，审查与 T2/T3 共用的夹具和锁文件。 |

共享账本 `feat/mesh-runtime-ledger-final`、Profile `feat/mesh-dsh-profile-smoke`、UI `feat/mesh-ui-remote-rebalance`、事件 `feat/mesh-events-rebalance` 的相应改动已摘入。保留的旧工作树勿重复合并。

下一会话优先用 `ff-debug` 固定 T2 结算时序。接手先 `git fetch origin`、`git status -sb`、`git worktree list`，再用 `git log --left-right --cherry-pick --oneline origin/feat/autonomous-mesh...feat/mesh-host-probes-rebalance` 核对候选差异。集成人按红灯、修复、报告顺序逐片复核，合入后重跑第 3 节，核对实际失败集合。T6 先冻结预算、题簇、判分和计价，再按授权决定是否实跑。

## 5. 不可越过的边界与交接纪律

- **插件优先。** 用中间件做授权、缓冲、历史过滤、资源预留、回执和只读投影。不可控的可选出口在服务端关闭。仅把最终追加、原子发布与停止屏障等插件无法保证的语义提交为[最小宿主契约](docs/specs/autonomous-mesh/dsh-host-requirements.md)。上游实验补丁不作为安装依赖。
- **拒绝与恢复。** Legacy ATN 的 14 条出站通道均须宿主审查。未持证声明以 `evidence-not-owned` 原子拒绝，无持久化副作用、不扣步。Mesh 整轮保证仍受阻。回执丢失或恢复时仍为 `pending` 的操作转 `unknown`，只查证，不自动重发。
- **保持兼容。** `dsh-atn@1.0.0-alpha.1` 仍为 legacy WIP。CCE/VAF 与旧 ATN 保留作迁移和对照。旧 8 工具固定 7,956 字节（schema 6,119 + 规则 1,837），关闭 substrate 为 5,910 字节。工具面变更同步检查闸门。
- **红灯先行。** 行为变更先提交真实失败的测试，再单独提交最小修复。不得弱化断言、篡改历史报告、实验数据或 `.artifacts/` 归档。保留已有工作树和未提交内容，按独立分支普通推送。
- **只派发 `ccs-pirte-copy/gpt-6.3-astra`。** Leader 负责调度、复核和串行集成。接近 78–80 轮准备交接，达到 **100 轮** 或中断时换全新同模型顶层会话，在原工作树续接。交接前记录基线、未决红灯和下一步。**生产 Mesh 继续关闭。**
