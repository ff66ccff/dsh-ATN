Status: draft (2026-12-06)

# CCE Mesh 研究地图：1996–2026 相关顶会与高影响工作

> 本文不是“读完所有论文”的声明，而是可复现的系统性扫描入口：限定会议、检索词、入选标准、证据等级和可验证预测。外部论文结论只作为待验证假设，不直接迁移为本项目性能声明。

## 1. 范围与方法

### 1.1 检索范围

- **形式化与安全**：POPL、PLDI、CONCUR、CAV、CCS、IEEE S&P、USENIX Security、NDSS、CSFW。
- **分布式与数据系统**：SOSP、OSDI、USENIX ATC、NSDI、SIGMOD、VLDB、CIDR、SSS。
- **智能体与机器学习**：AAMAS、AAAI、IJCAI、NeurIPS、ICML、ICLR、ACL、EMNLP、UIST、CHI、CSCW。
- **高影响预研究**：仅收录直接支撑机制设计、但尚未进入上述会议的工作，并明确标注。

### 1.2 入选标准

1. 提出可映射到 CCE 原语或运行时层的机制，而不是仅报告模型排行榜。
2. 有明确问题、算法/协议、复杂度或安全性质。
3. 能在本项目中构造可复现实验或反例。
4. 优先选择被后续工作复现、有开源实现或有形式化模型的论文。

### 1.3 证据等级

- **A**：机制成熟，可直接工程化，但仍需同尺基准。
- **B**：有较强实证或形式化依据，需要适配和消融。
- **C**：研究假设，只能进入探索轨道。

## 2. 核心机制矩阵

| 论文 | 年份 /  venue | 核心机制 | 对 CCE 的适用性 | 等级 | 可验证预测 |
|---|---|---|---|---|---|
| Honda, *Types for Dyadic Interaction* | 1993 / CONCUR | session types：把交互协议变成类型 | 约束 Agent 消息序列、请求/响应协议和授权动作 | A | 类型检查消除协议违规状态；不增加模型 token |
| Volpano, Irvine, Smith, *A Sound Type System for Secure Flow Analysis* | 1996 / J. Computer Security | 信息流类型与非干扰 | confidentiality/integrity 标签、派生与转交规则 | A | 未授权标签流在准入前被拒绝；隐藏内容不可通过引用旁路推断 |
| Birgisson et al., *Macaroons* | 2014 / NDSS | HMAC 链式 capability、caveat 衰减 | 宿主签发、Agent 可衰减但不能扩权的委托 | A | 委托权限严格为父集子集；撤销即时生效 |
| Blakeley, Larson, Tompa, *Efficiently Updating Materialized Views* | 1986 / SIGMOD | 增量视图维护、过滤无关更新 | 替代每次写全量刷新拓扑/知识/反馈投影 | A | 投影更新从 O(N) 降到 O(受影响集合) |
| McSherry et al., *Differential Dataflow* | 2013 / CIDR | 差分计算、嵌套迭代增量更新 | 证据图、指标和依赖闭包的增量计算 | B | 大规模证据图更新的 P95 显著低于全量重算 |
| Castro, Liskov, *Practical Byzantine Fault Tolerance* | 1999 / OSDI | 拜占庭容错、视图复制、quorum | 多主机阶段的可选共识；MVP 只复用故障模型 | B | 在 f 个恶意节点下安全/活性性质保持 |
| Ongaro, Ousterhout, *In Search of an Understandable Consensus Algorithm* | 2014 / USENIX ATC | Raft：易于理解的共识日志 | 多主机 Mission journal 的可选后端 | B | 日志一致性与故障恢复可复现 |
| Shapiro et al., *Conflict-free Replicated Data Types* | 2011 / SSS | CRDT：最终收敛的共享状态 | 后续多主机共享任务/证据索引 | C | 离线合并后状态收敛；MVP 不引入 |
| Lewis et al., *Retrieval-Augmented Generation* | 2020 / NeurIPS | 检索器 + 生成器、外部知识 | Evidence DAG 上的权限过滤检索 | A | 检索减少无依据生成；权限过滤不损害已授权召回 |
| Park et al., *Generative Agents* | 2023 / UIST | memory stream、reflection、planning | 分层记忆与反思，但必须绑定证据和权限 | B | 记忆复用降低重复 token，不产生虚构来源 |
| Wang et al., *Voyager* | 2023 / arXiv | 技能库、自动课程、可执行反馈 | 将成功执行沉淀为可复用技能/证据模板 | B | 技能复用降低新合同成本；失败技能不污染权威证据 |
| Hong et al., *MetaGPT* | 2024 / ICLR | SOP、角色分工、结构化中间产物 | Contract DAG 与标准化 Evidence 参考 | B | 结构化产物降低协调歧义；角色堆叠不自动降本 |
| Qian et al., *ChatDev* | 2024 / ACL | 多 Agent 对话式软件开发流程 | 作为自由对话协作的对照臂，不作为默认架构 | B | 在相同质量门下比较每次成功任务成本 |
| Jiang et al., *LLMLingua* | 2023 / EMNLP | 提示压缩与加速 | 模型请求前的上下文压缩；安全标签不可被压掉 | B | 输入 token 下降且质量非劣 |
| Ong et al., *RouteLLM* | 2024 / arXiv | 学习式模型路由 | 按合同能力、预算和历史质量选择模型 | B | 成本下降且质量非劣；路由本身成本计入 |
| Chen, Zaharia, Zou, *FrugalGPT* | 2023 / arXiv | 模型级联、缓存与成本优化 | 先便宜模型、验证失败再升级；全局预算控制 | B | 每次成功任务成本下降；失败升级不隐藏成本 |

## 2.1 基础与扩展机制矩阵

| 论文 | 年份 / venue | 核心机制 | 对 CCE 的适用性 | 等级 | 可验证预测 |
|---|---|---|---|---|---|
| Denning, *A Lattice Model of Secure Information Flow* | 1976 / CACM | 信息流格、偏序 | 定义 confidentiality/integrity 标签格与允许流 | A | 所有派生标签可由输入标签和规则重算 |
| Sabelfeld, Myers, *Language-based Information-flow Security* | 2003 / IEEE JSAC | 语言级信息流与 noninterference | 策略引擎、标签传播和反例生成 | A | 未授权信息流在模型检查与模糊测试中均不可达 |
| Myers, Liskov, *Protecting Privacy Using the Decentralized Label Model* | 2000 / ACM TOSEM | 去中心化 IFC、用户控制去标识 | 多方 Agent 的证据共享与显式 declassify | A | 去标识只能由持有相应权限的主体执行 |
| Herlihy, Wing, *Linearizability* | 1990 / ACM TOPLAS | 并发对象线性化 | 命令准入、预算预留、outbox 的原子提交点 | A | 并发执行等价于某个串行顺序；拒绝无部分效果 |
| Smith, *The Contract Net Protocol* | 1980 / IEEE Trans. Computers | 公告、bid、award 的任务协商 | Task Market 的经典协议基线 | A | 相比贪心分派降低总成本或在等成本下提高命中率 |
| Hewitt et al., *A Universal Modular ACTOR Formalism* | 1973 / IJCAI | actor：消息传递与封装 | Agent 执行隔离与 mailbox | A | 崩溃 Agent 不污染其他 actor 状态 |
| Agha, *Actors* | 1986 / MIT Press | actor 组合性与分布式执行 | supervisor、失败隔离和位置透明 | A | 故障恢复不依赖中心锁 |
| Miller, *Robust Composition* | 2006 / PhD thesis | capability 与访问控制/并发控制统一 | capability 组合、委托和最小权限 | A | 委托权限不扩权；对象交互不绕过能力 |
| Dorigo et al., *Ant System* | 1996 / IEEE SMC-B | 信息素正反馈 | 任务热度与探索策略 | C | 热任务吞吐提高且冷任务不饿死；需防锁死 |
| Sandholm, *Combinatorial Auctions* | 1999 / IJCAI | 组合竞价与胜者搜索 | 技能-成本任务打包 | C | 总成本低于贪心；需处理 NP 难与报价博弈 |
| Horlings et al., *Organizational Self-Design* | 2006 / AAMAS | 运行时组织自设计 | 动态角色与拓扑重组 | C | 任务-组织匹配后时延下降；重组成本可量化 |
| Krohn et al., *Flume* | 2007 / SOSP | DIFC 标签与进程监控 | 工具/消息出站标签 | B | 未授权流出测试为 0；标签扩散成本可测 |
| Moritz et al., *Ray* | 2018 / OSDI | task/actor 统一调度 | Agent 执行运行时参考 | B | 动态扩缩容不丢任务；状态外置 |
| Foerster et al., *COMA* | 2018 / AAAI | 反事实信用分配 | 多 Agent 贡献归因 | C | 归因更准；中央 critic 的信息泄漏受控 |
| Rashid et al., *QMIX* | 2018 / ICML | 单调价值分解 | 去中心化执行、集中训练 | C | 联合策略优于独立策略；非单调任务失效 |
| Vezhnevets et al., *FeUdal Networks* | 2017 / ICML | 管理者设定子目标 | 层级任务分解 | B | 长任务成功率提高；目标漂移可检测 |
| Guu et al., *REALM* | 2020 / ICML | 检索增强预训练 | 证据注入与检索微调 | B | 知识任务准确率提高；索引过期显式处理 |
| Khattab, Zaharia, *ColBERT* | 2020 / SIGIR | token 级晚交互 | 细粒度证据检索 | B | 小索引 Recall@k 提高；延迟/内存成本计入 |
| Zhang et al., *Delos* | 2021 / SOSP | 日志式复制状态机 | 事件溯源、审计与重放 | B | 同日志重放状态一致；日志膨胀有界 |
| Sartakov et al., *CAP-VM* | 2022 / OSDI | capability 隔离与共享 | Agent 最小权限工具面 | B | 越权访问被机制拒绝；撤销/委托显式建模 |
| Shinn et al., *Reflexion* | 2023 / NeurIPS | 语言化反思与情景记忆 | 失败复盘 | B | 重复错误率下降；错误教训不升级为权威证据 |
| Li et al., *CAMEL* | 2023 / NeurIPS | 双角色 inception prompting | 角色通信模板对照 | B | 比单轮提示完成率高；角色串谋与幻觉放大受控 |
| Chen et al., *AgentVerse* | 2024 / ICLR | 专家招募、分工与行动 | 动态团队组装 | B | 团队随任务自适应；协调成本单独记账 |
| Du et al., *Multi-Agent Debate* | 2024 / ICML | 提案-批判-收敛 | 独立评审与裁决 | B | 事实/推理错误下降；相关错误与延迟成本报告 |
| Gutierrez et al., *HippoRAG* | 2024 / NeurIPS | 知识图 + Personalized PageRank | 跨会话联想记忆 | B | 多跳召回提高；建图成本与实体漂移可测 |
| Cemri et al., *Why Do Multi-Agent LLM Systems Fail?* | 2025 / NeurIPS | MAST 失败分类 | 故障注入与评测基线 | B | 多数失败可复现分类；框架偏差显式报告 |
| *MACC* | 2026 / AAMAS | 黑板、激励与竞争 | 共享科研/任务工作区 | C | 方案多样性提高且可追溯；激励投机受控 |

## 3. 首选落地机制

1. **Actor + supervisor**：隔离执行、失败转移、背压和生命周期。
2. **Contract Net / 任务市场**：合同发布、bid、award、lease、重试；默认 bid 为确定性元数据，不强制模型报价。
3. **Event sourcing + 增量投影**：可重放、CQRS、避免全量刷新。
4. **Capability + 信息流标签**：默认拒绝、最小权限、委托/撤销、非干扰。
5. **内容寻址 Evidence DAG + provenance**：证据复用、去重、审计和验收绑定。
6. **预算感知模型路由 + 语义缓存 + 提示压缩**：降低每次成功任务成本。
7. **Session types / TLA+ 子集**：约束协议和状态机，作为研究轨道的可执行形式化。
8. **CRDT / Raft / PBFT**：仅在多主机阶段引入，不进入 MVP。

## 4. 研究轨道

- **Track A（工程）**：CCE 运行时、任务市场、策略、证据、Sidebar。
- **Track B（实证）**：等质量成本、控制面性能、消融和真实模型基准。
- **Track C（形式化）**：类型化效果系统、session types、非干扰和拒绝原子性证明。
- **Track D（集体智能）**：stigmergy、组织自设计、MARL 和协议演化；不承诺首期收益。

## 5. 引用链接

- [Honda 1993](https://doi.org/10.1007/3-540-57208-2_35)
- [Volpano et al. 1996](https://doi.org/10.3233/JCS-1996-42-304)
- [Macaroons 2014](https://www.ndss-symposium.org/ndss2014/ndss-2014-programme/macaroons-cookies-contextual-caveats-decentralized-authorization-cloud/)
- [Incremental materialized views 1986](https://dl.acm.org/doi/10.1145/16856.16861)
- [Differential dataflow 2013](https://www.mendeley.com/catalogue/8177fba3-a5e5-3471-bde9-0cba537af409/)
- [PBFT 1999](https://www.usenix.org/legacy/events/osdi99/full_papers/castro/castro_html/)
- [Raft 2014](https://www.usenix.org/conference/atc14/technical-sessions/presentation/ongaro)
- [CRDT 2011](https://hal.sorbonne-universite.fr/INRIA/hal-00932836v1)
- [RAG 2020](https://neurips.cc/virtual/2020/protected/poster_6b493230205f780e1bc26945df7481e5.html)
- [Generative Agents 2023](https://doi.org/10.1145/3586183.3606763)
- [Voyager 2023](https://arxiv.org/abs/2305.16291)
- [MetaGPT 2024](https://arxiv.org/abs/2308.00352)
- [ChatDev 2024](https://aclanthology.org/2024.acl-long.810/)
- [LLMLingua 2023](https://aclanthology.org/2023.emnlp-main.825/)
- [RouteLLM 2024](https://arxiv.org/abs/2406.18665)
- [FrugalGPT 2023](https://arxiv.org/abs/2305.05176)
- [Denning 1976](https://doi.org/10.1145/360051.360056)
- [Sabelfeld–Myers 2003](https://doi.org/10.1109/JSAC.2002.806121)
- [Myers–Liskov 2000](https://doi.org/10.1145/363516.363526)
- [Herlihy–Wing 1990](https://doi.org/10.1145/78969.78972)
- [Contract Net 1980](https://doi.org/10.1109/TC.1980.1675516)
- [Hewitt et al. 1973](https://ijcai.org/proceedings/1973/31)
- [Agha 1986](https://doi.org/10.7551/mitpress/1086.001.0001)
- [Ant System 1996](https://doi.org/10.1109/3477.484436)
- [Combinatorial Auctions 1999](https://ijcai.org/proceedings/1999/78)
- [Flume 2007](https://doi.org/10.1145/1294261.1294293)
- [Ray 2018](https://www.usenix.org/conference/osdi18/presentation/moritz)
- [COMA 2018](https://aaai.org/papers/11794-counterfactual-multi-agent-policy-gradients/)
- [QMIX 2018](https://proceedings.mlr.press/v80/rashid18a.html)
- [FeUdal 2017](https://proceedings.mlr.press/v70/vezhnevets17a.html)
- [REALM 2020](https://proceedings.mlr.press/v119/guu20a.html)
- [ColBERT 2020](https://doi.org/10.1145/3397271.3401075)
- [Delos 2021](https://dl.acm.org/doi/10.1145/3477132.3483544)
- [CAP-VM 2022](https://www.usenix.org/conference/osdi22/presentation/sartakov)
- [Reflexion 2023](https://proceedings.neurips.cc/paper_files/paper/2023/hash/1b44b878bb782e6954cd888628510e90-Abstract.html)
- [CAMEL 2023](https://mlanthology.org/neurips/2023/li2023neurips-camel/)
- [AgentVerse 2024](https://openreview.net/forum?id=EHg5GDnyq1)
- [Multi-Agent Debate 2024](https://proceedings.mlr.press/v235/du24e.html)
- [HippoRAG 2024](https://mlanthology.org/neurips/2024/gutierrez2024neurips-hipporag/)
- [MAST 2025](https://neurips.cc/virtual/2025/loc/san-diego/poster/121528)
- [MACC 2026](https://arxiv.org/abs/2603.03780)
