Status: approved (2026-12-07)

# Agent Commonwealth：受控自组织的可验证协作网络

> 状态：已批准（2026-12-07）。用户已选择 **Agent Commonwealth + 受控自组织 + 直接切断旧入口 + 真实模型软件工程基准 + SWE-bench 固定 30 任务 + OpenCode Go `muse-spark-1.3-contributor` + $30 硬预算**。本文不修改业务代码，不把“图灵奖”“1000×”“99%”当作已经实现的能力。

## 1. 痛点与场景

### 1.1 当前项目实际处于什么状态

当前包已是 **dsh-atn 1.0.0-alpha.1 / CCE Mesh Phase 1**，不是文档中仍偶尔出现的 0.7.0。CCE 已经提供 Contract、Capability、Evidence、预算账本、append-only journal、确定性重放、统一 broker 与 Better Sidebar/顶栏 UI。

宿主基线需要分清：项目声明并验证的是 DSH `0.2.3-alpha.4`；当前本机 GUI 宿主是 `0.2.2-rc.5`，不能用来证明 0.2.3 契约。VAF 的 Host adapter 必须固定目标版本，并把本机版本作为兼容/降级矩阵单独验证。

本次独立复核结果：

- `npm run typecheck` 通过。
- `npm run test:unit` **463/463** 通过。
- 现有性能文档记录：只读 `view()` 在 16,384 Contract 时相对深拷贝快照为 **1,247×**；写路径约 **4.2–4.8×**；这不是端到端模型任务加速。
- 现有真实免费模型配对只有 7 个 seed，不能证明质量非劣或 99% 成本降低。

来源：[implementation-report.md](../greenfield-collaborative-os/implementation-report.md)、[perf.md](../greenfield-collaborative-os/perf.md)、[claims-audit.md](../greenfield-collaborative-os/claims-audit.md)。

### 1.2 核心判断：CCE 目前是“可验证协作账本”，还不是“自主多智能体网络”

| 现状限制 | 代码证据 | 直接后果 |
|---|---|---|
| 没有 Agent 创建、唤醒、调度、任务分配闭环 | [src/cce/plugin.ts](../../../src/cce/plugin.ts) 只解析已有 live Agent；[src/cce/tools.ts](../../../src/cce/tools.ts) 只有 create/claim/publish/submit/status 五个工具 | Mission 不会自己运行；必须由模型手工调用工具，且协作者必须预先存在 |
| 没有动态任务分解与重规划 | [protocol.ts](../../../src/cce/protocol.ts) 的 `mission.create` 一次性接收静态 Contract DAG | 无法递归拆解、发现新依赖、失败后重组团队 |
| 没有模型可用的证据读取/检索工具 | `artifact.read` 只存在于内部授权路径；`CceModelStatus` 仅暴露 missions/contracts/budget | 已发布 Evidence 对模型近似“只写不可读”，协作闭环断裂 |
| Agent 不能互相验收 | [policy.ts](../../../src/cce/policy.ts) 将 `attestation.issue` 设为 human/service 专属 | 缺少独立 verifier agent；只能由宿主最终背书 |
| 委托不能跨主体 | [policy.ts](../../../src/cce/policy.ts) 的 `isCapabilitySubset` 要求 child.principal === parent.principal | 无法把缩小后的权限安全地委托给另一个 Agent |
| 合同约束未闭合 | publish 不校验 lease holder；submit 不校验 Artifact 存在/来源合同；attest 不校验 provenance 绑定；Contract budget 未单独 enforcement | 错误主体可发布、错误证据可提交/验收，预算约束可被绕过 |
| Artifact 字节只存内存 | [plugin.ts](../../../src/cce/plugin.ts) 每次创建 `new InMemoryEvidenceStore()`；Session journal 只镜像事件元数据 | 重启后 metadata 仍在，但 bytes 不可恢复；不满足生产级证据持久化 |
| Evidence 写入与 journal 提交不是同一事务 | [runtime.ts](../../../src/cce/runtime.ts) 先 `evidence.put` 后 `journal.append`；现有测试接受 orphan bytes | 接持久存储后会产生“拒绝/崩溃但有内容副作用”，需要 outbox/两阶段提交或可回收 orphan |
| 预算按“模型步”计价 | [model-guard.ts](../../../src/cce/model-guard.ts) 每次 step reserve/settle 1 单位 | 不能控制真实 token、缓存、模型价格或每次成功任务成本 |
| 基座能力自动签发 | [plugin.ts](../../../src/cce/plugin.ts) 的 `ensureBaselineCapability` 在命令到达后按资源自动 grant | capability 目前更像协议凭证，而不是宿主审批边界 |
| 控制面仍有多次全量扫描/复制 | policy 扫描全部 capabilities；budget 扫描全部 reservations；market 扫描全部 contracts；adapter reconcile 复制全量事件 | 大规模下延迟与内存随状态规模增长，当前微基准没有覆盖完整工具链 |
| UI 是只读轮询，不是控制面 | [store.tsx](../../../src/client/cce/store.tsx) 每 1,000ms 轮询；[CceView.tsx](../../../src/client/cce/CceView.tsx) 仅展示分区 | 不能创建、审批、暂停、重试、检查因果链或干预预算 |
| Better Sidebar 宿主激活受上游缺口阻塞 | [profile-evidence.md](../greenfield-collaborative-os/profile-evidence.md) 记录 0.34.0-alpha.3 依赖已移除的 `dsh-session/surface` | “契约测试通过”不等于真实 GUI 挂载成功 |

这些限制多数是 Phase 1 的有意边界，不是实现错误；但它们解释了为什么“继续加角色、加工具、加提示词”无法带来数量级变化。

### 1.3 目标用户与核心场景

1. **开发者**：给一个目标，系统自主拆解、组队、执行、验证、重试，并在 Sidebar 中可干预。
2. **企业平台团队**：协作网络默认拒绝越权，权限可委托、可撤销，证据可审计、可重放。
3. **研究者**：替换 planner、scheduler、router、memory、verifier，用同一基准做因果消融。

核心流程：

```text
目标 → 合同化/类型化 → 能力编译与宿主审批 → 自主规划与组队
     → 预算感知派发 → 执行 → 证据提交 → 独立验证
     → 结算/重试/升级 → 归档、重放、技能沉淀
```

### 1.4 对 1000× / 99% 的证据约束

- **1000× 只能对登记的路径/工作负载成立**。当前 1,247× 是特定规模的只读视图，不是整个系统。
- 若端到端时间的 95% 来自模型推理，协调开销归零也只有约 1.05× 加速（Amdahl）。
- **99% 成本必须同时减少模型调用、上下文长度、失败重试和昂贵模型使用**，不能靠运行时微优化达成。
- 与 Claude Code、Antigravity、DSH Agent Team 的“超越”必须变成公开、同尺、可复现的基准，不能变成架构形容词。

## 2. 候选方向与取舍

### 2.1 三个真正不同的方向

| 方向 | 核心做法 | 优势 | 代价 | 结论 |
|---|---|---|---|---|
| **A. CCE AutoPilot** | 保留 CCE 协议，增加 actor scheduler、自主 spawn/wake、动态 DAG、证据读取、持久化 | 落地最快，最大化复用现有安全与测试资产 | 仍以 CCE 当前对象模型为中心，范式创新有限 | 作为 VAF 的第一阶段，不作为终点 |
| **B. Verifiable Agent Fabric** | 把协作重定义为“类型化、授权、预算化、可验证的效果”；模型只提议，内核解释执行；证据只有通过验证才进入共享记忆 | 同时解决自主性、正确性、成本、安全、重放与可观测；形成清晰的研究贡献 | 需要新协议内核、形式化子集与更严格基准 | **Agent Commonwealth 的不可变安全底座** |
| **C. Agent Commonwealth（已选）** | 自组织市场、stigmergy、组织自设计、MARL、协议演化 | 研究上限高，可能出现不可预见的协作模式 | 不确定性强、成本高、难证明；现有实验已显示自由多智能体不自动增益 | **北极星**；以不可变 VAF 内核为安全底座 |

### 2.2 选定方向：Agent Commonwealth on VAF

用户已选择 Agent Commonwealth。为把“受控自组织”落到可验证系统，VAF 不作为竞争北极星，而作为 Commonwealth 的**不可变安全内核**：权限、预算、证据、拒绝原子性和审计由内核冻结；Agent 只在上层自组织团队、市场、工作流与研究策略。

> **模型是非可信的提议者；确定性内核是唯一的解释器。每一次协作都是带 Contract、Capability、Budget 和 Evidence 的类型化效果。**

核心原则：

1. **无效果，无权限**：spawn、wake、read、write、model call、cache、attest 都经过统一 broker。
2. **无证据，不入记忆**：Artifact 带 provenance、labels、attestation；未验证内容进入 quarantine，不污染共享上下文。
3. **无预算，不调用**：模型调用前按路由价格与输出上限预留，结算以 provider usage 为准；未知保持 unknown。
4. **无类型，不通信**：Agent 间默认交换类型化 Contract/Artifact，不进行无边界自由广播。
5. **无事件，不可重放**：调度、授权、模型输入、工具调用、验证和结算全部进入因果事件图。
6. **内核不可被自治层修改**：Agent 可改组织、角色、工作流与策略提案，但不能修改权限、预算、证据和拒绝规则；所有变更经版本化审批并保留回滚。
7. **无基准，不宣称**：每个机制必须 paired、ablation、同尺测量；阴性结果保留。

### 2.3 目标架构

```mermaid
flowchart TB
  UI[Better Sidebar / 顶栏回退] --> API[Typed Control API]
  API --> KERNEL[Effect Kernel: Contract / Capability / Budget / Policy]
  KERNEL --> LOG[Append-only Event Log + Outbox]
  KERNEL --> FABRIC[Actor Fabric: mailbox / supervisor / lease / work stealing]
  KERNEL --> PLAN[Recursive Planner + Dynamic Contract Graph]
  KERNEL --> VERIFY[Verifier Cascade + Attestation]
  KERNEL --> MEM[Evidence Graph + Typed Memory]
  KERNEL --> ECON[Economic Plane: router / cache / cascade / compression]
  FABRIC --> DSH[DSH subagents / agentTeams / sessions / tools]
  VERIFY --> DSH
  ECON --> DSH
  MEM --> STORE[Persistent content-addressed storage]
  LOG --> OBS[Incremental projections / trace / replay / eval]
  OBS --> UI
```

### 2.4 关键新原语

- **Typed Contract**：输入/输出 schema、依赖、验收器、预算、期限、重试策略、所需 capability。
- **Agent Profile**：宿主派生的技能、工具面、模型路由、成本/延迟/可靠性；不允许模型自报。
- **Effect Command**：`agent.spawn/wake`、`contract.decompose/assign`、`artifact.read/search`、`model.invoke`、`cache.get/put`、`mission.pause/cancel`。
- **Attenuated Delegation**：跨 principal 委托，但权限、标签、期限、预算只能衰减；撤销通过 epoch 传播。
- **Delegated Attestation**：verifier agent 在明确 scope 内提交验证证据；宿主/人类保留最终信任锚。
- **Context Request**：按标签、相关性、token 预算和证据闭包编译最小上下文，而不是返回整份状态。
- **Verification Plan**：确定性 checker → 独立 verifier → 宿主 attestation 的级联；每层成本与失败原因入账。
- **Outbox/Wakeup**：事件提交后可靠唤醒 Actor；崩溃恢复后按 cursor 重放，不重复执行。

### 2.5 性能优化必须改变复杂度，而不是只微调

| 当前热点 | VAF 目标 |
|---|---|
| policy 扫描全部 capabilities | 按 principal/action 索引 + scope trie，近似 O(log C) |
| budget 每次扫描全部 reservations | 每 Mission 增量聚合，reserve/settle O(1) |
| market 每次扫描全部 contracts | ready queue + dependency counters，O(log N) 取任务 |
| Mission 状态每次扫描全部 contracts | 状态计数增量维护，O(1) |
| adapter reconcile 全量复制/比较事件 | cursor + lastHash 对账，只处理 delta |
| client 每个事件 structuredClone 全状态 | copy-on-write 增量投影，O(delta) |
| 模型 status 返回整份 maps | 查询式、有界、按需投影，降低 token |
| Artifact bytes 仅内存 | 内容寻址持久化 + 分层缓存 + 恢复校验 |

### 2.6 成本优化闭环

1. **先缓存/检索/复用技能**，再调用模型。
2. **先便宜模型/小上下文**，验证失败才升级。
3. **确定性检查优先于模型验证**。
4. **只把 accepted evidence 注入后续上下文**。
5. **失败、unknown、取消都计入成本**。
6. **路由策略本身成本也入账**。

## 3. 交互与全状态设计

### 3.1 正常主路径

1. 用户创建 Mission，填写目标、成功标准、约束、总预算、期限。
2. Planner 生成初始 Contract graph；宿主审批所需 capability。
3. Scheduler 根据 Agent Profile、预算、期限和历史质量选择执行者。
4. Actor Fabric 创建/唤醒 Agent，提交最小上下文与 typed contract。
5. Executor 通过 broker 读取证据、调用工具/模型、发布 Artifact。
6. Verifier 按 Verification Plan 检查；失败进入 retry/escalate/quarantine。
7. Settler 结算真实 usage，释放/撤销 capability，更新投影与 Sidebar。
8. 成功轨迹沉淀为可复用技能；所有步骤可重放、可审计。

### 3.2 状态模型

- Mission：`draft → planning → executing → verifying → settled`，另有 `paused/cancelled/failed`。
- Contract：`open → assigned → running → submitted → accepted/rejected → settled`。
- Agent：`idle → leased → running → draining → retired/failed`。
- Evidence：`proposed → admitted → verified/rejected → superseded/quarantined`。
- Capability：`issued → active → expired/revoked`。
- Model call：`planned → reserved → dispatched → settled/unknown`。

### 3.3 全状态要求

- **Loading**：恢复 journal、artifact store、投影与 outbox；就绪前拒绝写入。
- **Empty**：显示模板、最近 Mission、策略与预算，不自动创建 Agent。
- **Disconnected**：显示最后快照与 staleness；恢复后按 cursor 增量同步。
- **Denied**：稳定拒绝码 + 修复建议，不泄露被拒内容或资源存在性。
- **Retry**：同一 idempotency key 返回首次结果，不重复扣费或执行。
- **Partial failure**：保留已提交证据；未知 usage 不按零费用；依赖任务停止并可见。
- **Human intervention**：可暂停、恢复、取消、改预算、审批 capability、检查 trace；所有干预本身是事件。

### 3.4 Better Sidebar 兼容策略

- 建立 `SidebarPort` 适配层，隔离 better-sidebar 版本差异。
- 支持能力探测、注册失败回滚、HMR 重注册、缺 Sidebar 时顶栏回退。
- 真实 composition/mount 与契约测试分开报告；不能用 registry mock 代替 GUI 激活。
- 0.34.0-alpha.3 的发布 bundle 在插件 `apply` 前静态解析 `@deepseek-ai/dsh-session/surface`，因此**不存在 ATN 运行时透明 shim**；可行路径是上游补丁（拆成 `dsh-session-store` 与 `dsh-session` 两个 import）或固定版本隔离 fork。不得 monkey-patch 宿主 exports/全局 loader。
- 在用户明确要求“现在必须支持 Sidebar”时，选择隔离 fork；否则优先推动上游修复并保留顶栏回退。两种路径都必须真实 host/browser 激活验收。

## 4. 范围与不做清单

### 4.1 首期垂直切片（Commonwealth-0）

- 单 DSH Profile、单进程、单 Mission；动态 Contract graph 的受限子集。
- Actor scheduler + spawn/wake + lease + retry + cancellation。
- 持久化 Artifact bytes、重启恢复、outbox 对账。
- 模型可用的 scoped `read/search` 与 context compiler 最小版本。
- Verifier cascade：确定性 checker + 一个独立 verifier agent + 宿主 attestation。
- 真实 token/金额预算账本与单模型路由。
- Sidebar 控制操作与 push/增量同步。
- 离线确定性基准与脚本化 Agent 作为前置正确性门；通过后直接进入已授权的真实模型软件工程基准，模型与预算按决策记录执行。

### 4.2 后续切片

- 多模型路由、语义缓存、级联、技能复用。
- 跨主体 capability 委托与撤销传播。
- 竞价/组合拍卖、工作窃取、动态组织。
- 多主机 Raft/CRDT、跨网络舰队控制面。
- Session types、TLA+/Alloy、完整非干涉证明。
- MARL、stigmergy、协议演化。

### 4.3 明确不做

- 不宣称获得图灵奖；把它当长期研究 ambition。
- 不声称读完三十年所有论文；采用系统检索、入选标准和证据分级。
- 不在首期做任意自然语言 DLP、自修改 Agent 代码或协议自演化。
- 不把 control-plane 微基准冒充端到端性能。
- 不把零价格模型实验冒充付费成本/质量证明。
- 不改写历史文档、实验数据或归档。
- 不启动替代 DSH 的服务器；集成当前 GUI。

### 4.4 分阶段路线图与停止条件

1. **Phase 0：冻结基线** — 固定源码哈希、宿主版本、任务集、模型、预算、统计口径与对照臂；先跑确定性正确性门。
2. **Phase 1：不可变 VAF 内核** — 闭合合同绑定、持久 Artifact、单提交点、outbox、真实预算、scoped read/search、增量投影。
3. **Phase 2：受控 Commonwealth** — Actor scheduler、动态组队、竞价/认领、工作流自修改提案、verifier cascade、Sidebar 控制与 kill switch。
4. **Phase 3：真实模型基准** — `muse-spark-1.3-contributor` 同尺配对 single/native-team/Commonwealth；报告质量、每次成功任务成本、墙钟、token 与 unknown。
5. **Phase 4：研究与规模化** — 多模型路由、缓存/压缩、技能复用、TLA+/session types、soak 与 8/32/128/512 Agent 规模。
6. **Phase 5：硬切换** — 新入口成为默认；旧 ATN/CCE 代码移出默认运行时，历史实验与归档保持不变。

停止条件：安全负例失败；合同/证据绑定可绕过；未知 usage 被当作零；真实模型质量跌破预注册非劣界；成本改善不稳定；Sidebar 回退被误报为真实激活；自组织层尝试修改不可变内核。

## 5. 验收标准

- **AC-01 自主闭环**：Given 一个 Mission，When 宿主审批预算与 capability，Then 系统能在无人工逐步调用工具的情况下完成拆解、组队、执行、验证、结算或明确失败。
- **AC-02 证据可读**：Authorized Agent 能通过 typed read/search 获取最小证据闭包；未授权读取在排序与披露前被拒绝。
- **AC-03 独立验证**：Verifier Agent 只能在委托 scope 内 attest；宿主可撤销；错误验收不能进入 accepted memory。
- **AC-04 持久化**：重启后 Artifact bytes、journal、outbox、预算与投影一致；缺失内容 fail closed。
- **AC-05 预算**：每次模型调用前按路由价格与输出上限预留；provider usage 结算；unknown 保守占用。
- **AC-06 性能**：预登记操作混合与规模，报告绝对 P50/P95/P99、ops/s、CPU、RSS、GC 与配对加速比 CI；1000× 仅对达标路径声明。
- **AC-07 端到端**：真实模型任务单独报告成功率、每次成功任务成本、墙钟、token、截断与 unknown。
- **AC-08 质量**：与 single/native-team/CCE 同尺配对；预注册非劣界；失败与 unknown 保留在分母。
- **AC-09 安全**：任一工具、模型、UI、存储、观察出口越权均在副作用前拒绝；并发撤销、epoch、在途结果 taint 有故障注入证据。
- **AC-10 重放**：同一事件日志、策略版本、artifact store 可字节一致重建投影、账本与证据闭包。
- **AC-11 Sidebar**：安装、API 注册、真实 composition/mount、HMR 回滚、session/principal 隔离、缺 Sidebar 回退分别验证。
- **AC-12 可观测**：每个模型可见输入、工具调用、路由、验证与结算均可追溯到 principal、Contract、Capability、Artifact、Attestation。
- **AC-13 工程**：类型检查、单元/集成/客户端测试、Sidebar 契约、发布构建全绿；历史归档差异按既有规则单独报告。
- **AC-14 诚实声明**：未达到的 1000×/99%/质量目标保留为未验证，不用局部数字替代。

## 6. 研究地图与可验证预测

详细文献映射见 [research.md](research.md)（1995–2026，非穷尽，链接已核验）。首选机制：

1. Actor + supervisor：故障隔离、mailbox、lease、背压。
2. Session types + effect systems：协议合法性、权限线性、拒绝先于副作用。
3. Event sourcing + incremental view maintenance：重放、增量投影、因果追踪。
4. Contract Net / mechanism design：任务分配与成本优化；先确定性匹配，后竞价。
5. RAG / ColBERT / HippoRAG：证据检索与分层记忆。
6. FrugalGPT / RouteLLM / semantic cache：成本感知路由与级联。
7. Reflexion / multi-agent debate / MAST：验证、失败分类与消融。
8. TLA+ / Alloy / property testing：状态机与安全不变式。
9. Raft / CRDT：仅在多主机阶段引入。

每个机制必须配一个可证伪预测，例如：“ready queue 将 claim 的 O(N) 扫描降为 O(log N)”“context compiler 在标签不泄漏前提下减少输入 token 且质量非劣”“verifier cascade 降低 accepted error rate，同时报告每次成功任务成本”。

## 7. 决策记录

已确认：

1. **北极星**：Agent Commonwealth。
2. **自治边界**：受控自组织；不可变安全内核。
3. **迁移**：直接切断旧 ATN/CCE 默认入口；历史代码与实验保留在 Git/归档，不进入新默认运行时。
4. **验证**：直接真实模型基准，不做纯脚本替代。
5. **首个负载**：软件工程。
6. **任务集**：SWE-bench 固定 30 任务；默认采用 Verified 子集中预注册的 30 个任务，任务 ID、容器镜像、测试命令与基线结果在 Phase 0 冻结。
7. **模型**：OpenCode Go 默认 API key 的 `muse-spark-1.3-contributor`；密钥只走凭据库。
8. **硬预算**：OpenCode Go **$30 USD**；$24（80%）预警，未知 usage 按预注册保守价格占用预算，达到硬上限即停止新调用。

批准记录：用户于 2026-12-07 明确回复“按此实施”，授权进入 `spec.md` 与实现阶段。
