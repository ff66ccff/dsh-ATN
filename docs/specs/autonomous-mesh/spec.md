Status: draft (2026-12-25)

# 自治协作技术规格

## 1. 目标与边界

实现一个可独立启停的 DSH preset `autonomous-mesh`，比较[三、四、五命令界面](design.md)，提供受控原物读取和 Better Sidebar 只读视图。沿用 DSH 的 Agent、Session、子代理激活、收件箱与可选 Team 任务板。新增数据限于授权材料索引、读取凭证、操作回执、预算和停止状态。没有第二套成员库、任务图、角色表或工作队列。

本稿 `mesh_*`、`meshObserver` 和专用配置是拟议接口。已有红灯夹具只借用部分工具名，未实现这些生产接口。原生符号锚定[调研](research.md)中的 DSH `e018ed8b99`、Sidebar `3116c5f3`。目标为单宿主、同根、本地 spawn、只读固定材料集。外部写入、任意 shell、任意网络、跨根、自动发布和迁移旧运行记录均不开放。不能满足下面的保护条件时该组合禁止启用。其余 preset 保持原行为。

**非功能约束**

- 所有可见输出都经过接收者范围检查。对未持有的凭证声明返回 `evidence-not-owned`，拒绝原子性按第 4.3 节逐层测量。不可把只读视图当作授权边界。
- 每根硬限额由可信配置给定。至少约束同时驻留子代理、总启动数、模型请求数、累计 token、单响应字节、连续运行时长及读出字节。子树、恢复、重试共享额度。无法实施某个要求的硬限额时拒绝启动。
- 新增常驻协作指引仅用设计稿中的两句。建议第一版指引 ≤ 256 UTF-8 字节，每种实验组合实际启用的全部协作工具规范化 schema 总计 ≤ 4096 字节。按实际模型请求再报告含原生提示、动态内容和工具历史的总大小。超出先去重，调整门槛须有对照数据。
- 旧 `tests/integration/fixed-context.test.ts` 的 8 工具 7,956 字节（6,119 + 1,837）和关闭 substrate 的 5,910 字节继续保留。新 preset 按命令分组、Team 和等待开关分别建立精确快照，模型面变更必须与闸门测试同步提交。以上新增数值是实验预算，尚未测得。
- 不改写历史或导入旧 CCE/VAF 运行时。新方案可独立撤回。保留 DSH 原始会话与旧插件测试，停用后不自动重放未决操作。

## 2. 开源选型与版本

| 候选 | 能力和维护证据 | 协议、安全与取舍 |
|---|---|---|
| [dsh-agent-team](https://registry.npmjs.org/@deepseek-ai%2Fdsh-agent-team/0.4.0-alpha.1)、[dsh-tool-agent-team](https://registry.npmjs.org/@deepseek-ai%2Fdsh-tool-agent-team/0.4.0-alpha.1) 与同版本 DSH 服务 | npm 元数据 2026-12-23，源码同一发行线。已有身份、收件、CAS、投影 | MIT。复用服务，工具包保留作 native 对照。任务板的同树可见范围不能替代逐人授权 |
| [dsh-better-sidebar](https://registry.npmjs.org/dsh-better-sidebar/0.36.0) | npm 元数据 2026-12-22。已有 tab 注册及 Tasks 卡片扩展 | MIT。仅客户端适配器依赖，优先用公开类型及宿主注入。仓库有 prepare 构建脚本，不能把直接从 Git 安装视为纯数据读取 |
| 仓库现有 TypeScript、React、Node 测试跑器和 DSH Typert | 已有测试和构建入口。新发行线的生成器、宿主共享 React 单例待实测 | 沿用现有工具，锁文件与生产包单独审计。业务层不导入宿主类或 UI 类型 |
| Agents SDK、LangGraph、AutoGen、CrewAI 及通用消息中间件 | [模式比较](research.md) 提供可替代方案。另起一套状态、重试和鉴权会改变故障边界 | 不安装。未核实各候选包最新许可与漏洞，未据此为项目背书 |

本节及下文外部资料访问日为 2026-12-25 UTC。新组合未完成完整依赖、安装脚本、许可证或高危漏洞审计。实现前在临时目录固定精确包版本、integrity 和依赖树，核对生命周期脚本、重复的 Cordis/React、生产依赖审计和生成物。不得根据 `latest` 拼配包。锁在项目中的旧版与新版本分开跑。[预发布范围判断](https://github.com/npm/node-semver#prerelease-tags)、加载器预检、包管理器 peer 校验、实际激活、界面可用分别给证据，禁止用豁免或覆盖版本检查取得通过。

## 3. 模块、单向依赖与共享文件

每行只允许依赖该行及其左侧的模块。X 表示修改该列公开契约会影响本行，0 表示没有直接依赖。表中是拟建相对路径。

| 需求与主模块 | 独占文件 | D1 | D2 | D3 | D4 | D5 |
|---|---|---|---|---|---|---|
| FR1 界定输入输出与可见数据，D1 | `src/mesh/contracts.ts`、`src/mesh/view.ts` | X | 0 | 0 | 0 | 0 |
| FR2 决定是否可读取、发出或消耗，D2 | `src/mesh/admit.ts`、`src/mesh/materials.ts`、`src/mesh/limits.ts` | X | X | 0 | 0 | 0 |
| FR3 处理操作、幂等和恢复，D3 | `src/mesh/run.ts`、`src/mesh/receipts.ts` | X | X | X | 0 | 0 |
| FR4 接入 DSH 生命周期和受控读接口，D4 | `src/mesh/dsh/` 下的 preset、stream、tools、host、observer 与存储适配器 | X | X | X | X | 0 |
| FR5 展示本会话已授权事实，D5 | `src/client/mesh/` 下的入口、数据源与 tab | X | 0 | 0 | 0 | X |

D1 定义序列化契约、宿主端口和客户端读端口。D3 只调用注入的端口，D4 实现端口并负责组装。D5 消费 D1 的读接口，生成的客户端绑定由 D5 封装。D4、D5 同时用真实 wire 样本验证，不能互相导入实现。推荐先锁定 D1 的最小样本，按切片推进 D2–D4，D5 可用同一组样本并行验证。表只约束代码依赖，不限制模型间的联系。

串行集成 `package.json`、`package-lock.json`、`cordis.patch.yml`、`src/index.ts`、现有 client 入口、构建导出表和测试 tsconfig。只有真正需要时才修改。为独立 preset 提供独立导出和可移除的配置行，禁止导入旧入口的副作用。旧合约与新行为测试都需保留。

## 4. 核心接口与异常边界

### 4.0 生产启用所需的宿主能力

[静态审查](review.md) 记录了源码位置和反例。下表适用于锁定的默认循环。插件能做的部分可在隔离 Profile 单独验证。缺少任一必需保证即拒绝生产激活。可选入口只有在宿主能证明已彻底关闭或受控时才算完成处置。

| 边界 | 插件可独立完成 | 必须由宿主保证或新增的接口 | 验收 |
|---|---|---|---|
| 请求与输出 | 收紧工具和提示，校验绑定、模型路由与输入，先收齐流再检查 | 暂存认领、开轮、步、请求、流、错误和工具效果，拒绝无发布。默认循环缺少这项事务 | T1a–c |
| 材料与协作 | 清单快照、区间检查、可见地址、收紧受众、拒绝未知回执重发 | 真实收件、激活、原生板追加、工具结果发布与结算时同步复核权限并与准入一致提交。现有 signal 不能替代联合提交 | T1c、T2、T4 |
| 资源与停机 | 计算上界、限制自身入口、传播取消、调用现有 `drainDescendants` | 封锁所有派发与唤醒来源，持久识别被停 run，保证跨恢复的操作身份及可核对受理。无法计量或限制的路由禁用 | T2、T3 |
| 原生日志与观察 | 排除日志贡献、过滤自有快照和游标、清空客户端缓存 | 锁定或禁用其他出站提供者，证明登录来自本机，并对原生历史、反馈、投影和已有订阅执行授权。缺少来源证明时拒绝受限读取 | T1b、T4、T5 |

### 4.1 模型输入与宿主来源

```ts
type Ref = { id: string, version: string }
type Fragment = Ref & { start: number, end: number }
type Call =
  | { op: 'look', view: 'peers' | 'materials' | 'tasks' | 'receipt', key?: string, cursor?: string }
  | { op: 'invite', question: string, refs?: Fragment[] }
  | { op: 'send', to: string, text: string, refs?: Fragment[] }
  | { op: 'open', ref: Ref, offset?: number, bytes?: number }
  | { op: 'task', action: 'create', subject: string, description: string }
  | { op: 'task', action: 'claim' | 'release' | 'complete' | 'reopen', id: string, revision: number }
  | { op: 'task', action: 'reassign', id: string, revision: number, to: string }

type Actor = Readonly<{ workspaceId: string, rootId: string, sessionId: string,
  generation: string, runId: string, grantEpoch: number }>
type Receipt = { operationId: string, state: 'pending' | 'accepted' | 'unknown' | 'failed',
  messageId?: string, childId?: string, taskId?: string, revision?: number }
type ReadTarget = { sessionId: string, cursor?: string }
type VisibleRow = { kind: 'invited' | 'accepted' | 'opened' | 'task' | 'unknown',
  at: string, actor: string, peer?: string, material?: { alias: string, version: string } }
type MeshView = { epoch: string, revision: number, rows: readonly VisibleRow[],
  active: number | null, remaining: Record<string, number | null>,
  next?: string, stop: 'open' | 'requested' | 'settled' | 'unknown' }
interface ViewPort {
  snapshot(target: ReadTarget, signal: AbortSignal): Promise<MeshView>
}
```

所有界面解码到同一组 `Call`。开板三命令的 `query` 用 `view:'fragment'` 选择 `open`，须给精确 `ref`。其他查看分支映射到 `look`，禁止混入读取字段。`contact` 显式选择 `invite` 或 `send`。发信必填 `to`，邀请禁止填入 `to`，寻址失败不得改为邀请。`record` 对应 `mesh_task`。四命令拆开 `contact`，五命令再拆开 `query`。关板移除 `task` 和任务查询。适配器按工具名及互斥分支推导 `op`，逐语义执行相同的授权、计量和幂等检查。[Lean 的双向模拟](theory.md)只覆盖抽象状态，真实参数和错误路径须另验。

等待只在独立实验加 `mesh_wait({timeoutMs})`，受本次剩余时间、取消信号和等待上限约束。只报告有新输入或超时，消息仍走原生收件和审查，禁止自动续等。

`VisibleRow` 只含获准的操作类型、同根成员别名、时间、显示状态、可选材料别名与版本，禁止原始正文、异常、凭证或路径。实际 wire 按判别联合收窄。`VisibleRow.kind` 的 accepted 标记现场受理，`Receipt.state` 标记持久确认状态。现场已受理但持久性未知时须同时显示 unknown，不能推断已保存。收件回执仅供参与者和获准查看者，`look(receipt)` 必须给 key。材料分页按版本与范围返回 `nextOffset`，使用 UTF-8 字节边界。首版建议每页 20 行、每次读 ≤ 8 KiB、每条消息 ≤ 4 KiB、每次 ≤ 4 个引用。未知字段、越界数值、非法编码和不透明游标错域在操作前拒绝。

`look(materials)` 返回可请求的定位符，`open.ref` 是请求读取的地址。两者均不表达已持有。只有宿主确认当前成员取得对应版本和片段后，才可用 `refs` 附件或正文中的来源声明引用该片段。输入工具的字段语义由宿主固定，禁止利用地址字段夹带声明。在已读范围外的具体引文也按未持有处理。

`Actor` 由适配器在每次调用从活对象和受信配置重建。`generation` 标识当前激活，`runId` 标识本次整树协作，两者都由宿主产生。禁止模型填写 actor、权限、预算、审批结果或发送者。使用 [0.4 工作区身份](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/docs/upgrade-guide/v0.4.0-alpha.1/workspace-identity-by-id/guide.md) 的 workspaceId，目录、标题和显示名都可重复。环境资源变化或撤权使 grantEpoch 失效。先用 `ctx.subagents.rootOf(caller)` 核对准确活根，再以 `ctx.workspaceRegistry.resolveBySession(root.id)` 获取当前归属。根创建后到工作区挂接完成前默认拒绝。子会话须有受信的创建链、同一 run 的绑定及由当前根、委托链与自身有效授权取交集所得的权限。单独挂接冲突、换根、旧激活、环境代次不符或根离线时停止新准入。根空闲仍可保持活身份。禁止从 cwd、继承环境、裸 ID 或上次缓存猜测归属。恢复后重新验证原生目录中每条创建边、当前路由和授权，不能把历史子会话当作新根。

**输入材料。** 用户授权的受信清单提供不可变版本、精确字节范围、受众、可转述范围、允许的模型路由和过期条件。初版只读清单中的固定快照，由宿主装载，不接受模型路径或 URL。成员获准看目录不等于持有原文。`open` 核验后返回片段，并把读取者、版本、区间和权限代次绑定到宿主凭证。重开同一片段可以复用持有记录，实际传输仍计入字节。版本不存在或内容已变不自动切换。读取记录只能说明宿主提供过该片段。

`Fragment` 描述宿主实际交付的 UTF-8 半开字节区间 `[start,end)`，满足 `0 ≤ start < end ≤ 快照字节数`，端点在字符边界。地址可复制，凭证仅由宿主保存。只有受控工具结果成功交付才获得对应范围的持有资格，整轮提交后才对外发布查阅事实。取消、被替换或只返回错误均不授予。`refs` 中每个区间必须被同一持有者在当前版本、当前授权代次的已交付范围完整覆盖，接收者仍需自己打开。若正文只给版本且声称整份材料，须持有完整版本。冻结可识别声明语法及拼接规则，先按字段区分地址、假说和声明，再对规范化后的完整声明复核。旧夹具的整份读取只覆盖一个特例。

`refs` 只指向已持有且准许对方获知的片段。首次邀请可不给引用，让成员自行查其可见目录。邀请过程中无法事先界定接收者范围时拒绝带受限内容的邀请。材料正文、日志、模型输出中的可识别声明和引用字段均用宿主统一的声明提取规则检查。对同一响应的分片、嵌套参数、跨字段及接收端会拼接的相邻消息做规范化检查，不靠模型自报。读过受限材料后，保守地令后续输出受所有已读材料受众的交集限制，包括结算和历史再送模型。首版仅载入容许本次 Session 所有日志读者及必要父级查看的内容，无法确定受众就不加载。不宣称能判定任意自然语言的真伪或阻止已获准读者记住内容。

### 4.2 DSH 绑定

| 位置 | 绑定和提交点 | 失败处理 |
|---|---|---|
| 激活 | 参照 `packages/bundle/web-app/presets/standard.patch.yml` 插入一个 `@deepseek-ai/dsh-agent-preset`，`config.id` 为 `autonomous-mesh`，`config.plugins` 为受控插件列表。该声明内部调用 `ctx.agentPresets.register`，只注册一次 | 已锁定的旧 Session 保持原 preset。卸载停止新准入并清理作用域。启动前核对依赖、实际工具清单与全局提示 |
| 看 | `exec.agent` 必须与 `ctx.agents.get(id)` 同一对象。用 `ctx.subagents.rootOf(caller)`、`listDescendants(root.id, signal)`、`capacityOf(caller)` 取事实，过滤后返回本次有效地址。调用者再次使用地址时重验同树与代次 | 名字解析可能回退成裸 ID。只接受能与本次获准目标核对的地址，过期或越权统一不可达。目录项不证明运行中 |
| 邀 | 调用 `ctx.subagents.startActivation({provider:'spawn', parent:caller, label, prompt, signal, maxDepth, delivery:'caller'})`。label 采用无敏感信息的宿主编号。prompt 是审查过的 ContentBlock 数组。省略 agentPreset 以加入父 preset 代次。先用 `ctx.subagents.resolveMaxDepth()` 取可信上限，与本地上限取小并显式传入，验证本地 spawn 不继承整段历史。持有返回的 childId、name、result、dispose | 有受理结果才显示创建。区分启动前取消与发布后停止。订阅 `subagent/start`、`subagent/end`，按原生运行标识配对，首轮 caller 免自动父级通知，主动回信仍用受控 send。冷恢复默认 parent，未受控时禁用冷唤醒。结算、释放及异步失败分别追踪 |
| 发 | 由 `resolveName(caller,name,signal)` 解析并再次比对获准 ID，`sendMessage(caller,id,blocks,{signal})` 返回 messageId。定位符是受限数据，收件方另行读取 | 区分受理前失败、受理、未知。`agent/inbox/claimed` 只说明收件箱被取走。模型能自然结束本轮，后续消息可再启动。建任务不会唤醒成员 |
| 读 | D2 对宿主清单副本验证版本和权限，D3 暂存待交付范围，D4 经宿主在发布点复核 grantEpoch 与预算，与结果一并提交 | 撤权、版本改变、读取超限时不返回正文。已经进入原生上下文的受限数据，撤权后阻止旧上下文继续发出，重新授权或新建干净会话 |
| 记 | 用 `ctx.agentTeams.isEnabled(caller)` 决定是否提供 `mesh_task`。`listTasks/getTask` 用于看板，`createTask` 传 subject、description，`updateTask` 传 taskId、expectedRevision、action 和改派时的 owner。服务参数为活 caller、请求和 signal | `TEAM_DISABLED` 隐去板操作。`TEAM_TASK_STALE_REVISION` 先重读。`TEAM_TASK_PERSISTENCE_UNCONFIRMED` 标为 unknown。`TEAM_STATE_CORRUPT` 停用板读写。只有根可改派，模型不能借工具扩权 |

板上只允许全树及所有原生历史、投影读者可见的内容，子成员加入也要复核。关板不删除既有任务或投影。原生操作在排队出队时查模式，已受理操作可继续。选择关板不能替代撤权，需在最终追加处检查模式及授权代次，无法保证则禁用板写入。`team/mode` 变化、子树恢复、根卸载时重算工具和提示，执行时再查模式。变更按原生 CAS 规则提交，不根据排队时间分派工作。无须为聊天建板或设置依赖。原生板即使按创建顺序返回，也不产生优先级。

### 4.3 整轮原子拒绝及所有出站通道

按 [T1](tasks.md) 给三份独立结论，完整时序和源码行号见 [审查](review.md)。判定以宿主事件、持久字节和实际对外字节为准。

**按观察者验证非干扰。** 固定公开输入、获准事实、策略、随机输入与外部调度，只改变该观察者无权获知的事实，其完整可观察结果必须不变。观察范围包括正文、工具参数、元数据、重放通过或拒绝、错误、重试、是否响应、顺序、延迟和超时。隐藏事实若能使重放从通过变为拒绝，即使拒绝只返回固定码也会泄露信息。

确需暴露某项判定时，须在授权策略和模型假设中预先列明接收者、可见判定及粒度。仅该判定可作为获准输入，仍须比较判定相同而隐藏内容不同的执行。未授权或无法隔离时关闭对应出口。[Lean 的非干扰证明](theory.md)未覆盖真实墙钟和资源争用。

**T1a · 原生时序反证。** 从用户输入已入队、尚未唤醒的状态开始。`turn/start` 与认领先于 `agent/pre-step`，`step/start` 先于请求，默认 checkpoint 在提供者派发前已刷新日志。`agent/assistant-stream` 的 start 先于取首块，随后逐块发布。`assistant/message` 和 `tool/call` 都早于工具 guard，失败、取消和重试也有落盘路径。`session/event` 是提交后通知，批量 append 不能撤回此前的写入。`agent/request-finish` 不能丢弃已发流和已提交尝试。

**T1b · 插件防泄露。** 在隔离 Profile 验证以下措施。即使未泄露载荷，只要仍有新帧、事件、步或持久痕迹，整轮原子性仍判失败。

1. 枚举最终模型可见指引、上下文和工具。`agent.ctx.tools.restrict` 只约束继承项，另核对本作用域定义身份、注册代次、PTC 及动态变化，用 `ctx.tools.guard` 防止额外执行。不得另露 `send_message`、`subagent_fork`、`team_task_*`、命令或外部工具。在独立组合中隔离 `dsh-tool-agent-team` 的工具和 `team:policy`，保留所需服务。检查自动注入的项目指令、原生委派提示及实际请求，不能改变其他 preset。
2. 在 [llm/stream](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/llm/llm/src/index.ts#L66-L79) 同时验证请求来源、`isAgentLoopRequest`、sessionId、活对象、授权路由和完整历史。循环请求保持冻结。辅助请求须独立绑定和准入，不能以缺标记为由跳过。校验实际适配器、内外层监听器、重试和最终请求扩展。
3. 有界收齐整次响应，逐项检查增量及合并内容、最终块、推理、所有工具参数、诊断和重放状态。任一声明未持有则整批拒绝，禁止执行前一个合法调用。缺 finish、闭块与增量矛盾、截断、取消、异常、超限均不释放前缀。不得把原始异常、cause、部分参数传给普通失败、额外请求或调试输出。首字延迟单报。
4. 启动前对所有 Mesh 历史与相关请求注册 `ctx.sessionLogDeepSeek.registerExclusion` 或隔离该提供者。该排除不覆盖归属头、反馈 OTel、标题、辅助请求和缓存。核验最终 HTTP 正文和头、反馈时的历史前缀、`agent/error`、`api-session/error`、`tools/result`、`subagent/end`、自动结算、历史重放和观察订阅。卸载与重启后仍须保护旧历史，不能证明的出口必须关闭。

**T1c · 宿主事务。** 这是上游需求。原生入口须在开轮、认领发布前建立私有工作副本，隔离步骤、计数、上下文、请求前 checkpoint、流、工具批次、收件箱、派生、父级结算和观察者。已读片段可在私有副本内供同轮后续受控推理使用，凭证与查阅事实仍须同提交或同丢弃。涉及向其他模型发出不能撤回的内容时，必须先有独立的有效出站授权。若多步依赖已经外发的消息或启动他人才能继续，不能保证整轮丢弃，该路径保持关闭。

在最终生效点将发件人、实际接收者、工作区、活代次、停止位、权限代次、完整载荷和限额置于同一提交决定中。任何跨 await 的准备都不延长授权。审查通过才发布，任一未持有声明只向调用现场返回 `evidence-not-owned`，策略缺失或失败返回 `custody-unavailable`。拒绝不分配持久 ID、不写回执或审计、不改变业务预算或步数、不投递、不派生、不触发补偿或重试。并行记录操作前后与整轮前后两套快照，不得删除原生事件、缩小比较面或用本地清理冒充原子性。

保留 [conformance 的全部通道](../../../conformance/index.mjs)。下表是宿主归类与故障注入矩阵，模型无需声明通道。既有通道均须真实走旧公开 API 的持有和未持有用例。新入口独立穿过同一语义的审查，禁用的旧动作不得伪造成功来充数。

| 既有宿主审查分类 | 新入口同时检查的载荷 |
|---|---|
| `start`、`spawn` | 初始目标、标题、邀请提示、材料索引、自动带入上下文 |
| `send.task`、`send.note`、`send.result` | 任务正文、定向消息、结果、收发件标识与引用 |
| `status.review`、`status.claim`、`status.rewire` | 查看反馈、任务版本与归属、改派目标、联系元数据 |
| `finish.node`、`finish.network` | 子代理结算、诊断、最终答复及中止时的内容 |
| `propose`、`vote`、`renew`、`publish` | 提议、意见、修订中的文本与引用、材料展示和公开视图。前几项只属消息语义，无专用流程 |

额外逐个测试能力发现、读取返回、流、遥测、缓存、恢复、错误和 Sidebar 序列化。比对真实出口的字节和状态，单测一个谓词不构成覆盖。

### 4.4 并发、回执与停止

[资源模型](theory.md)要求稳定键占用与实际受理原子生效或具备等价保证。验收逐键统计跨恢复的实际生效次数（≤ 1），逐根统计停止屏障后新增工作数（0）。在途可继续结算，静默后旧 run 的生效序列、在途集合和结算用量均须不变。此安全性不保证限时停机。

- **预算**。每根共享可信账本，始终满足 `已用 + 在途预留 + 本次上界 ≤ 硬限额`。同时限制驻留、派生、并行模型数、请求、token、字节和墙钟时间。原生 `capacityOf` 是观测值，原生执行槽位预留也不涵盖所有派发。标题、压缩、重试、冷恢复和辅助调用要么禁用，要么逐次验证路由、保守输入上界和可强制的输出上限。每次物理派发前预留，已确认用量才返差额，未知保留上界。降配低于在途时封锁新准入并处理在途，禁止伪报合规。
- **拒绝与真实消耗**。区分模型请求前的资源准入和响应所提操作的业务准入。首个获准请求已发生的物理消耗必须在独立资源上限和基准中计入，拒绝不能返还实际消耗。T1 单响应负例只允许一个原始模型请求，多步夹具按预先列明的必要请求计量。两者均要求拒绝本身零额外派发、零业务扣步。整轮快照仍检查计量和所有持久写入。若计费或重启防超支必须在拒绝轮新增宿主持久记录，整轮门槛未达，保留冲突并禁用，不能豁免该记录。
- **恢复键**。拟在单进程独占根下用独立 SQLite 文件验证本地事务，禁扩展加载，避免持锁等待 I/O。唯一键为工作区、根、run、调用 Session、宿主跨恢复稳定的请求身份和批内序号。记录规范化指纹与最小回执。模型 callId、临时 attemptId、激活代次或内容相同均不能单独标识重放。同键同内容须先重验当前查看权才返已存状态，不同内容拒绝。恢复缺少稳定身份或可信受理证据时保持 unknown，禁止自动重发。
- **跨系统提交**。准备阶段只持有可丢弃的预留，不能先写 pending 再检查凭证。宿主须在收件、激活、板追加和工具结果发布的实际生效点保证与授权决定一致。撤权先发生则零效果，受理先发生则保留受理事实并截断后续未授权读取、历史再送和唤醒。只有已不可因授权失败而拒绝的操作才允许持久 pending。区分现场受理和可恢复确认。原生 ID 可证明本次收件箱现场受理，不能单独证明持久性。只有同一操作的可信持久受理证明才将 Receipt.state 置为 accepted。能证明未生效才标 failed 并释放预留。崩溃、丢回执、仅有 ID 或 flush 未确认时将未决状态保留为 unknown，补齐持久证明后才升级。可见任务版本不能证明落盘，本地事务不能承诺跨系统恰好一次。
- **主动收缩**。根自然结束、单轮取消、全树停止分别处理。原生 cancel 可保留 inbox，`interrupt` 只发中断。可信整树停止先将 run 标为 requested 并封锁新准入，向根与在途工作传播取消，再对精确活根执行 `ctx.subagents.drainDescendants([root])` 并核对派生和清理结果。该封锁持续到该根实例注销。单独隔离收尾注入、已接收消息、浏览器 `subagent.prompt`、恢复和新根代次，禁止绕开受控入口。确认无在途且旧 run 不可重启才标 settled。失败或重启状态不明时封闭并显示 unknown，保留安全查收和停机能力。
- **外部效果**。首版拒绝文件写入和外部提交。未来若开放，必须具备操作级用户授权、资源版本或隔离、可信回执和失联核对能力。无法判定的请求不得自动重试。普通消息、任务所有权和模型认为“可安全重做”均无法代替这些条件。

### 4.5 Sidebar 与 DSH 原生读取

使用 [Typert 的资源声明形式](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/experimental/read-aloud/src/index.ts#L112) 为拟建 `meshObserver.snapshot` 声明 `session: target => target.sessionId`。生成 host/client 两面绑定，验证远程策略及序列化。以真实 `ctx.invocation.peer.principal` 和 Session 授权为准。[principalOf](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/typert/protocol/src/principal.ts) 对 owner 与无调用上下文均可能返回 undefined，禁止据此授予 owner。首版只给明确验证的本机 owner 展示。要求存在 invocation、显式 owner、可信连接来源和当前登录代次，拒绝非 owner、来源不明及远程或 API owner。API、令牌登录和远程连接也能获得 owner，禁止用客户端自报本地或仅用 principal.kind 放行。缺少可信本机证明时关闭端点。对根、目标会话、联系双方和材料重新授权后再投影，分页计数也在过滤之后计算。游标须绑定登录、工作区、根、run、会话、授权代次和快照版本。撤权使订阅、游标、行和缓存同时失效，返回前复核。不可用时不返回上次用户的缓存。

```ts
ctx.inject(['betterSidebar'], scope => {
  scope.effect(() => scope.betterSidebar.registerTab({
    id: 'dsh-atn:mesh', title: '协作', single: true, component: MeshTab,
  }))
})
```

这是客户端接线草图，另声明客户端对 `sessions` 及生成的只读 Remote 的依赖。类型从 `dsh-better-sidebar/client/service` 引入，tab 使用小写 `component`。`features.includes('agentCardBadges')` 时才可额外挂 `registerAgentCardBadge({id, Component})`，大写 Component 只收 sessionId，缺少可信快照时不显示。禁用或热重挂时注销，重复 id 视为错误，不替换他人注册项。宿主侧不依赖 betterSidebar。

使用 `TabComponentProps.scope.sessionId` 定位，`visible` 为假取消请求。`ctx.sessions.list.getSnapshot().projectionsBySession` 的 `values.agentTeam` 和每个父级 `values.subagentCatalog` 仅用于原生状态提示与失效通知，不能推导私信边、用户权限或已读。Mesh 行只来自受控 snapshot。可见时按宿主变更、手动刷新和低频兜底刷新读取。每个响应须匹配当前登录代次、会话、请求序号和服务端 epoch，旧 revision 不覆盖新值。换会话、连接、授权或工作区时清空并重新取首屏，断线无法确认权限即隐藏，注销时取消订阅和计时器。面板不发送操作、不触发模型调用。

## 5. 测试入口与验证命令

以下 PowerShell 片段在仓库根运行，依赖已检出的两个上游和可解析的 semver。本次验证使用 Node 24.19.0 与 semver 7.8.6。六项投影断言只使用合成快照，六项清单断言只验证版本与范围。

```powershell
@'
import {getDshRuntimeVersion,evaluatePluginCompatibility} from './upstream/deepseek-harness/packages/boot/app-boot/src/plugin-compatibility.ts'
import semver from 'semver'
import sidebar from './upstream/DSH-better-sidebar/package.json' with {type:'json'}
import assert from 'node:assert/strict'
import {teamProjectionOf} from './upstream/DSH-better-sidebar/src/client/tasks/team-projection.ts'
import {subagentCatalogs} from './upstream/DSH-better-sidebar/src/client/tasks/subagent-catalog.ts'
const root={state:'idle',values:{}}
const p={r:root}
assert.equal(teamProjectionOf(p,'r'), undefined)
assert.equal(subagentCatalogs(p).r.state,'loading')
root.values={agentTeam:{enabled:false,tasks:[]},subagentCatalog:[{id:'a'}]}
assert.equal(teamProjectionOf(p,'r'), undefined)
assert.equal(subagentCatalogs(p).r.state,'ready')
root.values.agentTeam={enabled:true,tasks:[],failure:'fixture'}
assert.equal(teamProjectionOf(p,'r').failure,'fixture')
assert.equal(subagentCatalogs(p).r.entries[0].id,'a')
console.log('six projection checks ok')
const v=getDshRuntimeVersion()
assert.equal(v,'0.4.0-alpha.1')
assert.equal(sidebar.version,'0.36.0')
assert.equal(evaluatePluginCompatibility(sidebar),undefined)
assert.equal(evaluatePluginCompatibility(sidebar,{},'0.4.0').exempted,false)
assert.equal(semver.satisfies(v,sidebar.engines.dsh),false)
assert.equal(semver.satisfies(v,sidebar.peerDependencies['@deepseek-ai/dsh-agent'],{includePrerelease:true}),false)
console.log('six manifest checks ok')
'@ | node --input-type=module
```

[T1 夹具](../../../tests/integration/mesh/admission.test.ts) 已有红灯提交，运行条件和未覆盖的组合见 [tasks.md](tasks.md)。下列为旧保护回归入口，不能由此推断新方案通过。

```powershell
node --import tsx/esm --test tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts
npm run typecheck
npm test
npm run test:client
npm run build
```

新切片、真实挂载、拒绝快照、红灯提交约定与基准的精确入口见 [tasks.md](tasks.md)。已有 `npm run verify:sidebar` 受旧白名单约束，`npm run smoke:profile` 面向旧产品。二者不能签署本组合验收。
