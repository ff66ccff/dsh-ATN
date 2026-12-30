Status: draft (2026-12-25)

# Mesh 命令与最小提示的离线对照

**开板四命令固定开销最小，五工具可读 API 每次只多 7 字节。** 三命令比四命令多 39 字节。先保留三组做配对比较。这里测量的是模型可见声明和合成参数，未调用模型，未运行付费实验，也没有修改或启用 preset。数据不能判定自主性、正确率或实际成本的胜负。

## 相同的常驻指引

> 可以独自完成，也可以随时找同伴。把有用的发现直接发给需要它的人，必要时打开原始材料核对。

逐字取自[设计稿](design.md)。以句号计 2 句，共 132 个 UTF-8 字节。首句允许独做或找人，次句建议定向分享和按需核对。若按动作拆分，后一句包含两条建议。**强制流程规则 0 条，常驻示例 0 个。** 工具说明另计入 schema。没有指定 DAG、角色、邀请人数、领单、汇报路径、投票、复核轮次、等待条件或结束工具。所有基础组合都可以直接回答。此处没有设置原生 Team 提示、项目注入或父子委派提示，真实请求仍需逐一审计。

## 固定上下文与示例

| 组 | 按投影顺序排列的工具 | schema B | 提示 B | 合计 B | 粗估 token | 一个名称承担多种操作的数量 | 合法示例 | 示例合计 B |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| C3 开板 | query, contact, record | 3276 | 132 | 3408 | 1136 | 2 | 17 | 1525 |
| C4 开板 | query, mesh_invite, mesh_send, record | 3237 | 132 | 3369 | 1123 | 1 | 17 | 1421 |
| C5 开板，保留 record | mesh_look, mesh_invite, mesh_send, mesh_open, record | 3241 | 132 | 3373 | 1125 | 0 | 17 | 1389 |
| M5 开板 | mesh_look, mesh_invite, mesh_send, mesh_open, mesh_task | 3244 | 132 | 3376 | 1126 | 0 | 17 | 1407 |
| M3 关板 | query, mesh_invite, mesh_send | 2149 | 132 | 2281 | 761 | 1 | 9 | 784 |
| M4 关板 | mesh_look, mesh_invite, mesh_send, mesh_open | 2153 | 132 | 2285 | 762 | 0 | 9 | 744 |
| M4W 关板，可选等待 | 同 M4，末尾增加 mesh_wait | 2397 | 132 | 2529 | 843 | 0 | 10 | 789 |

按[旧闸门](../../../tests/integration/fixed-context.test.ts)口径计算，schema 是紧凑 `JSON.stringify(tools)` 的 UTF-8 字节，含数组标点和每个工具的 `name, description, parameters`。提示按原文计，不含引号或换行。两项用[计量器](../../../src/mesh/context-meter.ts)相加，独立用 Buffer 与 DSH 0.4 投影摘要核对。每组都在[规格](spec.md)提出的 4096 B 和 256 B 分项预算内。旧 ATN 的 7956 B（6119 + 1837）和 5910 B 闸门保持原样，旧操作集不同。

粗估取 `ceil(固定字节 / 3)`，仅为统一换算。中文、JSON 标点和标识符的分词差异足以改变排序。实际请求还含宿主指引、动态历史、工具结果和适配器封装。示例合计是各独立样本的紧凑 `{name,args}` 字节之和，不计入固定开销，也不代表一次任务会触发这些调用。

- **C3 → C4** 拆出邀与发，固定量减 39 B。contact 单项 1176 B，两个独立工具 544 + 592 B，再多一个数组分隔符。合并要写两份 action 约束和嵌套结构。四个联系样本各减 26 B。
- **C4 → C5** 拆出看与读，固定量增 4 B。两个读取样本各减 26 B，五个查看样本各增 4 B。关板 M3 → M4 同样增 4 B。真实成本取决于查看、读取和重复请求的次数。
- **C5 → M5** 只把 record 改为 mesh_task，固定量增 3 B，六个任务样本合计增 18 B。C5 是本实验增加的改名对照，以免把 C4 → M5 的 7 B 全归因于拆分。
- **M4 → M5** 增 1091 B，含任务查询和写入。**M4 → M4W** 增 244 B。两项改变可用能力，分别检验。开板 C3、C4 与关板 M3、M4 不共用组名或历史结果。

## 语义可发现性与歧义

[18 个合成意图](../../../experiments/mesh/prompt-cases.ts)覆盖成员与容量入口、材料分页、单条回执、指定版本读取、按区间读取、邀请与发信各含有无引用两种、任务列表与单项、六种任务写入，以及单次有界等待。每组所有启用的示例都恰好匹配一个工具，停用示例没有合法编码。19 个反例各用扁平和嵌套形式尝试，覆盖看读混填、漏版本、漏回执键、错把收件人放进邀请、任务改派漏目标、缺区间、角色伪造和自动续等。该结果只描述这些输入的形状。

| 意图 | C3 的参数 | 拆分后的参数 | 需验证的误解 |
|---|---|---|---|
| 邀请新人 | `contact({request:{action:"invite",question:"有反例吗？"}})` | `mesh_invite({question:"有反例吗？"})` | 把求助一律理解为扩员 |
| 给已有成员发信 | `contact({request:{action:"send",to:"peer1",text:"还有其他解释吗？"}})` | `mesh_send({to:"peer1",text:"还有其他解释吗？"})` | 寻址失败后误邀新人 |
| 看可请求的材料 | `query({request:{view:"materials"}})` | `mesh_look({request:{view:"materials"}})` | 把索引当作已获正文 |
| 读取原文 | `query({request:{view:"fragment",ref:{id:"sample",version:"v1"}}})` | `mesh_open({ref:{id:"sample",version:"v1"}})` | 漏选 fragment、错版本、重复读 |

按[理论模型](theory.md)的顶层操作分类。C3 只凭名称可唯一定位 1/5 个操作，C4 为 3/5，C5 和 M5 为 5/5。这里按名称对应几种操作计数，record 的六个动作仍需选 action，look 仍需选 view。一个合法调用也可能完全选错意图。record 还可能被误解为私有笔记，mesh_task 可能诱发不必要的建板习惯。名称的可理解程度需要实测。

## 信任边界与未覆盖项

- [声明](../../../experiments/mesh/prompt-lab.ts)只取静态组别。没有成员列表、实际路径、隐藏答案、身份、权限、预算、归属凭据或路由配置。未知参数关闭，跨分支字段不兼容。多分支参数放在 `parameters.properties.request.oneOf`，单分支直接给字段。锁定 DSH 要求对象根且禁止同层 type 与 oneOf。适配时需解包并去掉选择器，按[规格 §4.1](spec.md)映射至同一 Call。
- `ref` 是请求地址，`refs` 是已读且允许分享的区间。用现有 [custody guard](../../../src/mesh/custody/guard.ts) 的 history 通道检查合成整批输入。未持有附件或正文声明只返回 `evidence-not-owned`，合法前缀也没有传到测试接收端。已持有区间和单独读取地址有正对照。受理不证明已读或采纳。没有测试真实会话的全部出站通道、侧信道、完整凭据生命周期或整轮事务。
- DSH 校验器不接受 minimum 等关键字。红灯对照在现有 [T4 声明](../../../src/mesh/dsh/team.ts)的 `revision.minimum` 触发 `UNSUPPORTED_SCHEMA`。本实验保留原文件。候选只声明整数类型，边界、非空、4 引用与 8192 B 上限、UTF-8 边界、受众、同根和版本检查仍须由宿主强制实施。测试没有把工具说明当成授权或参数执行器。
- 实验没有引入新宿主错误码。后续需逐组验证不可达统一 `unavailable`，保管不可用 `custody-unavailable`，过期 `TEAM_TASK_STALE_REVISION`，保存未确认 `TEAM_TASK_PERSISTENCE_UNCONFIRMED` 保留 unknown。不得回显未授权对象是否存在、原始参数或异常，未知结果不得自动重发。

## 必须用真实模型证伪的假设

按 [T6](tasks.md) 预注册单一意图题、错误成本降低门槛和能接受的额外成本。同题、同种子、同宿主、同权限、同材料、同全树预算和模型设置配对，平衡组序。先重放同一轨迹核对语义、受理和拒绝，再分层评估模型。主检验组保持 M5，消融结果单列。

1. 如果独立邀发有助于选对对象，C4 对 C3 的首次误邀、误投或修复开销应下降。如果独立看读有帮助，C5 对 C4 及 M4 对 M3 的错读、漏读、误认持有或修复开销应下降。C5 对 M5 单独检验任务名称。以全部预标注的单一意图题为分母，计首次选错工具或分支的比例，未调用单列。报告纠错追加请求、真 token、用时及整题正确率，未达到预注册门槛就不支持相应假设。
2. 独立随机化常驻两句与空提示，工具说明保持一致。比较简单题独做率、无效扩员、零邀请、无需任务却建板、反例到修正耗时和未修正率。允许全程独做，无指定路线或协作次数奖励。M4 对 M5 检验任务交接收益，M4W 对 M4 检验轮询、额外唤醒、过早回答与尾延迟。
3. 收集实际请求和历史字节、输入输出及缓存 token、重复读出、首字节与端到端 p50/p95、失败和超预算样本。与强单人、原生 Team 和普通子代理对照。任何越权、整轮拒绝或停机硬门失败均阻止生产启用。

## 复核记录

日期按 UTC 记录。基线 `2d96da6`，Windows、Node 24.19.0、npm 11.17.0。根安装曾遇到预发布 peer 冲突和中断，沿用本工作树的 legacy-peer-deps 安装并离线按锁定版本补齐 15 个缺包，未保存清单变更。CLI 使用根包 DSH 0.2.3-alpha.4 的 schema 校验函数，隔离测试按自身锁文件使用 0.4.0-alpha.1。未签署真实安装兼容性结论。

```powershell
npm ci --offline --ignore-scripts --prefix tests/integration/mesh --no-audit --no-fund
node experiments/mesh/prompt-audit.ts
node experiments/mesh/prompt-audit.ts C3
node --import tsx/esm --test tests/integration/mesh/prompt-lab.test.ts
node --import tsx/esm --test tests/integration/mesh/prompt-lab.test.ts tests/unit/mesh/context-meter.test.ts tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts tests/unit/mesh/custody.test.ts tests/unit/mesh/custody-stream.test.ts tests/unit/mesh/custody-host.test.ts
npm run typecheck
npm run build
npm test
npm run test:client
git diff --check
```

- 红灯 `fef08d4` 用已有 T4 公开注册表做对照，测试退出 1，23 项全部失败。C3 对照实际 688 + 0 B。绿灯 `14eb003` 换入候选并补两项测试，[提示测试](../../../tests/integration/mesh/prompt-lab.test.ts) 25/25，含旧闸门的定向组合 120/120。类型检查、构建和 diff 检查通过。
- `npm test` 退出 1，共 1580 项，1564 通过、13 失败、3 跳过。在基线归档复跑对应六个测试文件，39 项中 26 通过，13 个失败名称逐项一致。T1/T2/T3/T4 各 3/3/1/3 项。其余三项来自 claims-audit 的 LF 正则，已复核工作树 CRLF 不匹配、Git 原文 LF 匹配。历史记录和断言未修改。客户端单跑 143 通过、2 跳过、0 失败。
- 按纯离线约束在本会话分两轮复核。范围仅限插件实验、夹具、测试与本文。命令行只接受固定组名，非法参数退出 1 且不回显输入。无模型、凭据、用户 Profile、持久写入或宿主注册入口。前端与真实模型表现未做验收。
