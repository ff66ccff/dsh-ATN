Status: draft (2026-12-25)

# 自治协作技术规格

## 1. 目标与边界

实现一个可独立启停的 DSH preset `autonomous-mesh`，提供[五个操作](design.md)、受控原物读取和 Better Sidebar 只读视图。沿用 DSH 的 Agent、Session、子代理激活、收件箱与可选 Team 任务板。新增数据限于授权材料索引、读取凭证、操作回执、预算和停止状态。没有第二套成员库、任务图、角色表或工作队列。

本稿所有 `mesh_*`、`meshObserver`、专用配置、路径和测试均为**拟新增**。原生符号锚定[调研](research.md)中的 DSH `e018ed8b99`、Sidebar `3116c5f3`。目标为单宿主、同根、本地 spawn、只读固定材料集。外部写入、任意 shell、任意网络、跨根、自动发布和迁移旧运行记录均不开放。不能满足下面的保护条件时该组合禁止启用。其余 preset 保持原行为。

**非功能约束**

- 所有可见输出都经过接收者范围检查。对未持有的凭证声明返回 `evidence-not-owned`，拒绝原子性按第 4.3 节逐层测量。不可把只读视图当作授权边界。
- 每根硬限额由可信配置给定。至少约束同时驻留子代理、总启动数、模型请求数、累计 token、单响应字节、连续运行时长及读出字节。子树、恢复、重试共享额度。无法实施某个要求的硬限额时拒绝启动。
- 新增常驻协作指引仅用设计稿中的两句。建议第一版指引 ≤ 256 UTF-8 字节，五个工具的规范化 schema 总计 ≤ 4096 字节。按实际模型请求再报告含原生提示、动态内容和工具历史的总大小。超出先去重，调整门槛须有对照数据。
- 旧 `tests/integration/fixed-context.test.ts` 的 8 工具 7,956 字节（6,119 + 1,837）和关闭 substrate 的 5,910 字节继续保留。新 preset 单列 Team 开/关两组精确快照，模型面变更必须与闸门测试同步提交。以上新增数值是实验预算，尚未测得。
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

### 4.1 模型输入与宿主来源

```ts
type Ref = { id: string, version: string }
type Call =
  | { op: 'look', view: 'peers' | 'materials' | 'tasks' | 'receipt', key?: string, cursor?: string }
  | { op: 'invite', question: string, refs?: Ref[] }
  | { op: 'send', to: string, text: string, refs?: Ref[] }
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

`op` 由工具名映射，模型不重复填写。`VisibleRow` 只含获准的操作类型、同根成员别名、时间、显示状态、可选材料别名与版本，禁止原始正文、异常、凭证或路径。实际 wire 按判别联合收窄。收件回执仅供参与者和获准查看者，`look(receipt)` 必须给 key。材料分页按版本与范围返回 `nextOffset`，使用 UTF-8 字节边界。首版建议每页 20 行、每次读 ≤ 8 KiB、每条消息 ≤ 4 KiB、每次 ≤ 4 个引用。未知字段、越界数值、非法编码和不透明游标错域在操作前拒绝。

`look(materials)` 返回可请求的定位符，`open.ref` 是请求读取的地址。两者均不表达已持有。只有宿主确认当前成员取得对应版本和片段后，才可用 `refs` 附件或正文中的来源声明引用该片段。输入工具的字段语义由宿主固定，禁止利用地址字段夹带声明。在已读范围外的具体引文也按未持有处理。

`Actor` 由适配器在每次调用从活对象和受信配置重建。`generation` 标识当前激活，`runId` 标识本次整树协作，两者都由宿主产生。禁止模型填写 actor、权限、预算、审批结果或发送者。使用 [0.4 工作区身份](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/docs/upgrade-guide/v0.4.0-alpha.1/workspace-identity-by-id/guide.md) 的 workspaceId，目录、标题和显示名都可重复。环境资源变化或撤权使 grantEpoch 失效。首版无法绑定工作区时不开放材料和协作，禁止从 cwd 猜测归属。

**输入材料。** 用户授权的受信清单提供不可变版本、精确字节范围、受众、可转述范围、允许的模型路由和过期条件。初版只读清单中的固定快照，由宿主装载，不接受模型路径或 URL。成员获准看目录不等于持有原文。`open` 核验后返回片段，并把读取者、版本、区间和权限代次绑定到宿主凭证。重开同一片段可以复用持有记录，实际传输仍计入字节。版本不存在或内容已变不自动切换。读取记录只能说明宿主提供过该片段。

`refs` 只指向已持有且准许对方获知的版本。首次邀请可不给引用，让成员自行查其可见目录。邀请过程中无法事先界定接收者范围时拒绝带受限内容的邀请。材料正文、日志、模型输出中的可识别声明和引用字段均用宿主统一的声明提取规则检查。对同一响应的分片、嵌套参数和跨字段拼接做规范化检查，不靠模型自报。读过受限材料后，保守地令后续输出受所有已读材料受众的交集限制，包括结算和历史再送模型。首版仅载入容许本次 Session 所有日志读者及必要父级查看的内容，无法确定受众就不加载。不宣称能判定任意自然语言的真伪或阻止已获准读者记住内容。

### 4.2 DSH 绑定

| 位置 | 绑定和提交点 | 失败处理 |
|---|---|---|
| 激活 | 参照 `packages/bundle/web-app/presets/standard.patch.yml` 插入一个 `@deepseek-ai/dsh-agent-preset`，`config.id` 为 `autonomous-mesh`，`config.plugins` 为受控插件列表。该声明内部调用 `ctx.agentPresets.register`，只注册一次 | 已锁定的旧 Session 保持原 preset。卸载停止新准入并清理作用域。启动前核对依赖、实际工具清单与全局提示 |
| 看 | `exec.agent` 必须与 `ctx.agents.get(id)` 同一对象。用 `ctx.subagents.rootOf(caller)`、`listDescendants(root.id, signal)`、`capacityOf(caller)` 取事实，过滤后返回本次有效地址。调用者再次使用地址时重验同树与代次 | 名字解析可能回退成裸 ID。只接受能与本次获准目标核对的地址，过期或越权统一不可达。目录项不证明运行中 |
| 邀 | 调用 `ctx.subagents.startActivation({provider:'spawn', parent:caller, label, prompt, signal, delivery:'parent'})`。label 采用无敏感信息的宿主编号。prompt 是审查过的 ContentBlock 数组。省略 agentPreset 以加入父 preset 代次，核对实际 provider、深度限制与继承权限。持有返回的 childId、name、result、dispose | 有受理结果才显示创建。区分启动前取消与发布后停止。订阅 `subagent/start`、`subagent/end`，按原生运行标识配对，结算和释放分别追踪。所有激活异步失败都要收敛 |
| 发 | 由 `resolveName(caller,name,signal)` 解析并再次比对获准 ID，`sendMessage(caller,id,blocks,{signal})` 返回 messageId。定位符是受限数据，收件方另行读取 | 区分受理前失败、受理、未知。`agent/inbox/claimed` 只说明收件箱被取走。模型能自然结束本轮，后续消息可再启动。建任务不会唤醒成员 |
| 读 | D2 对宿主清单副本验证版本和权限，由 D3 原子提交读取记录，D4 返回有限片段。入口和返回前分别复核 grantEpoch 与预算 | 撤权、版本改变、读取超限时不返回正文。已经进入原生上下文的受限数据，撤权后阻止旧上下文继续发出，重新授权或新建干净会话 |
| 记 | 用 `ctx.agentTeams.isEnabled(caller)` 决定是否提供 `mesh_task`。`listTasks/getTask` 用于看板，`createTask` 传 subject、description，`updateTask` 传 taskId、expectedRevision、action 和改派时的 owner。服务参数为活 caller、请求和 signal | `TEAM_DISABLED` 隐去板操作。`TEAM_TASK_STALE_REVISION` 先重读。`TEAM_TASK_PERSISTENCE_UNCONFIRMED` 标为 unknown。`TEAM_STATE_CORRUPT` 停用板读写。只有根可改派，模型不能借工具扩权 |

板上只允许全树及相应投影读者可见的内容，子成员加入也要复核。`team/mode` 变化、子树恢复、根卸载时重算工具和提示，执行时再查模式。变更按原生 CAS 规则提交，不根据排队时间分派工作。无须为聊天建板或设置依赖。原生板即使按创建顺序返回，也不产生优先级。

### 4.3 出站顺序是上线前置实验

**最先尝试推翻的假设**是插件能在原生输出进入流、Session、工具、父级和观察者之前完成审查。[DSH 循环](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/agent-loop/src/agent.ts#L339-L381) 在拿到回答前就记录 `step/start`。成功响应也先入日志再执行工具。因此以下是拟验证方案，未声称已有插件钩子可以提供完整事务。

1. 在独立 Profile 枚举已安装能力。`agent.ctx.tools.restrict` 约束继承工具，对本作用域自注册项不够。只挂五项自有入口，用 `ctx.tools.guard` 复核定义身份与调用代次并拒绝旁路。不得另露 `send_message`、`subagent_fork`、`team_task_*`、PTC、命令执行或外部工具。检查 base 自带的 Team policy 和动态注册，必要时在独立组合中去掉 `dsh-tool-agent-team`，保留服务。不能影响其他 preset。
2. 在模型请求发出前验证接收路由与全部输入，涵盖恢复的历史、工具结果、重试与辅助请求。候选拦截点为 [llm/stream](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/llm/llm/src/index.ts#L66-L79)。核验 `isAgentLoopRequest`、sessionId、精确活对象以及监听器顺序。只读冻结请求。对没有可信绑定的相关调用拒绝。禁止记录未审原始流。
3. 单次回答先在有界内存中收齐，检查所有文本、工具调用、引用、诊断、重放状态和各自接收方。任一未持有声明使整个响应在第一块外发前失败，已缓存内容销毁。超限、截断、异常、取消同样不释放半截。禁止将错误原文、部分文本或未审参数写回普通失败结果。测试外层重试器、跟踪器、取消时的 interruptedBlocks 和自动结算。该取舍增加首字延迟，基准单报。
4. 业务操作提交前同一原子段内校验身份、当前代次、停止、权限、完整载荷和限额。未持有声明一律 `evidence-not-owned`，策略缺失或失败一律 `custody-unavailable`。拒绝不得分配持久 ID、写回执或审计、改变预算或步数、投递、启动子代理或引发额外模型调用。只在调用现场给固定错误码。所有跨 await 的操作在最终生效点重验，缺少可用的原生生效前检查则该路径保持关闭。
5. 分别比对拒绝前后操作快照与整轮宿主快照。完整核查包括 Session 事件序列、流、工具结果、收件箱、计费、步数和日志。**若宿主已记步或留下持久痕迹，整轮原子性判失败**。不能扣掉原生步骤重新定义通过。向上游提出在步骤、流和工具发布前暂存并整体提交或丢弃的接口需求，连同父级结算与调试出口一起验。真实提供方已经收取的费用不可倒销，单列实际花费。缺少所需保证时只做隔离测试，不启用生产 Mesh。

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

- **预算**。同一根使用一个可信原子账本。预留前满足 `已用 + 在途预留 + 本次上界 ≤ 硬限额`。保留已获准操作的查收和停机能力，不能靠轮询续命。模型以保守输入上界和实际强制的最大输出预留，每个重试重新检查。占用直到真实结算，再返还差额。计量未知保留上界。原生 running 是观测值，不可拿它代替原子预留。启动、驻留、停止和冷恢复都受限。超限返回剩余能力，模型决定改做什么。
- **持久化**。首版单进程独占根，使用宿主支持持久事务的本地存储适配器，拟用 [Node 内置 SQLite](https://nodejs.org/api/sqlite.html) 的 `DatabaseSync` 的独立文件做首个验证，禁用扩展加载。事务中禁止网络等待，控制单次写入和锁等待时长。按工作区、根、run、调用者、原生稳定调用 ID 建唯一键，记录规范化请求指纹与最小回执。相同键相同内容返回已存状态，内容不同拒绝。运行代次用于鉴权，不能通过换代次绕过去重。恢复时若无法确认原调用 ID 的稳定性，保留未知，禁止自动重发。
- **跨系统提交**。通过审查后，在一个本地事务内存 pending 和额度预留，再调用 DSH，取得受理 ID 后提交 accepted。能证明未生效的失败才标 failed 并释放预留。中间崩溃或信号丢失转 unknown。在调用 DSH 前禁止提交仍可因凭证缺失而失败的操作。若准入和宿主受理间无法保证授权稳定，须提供同一提交点的宿主支持，不能先写 pending 再用补偿满足拒绝原子性。用已知 childId、收件 ID、任务及版本对账，只有可证明同一操作的回执才能升级。读到可见任务不证明 flush 成功。没有可查询回执时保持未知。不得声称本地事务能让远端恰好执行一次。
- **主动收缩**。普通结束交由原生完成，空闲与销毁分开统计。用户停止通过可信宿主事件将 run 改为 requested 并封锁新准入，向在途请求传递 abort，按持有的 activation 调用 dispose，追踪所有后代和已接受消息的可能唤醒。`interrupt` 仅请求中断。确认无在途、无可重启的旧代次才标 settled。进程重启默认封闭，未能证明状态显示 unknown。宿主普通停止能否可靠映射整树关闭须实测。
- **外部效果**。首版拒绝文件写入和外部提交。未来若开放，必须具备操作级用户授权、资源版本或隔离、可信回执和失联核对能力。无法判定的请求不得自动重试。普通消息、任务所有权和模型认为“可安全重做”均无法代替这些条件。

### 4.5 Sidebar 与 DSH 原生读取

使用 [Typert 的资源声明形式](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/experimental/read-aloud/src/index.ts#L112) 为拟建 `meshObserver.snapshot` 声明 `session: target => target.sessionId`。生成 host/client 两面绑定，验证远程策略及序列化。以真实 `ctx.invocation.peer.principal` 和 Session 授权为准。[principalOf](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/typert/protocol/src/principal.ts) 对 owner 与无调用上下文均可能返回 undefined，禁止据此授予 owner。首版只给明确验证的本地 owner 展示，非 owner 与缺少身份均拒绝。对每个端点和材料重新授权后再投影，分页计数也在过滤之后计算。不可用时不返回上次用户的缓存。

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

现有保护回归入口如下。仅在对应测试与环境就绪后运行，不能由此推断新方案通过。

```powershell
node --import tsx/esm --test tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts
npm run typecheck
npm test
npm run test:client
npm run build
```

新切片、真实挂载、拒绝快照、红灯提交约定与基准的精确入口见 [tasks.md](tasks.md)。已有 `npm run verify:sidebar` 受旧白名单约束，`npm run smoke:profile` 面向旧产品。二者不能签署本组合验收。
