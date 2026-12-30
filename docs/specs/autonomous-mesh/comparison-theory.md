Status: draft (2026-12-26)

# C3 与原生多成员协作的条件比较

**能区分方案的条件是收件人能看到什么、谁能在需求揭晓后加人，以及宿主在哪一步复核授权。** 同样具备有效直联时，C3、DSH Team、Claude Code agent teams 把一个事实传给指定已有成员的单播最小值都为 1。共享板也可以用一条公开帖服务多个读者。只有额外假定未授权读者也拿到受限正文，才能构造板上的泄露反例。

[Comparison.lean](../../../formal/Mesh/Comparison.lean) 给出 20 条定理。以下按 `Mesh.Comparison` 内的短名引用。Lean 验证有限模型内的命题，尚无产品到模型的逐步对应证明。没有运行厂商产品、真实模型或 T6 对照实验。**生产 Mesh 仍受宿主边界阻塞。**

## 证据与版本

仓库基线 `80fa7a18079e19c738ae1d54438d20eef0a5168e`。延续[第一轮理论](theory.md)、[宿主边界](theory-host-boundary.md)和[来源说明](research.md)的证据分层。外部文档按 2026-12-26 UTC 读取的官方页面建模，页面可滚动更新，没有锁定闭源二进制版本。下表参数只描述本题、本轮选中的路径。

| 方案与出处 | 模型取值与可核事实 | 待定条件 |
|---|---|---|
| C3，见[原型](../../../experiments/mesh/arm-m.md)、[命令核心](../../../src/mesh/command-core.ts) | `c3 live invite allowed` 把可见受众与当前材料授权取交集，发送双方均须获准。三个入口是 query、contact、record | 这是期望契约。实际受众、是否已读、代次、权限复核、预算和控制旁路由宿主落实。成员资格不授予内容权 |
| DSH 原生 Agent Team，锁定 `e018ed8b99eca2bef24dcd5299146e4e9ab002c4`，0.4.0-alpha.1 | `dshTeam tree taskAccess spawn`。核对[同树投递](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/subagent/subagent/src/index.ts#L345-L364)、[任务 revision 检查](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/team/agent-team/src/task-board.ts#L129-L134)。原生支持横向消息和版本化任务 | 只选已能互达的成员。板访问、可派生者保留为参数。任务版本检查与读取固定版本材料是两个独立条件 |
| Claude Code [agent teams](https://code.claude.com/docs/en/agent-teams#context-and-communication) 及同页 Limitations | `claudeTeams team taskTools lead`。队员上下文独立，可具名互发。共享任务列表取决于 Task 工具，只有固定 lead 可添加队友 | 仅考察添加同队队友。队员向 lead 请求代邀、其他子代理和外部工具均另计。没有把固定 lead 当作星形消息网 |
| Claude Code [ultracode / dynamic workflows](https://code.claude.com/docs/en/workflows#let-claude-decide-with-ultracode) | `ultracode handoff reports lateSpawn`。关键词或设置可触发脚本编排，脚本可分派子任务并处理结果 | 三个参数均由具体脚本及运行条件决定。这里的 board 仅指共享结果的读者集合，可为空。不推断隐藏路由、调度算法或默认拓扑 |
| Antigravity [Swarm](https://antigravity.google/docs/swarm/#how-it-works) 与[模式对照](https://antigravity.google/docs/learn/how-agents-work/) | `swarm members coordinator`。只取独立工作会话、共享板及可选 verifier。观察者初始未知该位。公开协作路径用板上发帖表示，提及某人不能据此推断仅该人可读 | `link` 为空仅针对所选板上工作者协作路径。仅协调者能按需加人是此实例的场景假设。可改 `Surface.recruit`，不据此断言产品限制。复核人存在、能见和判断正确分别处理 |

`Surface` 只投影三个维度。对任意方案，`link` 表示可用的定向单播，`board` 表示所选发布面的候选读者，`recruit` 表示该调用者能否在看见需求后直接选人。定向不保证保密。下文三个实验分别固定材料、成员及计费单位，不把单播数、成员数和模型请求数相加。

## 1. 一条帖子的可见集

固定一个授权代次、一个受限位、同一组收件人及一次发帖。两个世界只翻转正文位。收件人 r 的 `view` 是 `some bit` 或 `none`。仅当 r 在候选读者集合 B 内且其投影确实携带这一位（C）时可见。指针不含该位时 C 为假。授权集 A 由独立的业务策略给出。

- `isolated_iff` 证明未授权收件人都无法区分两个世界，当且仅当 B ∩ C ⊆ A。`filtered_iff` 证明对原板保留相同读者及投影时，逐人过滤后的可见集精确为 B ∩ C ∩ A。`c3_isolated` 给出过滤后的隔离性。仅当原集合中存在未授权者时，可见集才严格缩小。
- `verifier_and_witness` 取有权的复核人和无权的旁观者。若两人的投影都含该位，一次发布能让二者都取得它。过滤保留复核人的位并屏蔽旁观者。[审计用例](../../../formal/Audit.lean) 用收件人 1 获准、0 未获准作具体反例。这是**带业务授权差异和正文复制前提的构造**，没有观察到任何厂商向无权成员发送秘密。
- `redacted_tie` 适用于全部方案。若只发公开简报或对不同读者删掉受限字段，共享板也满足同一性质。全体授权时不存在该反例。若正文是否出现、行数、错误、时间或外部文件随秘密变化，固定投影假设失效。还需检查 [Information](../../../formal/Mesh/Information.lean) 的计数反例和 [HostBoundary](../../../formal/Mesh/HostBoundary.lean) 的全部可观察旁路。

## 2. 已有成员的路由与新人的选择

**单播实验。** 仅源端知道事实，端点不同，初始可用的地址和边固定。每次成功一跳只给一个收件人。没有共享读、广播或邀请夹带。额外查路、确认、唤醒和重试另计。

| 情况 | 结论及反驳条件 |
|---|---|
| 人工星形消融，两端均为叶子 | `star_minimum` 构造经中心的两跳并排除零跳和一跳。一般路径沿用 [Routing.shortcut](../../../formal/Mesh/Routing.lean) 的路径长 d 与直边 1。额外直边、共享板或旁路都会破坏该下界的前提 |
| 已有合法直边 | `peer_parity` 对相同成员中的 C3、DSH、Claude teams 同时构造一次投递并证明最少一次。按需选择能利用已有边，无法从这个结果推断实时延迟、并行度或成功率 |
| 目标失去全部入边 | `cut` 对任意长度的单播历史归纳证明不可达。`revoked` 将其用于新授权代次下的 C3。目标若已经知道事实、可从旧缓存取回或能另读共享文件，不能应用该结论 |
| 一条板帖有多个读者 | 第 1 节同一帖子可以同时覆盖两个读者。若任务目标是告知所有获准者，按发布次数计，板可能比逐人单播更省。没有把板强行按星形转发计价 |

**邀请实验。** 有 n 个不同的可能需求，n ≥ 1。每次恰好揭晓一个，且只对应一名不可替代的专家。开始时没有专家。固定方案事先选一份名单，应对所有输入。允许按需选人时名单可依赖已揭晓的需求。两者均按一次运行的名单长度计费，不要求模型真的会选对人。

`roster_iff` 证明容量 k 可行当且仅当 **(允许按需选人且 k ≥ 1) 或 k ≥ n**。证明用固定名单必须包含全部不同候选这一事实给出下界，分别以单人名单、完整名单达到上界。`adaptive_gap` 在 n ≥ 2 且 k = 1 时恰好分开两类。`workflow_tie` 表明脚本与 C3 具有同样的延后选人权限时，两者可行性相同。`lead_only` 在两名候选、一个名额且无代邀的局部实验中仅 lead 可行。允许经 lead 请求、专家多能、已有成员可用、需求未能及时辨识或需要同时覆盖多个需求时，应重建实验。

`c3_contact` 复用 [Collaboration](../../../formal/Mesh/Collaboration.lean) 的编码和历史等价，在读、发、寻址等前提满足时，给出恰用 `2 + [地址未知] + [要求扩员] + [要求推进板版本]` 个语义动作的三命令策略。它向指定的已有成员传位。邀请不能替代原收件人。这里没有假设三个命令名称必然降低误调用。

## 3. 版本、稳定键与停止

`History` 对 [Resources](../../../formal/Mesh/Resources.lean) 作局部细化。不可变快照以材料和版本寻址。每个读事件保存一位、宿主提供的当次授权、稳定键及用量上界。假设新读取的发布、最终授权检查、预留和记键在同一生效点完成。其他命令、停止、结算、拒绝可交错。其他步骤不得私下发布读取。这些是任何实现都可采用的充分条件。

| 定理 | 模型内保证与边界 |
|---|---|
| `fetch_iff`、`refute_latest` | 返回给定位恰要求该人对指定材料版本有权且该快照的值匹配。版本 0 为假、版本 1 为真给出用新版替换旧版的反例。未建模真实字节范围、解析和权限来源 |
| `project`、`read_safety` | 任一有限历史都能投影为原资源运行。按新到旧顺序，发布键列表拼接初始已生效键是终态效果序列的子序列。从空初态出发，逐维已结算加在途上界不超限，读取键无重复，所有已发布位都满足当次授权和版本条件。稳定键必须由宿主绑定同一操作。不同键重放同一业务意图不受该结论保护 |
| `closed_suffix`、`last_slot` | 已关闭状态开始的后缀没有新读取发布，效果序列不变，在途票据只可减少。正例允许恰用完预留后关闭且票据仍在。不能推出最终静默、物理请求回滚、跨重启恰好一次或旧副本被抹掉 |

## 4. 在 DSH 上怎样证伪

1. 用公开合成材料和两个权限不同的观察者，固定目录和调度，仅翻转受限位。分别比较板查询、投影、缓存、恢复后的历史及实际模型请求。低权限读者区分出位即可推翻相应实现的隔离声明。授权者须能成功读取，防止全拒绝通过。
2. 让两个已寻址同树成员交换一个随机事实。分别开放直联、只许经父节点、关闭目标全部入边。逐跳记录真实收件人，区分受理、读取和采纳。若星形一次到达，先查共享读和转发旁路。再以两类互斥专家、一个名额比较需求揭晓前后选人，单列代邀。
3. 同一材料两版给出相反内容。在预留后切换版本、收件人权限或停止位，并让两个调用竞争末槽，丢回执后重试同键。检查错误版本读出、重复效果、超额和关闭后新增发布。任一阳性都阻止将该实现映射到本模型。

[既有 T4 报告](t4-report.md) 记录 15/18 通过，异步改派遇关板仍追加、关板后投影或缓存可见正文、旧工具结果进入后续和恢复请求三项仍红。关板与独立撤权不同。该报告采用合成模型与原生内核，本轮未复跑 T4。未把板过滤推导为整轮原子拒绝，后者仍需[宿主边界](theory-host-boundary.md)的提前和迟到路径覆盖。

## 复核记录

红灯 `1118169` 在缺少比较模块时失败，证明提交 `e64018d`。本地 Windows，Lean 4.36.0（`611c117bfaf7b7ae1cfcf246ce6fba31e8f509e9`），Lake 5.0.0，无第三方 Lean 依赖。在仓库根执行以下命令。

```powershell
node --test tests/unit/mesh/command-core.test.ts
Set-Location formal
lake clean
lake build
lake env leanchecker --fresh --verbose Mesh
lake env lean -DautoImplicit=false -DwarningAsError=true Mesh/Comparison.lean
lake env lean -DwarningAsError=true Audit.lean
```

本次命令均退出 0。Node 24.19.0 的[命令核心](../../../tests/unit/mesh/command-core.test.ts)离线测试 14/14 通过。干净构建 20 个作业，空环境重放和两项警告即错误检查通过。8 个证明模块的显式定理由 84 增至 104，按源码行首 `theorem` 计。含生成定义的审计声明由 938 增至 1,042，其中 Comparison 104 个。[Audit](../../../formal/Audit.lean) 按定义模块与名称排序逐条列出，实测 1,042 行且互异，传递公理仅为 `propext`、`Classical.choice`、`Quot.sound`。无占位证明或自定义公理。
