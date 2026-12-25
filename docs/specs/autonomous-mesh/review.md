Status: draft (2026-12-25)

# 自治协作对抗审查

**保留 T1 红灯，禁止生产启用。** 锁定版 DSH 的默认循环在得知模型输出之前已经提交了步骤。即使能把所有输出拦在第一块内容之前，也不能据此签署整轮原子拒绝。五项操作是候选接口，尚无最小性或相对收益证据。

## 范围和证据等级

- 静态审查基线为 `feat/autonomous-mesh@2083283459260917cf79e3ee3a43b742eeb27539`。对照 [调研](research.md)、[产品设计](design.md)、[技术规格](spec.md)、[验收计划](tasks.md) 和两个红灯提交。以下行号对应锁定源码，规格修订后以节号和符号为准。
- DSH 路径相对 [deepseek-harness 的 packages/](https://github.com/deepseek-ai/deepseek-harness/tree/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages)，下文 `loop/` 指 `core/agent-loop/src/`，`child/` 指 `subagent/subagent/src/`。Sidebar 路径相对 [DSH-better-sidebar](https://github.com/omdsh-dev/DSH-better-sidebar/tree/3116c5f34f2a6d439efc7deca474c8474c7b0f9a)。
- **既有运行记录**。`git show -s --format=%B bb519b3 2083283` 记载 4 例中正例通过、3 个未读变体断言失败。组合负例记录了 9 个流块、11 帧、1 次派发，首个提交还记载事件序号 19–27。数字仅描述该夹具和相应提交。
- **本次未运行**测试、Profile、Lean 或模型基准。[admission.test.ts](../../../tests/integration/mesh/admission.test.ts) 在输入入队后、唤醒前拍整轮快照。[kernel.ts](../../../tests/integration/mesh/kernel.ts) 的 `boot` 挂载真实循环、JSONL、工具及 `fixtureReads` 投影，但收件人是内存数组，读取和模型为合成实现，未装默认 checkpoint policy、真实 Web 传输和遥测组合。不能把夹具投影等同授权后的 Sidebar 读接口。
- **并行工作的补充证据**。单独查阅 `8f4b152:docs/specs/autonomous-mesh/t1-admission.md` 的实验记录。精简夹具主动刷盘探针在提供者调用前读到 22 号事件。buffer 模式零派发，仍新增 7 条事件、1 步、2 帧。交换监听顺序后另一监听器读到 9 块，异常 cause 还能把合成载荷带进 JSONL。该报告与下面默认 checkpoint 的源码分析分开取证。此处和后文的并行提交可用 `git show <提交>:<路径>` 查看，未合并进审查基线。

## P0 · 状态、安全与可靠性

### T1 的实际先后顺序

| 边界 | 锁定源码 | 对拒绝的影响 |
|---|---|---|
| 开轮和认领 | `loop/agent.ts:291–316,329–354` 的 `turn`、`preStep`，`loop/inbox.ts:201–206,297–315` | `turn/start` 和非空认领的 `agent/inbox/spliced` 先于 `agent/pre-step`。可拒绝本步，但会留下轮次和队列变化。随后 `step/start` 与步计数生效 |
| 请求形成 | `loop/agent.ts:437–466,634–654,679–747`，`core/agent/src/runtime-types.ts:417–439` | 已弃用的 `agent/request` 仅调请求配置。系统和用户消息、需要更新的请求头及上下文在调用前入日志，请求由日志派生并冻结 |
| 真正落盘 | `bundle/base/cordis.patch.yml:154–155,459–461`，`session/session-checkpoint-policy/src/index.ts:29–37,63–82`，`session/session-persistence-jsonl/src/storage.ts:618–629` | 默认监听器在 pre-step、下游模型派发前、顶层工具体前刷新。模型拒绝时不能假定旧事件还在内存等待提交 |
| 流和失败 | `llm/llm/src/index.ts:66–79,1188–1197`，`loop/agent.ts:467–569`，`loop/assistant-stream.ts:49–97` | `llm/stream` 可包裹迭代。循环在取首块前已发 start，随后逐块发布。失败可能先记 `assistant/attempt` 再走 `agent/request-finish`，取消可能保留中断文本及推理，重试还能再派发 |
| 成功和工具 | `loop/agent.ts:570–601`，`core/tools/src/batch.ts:134–154,238–260`，`core/tools/src/pipeline.ts:305–346,466–493,504–539` | `assistant/message` 及流先提交，`tool/call` 再写参数，随后才到 pre-execute、确认和 guard。拒绝可产生错误结果。逐工具放行会让同批前一项先产生效果 |
| 收尾和回滚 | `loop/agent.ts:366–380,390–418`，`core/session-store/src/index.ts:388–425,481–500`，`core/session-store/src/preparation.ts:14–48` | 可能补写工具结果，finally 写 step/end 和 turn/end。批量 append 只校验本批，日志先于观察者提交，监听器异常被隔离。SessionPreparation 管未发布实例，不能撤回已发事件 |

**修订决定。** 插件先用有界缓冲验证不泄露。默认循环要满足 AC4，宿主须在认领和开轮发布前提供私有暂存，隔离请求前 checkpoint、帧、批量工具效果、结算和投影，整轮通过才发布，拒绝直接丢弃。`core/agent/src/index.ts:327–345` 的 `setFactory` 只允许一个工厂，默认循环在 `loop/index.ts:205–208` 注册。更换驱动需作为独立宿主组合验证。

反例是第一步已向 B 投递，第二步才出现未持有声明。若 B 已经据此行动，事后删日志或丢弃第二步不能恢复整轮。上游必须隔离先前效果，无法隔离的多步路径保持关闭。单次回答试验和整轮试验分开出结论。实际模型请求不可撤销，单列真实用量和费用，不能把拒绝变成无限免费重试。

### 出站、撤权与观察

| 风险与反例 | 证据 | 可实施的修订 |
|---|---|---|
| delta 含敏感前缀，闭块却干净。无 finish 也可被解释为正常结束 | `llm/llm/src/assembler.ts:62–93,108–119,163–188`，`api/session-controller/src/history/assistant-stream.ts:17–25,69–76` | 同时检查原始流、组装结果、参数、重放及中断路径。矛盾、缺结束、异常和超限均封闭，测试内外层监听顺序 |
| 错误链、自动结算、生命周期绕过发送工具 | `api/session-controller/src/index.ts:176–178`，`child/manager.ts:1298–1337`，`child/continuation-messages.ts:141–174`，`child/activation.ts:190–213` | 本地失败诊断已省略原始错误消息，仍有状态、结束文本及 `subagent/end` 输出。初次可用 `delivery:'caller'` 降低父级暴露，冷恢复 `manager.ts:1082,1463–1478` 又默认 parent。须覆盖所有结算出口，不能靠结束事件事后阻止 |
| 关闭反馈遥测后仍有日志和亲缘请求头 | `session/session-log-deepseek/src/index.ts:69–71,225–256,296–326`，`llm/llm-deepseek/src/adapter.ts:147–175,193–195`，`session/session-telemetry-otel/src/index.ts:405–426` | 合资格请求默认可附日志，2xx 后还可追加接受水位。`registerExclusion` 可排除日志字段及其回调，归属头单验。反馈 OTel 独立捕获前缀。隔离 Profile 验最终 HTTP、反馈、重启及卸载后旧历史 |
| 发送排队或冷恢复期间撤权，先写 pending 已留下痕迹 | `child/types.ts:92–96`，`child/manager.ts:589–604,1364–1397,1520–1536`，`team/agent-team/src/task-board.ts:192–230` | 公共发送只传 signal，内部 authorize 检查原生准入。原生板异步查人后检查 signal 和活根。要求在真实提交处同步核对双方、run、授权代次、受众和额度。无联合保证时关闭路径 |
| 同目录两工作区、旧成员名复用、根离线 | `workspace/workspace/src/index.ts:670–692`，`api/session-controller/src/commands.ts:148–168`，`child/child-agent.ts:105–121`，`session/session-environment/src/index.ts:166–175`，`child/manager.ts:531–543,618–640` | 根创建后才可能挂接工作区。用 `resolveBySession` 查活根，逐边验证创建目录和可信 run 绑定。子级继承 cwd 或环境不足以证明归属。根离线、子级冲突或无法绑定均拒绝，禁止把孤儿提升为根 |
| 只给本机 owner 的视图被其他 owner 连接访问 | `typert/protocol/src/principal.ts:14–17`，`host/authentication-token/src/index.ts:117–121`，`client/remote-connection/src/remote-sessions.ts:136–140` | `principalOf` 的空值有两种来源，显式 owner 也能来自 API 或远程登录。另验可信本机连接绑定和登录代次，无法证明时关闭端点 |
| 关板后页面隐藏，原生投影仍含任务正文 | `team/agent-team/src/projection.ts:175–198`、`team/agent-team/src/task-view.ts:49–50`，`api/session-controller/src/index.ts:441–475`，Sidebar `src/client/tasks/team-projection.ts:72–82` | 原生控制流按 Session 过滤，关板未清除任务数组。板内容限全部原生读者可见。逐项测历史、follow、control、投影、缓存、重连和撤权后的迟到响应 |

## P1 · 需求、架构与可证伪性

- **原语数量**。固定成员只需直联，单人调查只需材料访问，临时调查无需共享事项。试验三项（查询含分域读取、邀请、发送）、四项（另拆读取）、五项（另加原生板）。合并工具名不减少权限种类。`team/tool-agent-team/src/index.ts:28–34,119–135` 自带任务顺序和根等待指引，`team/agent-team/src/task-board.ts:143–205` 限制状态和改派。检查实际提示，板不决定协作是否成立。
- **等待和深度**。等待两份结果时可选有时限的本人收件箱等待，参照 `subagent/tool-subagent-control/src/wait-agent.ts:26–67,91–116`。没有结果可自然结束。`child/index.ts:171–175,221–226,249–262` 默认工具深度 1，`child/child-agent.ts:55–63` 仅在传限时执行。按 `subagent/tool-subagent/src/index.ts:336–352` 解析并显式传入，T2 各可委派组预设相同深度 ≥2。
- **停止与计费**。`api/session-controller/src/commands.ts:582–595` 取消时保留收件箱。`child/index.ts:408–420` 的 `drainDescendants` 封锁指定活根直至注销，收尾仍可能 inject。`child/manager.ts:892–901` 对执行激活预留槽位，不能代替请求预算。`session/session-title-llm/src/index.ts:238–258` 在流前记录标题请求，`llm/llm-retry/src/index.ts:243–248` 参与重试。关闭非必需辅助调用，其余按实际派发全树计费。
- **恢复与片段**。`core/tools/src/batch.ts:57–63` 的 callId 来自模型块，`llm/llm/src/assembler.ts:113–117` 甚至可回退为 `call-<index>`。以宿主稳定请求身份和批内序号去重，未知不重发。同版本只读首段不能引用末段。目录地址、可转发片段定位符和宿主持有记录分离，授权须覆盖实际引用范围。
- **基准**。按各组首次读取触发反例会混合发现速度和修正能力。主试验统一外生注入，行为触发另报。按题配对，重复与组别一起抽样。若 3% 的独立题总会退化，30 题全部漏检的概率为 `0.97^30 ≈ 40.1%`，每题重复三次仍可能全部漏检。正式样本按联合功效冻结。提升、成本和串行非劣均看置信界，缺测或退化区间不能支持启用。

### 哪些 Lean 假设仍须用 T1–T5 验证

仅静态对照并行分支 `feat/mesh-theory@c851716` 的 `formal/Mesh/`。下表标明已看到的声明和仍待建立的对应关系，未在此工作树构建或复核证明。

| 模型声明 | 真实宿主必须另行验证的前提 |
|---|---|
| `Admission.lean` 的 `publication_frontier`、`early_witness`、`denied_iff_unchanged` | 定义哪些帧、日志、计数是模型中的可见轨迹。只要同一前缀还能接拒绝分支，就不能提前发布该前缀。须证明从认领到多步收尾的全部事件落在同一暂存边界，且实际声明提取器满足 guard 假设 |
| `Information.lean` 的 `least_authority`、`noninterference`、`refute_unfiltered_count` | 将实际片段、成员和路由映射到授权对象，补测并发撤权、错误差异、原生投影计数和缓存。固定授权下的观察结论不涵盖这些时序 |
| `Resources.lean` 的 `Step.start`、`root_safety`、`at_most_once`、`stop_barrier` | 模型把预留、键和效果合成一步。须给出 SQLite 与 DSH 受理之间的实际提交依据，检验重启、授权换代和未知用量。`stopped_can_stall` 与 `billed_not_rollback` 分别提醒停机不保证及时静止、已付消耗不能倒销 |

## P2 · 保持可撤回

[规格 §4](spec.md) 按宿主能力分工，[T1 与 T6](tasks.md) 分开验证安全与收益。先验证原生直联加受控片段和只读投影的增量。无法区分收益时缩减接口，保留原生对照。Lean 可检验抽象状态转移的拒绝不变性、撤权顺序和预算守恒。还需把每个假设映射到真实宿主事件并做故障注入，形式证明不能代替时序、传输、挂载或效果试验。
