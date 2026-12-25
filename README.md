# dsh-ATN / CCE Mesh：可编程多智能体协作 OS

<div align="center">

### **合同、能力、证据：让协作成为可验证的计算**
#### *Contract–Capability–Evidence Mesh for DeepSeek Harness.*

**面向开发者与企业的多智能体协作运行时：静态合同 DAG、宿主授权、信息流控制、证据溯源、预算账本与 Better Sidebar 控制面。**

[![Version](https://img.shields.io/badge/version-1.0.0--alpha.1-blue.svg)](package.json)
[![License](https://img.shields.io/badge/license-Apache--2.0-green.svg)](LICENSE)
[![Checks](https://img.shields.io/badge/current%20status-alpha%20WIP-yellow.svg)](docs/README.md)
[![Audit](https://img.shields.io/badge/current%20audit-recheck%20required-yellow.svg)](AGENTS.md)
[![Harness Compatibility](https://img.shields.io/badge/dsh-%3E%3D0.2.3--alpha.4-purple.svg)](package.json)

**1.0.0-alpha.1：固定 Harness `0.2.3-alpha.4`、Cordis `4.2.0-alpha.3`、Better Sidebar `0.34.0-alpha.3`。旧 ATN preset 保留用于迁移与对照；新能力通过 `cce` preset 与 `dsh-atn/cce` 入口提供。**

[CCE Mesh](#cce-mesh) • [实施报告](docs/specs/greenfield-collaborative-os/implementation-report.md) • [性能基线](docs/specs/greenfield-collaborative-os/perf.md) • [快速上手](#-快速上手) • [文档中心](docs/README.md)

</div>

---

## 🧭 现行方向与验证边界

仓库当前保留两条有意分开的工作线。`1.0.0-alpha.1` 是现行的 legacy WIP 发布线，包含 CCE/VAF 实现、旧 ATN preset 以及迁移对照材料。`autonomous-mesh` 是一条 clean-sheet 研究与规格线，重新检查原生 DSH 能力后再决定是否增加协作增量。它不等同于 CCE/VAF，也不是 `1.0.0-alpha.1` 已发布能力的替代品。

| 方向 | 当前状态 | 入口 |
|---|---|---|
| Legacy `1.0.0-alpha.1`、CCE/VAF 与旧 ATN | Alpha WIP。历史发布快照、实验和旧报告继续保留，各自的版本与计数不能外推到新 Mesh | [实施报告](docs/specs/greenfield-collaborative-os/implementation-report.md) · [声明审计](docs/specs/greenfield-collaborative-os/claims-audit.md) |
| Clean-sheet `autonomous-mesh` | Draft/实验阶段。生产入口关闭。T1 证明在当前公开宿主钩子下插件无法独立提供整轮原子拒绝，T2 插件侧策略用例通过但完整切片仍有 3 个宿主侧红灯，T4 已集成但完整套件仍保留 3 个宿主红灯，审查按 P0 处理，Mesh 真实 benchmark 尚未执行 | [调研](docs/specs/autonomous-mesh/research.md) · [设计](docs/specs/autonomous-mesh/design.md) · [规格](docs/specs/autonomous-mesh/spec.md) · [任务](docs/specs/autonomous-mesh/tasks.md) · [审查](docs/specs/autonomous-mesh/review.md) · [理论](docs/specs/autonomous-mesh/theory.md) · [T1](docs/specs/autonomous-mesh/t1-admission.md) · [T2](docs/specs/autonomous-mesh/t2-report.md) |

Mesh 文档中的宿主原子性、真实出站覆盖、恢复、停止、Sidebar 挂载和效用基准都必须以各自验收证据为准。现阶段不能把 CCE/VAF 的局部通过、旧 ATN 的 custody 套件或 Lean 证明写成 autonomous-mesh 已通过。

---

<a id="cce-mesh"></a>

## 🚀 CCE Mesh（Legacy 1.0 alpha WIP）

CCE 将多智能体协作从“聊天协议”重构为可验证的运行时：

| 原语 | 作用 |
|---|---|
| **Contract** | 前置/后置条件、依赖、预算、期限与验收器 |
| **Capability** | 宿主签发的最小权限、委托衰减、TTL、epoch 与撤销 |
| **Evidence** | 内容寻址 Artifact、Attestation、provenance 与信息流标签 |

核心模块包括事件日志、统一 admission broker、静态 DAG/FCFS 市场、预算账本、确定性重放、Typert 只读观察 API 与 Better Sidebar `cce-mesh` 控制面。CCE preset 暴露 `cce_create_mission`、`cce_claim`、`cce_publish`、`cce_submit`、`cce_status` 五个模型工具，并在模型步骤前预留预算。

```bash
npm ci --ignore-scripts --force
npm run typecheck
npm run test:unit
npm run test:client
npm run build
npm run verify:sidebar
npm run verify:packaged   # 干净项目安装 tarball 并跑 13 条一致性契约
npm run experiment:live-free-cce -- --seed 17   # 需 OPENCODE_API_KEY：零价格真实模型端到端
```

安装后选择 **CCE Mesh** preset，或在 Host 插件中挂载 `dsh-atn/cce`。真实 DSH `0.2.3-alpha.4` Profile 已验证安装、合成与启动（见 [Profile 证据](docs/specs/greenfield-collaborative-os/profile-evidence.md)）。当前为 alpha：真实模型端到端质量/成本与 1000×/99% 目标尚未证明，详见 [Phase 1 实施报告](docs/specs/greenfield-collaborative-os/implementation-report.md) 与 [性能基线](docs/specs/greenfield-collaborative-os/perf.md)。

> **声明边界**：对外声明的逐条状态与证据见 [声明审计](docs/specs/greenfield-collaborative-os/claims-audit.md)；成本、质量与 Better Sidebar 激活三项**未验证**。
>
> **Better Sidebar 现状**：已验证组合中的 `dsh-better-sidebar@0.34.0-alpha.3` 在 DSH 0.2.3 上因 `@deepseek-ai/dsh-session/surface` 子路径被移除而**无法激活**；这是上游生态缺口。本插件保持可选 peer，无 Sidebar 时使用顶栏回退。

---

## 💡 Legacy ATN 1.0 alpha WIP

下列内容描述现有 alpha 线的目标与局部实现。宿主实际激活、质量、成本和生产边界以工程验证与声明审计为准，不能转写为 autonomous-mesh 或一般生产保证。

在多智能体系统（Multi-Agent Systems）深入企业生产环境的过程中，架构师与工程师普遍面临着**协同与安全不可兼得**的三重严峻困境：

1. **数据越权与穿透失控（Data Leakage & Context Pollution）**  
   原生 Team 或自由群聊缺乏宿主级数据隔离机制，智能体间的上下文广播极易引发跨租户数据穿透、敏感资产越权或信息污染，直接触碰合规红线。
2. **拓扑僵化 vs 广播风暴（Rigid DAGs vs Broadcast Storms）**  
   固定工作流难以适应多变的任务环境；而放任自由通信则导致通信复杂度飙升至 $O(N^2)$，造成严重的 Token 预算爆炸与延迟雪崩。
3. **黑盒协作与单点故障（Blackbox Chaos & Brittle Operations）**  
   节点离线导致任务悬空，缺乏事务级原子队列与自愈保障，生产级故障难以复现与追溯。

### 🌟 dsh-ATN 的破局之道：双层解耦与确定性控制

Legacy ATN 线采用**拓扑层**与**保管层**两层解耦架构，用于缓解上述矛盾：

| 架构层级 | 管辖维度 | 运作机制 | 核心业务价值 |
|---|---|---|---|
| 🕸️ **拓扑层 (Topology)** | **物理可达性**<br>（能和谁协作） | **动态自适应**：节点按需自主换边，出度受对数曲线平滑约束 $O(N \log N)$（默认 8 节点上限为 4，32 节点为 6，部署天花板为 8） | **告别广播风暴与静态僵化**：以极低通信复杂度实现跨阶段高效路由，杜绝无序网络蔓延。 |
| 🛡️ **保管层 (Custody)** | **数据合法权属**<br>（能传递什么） | **宿主强约束**：零信任底线，受控出站通道逐一审查，无权声明即刻原子熔断 | **杜绝数据洗白与横向越权**：严格匹配宿主授予的真实资产凭证，保障企业数据主权。 |

> **关键差异**：在 legacy ATN 线的设计边界内，项目试图在原生 Team 之外提供动态拓扑和宿主级数据保管契约。实际能力、宿主激活和生产边界仍以工程验证与声明审计为准。

---

## 🎯 核心适用场景

dsh-ATN 面向对**数据边界可证明性**、**调用经济性**与**系统韧性**有严苛要求的场景：

- 🏢 **多租户 Agent 基础设施**：多租户共享底层模型与算力底座，物理级杜绝租户私有上下文与核心资产跨智能体横向穿透。
- 🏛️ **金融 / 医疗 / 司法高合规流水线**：将数据主权与实体权限（Artifact ID）与节点严格绑定，提供出站通道零旁路的合规保障。
- 🔒 **严格知悉范围（Need-to-Know）研发管线**：例如模块 A 的智能体需要与模块 B 智能体对齐接口协议，但严格禁止接触模块 B 的底层实现细节。
- 🔍 **安全可追溯的自动化交付网络**：为多智能体协作链路提供形式化权属审计与一致性验证，让每一次协同都有据可查。

---

## 🌟 核心产品优势

### 1. 🛡️ 宿主强制的零信任数据隔离（Host-Enforced Boundary）
- **14 条出站通道全覆盖**：对 `start`、`spawn`、`send`（task/note/result）、`status`（review/claim/rewire）、`publish`、`finish` 及保留治理 API 实行毫秒级出站审查。
- **零副作用原子拦截**：未持有合法凭证的虚假声称（`evidence-not-owned`）在持久化或派发前被绝对熔断，**不污染网络状态、不扣减步数配额、不产生脏数据**。
- **杜绝隐式数据洗白**：对结果回执、评价反馈、关联元数据（`messageId`、`dependsOn`、`retryOf`）实施全链路审计，彻底封堵任何隐式信道。

### 2. 🔍 宿主派生的真实专长发现（Derived Discovery）
- **告别虚假自报**：智能体在通过 `atn_status(query=...)` 检索潜在协作节点时，候选节点的专长与标签（topics）完全由**宿主从真实 Custody 注册表反向派生**。
- **发现即真权属**：智能体无法通过自然语言伪造不存在的能力或持有权，确保路由匹配的真实可信。

### 3. 🕸️ 高效局部自适应拓扑（Logarithmic Adaptive Topology）
- **对数级出度硬顶约束**：有效出度上限为 $\min(\text{天花板}, \lceil \log_2(N) \rceil + 1)$，默认规模（8 节点）上限为 4，32 节点为 6。全网通信开销保持在优雅的 $O(N \log N)$。
- **节点自主换边路由**：智能体基于真实协作履约反馈与历史评价，通过 `atn_status(rewire=...)` 自主重连最佳协同节点，无缝适应多阶段任务流转。
- **零开销遥测捎带**：本地静默统计任务延迟、步数消耗与健康状态，随正常业务通信捎带回传，**零额外模型唤醒，零额外 Token 费用**。

### 4. 📚 共享 Substrate：高效有界知识底座
- **只追加不可篡改**：网络内消息与产物采用单调递增地址，地址永不重用；生产者退休或异常后，交付产物仍可被全网检索与安全追溯。
- **细粒度权属核验**：支持 `msg:<n>`、`task:<id>` 与 `artifact:<id>` 精准引用，由宿主严格核验存在性、任务可见性与保管集合。
- **极简上下文协议**：8 个核心工具固定上下文仅占 **7,956 字节**（schema 6,119 + 规则 1,837），关闭 substrate 时更低至 **5,910 字节**，将宝贵的上下文窗口全额留给业务思考。
- **可关闭引文加权**：支持基于 BM25 的检索与正相关引文权重排序，亦可随时配置为纯检索模式。

### 5. ⚙️ 企业级事务架构与自动化自愈（Resilience & Self-Healing）
- **串行原子写事务**：按 `networkId` 隔离的串行写队列，读取、配额校验、ID 分配与持久化在同一临界区原子执行，杜绝并发竞争与死锁。
- **孤儿任务自动接管**：节点异常离线或步数配额耗尽时，其在途任务自动标记为孤儿状态；空闲节点通过 `atn_status(claimTaskId=...)` 原子抢占接管，流程永不悬空中断。
- **两阶段平滑下线**：节点按 `Draining`（处理在途义务、停收新任务）→ `Retired`（注销资源）两阶段优雅离线，保障复杂链路有序收拢。

### 6. 📊 原生 Web GUI 全景可视化与舰队态势感知（Observability）
- **结构化观察入口**：在 DeepSeek Harness Web GUI 中点击顶栏 **「ATN 网络状态」**，即可查看节点拓扑、出边谱系与任务流。插件提供可选的 `dsh-better-sidebar@0.34.0-alpha.3` Tab 适配，但当前 DSH 组合无法完成宿主激活。
- **只读轻量观察**：观察端复用严格 RPC 机制，串行读取、零网络写入、不唤醒模型、不产生额外模型 Token。
- **多网络舰队观察（Fleet Observation）**：在获得授权的前提下，支持跨网络统一监控各执行网络的健康状态、步数吞吐、容量及有界拒绝遥测。

---

## 🔒 零信任安全责任共担模型

企业在部署多智能体系统时，需要清晰明确的安全边界定义。dsh-ATN 采用业界标准的**责任共担模型（Shared Responsibility Model）**：

| 职责层级 | 负责主体 | 核心保障范围 | 协同交互界面 |
|---|---|---|---|
| **基础设施层** | **dsh-ATN 引擎** | • 14 条受控出站通道无旁路强制审查<br>• `evidence-not-owned` 原子熔断与事务回滚<br>• 对数级拓扑出度限制与稀疏路由保障<br>• 结构化 Artifact / Task 权属与引用合规校验<br>• 串行原子写队列与孤儿任务自愈机制 | 框架内置拦截引擎与一致性套件 ([conformance/](conformance/README.md)) |
| **企业宿主层** | **企业宿主系统** | • 租户主体身份认证与会话鉴权 (IAM / OAuth)<br>• 企业真实数据权限源映射 (文件 ACL / 数据库 RLS)<br>• 业务层自然语言敏感内容与 DLP 策略审查<br>• 持久化合规审计日志的存储与留存 | `defineCustodyPolicy` 策略配置接口 |

> 💡 **设计哲学：拒绝浮夸玄学，交付确定性控制**  
> dsh-ATN 坚信：在生产环境中，**确定性的规则比不可控的“群体智能涌现”更值得信赖**。ATN 专注在通信层与拓扑层提供数学可证明、测试可复现的强隔离保障，与宿主的安全体系共同构筑坚不可摧的立体防护网。详见 [威胁模型白皮书](docs/THREAT_MODEL.md) 与 [读取授权规范](docs/OBSERVER_READ_AUTHORIZATION.md)。

---

## 🧪 历史等预算基准：未证明成本优势

以下是 legacy ATN 线的第 11 轮历史实验。该实验在严格对齐的等预算约束下，使用 `deepseek-v4.1-flash` 完成了五臂各 14 个配对 seed、共 **70 次运行（每次运行包含多次模型调用）**。结果只支持调用次数差异，不能作为当前 Mesh 或一般生产成本优势的证据：

| 评估臂 (Arm) | 精确任务通过率 | Wilson 95% 置信区间 | 任务墙钟耗时中位数（秒） | **配对模型调用次数相对差** |
|---|:---:|:---:|:---:|:---:|
| `single` (普通单智能体) | 9/14 | 38.76% – 83.66% | 106.08 | 基准 |
| `single-scaffolded` (逐分片单智能体) | 13/14 | 68.53% – 98.73% | 119.83 | +13 次 |
| `independent-pool` (独立无通信池) | 12/14 | 60.06% – 95.99% | 107.95 | +1 次 |
| `native-team` (Harness 原生 Team) | 14/14 | 78.47% – 100.00% | 204.37 | +21 次 |
| 🚀 **`atn-adaptive` (自适应拓扑网络)** | **10/14** | **45.35% – 88.28%** | **156.96** | **较原生 Team 显著少 21 次** (p=0.00366) |

### 📊 核心业务结论：
1. 💰 **调用次数存在差异，但成本优势未成立**：ATN 模型中位数比 native-team 少 21 次调用（p=0.00366），但墙钟与完整 token 中位数仍高于 single/pool；不能据此推断推理成本或任务质量优势。
2. 🛡️ **隔离是独立价值，不是成本证明**：多智能体职责隔离与宿主保管边界有独立产品价值，但本基准未证明 ATN 在质量、墙钟或 token 成本上优于原生 Team。
3. 🔬 **数据透明公开**：所有对照实验数据与判定标准均完整存档留档，详见 [第 11 轮五臂评测报告](docs/EQUAL_BUDGET_BENCHMARK_IMPLEMENTATION_REPORT_V3.md)。

---

## 📊 Web GUI 结构化全景监控面板

ATN 深度融合 DeepSeek Harness Web GUI，提供直观的可视化网络拓扑与执行状态：

<div align="center">

![ATN 结构化状态面板组件示例](docs/assets/atn-web-gui.png)

</div>

- **拓扑邻接与谱系分组**：清晰区分实时协作出边与节点出生谱系，联动查看上下文邻居与实时活动流。
- **节点状态与配额监控**：直观展示节点当前负载、已挂载工具、剩余步数配额与连接额度。
- **回退入口**：顶栏入口始终作为可用回退。Sidebar 只有在宿主服务实际兼容并完成激活时才会注册右侧 Tab，当前 `0.34.0-alpha.3` 与 DSH `0.2.3-alpha.4` 的组合因缺少 `@deepseek-ai/dsh-session/surface` 导出而未激活。

---

## 🛠️ 模型交互面：八个核心工具

ATN 提供清晰、紧凑的模型交互工具集（默认启用 8 个核心工具；配置 `substrateEnabled=false` 时可回退至经典 5 工具模式）：

| 工具名称 | 核心输入参数 | 核心职责与业务价值 |
|---|---|---|
| `atn_start` | `objective`, `successCriteria`, `constraints` | 初始化协作网络并确立初始目标，分配入口根节点。 |
| `atn_spawn` | `task`, `context`, `leaseMs` | 在拓扑中创建同能力工作节点，继承安全预设并建立初始连接边。 |
| `atn_send` | `to`, `kind` (`task`\|`note`\|`result`), `body` | 受宿主保管策略约束的点对点通信；支持子任务下发、进展同步及带权属证据的结算交付。 |
| `atn_status` | 可选读：`query`, `taskIds`<br>可选写：`claimTaskId`, `review`, `rewire` | **一体化状态中枢**：查询拓扑邻居、原子认领孤儿任务、提交履约评价及自主换边重连。 |
| `atn_publish` | `sub_task`, `artifact`, `rationale`, `refs` | 发布只追加的结构化中间产物；引用可解析、理由逐条点名、权属由宿主保管严格核验。 |
| `atn_search` | `query` | 结合 BM25 与可选引文权重的产物检索引擎，仅对正相关结果排序，默认至多 8 条。 |
| `atn_visit` | `addresses` | 精准获取指定产物地址详情；严格全解析校验，任一地址不存在则整体安全拒绝。 |
| `atn_finish` | 可选 `scope="node"\|"network"` | 优雅退出与成果汇聚：支持单节点责任交付（node）或全网汇聚最终结论（network）。 |

---

## 🚀 快速上手

### 源码环境要求
- **Node.js** >= 24.9.0
- **DeepSeek Harness** `>=0.2.3-alpha.4`
- **Cordis** 4.2.0-alpha.3；schemastery 3.20.0-alpha.3；Zod 4.6.6
- **可选 Better Sidebar** 0.34.0-alpha.3（见上方兼容性说明：在 DSH 0.2.3 上不可激活）

开发依赖固定 Harness `0.2.3-alpha.4`，也是本版验证基准；最低版本声明不代表所有未来版本均已实测。官方 prerelease 包的 peer 范围存在 semver 排除冲突，干净安装使用 `npm ci --ignore-scripts --force`；安装后必须运行 `npm audit`。Sidebar 发布声明与真实 registry 分别检查，完整验证范围见下方工程验证。

旧版 ATN `0.6.3` 对应 Harness `0.2.1-rc.3` / Cordis `4.0.5` / Sidebar `0.28.0`，旧宿主用户可继续使用该版本，详见 [0.6.3 发布记录](docs/RELEASE_0_6_3.md)。

### 1. 安装 1.0.0-alpha.1

在兼容的 Harness Web Profile 中安装发布版本：

```bash
dsh plugin --profile web add dsh-atn@1.0.0-alpha.1
```

也可在源码目录中安装、构建并打包：

```bash
npm ci --ignore-scripts --force
```

```bash
npm run build
```

```bash
npm run pack:tarball
```

将本地 tarball 安装到新版 Harness 的目标 Profile：

```bash
dsh plugin --profile web add ./.artifacts/dsh-atn-1.0.0-alpha.1.tgz
```

```bash
dsh plugin --profile web add dsh-better-sidebar@0.34.0-alpha.3
```

```bash
dsh --profile web --dump-config
```

### 2. 宿主数据保管策略配置（3 分钟极速接入）

通过 `defineCustodyPolicy` 声明节点合法拥有的资产与出站提取规则。以下示例展示如何轻松构筑零信任出站拦截屏障：

```typescript
import { defineCustodyPolicy } from 'dsh-atn'

// 1. 定义宿主真实数据权限映射（由企业业务系统授予，模型无法篡改）
const custodyTable = new Map<string, Set<string>>([
  ['node-finance', new Set(['finance-report-2026', 'tax-record'])],
  ['node-dev', new Set(['system-architecture-spec'])],
])
const artifactTopics = new Map([
  ['finance-report-2026', ['finance']],
  ['tax-record', ['tax']],
  ['system-architecture-spec', ['architecture']],
])

// 2. 声明出站安全审查策略
const policy = defineCustodyPolicy({
  // 返回指定节点合法持有的 Artifact 资产清单
  custody: (nodeId) => custodyTable.get(nodeId) ?? [],

  // 从出站消息与字段中提取声明持有的 Artifact ID
  extractClaims: (input) => [
    ...JSON.stringify(input).matchAll(/claim:([a-z0-9-]+)/g)
  ].map(m => m[1]),

  // 由宿主提供结构化元数据，驱动 atn_status 安全发现
  describeArtifact: (id) => ({ topics: artifactTopics.get(id) ?? [] }),
})

// 3. 将策略挂载至全局网络，获取管理释放句柄
const disposePolicy = ctx.atn.installOutboundPolicy('*', policy)
```

运行内置端到端验证用例（**零付费 API 消耗**）：
```bash
node --import tsx/esm examples/information-boundary.ts
# 控制台输出: Owned note/result accepted; unowned review refused atomically; custody discovery works without a board.
```

---

## 🏛️ 企业级宿主一致性套件（Conformance Suite）

为帮助企业在私有云与复杂宿主环境中平滑接入，dsh-ATN 随包提供独立的 **[宿主一致性测试套件](conformance/README.md)**（`dsh-atn/conformance`）：

- **46+ 结构化验证契约**：覆盖 14 条出站通道的拦截机制、命名空间隔离、并发事务与权属核验。
- **开箱即用独立执行**：企业完成宿主策略适配后，可独立运行该套件。若测试未通过，套件将精准报告未满足的契约名称，助你快速修复集成问题。

---

## ⚙️ 灵活配置项 (Cordis Configuration)

在 Profile 的 `cordis.patch.yml` 中即可对网络与 Substrate 行为进行精细调优：

| 配置参数 | 默认值 | 作用说明 |
|---|:---:|---|
| `peerDisclosure` | `full` | 宿主设置协作者元数据精度，可选 `full` / `coarse` / `minimal`，创建网络时固化。 |
| `maxCollaborationPeers` | `8` | 有效出度天花板（硬约束 1–8），status 返回当前规模对数值。 |
| `maxResidentNodes` | `8` | 单网络内最大并发驻留活跃工作节点数 |
| `maxTotalNodes` | `32` | 单网络生命周期内累计允许创建的最大节点总数 |
| `stepBudget` | `64` | 单节点准入步数硬配额，耗尽后进入优雅退休状态 |
| `maxTasks` | `256` | 单网络最大支持的累计任务数 |
| `maxMessageBytes` | `8192` | 单条通信消息最大 UTF-8 字节上限（8KB） |
| `defaultLeaseMs` | `300000` | 默认任务租约超时时长（5 分钟） |
| `networkDeadlineMs` | `3600000` | 单网络硬性总生命周期上限（60 分钟） |
| `substrateEnabled` | `true` | 是否启用共享知识底座；设为 `false` 可关闭 3 个新工具 |
| `maxSubstrateMessages` | `128` | Substrate 消息数上限，满额即熔断，无静默驱逐 |
| `maxSubstrateMessageBytes` | `2048` | 单条 Substrate 消息最大 UTF-8 字节数 |
| `maxSubstrateTotalBytes` | `131072` | Substrate 序列累计字节容量（128KB） |
| `substrateSearchResults` | `8` | 每次 search 返回条数上限（1–16） |
| `substrateVisitLimit` | `8` | 每次 visit 地址查询上限（1–16） |
| `substrateRefsPerMessage` | `32` | 单条消息最大引用上限（1–32） |
| `substrateCitationWeight` | `true` | 是否启用引文权重排序；关闭后纯按 BM25 检索 |
| `substrateCitersShown` | `8` | 模型最多回看最近被引地址数（1–8） |
| `domainName` | `atn_networks` | 隔离存储域命名空间 |

### 协作者信息披露

在宿主 ATN 行的 `config` 中设置 `peerDisclosure`。默认 `full` 保持原有响应；`coarse` 和 `minimal` 会在响应顶层标明模式。该值随新网络持久化，修改宿主配置不会改变既有网络；历史记录缺少该字段时保持 `full`。模型工具参数不能修改它。

| 模式 | 邻居和发现候选卡片 |
|---|---|
| `full` | 原有有界任务摘要、custody 元数据、来源区分的反馈与精确遥测。 |
| `coarse` | 节点身份/生命周期、宿主 catalog 明确描述的 topics、`occupied` / `no-current-obligations`，以及独立的 requester/host 定性结果。 |
| `minimal` | 仅节点身份与生命周期。 |

定性结果为 `unobserved`、`pending`、`positive-only`、`negative-only`、`mixed`；待补充、未评价或未独立验证不代表成功。`no-current-obligations` 只说明没有当前任务/投票义务，不保证健康、空闲容量或免费成本。没有可信 catalog 主题时省略 topics，不从资产名称或任务正文补造。

同一投影用于 `atn_status` 的协作者卡片和已有的拓扑反馈捎带。隐藏的精确数值变化不额外触发反馈；可见变化仍受三步间隔和 4096 UTF-8 字节上限约束，不新增工具或独立模型唤醒。

**这控制的是偶然暴露的协作者元数据，不是读权限或全通道秘密保护。** 自己的预算、显式任务/证据/消息/substrate 读取、内部候选排序及授权运维观察保持原协议；候选身份与排序仍携带相对信息。资产 custody、宿主读取 ACL 和自然语言 DLP 仍须独立实施，catalog 也不应把敏感资产 ID 当作公开主题。

该设计受 [Who Should Know What?（arXiv:2611.07667）](https://arxiv.org/abs/2611.07667) 启发。论文研究经济博弈而非编码，更多信息的效果随模型与机制改变；这里是可验证的工程假设，不是论文复现或已证明的编码收益。

[配对脚本控制](tests/integration/peer-disclosure.test.ts) 使用相同任务、脚本和预算，测量实际响应与日志：

| 模式 | 协作者卡片字节 | 整体工具响应字节 | 拓扑反馈字节 | 脚本模型调用 | 任务提交 | 宿主独立验收 |
|---|---:|---:|---:|---:|---:|---:|
| `full` | 3342 | 4753 | 610 | 12 | 2 | 2 |
| `coarse` | 356 | 1793 | 385 | 12 | 2 | 2 |
| `minimal` | 104 | 1542 | 260 | 12 | 2 | 2 |

这只表明确定性控制中的上下文精度差异，不表明真实 LLM 质量提升。新版原生 Team 已改用可继续的 subagent 与共享任务板；当前实验输出记录新基线，不能与保留的旧 Team 实验自动混合比较。

---

## 🧪 工程验证

dsh-ATN 恪守极致严苛的工程交付标准，配备全方位的自动化静态分析与单元/集成测试：

现行入口不把历史发布快照写成当前绿灯。`CHANGELOG.md` 的 1.0.0-alpha.1 条目日期为 2026-12-06，来源提交为 `69e96ff`，记录了 22 条声明、449 项单元测试和 807 项全量回归。同期的 [声明审计](docs/specs/greenfield-collaborative-os/claims-audit.md) 与 [实施报告](docs/specs/greenfield-collaborative-os/implementation-report.md) 也来自 `69e96ff`，记录了 23 条声明、463 项单元测试、36 项客户端测试和 807 项全量回归。它们属于不同报告快照，不能合并成一个当前计数。

当前验证以主线文档快照 `8183b3b`（2026-12-26）和 custody 基线 `5c87371`（2026-12-26）为准。主线本轮真实验证为 custody 22/22、旧 fixed-context + information-boundary 29/29、typecheck 通过、build 通过。T4 已集成，但完整切片仍有 3 个宿主红灯。真实 Mesh benchmark、未合入主线的其他新分支结果和生产启用条件仍未通过。完整边界见 [AGENTS.md](AGENTS.md)。

```bash
npm ci --ignore-scripts --force  # 安装固定 prerelease 依赖
npm run typecheck        # 主线快照已通过
npm test                 # 完整套件仍保留 Mesh 宿主红灯，不作为全绿证据
SIDEBAR_PACKAGE_DIR=/path/to/dsh-better-sidebar npm run verify:sidebar  # 验证 0.34.0-alpha.3 公共声明与 fixture registry 生命周期，不验证宿主激活；本轮未复跑
npm run build            # 主线快照已通过
npm run pack:tarball     # 构建生产 tgz 发布包；本轮未复跑
npm run smoke:profile    # 运行真实 DSH Profile 完整集成烟测；本轮未复跑
```

- **历史测试计数**：旧发布材料中的 777 项自动化回归属于此前快照。当前工作树的实际结果以本节和 [AGENTS.md](AGENTS.md) 为准，不能用 777、807 或其他旧计数替代当前复核。
- **红灯先行的测试文化**：所有功能迭代与边界漏洞修复，严格遵守“先提交失败测试留档、再实施代码修复”的测试驱动开发规范（留档于 [`docs/information-boundary/`](docs/information-boundary/)）。

---

## 🗺️ 未来演进路线：深耕信任与安全底座

dsh-ATN 坚决不堆砌虚幻的玩法，而是**沿着确定性的企业信任轴（Trust & Governance）持续演进**：

- 🔑 **细粒度企业访问控制（Agent RBAC / ABAC）**：推出只读权限（Read-Only）、有时效租约（TTL-based）、跨节点委托（Delegation）与动态实时撤销（Revocation）。
- 📜 **合规审计与 SIEM 导出产品化**：将原子拦截事件与拒绝遥测格式化为标准 JSON Lines / SIEM 日志，一键输出合规审计证明。
- 🛡️ **拓扑策略微隔离（Topology-as-ACL）**：将重连机制升级为安全微隔离引擎，宿主可依据节点密级与安全域强制判定连接权限。
- 💾 **企业级数据底座直连**：将 Custody 表与企业现有底层权限系统（文件 ACL、数据库行级安全 RLS、IAM Scope）无缝打通。

---

## 📚 延伸阅读与技术文档

深入了解系统设计细节与实证报告，请查阅 [**dsh-ATN 文档库索引指南**](docs/README.md)：

- 🧭 [**战略定位与演进白皮书**](docs/STRATEGY_AND_POSITIONING.md)：深度拆解“布线会变，边界不变”的架构哲学。
- 🛡️ [**14 条出站通道审计契约**](docs/information-boundary/OUTBOUND_CHANNEL_AUDIT.md)：查看出站通道阻断与状态码全量定义。
- 🔒 [**威胁模型与读取边界规范**](docs/THREAT_MODEL.md)：了解系统安全威胁划分与可执行判据。
- 🔑 [**观察读取授权规范**](docs/OBSERVER_READ_AUTHORIZATION.md)：查看 Gateway 观察授权与读取范围定义。
- 🧪 [**第 11 轮五臂等预算评测报告**](docs/EQUAL_BUDGET_BENCHMARK_IMPLEMENTATION_REPORT_V3.md)：查阅 70 次真实运行的原始统计数据与分析。
- 📦 [**Substrate 协调层设计与实施报告**](docs/SUBSTRATE_COORDINATION_INTEGRATION_IMPLEMENTATION_REPORT.md)：查看共享底座架构契约与实现细节。
- 📋 [**声明审计报告**](docs/DECLARATION_AUDIT.md) 与 [**0.6.3 版本发布记录**](docs/RELEASE_0_6_3.md)：查看完整的工程依赖与适配说明。

---

## 📄 开源许可

本项目采用 [Apache-2.0](LICENSE) 许可证开源。第三方开源依赖与声明详见 [NOTICE](NOTICE)。
