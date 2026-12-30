<div align="center">

# dsh-ATN

**First-Principles Multi-Agent Collaboration OS for DeepSeek Harness**

**DeepSeek 主导的异构多模型协作操作系统 · Clean-Slate v3**

[![npm 0.8.0](https://img.shields.io/badge/npm-0.8.0-CB3837.svg)](#install)
[![DeepSeek Harness 0.4.0-rc.2 | 0.4.1-alpha.1](https://img.shields.io/badge/DeepSeek%20Harness-0.4.0--rc.2%20%7C%200.4.1--alpha.1-4169E1.svg)](#install)
[![Better Sidebar 0.37.0 Native (5 Tabs)](https://img.shields.io/badge/Better%20Sidebar-0.37.0%20Native%20%285%20Tabs%29-087F8C.svg)](#sidebar)
[![Lean 4.36.0 (214 Theorems · 0 sorry)](https://img.shields.io/badge/Lean-4.36.0%20%28214%20Theorems%20%C2%B7%200%20sorry%29-4338CA.svg)](#proofs)
[![License MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](#license)
[![Upstream RFC #17017](https://img.shields.io/badge/Upstream%20RFC-%2317017-24292F.svg)](https://github.com/deepseek-ai/deepseek-harness/discussions/17017)

[安装](#install) · [架构](#architecture) · [Lean 证明](#proofs) · [实验](#results) · [侧栏](#sidebar) · [验证](#verify) · [宿主边界](#boundary) · [文档](#docs) · [变更记录](CHANGELOG.md)

</div>

每轮重发全部历史时，常驻 Agent 聊天室的累计输入会随轮数平方增长，固定出度的 Mesh 只能限制邻居数，无法限制每条边上反复传送的历史。

Clean-Slate v3 从 **Output-per-Token（$Y/T$）** 出发，先约定什么算交付，再用 Lean 4 证明的条件判断何时值得拆分、换模型或传递证据。

宿主用单写者 SQLite WAL 事务认领工作、预留预算，通过 `prepareCall` 按需发起不带工具声明的推理，在隔离的 Git worktree 中验收候选，审批后通过 CAS 更新集成引用。

> **0.8.0 发布范围**　开箱可选 `atn`、`cce`、`vaf`。Mesh v2 与 v3 均为实验预设，默认关闭。[发布验收](docs/specs/sota-mesh-v2/FINAL-RELEASE-REPORT.md)与安装实测使用 `1.0.0-alpha.1` 候选包。页首版本标注发布目标，按包名安装须等目标 registry 提供 `0.8.0`。

<a id="install"></a>

## 从 DeepSeek Harness 插件页安装

1. 在 DeepSeek Harness（DSH）`0.4.0-rc.2` 或 `0.4.1-alpha.1` 打开目标 Web Profile，进入 **插件 → 添加插件 → 安装第三方插件**。
2. **npm 发布并同步后**输入 `dsh-atn@0.8.0`。使用本地构建时，粘贴可信 `.tgz` 在 **DSH 宿主机上的绝对路径**。远程宿主读不到浏览器所在机器的文件。
3. 核对来源和版本，确认安装，单独点击 **启用**，按提示 **重启该 Profile**。打开预设选择器，检查下表前三项。
4. 如需原生侧栏，在同一 Profile 安装并启用 `dsh-better-sidebar@0.37.0`，按提示重启。也可先装侧栏。没有 Sidebar 时保留 ATN 顶栏入口，Mesh 会话在顶栏提示如何启用侧栏。

| 预设 | 适合的任务 | Better Sidebar 原生页签 |
| --- | --- | --- |
| `atn` · ATN | 按邻接关系分工、换边，核对证据归属 | `atn-network` |
| `cce` · CCE Mesh | 用合同 DAG、能力授权和证据溯源组织工作 | `cce-mesh` |
| `vaf` · Verifiable Agent Fabric | 追踪静态 Mission、证据与预算 | `vaf-control-plane` |
| `mesh-v2` · 需启用 | 比较 Solo / Team 路由，查看任务板和租约 | `dsh-atn:mesh` |
| `mesh-v3` · 需启用 | 按验收项计分，审查候选并批准交付 | **`dsh-atn:mesh-v3`** |

**安装验证范围**　宿主需有 pnpm 和可用依赖源。为 RC.2 构建本地包时，请使用含安装适配的源码（验证快照 `2d803a5`）。RC.2 会拒绝较早的 `f1aa092` 基线包。两个 DSH 版本各验证了无侧栏按包名安装、先启用侧栏再安装、本地绝对路径安装，6 次均通过原生管理器安装、启用和冷启动。用户无需手改 Profile、补 peer 或传 npm 兼容参数。按包名测试用本机 registry，调用插件页对应的服务接口，未测公网分发、市场收录或浏览器点击。详见[安装记录](#evidence)。

### 仅在隔离 Profile 试用 Mesh

[随包配置](cordis.patch.yml)已注册三个默认预设。下面是 `id: atn` 的默认开关，正常安装无需添加补丁。

```yaml
- id: atn
  config:
    enableMeshV2: false
    enableMeshV3: false
    meshV3: {}
```

实验时只选一个补丁，交给宿主的 `patchFiles` 并重启。示例在新建的隔离工作目录中生成绝对路径，每个 SQLite 库仅允许一个写者。

```js
import { resolve } from 'node:path'

const v2 = [{ id: 'atn', config: { enableMeshV2: true } }]
const v3 = [{ id: 'atn', config: {
  enableMeshV3: true,
  meshV3: { database: resolve('mesh-v3.sqlite') }
} }]
```

开关只注册预设和服务。**可信宿主**还要为当前会话提供运行所需的授权和资源。

- v2 由 `ctx.meshV2.open(agent, options)` 注入工作区、材料与验收器，私有控制需要 `meshV2Authority` 或兼容来源。[v2 接入示例](tests/integration/mesh/sota-mesh-v2-fullstack.test.ts)
- v3 由宿主实现 [`MeshV3Authority`](src/mesh/v3/preset.ts#L20) 的连接鉴权、当前代次读取及撤权通知。使用当前预设的本地根 Agent，按 [`MeshV3Options`](src/mesh/v3/controller.ts#L36) 绑定隔离 Session、仓库、预算、路由上限、材料凭证、目标与独立检查。[v3 完整示例](tests/integration/mesh/v3-fullstack.test.ts#L113)

```ts
// 以下值由可信宿主提供。授权服务先于运行注册。
ctx.provide('meshV3Authority', { connectionOf, currentEpochs, watch })
const run = ctx.meshV3.open(agent, options)
```

在 [H01–H09](#boundary) 与大规模真实模型 T6 验收通过前，两个开关保持默认关闭。

<a id="architecture"></a>

## Clean-Slate v3 的协作单位是一次可验收的交付

假设一次会话调用 $K$ 轮，每次带上固定前缀 $P$，每轮再留下 $g$ 个 token。若逐轮完整重放，累计输入为 $KP+gK(K-1)/2$。拆分上下文能减少重放，却要重新加载前缀和交接材料。v3 将这些代价放在一起比较，按实际证据依赖决定谁需要读什么。

```mermaid
flowchart TD
    D1["D1 · 冻结验收清单 J<br/>效果去重 · 权重 · 依赖 · 独立判据"]
    D2["D2 · Dinkelbach 路由与 bestChunks DP<br/>比较整组收益、重放和交接成本"]
    D3["D3 · Node SQLite WAL 单写者<br/>事务认领 · 三维预留 · 写租约"]
    D4["D4 · 临时 DSH prepareCall 与受控 Git worktree<br/>空工具推理 · 联合检查 · 审批后 CAS"]
    D5["D5 · 可选 mesh-v3 预设与 Typert 控制器<br/>meshv3/snapshot · meshv3/subscribe · meshv3/control"]
    D6["D6 · Better Sidebar 0.37.0<br/>Mission Control 五个视图"]
    D1 --> D2 --> D3 --> D4 --> D5 --> D6
    D6 -. 读取审查版本后批准 .-> D5
    D5 -. 复核授权与目标旧值 .-> D4
```

**如何计分**　同一用户效果只计一次。独立检查通过、依赖有效、按时交付且观察窗结束后仍有效的权重计入 $Y$。撤回会扣除该项和因依赖它而失效的后续项。用量明细完整时，$T=\sum(U+H+W+O)$，依次计入未缓存输入、缓存读、缓存写和输出，失败与修复照计。多次运行用 $\sum Y/\sum T$，零用量交付单列。

**如何分工**　[异构设计](docs/specs/sota-mesh-v2/heterogeneous-deepseek-design.md)以 DeepSeek Flash 和 Pro 为主要候选。宿主先检查授权、预算和质量下限，再比较直接推理、拆分与升级。异族复核需要独立授权和收益证据。当前 D5 一次启动处理一个受控编辑，模型只提议候选，宿主检查合并树。若审批后目标已变，比较并交换（CAS）失败，旧批准失效。

**一次交付如何记账**　[D5 脚本模型用例](docs/specs/sota-mesh-v2/v3-d5-fullstack-report.md)冻结了权重为 2、3、5 的三项。审核前 $Y=0$，交付后 $Y=10$。撤回第一项时，依赖它的第二项也失效，$Y$ 回落到 5，已用的 24 个 token 仍留在账上。

### 协作机制对照

| 系统 | 协调方式 | v3 对应的决策 |
| --- | --- | --- |
| [Claude Code Ultra Code（`ultracode`）](https://code.claude.com/docs/en/workflows) | Claude 编写动态工作流，脚本编排多路子代理 | 宿主限定可行候选，保留可复核的共同价格证书 |
| [Claude Code Agent Teams](https://code.claude.com/docs/en/agent-teams) | 队友使用独立上下文，直接通信，可共享任务列表 | 按最终效果去重，分别核算每次重读和核验 |
| [Google Antigravity Swarm](https://antigravity.google/docs/swarm/) | 协调者、具名工作者与验证者经共享消息板协作 | 按授权读者比较直送、引用和取回的成本 |
| [DeepSeek Harness Native Agent Team](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/team/README.md) | 子代理树共享任务归属和依赖，任务板随根 Session 保存 | 复用预设、Session 与 Gateway，认领、预留和回执由独立事务库管理 |
| [Legacy ATN](src/runtime.ts) | 点对点通信、动态换边、14 条出站通道的凭证检查 | 从证据的实际消费者推导连接，不预设固定出度 |
| [Mesh v2](src/mesh/kernel/index.ts) | Solo / Team 路由、任务 DAG、共享板、回执与租约 | 在派发前求解分块和选路，持久化判决，按版本批准写入 |

外部产品只比较公开文档描述的机制。**未与这些产品进行直接线上性能对测**。下文的 Team 和 Swarm 指实验协议或脚本策略。

<a id="proofs"></a>

## Lean 4.36.0 形式化验证

[统一审计](docs/specs/sota-mesh-v2/FINAL-RELEASE-REPORT.md)覆盖 10 个模块、**214 条显式定理**（202 条公开、12 条私有）、**1,758 个声明**（含生成项），**0 `sorry`**、0 `admit`。[审计入口](formal/Audit.lean)核查的公理依赖仅有 `propext`、`Quot.sound`、`Classical.choice`。

### 为什么逐题选效率最高的模型会输？

用 Flash、Pro 代称两档合成候选。每格为 $(Y,T)$，先看每题自己的产出率。

| 任务 | Flash | Pro | 逐题贪心 | 整组最优 |
| --- | --- | --- | --- | --- |
| A | $(1/3,1)$ | $(1,4)$ | Flash | Pro |
| B | $(0,1)$ | $(1/3,4)$ | Pro | Flash |

两种混合方案都花 5 个 token。把额外的 3 个 token 投给 A，能多得 $2/3$，投给 B 只能多得 $1/3$。若 B 必须取得正收益，宿主须先剔除不合格选项，再求解。

### 七组决定调度行为的证明

1. [`refute_ratio_partition`](formal/Mesh/HeterogeneousTokenOpt.lean#L333)　上例逐题贪心只有 $2/15$，全 Flash 与全 Pro 均为 $1/6$。Dinkelbach 在这组候选上选 Pro、Flash，达到 $1/5$。
2. [`network_optimal_iff`](formal/Mesh/HeterogeneousTokenOpt.lean#L48)　分母为正时，最优比率 $q^\ast$ 给出共同影子价格。所选可行方案满足 $Y-q^\ast T=0$，其余所有可行方案的同一差值均不大于零。反过来，这两条足以证明最优。
3. [`no_free_cascade`](formal/Mesh/HeterogeneousTokenOpt.lean#L403) 与 [`strong_optimal_iff`](formal/Mesh/HeterogeneousTokenOpt.lean#L435)　设 Flash、Pro 的收益与用量为 $(u,\ell)$、$(b,h)$，验证耗用 $v$，Flash 通过概率为 $p$、通过时收益为 $a$，拒绝后调用一次同分布的 Pro。若 $u\ge0$ 且 $pa\le u$，级联无法同时胜过两种直达方案。当 $a>0$ 时，直达 Pro 严格胜过另两者当且仅当 $uh<b\ell$ 且 $p<b(\ell+v)/(ah)$。
4. [`independent_fanout_loss`](formal/Mesh/HeterogeneousTokenOpt.lean#L602)　独立同分布、单次成功率 $0<p\le1$、成本 $t>0$、成功只计一次时，全额付费的 Best-of-$k$（$k\ge2$）满足 $[1-(1-p)^k]/(kt)<p/t$。互补分工不满足这些前提。
5. [`best_chunks_spec`](formal/Mesh/NetworkTokenTopology.lean#L379)　在同质的 KV 缓存价格、前缀、增长与启动成本下，`bestChunks` 动态规划恰好覆盖给定轮数，且成本在所有合法分块中最低。
6. [`direct_beats_pointer`](formal/Mesh/NetworkTokenTopology.lean#L431)　正收益和正基础成本下，已知 $r$ 个必读者时，精准直送正文只需 $rM$，比另向 $N$ 人发送指针少花 $NP>0$。若对照为全文广播，指针仅在 [$(N-r)M>NP$](formal/Mesh/NetworkTokenTopology.lean#L418) 时更省。出度随读者变化。
7. [`kernel_gain`](formal/Mesh/HeterogeneousTokenOpt.lean#L575)　基础收益为正时，零增益控制动作只要多花正数 token，就会严格降低产出率。确定性等待、核验和去重可由宿主执行，新增模型 token 为 0，计算与工具费用另记。

这些结论适用于各自的数学模型。证书覆盖给定的可行集合，耦合预算与共享收益须一起建模。[D2 的截断搜索反例](docs/specs/sota-mesh-v2/v3-d2-decision-report.md)展示了遗漏候选的代价。Lean 证明不覆盖 TypeScript 实现、供应商成功率或生产权限。

在 `formal/`（[证明入口](formal/Mesh.lean)） 内按 [`lean-toolchain`](formal/lean-toolchain) 复验。

```sh
lake build
lake env leanchecker --fresh --verbose Mesh
lake env lean -DautoImplicit=false -DwarningAsError=true Audit.lean
```

<a id="results"></a>

## 实测与基准

### A · 付费 HY 4.1 Flash 三臂配对编码实验

**与 `team-v2` 相比，v3 的汇总 $Y/T$ 高 59.9%，少通过 1 个模块，墙钟时间多 23,511 ms。**若要求九个模块全部通过，本次只有 `team-v2` 达标。

2026-12-30，三臂都走 `dsh-opencode-go / hy4-flash`。**27/27 次 HTTP 200，合计 22,995 个真实 token**。其中烟测 1 次、90 token，单独计量。下表仅含 26 次编码请求的 22,905 token。每题使用相同基线、规格和整文件编辑模板。独立 Node 进程读取 TypeScript 文件、剥离类型后在受限 VM 中执行，隐藏测试的期望值留在 VM 外。每个模块通过全部用例且依赖成立才得 1 分。

| 方案 | 编码请求 | 验收 $Y$ | 原始 token $T$ | $10^6 Y/T$ | 四题墙钟合计（ms） |
| --- | ---: | ---: | ---: | ---: | ---: |
| `solo` | 7 | 0/9 | 6,161 | 0.00 | 39,143 |
| `team-v2` | 9 | **9/9** | 10,762 | 836.28 | 60,532 |
| `clean-slate-v3` | 10 | 8/9 | **5,982** | **1,337.35** | 84,043 |

`solo` 逐轮保留会话，7 次响应均未通过编辑格式校验，另 2 个依赖模块跳过，无法据此判断算法能力。`team-v2` 由宿主逐个派发并传递历史。v3 使用 D1–D4、临时 Session 和真实 Git worktree。计时包含推理、检查和本地 Git 操作。

| 同题对照 | Team-v2 → v3 验收 | token | 墙钟（ms） | v3 相对 Team-v2 的 $Y/T$ |
| --- | --- | ---: | ---: | ---: |
| T1 · 转义键值解析 | 1/1 → 1/1 | 968 → 771 | 8,646 → 11,176 | 1.26× |
| T2 · 四模块并行 | 4/4 → 4/4 | 5,854 → 2,027 | 25,465 → 23,978 | **2.89×** |
| T3 · 共享接口与两个依赖模块 | 3/3 → 3/3 | 3,024 → 1,445 | 20,398 → 33,025 | **2.09×** |
| T4 · 含负数的最短非空子数组 | **1/1 → 0/1** | 916 → 1,739 | 6,023 → 15,864 | 0× |

T2 的 v3 并行执行也缩短了墙钟时间。T3 先验证接口再传递，少用 token 但更慢。T4 允许收到首条反例后修复一次，v3 修复后仍错两例，包括全零数组、阈值为零时的非空约束。

**结论限于四道合成题，每题每臂一次。** 缓存字段缺失，订阅分项价格不可核验，等价用量和美元成本未知。无法由这组数据推断等质量下的整体收益、账单节省或大规模 T6 通过。[付费实验记录](#evidence)

### B · 确定性离线五臂架构基准

[基准脚本](experiments/mesh/sota-v3-vs-all-benchmark.ts)固定 `--seed=20261230`，汇总原子、并行、争用、未验证完成、撤权、故障六类负载。token 按字节估算，跨度是模拟值。**本表仅比较机制，未调用付费模型，不计入 T6。**

| 脚本策略 | 短输入验收 | 短输入估算 token | 短输入 $10^6 Y/T$ | 长输入估算 token | 长输入总跨度（ms） |
| --- | ---: | ---: | ---: | ---: | ---: |
| Solo · `solo-strong` | 16/18 | 4,618 | 3,465 | 67,219 | 91,591 |
| Team · `dsh-native-team` | 16/18 | 5,410 | 2,957 | 69,734 | 49,060 |
| Swarm · `swarm-broadcast` | 16/18 | 9,783 | 1,635 | 147,140 | 50,560 |
| Mesh v2 · `dsh-atn-mesh-v2` | 18/18 | 26,072 | 690 | 57,366 | 53,373 |
| Clean-Slate v3 · `dsh-atn-clean-slate-v3` | 18/18 | **2,726** | **6,603** | **34,240** | 49,833 |

短输入为 `--samples=8`，产出率取整。长输入为 `--samples=512`，各臂验收数与短输入相同。单看**并行负载**，短输入时 v3 合为 1 次请求，消耗 221 个估算 token，跨度 21,362 ms，Team 跨度为 6,253 ms。长输入时 v3 拆为 4 次请求，消耗 **7,243 个估算 token，跨度 5,342 ms**。两种规模下 v3 的六项总跨度均长于 Team。[五臂明细](docs/specs/sota-mesh-v2/v3-conformance-and-benchmark.md)

<a id="sidebar"></a>

## Better Sidebar 0.37.0 · 五个原生页签

[五个页签](#install)按会话预设显示。混合会话中 5/5 注册成功，注册阶段 RPC 和模型调用均为 0。选择 `mesh-v3` 后，打开 `dsh-atn:mesh-v3` 即可进入 **Mission Control**。该页签内有五个视图。

| 视图 | 操作者可以核对什么 |
| --- | --- |
| 交付 · Delivery | 已验收权重 $Y$、撤回、失败和阻塞，区分局部可见范围与完整结果 |
| 效率 · Efficiency | 三本账分别记录原始用量 $T$、按参考价折算的 $T_{\rm eq}$、含工具和计算的总成本 $C$。分列未缓存输入 U、缓存读 H、缓存写 W、输出 O，预留与实耗分开 |
| 路由 · Routing | Dinkelbach 影子价格、候选层级、选路理由和预测增量，对照可用的实测值 |
| 上下文 · KV Cache | 输入明细完整且分母为正时计算 $H/(U+H+W)$，查看初始化、重放、引用和取回的开销 |
| 可靠性 · Reliability | 等待期模型调用、未知回执、租约冲突与过期拒绝，读取审查摘要并确认 Git CAS 审批 |

**批准只对读过的版本生效。** 当前连接先读取审查，再提交运行修订、授权代次和审查版本。冲突返回 `409`，面板刷新并撤销确认。通过复核后，宿主只推进 `refs/mesh-v3/<run>/integration`。切换会话或撤权时清空旧视图。

[发布切片](docs/specs/sota-mesh-v2/FINAL-RELEASE-REPORT.md)的客户端测试 **234/234** 通过。[Chromium 布局测量](docs/specs/sota-mesh-v2/v3-d6-sidebar-report.md)覆盖 280、320、420 px，明暗两种配色，五个视图与三种控制状态，共 **48 组，0 处横向溢出**。测量使用独立面板，完整 DSH 主题外壳未纳入。

<a id="verify"></a>

## 包导出与复验

[`package.json`](package.json) 中的 `.` 对应 `dsh-atn`，其余子路径将 `.` 替换为包名即可导入。五套 conformance 共 **101 项**（46 + 13 + 21 + 9 + 12），计数来自公开契约与观察项，不能与测试通过数相加。

| ESM 入口 | 用途 | 检查项 |
| --- | --- | ---: |
| `dsh-atn` | [插件入口与 ATN 宿主 API](src/index.ts) | — |
| `./v3` | [D1–D5 契约、决策、存储、驱动和控制器](src/mesh/v3/index.ts) | — |
| `./mesh` | [Mesh v2 原生预设](src/mesh/preset.ts) | — |
| `./cce` | [Contract–Capability–Evidence](src/cce/index.ts) | — |
| `./vaf` | [Verifiable Agent Fabric](src/vaf/index.ts) | — |
| `./client` | [Web 客户端及侧栏注册](src/client/index.tsx) | — |
| `./tools` | [ATN 工具](src/tools.ts) | — |
| `./cce/tools` | [CCE 工具](src/cce/tools.ts) | — |
| `./cce/model-guard` | [CCE 模型调用守卫](src/cce/model-guard.ts) | — |
| `./vaf/tools` | [VAF 工具](src/vaf/tools.ts) | — |
| `./package.json` | [发布清单](package.json) | — |
| `./conformance` | [Legacy ATN custody，覆盖 14 条出站通道](conformance/README.md) | 46 |
| `./conformance/cce` | [CCE 协议契约](conformance/cce/README.md) | 13 |
| `./conformance/mesh` | [Mesh 宿主契约](conformance/mesh/README.md) | 21 |
| `./conformance/mesh/v2` | [`runMeshV2Conformance`](conformance/mesh/v2.mjs) | 9 |
| `./conformance/mesh/v3` | [`runMeshV3Conformance`](conformance/mesh/v3.mjs) | 12 |

### 从源码复验

准备 Node.js `^24.22.3 || >=26.13.1`、npm、Git。将 `SIDEBAR_PACKAGE_DIR` 指向 Better Sidebar `0.37.0` 的已审查源码目录，`MESH_V3_BROWSER` 指向 Chrome 可执行文件，均使用绝对路径。在仓库根目录运行下列命令，Lean 单独执行[三条验证命令](#proofs)。

```sh
npm ci --ignore-scripts
npm run typecheck
npm run build
npm run verify:sidebar
npm run test:client
node --import tsx/esm --test "tests/unit/mesh/v3/**/*.test.ts" "tests/integration/mesh/v3*.test.ts" "tests/integration/mesh/v3/**/*.test.ts"
node --import tsx/esm experiments/mesh/sota-v3-vs-all-benchmark.ts --seed=20261230 --samples=8 --markdown
node --import tsx/esm experiments/mesh/sota-v3-vs-all-benchmark.ts --seed=20261230 --samples=512 --markdown
```

**安装与启动分开验证。** 第一条命令需要包含原生安装验证脚本的源码（快照 `2d803a5`）。离线运行需提前缓存两版 DSH CLI、pnpm、Sidebar 及其传递依赖。原生安装脚本可先去掉 `--offline` 预热。

```sh
node scripts/verify-oneclick-install.mjs --offline
node scripts/verify-sota-profile-boot.mjs --offline
```

第一条验证插件管理器的 pnpm 安装路径。第二条在独立 npm 项目内打包并启动默认、仅 v2、仅 v3 三种 Profile，使用 DSH `0.4.1-alpha.1`，三次均为 218/218 ACTIVE。该探针内部处理 npm 的 peer 冲突，插件页用户无需执行这些步骤。安装报告另记一项旧用例只预期四个页签，实得五个，启用真实提供方的额外测试为 94/95。以上结果均为指定切片，全仓测试未获全绿结论。

<a id="boundary"></a>

## 宿主边界与上游协作

**Tier A · 原生接口可执行的检查**　DSH `0.4.0-rc.2` 与 `0.4.1-alpha.1` 已验证原生安装、启用、默认预设解析和侧栏注册。更深入的 [HostBridge](src/mesh/dsh/host-bridge.ts) 探针在 `0.4.1-alpha.1` 上为 8/8。可在步骤前拒绝、过滤模型流、在工具执行前拦截或执行后过滤结果。`Session.append` 先校验同一 Session 的一批事件，落盘另需 `flush`。投影和 Typert 控制由宿主挂载。

**Tier B · `wholeTurnAtomicRollback: false`**　假设同一轮先发消息，再引用一份未读证据。插件能拒绝第二个调用，却无法收回已经发出的消息、流帧或工具副作用。[Legacy ATN 的保管契约](docs/information-boundary/OUTBOUND_CHANNEL_AUDIT.md)要求无凭证声称以 `evidence-not-owned` 原子拒绝，不落盘、不扣步数。该保证限于受管出站通道。旧 ATN 的八工具固定上下文为 7,956 字节（schema 6,119 + 规则 1,837），关闭 substrate 后为 5,910 字节。

| 宿主探针 | 通过 | 保留的失败 |
| --- | ---: | --- |
| T1 · 准入 | 1/4 | 文本、工具参数或两者含未读引用时，整轮拒绝不原子 |
| T2 · 交付与恢复 | 22/24 | 发送仍有轮内副作用，冷恢复时撤权未阻止收件 |
| T3 · 停止 | 12/13 | 停止后迟到的唤醒仍可创建工作 |
| T4 · Team | 15/18 | 异步查找后缺少最终模式复核，关闭后缓存投影与历史重放仍可暴露任务 |
| **合计** | **50/59** | **9 项未通过** |

[H01–H09 宿主要求](docs/specs/autonomous-mesh/dsh-host-requirements.md)仍待逐项验收。

- **H01–H03** 要求整轮统一提交或丢弃，统一管控流、工具与诊断出口，并绑定全树工作区身份。
- **H04–H06** 要求实际受理时复核撤权，历史进入上下文前重新授权，每次物理派发都受全树硬限额约束。
- **H07–H09** 要求停止时先封锁再排空，验证本机连接与登录代次，服务端按查看者过滤原生观察数据。

已发布上游 RFC [deepseek-ai/deepseek-harness#17017](https://github.com/deepseek-ai/deepseek-harness/discussions/17017)，提议先以单输入、单 Session、单响应、无工具验证整轮暂存与一次提交，并讨论 Team 可见性、停止顺序和预发布版 peer 兼容性。

**恢复与生产启用**　接管数据库前须确认旧写者退出。Git 与 SQLite 之间没有跨系统原子提交，崩溃后须核对发布意图、实际引用和回执。临时审批丢失时需重新审查。T1–T4 仍有 9 项失败，大规模付费 T6 尚未运行。保持 `enableMeshV2: false`、`enableMeshV3: false`。

<a id="docs"></a>

## 工程文档

[文档总览](docs/README.md) · [Mesh v3 契约与 Lean 4 审计](docs/specs/sota-mesh-v2/v3-d1-and-lean4-audit.md) · [统一发布验收报告](docs/specs/sota-mesh-v2/FINAL-RELEASE-REPORT.md)

| 阅读路线 | 资料 |
| --- | --- |
| 设计与推导 | [研究综述](docs/specs/sota-mesh-v2/frontier-research-2026.md) · [异构蓝图](docs/specs/sota-mesh-v2/heterogeneous-deepseek-design.md) · [路由证明](docs/specs/sota-mesh-v2/lean4-routing-proofs.md) · [拓扑证明](docs/specs/sota-mesh-v2/lean4-topology-proofs.md) |
| v3 实现 | [D1 契约与审计](docs/specs/sota-mesh-v2/v3-d1-and-lean4-audit.md) · [D2 决策](docs/specs/sota-mesh-v2/v3-d2-decision-report.md) · [D3 存储](docs/specs/sota-mesh-v2/v3-d3-store-report.md) · [D4 驱动](docs/specs/sota-mesh-v2/v3-d4-driver-report.md) · [D5 全栈](docs/specs/sota-mesh-v2/v3-d5-fullstack-report.md) · [D6 侧栏](docs/specs/sota-mesh-v2/v3-d6-sidebar-report.md) |
| 验收 | [v3 一致性与五臂基准](docs/specs/sota-mesh-v2/v3-conformance-and-benchmark.md) · [Profile 启动](docs/specs/sota-mesh-v2/profile-boot-report.md) · [上游兼容性](docs/specs/sota-mesh-v2/upstream-compat-report.md) |
| v2 对照 | [内核](docs/specs/sota-mesh-v2/kernel-spec.md) · [异构计量](docs/specs/sota-mesh-v2/token-economics-impl.md) · [原生预设](docs/specs/sota-mesh-v2/native-preset-report.md) · [侧栏](docs/specs/sota-mesh-v2/sidebar-ui-report.md) · [全栈](docs/specs/sota-mesh-v2/fullstack-e2e-report.md) · [边界 QA](docs/specs/sota-mesh-v2/boundary-qa-report.md) · [四臂基准](docs/specs/sota-mesh-v2/benchmark-report.md) |

<a id="evidence"></a>

### 安装、付费实验与 RFC 的独立记录

在包含对应提交的检出中，可按原始快照查阅三份记录。

```sh
git show 2d803a5:docs/specs/sota-mesh-v2/oneclick-install-report.md
git show c5ef021:docs/specs/sota-mesh-v2/live-flash-experiment-report.md
git show 903cd68:docs/specs/sota-mesh-v2/dsh-discussion-rfc.md
```

<a id="license"></a>

## 许可证

`dsh-atn@0.8.0` 的目标发布许可为 **MIT + No Capture License (MITNC-1.1)**。请核对所用版本随附的 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)，许可原文与说明见 [the-shop/mitnc](https://github.com/the-shop/mitnc)。

`SPDX-License-Identifier: LicenseRef-MITNC-1.1`
