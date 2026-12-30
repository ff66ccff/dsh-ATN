Status: draft (2026-12-30)

# Mesh v3 统一发布验收报告

**结论为离线发布候选通过，生产启用仍被阻塞。** 在 Windows 上，`dsh-atn@1.0.0-alpha.1` 的同一份 npm tarball 经真实 DSH `0.4.1-alpha.1` 和 Better Sidebar `0.37.0` 三次独立启动，每次 218/218 个启用条目 ACTIVE。打包客户端在混合会话注册五个页签，注册期间 RPC 与模型调用均为 0。独立宿主探针 50/59，九项失败。保留 `enableMeshV2: false` 和 `enableMeshV3: false`。没有发布到 npm，没有接入真实用户 Profile，也没有运行付费 T6。

## 1　架构与可证明的收益

v3 先冻结带权、去重、有依赖的验收清单。只有通过独立验收、已交付且经过观察窗的效果才计入 Y。撤回会清除失效项和依赖项的贡献，已经发生的消耗仍入账。D1 分开计算原始用量 T、按参考价折算的等价量 Teq 和含工具与计算支出的总成本 C。按总量计算 Y/T、Y/Teq、Y/C。未取得的用量保持未知，零用量交付单列。D2 对可行方案定价，D3 在派发前同时预留 token、微美元和请求次数，D4–D5 检查候选树并核对审批版本，D6 仅展示当前连接可见的状态。

| 对照 | 可核对的协调方式 | v3 选择及其代价 |
| --- | --- | --- |
| [Claude Code Ultra Code（ultracode）](https://code.claude.com/docs/en/workflows) | 由 Claude 为任务编写动态工作流，支持流水线与并行调用 | 由宿主限定候选和核验目标，可对有限菜单复验共同价格下的剩余收益。遗漏候选仍可能错过最优解 |
| [Claude Code Agent Teams](https://code.claude.com/docs/en/agent-teams) | 独立上下文的队友借共享任务和直接消息协调 | 收益按最终效果计一次，重复推理、审核和重读各自计费。并行可缩短关键路径，也可能降低单位用量收益 |
| [Google Antigravity Swarm](https://antigravity.google/docs/swarm/) | 协调者、具名工作者和验证者共用消息板 | 按实际读者与授权范围比较直送和引用，分开核算共享板写入及读者摄入。验证者的价值取决于纠错收益与成本 |
| [DeepSeek Harness Agent Team](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/team/README.md) | 子代理树共享任务归属与依赖，根 Session 保存任务板 | 复用原生预设、会话与 Gateway。v3 将认领、用量预留、写租约和验收回执置于独立权威库，仍依赖宿主撤权与停止语义 |
| [Legacy ATN](../../../src/runtime.ts) | 点对点协作、拓扑调整、14 个出站通道和宿主凭证检查 | 以冻结效果、受控编辑和独立验证限定可交付范围。legacy 的工具上下文与信息边界继续单独验收 |
| [Mesh v2](../../../src/mesh/kernel/index.ts) | Solo/Team 路由、任务 DAG、共享板、回执、租约和监视器 | v3 显式求解路由与分块，持久化预留和判决。当前 D5 的一次受控编辑比通用多任务执行范围窄 |

外部文档用于核对公开协作方式。没有对上述外部产品运行性能试验。下文的 Team、Swarm 是脚本策略，不能据其耗用或时延对具体产品排名。

### 七条形式化结论

H 指 [Mesh.HeterogeneousTokenOpt](../../../formal/Mesh/HeterogeneousTokenOpt.lean)，N 指 [Mesh.NetworkTokenTopology](../../../formal/Mesh/NetworkTokenTopology.lean)。以下定理均在本次 `Audit.lean` 输出中出现。

| 定理 | 成立条件和结论 | 对实现的约束 |
| --- | --- | --- |
| [H.refute_ratio_partition](../../../formal/Mesh/HeterogeneousTokenOpt.lean#L333) | 两任务反例中逐项挑最高比率得到 2/15，统一低档、统一高档均为 1/6，最优组合为 1/5 | 逐项排序会输给统一策略。比较整组收益与整组用量 |
| [H.network_optimal_iff](../../../formal/Mesh/HeterogeneousTokenOpt.lean#L48) | 正分母下，可行解达到最大比率 q，当且仅当自身 Y−qT 为 0 且所有可行方案的该差值 ≤0 | 用共同价格和有理数复验证书。耦合预算或共享收益必须纳入可行方案 |
| [H.no_free_cascade](../../../formal/Mesh/HeterogeneousTokenOpt.lean#L403) | 低档收益非负且通过概率乘通过时收益不超过低档收益时，级联无法严格胜过两个单档 | 要求筛选增益证据，并为升级路径预留预算 |
| [H.independent_fanout_loss](../../../formal/Mesh/HeterogeneousTokenOpt.lean#L602) | 独立同分布，0 < p ≤ 1、每份成本 t > 0、k ≥ 2 份全额付费、至多计一次成功时，成功率除以 kt 严格小于 p/t | 不把重复派发当作免费增益。互补任务与时限另评 |
| [N.best_chunks_spec](../../../formal/Mesh/NetworkTokenTopology.lean#L379) | 给定同质成本参数和总轮数，动态规划返回等轮数且在所有合法分块中成本最低的方案 | 比较重放、增长和启动开销，保留整批候选。该结论不涵盖任意异质上下文 |
| [N.direct_beats_pointer](../../../formal/Mesh/NetworkTokenTopology.lean#L431) | 正收益、正基础成本、发送人数和指针开销均正时，已知读者的直送比同样正文再加指针开销效率高 | 已知授权读者时先比较直送。未知需求下引用仍可能比广播便宜 |
| [H.kernel_gain](../../../formal/Mesh/HeterogeneousTokenOpt.lean#L575) | 基础收益正，新增收益为零且浪费非负时，比率严格降低当且仅当浪费为正 | 把确定性的等待、核验、去重移到宿主，另记计算和工具费用 |

证明覆盖 Lean 模型及其前提。TypeScript 求解器、截断搜索、真实成功率、价格或端到端交付都需另验。[D2 报告](v3-d2-decision-report.md)保留了截断搜索遗漏高分方案的反例。

## 2　版本与文件清单

发布工作树 `feat/sota-mesh-v3-release`。以下 SHA 标定被测代码。交付报告单独提交，报告自身提交可由 `git log -1 --format=%H -- docs/specs/sota-mesh-v2/FINAL-RELEASE-REPORT.md` 定位。

| 节点 | Git SHA |
| --- | --- |
| D1 起点 | `c5433f2a9fb452f9a285d57707fe7609ccab7bc2` |
| 八支合并完成 | `e9f551a7fd85b59fceb4fabb6c8f92930b32c3a9` |
| D5 最终修复 | `89ec05681530c9b568acef3fb78ec833738b9c11` |
| Wave D-1 交接 | `ec02b82820943facc7acc23d4aa4b4328775580b` |
| Wave D-2 RED | `7bb4505745e4f9be17e7cb539d3e1e957ff42203` |
| Wave D-2 GREEN 与本报告的验证基线 | `af36dfdac427592a9dd17a139e4d8a4e839663cd` |

<details>
<summary>八个合并点的第二父提交，按合入顺序</summary>

- Token economics `e40952fff1bcdd1465697c45c88f96e975f75507`
- Profile boot `e66fb765b952d0c906d2371ee930bab33b5196e9`
- Red team `2a29f59153e2b37530b0c90d648e5e9e3f257cf1`
- D2 `fa5647f3c2a0bc7aa4f6512a13df52641d2c21c7`
- D3 `47e6707b5501c93679cfc822d9f944453a6bea95`
- D4 `c409cd64802e26a6c9a83c40808bc1bb53807bee`
- D6 `5325a20cc2f142fc815f231bbbe31c9f8731377c`
- Conformance 与 benchmark `ac67ec41bc070971a01858eaa280a299b34ee83f`

</details>

### v3 运行链

服务端文件相对于 [src/mesh/v3/](../../../src/mesh/v3/)，测试路径相对于 [tests/](../../../tests/)。`index.ts` 汇总七个模块并区分同名类型，发布入口为 `dsh-atn/v3`。

| 层 | 实现与职责 | 验证文件 |
| --- | --- | --- |
| D1 | `contracts.ts` 冻结清单、三本账、预算向量、凭证与线协议 | `unit/mesh/v3/contracts.test.ts` |
| D2 | `decide.ts` 有理数、Dinkelbach 证书、分块、传输与路由准入 | `unit/mesh/v3/decide.test.ts` |
| D3 | `store.ts` 单写 SQLite WAL、12 张表、事务认领、预留、租约、事件、回执和恢复 | `unit/mesh/v3/store.test.ts`、`integration/mesh/v3/store-crash-recovery.test.ts` |
| D4 | `dsh.ts` 负责请求落盘回读、单次派发与用量。`workspace.ts` 负责候选工作树、冻结检查和引用条件更新 | `integration/mesh/v3/dsh-driver.test.ts`、`unit/mesh/v3/workspace.test.ts` |
| D5 | `preset.ts` 注册原生预设、代次与公开投影。`controller.ts` 组装决策、派发、审批、私有 Remote 与幂等控制 | `integration/mesh/v3-fullstack.test.ts`、`integration/mesh/v3-conformance.test.ts`、`client/v3/fullstack.tsx` |
| D6 | [src/client/v3/](../../../src/client/v3/) 下 `index.tsx`、`MeshV3Session.tsx`、`MeshV3Sidebar.tsx`、`panels.tsx`、`types.ts`、`styles.ts`，负责可见性、快照、订阅、控制与展示 | `client/v3/sidebar-v3.test.tsx`、`client/v3/fullstack.tsx` |

### 原生集成、旧线和证明文件

| 位置 | 文件与作用 |
| --- | --- |
| 仓库根与 `src/` | `package.json`、`package-lock.json` 固定导出、引擎与依赖。`cordis.patch.yml` 声明 bundle 与默认开关。`src/index.ts`、`src/config.ts` 挂载服务，`src/runtime.ts`、`src/topology.ts`、`src/information-boundary.ts`、`src/refusal.ts` 保留旧网络、凭证检查与拒绝语义 |
| [src/mesh/kernel/](../../../src/mesh/kernel/) | `index.ts`、`auto-router.ts`、`cascade-policy.ts`、`roster-routing.ts`、`token-economics.ts`、`task-dag.ts`、`shared-board.ts`、`receipt-dispatch.ts`、`workspace-leases.ts`、`monitor.ts` |
| [src/mesh/](../../../src/mesh/) | `preset.ts`、`mission-control-protocol.ts` 注册 v2。`dsh/host-bridge.ts`、`dsh/native-wiring.ts`、`dsh/native-run.ts`、`dsh/native-team.ts`、`dsh/team.ts` 对接四个生命周期钩子、Session 批量追加、投影、Typert、Team 与子代理 |
| Mesh 公共基础 | `index.ts`、`runtime.ts`、`events.ts`、`command-core.ts`、`context-meter.ts`、`ledger/index.ts`、`lifecycle/index.ts`、`protocol/{index,commands,json}.ts`、`receipts.ts`、`receipt-wal.ts`、`custody/{guard,plugin}.ts`、`observer.ts`、`observer-schema.ts` |
| [src/client/](../../../src/client/) | `index.tsx`、`better-sidebar-contract.d.ts`、`SidebarObserver.tsx`、`cce/CceSidebar.tsx`、`vaf/index.tsx`、`vaf/VafSidebar.tsx` 和 `mesh/`、`v3/`。v2 面板含 `mesh/{index,MeshSidebar,MissionSession,MissionControl,Board,Operations,Overview}.tsx` 与 `mesh/{mission-styles,page,snapshot}.ts` |
| [scripts/](../../../scripts/) | `clean-build.mjs`、`build-client.mjs`、`test-client.mjs`、`sidebar-compatibility.mjs`、`verify-sidebar-contract.mjs`、`verify-sidebar-registry.mjs`、`verify-packaged.mjs`、`verify-sota-profile-boot.mjs`。本轮只改最后一项及 `tests/unit/verify-sota-profile-boot.test.mjs`，并新增本报告 |
| [formal/](../../../formal/) | `lean-toolchain`、`lakefile.toml`、`lake-manifest.json`、`Mesh.lean`、`Audit.lean`。专项入口 `AuditHeterogeneous.lean`、`AuditTopology.lean` 保留，本轮跑统一入口 |
| [formal/Mesh/](../../../formal/Mesh/) | `Admission.lean`、`Information.lean`、`Resources.lean`、`Collaboration.lean`、`Routing.lean`、`Boundary.lean`、`HostBoundary.lean`、`Comparison.lean`、`HeterogeneousTokenOpt.lean`、`NetworkTokenTopology.lean` |
| [experiments/mesh/](../../../experiments/mesh/) | `sota-v2-benchmark.ts` 提供四条历史策略轨迹，`sota-v3-vs-all-benchmark.ts` 追加 v3 与独立路由对照。基准回归见下方命令 |

### 随包交付的一致性套件

计数取自各模块的公共数组长度。文件列以 [conformance/](../../../conformance/) 为根，每个入口配同名 `.d.mts`。这些数量是契约或观察项数，不能与 Node 测试数相加。

| 套件 | dsh-atn 子路径 | 入口与数量 | 其他文件 |
| --- | --- | --- | --- |
| v1 custody | `./conformance` | `index.mjs`，CASES 46，CHANNELS 14 | `cli.mjs`、`negative-fixtures.mjs` 及声明、`README.md` |
| CCE | `./conformance/cce` | `cce/index.mjs`，CCE_CONTRACTS 13 | `cce/cli.mjs`、`cce/negative-fixtures.mjs` 及声明、`cce/README.md` |
| Mesh | `./conformance/mesh` | `mesh/index.mjs`，MESH_CONTRACTS 21 | `mesh/cli.mjs`、`mesh/reference-adapter.mjs` 及声明、`mesh/bad-adapter.mjs`、`mesh/README.md` |
| v2 | `./conformance/mesh/v2` | `mesh/v2.mjs`，meshV2Cases 9 | `checkMeshV2`、`runMeshV2Conformance` |
| v3 | `./conformance/mesh/v3` | `mesh/v3.mjs`，meshV3Cases 12 | `checkMeshV3`、`runMeshV3Conformance` 和 12 个独立断言 |

## 3　验证结果与复跑

Windows x64，Node `v24.22.3`，npm `11.17.0`，Git `2.45.1.windows.1`，Lean `4.36.0`（`611c117bfaf7b7ae1cfcf246ce6fba31e8f509e9`）。使用已安装的仓库依赖，未重跑 `npm ci` 或依赖审计。[Wave D-1](v3-d5-fullstack-report.md) 记录的三项高危依赖告警仍需单独核查。未修改锁文件、历史报告或 T1–T4 断言。

首次在 D-1 运行原定向测试为 7/7，类型检查退出 0。RED 运行相同测试命令为 3/12 通过、9 失败、退出 1。覆盖一次性构建目录、打包成员、v3 导出、隔离配置、三种启动状态、预设与端点互斥及五页签。以下表格对应 GREEN。所有 Node 测试组的取消、跳过、TODO 都为 0。重复自测和有交集的切片分开列示。

### 环境与命令

从发布工作树根执行。系统 Node 为 v24.19.0，本轮从已有缓存离线安装 v24.22.3。为限制写入，先将本机 npm 的 `_cacache` 复制到 `.scratch/d2/cache/_cacache`，日志、工具和临时目录也限定在 `.scratch/d2`。下方给出对应 PowerShell 环境，要求该缓存已准备并含所有锁定依赖。`npm` 通过所选 Node 调用原 npm CLI。

```powershell
$env:SIDEBAR_PACKAGE_DIR='E:\dsh-ATN\upstream\DSH-better-sidebar'
$env:MESH_V3_BROWSER='C:\Program Files\Google\Chrome\Application\chrome.exe'
$dir=Join-Path $PWD '.scratch\d2'
$env:TEMP=$dir
$env:TMP=$dir
$env:TMPDIR=$dir
$env:DSH_HOME=Join-Path $dir 'no-profile'
$env:DSH_TELEMETRY_DISABLED='1'
$env:npm_config_cache=Join-Path $dir 'cache'
$env:npm_config_logs_dir=Join-Path $dir 'logs'
$env:npm_config_offline='true'
$env:npm_config_update_notifier='false'
$env:npm_config_audit='false'
$env:npm_config_fund='false'
$env:npm_execpath=Join-Path (Split-Path (Get-Command node.exe).Source) 'node_modules/npm/bin/npm-cli.js'
$env:PATH="$(Join-Path $dir 'tool\node_modules\node-win-x64\bin');$env:PATH"
function Invoke-ReleaseNpm { & node $env:npm_execpath @args }
Set-Alias -Name npm -Value Invoke-ReleaseNpm -Scope Local
npm install --offline --prefix .scratch/d2/tool --ignore-scripts --no-audit --no-fund node-win-x64@24.22.3 --loglevel=error
node -v
npm -v
```

| 顺序 | 验收命令或切片 | 退出码 | 结果 |
| --- | --- | ---: | --- |
| 1 | Profile 定向 | 0 | 12/12，失败 0 |
| 2 | Profile 自测 | 0 | 12/12，失败 0，同一组用例 |
| 3 | packaged 自测 | 0 | 7/7，失败 0 |
| 4 | typecheck | 0 | 服务端与客户端 TypeScript 两项通过 |
| 5 | build | 0 | 清理、服务端编译与声明、客户端打包完成，client.js 651.9 kb |
| 6 | verify:sidebar | 0 | 0.37.0 声明和实际注册表均通过，5 个页签，重复注册拒绝、混合会话、通知、释放、重挂均符合预期 |
| 7 | test:client | 0 | 234/234，失败 0，含指定 Chrome 的测量 |
| 8 | v3 单元与集成 | 0 | 116/116，失败 0，含宿主全链路和 12 项观测 |
| 9 | v2、边界、custody、三套 conformance、CCE/VAF 适配器 | 0 | 199/199，失败 0，本轮列表长于 D-1 的 108 项 |
| 10 | 计量、异构路由、两组基准回归 | 0 | 44/44，失败 0 |
| 11–12 | 五臂，8 与 512 | 各 0 | 每组 6×5 个工作负载单元，另有 5 个抽象路由对照 |
| 13 | 离线打包启动 | 0 | 3/3 模式通过，另有独立客户端进程。内嵌 packaged 通过 CCE 13/13、VAF 44 个成员与 4 个工具成员 |
| 14–16 | formal 统一验证 | 各 0 | 24 个构建任务、fresh 重放和全量声明审计均通过 |

以下顺序与表格逐行对应。Lean 在 `formal` 子目录独立执行。

```powershell
node --test tests/unit/verify-sota-profile-boot.test.mjs
node scripts/verify-sota-profile-boot.mjs --self-test
npm run test:verify-packaged
npm run typecheck
npm run build
npm run verify:sidebar
npm run test:client
node --import tsx/esm --test "tests/unit/mesh/v3/**/*.test.ts" "tests/integration/mesh/v3*.test.ts" "tests/integration/mesh/v3/**/*.test.ts"
node --import tsx/esm --test tests/integration/mesh/sota-mesh-v2-fullstack.test.ts tests/integration/mesh/sota-mesh-v2-boundary-qa.test.ts tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts "tests/unit/mesh/custody*.test.ts" tests/integration/mesh/custody-plugin.test.ts tests/integration/custody-conformance.test.ts tests/integration/cce/conformance.test.ts tests/integration/mesh-conformance.test.ts tests/integration/cce/dsh-adapter.test.ts tests/integration/vaf/dsh-adapter.test.ts
node --import tsx/esm --test tests/unit/mesh/kernel/token-economics.test.ts tests/integration/mesh/kernel/heterogeneous-routing.test.ts tests/unit/mesh/sota-v2-benchmark.test.ts tests/unit/mesh/sota-v3-vs-all-benchmark.test.ts
node --import tsx/esm experiments/mesh/sota-v3-vs-all-benchmark.ts --seed=20261230 --samples=8 --markdown
node --import tsx/esm experiments/mesh/sota-v3-vs-all-benchmark.ts --seed=20261230 --samples=512 --markdown
node scripts/verify-sota-profile-boot.mjs --offline
Push-Location formal
lake build
lake env leanchecker --fresh --verbose Mesh
lake env lean -DautoImplicit=false -DwarningAsError=true Audit.lean
Pop-Location
```

### Lean 审计

`lake build` 在关闭 autoImplicit、警告视为错误的配置下完成。`leanchecker` 输出 `replaying Mesh with --fresh`。`Audit.lean` 按定义模块逐个核查引用公理，包含生成项和命名空间外的项目声明。三条命令各 0 警告，主库与审计入口扫描 `sorry`、`admit` 均为 0，未发现项目自设公理。

| 定义模块 | 显式定理 | 公开 | 私有 | 含生成项的定理 | 全部声明 | 公理依赖全集 |
| ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 10 | 214 | 202 | 12 | 787 | 1,758 | `propext`、`Quot.sound`、`Classical.choice` |

### 五臂结果

同一 seed `20261230`，每个规模共六种负载（原子任务、并行、争用、未验证完成、撤权、故障），按臂求和。`samples` 表示样本规模，每种规模仅运行一个种子。下表直接取 CLI 的 `Six workload totals`。`accepted/units` 为验收数/总数，`tokens` 为字节估计用量，`teq` 为脚本权重折算量，`yPerM`、`yPerMEq` 是每百万单位验收量，`spanMs` 为六个模拟跨度之和。独立的 `fleet` 抽象路由对照未计入。

#### samples=8

| arm | accepted | units | tokens | teq | yPerM | yPerMEq | spanMs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| solo-strong | 16 | 18 | 4618 | 17662 | 3464.703 | 905.9 | 92126 |
| dsh-native-team | 16 | 18 | 5410 | 19318 | 2957.486 | 828.243 | 49277 |
| swarm-broadcast | 16 | 18 | 9783 | 31194 | 1635.49 | 512.919 | 50777 |
| dsh-atn-mesh-v2 | 18 | 18 | 26072 | 40317.5 | 690.396 | 446.456 | 53662 |
| dsh-atn-clean-slate-v3 | 18 | 18 | 2726 | 2658.5 | 6603.081 | 6770.735 | 97155 |

#### samples=512

| arm | accepted | units | tokens | teq | yPerM | yPerMEq | spanMs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| solo-strong | 16 | 18 | 67219 | 268066 | 238.028 | 59.687 | 91591 |
| dsh-native-team | 16 | 18 | 69734 | 276614 | 229.443 | 57.842 | 49060 |
| swarm-broadcast | 16 | 18 | 147140 | 580622 | 108.74 | 27.557 | 50560 |
| dsh-atn-mesh-v2 | 18 | 18 | 57366 | 76816.5 | 313.775 | 234.325 | 53373 |
| dsh-atn-clean-slate-v3 | 18 | 18 | 34240 | 34024 | 525.701 | 529.038 | 49833 |

两次 v3 的汇总原始和加权收益均排第一。短输入并行任务合成 1 次请求，v3 用 221 个代理 token、21,362 ms，Team 用 617 个、6,253 ms。长输入下 v3 用 4 次请求、7,243 个、5,342 ms，v2 用 12,329 个、6,122 ms。两次 v3 汇总跨度均长于 Team。短原子任务 v3、Solo 和 v2 都是 69 个，长原子任务 v3 是 1,805 个，另两者均 1,804 个。两组 `fleet` 的 v3 均选 HL，收益 1、用量 5。

在这些合成整数任务中，脚本求解能力、验证器、缓存、权重和时延由实验设定。批处理、宿主验收与路由共同变化，不能把差额全部归给某个模块。单一种子与两种规模不足以估算置信区间、供应商账单或真实任务成功率。

### 发布包与 Profile

`dsh-atn-1.0.0-alpha.1.tgz` 含 434 个文件，SHA-256 为 `dd04fcf6c70618ca557f671d3575605f2fde5ba983d68cfbd08b4e53e1ee9b3d`。验证器在一次性项目视图中执行 `npm run build`、`npm pack --ignore-scripts --json --pack-destination <本次目录>`、`npm run verify:packaged`、`npm run verify:sidebar`。另一个干净目录安装 tarball，比较锁文件 integrity、补丁 SHA-256、安装版本、真实路径与导出声明。工作进程从安装包直接导入 `dsh-atn/v3` 和 `dsh-atn/conformance/mesh/v3`，核对三个宿主入口、两个 runner 接口、12 个用例名及独立断言函数。12 组观测值的执行来自 v3 全栈切片。打包探测验证导入与注册，不把导入计为跑完业务用例。

| Profile | 原生选择器增量 | 公开投影 | 真实 Typert Gateway 挂载端点 | ACTIVE |
| --- | --- | --- | --- | ---: |
| 默认 | 无，仅列出插件的 atn、cce、vaf | 无 Mesh 投影 | 无 Mesh 端点 | 218/218 |
| 仅 v2 | `mesh-v2`，另有可解析的隐藏别名 `atn-mesh` | `dsh-atn:mesh-v2` 返回 null | `dsh-atn/getSnapshot`、`dsh-atn/executeControl`、`dsh-atn/subscribe`、`dsh-atn/mesh-v2` | 218/218 |
| 仅 v3 | `mesh-v3` | `dsh-atn:mesh-v3` 仅返回 `{"available":false}` | `meshv3/snapshot`、`meshv3/subscribe`、`meshv3/control` | 218/218 |

对三个 Profile 逐一检查 `agentPresets.list/resolve/inspectCompositions/remoteExportList`、七个 bundle fiber 和全部启用条目。两项公开投影均排除在摘要外。每个进程向七个端点发起进程内调用，目标为不存在的会话。未挂载时要求 `gateway/invocation-unavailable`，已挂载时一元调用必须返回 null，流必须不产生帧并结束。v3 关闭后以只读 SQLite 核验新库 WAL 与空 `runs` 表。这里没有行使授权控制。带授权的 Session、撤权、读后审批和集成引用更新由 [v3-fullstack.test.ts](../../../tests/integration/mesh/v3-fullstack.test.ts) 用真实宿主组件及脚本模型验证。

独立客户端进程把安装包中实际 Sidebar service 和 store 与打包后的 `dsh-atn/client` 一起装入 Cordis/jsdom。先有三个旧预设，再加入 v2，加入 v3 后共五个页签。逐个检验适用会话、交叉会话及不存在会话，再移走 v2，确认 v3 可独立保留。释放后注册表和订阅清空。会话列表、连接、槽位、语言和 UI primitives 由夹具提供。这里验证的是注册过程，未在完整 Web Profile 中渲染面板。另行运行的 `verify:sidebar` 使用上游源码契约。

每个 Profile 有独立进程、目录、HOME、DSH_HOME、应用数据和临时目录。禁用 web-runtime、harness-dev-context、remote-connection、modules、两项 HMR 和两项遥测。三个 Profile 各使用一个临时 `127.0.0.1:0` 监听，正常 shutdown 后均为 0。含客户端在内四个进程的网络尝试、模型调用、Node 权限审计范围外写入和剩余资源均为 0。使用 npm 离线缓存副本，未读写或对比用户 Profile。网络防护覆盖 Socket.connect、fetch、UDP 创建与监听地址，文件写入使用 Node 权限审计。原生扩展直接发起的系统调用不在该审计覆盖范围，不能外推为操作系统级隔离证明。

<details>
<summary>本轮真实离线启动 JSON（保留原字段和值）</summary>

```json
{
  "node": "v24.22.3",
  "npm": "11.17.0",
  "offline": true,
  "tarball": "dsh-atn-1.0.0-alpha.1.tgz",
  "sha256": "dd04fcf6c70618ca557f671d3575605f2fde5ba983d68cfbd08b4e53e1ee9b3d",
  "files": 434,
  "entries": [".","./mesh","./v3","./conformance/mesh/v3","./conformance/mesh/v2","./conformance/mesh","./client"],
  "patch": "./cordis.patch.yml",
  "packaged": {
    "contracts": 13,
    "passedContracts": 13,
    "vafMembers": 44,
    "vafToolMembers": 4
  },
  "contract": {
    "basis": "compiled-upstream-source",
    "declarationSha256": "294b28ac49d3d2ba2c33be8bb4d460e350bb96f775a91a3e006724cca6e13d9d",
    "registry": {
      "version": "0.37.0",
      "registered": true,
      "tabIds": ["atn-network","cce-mesh","vaf-control-plane","dsh-atn:mesh","dsh-atn:mesh-v3"],
      "duplicateRejected": true,
      "disposed": true,
      "remounted": true,
      "presetGating": true,
      "mixedSessions": true,
      "registryNotifications": true,
      "bottomOnly": false,
      "rpcCalls": 0,
      "modelCalls": 0,
      "implementationBasis": "provider src/client/service.ts and src/client/shell/state.ts",
      "hostUi": "fixture-only; not rendered",
      "hostActivation": "not-tested-by-this-check"
    }
  },
  "peers": {
    "default": "ERESOLVE",
    "legacyPeerDeps": true,
    "overrides": false,
    "conflict": ["@deepseek-ai/cordis","^4.3.0","dsh-better-sidebar@0.37.0"],
    "pinnedCliPeers": 19,
    "enginesDsh": ">=0.4.0-rc.1 <0.5.0",
    "agentPeer": "^0.4.0-rc.1"
  },
  "client": {
    "version": "0.37.0",
    "meshV2Tab": true,
    "meshV3Tab": true,
    "tabIds": ["atn-network","cce-mesh","vaf-control-plane","dsh-atn:mesh","dsh-atn:mesh-v3"],
    "rpcCalls": 0,
    "disposed": true,
    "meshV3Cases": ["checklist","accounting","routing","partition","transport","cutoffs","waiting","writes","evidence","quarantine","sidebar","boundary"],
    "networkAttempts": 0,
    "modelCalls": 0,
    "outsideWrites": 0,
    "loopbackServers": 0,
    "listening": 0,
    "remaining": []
  },
  "default": {
    "runtime": "0.4.1-alpha.1",
    "started": ["@deepseek-ai/dsh-base","@deepseek-ai/dsh-web-app","dsh-better-sidebar","dsh-atn"],
    "skipped": [],
    "enabledEntries": 218,
    "inactiveEntries": [],
    "fibers": [
      {"id":"better-sidebar","state":2,"disabled":false},
      {"id":"atn","state":2,"disabled":false},
      {"id":"preset-atn","state":2,"disabled":false},
      {"id":"cce","state":2,"disabled":false},
      {"id":"preset-cce","state":2,"disabled":false},
      {"id":"vaf","state":2,"disabled":false},
      {"id":"preset-vaf","state":2,"disabled":false}
    ],
    "presets": ["atn","cce","vaf"],
    "broken": [],
    "offered": ["atn","cce","vaf"],
    "projections": [],
    "endpoints": [],
    "sqliteWal": false,
    "networkAttempts": 0,
    "modelCalls": 0,
    "outsideWrites": 0,
    "loopbackServers": 1,
    "listening": 0,
    "remaining": []
  },
  "v2": {
    "runtime": "0.4.1-alpha.1",
    "started": ["@deepseek-ai/dsh-base","@deepseek-ai/dsh-web-app","dsh-better-sidebar","dsh-atn"],
    "skipped": [],
    "enabledEntries": 218,
    "inactiveEntries": [],
    "fibers": [
      {"id":"better-sidebar","state":2,"disabled":false},
      {"id":"atn","state":2,"disabled":false},
      {"id":"preset-atn","state":2,"disabled":false},
      {"id":"cce","state":2,"disabled":false},
      {"id":"preset-cce","state":2,"disabled":false},
      {"id":"vaf","state":2,"disabled":false},
      {"id":"preset-vaf","state":2,"disabled":false}
    ],
    "presets": ["atn","cce","vaf","mesh-v2","atn-mesh"],
    "broken": [],
    "offered": ["atn","cce","vaf","mesh-v2"],
    "projections": ["dsh-atn:mesh-v2"],
    "endpoints": ["dsh-atn/getSnapshot","dsh-atn/executeControl","dsh-atn/subscribe","dsh-atn/mesh-v2"],
    "sqliteWal": false,
    "networkAttempts": 0,
    "modelCalls": 0,
    "outsideWrites": 0,
    "loopbackServers": 1,
    "listening": 0,
    "remaining": []
  },
  "v3": {
    "runtime": "0.4.1-alpha.1",
    "started": ["@deepseek-ai/dsh-base","@deepseek-ai/dsh-web-app","dsh-better-sidebar","dsh-atn"],
    "skipped": [],
    "enabledEntries": 218,
    "inactiveEntries": [],
    "fibers": [
      {"id":"better-sidebar","state":2,"disabled":false},
      {"id":"atn","state":2,"disabled":false},
      {"id":"preset-atn","state":2,"disabled":false},
      {"id":"cce","state":2,"disabled":false},
      {"id":"preset-cce","state":2,"disabled":false},
      {"id":"vaf","state":2,"disabled":false},
      {"id":"preset-vaf","state":2,"disabled":false}
    ],
    "presets": ["atn","cce","vaf","mesh-v3"],
    "broken": [],
    "offered": ["atn","cce","vaf","mesh-v3"],
    "projections": ["dsh-atn:mesh-v3"],
    "endpoints": ["meshv3/snapshot","meshv3/subscribe","meshv3/control"],
    "sqliteWal": true,
    "networkAttempts": 0,
    "modelCalls": 0,
    "outsideWrites": 0,
    "loopbackServers": 1,
    "listening": 0,
    "remaining": []
  }
}
```

</details>

## 4　原生安装与启用

1. **先验包。** 准备上节环境与锁定依赖，在独立检出目录执行 `node scripts/verify-sota-profile-boot.mjs --offline`。验证器自动重建、打包、安装、启动、关闭并清理。需要独立分发文件时，在构建后执行 `npm pack --ignore-scripts --pack-destination <已有的临时目录>` 并核对哈希。冷缓存机器需要预先准备依赖。此处只验收本地包。
2. **安装固定版本。** 在新的隔离安装目录放置下列 `package.json`，tarball 放在上一级。React 与 jsdom 供客户端验证使用。执行 `npm install --offline --ignore-scripts --no-audit --no-fund`。普通共装本次返回 `ERESOLVE`。Sidebar 的 `engines.dsh` 为 `>=0.4.0-rc.1 <0.5.0`，agent peer 为 `^0.4.0-rc.1`，首个冲突是 Sidebar 声明的 Cordis `^4.3.0` 与固定预发布版 `4.3.1-alpha.1`。DSH 加载器实际接受此组合，npm 的默认 peer 解算仍失败。
3. **仅在上述冲突发生时回退。** 在另一空目录仅声明 `@deepseek-ai/dsh@0.4.1-alpha.1`，执行 `npm install --offline --package-lock-only --ignore-scripts`。从 `package-lock.json` 的 `packages` 中提取路径匹配 `^node_modules/@deepseek-ai/[^/]+$` 且 `peer === true` 的精确版本，本次为 19 个。合并进安装清单，保留直接依赖的固定版本，再执行 `npm install --offline --ignore-scripts --no-audit --no-fund --legacy-peer-deps`。不能单独依赖此选项补齐 peer。自动化实现见 [cliPeerPins 和 installHost](../../../scripts/verify-sota-profile-boot.mjs)。Profile 安装未加 overrides 或 force，嵌套的旧 `verify:packaged` 另用 `--force` 验证 CCE/VAF，二者结论分开。
4. **由宿主装载。** 在独立 `DSH_HOME` 下，按 `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`、`dsh-better-sidebar`、`dsh-atn` 顺序交给 `initProfile`。使用所装 CLI 的 `INSTALL_ANCHOR`、`loadProfile` 和 `runProfile`。验证器的 `boot` 函数给出已运行的完整调用与关闭方式。保持包内默认开关，实验时通过 `patchFiles` 只覆盖 `atn` 行，重新启动后用原生选择器进入对应预设。
5. **补齐可信宿主绑定。** v2 由 `ctx.meshV2.open(agent, options)` 注入工作区、材料与验收器，私有控制需配置可信 `meshV2Authority` 或兼容来源。v3 每个写者使用独占的新绝对 SQLite 路径，提供 `meshV3Authority.connectionOf/currentEpochs/watch`，再对当前预设的本地根 Agent 调用 `ctx.meshV3.open(agent, options)`。按 `MeshV3Options` 提供隔离 Session、工作区、预算、路由与上限、凭证、目标、判据和检查。只开开关不能产生已授权运行。实验结束关闭宿主，移除临时覆盖。

```json
{
  "private": true,
  "type": "module",
  "dependencies": {
    "@deepseek-ai/dsh": "0.4.1-alpha.1",
    "@deepseek-ai/dsh-agent": "0.4.1-alpha.1",
    "@deepseek-ai/cordis": "4.3.1-alpha.1",
    "@deepseek-ai/schemastery": "3.21.1-alpha.1",
    "dsh-better-sidebar": "0.37.0",
    "dsh-atn": "file:../dsh-atn-1.0.0-alpha.1.tgz",
    "react": "18.3.1",
    "react-dom": "18.3.1",
    "jsdom": "26.1.0"
  }
}
```

实验覆盖二选一。以下 JavaScript 在各自新建的临时工作目录内生成，`resolve` 来自 `node:path`。将所选数组序列化为 JSON 即可作为 YAML 补丁。默认模式不添加这两项。

```js
const v2 = [{ id: 'atn', config: { enableMeshV2: true } }]
const v3 = [{ id: 'atn', config: {
  enableMeshV3: true, meshV3: { database: resolve('mesh-v3.sqlite') }
} }]
```

## 5　仍未通过的宿主和真实模型门槛

**Tier B 保持 `wholeTurnAtomicRollback: false`。** [HostBridge](../../../src/mesh/dsh/host-bridge.ts) 的局部钩子能在特定步骤拒绝或过滤，无法撤销已经公开的流、工具副作用或持久记录。单 Session 校验追加也不等同于全树事务。下表是额外独立复跑，全部使用原断言。失败保留，未混入前面的指定通过切片。

| 切片 | 通过/总数 | 失败 | 退出码 | 实际观察 |
| --- | ---: | ---: | ---: | --- |
| HostBridge | 8/8 | 0 | 0 | API 与能力边界符合声明 |
| T1 | 1/4 | 3 | 1 | 未读引用在文字与参数组合、纯文字、纯参数三种情况下未实现整轮原子拒绝 |
| T2 | 22/24 | 2 | 1 | 未读发送仍有轮内副作用，冷恢复撤权未阻止收件 |
| T3 | 12/13 | 1 | 1 | 停止后的迟到唤醒仍可创建新工作 |
| T4 | 15/18 | 3 | 1 | 异步查找后追加前未复核模式，关闭后投影缓存与历史重放仍暴露旧任务 |

```powershell
node --import tsx/esm --test tests/integration/mesh/host-bridge.test.ts
node --import tsx/esm --test tests/integration/mesh/admission.test.ts
node --import tsx/esm --test tests/integration/mesh/peers.test.ts tests/integration/mesh/recovery.test.ts
node --import tsx/esm --test tests/integration/mesh/limits.test.ts tests/integration/mesh/stop.test.ts
node --import tsx/esm --test tests/integration/mesh/team.test.ts
```

T1–T4 合计 50/59，失败 9，取消、跳过和 TODO 均为 0。[上游兼容记录](upstream-compat-report.md)末轮曾为 49/59，T2 父级结算有波动，本次通过不能据此认定已修复。未运行全仓 `npm test`。历史 claims-audit 和 T5 的失败记录维持原结论。

[宿主 H01–H09](../autonomous-mesh/dsh-host-requirements.md) 仍列为 unsupported。启用前须由宿主在真实入口逐项证明。

| 编号 | 缺口 |
| --- | --- |
| H01–H03 | H01 整轮一次提交或丢弃，H02 模型流、工具批次和诊断统一受控出口，H03 全树工作区身份绑定 |
| H04–H06 | H04 撤权与实际受理同步决定，H05 历史进入上下文前重新授权，H06 物理派发计量和全树硬限额 |
| H07–H09 | H07 全树先封锁再排空，H08 本机连接和登录代次证明，H09 原生观察面按查看者在服务端过滤 |

单写者恢复要求旧写者已退出。Git 引用与 SQLite 没有跨系统原子提交，崩溃后仍须核对意图、引用和回执。临时审批上下文丢失后不得假定可以恢复。真实付费 LLM T6、供应商用量和账单、生产权限及端到端质量均未验收。**在真实 T6 与宿主门槛通过前，两个开关继续默认关闭。**
