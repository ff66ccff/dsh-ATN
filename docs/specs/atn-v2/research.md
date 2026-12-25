Status: draft (2026-12-07)

# VAF 研究地图：1995–2026 多智能体、形式化、分布式与成本优化

> 本文不是“读完所有论文”的声明，而是可复现的系统检索入口。链接于 2026-12-07 经 web_search/web_fetch 核验。论文结论只生成工程假设，不直接成为本项目性能声明。
>
> 证据等级：**A**＝机制成熟、可工程化，但仍需同尺基准；**B**＝有较强实证或形式化依据，需要适配与消融；**C**＝预印本、愿景、厂商基准或未独立复现，只能进入研究轨。

## 1. 检索范围与入选标准

- **智能体与协作**：AAMAS、AAAI、IJCAI、NeurIPS、ICML、ICLR、ACL、EMNLP、UIST、CHI、CSCW。
- **形式化与安全**：POPL、PLDI、CONCUR、CAV、CCS、IEEE S&P、USENIX Security、NDSS、CSFW。
- **分布式与数据系统**：SOSP、OSDI、USENIX ATC、NSDI、SIGMOD、VLDB、CIDR、SSS。
- **高影响预研究**：仅收录直接支撑机制设计、但尚未进入上述会议的工作，并明确标注。

入选标准：

1. 能映射到 VAF 的协议、调度、权限、证据、记忆、成本或评估层。
2. 有明确问题、算法/协议、复杂度或安全性质。
3. 能在本项目构造可复现实验或反例。
4. 优先选择被后续工作复现、有开源实现或有形式化模型的工作。

## 2. 核心机制矩阵

| 方向 | 关键论文/系统 | 机制 → 工程落点 → 可测预测 | 等级/风险 |
|---|---|---|---|
| MAS / BDI | [BDI Agents: From Theory to Practice](https://aaai.org/papers/icmas95-042-bdi-agents-from-theory-to-practice/)（1995，ICMAS）；[Jason](https://doi.org/10.1002/9780470061848)（2007，Wiley）；[Gaia](https://doi.org/10.1145/958961.958963)（2003，TOSEM） | 信念/愿望/意图、可执行计划、角色/组织建模 → 只借用角色、承诺和协议状态，不把 BDI 规划器放入调度热路径 → 协议违规状态数下降且协调 token 不增加 | A/B；心理状态不等于授权或证据 |
| MARL | [MADDPG](https://papers.nips.cc/paper_files/paper/2017/hash/68a9750337a418a86fe06c1991a1d64c-Abstract.html)（2017，NeurIPS）；[QMIX](https://proceedings.mlr.press/v80/rashid18a.html)（2018，ICML）；[MAPPO](https://doi.org/10.5555/3600270.3602057)（2022，NeurIPS D&B） | 集中训练分散执行、单调价值分解、简单 PPO 基线 → MVP 仍用确定性 FCFS/lease，MARL 仅作仿真研究 → 相对独立策略提升，但 CCE 端到端成本/成功率必须另证 | B/C；非平稳、奖励黑客、训练成本高 |
| Agent 通信 | [FIPA ACL](https://www.fipa.org/repository/cas.html)（2002，标准）；[Multi-Agent Debate](https://proceedings.mlr.press/v235/du24e.html)（2024，ICML）；[A2A](https://a2a-protocol.org/latest/specification/)（2025，Linux Foundation） | 言语行为、提案—批判—收敛、发现/任务/流式协议 → typed command/event、幂等、协议状态机；A2A/MCP 仅作 adapter → 非法消息与重复副作用拒绝率 100%，互通不削弱安全负例 | A/B/C；互操作标准不提供正确性保证 |
| 市场与机制设计 | [Algorithmic Mechanism Design](https://doi.org/10.1006/game.1999.0790)（2001，GEB）；[Market-Based Runtime Resource Allocation](https://neurips.cc/virtual/2026/loc/paris/poster/155373)（2026，NeurIPS）；[Sequential Auctions](https://arxiv.org/abs/2610.22201)（2026，arXiv） | 激励相容、预算约束竞价、在线清算/最优停止 → 先确定性元数据 bid 与 second-price，再研究动态资源市场 → 等质量下 makespan/成本下降，清算开销与串谋风险有上界 | A/C；2026 证据新，需复现 |
| 工作流与编排 | [Workflow Patterns](https://doi.org/10.1023/A:1022883727209)（2003，DPDB）；[AFlow](https://arxiv.org/abs/2410.10762)（2025，ICLR）；[MaAS](https://arxiv.org/abs/2502.04180)（2025，ICML） | 控制流原语、MCTS 搜索代码工作流、查询相关架构采样 → 静态 Contract DAG 先行，成功轨迹沉淀模板，自动搜索离线运行 → 节点/调用数下降且质量非劣，搜索成本计入 | A/B；过拟合、验证器泄漏 |
| LLM Agent 与工具使用 | [ReAct](https://openreview.net/forum?id=WE_vluYUL-X)（2023，ICLR）；[SWE-agent](https://arxiv.org/abs/2405.15793)（2024，NeurIPS）；[ToolSandbox](https://aclanthology.org/2025.findings-naacl.65/)（2025，Findings NAACL） | 推理—行动交替、Agent-Computer Interface、状态依赖工具评测 → schema 校验、工具状态快照、幂等、副作用前 broker → invalid action/tool error 下降，pass^k 不降低 | B；schema 合法≠语义正确 |
| 记忆与 RAG | [RAG](https://neurips.cc/virtual/2020/public/poster_6b493230205f780e1bc26945df7481e5.html)（2020，NeurIPS）；[A-Mem](https://neurips.cc/virtual/2025/loc/san-diego/poster/119020)（2025，NeurIPS）；[LongMemEval](https://openreview.net/forum?id=pZiyCaVuti)（2025，ICLR）；[ACE](https://arxiv.org/abs/2510.04618)（2026，ICLR） | 外部检索、动态链接记忆、五能力评测、增量演化 playbook → 证据引用式记忆、时间有效性、权限过滤先于检索/缓存、上下文预算 → 重复 token 与无依据引用率下降，temporal/update 非劣 | B/C；抽取错误、记忆投毒、基准偏差 |
| 程序合成与自纠 | [AlphaCode](https://doi.org/10.1126/science.abq1158)（2022，Science）；[Reflexion](https://papers.nips.cc/paper_files/paper/2023/hash/1b44b878bb782e6954cd888628510e90-Abstract-Conference.html)（2023，NeurIPS）；[Cannot Self-Correct Yet](https://openreview.net/forum?id=IkmD3fKBPQ)（2024，ICLR） | 大规模采样过滤、语言反思、内在自纠负证据 → 只接受可执行测试/形式化反馈；反思仅生成候选 → 重复错误下降且每成功任务成本不升；无外部反馈不宣称自纠 | A/B；测试投毒、奖励黑客 |
| 验证与形式化方法 | [TLA+](https://lamport.azurewebsites.net/tla/book-21-07-04.pdf)（2002，Addison-Wesley）；[VET](https://arxiv.org/abs/2512.15892)（2026，AsiaCCS）；[Proof-Carrying Contracts](https://arxiv.org/abs/2610.28484)（2026，arXiv） | 状态机规格、可验证执行轨迹、机器可检验合同 → TLA+/属性测试描述 broker/lease/撤销；证明仅限可判定 predicate，并强制完全中介 → 安全/活性反例为 0，证明生成/校验 p95 有界 | A/C；PC2 代码尚未发布，强安全声明需复现 |
| 分布式、事件溯源与 CRDT | [Event Sourcing](https://martinfowler.com/eaaDev/EventSourcing.html)（2005，Fowler）；[Raft](https://www.usenix.org/conference/atc14/technical-sessions/presentation/ongaro)（2014，USENIX ATC）；[CRDT](https://hal.sorbonne-universite.fr/hal-00932836v1)（2011，SSS） | 事件日志、复制状态机、最终收敛 → 单日志提交点 + outbox + snapshot/增量投影；多主机再引入 Raft/CRDT → 重放字节一致、恢复不重复副作用、投影 p95 下降 | A；共识不保证语义正确，CRDT 需业务冲突语义 |
| 调度、缓存与路由 | [HEFT](https://doi.org/10.1109/71.993206)（2002，IEEE TPDS）；[RouteLLM](https://openreview.net/forum?id=8sSqNntaMr)（2025，ICLR）；[MeanCache](https://doi.org/10.1109/IPDPS64566.2025.00117)（2025，IPDPS） | 异构 DAG 调度、学习式模型路由、语义缓存 → 先规则路由+精确/前缀缓存；语义缓存键含 principal/labels/policy epoch，命中前重授权 → 每成功任务成本下降、质量非劣、缓存误命中率有上界 | A/B；分布漂移、越权缓存 |
| 评估与可观测性 | [MAST](https://neurips.cc/virtual/2025/loc/san-diego/poster/121528)（2025，NeurIPS）；[Who&When](https://arxiv.org/abs/2505.00212)（2025，arXiv）；[OpenTelemetry](https://opentelemetry.io/docs/specs/otel/index.md)（2023–2026，CNCF） | 14 类 MAS 失败、agent/step 归因、traces/metrics/logs → mission-contract-agent-tool-model 统一 trace，失败分类+人工抽检 → 故障可复现归因；报告 p95、cost/success、unknown usage | A/B；Who&When step 归因仅 14.2%，不能单靠 LLM judge |

## 3. 首选落地机制

1. **Typed protocol + 幂等 + lease + outbox**：先保证“非法协作在副作用前拒绝”。
2. **Evidence DAG + provenance + 独立验收**：只有 accepted evidence 进入共享记忆。
3. **Append-only journal + snapshot + 增量投影 + trace**：同时服务重放、审计与性能。
4. **Budget reserve/settle + 规则路由 + 授权感知缓存**：先拿到可归因的成本闭环。
5. **上下文预算 + 证据化记忆 + MAST 驱动评估**：降低 token，同时保留失败样本。

## 4. 研究轨道

- **Track A（工程）**：Actor Fabric、动态 Contract graph、持久 Evidence、Sidebar 控制面。
- **Track B（实证）**：等质量成本、控制面性能、消融、真实模型配对基准。
- **Track C（形式化）**：Session types、effect systems、TLA+/Alloy、非干涉与拒绝原子性。
- **Track D（集体智能）**：MARL、自组织团队、自动工作流搜索、proof-carrying outputs。

## 5. 必须降级的承诺

- [SAT](https://arxiv.org/abs/2609.22682)（2026）仍是未独立复现预印本。
- [MACC](https://arxiv.org/abs/2603.03780) 是 AAMAS 2026 Blue Sky 愿景，不是可复现系统结果。
- [Mem0](https://arxiv.org/abs/2504.19413)、[Zep](https://arxiv.org/abs/2501.13956) 属厂商预印本与特定基准证据。
- A2A/MCP 是互操作标准，不是安全或正确性证明。
- “多智能体一定更好”“反思一定自纠”“语义缓存一定省钱”都没有跨工作负载保证。

## 6. 与本项目现有研究地图的关系

现有 [CCE 研究地图](../greenfield-collaborative-os/research.md) 已覆盖 session types、information flow、macaroons、event sourcing、RAG、RouteLLM、FrugalGPT、Reflexion、MAST 等基础机制。本文在其上补足 2024–2026 的 agentic workflow、memory、routing/caching、verification 与 failure taxonomy 进展，并把“论文机制 → 工程落点 → 可测预测”作为唯一纳入方式。
