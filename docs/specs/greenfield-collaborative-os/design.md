Status: approved (2026-12-06)

# Greenfield Collaborative OS：Contract–Capability–Evidence（CCE）Mesh

> 本草案默认采用三项推荐选择：保留宿主强制授权、拒绝原子性、可复现实验与诚实声明四条底线；北极星定位为“可编程多智能体协作 OS”；指标拆为“每次成功任务总成本”与“控制面 p95 延迟”。用户确认后再进入技术规格与实现。

## 1. 痛点与场景

### 1.1 当前系统的真实限制

当前 0.7.0 是“拓扑层 + 宿主保管层”插件，核心价值是宿主强制 artifact 保管与可审计拒绝，但实现把通信、任务、拓扑、治理、持久化、恢复、观察和 Sidebar 绑定在一个巨型运行时中：

- `src/runtime.ts` 同时拥有身份解析、Agent 生命周期、存储、调度、恢复、投递和治理编排；每次写入都会刷新拓扑、知识和反馈投影。
- `NetworkRecord` 以单行全量结构持久化，step 准入也落盘；任务、邮箱、发现和终态扫描存在重复全量遍历。
- 调度器每 0.25–1 秒串行扫描所有网络；发现复杂度约为 O(N×T)；部分索引和审计历史只增不减。
- 模型成本没有全局 token/金额闸门，`stepsUsed` 只是遥测，不能替代预算控制。
- 现有基准没有 CPU、内存、吞吐、P95/P99、长时稳定性或控制面延迟数据。

这些结论来自静态审计，已锚定到 `src/runtime.ts`、`src/domain.ts`、`src/mailbox.ts`、`src/tasks.ts` 和 `src/requester-feedback.ts`；本次不复用旧实现，但保留其失败经验。

### 1.2 既有证据不允许直接承诺 1000× / 99%

第 11 轮五臂等预算实验是 **70 次运行，不是 70 次模型调用**：

| 臂 | 精确通过 | 墙钟中位数 | 完整 token 中位数 | 模型调用中位数 |
|---|---:|---:|---:|---:|
| single | 9/14 | 106.08s | 61,678 | 7 |
| single-scaffolded | 13/14 | 119.83s | 60,129 | 18 |
| independent-pool | 12/14 | 107.95s | 146,152.5 | 36.5 |
| native-team | 14/14 | 204.37s | 273,407 | 71.5 |
| atn-adaptive | 10/14 | 156.96s | 201,362 | 40.5 |

所有正确率臂对均未建立差异；这不是等效证明。ATN 比 native-team 少 21 次调用，但墙钟和 token 仍高于 single/pool。当前 README 把“70 次运行”写成“70 次真实模型调用”，并把少调用直接称为“大幅削减推理成本”，超出了证据。新设计不得继承这类声明。

来源：`docs/EQUAL_BUDGET_BENCHMARK_IMPLEMENTATION_REPORT_V3.md`、`README.md`。

### 1.3 目标用户与核心场景

目标用户分为三层，但共享同一运行时：

1. **开发者**：在 DSH 中把一个模糊目标变成有预算、有验收、可追溯的多智能体任务。
2. **企业平台团队**：用宿主策略控制谁能读什么、能调用什么、能转交什么；所有拒绝无副作用且可审计。
3. **研究者**：替换调度、记忆、协作协议和模型路由策略，用同一基准做因果对照。

核心流程：

```text
任务目标 → 合同化 → 能力审批 → 代理竞价/认领 → 执行 → 证据提交
        → 独立验收 → 结算 → 归档/重放
```

## 2. 选定方案与取舍

### 2.1 推荐方向：CCE Mesh

新系统的基本协作单元不是“消息”，也不是“Agent 角色”，而是三者的组合：

- **Principal（主体）**：宿主绑定的真实 Agent/Peer 身份，不接受模型自报。
- **Contract（合同）**：义务、前置/后置条件、预算、期限、依赖和验收器；不直接授予权限。
- **Capability / Delegation（能力/委托）**：宿主授予的、有范围、期限和 epoch 的权限；委托只能衰减不能扩权。
- **Artifact（制品）**：内容寻址的数据对象。
- **Attestation / Evidence（声明/证据）**：issuer 对 Artifact 的可验证判定，加上 provenance 与信息流标签形成证据闭包。
- **Policy（策略）**：确定性、版本化的授权与信息流规则。

CCE 是协作对象三要素，Principal、Delegation、Artifact、Attestation 和 Policy 补齐身份、权限、数据与判定闭环。Agent 仅在相同合同和能力画像内可替换；模型负责语义判断，确定性运行时负责调度、授权、记账、持久化和重放。

### 2.2 三个候选方向

| 方向 | 核心做法 | 优势 | 代价 | 结论 |
|---|---|---|---|---|
| A. Actor Mesh 2.0 | 用 actor、事件溯源和任务市场替换旧运行时，保留较熟悉的保管/substrate 概念 | 落地最快，风险低 | 范式创新有限，容易变成旧系统换皮 | 作为降级备选 |
| **B. CCE Collaborative OS** | **合同 + 能力 + 证据**为原语，协议、市场、策略、记忆、观测和控制面统一 | 同时解决协作、安全、成本、可重放和 Sidebar 控制 | 需要新的形式化模型与基准 | **推荐** |
| C. Collective Intelligence Kernel | 引入 stigmergy、组织自设计、多智能体强化学习和协议演化 | 研究上限最高 | 不确定性强，极易增加成本且难以证明 | 作为长期研究轨道，不进入 MVP |

### 2.3 为什么推荐 B

1. **把模型从协调者降级为执行者**：路由、授权、去重、预算、重试、验收和审计由确定性代码完成，直接压缩协调 token 和延迟。
2. **安全从“声明检查”升级为“能力 + 信息流”**：权限随产物传播，读取过滤在排序前完成，拒绝发生在副作用之前。
3. **性能优化有明确算法路径**：事件溯源、增量投影、内容寻址、异步 outbox、工作窃取和批量持久化可分别归因。
4. **成本优化有全局控制点**：每次模型调用前经过预算、路由、缓存和预期价值判定，失败也计入成本。
5. **Better Sidebar 从监控面板升级为控制面**：任务市场、证据图、策略、时间线和成本热图都成为一等对象。

### 2.4 长期研究命题：协作即类型化效果系统

CCE 不只是工程组合。长期研究把 Contract 视为类型、Capability 视为线性令牌、Evidence 视为带来源与标签的线性值，并用 session types 约束 Agent 交互协议，用信息流类型约束派生与转交。核心目标是证明：**任何模型输出都不能凭空获得权限、证据或预算；拒绝发生在效果发生之前**。首期只实现可执行子集，形式化用 TLA+ 状态机、属性测试和策略引擎模糊测试完成；完整类型化协议与证明作为研究轨道。

### 2.5 架构分层

```mermaid
flowchart TB
  UI[Better Sidebar / 顶栏回退] --> API[Typed Control API]
  API --> APP[CCE Application Service]
  APP --> PROTO[Protocol Kernel: commands/events/actors]
  APP --> MARKET[Task Market & Scheduler]
  APP --> POLICY[Capability & Information-Flow Policy]
  APP --> EVID[Evidence DAG & Memory]
  APP --> OBS[Projections / Trace / Replay]
  PROTO --> LOG[Append-only Event Log]
  MARKET --> LOG
  POLICY --> LOG
  EVID --> LOG
  OBS --> LOG
  APP --> DSH[DSH subagents / agentTeams / sessions / tools]
```

- **Protocol Kernel**：typed command/event、actor mailbox、supervisor、lease、idempotency、backpressure、outbox。
- **Task Market**：合同发布、竞价/认领、依赖调度、截止时间、优先级、失败转移和工作窃取。
- **Policy Plane**：capability token、TTL/撤销、信息流标签、脱敏、委托、拓扑即 ACL、拒绝原子性。
- **Evidence Plane**：内容寻址 artifact DAG、provenance、证据闭包、检索、语义缓存和分层记忆。
- **Observability Plane**：增量投影、因果追踪、确定性重放、成本/延迟/拒绝指标。
- **Experience Plane**：Better Sidebar 任务控制台；无 Sidebar 时保留可用回退。
- **DSH Adapter**：以本地已验证上游为固定基线：DSH `0.2.3-alpha.4`、Cordis `4.2.0-alpha.3`、Better Sidebar `0.34.0-alpha.3`。Mission journal 写入 root Session log，执行事实写入各 subagent session；`ctx.sessionProjections` 提供增量读模型，content-addressed evidence 使用 DSH storage；`ctx.tokenMeter` 只做请求前估算，结算以 provider usage 为准，未知保持未知；复用 `ctx.subagents`、`ctx.agentTeams`、tools 和 remote access，不 fork Harness。旧 `0.2.2-rc.2` 线不作为新 major 的兼容目标。

### 2.6 安全执行模型

DSH 的 `remoteAccess`、子 Agent 创建期权限和存储后端不能单独保证资源级授权、在途撤销和崩溃原子性。CCE 因此设置统一效果 broker：所有工具、模型、UI、存储和观察出口都经过 principal 解析、schema/幂等校验、capability/标签/epoch 检查、预算预留、单日志提交点和 post-commit outbox。拒绝发生在提交点之前；审计拒绝独立记录且内容最小化。并发撤销通过 epoch 重验，在途结果标记 tainted/quarantine，预算调用崩溃保留 unknown。完整契约见 [threat-model.md](threat-model.md)。

### 2.7 Sidebar 与宿主集成约束

- `betterSidebar` 是可选客户端服务；Host 必须拥有控制路由并经过连接准入，不能把 Tab 注册当作安全边界。
- `agentTeams` 仅作为 adapter/投影；CCE 自己的 Mission journal 是权威调度与账本源。
- 客户端采用共享 store 与 push/增量同步，轮询只作可见性门控的 fallback；header 与 Sidebar 不重复轮询。
- 固定 DSH/Sidebar 版本，补真实 composition/mount、HMR 注册回滚、session/principal 隔离和缺 Sidebar 验收。

## 3. 交互与全状态设计

### 3.1 正常主路径

> 以下是目标形态。首期垂直切片将 Planner 固定为静态 DAG，Task Market 降为 FCFS + lease，模型固定为单一路由。

1. 用户创建 Mission，填写目标、成功标准、约束、总预算和截止时间。
2. Planner 生成 Contract DAG；每个 Contract 有独立验收器和预算。
3. Policy Plane 编译所需 capability；宿主批准或拒绝。
4. Task Market 发布合同；首期 Agent 直接认领，后续切片可提交带价格、期限和信心度的 bid。
5. Scheduler 首期按 FCFS + lease 授标，后续按质量、成本、期限和策略约束授标。
6. Executor 获得最小 capability，执行并提交 Evidence。
7. Verifier 独立验收；失败进入 retry/escalate，不修改历史。
8. Settler 结算预算、释放 capability、更新投影和 Sidebar。

### 3.2 状态模型

- Mission：`draft → planning → bidding → executing → verifying → settled`，另有 `failed/cancelled`。
- Contract：`open → awarded → running → submitted → accepted/rejected → settled`。
- Agent：`idle → leased → running → draining → retired/failed`。
- Evidence：`proposed → admitted → verified/rejected → superseded`。
- Capability：`issued → active → expired/revoked`。

### 3.3 加载、空、错误与重试

- **Loading**：恢复事件日志、编译策略、重建增量投影；未就绪前不接受写入。
- **Empty**：显示模板、最近 Mission 和策略模板，不自动创建 Agent。
- **Disconnected**：Sidebar 显示最后快照和 staleness；恢复后按 cursor 增量同步。
- **Denied**：显示稳定拒绝码和修复建议，不泄露被拒内容或目标存在性。
- **Retry**：使用同一 idempotency key；已提交结果直接返回，不重复扣费或执行。
- **Partial failure**：保留已提交证据和未知状态，依赖任务停止并可见报告。

### 3.4 响应式与无障碍

- 侧栏窄屏使用单列 + 抽屉；宽屏使用任务图/证据图双栏。
- 所有状态同时用文本、图标和颜色表达；支持键盘导航、焦点管理和 reduced motion。
- 成本、延迟、权限和拒绝计数提供屏幕阅读器可读的实时摘要。

## 4. 范围与不做清单

### 4.1 首期垂直切片

- 单 DSH Profile、单进程、单个 Mission、静态 Contract DAG。
- 先到先得认领 + lease + 基础失败转移；不做竞价市场。
- 单模型；全局预算账本与 provider usage 结算，unknown 显式保留。
- 统一工具 broker + 基本 capability/信息流标签 + 撤销 epoch + 拒绝原子性。
- Append-only Mission journal + snapshot + 增量投影；不做复杂历史重放。
- 内容寻址 Artifact/Attestation 和最小 provenance；不做语义缓存。
- Better Sidebar 只读任务/证据/预算视图 + 顶栏回退。
- 离线确定性基准；真实模型基准在切片正确性通过后显式授权。

### 4.2 后续切片

- 竞价/组合拍卖、工作窃取、动态组织。
- 多模型路由、级联、提示压缩、语义缓存和技能复用。
- 多主机共识、CRDT、协议演化、MARL。
- 完整时间旅行重放、跨网络舰队控制面。

### 4.3 明确不做

- 不宣称获得图灵奖；把图灵奖视为长期研究 ambition。
- 不声称读完了三十年所有论文；采用系统检索、入选标准和证据分级。
- 不在首期做多主机共识、跨进程分布式事务或 CRDT 协同编辑。
- 不做任意自然语言 DLP，不把 networkId 当租户认证。
- 不做自修改 Agent 代码、协议自演化或多智能体强化学习训练。
- 不兼容旧八工具协议作为默认；允许 major version 断裂。
- 不改写历史文档、实验数据和归档；新结论写入新规格和新报告。
- 不启动替代 DSH 的服务器；集成当前 GUI。

## 5. 验收标准

- **AC-01 安全**：Given 未授权读取/写入/调用，When 请求进入任一工具、模型、UI、存储或观察出口，Then 统一 broker 在持久化、扣费和唤醒前拒绝，且无业务副作用。
- **AC-02 信息流**：Given 带敏感标签的 Evidence，When 被无权限 Agent 检索、引用、缓存或转交，Then 在排序和披露前过滤，不能通过引用闭包、计数、时序或错误消息旁路。
- **AC-03 控制面性能**：Given 预登记操作混合、N=8/32/128、冷/热态、fsync 语义和正确性测试，When 对比 0.7.0 与 CCE，Then 报告绝对 p95 与配对加速比 CI；1000× 下界 > 1000 才通过研究 gate。
- **AC-04 端到端性能**：单独报告真实模型任务墙钟 P50/P95；未达到 1000× 时如实报告，不用控制面数字冒充。
- **AC-05 成本研究 gate**：Given 预登记基线臂、质量非劣界和未知 usage 保守计价规则，当候选/基线每次成功任务成本比值上界 < 0.01 时通过；该 gate 不是首期 MVP 发布阻塞项。
- **AC-06 质量**：真实模型配对基准的成功率非劣于基线；未知和失败保留在分母，样本量由功效分析决定。
- **AC-07 重放**：同一事件日志、快照和策略版本可字节一致重建投影、成本账本和证据闭包。
- **AC-08 兼容**：DSH 与 Better Sidebar 的安装、API 注册、完整 composition/mount 三层分别验证；覆盖 HMR 注册回滚、session/principal 隔离和缺 Sidebar 回退。
- **AC-09 可观测**：每个模型可见输入都有 session event；每条证据可追溯到 principal、Contract、Capability、Artifact 和 Attestation。
- **AC-10 工程**：类型检查、单元/集成/客户端测试、Sidebar 契约和发布构建全绿；历史归档差异按既有规则单独报告。
- **AC-11 未知状态**：Given 预算预留后崩溃或 provider usage 缺失，When 恢复或结算，Then 状态为 unknown 且不按零费用处理，依赖任务停止并可见报告。

## 6. 性能与成本口径

### 6.1 分层指标

- **L0 微基准**：固定操作混合（admit/authorize/route/project/retrieve）、权重、N、冷/热态和 fsync 语义；控制面与 I/O 分开测量 P50/P95/P99、绝对延迟、ops/s、CPU、RSS、GC 和字节。1000× 只对该登记集合生效。
- **L1 运行时端到端**：冷启动、恢复、队列、工具、持久化、清理；结果正确性优先。
- **L2 真实模型**：精确通过、每次成功任务成本、input/output/cache token、参考 USD/账单、墙钟、调用数和截断；unknown usage 按预登记保守价格计入上界，同时报告未知数量。
- **L3 规模与稳定性**：N=8/32/128/512、并发曲线、soak 内存、索引增长和背压。

### 6.2 对照臂

主对照是 **CCE vs 现版 ATN 0.7.0**；价值对照是 CCE vs 最强基线臂（native-team 或 single-scaffolded）。归因时增加 minimal/no-market/no-cache/no-policy-feedback 等消融臂。所有臂使用相同 fixture、模型、权限、输出上限和质量门；真实模型样本量由预登记功效分析决定，不能沿用 n=14 的宽区间直接宣称 99%。

### 6.3 Amdahl 约束

若当前任务时间的 95% 来自模型推理，即使协调开销降为零，端到端最高也只有约 1.05× 加速。因此：

- **1000× 作为控制面硬目标**；
- **端到端 1000× 作为延伸研究目标，不是首期验收承诺**；
- **99% 成本目标必须同时减少模型调用、上下文和失败重试，不能只优化运行时。**

## 7. 研究问题

论文与机制证据见 [research.md](research.md)。

- RQ1：合同 + 能力 + 证据能否成为比聊天消息更高效的协作原语？
- RQ2：分布式任务市场能否在等质量下显著降低每次成功任务成本？
- RQ3：能力安全 + 信息流标签能否提供可执行的非干涉保证，而不依赖自然语言 DLP？
- RQ4：事件溯源 + 增量投影能否同时带来确定性重放和 1000× 控制面加速？
- RQ5：模型路由、语义缓存、证据复用和早停能否把成本/成功任务降低 99% 且质量不退化？

## 8. 分阶段交付与停止条件

1. **Phase 0：基线** — 冻结 0.7.0 基准、硬件、源码哈希、fixture 和统计口径；输出 `perf.md`。
2. **Phase 1：垂直切片** — 单 Mission、静态 DAG、FCFS/lease、单模型、broker、append-only log/snapshot、预算账本、最小证据和只读 Sidebar。
3. **Phase 2：安全与恢复硬化** — 并发撤销、epoch 重验、崩溃注入、unknown 状态、真实 DSH composition/mount、HMR 与 Sidebar 回退。
4. **Phase 3：协作与成本** — 竞价市场、工作窃取、多模型路由、级联、压缩、缓存和技能复用；每次只引入一个可归因机制。
5. **Phase 4：形式化与高级研究** — TLA+/Alloy、session types、多主机、CRDT、集体智能轨道。
6. **Phase 5：Evaluation** — 真实模型配对基准、消融、同尺复测和发布。

停止条件：质量下降超过预登记非劣界；安全负例失败；成本/性能改善不稳定；无法解释的未知 usage；Sidebar 完整激活失败但回退被误报为通过。

## 9. 待用户拍板的决策

1. 是否确认保留四条底线，其余旧实现全部可替换？
2. 是否以 CCE Collaborative OS 为北极星，Collective Intelligence 仅作为长期研究轨道？
3. 是否接受“控制面 1000×、端到端单独报告、每次成功任务成本 ≤1%”的指标契约？
