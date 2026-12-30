Status: draft (2026-12-30)

# 谁该拿到下一个 token？多智能体网络研究综述

**研究截止 2026-12-29。** 首行是指定的草案日期。目标环境为 DeepSeek Harness（DSH）0.4.1-alpha.1 与 Better Sidebar 0.37.0。本文用「实证」标出论文作者报告的实验，用「理论」标出带前提的推导，用「产品」和「仓库」说明可核对的接口。右栏和末节均为设计建议。没有在本项目复现论文、调用付费模型或实测竞品。

**建议从一次可验收交付开始。** 先固定哪些用户结果值多少、什么证据才算完成，再决定是否需要推理、需要几次、交给谁。把确定性执行、查重和验证移到宿主。对于尚未解决的部分，比较完整方案的预期验收增量和新增 token。这个顺序允许最优方案恰好只调用一次模型，或者完全不调用。实现细节见 [Clean-Slate v3 Blueprint](heterogeneous-deepseek-design.md)。

## 1　先把不同实验的分母分开

设 $Y$ 为经独立验收且未被回退的加权交付量，$T$ 为所有模型尝试的原始输入与输出 token 总和。主指标用同一任务集的 $\sum Y/\sum T$。同时报告通过率、总美元、延迟和风险。下面三个观察直接影响架构。

1. **提高通过率可能降低 $Y/T$。** 固定每件权重、样本数和验收标准，方案 B 必须满足 $p_B T_A > p_A T_B$ 才能胜出。若 A 已有 80% 通过率且 B 用量翻倍，即使 B 全过也无法在该单一指标上胜出。更高的质量下限或截止时间仍可能要求用 B。
2. **并行改变关键路径，隔离改变每次请求读到的内容。** 即使机器只能串行推理，按需重建短上下文也可能节约 token。应另设「相同分片、串行执行」对照，把两种效应分开。
3. **强模型、缓存与小模型分别改变成功率、计价和用量分布。** 低单价模型如果要重读更多材料、重试更多次，可能输出更贵或耗用更多 token。异构策略需要在相同的验收条件下和最佳单模型策略配对比较。

## 2　规模与拓扑的证据

| 一手来源 | 研究范围与发现 | 对本项目可检验的推论 |
| --- | --- | --- |
| GPTSwarm，Language Agents as Optimizable Graphs，ICML 2024 [arXiv 2402.16823](https://arxiv.org/abs/2402.16823) | 实证。用计算图表示模型和普通函数，分别搜索节点提示和信息流边 | 将确定性函数也列为候选，与多调用方案同台比较。图搜索本身的训练开销单列 |
| MacNet，Scaling Large Language Model-based Multi-Agent Collaboration，ICLR 2025 [arXiv 2406.07155](https://arxiv.org/abs/2406.07155) | 实证。DAG 上测试大规模协作，作者报告不规则结构占优、收益呈 logistic 形态 | 检验每次扩张带来的边际收益。该拟合没有给出跨任务最优出度或等 token 优势 |
| AgentNet，Decentralized Evolutionary Coordination，2025 [arXiv 2504.00587](https://arxiv.org/abs/2504.00587) | 实证。检索经验、局部专长与动态 DAG 共同参与去中心化路由 | 用分任务表现估计专长。把经验检索成本算进路由，权限和写入仍由可信宿主决定 |
| DyLAN，COLM 2024，预印本始于 2023 [arXiv 2310.02170](https://arxiv.org/abs/2310.02170) | 实证。先试运行估计成员贡献，再动态组队解决任务 | 用离线配对去除实验测边际贡献。在线试跑必须记账，自报重要性不能作验收证据 |
| AFlow，Automating Agentic Workflow Generation，2024 初稿、2025 修订 [arXiv 2410.10762](https://arxiv.org/abs/2410.10762) | 实证。以 Monte Carlo 树搜索、代码化工作流与执行反馈优化六组基准 | 离线比较少量受限方案，分离搜索集和留出集。把搜索成本按预计复用次数摊销 |
| MasRouter（MAS-Router），2025 [arXiv 2502.11133](https://arxiv.org/abs/2502.11133) | 实证。级联控制器同时决定协作模式、角色分配和模型路由，包含 MBPP、HumanEval 实验 | 一起比较拆分、模型、上下文与验收方式。论文的 overhead 不能直接填入 DSH token 账本 |

### 何时出现协调税

| 一手来源 | 原始比较 | 决策意义 |
| --- | --- | --- |
| More Agents Is All You Need，2024 [arXiv 2402.05120](https://arxiv.org/abs/2402.05120) | 实证。Agent Forest 的多次采样和投票随样本数增多可提高多项任务的准确率，增益随难度变化 | 可以对有统一判据的独立答案做采样对照。互相依赖的补丁无法靠多数票证明可合并 |
| Towards a Science of Scaling Agent Systems，2025，取 2026 年 v3 [arXiv 2512.08296v3](https://arxiv.org/abs/2512.08296v3) | 实证。260 个配置、六个基准、五种架构。可分解的 Finance Agent 与严格串行的 PlanCraft 方向相反。工具密集、强单体起点会压缩收益 | 在分层基准中单列依赖深度、共享接口和工具返回体积。跨基准拟合存在残差，不能把某一通过率拐点写死 |
| Phase Transition for Budgeted Multi-Agent Synergy，2026 [arXiv 2601.17311](https://arxiv.org/abs/2601.17311) | 理论与合成模拟。在有限窗口、通信损失、相关错误和多数聚合树下，弱信号可能放大或衰减 | 将证据遗漏和错误相关性一起测。其树模型假设不覆盖任意软件交付流程 |
| Budget-Aware Tool-Use Enables Effective Agent Scaling，2025 [arXiv 2511.17006](https://arxiv.org/abs/2511.17006) | 实证。针对搜索代理，显式工具预算与动态分配影响成本效果曲线 | 工具请求、外部费用和推理设独立上限。宿主先执行限额，模型只在需要选择行动时看到必要余量 |
| Multi-Agent Reasoning Improves Compute Efficiency，2026 [arXiv 2605.01566](https://arxiv.org/abs/2605.01566) | 实证。在 MMLU-Pro、BBH 上对齐计算量后，部分并行生成与聚合组合仍有收益 | 保留增加独立样本这一候选。计算量、美元和原始 token 需要各自的对照线 |

### 与仓库任务更接近的实验

**相同研究中的两个反例最有用。** [Scaling Inference-Time Compute with Teams of Coding Agents，2026，图 3–5 和 Commit0-Lite 附录](https://arxiv.org/html/2610.17471v1) 在 200 个 ProgramBench 任务上发现，黑盒行为需要探索，委派规划即可用约一半成本达到全阶段委派的奖励。低成本规划者比低成本实现者更有吸引力。换到自带目录骨架和测试的 16 个 Commit0-Lite 库，十种设置中八种由实现阶段的单阶段委派表现最好。成本按该论文的模型价格计算。两者都没有验证 Flash 与 Pro 的具体组合。

**文件互斥只解决了一部分失败。** [ParallACT，2026，表 1 与 §4.2](https://arxiv.org/html/2611.00314v1) 研究无中央调度、分别接收需求的编码代理。在 Claude Code 与 Opus 4.8 的矛盾任务上，合看两份需求的单体 oracle 联合通过率为 62%，彼此不知情的并行组为 16%，一次顺序交接为 54%。互补任务中还出现合并成功但接口不一致的失败。oracle 拥有额外信息，不能把差值全部归因于并发。设计上要冻结接口版本，合并后重验联合条件。

**消息值得单独计量。** [When Agents Coordinate，2026](https://arxiv.org/abs/2608.16801) 用 1,902 次运行研究消息、文件读写和任务结构。共享文件在重消息场景减少输出，在已经靠文件协调的任务上会增加开销。[PACT，2026](https://arxiv.org/abs/2606.05304) 比较消息策略，报告使用结构化行动状态后 OpenHands 每解决一题的 token 降低约 10%，SWE-agent 在解决率持平时输入约减半。后者只涉及输入。两项研究都支持比较「直接给短片段」「版本引用后按需取」「完全省略」三种路径，尚未证明引用恒优。

## 3　混合模型、级联与验证

| 一手来源 | 已知结果与边界 | 可落地的实验 |
| --- | --- | --- |
| FrugalGPT，2023 奠基工作 [arXiv 2305.05176](https://arxiv.org/abs/2305.05176) | 学习模型组合与级联，优化当时 API 的成本和准确率 | 估计廉价尝试失败后的条件修复率，包含失败前已经花掉的用量 |
| Hybrid LLM（HybridLLM），ICLR 2024 [arXiv 2404.14618](https://arxiv.org/abs/2404.14618) | 按预测难度与目标质量，在请求前选择大、小模型 | 对复杂共享接口允许跳过 Flash，直接用 Pro。对比先试后升 |
| RouteLLM，2024 初稿 [arXiv 2406.18665](https://arxiv.org/abs/2406.18665) | 用偏好与增强数据训练强弱模型路由器，并研究跨模型对迁移 | 用本域隐藏验收结果重新校准。偏好胜率不能直接代替补丁成功率 |
| Faster Cascades via Speculative Decoding，2024 [arXiv 2405.19261](https://arxiv.org/abs/2405.19261) | Speculative Cascading 在解码层把推测执行和推迟决策结合，实验使用 Gemma 与 T5 | DSH 托管调用只按整个候选或失败证据切换。并发支付两次 API 费用无法继承解码层的保证 |
| When To Solve, When To Verify，2025 [arXiv 2504.01005](https://arxiv.org/abs/2504.01005) | 数学推理实验中，生成式验证在不少预算下输给把算力用于生成与自一致性 | 独立确定性验收常驻，模型审阅另做增量实验。比较强生成加廉价检查、廉价生成加强验证、直接强解 |
| Correlated Errors in Large Language Models，ICML 2025 [arXiv 2506.07962](https://arxiv.org/abs/2506.07962) | 覆盖超过 350 个模型。跨供应商和架构仍可出现高度相关的错误，影响模型裁判 | 在相同候选上盲测同族、异族漏检和误拒。只有条件漏检率、代价与修复收益支持时才分流 |

**建议检验的异构分工。** 黑盒探索让 Flash 各自解释不同的可观察行为，Pro 在确有歧义时整合。骨架清晰、接口已冻结、回归廉价的工作允许 Flash 独立起草修改和测试。跨接口串行修复可直接选 Pro。异族评审仅接收获准披露的最小材料和独立判据，不能看到作者自评，不能写工作区、签发准入或决定合并。任何角色都可因无增量收益而消失。

## 4　缓存究竟节省了什么

- **模型内部。** [DeepSeek-V2，2024](https://arxiv.org/abs/2405.04434) 的 Multi-head Latent Attention（MLA）把 KV 表示压到潜向量中，减少推理时的存储。该架构结果无法推算当前 API 的价格、命中率或不同模型间能否复用 KV。
- **服务端。** [CoRE 与 APP，2026 年 12 月](https://arxiv.org/abs/2612.16206) 在 vLLM 与 Mooncake 的四个编码负载上研究驻留和逐出，度量首 token 延迟。DSH 客户端不能替托管服务选择逐出算法。能控制的部分是输入顺序、大小、发起时机和模型选择。
- **产品规则。** [DeepSeek Context Caching](https://api-docs.deepseek.com/guides/kv_cache/) 默认启用磁盘缓存。命中需要完整匹配已持久化的前缀单元。请求边界、公共前缀检测及长输入输出的间隔切分均可能生成单元。并发冷启动不能假定第一个请求已写好缓存。输出仍须生成。记录真实命中，拒绝用字符串共同长度冒充命中。
- **计费。** [DeepSeek Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/) 在研究截止时列出的公开标价如下。单位为美元每百万 token，列内顺序是命中输入、未命中输入、输出。部署时保存有效价表版本、结算时段与实际路由。代理商、合同或其他端点须另取价格。

| API 模型名 | 非高峰 | 高峰 | 命中输入 / 未命中输入 |
| --- | --- | --- | --- |
| `deepseek-flash` | 0.003 / 0.15 / 0.60 | 0.006 / 0.30 / 1.20 | $\alpha=1/50$ |
| `deepseek-v4-pro` | 0.022 / 0.66 / 1.98 | 0.044 / 1.32 / 3.96 | $\alpha=1/30$ |

「便宜 10–50 倍」只能作敏感性范围。以 Flash 为例，假定输入命中率为 80%，输入费用比例是 $0.2+0.8/50=0.216$。若还有相当于输入四分之一的输出，按表中输出单价计算，整次费用比例变为 $(0.216+1)/(1+1)=0.608$。原始 token 数保持不变。这是算例，未预测真实命中率。

**对 DSH 的具体影响。** 尽量把授权范围相同的稳定规则、排序后的工具声明、公共接口放在前面，将变动的任务、版本引用与诊断放到后面。先比较缩短输入的收益，再考虑缓存。不要为制造命中补齐无用文本、扩大授权、增加预热请求或延迟关键任务。模型切换、工具变化、路由代次变化均重新估计。DSH 的 DeepSeek 适配器使用 Messages 表示，Flash 的增量系统消息和工具更新能力与其他路由可能不同。按最终请求表示分组，禁止把不同模型的命中合并预测。

## 5　生产系统能证明什么

| 产品或工程来源 | 文档所述行为 | v3 舍弃的假设与替代方式 |
| --- | --- | --- |
| Claude Code [Ultracode / Ultra Code 与动态工作流](https://code.claude.com/docs/en/workflows) | 开启后自动为实质性任务考虑工作流。可以连续运行探索、修改、验证流程，子任务可能重用相同前缀。官方提示有额外用量 | 去掉会话级「持续自动编排」及模型生成脚本控制预算的做法。每次只准入收益足够的有界动作，宿主持有并发与支出上限 |
| Claude Code [Agent Teams](https://code.claude.com/docs/en/agent-teams) | 各成员有独立上下文、共享任务列表和直接通信。官方提示协调开销、同文件和强依赖工作的局限 | 去掉常驻组长、成员互邀、自领和常态辩论。让版本依赖和验证事件决定下一次调用 |
| Google [Antigravity Swarm](https://antigravity.google/docs/swarm/) | 命名成员、协调者、共享板和验证者，可按成员选模型，等待者无 token 消耗 | 去掉面向模型的共享动态、提及唤醒和固定验证席位。事件只推进有权访问的依赖，等待期间没有推理请求 |
| Anthropic [Research 系统工程报告](https://www.anthropic.com/research/multi-agent-research-system) | 作者报告其多代理研究系统用量约为普通聊天的 15 倍。场景是广度搜索，对照为聊天 | 不能作为 Claude Code、Swarm 或 DSH 的倍数。实验必须给出任务、质量、价格和完整分母 |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 与下表锁定版本 | Cordis 插件组合。锁定版 `BENCHMARK.md` 给出运行入口与隔离建议 | 去掉用默认预设、Team 数量或能启动 Profile 推断效率的做法，保留可复现的版本和隔离基准 |

未找到把上述产品放在同一批任务、相同工具权限、相同缓存条件及同一 token 口径下的官方对测。ParallACT 测到的 Claude Code 组合也不能直接归为 Ultracode 或 Agent Teams 专项成绩。产品功能与独立实证分开报告。

## 6　宿主与仓库核对清单

**来源定位。** 项目基线 `eef8ebb`。只读核对 `upstream/worker-b-contract.md` 的两个版本段落、Harness `c66d095128` 与 Sidebar `ede7f7dc`。下表 DSH 路径相对该检出的 `packages/`，Sidebar 路径相对其包根。上游目录不随本分支提交。契约内的旧 consumer 版本段落有时间边界，当前项目依赖以锁文件和[兼容报告](upstream-compat-report.md)为准。

| 源码或包文档定位 | 仓库事实 | 对效率和边界的影响 |
| --- | --- | --- |
| `core/tool-registry-ptc/README.md`，`core/tools/src/{batch,pipeline}.ts` | Web 默认 ptc。`run_code` 后面有生成的 SDK、子调用和并发限制。`tool/call` 可先于 pre-tool 写入 | 一个入口也有上下文开销。可把批量提取降为宿主函数。禁止从工具数推断字节、token 或整轮原子性 |
| `team/agent-team/src/{index,task-board,journal}.ts` | AgentTeam 的 TeamService 在根会话上按修订更新任务，写范围重叠只告警，完成缺少独立证据门。flush 未确认时可能已可见 | 可作原生对照。任务完成、消息到达、写入合法、验收通过是四个不同事实 |
| `subagent/subagent/README.md`，`src/manager.ts`（同包），`subagent/subagent-spawn-in-process/README.md` | SubagentRuntime 的 spawn 从空对话开始，默认继承工作目录与模型设置。fork 继承历史且不能覆盖预设。`delivery` 选 caller 只抑制默认父通知 | 分别测空启动和 fork 的实际输入。空对话不会提供文件隔离，也不能单凭 caller 排除显式发送 |
| `core/session-store/README.md`，`session/session-persistence-jsonl/README.md` | SessionStore 从追加事件重建历史。持久化由后端承担，JSONL 后端默认用压缩帧，可以配置原始行 | 磁盘重放、上下文组装和 API 计费分开。仅当每步再发不断增长的历史才会出现二次项 |
| `llm/llm/src/types.ts` 187–205，`llm/llm-deepseek/src/translate.ts` 38、177，`llm/token-meter/README.md` | DSH `inputTokens` 是未缓存部分，`cacheReadTokens`、`cacheWriteTokens` 另列。适配器处理 Messages 的缓存字段。token-meter 区分重试与流式更新 | 对官方另一种响应中的 `prompt_cache_hit_tokens` 和 `prompt_cache_miss_tokens` 仅在对应协议层转换一次。`totalTokens` 用于核对。可选 meter 的估计值不充当账单 |
| Sidebar `src/client/service.ts`、`src/client/tasks/team-projection.ts`、`src/host/routes/team-routes.ts` | 0.37.0 提供同步注册和释放，`available` 只管菜单。Team 读来自投影，写需原生权限和修订 | 以 `scope.sessionId` 绑定视图。独立 Remote 传控制和增量，文件监听与打开文件套接字不承载业务状态 |

**现有实验的上限。** [架构地图](../../architecture/README.md)、[自治草案](../autonomous-mesh/design.md)、[三命令报告](../autonomous-mesh/command-core-report.md)说明旧方案的发现、消息和只读工作流。[内核规格](kernel-spec.md)记录协作工具投影 1,397 / 1,836 / 2,163 字节和 4,352 字节上限。旧 8 工具为 7,956 字节，关闭底座为 5,910 字节。这些数值是固定 UTF-8 成本。[原生预设报告](native-preset-report.md)记载定向内核 32/32、预设相关 21/21，全量服务端仍有 12 个失败，包括三项 T4。未证明整轮回滚、全树撤权、跨进程限额、完整冷恢复或真实侧栏联通。以上均为原报告结果，本次没有重跑。

## 7　应当先推翻哪些假设

| 假设 | 最小配对对照 | 何时放弃 |
| --- | --- | --- |
| 便宜模型适合所有实现 | 同一接口冻结状态下比较直接 Pro、Flash 后条件升级、Flash 探索交 Pro 实现 | 后两组未在质量下限内提高 $Y/T$，该层保留直接 Pro |
| 切短上下文就能省 | 同一模型和证据，比较单会话、短请求串行、短请求并行 | 重复初始化、遗漏回补和验收超过省下的重放时合并 |
| 引用总比原文好 | 按接收者数和实际读取比例分层，比较短原文、按需取、无消息 | 取回与回补增加总用量或降低通过率时改送最短充分片段 |
| 异族评审能减少共同错误 | 同一批含已知缺陷和正确样本的盲评，分开统计漏检、误拒和修复后验收 | 同等风险下净收益不足，或数据不能出域时禁用 |
| 并发写入能提高交付效率 | 共同接口、相邻文件、独立包分别比较单写者与隔离写入，统一跑联合验收 | 冲突返工抵消收益时先冻结契约或改为顺序交接 |

这五项是待测假设。具体分母、决策阈值、事件协议、实施顺序与回滚条件见[设计稿](heterogeneous-deepseek-design.md)。只有完整留出任务的结果可以支持部署结论。
