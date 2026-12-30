Status: draft (2026-12-25)

# 自治协作需要的最小 DSH 宿主能力

**生产 Mesh 保持关闭。** 优先让宿主在唤醒之前接管整轮，在最后一次异步准备之后同步裁决。先证明一次合法提交和一次无痕拒绝，再接入真实工具、同伴与读取端。以下 12 项是供上游拆分 PR 的契约草案，接口名仅表示语义。DSH 无需理解 `mesh_*`、材料语法或协作策略。

## 1. 适用范围与证据

针对[设计 AC1–AC8](design.md)、[规格 §4](spec.md)与[实施计划 T1–T5](tasks.md)的单宿主、同根、本地 spawn、只读调查。复用 DSH 的 Agent、Session、收件箱、原生 Team 和 Typert，允许单人完成调查。无新增运行依赖、模型指令或强制协作步骤。外部写入、跨宿主事务和任意不可信进程内插件的隔离不在范围内。受保护组合只加载经核对的代码和提供方，无法锁定的扩展须隔离或禁用。

| 级别 | ID | 缺失时的行为 |
|---|---|---|
| P0 安全阻断 | H01–H09 | 启用前按真实入口检查。核心保护缺一即拒绝启用。选件缺保护时须能在服务端彻底关掉对应路径，含原生入口、遗留数据与重启。仅隐藏 UI 不够 |
| P1 可靠性 | H10–H11 | 受理至多一次仍是硬约束。无稳定身份或持久证明时封闭恢复和重发，未知保持 `unknown`。需要可恢复协作的组合不能签收 |
| 可选增强 | H12 | 可省略增量通知。受限视图可只做获准首屏和手动刷新 |

**证据基线（UTC）**　本仓 `1b6cbd462e69cb9301216a9f68f5a90afc9cd45b`。2026-12-25 用 `git ls-remote` 核对 [DSH master](https://github.com/deepseek-ai/deepseek-harness/tree/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages) 为 `e018ed8b99`（`0.4.0-alpha.1`），[Sidebar main](https://github.com/omdsh-dev/DSH-better-sidebar/tree/3116c5f34f2a6d439efc7deca474c8474c7b0f9a) 为 `3116c5f34f`（npm `latest` 亦为 `0.36.0`）。源码链接固定到这两个提交，另列本地 POC。沿用[选型和版本核对](spec.md)的原生组件。额外的消息队列、数据库或 UI 库都无法单独控制 DSH 的第一次发布。未做新包安装兼容性或漏洞审计。

| 证据 | 看到了什么 | 能据此要求什么 |
|---|---|---|
| 本次复跑 [T1](../../../tests/integration/mesh/admission.test.ts#L70-L120)，1/4 通过 | 已读对照通过。分片加参数、仅文字、仅参数分别漏出 11、8、9 帧，普通流监听器分别见 9、6、7 块 | H01、H02。真实循环和 JSONL，合成模型与收件探针。不能外推真实 Web 或默认 checkpoint 组合 |
| [T1 隔离探针报告](t1-admission.md)与[静态审查](review.md) | 主动 flush 在提供者调用前已读到事件 22。缓冲后零工具派发，仍多 7 事件、1 步、2 帧。交换监听顺序又见 9 块，异常 cause 可进入 JSONL | 单独记录 T1a 原生时序、T1b 内容泄露、T1c 整轮原子性。本次未复跑这些临时探针 |
| 本次复跑 [T2 通信](../../../tests/integration/mesh/peers.test.ts#L42-L90)与[撤权](../../../tests/integration/mesh/recovery.test.ts#L20-L53)，10/13 通过 | 3 个原生对照、7 个适配器用例通过。B 未读拒发仍发起 2 次模型请求，冷恢复撤权仍入箱，读后撤权仍有 2 次请求携旧正文 | H01、H04、H05。第二步由工具错误引出，未证明提供者重试。冷恢复在同一进程，历史例为活动会话 |
| [T2 独立审查 §3–4](t2-review.md)更正[原报告](t2-report.md) | 第二次 start 的同步回调撤权发生在入箱前。合并授权信号可阻止该次入箱，仍有 start/end。流中间件可挡住提供者，自己已见正文 | 插件应先传播撤权、检查受众和完整载荷。以下以实际发布点划分宿主责任。不能把这三项失败全部归给宿主 |

“复现”限上述签入测试。“待加”是根据源码提出的失败用例。全部绿灯均为**未来验收条件**。[理论 §2–4](theory.md)的 `publication_frontier`、`noninterference`、`root_safety` 和 `at_most_once` 依赖私有暂存、完整观察面及原子转移，尚未证明 DSH 满足这些前提。

## 2. 一次裁决的含义

文中的函数名描述内部裁决点。插件侧只需注册策略、取得失效信号、接收现场结果并按权查询。提交、派发、计量和连接标记留在宿主内部。策略方只接收冻结的可信事实和完整候选，返回许可或固定拒绝码。插件负责核对声明、材料版本、UTF-8 区间覆盖和实际受众交集。[现有适配器](../../../src/mesh/runtime.ts#L55-L120)只在部分路径检查 `refs`，`open` 提前记入内存。修正这些问题无需等待宿主 PR。只有向本轮受控上下文成功交付的片段可供后续步骤使用，撤销、替换、错误结果不能授予凭证。指针、受理、查阅、采纳分别表示不同事实。

1. **开始**　从输入已入队且尚未唤醒的版本取私有副本。对受保护根，普通 `send/wake`、注入、恢复和子级也必须进入同一边界，或在产生任何效果前拒绝。不可静默回落到原生循环。
2. **准备**　先核准本次请求的上下文、路由、接收者和物理预算。请求发出后不可收回。响应、工具意图和同轮后续步骤留在私有副本，允许预先批准的纯读取和独立授权的必要推理。需继续推理时，暂存发送最多返回私有的 `staged`，不分配持久 ID，也不声称已投递。必须先得到外部回信才能完成的路径保持关闭。
3. **决定**　`review(frozenCandidate, signal)` 可异步预审。宿主把结果绑定到不可变候选、工具、路由、策略及授权版本。最终在同一个不可重入的临界区比对所有版本，一次提交全部效果，之后才通知。禁止在最终检查与生效之间 `await`、触发监听器或执行任意插件代码。失败直接丢弃，不靠删除、反向事件或补偿。
4. **返回**　现场受理只表示已越过生效点。提交前失败只给原调用现场固定码。提交后通知失败、落盘未确认均不得伪装成拒绝或触发重做。已入队的输入在拒绝后保持可用，禁止自动再次唤醒同一失败输入。

**共用拒绝断言 R**　未持有的可识别声明必须原子返回 `evidence-not-owned`。缺策略、策略抛错或缺必要宿主能力返回 `custody-unavailable`。建议目标不存在、无权和过期统一为 `unavailable`，不披露 ID 或内部原因。已持有但受众不足的对外码待定，T2 `denied` 曾改过期望。先冻结允许公开的判定和接收者，再补独立断言。现场码须有专用返回通道，禁止借 `agent/error` 或 `tool/result` 广播。

R 同时比对唤醒前与静止后、每项操作生效前后，并在中途并发读和重启读。队列、步数、消息、Session、历史、文件字节、序号、派生、板、凭证、回执、业务预算、投影和缓存均无本轮增量。除可信暂存与现场裁决外，状态通知、帧、原始块、日志、诊断、工具派发、投递、自动结算、重试和补偿的新增量均为零。单响应负例只允许已授权的 1 次原始模型请求，多步例预列必要次数，物理用量按 H06 单列。独立并发写和撤权本身须保留，用相同调度下没有本轮的对照排除误归因。

**共用观察断言 V**　固定同一观察者、公开输入、获准判定、随机源与调度，只翻转隐藏事实。比较实际序列化字节、头、长度、计数、空页、错误、重放裁决、重试、响应有无和虚拟时序。用隐藏位改变行数、重放有效性和延迟，确认探针能报差异。合法对照必须到达真实出口。相同错误码不能证明无泄露，真实墙钟与争用须另测。

## 3. P0 安全阻断

### H01 · 整轮只提交一次或丢弃

**证据与插件边界**　[`agent-loop/agent.ts:249–258`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/agent-loop/src/agent.ts#L249-L258) 先经 [`agent-loop/agent.ts:154–165`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/agent-loop/src/agent.ts#L154-L165) 改变并发布运行状态，[`agent-loop/agent.ts:329–354`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/agent-loop/src/agent.ts#L329-L354) 开轮，[`agent-loop/inbox.ts:201–206`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/agent-loop/src/inbox.ts#L201-L206) 在 `agent/pre-step` 前认领。[`session-store/index.ts:403–418`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/session-store/src/index.ts#L403-L418) 在回调前追加，[`session/session-checkpoint-policy/index.ts:63–82`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/session/session-checkpoint-policy/src/index.ts#L63-L82) 可在模型及工具前 flush，[`session/session-persistence-jsonl/storage.ts:618–630`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/session/session-persistence-jsonl/src/storage.ts#L618-L630) 监听入队与刷盘。插件收到事件后已无法阻止原生读者。

**最小接口与保证**　`beginTurnScope(liveAgent, queueVersion, baseSeq) → scope` 在首次可见状态改变前私有认领。保留对外状态和队列，内部用不可见的占用位防止重复唤醒。`scope.finish(candidate, signal) → committed | rejected(code)` 只能决定一次。未完成即 `discard()`，迟到的许可失效。私有范围含状态、开轮、队列与 claim 通知、步、上下文和请求头、checkpoint、流及 revision、attempt、错误链、工具整批、查阅、子级和父级结算、投影及观察通知。`flush` 仅触及先前已提交前缀。由 H04 同步提交全部状态，再按原顺序发布获准事件与帧。并发前缀或认领版本冲突则拒绝 `conflict`，保留新输入。观察者抛错不能反转已提交结果。

**兼容与取舍**　沿用 Session 的批量校验与事件格式，受保护根显式启用。先支持单 Session，不能隔离的跨 Session 效果先封闭。拒绝复制整棵运行树、持锁等待模型、每步单独提交或事后截断 JSONL。

- **红灯（复现）**　T1 三个未读变体及 T2 未读拒发。补测默认 checkpoint，在提供者入口直接读文件，另监听 `agent/status`、认领与并发历史。
- **绿灯要求**　未读满足 R，已读同一响应只新增 1 步和 1 次获准投递。两步例先暂存发给 B，后出现未持有声明，B 从未收到、唤醒或结算。授权对照只提交一次。提交前取消、超限、崩溃、迟到审批无发布，提交后崩溃按 H11 核对。

### H02 · 模型流、工具批次和诊断只有一个受控出口

**证据与插件边界**　[`llm/llm/index.ts:1188–1198`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/llm/llm/src/index.ts#L1188-L1198) 允许嵌套中间件，[`agent-loop/agent.ts:467–497`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/agent-loop/src/agent.ts#L467-L497) 取首块前已发 start，[`agent-loop/agent.ts:512–544`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/agent-loop/src/agent.ts#L512-L544) 可保留中断内容。[`tools/batch.ts:149–157`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/tools/src/batch.ts#L149-L157) 在 [`tools/pipeline.ts:313–339`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/tools/src/pipeline.ts#L313-L339) 的 guard 前启动记录。[`controller/index.ts:173–178`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/api/session-controller/src/index.ts#L173-L178) 展开错误链。仅调整插件注册顺序无法覆盖这些出口。

**最小接口与保证**　`collect(scope, preparedRoute, request, byteLimit) → sealedResponse | rejected(code)` 直达锁定适配器。在首个普通监听器之前有界收齐原始块，核对增量、闭块、唯一合法 finish、推理、重放、规范化文本及嵌套参数。`prepareBatch(scope, sealedResponse, toolSnapshot) → intents | rejected(code)` 在写 `assistant/message`、`tool/call`、审批或派发前审完整批，按接收端拼接规则跨字段、跨消息检查。只允许私有纯计算与可暂存意图。最终结果、元数据、错误及出站字节再验，任何改写使许可失效。截断、矛盾、取消、异常或超限封闭，返回固定 `invalid-response` 或 R 中的拒绝码，不带 cause。

**兼容与取舍**　受保护请求可绕开普通 waterfall，批准后只回放获准视图。保留原生工具 guard 作复核。锁定工具定义与注册代次，禁用未覆盖的嵌套调用、PTC 和动态替换。[`session/session-log-deepseek/index.ts:225–252`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/session/session-log-deepseek/src/index.ts#L225-L252) 的归属头独立于日志排除，[`llm/llm-deepseek/adapter.ts:162–175`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/llm/llm-deepseek/src/adapter.ts#L162-L175) 组装最终 HTTP，[`session/session-telemetry-otel/index.ts:405–425`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/session/session-telemetry-otel/src/index.ts#L405-L425) 可另取历史。首版关闭日志贡献、接受水位写入与反馈，单独隔离未授权请求头，无法锁定就禁用路由。拒绝依赖全局监听器优先级或让插件维护第二套推理循环。

- **红灯（复现及待加）**　T1 组合响应。调换监听顺序，加入合法前缀加非法尾项、先合法工具后非法工具、delta 与闭块冲突、无 finish、重放差异、异常 cause、取消与重试。
- **绿灯要求**　拒绝满足 R 和 V，同批首项也零执行。已持有样本按模型顺序恰好发布一次。隔离接收端先用获准标记证实探针有效，再查最终 HTTP 头与正文、日志水位、OTel、错误和卸载后旧历史，无未授权字节。

### H03 · 用工作区身份绑定整棵树

**证据与插件边界**　[`workspace/workspace/index.ts:670–692`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/workspace/workspace/src/index.ts#L670-L692) 明确允许同目录多个 workspace，[`controller/commands.ts:148–168`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/api/session-controller/src/commands.ts#L148-L168) 先创建后挂接，[`subagent/child-agent.ts:105–121`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/subagent/subagent/src/child-agent.ts#L105-L121) 继承 cwd 和父 ID。[`subagent/index.ts:320–331`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/subagent/subagent/src/index.ts#L320-L331) 名称解析可回退为裸 ID。T2 同目录例使用[手工映射](../../../tests/integration/mesh/peer-kernel.ts#L70-L86)。插件可查询活根，但无法令挂接、冷恢复与最终受理使用同一版本。

**最小接口与保证**　`bind(liveAgent, targetSessionId?) → binding | unavailable`。宿主从真实注册表、`rootOf`、`resolveBySession(root.id)` 和逐边创建目录产生只读 `{workspaceId, rootId, runId, sessionId, generation, bindingVersion}`。`runId` 表示整树运行，`generation` 表示当前活实例。子级可依已验证创建链继承根归属，另有挂接必须一致。创建后未绑定、根离线、孤儿、目标不匹配或链不全均拒绝。重挂、恢复或换代使旧绑定失效，H04 在生效点重新比较。

**兼容与取舍**　优先组合现有服务，只补宿主绑定版本或同步重查。旧 Session 缺归属时受限操作不可用。拒绝以路径、环境、名字或客户端给出的 workspaceId 授权，拒绝新增成员目录。

- **红灯（待加）**　装真实 WorkspaceRegistry，用同 cwd 的 w1、w2 建同名成员，提供两边都能恢复的目标。交错根挂接、子级冲突、旧实例、裸 ID、根卸载及冷恢复。
- **绿灯要求**　跨域读、发、邀、查回执和观察均不可达，满足 V。任一绑定失效后零生效。同根同域 B → A 成功一次，恢复后同 Session 新实例经重新绑定可用，旧句柄无效。

### H04 · 撤权与真实受理共享一个决定

**证据与插件边界**　[`subagent/types.ts:92–96`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/subagent/subagent/src/types.ts#L92-L96) 只接收 signal。[`subagent/manager.ts:1089–1113`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/subagent/subagent/src/manager.ts#L1089-L1113) 发布激活，[`subagent/manager.ts:1381–1393`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/subagent/subagent/src/manager.ts#L1381-L1393) 恢复后才到 [`subagent/manager.ts:1526–1536`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/subagent/subagent/src/manager.ts#L1526-L1536) 入箱。[`team/agent-team/task-board.ts:205–231`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/team/agent-team/src/task-board.ts#L205-L231) 可异步查人后追加。[`subagent/manager.ts:1298–1338`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/subagent/subagent/src/manager.ts#L1298-L1338) 另有父级通知、inject 和 `subagent/end`。提前检查或 abort 无法撤销这些已发布效果。

**最小接口与保证**　`currentGrant(binding, resource) → {grantEpoch, signal} | unavailable` 返回只读授权快照。`revoke(binding, resource) → nextEpoch` 同步推进代次，先失效再通知。`tryCommit(scope, expectedVersions, intents) → applied(facts) | rejected(code)` 由宿主在实际效果点执行，作为 H01 内部最后一步。重验双方绑定、材料版本和区间、授权代次、完整载荷与所有实际读者、停止位、预算、唯一键和板模式及 revision。受众包括必要父级、模型、日志及板读者。读过受限信息后，连是否发信也只能由全体目标获准的信息决定。允许新成员加入前复核其历史可见范围。冷激活、目录、首信入箱与发件轮共同生效，之后才允许通知和单独准入的唤醒。读结果与持有事实共同生效。自动结算、末条输出、诊断、父级回注和生命周期同样受检。撤权先到则按 R 丢弃本次候选，受理先到则保留受理事实，阻断后续未授权读取、投递和唤醒。

**兼容与取舍**　保留原生 Team CAS、委派深度与 `delivery:'caller'`。[`subagent/manager.ts:1080–1086`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/subagent/subagent/src/manager.ts#L1080-L1086) 在未指定交付方式时默认 `parent`，[`subagent/manager.ts:1462–1478`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/subagent/subagent/src/manager.ts#L1462-L1478) 的冷恢复未指定该字段，无法约束则禁用。最小实现限定单进程独占根。按会话预构造已校验的队列、目录和事件增量，预留资源后统一交换状态，最后放出通知。不能保证全部生效就整批拒绝。拒绝持久 pending 先行、全局分布式事务、先启动再撤回。

- **红灯（复现及待加）**　T2 在第二次可见 start 内撤权仍入箱。另加私有屏障，分别在最后一次异步准备后、同步提交前和提交后撤权。对忙、闲、冷、派生、读结果替换、关板改派、自动结算分别注入。
- **绿灯要求**　提交前撤权连 start/end、凭证与 pending 也没有。提交后撤权只保留既成事实。获准冷恢复只激活和入箱各一次，热目标只入箱一次，已读片段才可引用，未读尾段或覆盖空洞按 R 拒绝。同 revision 争用仅一方成功，旧版返回 `TEAM_TASK_STALE_REVISION` 给有权者，板变更不唤醒。

### H05 · 历史进入上下文前重新授权

**证据与插件边界**　[`agent-loop/agent.ts:730–747`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/agent-loop/src/agent.ts#L730-L747) 从 Session 派生消息和工具历史，冻结请求及消息，[`llm/llm/index.ts:66–79`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/llm/llm/src/index.ts#L66-L79) 的中间件已收到完整请求。[`compaction/compaction-basic/summarizer.ts:207–226`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/compaction/compaction-basic/src/summarizer.ts#L207-L226) 可重放前缀。插件能阻断调用 `next()`，无法抹去先前的观察或安全改写冻结历史。

**最小接口与保证**　`authorizeContext(binding, grantEpoch, sourceRevision, purpose, route) → sealedSnapshot | unavailable`。在派生消息、生成提示及向请求监听器公开之前核对拟接收者，封装批准的历史、工具配对、运行时上下文、摘要、重放状态与私有片段。快照绑定来源、受众和代次，派发前再次同步核对。撤权使派生缓存、排队请求和旧凭证立即失效。已发请求不能收回，取消在途并隔离迟到输出。

**兼容与取舍**　最小实现可对整份 Session 取已读受众交集，无法证明完整上下文安全即阻止再用，另开干净会话。重新授权须按新代次重新取得材料。拒绝改写历史、正则删句、继承整个父会话或要求逐 token 污点追踪。

- **红灯（复现及待加）**　T2 在 `tool/result` 后撤权，后续两次请求仍带正文。补在快照完成后、物理派发前撤权，覆盖标题、压缩、重试、恢复、摘要命中及换代重授。
- **绿灯要求**　撤权后的监听器、提供者、历史重放与辅助请求收到旧正文次数均为 0。确认确有下一次请求尝试且被明确阻断，或干净请求实际到达。相同授权的正常续轮可读原获准区间，重授不会复活旧凭证。

### H06 · 全树共享硬限额，按物理派发计量

**证据与插件边界**　[`subagent/manager.ts:892–902`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/subagent/subagent/src/manager.ts#L892-L902) 已预留执行槽位。[`session/session-title-llm/index.ts:238–258`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/session/session-title-llm/src/index.ts#L238-L258) 在流前写标题请求，[`llm/llm-retry/index.ts:243–248`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/llm/llm-retry/src/index.ts#L243-L248) 参与重试，压缩另走 H05 的请求。[`llm/llm/index.ts:1127–1136`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/llm/llm/src/index.ts#L1127-L1136) 还会适配输出上限。插件自己的计数看不到所有物理尝试，`capacityOf` 只是快照。

**最小接口与保证**　`reserve(run, purpose, route, bounds, deadline) → ticket | limit` 和 `settle(ticket, actual | unknown)`。同一根含所有后代、冷恢复、重试、标题、压缩及其他辅助调用。每次派生、读出和实际适配器派发前同步验 `已用 + 在途预留 + 本次上界 ≤ 硬限额`，与停止和接纳串行化。逐维限制驻留子级、启动总数、并行请求、请求数、累计输入输出 token、单响应字节和读出字节，另验连续运行截止时间并强制中断。按最终路由保守计算输入与可强制的输出上界。未知保留全额，可信结算一次后才返差额，释放驻留槽须确认退出。降配不足先封锁新增。

**兼容与取舍**　复用根池，在可信适配器实际出网前验票。可先关闭辅助调用和内部重试。无归属、无法穷举派发或强制上界的路径拒绝，禁止按工具次数估算。真实消耗仍计入硬限额，业务拒绝零扣步。最小隔离试验可在运行前为该根一次划定额度，进程失效后永久封闭该 run 且不返还未知额度。若防超支必须在拒绝轮新增持久计量记录，R 仍失败，维持禁用。拒绝用另一个记账服务掩盖该写入。

- **红灯（待加）**　两个分支同时争最后一槽和最后一份 token，穿插标题、压缩、重试、无标记请求、路由切换、丢用量、降配与重启。用适配器实际发送数对账。
- **绿灯要求**　只容一份时至多一次生效，足额时两支均可执行。未知不超发，重复结算不重复返还。T1 被拒只计 1 次原始请求、0 次追加请求，拒绝轮持久字节不变。

### H07 · 全树停止先封锁，再排空

**证据与插件边界**　[`controller/commands.ts:582–595`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/api/session-controller/src/commands.ts#L582-L595) 的取消保留 inbox，[`subagent/index.ts:408–420`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/subagent/subagent/src/index.ts#L408-L420) 的 `drainDescendants` 只封锁指定活根至注销。[`subagent/index.ts:461–475`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/subagent/subagent/src/index.ts#L461-L475) 另有 Remote prompt，H04 的结算还可 inject。插件无法靠一次 cancel 排除旧消息、定时器或重启唤醒。

**最小接口与保证**　`closeRun(binding) → requested | unavailable` 仅接受有权控制该根的调用。先同步封锁该 run 的一切新准入，再传播取消并对精确活根排空。`stopState(run) → requested | settled | unknown`。旧票不得启动新派发，已有工作只可受控结算和释放。工具、派生、根和后代唤醒、冷恢复、浏览器 prompt、迟到回注和辅助路由都查同一停止位。仅在无在途且旧 run 永不可复活时返回 `settled`。超时或恢复证据缺失返回 `unknown` 并持续封锁。停止请求幂等，旧工作尝试返回 `closed`。

**兼容与取舍**　保留单轮取消和自然结束。显式停树可独立持久化停止事实，或禁止恢复旧 run。复用现有 drain，拒绝引入常驻调度器、轮询各成员或用固定等待时长判停。

- **红灯（待加）**　在预留后、派发前停树，注入保留的 inbox、冷成员 prompt、收尾 inject、延迟回执、超时和重启。并行保留另一棵活树。
- **绿灯要求**　屏障后旧 run 新启动数为 0，在途未清时不报已停止。确认静止后再注入，生效序列、在途与已结用量不变。其他树保持工作，只取消一轮的授权对照仍可再次唤醒。

### H08 · 由宿主验证本机连接与登录代次

**证据与插件边界**　[`typert/protocol/principal.ts:14–17`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/typert/protocol/src/principal.ts#L14-L17) 对 owner 与无调用上下文都可返回空。[`host/authentication-token/index.ts:117–122`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/host/authentication-token/src/index.ts#L117-L122) 的 API、[`client/remote-connection/remote-sessions.ts:136–141`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/client/remote-connection/src/remote-sessions.ts#L136-L141) 的远程登录也可建 owner。[`typert/protocol/types.ts:468–478`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/typert/protocol/src/types.ts#L468-L478) 的 Peer 身份与生命周期不能单独证明连接来源。插件无法从请求参数补出可信来源。

**最小接口与保证**　`localViewer(invocation) → {peer, loginEpoch, signal} | unavailable`。宿主只在受信本机传输与登录均已验证时给精确 Peer 绑定不可伪造的进程内标记。每次调用与发送前核对活连接、显式 owner、当前登录代次和来源，注销、换连接或换代立即失效。标记只证明本机身份，目标权限另由 H09 裁决。

**兼容与取舍**　可先在 [`host/authentication-desktop/index.ts:17–40`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/host/authentication-desktop/src/index.ts#L17-L40) 的私有凭据路径验证并标记专用连接。仍需证明传输未被转发。普通浏览器、API、令牌、远程 owner 或来源不明时关闭受限端点。拒绝重建账号体系，也不凭 `localhost`、转发头、浏览器自报或 owner 位放行。

- **红灯（待加）**　经真实 Typert 传输分别测试本机 owner、远程 owner、API owner、普通账号、过期 Peer 和伪造本地参数。另测进程内缺 invocation 的调用。
- **绿灯要求**　仅可信本机 owner 能进入下一层会话授权。复用同一 Session ID 不能跨登录重放。换代后旧流及在途响应均失效。无可验证本机登录时端点全闭，不能把全拒绝计为本机正例。

### H09 · 原生观察面在服务器端按查看者过滤

**证据与插件边界**　[`controller/index.ts:441–475`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/api/session-controller/src/index.ts#L441-L475) 的 control 按 Session 筛选，[`controller/web/controller.ts:32–76`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/api/session-controller/src/web/controller.ts#L32-L76) 的 follow 组合历史、投影、助手帧且可激活会话。[`controller/history/controller.ts:76–92`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/api/session-controller/src/history/controller.ts#L76-L92) 可返回迁移缓存，[`session/session-projection-cache/index.ts:175–183`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/session/session-projection-cache/src/index.ts#L175-L183) 所核身份为 Session 生命周期。[`team/agent-team/projection.ts:175–182`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/team/agent-team/src/projection.ts#L175-L182) 关板仍可含任务，[`Sidebar/tasks/team-projection.ts:72–82`](https://github.com/omdsh-dev/DSH-better-sidebar/blob/3116c5f34f2a6d439efc7deca474c8474c7b0f9a/src/client/tasks/team-projection.ts#L72-L82) 到客户端才隐藏。仅过滤插件的 snapshot 保护不了原生读者。

**最小接口与保证**　`project(viewer, binding, source, cursor?) → {epoch, revision, rows, next?} | unavailable`。在 `meshObserver.snapshot({sessionId, cursor?})` 及原生出口先做 Typert Session 资源检查，对受限读取再验 H08、根、目标、联系双方、材料与字段。原生 history/events、单事件、投影、control 首屏和增量、follow 快照和队列、助手流、缓存命中与导出都先过滤再分页、计数和序列化。游标与缓存绑定 Peer、登录代次、工作区、根、run、会话、授权代次及可见快照版本。隐藏事件不得改变可见序号。发出每帧前复核，撤权时终止订阅，丢弃排队数据，使旧游标和缓存失效。对已展示的视图通过连接撤销信号要求立即清空，无法保证时不提供受限视图。只读入口不得设置 `activate`，不得触发模型调用。

**兼容与取舍**　优先复用原生控制器，无法安全重编号或拆分原生历史时对该查看者关闭整条读取路径，另给获准只读快照。旧缓存无授权信息时视为未命中。断线、切会话、换登录和撤权时客户端清空，禁止复用迟到响应。拒绝把原始投影下发后用 CSS 遮盖，拒绝另建一份完整历史。

- **红灯（待加）**　同时订阅原生与插件入口。关板保留旧任务，翻转隐藏成员数、失败原因和历史长度。覆盖迁移缓存、重连、热卸载、旧游标及首屏生成后发送前撤权。
- **绿灯要求**　各出口满足 V，含无权限和不存在的比较。授权者只见获准行，真实 B → A 联系和查阅各有独立依据，刷新零新工作。撤权后旧帧、行、计数及正文均不再发出。

## 4. P1 可靠性

### H10 · 跨恢复稳定的逻辑请求与调用身份

**证据与插件边界**　[`tools/batch.ts:54–64`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/tools/src/batch.ts#L54-L64) 采用模型块 ID，[`llm/llm/assembler.ts:108–118`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/llm/llm/src/assembler.ts#L108-L118) 可回退为 `call-<index>`。[`agent/runtime-types.ts:189–204`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/agent/src/runtime-types.ts#L189-L204) 描述进程内助手帧。插件单凭文本、callId、attemptId 或新激活代次，无法区分“同一调用重放”和“另一次相同意图”。

**最小接口与保证**　`identity(requestOrigin, batchIndex) → key | unknown`。宿主为获准逻辑请求提供跨恢复稳定的 `requestId`，区分物理尝试。键为结构化 `(workspaceId, rootId, runId, callerSessionId, requestId, batchIndex)`，附规范化操作、实际目标和内容指纹。恢复沿用原键，新的独立请求即便内容相同也获新键。键占用与 H04 真实生效同时发生，拒绝不持久分配。重放先核对当前查看权，同键同指纹仅查已有结果，异内容返回 `conflict`，无权返回 `unavailable`。

**兼容与取舍**　优先复用已提交输入身份、逻辑步骤与批内顺序，须证明跨恢复稳定且不复用。旧记录无可靠来源则 `unknown` 且不自动重发。保留模型 callId 用于配对。拒绝按正文去重、模型自填幂等键或每次激活新建一套键。

- **红灯（待加）**　两个请求复用 callId、同批重复参数，实际受理后丢响应并跨进程换代重放。再测同键改目标、授权撤销、无身份及两路并发重放。
- **绿灯要求**　独立请求和批内不同位置各可生效一次。按原生入箱、激活或板追加统计，每键跨重启 ≤1 次。异内容不覆盖，旧权限不返历史，缺身份不派发，安全拒绝无新键。

### H11 · 分开报告现场受理和持久确认

**证据与插件边界**　[`subagent/manager.ts:1520–1536`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/subagent/subagent/src/manager.ts#L1520-L1536) 返回消息 ID。[`team/agent-team/journal.ts:63–74`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/team/agent-team/src/journal.ts#L63-L74) 先追加，再 flush，失败或无监听时报 `TEAM_TASK_PERSISTENCE_UNCONFIRMED`。插件本地事务或可见版本均不能证明原生效果已耐久。

**最小接口与保证**　`lookup(binding, key, fingerprint) → {state, proof?} | unavailable`。现场 `applied` 可附 messageId、childId 或 taskId 与 revision。仅凭同键同指纹的可信持久受理证明才报 `accepted`，证明未生效才报 `failed` 并释放相应预留。已不可因授权失败而拒绝且仍在确认的工作才允许 `pending`。断线、无证明、部分落盘或确认超时为 `unknown`，保留占用，禁止自动重做。对账每次重验权限，查阅需要独立的交付事实。

**兼容与取舍**　最小形式为原生提交记录带键并允许按键只读核对，无证明的旧后端只报现场事实和未知。崩溃后若多份日志无法证明同一提交，隔离未决 run，禁止把残缺前缀作为完整成功发布。拒绝以双写本地 SQLite 和 JSONL 承诺跨系统恰好一次，拒绝全量保存请求正文。

- **红灯（待加）**　分别在提交前、提交后回包前、flush 前后终止测试进程。分别移除 flush 监听器、令其抛错、恢复，另造同版本但不同操作的任务。
- **绿灯要求**　确定未提交的操作无残留。现场有 ID 但存储未确认仍为 `unknown`，持久证据恢复后只升级对应键一次，原生效果数不增加。即使查到相同版本也不能替代提交证明，无权查询不返回回执。

## 5. 可选增强

### H12 · 只通知获准视图发生变化

**证据与插件边界**　[`Sidebar/service.ts:216–222`](https://github.com/omdsh-dev/DSH-better-sidebar/blob/3116c5f34f2a6d439efc7deca474c8474c7b0f9a/src/client/service.ts#L216-L222) 提供 `scope`、`visible`，[`Sidebar/tasks/subagent-catalog.ts:56–69`](https://github.com/omdsh-dev/DSH-better-sidebar/blob/3116c5f34f2a6d439efc7deca474c8474c7b0f9a/src/client/tasks/subagent-catalog.ts#L56-L69) 使用原生投影。客户端既无法从目录推断私信，也不能判断某次全局 revision 变化是否可向该查看者披露。DSH 已有 [`experimental/read-aloud/index.ts:112–133`](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/experimental/read-aloud/src/index.ts#L112-L133) 的 Session 资源声明范例。

**最小接口与保证**　`watchVisible(viewer, sessionId, epoch, signal) → stream<visibleRevision> | unavailable`。只在 H09 过滤后的本视图变化时发送无正文失效通知，接收方重取授权快照。旧连接、换代或撤权立即结束流，不能等下一条业务事件才清空。断流后须重取首屏。

**兼容与取舍**　不提供该流时保留 H09 的强制撤权与清空机制，可手动刷新。缺 Sidebar 时不影响获准对话。可按 [`Sidebar/service.ts:1004–1008`](https://github.com/omdsh-dev/DSH-better-sidebar/blob/3116c5f34f2a6d439efc7deca474c8474c7b0f9a/src/client/service.ts#L1004-L1008) 用 `registerTab({id, title, single:true, component})` 注册并保留注销函数，`scope.sessionId` 只用于定位当前会话。重复 ID 按 [`Sidebar/service.ts:1455–1466`](https://github.com/omdsh-dev/DSH-better-sidebar/blob/3116c5f34f2a6d439efc7deca474c8474c7b0f9a/src/client/service.ts#L1455-L1466) 报错，卸载时只注销自己的注册。仅探测到 [`Sidebar/service.ts:1352–1356`](https://github.com/omdsh-dev/DSH-better-sidebar/blob/3116c5f34f2a6d439efc7deca474c8474c7b0f9a/src/client/service.ts#L1352-L1356) 的 `agentCardBadges` 后才注册 [`Sidebar/agent-card-badges.tsx:7–17`](https://github.com/omdsh-dev/DSH-better-sidebar/blob/3116c5f34f2a6d439efc7deca474c8474c7b0f9a/src/client/agent-card-badges.tsx#L7-L17) 的 `{id, Component}`，组件只收 sessionId。拒绝新增实时图服务、广播全部活动或更换 Tasks。

- **红灯（待加）**　仅隐藏事项变化，切换两次会话后让首个响应迟到，隐藏面板、断线、重连、撤权、重复注册和卸载重挂。
- **绿灯要求**　隐藏变化零通知，获准变化触发一次有效刷新。旧行不回填，隐藏时停读，重挂仅一个订阅，刷新不增加模型请求。无此增强仍能读首屏和立即清空。

## 6. 建议的上游 PR 顺序

**现有 POC 的边界**　独立检视 DSH `codex/atomic-turn-poc@a7b3855b8d1a6c70cf453891f1a20ffe75f0def1` 的 Git 对象。`packages/core/agent-loop/src/agent.ts` 第 200–335 行的 `runAtomicTurn(input)` 使用 `beginTurnScope`、`streamAtomic`、`gate(preview, signal)` 和 `scope.commit()`。按该提交的 README，只处理显式输入、一次请求、无工具，不消费现有队列，常规唤醒仍走原驱动。第 165–170、216、223 行还有 `setPhase` 与 `agent/status`，应加独立观察者核对。未运行该 POC，不能据此认定 H01、H02 已通过。

每行都是可以独立合并且默认关闭的增量。先提交能到达行为断言的红灯，单独提交实现后用相同夹具验绿。各模块只依赖已定义的窄接口。真实联合提交所涉写点一起集成，不允许两套决策分别成功。

| 顺序 | 主责与修改面（DSH `packages/`） | 依赖和单独交付的验收范围 |
|---|---|---|
| 1 | H01、H02 的无工具子集。`core/session`、`core/session-store`、`core/agent`、`core/agent-loop`、`llm/llm` | 接续 POC，先补状态与 checkpoint 观察，再接一个真实排队输入。拒绝时保留认领前状态，授权时提交一次。未启用该能力的 preset 和原生流行为保持原样 |
| 2 | H03、H04 的准入部分。`workspace/workspace`、`subagent/subagent`、`core/agent` | 在 1 的提交入口接入绑定与同步失效。先测同目录、撤权和版本冲突，不启动真实同伴。H08 的 `client/connection`、`host/authentication-desktop`、`typert/protocol` 可独立并行 |
| 3 | H05–H07。请求组装归 `core/agent-loop`，物理派发归 `llm/llm` 与指定适配器，整树封锁归 `subagent/subagent` | 基于 2 的绑定分开提交上下文、计量、停机三个补丁。先禁用标题、压缩、自动重试和外传，再逐个接入。只放行已绑定单根请求 |
| 4 | H10–H11。`core/session-store`、`session/session-persistence-jsonl` 与原生受理记录 | 复用 2 的提交点，先用单 Session 做重启与回执丢失测试。缺少持久证明时只允许只读核对，保持跨对象恢复关闭 |
| 5 | H01、H02、H04 完整路径。`core/tools`、`core/agent-loop`、`subagent/subagent`、`team/agent-team` | 在 1–4 上先接纯读和同批意图，再接入活跃成员入箱、冷激活、结算和可选任务板。逐条测第二步拒绝、撤权、最后一个槽位竞争和崩溃。无法联合提交者保持关闭 |
| 6 | H09，再选 H12。`api/session-controller`、`session/session-projection-cache`、Typert 出口，Sidebar 仅适配 | H03、H08 就绪即可用固定历史并行做服务端负例。接入 5 的真实受理记录后验收获准首屏与撤权，最后才加可选通知 |

串行协调 `core/agent/src/runtime-types.ts`、`core/agent-loop/src/agent.ts`、`core/session-store/src/index.ts`、`llm/llm/src/index.ts` 和 `subagent/subagent/src/manager.ts`。不增加模型可见开关。按精确 Profile 验证能力，单个导出函数存在不足以放行。撤回时先封锁新准入，处置在途和旧订阅，保护历史及未决键，禁止把旧受限 Session 自动交给普通 preset。

## 7. 复现与签收

本次在独立工作树使用 Node `24.19.0` 和 npm `11.17.0`，仅按[独立夹具锁](../../../tests/integration/mesh/package-lock.json)（Git blob `596883e68c14cd96075f2cf6e28b47bc54eb991c`）安装测试依赖，离线需缓存命中。此为 npm 发布包的确定性夹具复跑。DSH 源码构建另需满足其 [根清单](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/package.json#L8-L10) 的 Node 要求。

```powershell
npm ci --ignore-scripts --offline --prefix tests/integration/mesh --no-audit --no-fund
npm ls --all --prefix tests/integration/mesh
node --experimental-transform-types --test --test-reporter=spec tests/integration/mesh/admission.test.ts tests/integration/mesh/peers.test.ts tests/integration/mesh/recovery.test.ts
```

安装和依赖检查退出 0，测试退出 1，17 项中 11 通过、6 个行为断言失败、0 跳过。分组运行结果见 §1。以上红灯用于复现当前边界，不能把原生未启用保护的对照直接当成受保护组合。另在有该提交的 DSH 检出中可用 `git show a7b3855b8d:packages/core/agent-loop/README.md` 核对 POC，具备其构建依赖后用 `pnpm exec vitest run packages/core/agent-loop/tests/atomic-turn.spec.ts` 作起点。

签收时保留原始断言和分母。补专用现场返回采样，不能靠可见 `tool/result` 证明无痕拒绝。另设提交前屏障，不能用已公开 start 的回调证明零发布。保留[旧 14 通道](../../../conformance/index.mjs#L3)逐项持有、未持有和夹带对照，新出口独立按 R、V 采样。旧固定工具字节闸门不变。按[任务清单](tasks.md)分别记录真实宿主组合、红绿提交、故障注入点、实际出口与持久字节差异。

**未验证**　本稿未改上游，未运行 POC、默认 checkpoint 组合、真实 Profile、Typert、Sidebar 挂载、外传探针、预算与停止竞态、进程崩溃恢复或 14 通道的 Mesh 全覆盖。Sidebar 仅核对源码接口和版本，[`package.json:77–78`](https://github.com/omdsh-dev/DSH-better-sidebar/blob/3116c5f34f2a6d439efc7deca474c8474c7b0f9a/package.json#L77-L78) 与 [`package.json:100–103`](https://github.com/omdsh-dev/DSH-better-sidebar/blob/3116c5f34f2a6d439efc7deca474c8474c7b0f9a/package.json#L100-L103) 中的范围仍需单独验证。未执行全量插件测试、构建或 Lean 重放。没有生产启用结论。
