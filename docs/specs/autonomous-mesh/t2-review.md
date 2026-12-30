Status: draft (2026-12-25)

# T2 原生同伴通信与授权独立审查

**结论为阻塞。保留实验分支和三个红灯，禁止启用生产 Mesh preset。** DSH 0.4.0-alpha.1 实际完成了同树委派、定向通信和进程内冷恢复。当前 13 项中通过 10 项，其中 3 项是原生对照，7 项是接入适配器后的用例。按最初提交的断言复跑当前实现，只通过 9 项。现有证据不足以签收 [T2 验收计划](tasks.md#L44) 或 [规格第 4 节](spec.md#L45) 的授权与原子性要求。

[原报告](t2-report.md#L78) 将三项失败全部归为宿主阻塞，归因过宽。插件可以传播撤权信号，也能阻断向模型提供者再次派发。两项措施都不能撤回此前已经发布的宿主事件。整轮隔离、激活和入箱联合提交、受控历史重建仍需上游保证。本审查单独记录更正，保留原报告和历史交接记录。

## 1. 基线与复现

主工作树 `E:\dsh-ATN`，分支 `feat/autonomous-mesh`，审查时本地和远端均为 `3918dfe3b0514eb5b9899d4a367cf4d234a1c50f`，工作树干净。对比范围 `642e9e0..3918dfe`。下表两列提交分别来自 [原交接单](../../../HANDOFF.md#L37) 记录的 `feat/mesh-t2` 和主线，逐对核对 `git patch-id --stable` 相同。主线还有其他基线改动，不能据此推断整棵树相同。

| 内容 | 原分支 | 主线 |
|---|---|---|
| 红灯夹具、依赖和断言 | `be9ae24` | `5f0567e` |
| 适配器、入口导出、夹具绑定、错误码断言和报告 | `09366e3` | `a4b894b` |
| 交接说明 | `4d02f42` | `3918dfe` |

Windows、PowerShell、Node `24.19.0`、npm `11.17.0`。根项目解析 DSH `0.2.3-alpha.4`。[独立测试包](../../../tests/integration/mesh/package.json) 的 [锁文件](../../../tests/integration/mesh/package-lock.json) Git 对象为 `596883e68c14cd96075f2cf6e28b47bc54eb991c`。复用已装依赖，`npm ls --all --prefix tests/integration/mesh` 退出 0。按夹具入口解析的 agent、agent-loop、subagent、session-query 和 subagent-spawn-in-process 均来自夹具自己的 `node_modules`，版本 `0.4.0-alpha.1`。

[内核夹具](../../../tests/integration/mesh/kernel.ts#L87) 只显式断言 agent-loop 版本。夹具未装载 WorkspaceRegistry，从该目录单独解析 `dsh-workspace` 会回落到根项目的旧版。不能用依赖树检查成功推断真实工作区服务已接入。新检出在根项目依赖就绪后还需 `npm ci --ignore-scripts --prefix tests/integration/mesh`。本次没有重新安装或修改锁文件。

本次执行 npm 发布包。以下 DSH 行号相对本地上游 `e018ed8b99eca2bef24dcd5299146e4e9ab002c4` 的 `packages/`。`child/` 指 `subagent/subagent/src/`。该目录的 `manager.ts`、`index.ts`、`lifecycle.ts`、`child-agent.ts` 和 `core/agent-loop/src/agent.ts`、`llm/llm/src/index.ts` 与夹具安装包随附源码在归一换行后相同。

### 复跑入口与分母

从主工作树根执行。第一条测试命令收集完整 T2，预期退出 1。后三个筛选分别核对原生对照、其余绿色用例和两者并集。原报告未给聚焦命令，下列并集是本次显式重建的筛选，不能用于完整验收。

```powershell
$files = @('tests/integration/mesh/peers.test.ts', 'tests/integration/mesh/recovery.test.ts')
node --import tsx/esm --test @files
node --import tsx/esm --test --test-name-pattern='native control' @files
node --import tsx/esm --test --test-name-pattern='^T2 (accepted|unread|relay|denied|same cwd|revoke |again )' @files
node --import tsx/esm --test --test-name-pattern='^T2 (native control|accepted|unread|relay|denied|same cwd|revoke |again )' @files
node --import tsx/esm --test tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts
node ./node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
node ./node_modules/typescript/bin/tsc -p tsconfig.client-test.json --noEmit
git diff --check 642e9e0..3918dfe
```

| 证据 | 实测 | 解释 |
|---|---|---|
| `5f0567e` 原始红灯 | 13 项，3 过、10 败，0 跳过 | 三个 native control 通过，其余均为行为断言失败。这里的 3 和 10 分别是通过数和失败数 |
| `3918dfe` 完整 T2 | 13 项，10 过、3 败，0 跳过、0 取消 | 两文件合计，未计入 T1 的 `admission.test.ts` |
| 当前实现配原始断言 | 13 项，9 过、4 败 | 多出的失败为 `denied`，详见第 4 节 |
| 当前按名筛选 | 3/3、7/7、并集 10/10 | 三组有重叠。完整 T2 排除原生对照后为 **7/10**，不能写成独立策略 10/10 |
| [fixed-context](../../../tests/integration/fixed-context.test.ts#L11) 与 [information-boundary](../../../tests/integration/information-boundary.test.ts#L64) | 29/29 | 9 个顶层用例、14 条出站通道子用例、6 个字段子用例。保护旧 ATN，未验证 Mesh 接入这 14 条通道 |
| 类型与空白检查 | 两套 TypeScript 检查和 `git diff --check` 通过 | 对照 [脚本](../../../package.json#L66) 执行无输出检查，主配置包含 Mesh 测试。类型通过不能替代运行时验证 |
| 构建交叉核对 | TypeScript 248 个输出和客户端 1 个输出与现有 `lib/` 对应文件逐字节一致 | 依照 `tsconfig.build.json` 在内存 emit，按 [客户端构建配置](../../../scripts/build-client.mjs) 设置 `write: false`，零诊断、零差异。原报告记录 `npm run build` 通过。本次未执行会删除并重建 `lib/` 的完整脚本，未验证清理或打包 |

两次历史对照均在内存读取 Git 对象，沿用本机夹具依赖，不切换工作树。首次用 `git show 5f0567e:<路径>` 读取 `kernel.ts`、`peer-kernel.ts`、`peers.test.ts`、`recovery.test.ts`，通过 Node `registerHooks` 在原模块 URL 加载，交给 `node:test`。第二次只加载旧 `peers.test.ts`，使用当前夹具和实现，`recovery.test.ts` 自红灯提交后无差异。第二次最初用 strip-only 加载时无法处理构造器参数属性，改用 `--experimental-transform-types` 后收集完整 13 项。加载失败不计行为结果。

## 2. 十项绿灯实际覆盖了什么

[host 和 Script](../../../tests/integration/mesh/kernel.ts#L49) 逐例创建 Cordis Context、临时目录和 JSONL 后端，装载真实 AgentLoop、工具注册器、Session、Subagents 和 Team 服务。[play](../../../tests/integration/mesh/peer-kernel.ts#L46) 增加原生 SessionQuery 点读和进程内 spawn，关闭搜索索引。模型适配器按脚本发出工具调用，经真实循环进入测试注册的三个工具。测试没有直接调用私有调度器。

[工具绑定](../../../tests/integration/mesh/peer-kernel.ts#L104) 的原生分支直接调用 `ctx.subagents.startActivation`、`resolveName`、`sendMessage`，适配器分支先经 `MeshRuntime` 再调用同一组公开服务。读取材料始终来自合成数据。原生对照直接返回正文，策略分支使用内存 Map、Set 和单个 AbortController。受众、工作区、撤权和回复脚本均由夹具提供，拒绝时可以在原生发送前结束。

| 用例名或唯一前缀 | 实际经过的路径及断言 | 证据边界 |
|---|---|---|
| [native control — spawn](../../../tests/integration/mesh/peers.test.ts#L42) | R 邀 A、B，B 发 A，A 邀 C，C 发 B，B 回 R。创建深度 1、1、2，逐条核对直接消息、收件 ID 和结算 | Team 关闭，未见根代投、整段历史或样本私密标记跨成员复制。未证明任意内容隔离 |
| [native control — cold A](../../../tests/integration/mesh/recovery.test.ts#L5) | A 结束后再接收 B 消息，同 Session、不同激活 runId，后续路线完成 | 原生进程内冷恢复。没有重启宿主，也没有单独的适配器冷恢复成功对照 |
| [native control — raw id](../../../tests/integration/mesh/recovery.test.ts#L14) | 另一根的裸 ID 未收到消息。只留下两条初始邀请，B 收到原生错误 | 实测提示目标缺少可恢复状态，含目标 ID。断言只要求 B 有错误，未区分恢复失败与跨树鉴权拒绝 |
| [accepted and opened](../../../tests/integration/mesh/peers.test.ts#L51) | 适配器走完同一路线。B 先读，A 先见指针、再读、再邀 C。记录 2 个 opened 和 3 个 accepted | `presentationMeta` 从参数或返回值重建，丢弃运行时返回的 meta。没有独立 invited 回执。采纳是 B 的脚本文字 |
| [unread](../../../tests/integration/mesh/peers.test.ts#L66) | B 未读就发送，工具报 `evidence-not-owned`，B 无直接投递、无受理 meta | 插件在原生发送前拒绝，仍有步骤、错误结果和自动结算 |
| [relay](../../../tests/integration/mesh/peers.test.ts#L66) | B 已读并真实投递指针，A 未打开即转发被拒 | 验证指针不自动授予整份材料的凭证，未测片段或跨字段声明 |
| [denied](../../../tests/integration/mesh/peers.test.ts#L66) | B 已读，夹具将 A 排除出受众，受限引用未投递 | 判定来自夹具 `canShare`。原始错误码断言有变更 |
| [same cwd](../../../tests/integration/mesh/recovery.test.ts#L20) | 两根 cwd 相同，第二根加入读取受众，手工映射为 w2，其读取 w1 材料失败 | 仅启动第二根读取，零子代理。没有同名成员、跨工作区发送或真实工作区挂接 |
| [revoke](../../../tests/integration/mesh/recovery.test.ts#L27) | B → A 已入箱后撤权，A 首次打开失败，无新增查阅回执 | 现场受理保留。没有证明受理前撤权或阻止后续唤醒 |
| [again](../../../tests/integration/mesh/recovery.test.ts#L27) | A 已读一次，撤权后第二次打开失败，没有第二条查阅回执 | 后续请求仍可含旧正文。没有换代重授或旧凭证失效证据 |

[通用断言](../../../tests/integration/mesh/peer-kernel.ts#L262) 等待树静止并 flush，核对启动与结束的运行 ID、每条直接消息恰好被认领一次、Team 关闭且无任务和 Team 事件。认领不证明模型已读、采纳或持久确认。`checkRoute` 对指定样本做内容检查，不能推出所有日志、错误和观察者均无泄露。

## 3. P0 · 生产启用前必须解决

### 3.1 插件能先收紧的授权边界

1. **完整载荷和受众。** [invite](../../../src/mesh/runtime.ts#L55) 只检查调用者当前有效及取消信号。[send](../../../src/mesh/runtime.ts#L89) 在解析目标后检查双方有效性，只有遍历 `refs` 时才调用 `canShare`。运行时没有独立的同工作区检查，正文、邀请问题和读后输出未统一审查。插件应按可信材料清单校验所有可识别声明和实际接收者，对已读材料取受众交集。无法确定模型、子级、必要父级和日志读者权限时拒绝加载或发送。不能以脚本没有携带敏感正文作为证明。
2. **身份与工作区。** [MeshActor](../../../src/mesh/runtime.ts#L10) 仅含 id、workspaceId 和 grantEpoch。[夹具](../../../tests/integration/mesh/peer-kernel.ts#L70) 启动子级时固定为 w1，调用者缺失映射时也回退 w1。`isCurrent` 只检查全局授权开关。原生 `child/index.ts:249–262`、`child/manager.ts:531–550,589–640` 已检查活父级、活根和创建链，但未提供 Mesh 的工作区与材料授权。插件须从活对象、`rootOf(caller)` 和 `workspaceRegistry.resolveBySession(root.id)?.id` 取得可信归属，绑定整树 run、激活代次、Session 和授权代次，核对委托链与子级独立挂接，缺失或冲突即拒绝。冷恢复重新核对，不沿用旧对象或仅按名称放行。
3. **阅读凭证。** [open 和 hasRead](../../../src/mesh/runtime.ts#L64) 在工具结果交付之前就写入进程内 Map。外键只有 actor.id，内键拼接 `id@version`，没有无歧义编码、授权代次、范围或失效清理。换代后不能证明旧记录仍归当前持有者，进程重启又会失去记录。使用结构化身份、不可变版本和完整覆盖的 UTF-8 字节区间。插件暂存待交付事实，宿主在实际交付和整轮提交时确认，取消、替换、错误或撤权后不得产生有效凭证。
4. **父级与自动输出。** [两条邀请路径](../../../tests/integration/mesh/peer-kernel.ts#L108) 都选择 `delivery: 'parent'`，与规格第 4.2 节首次邀请使用 `caller` 的方案不同。原生 `child/manager.ts:427–438,1301–1337` 会加入结果提示并可自动向父级结算，`subagent/end` 也可能带末条输出。插件先限制首次交付、复核父级受众并保留生命周期句柄。冷恢复默认 parent，宿主不能控制结算或历史出口时关闭对应路径。

### 3.2 三个保留红灯的时序与责任

`5f0567e..3918dfe` 中 [host atomicity](../../../tests/integration/mesh/peers.test.ts#L81) 和 [两个撤权断言](../../../tests/integration/mesh/recovery.test.ts#L39) 内容均未改动，没有 skip、todo 或降低期望。下述两个独立对照使用仓库外临时目录、新 Context、脚本模型及公开 DSH 接口，通过内存脚本运行，未修改签入用例。探针用于判断责任，不加入 13 项分母，也不构成已提交修复。

**红灯一 · 未读拒发仍改变整轮状态。** B 发出一次 `mesh_send` 工具调用，插件拒绝，B 直接发送 0 次。期望只保留初始邀请的 `agent/inbox/spliced` 和 1 次原始模型请求。实测 2 次模型请求、2 次 `step/start`、1 次 `tool/call` 和 1 次 `tool/result`。本轮观测到的 B 事件依次为

```text
agent/inbox/spliced → turn/start → agent/inbox/spliced → step/start
→ system/message → user/message × 2 → request/header → request/context
→ assistant/message → tool/call → tool/result → step/end
→ step/start → assistant/message → step/end → turn/end
```

拒绝来自适配器，未进入原生 `sendMessage`。第二次请求是工具错误后的后续步骤，未见第二次发送调用，不能据此认定提供者重试或重复投递。T2 观察了 `session/event` 并 flush，未逐字节对比 JSONL、帧、账本和重启状态。[T1 证据](t1-admission.md) 另有取样，不能代替本例的快照。

- **插件**先审查整批载荷、阻止实际投递，明确记录请求次数、工具调用次数和消息受理次数。
- **上游**在开轮和认领发布前建立隔离事务。`core/agent-loop/src/agent.ts:329–353` 已先写 `turn/start` 才进入 pre-step，随后写 `step/start`。仅增加 pre-step 钩子不足。拒绝时不得发布帧、事件、步骤、工具效果、重试、回执、预算变化或持久字节，只允许现场拒绝码及本例必要的原始请求。

**红灯二 · 冷恢复过程中撤权。** [夹具第 76 行](../../../tests/integration/mesh/peer-kernel.ts#L76) 在 A 第二次 `subagent/start` 的同步回调内撤权。`child/lifecycle.ts:43–59` 同步调用监听器。`child/manager.ts:1089–1113,1381–1385,1463–1484,1503–1506,1526–1535` 先发布激活，再检查取消并投递。原报告称消息在第二次激活发布前受理，次序写反。签入用例实测 B → A 已入箱，B 得到 accepted，A 随后打开失败。

独立对照先等 A 结束，确认 `ctx.agents.get(a.childId)` 已为空，再由活 B 解析 A 的名字并核对与原 ID 一致。两组都在 A 第二次 start 同步撤权，仅改变传给原生发送的信号。

| 原生发送信号 | 实测顺序 |
|---|---|
| 只传调用取消信号 | A 第二次 start → 撤权 → B → A 入箱 → 返回消息 ID |
| `AbortSignal.any([调用信号, 授权信号])` | A 第二次 start → 撤权 → A end → B 收到 AbortError，未入箱 |

- **插件**把双方和资源授权失效传播到解析、启动和投递信号，异步准备完成后复核。当前 `MeshPolicy` 未提供授权取消信号。补接可阻止本次入箱，不能撤回已发布的 start/end。受理后才撤权时保留已受理事实，禁止继续未授权读取与唤醒。
- **上游**须在真实生效点把双方身份、代次、受众和限额与激活发布及入箱联合决定。公开发送选项只有 signal，内部 authorize 复核原生准入。单次取消成功不能证明所有交错都安全。

**红灯三 · 已读正文再次发给模型。** [history](../../../tests/integration/mesh/recovery.test.ts#L48) 在 A 首次成功的 `tool/result` 通知内撤权，实测 A 后续 **2 次**模型请求包含旧正文，期望为 0。该例在同一进程的活动会话中发生，未设置 cold，不能称为重启恢复验证。

独立对照在真实子代理读工具结果提交后撤权。放行时，中间件和提供者均看到旧正文。对照组在 `llm/stream` 检查授权并在调用 `next()` 前拒绝，提供者未收到第二次请求，但中间件仍看到旧正文，且已有第二次 `step/start`，随后产生 `agent/error`、`turn/end`，子代理以 error 结束。见 `llm/llm/src/index.ts:66–79,1188–1198`。

- **插件**先按当前授权拒绝整次不安全派发，覆盖重试和辅助路由。循环请求已冻结，不可就地删除消息。检查监听器次序，保护日志和诊断。
- **上游**在构造和发布上下文前按代次过滤或隔离旧记录，同时保护重放、投影、其他监听器和历史读取。阻止一次提供者调用不能证明旧内容未被其他观察者看到。

## 4. P1 · 补齐验收与可靠性

- **断言漂移。** `git diff 5f0567e..a4b894b -- tests/integration/mesh/peers.test.ts` 显示 [第 75 行](../../../tests/integration/mesh/peers.test.ts#L75) 把 `denied` 原期望 `unavailable` 改成 `evidence-not-owned`。本例 B 已经读取，失败原因是接收方不在受众。原断言对当前实现实测失败。先明确未持有、目标不可达、受众不足和策略故障的对外契约及允许披露的差异，再单独提交失败测试。未持有声明仍须原子返回 `evidence-not-owned`。
- **断言冲突。** 同一个 `unread` 场景的绿色测试从 `session/event → tool/result` 读取错误，原子性红灯却要求 B 的事件中无工具结果。二者不能在现有观察方式下同时通过。将现场拒绝码作为独立观察点，同时保留原有整轮零副作用断言。冷恢复用例要求两次可见 start，也不能证明撤权先于联合提交时零发布，另加提交前屏障用例。
- **身份、深度和寻址。** 现有上限显式为 2。补上限 1 时 A 邀 C 被拒、缺失或不合法上限、忙碌与空闲接收者、同目录两个工作区的同名成员、根未挂接、父级目录链缺失、子级归属冲突、根离线、旧激活失效、真实可恢复的跨树目标。`child/index.ts:320–331` 可把单段名称回退成裸 ID，须再次与获准对象核对。用正反对照区分身份拒绝和目标不能恢复。
- **凭证和受众。** 补受限正文、邀请、结算和无引用发信的独立检查，覆盖重授换代、同版本首段已读末段未读、区间空洞、UTF-8 边界、伪造定位符、结果未交付及跨字段拼接。核对模型与父级实际收到的内容。
- **重试与幂等。** 运行时没有跨恢复稳定操作键、内容指纹或持久确认机制。宿主提供稳定请求身份和可核对受理事实，插件以工作区、根、整树 run、调用 Session、稳定请求身份、批内序号绑定操作。同键同内容先重验可见权，异内容拒绝。只有消息 ID 时保留现场受理，持久性未知标为 `unknown`，禁止自动重发。补受理前取消、受理后断线、进程重启、同键重放、撞键、复用 callId、批内重复及缺少稳定身份的测试。从真实入箱和激活处计数，每键至多一次，授权成功对照恰好一次，拒绝不落 pending。
- **错误、计数和时序。** 原生错误可能携带目标 ID 或恢复细节。对同一观察者只翻转无权获知的事实，比较正文、错误码与长度、元数据、计数、重试、响应有无、时序、日志、投影和重放裁决。不能用一条固定错误码证明无泄露。按 [T1 观察方法](t1-admission.md#L24) 补整轮及操作前后快照和重启后的持久字节核对。
- **夹具可靠性。** [屏障与事件](../../../tests/integration/mesh/peer-kernel.ts#L17) 需有超时、取消与异常解锁。为 start、end、abort、inserted、claimed 和调用结果统一记录顺序与身份。竞态例断言同 Session、不同激活，并关联具体 B 发送及撤权失败，不能接受任意 B 错误。历史例验证确有后续请求或明确拒绝原因，防止提前退出误绿。[Script](../../../tests/integration/mesh/kernel.ts#L55) 在等待异步回复后按共享请求数生成 callId，应在等待前固定序号，另测重复 ID。

## 5. P2 · 保持接口精简，明确证据范围

- [模型可见工具](../../../tests/integration/mesh/peer-kernel.ts#L278) 逐请求核对 `mesh_invite`、`mesh_open`、`mesh_send` 及顺序，序列化 schema 共 861 字节。没有新增协调状态机或强制模型遵循路线的规则。861 未计系统提示、原生委派指引、结算、历史和输出。旧 ATN 的 7,956 与关闭 substrate 后的 5,910 字节门槛仍通过，不能据此宣称 Mesh 工具组合最小或成本下降。
- [入口](../../../src/index.ts#L42) 只有导出，工具注册和原生绑定仍在测试。优先用收窄的内容块、会话与消息 ID、明确的授权代次取代 `unknown[]`、`as never` 和混用的裸字符串。可信绑定内部解析宿主深度并与本地上限取小。保留 childId、name、result、dispose，区分邀请、现场受理、持久状态与查阅，避免夹具重建回执掩盖接口偏差。无需为此增加模型可见流程或工具。
- 后续报告应保留来源分支、提交映射、精确依赖路径、运行命令、筛选表达式、分母和失败明细。区分签入测试、一次性诊断和源码判断，不将内存探针算入回归套件。

**未验证范围。** 本次未运行全量 `npm test`、独立客户端套件、生产 Profile、真实模型自主协作、完整提示成本、默认 checkpoint 组合、浏览器、Sidebar、Typert、遥测、发布打包或进程重启实验。未验证生产授权服务、所有出站通道的 Mesh 接入、跨恢复至多一次受理、全树预算和真实观察者非干扰。未改历史归档、原报告、代码或测试。解除阻塞前须保留负例，按上述职责补红灯、修复并在真实生效点复验。
