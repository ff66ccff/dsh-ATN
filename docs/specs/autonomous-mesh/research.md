Status: draft (2026-12-25)

# 自治协作到底能为原生 Team 增加什么

用户在调查一项跨包变更。甲发现一条旧版接口假设已失效，乙正据此推导迁移范围。最有价值的动作可能是甲立即把**可重查的原始位置**送到乙手里。乙可以自己确认、反驳或忽略。让所有人先领任务并汇报，会拉长这条路径。

DeepSeek Harness 已能让同树成员直联，也已有带版本的任务板。仅仅画出一张网，无法证明插件有价值。值得检验的增量有两项。其一，能否把“指向材料”和“取得材料”拆开，让模型花更少上下文核实反例。其二，能否让用户在不展开聊天记录的情况下，看清这条路径走到哪一步。若原生 Team 在相同边界下已经同样有效，应缩小插件。

本文的网页、仓库和 npm 元数据统一于 **2026-12-25 UTC** 访问。文档描述、源码行为、局部运行结果和待检验推论分开记录。未运行厂商产品对比、真实模型任务或 Web Profile。下面的链接按所述内容就近列出，滚动网页的结论限于访问时。

## 一、先问模型在哪一步需要另一个模型

| 一手资料与已核实机制 | 在什么情况下有用 | 代价、可能失败及本项目选择（推论） |
|---|---|---|
| Anthropic [Claude Code subagents](https://code.claude.com/docs/en/sub-agents) 在单独上下文工作，工具和权限可限制，向调用者返回摘要。[团队对照](https://code.claude.com/docs/en/agent-teams) 也允许具名子代理互发消息 | 隔离长日志检索，控制主会话输入量 | 摘要会抹去原始行、版本和少数证据。可按需打开原物，测收到摘要后还要读多少字节 |
| [Claude Code agent teams](https://code.claude.com/docs/en/agent-teams) 有固定 lead、独立会话、横向消息和供具备 Task 工具者使用的共享列表。实验功能，不能嵌套团队。恢复后进程内队员保持停止，任务状态可能落后 | 多个互相影响的问题可以边做边质疑，也便于人直接介入 | 记录仍在不代表成员在工作。把在线、收件、读过材料和完成分开，测试恢复后的假活跃 |
| Google [Antigravity 模式对照](https://antigravity.google/docs/learn/how-agents-work/) 分出独立子会话、共享板上的 Swarm 与 verifier、按里程碑推进的 Teamwork。其 [Projects](https://antigravity.google/docs/projects/) 支持共享目录或新 worktree。[Manager 与 Artifacts](https://developers.googleblog.com/build-with-google-antigravity-our-new-agentic-development-platform/) 支持异步观察与看产物 | 用户能检查产物，开发者可为并行修改隔离 Git 检出 | 非 Git 文件夹仍可能共享。隔离检出也保护不了外部服务。复核人由模型按需邀请。内部调度算法与交付事务未核实 |
| DeepSeek [Agent Team](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/team/agent-team/README.md) 在现有子代理树上加可选任务板，提供带版本的变更。通信交给 subagent runtime | 同一会话树内可同时进行临时问答和需交接的长任务 | 同一检出中的两次写仍可能冲突。只把明确要求留存的工作写上板。原生能力也是必测对照 |
| OpenAI [Agents SDK JS](https://openai.github.io/openai-agents-js/guides/multi-agent/) 的 `asTool()` 让调用者保留会话，handoff 切换活动代理。[Python guardrails](https://openai.github.io/openai-agents-python/guardrails/) 列出工具检查未覆盖的内建及托管工具 | 可以分清“帮我查一下”和“接下来你答复用户” | 误把改派当作会话授权会越权。保留根会话答复，单独测试非工具输出。不同语言的 guardrail 实现未做等价假定 |
| OpenAI [Swarm 源仓库](https://github.com/openai/swarm) 用 Agent 与 handoff 表达路由，调用间不保存状态，定位为教学项目 | 两个概念已能表达多跳专家接力 | 来回转交可能丢掉停止条件。借鉴小接口，不引入另一套运行时或会话状态 |
| Microsoft [AutoGen SelectorGroupChat](https://microsoft.github.io/autogen/stable/user-guide/agentchat-user-guide/selector-group-chat.html) 用描述与历史选下位发言人，能设置终止条件。[Magentic-One](https://microsoft.github.io/autogen/stable/user-guide/agentchat-user-guide/magentic-one.html) 用任务账本规划、进度账本跟踪，停滞时重规划 | 固定人员的长期任务能集中观察卡点 | 每轮选人增加串行请求，错误的进展判断会反复波及全队。只记录可观察的变化，是否另找人由当前模型决定 |
| LangGraph [Graph API](https://docs.langchain.com/oss/python/langgraph/graph-api) 的 `Send` 支持运行时扇出和独立输入，`Command` 合并状态更新与路由。[持久化](https://docs.langchain.com/oss/python/langgraph/persistence) 区分线程检查点和跨线程存储 | 可变规模的批处理适合显式合并，回放有边界 | 追加式合并能留下相互矛盾的两版答案。记录明确版本，不按最后到达决定真伪。内存检查点在重启后丢失 |
| CrewAI [Processes](https://docs.crewai.com/v1.15.54/en/concepts/processes) 有按清单执行、由 manager 按能力委派并验证两种过程，顺序过程可指定依赖输出 | 对重复性任务便于复用分工和上下文 | 阶段间数据稳定时值得比较。中途改变目标时，原清单及管理者可能成为瓶颈。保留为受控基线 |
| [A2A 规范 第 3.3、4.1 节](https://a2a-protocol.org/latest/specification/) 分开 Task、消息与 Artifact。查询可幂等，发送方不能假定服务按 messageId 去重 | 跨服务异步交付可留任务号、查产物 | 断线后重发可能重复执行。远程成功不自动成为本地凭证。暂缓跨域委派 |
| [MCP 架构](https://modelcontextprotocol.io/specification/2025-11-25/architecture) 由宿主隔离连接，协商工具与资源能力。[授权章节](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization) 要求令牌面向正确的资源服务 | 可以用现有服务接入受限数据源 | 工具描述无法证明有权读写。禁止把用户令牌随同伴消息或工具结果转交。此处只讨论所链版本 |

### 有哪些证据支持保留单人路径

[Google Research 的受控研究](https://research.google/blog/towards-a-science-of-scaling-agent-systems-when-and-why-agent-systems-work/) 比较 180 种配置，在其测试范围内，任务能否拆开会改变协作收益的方向。不能把其中任何阈值套到本仓库。[MAST 论文 v3](https://arxiv.org/abs/2503.13657) 将失败归为系统设计、成员错位与任务验证三类。[MAS-FIRE](https://arxiv.org/abs/2602.19843) 通过改变提示、输出和路由测试恢复，较强底模没有在所有情形中提高鲁棒性。后两项按作者摘要取结论，未复现实验。

由此选三对反例。相同文件量，分别给可分解的问题和必须逐步读取的问题。相同答案，分别给一个来源的三个副本和三个独立来源。相同中断，分别发生在收件前和收件后。第一对测分工，第二对测能否识别伪共识，第三对测传输。若只报最终正确率，最后一对中的重复投递很容易被掩盖。

## 二、实际拉到的上游能承诺什么

### 版本与一次可复查的反直觉结果

| 对象 | 锁定依据 | 本次观察 |
|---|---|---|
| DSH master | [CLI 清单](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/apps/cli/package.json) · [npm](https://registry.npmjs.org/@deepseek-ai%2Fdsh/0.4.0-alpha.1) | `e018ed8b99eca2bef24dcd5299146e4e9ab002c4`，CLI 与 Team 为 `0.4.0-alpha.1`，CLI 要求 Node `^24.22.3 \|\| >=26.13.1` |
| Better Sidebar main | [清单](https://github.com/omdsh-dev/DSH-better-sidebar/blob/3116c5f34f2a6d439efc7deca474c8474c7b0f9a/package.json) · [npm](https://registry.npmjs.org/dsh-better-sidebar/0.36.0) | `3116c5f34f2a6d439efc7deca474c8474c7b0f9a`，`0.36.0`，`engines.dsh` 为 `>=0.3.0-rc.1 <0.4.0`，多个 DSH peer 为 `^0.3.0-rc.1` |
| 本分支 | [package.json](../../../package.json) · [旧校验清单](../../../scripts/sidebar-compatibility.mjs) | 开发依赖仍在 DSH `0.2.3-alpha.4`、Sidebar `0.34.0-alpha.3`。仓库版本、Git HEAD、npm dist-tag 和安装好的 Profile 分别取证 |

直接导入 [app-boot 源函数](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/boot/app-boot/src/plugin-compatibility.ts#L51-L103)，本机 Node `24.19.0`、解析到的 semver `7.8.6`。`evaluatePluginCompatibility(sidebar)` 返回 `undefined`，以假定的正式版 `0.4.0` 代入则报告未满足 engines。因为宿主优先只看显式 engines 并开启 includePrerelease，alpha 低于正式上限。普通 semver 默认匹配 engines 为 false，单查 dsh-agent peer 即便含预发布仍为 false。**加载器这项检查放行，依赖安装及运行兼容性仍待证**。当前 PATH 的 Node 低于新 CLI 要求。未豁免、未改包、未启动 Profile。

### 沿一次真实调用顺序找边界

以下 `packages/` 路径以 [DSH 锁定树](https://github.com/deepseek-ai/deepseek-harness/tree/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages) 为根。路径后的名字可直接检索。

1. `bundle/base/cordis.patch.yml` 已挂 `dsh-subagent`、`dsh-agent-team`、`dsh-tool-agent-team` 和 spawn、fork 提供者。`bundle/web-app/presets/standard.patch.yml` 组合控制工具与两种启动工具。`preset/agent-preset-registry/src/index.ts` 的 `register` 负责 preset。新插件先核清共享服务与每个 Agent 的工具范围，防止重复挂载。
2. `subagent/tool-subagent-control/src/list-agents.ts` 从调用者找根，按根列后代。`subagent/subagent/src/types.ts` 中 `capacityOf` 返回值类型的 running 包括启动、驻留和停止中的孩子，查看无预留效果。`subagent/subagent/src/index.ts` 的 `resolveName` 对未命中的无斜线名称可回退成 SessionId。最终送达必须由实际同树身份裁决。
3. `subagent/subagent/src/index.ts` 的 `sendMessage` 返回收件箱消息 ID。运行者下一步接收，空闲者可开启一轮，冷成员可恢复。受理后取消无法收回。`tool-subagent-control/src/wait-agent.ts`（位于 `subagent/`）观察本人收件箱。任务变更本身不会唤醒它。`interrupt` 只发出中断，不等于整树已停。
4. `team/agent-team/src/task-board.ts` 与 `types.ts` 的更新需要 `expectedRevision`。`journal.ts` 在根上串行完成读改写，先 append 再 flush。`TEAM_TASK_PERSISTENCE_UNCONFIRMED` 代表可见但持久化未确认。`projection.ts` 的 `agentTeam` 提供 enabled、tasks 和可选 failure。状态损坏时旧视图可能还在，服务拒绝继续读写。就绪、持有人和写路径提示都不提供文件排他。
5. [Agent 循环](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/agent-loop/src/agent.ts#L465-L599) 先发 assistant 流，再记录 `assistant/message`，然后调用 `tools.execute`。[工具管线](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/tools/src/pipeline.ts#L310-L340) 的 guard 只能阻止后续执行。[子代理结算](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/subagent/subagent/src/continuation-messages.ts#L130-L174) 还会将关闭文本、诊断等送回父级。只包住 send_message 会漏过这两条路。
6. `llm/llm/src/index.ts` 有 `llm/stream` waterfall，循环请求冻结。`llm/llm/src/types.ts` 的 sessionId 可缺失。它是流出前检查的候选点，能否覆盖重试、回放、原始日志和结算旁路尚未核实。循环更早已有 `step/start`。严格原子性需要对照真实 Session 验证，禁止事后删日志来制造通过。

### Sidebar 能显示什么

[客户端入口](https://github.com/omdsh-dev/DSH-better-sidebar/blob/3116c5f34f2a6d439efc7deca474c8474c7b0f9a/src/client/index.tsx#L191) 提供 `betterSidebar`。[服务](https://github.com/omdsh-dev/DSH-better-sidebar/blob/3116c5f34f2a6d439efc7deca474c8474c7b0f9a/src/client/service.ts#L1455-L1467) 按 id 拒绝重复 tab，返回注销函数。[外接指南](https://github.com/omdsh-dev/DSH-better-sidebar/blob/3116c5f34f2a6d439efc7deca474c8474c7b0f9a/docs/external-plugin-guide.md) 与 [卡片接口](https://github.com/omdsh-dev/DSH-better-sidebar/blob/3116c5f34f2a6d439efc7deca474c8474c7b0f9a/src/client/agent-card-badges.tsx) 表明，Tasks 徽标只有 sessionId，适合非交互摘要。完整检查放进独立 tab。

实跑 [teamProjectionOf](https://github.com/omdsh-dev/DSH-better-sidebar/blob/3116c5f34f2a6d439efc7deca474c8474c7b0f9a/src/client/tasks/team-projection.ts) 和 [subagentCatalogs](https://github.com/omdsh-dev/DSH-better-sidebar/blob/3116c5f34f2a6d439efc7deca474c8474c7b0f9a/src/client/tasks/subagent-catalog.ts) 两个源函数，使用自造快照做六项断言。缺板和关板均返回 undefined，开板时传出 failure。目录 idle 无值给 loading，带值给 ready 且保留孩子 ID。以上没有涉及 React 渲染、Cordis 激活或联网。成员目录、任务板都不能证明某成员已查看一条反例。

## 三、模型应拥有的判断与宿主必须拥有的决定

| 分界问题 | 模型决定 | 宿主必须保证 | 最小反例 |
|---|---|---|---|
| 谁来做 | 独做、邀请、递归求助、婉拒、换人、何时结束 | 绑定活会话、根和当前授权，子权限取交集，全树共同受硬上限约束 | 两个成员同时争最后一个槽位 |
| 什么值得共享 | 选对象、表述、引用位置，提出替代解释或撤回 | 每个出口验证完整载荷、持有和可见性。接收引用不授予读取权，读原物时再核验 | 甲可见，乙被撤权，旧链接仍在 |
| 什么值得相信 | 称述假说、索要原物、设计反证、保留异议 | 区分传输回执、读取事实和结论。凭证只证明来源与权限。记录只含获准字段 | 三份复述只有同一来源 |
| 何时能重试 | 在已知事实下换路线或等待 | 去重、保留未知结果、阻拦越权与重复副作用，保证用户能停止新工作 | 对端已收到，本地回执遗失 |

项目原有 [14 通道契约](../../../conformance/index.mjs) 与 [声明提取接口](../../../src/information-boundary.ts) 是行为约束。未持有凭证的声称统一 `evidence-not-owned`，不得持久化、投递或扣步。自由讨论无需填写合同。自然语言中无法由宿主判真的推断，不展示为已核验材料。无法隔离的数据源先不开放。

### 强弱模型怎样分别验证

以独立校准题的单人表现预分层。每层再分别测选择同伴、反例修正、知道何时停止三项，记录具体模型版本和推理配置。强模型默认只给目标、可用操作和当前资源，允许选择任意通信路径。对于弱模型，若出现找错对象，试加当前可达对象的简短反馈。若反复转述同一来源，试显示重复来源提示。若卡在等待，试显示最后一次受理和剩余额度。逐项开关，强模型同样跑两组。没有增益就移除提示。两层共用同一组安全拒绝用例。

判断去留时先看能否阻止未授权流出，再比较同预算下原生 Team、强单人和新方案。若按需打开原物只增加调用，或定向消息让错误更快扩散，就应保留原生路径并缩减新增能力。
