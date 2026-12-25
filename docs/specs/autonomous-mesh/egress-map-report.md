Status: draft (2026-12-25)

# 出站地图收尾报告

## 结论

`egress-map.json` 现有 77 个独立出口记录，覆盖 DSH 默认循环、提供方扩展、远程会话、遥测、子代理结算、投影缓存和 Sidebar 读取路径。地图保留 14 个旧版 V2 通道名称的多对多映射。

| 状态 | 数量 | 含义 |
| --- | ---: | --- |
| `proven` | 21 | 负例已经观察到对应失败现象，范围限于指定夹具和观察点 |
| `static` | 47 | 有固定源码锚点和时序分析，尚无该行的独立运行证据 |
| `unverified` | 9 | 尚缺接线、传输或运行条件证据 |

`proven` 只表示失败现象已经被复现。它不表示出口安全，也不表示插件可以阻断该出口。

## 覆盖范围

- 循环早期和请求形成包含 `api.status`、`turn.start`、`inbox.splice`、`agent.pre-step`、`step.start`、`agent.request`、`request.messages`、`request.header`、`request.context` 和 `request.replay`。
- 原始模型流和助手表面包含 `llm.stream`、`assistant.stream`、`assistant.message`、`assistant.attempt` 和 `assistant.interrupted`。
- Session 轨迹包含 `session.event`、`session.jsonl`、`session.checkpoint`、`request.finish`、`agent.error`、`agent.stopping`、`step.end` 和 `turn.end`。错误链与 `cause` 在 `agent.error`、`turn.end` 和 `provider.failure` 中分别锚定。
- 工具路径包含 `tool.call`、`tool.pre`、`tool.approval`、`tool.execute`、`tool.post`、`tool.observe`、`tool.result`、`tool.context`、`tool.error` 和 `tool.log`。
- 提供方和辅助请求包含 `provider.http`、`provider.headers`、`provider.files`、`provider.failure`、`provider.log`、`provider.packages`、`title.request`、`title.write`、`compaction.request` 和 `llm.retry`。
- 远程和遥测包含 `remote.log`、`remote.accept`、`telemetry.feedback`、`telemetry.product`、`api.activity`、`api.lifecycle`、`api.list`、`api.search`、`api.state`、`api.attachment`、`api.frames`、`api.history`、`api.wait`、`api.follow`、`api.control`、`api.projections`、`api.error`、`api.rpc-error` 和 `api.export`。
- 子代理、任务板和投影包含 `subagent.directory`、`subagent.start`、`subagent.inbox`、`subagent.settlement`、`subagent.end`、`subagent.result`、`team.task`、`team.read`、`team.projection`、`projection.live`、`projection.cache`、`client.cache`、`sidebar.tasks`、`remote.owner` 和 `mesh.observer`。

每一行都有方向、载荷、源码路径和符号、相对时序、风险三元组、插件控制能力、禁用开关、原子性要求、宿主限制、负例、状态和证据字段。`unknown` 风险强制对应 `unverified`。

## 插件与宿主边界

本次工作遵循插件优先的实现边界。地图和报告没有把上游实验补丁当作生产依赖，也没有要求修改 deepseek-harness 才能默认启用。

| 归属 | 当前范围 | 证据或实现位置 |
| --- | --- | --- |
| 插件内已有实现 | Mesh 调用适配、actor 代次检查、材料读取与分享前的 custody 检查、`evidence-not-owned` 拒绝、14 条出站通道清单、同步拒绝策略和观察资源能力探针 | `src/mesh/runtime.ts`、`src/information-boundary.ts`、`src/refusal.ts`、`src/observer-access.ts` |
| 插件内优先承载 | 工具与提示收紧、模型路由和输入绑定、材料清单和字节范围校验、可见地址和回执过滤、预算与取消传播、自有观察快照、客户端自有缓存清理、Sidebar 适配器 | 规格 §4.0 的插件列。当前地图只把这些标为可行边界，未将其自动计为 `proven` |
| 确需宿主契约 | 认领到轮末的整轮暂存与提交、原始流和工具效果的发布闸门、JSONL 与 checkpoint 的持久一致性、跨恢复的幂等和额度、所有唤醒与派发来源的停机屏障、原生收件和任务板结算时的同步授权 | 规格 §4.0 的宿主列。缺少这些保证时保持关闭，不能用插件回调事后撤回已发数据 |
| 确需宿主或关闭 | 物理 provider HTTP 与文件派发、原生日志和 OTel、远程历史与订阅、原生投影和缓存、登录来源证明、非插件 Sidebar 读者 | 地图中的 `provider.http`、`provider.files`、`remote.log`、`telemetry.feedback`、`api.*`、`projection.*`、`sidebar.tasks` 和 `remote.owner` |

当前已用的中间层策略有四项。`MeshRuntime` 在调用 DSH 原生收件、解析和激活服务前统一做 actor、代次、材料持有和接收者范围检查。`defineCustodyPolicy` 把完整操作交给插件侧提取器，并要求同步完成后才允许宿主持久化。`observer-access` 先探测宿主资源能力，再由插件观察器发布受限快照。可选的远程、遥测、导出、缓存和 Sidebar 路径在地图中保留独立出口，能关闭时优先关闭，不能证明时保持 `unverified`。

这些中间层可以减少插件自身的权限和数据面，也能避免为默认启用引入上游补丁。它们无法替代宿主对默认循环的原子发布、真实持久化、物理网络派发和原生订阅撤权。当前 `upstream` 两个检出保持干净，T1 和 T2 上游变体只作为负例证据。

## 最危险的开放出口

`provider.http` 是当前最危险的开放出口。它连接物理模型请求，状态为 `unverified`，插件控制能力只有 `partial`，`disable` 为 `false`。地图要求宿主在每次物理派发前独立授权并计量。没有这项宿主保证，不能把请求头、正文、失败信息或重试路径视为受控。

`provider.files` 具有同类风险，额外覆盖上传、文件 ID 和重传。`mesh.observer` 的正文风险标为 `unknown`，但该入口可以通过禁用裁掉，且当前没有生产 `meshObserver.snapshot` 接线证据。早期 `turn.start`、`inbox.splice`、`request.messages` 和工具派发出口已经由 T1 负例证明会在整轮裁决前留下轨迹，仍需宿主暂存和整轮提交才能收敛。

## 校验结果

在干净的只读上游检出上运行以下命令。

```powershell
$env:MESH_UPSTREAM_DIR = 'E:\dsh-ATN\upstream'
node --test scripts/verify-mesh-egress.mjs
git diff --check
```

校验器共 23 项，23 项通过。它会拒绝缺失或重复出口、未知 ID、缺字段、额外 verdict、伪造 `proven`、数组冒充状态或证据、借用其他出口证据、过期证据标记、不存在的文件或符号、重复主锚点、错误的旧通道引用和绑定摘要漂移。

证据校验读取报告原文并检查指定标记。它没有把字符串存在当作运行证据，也没有把 `static` 或 `unverified` 升级成通过结论。

## 固定版本

| 来源 | SHA |
| --- | --- |
| DSH | `e018ed8b99eca2bef24dcd5299146e4e9ab002c4` |
| Sidebar | `3116c5f34f2a6d439efc7deca474c8474c7b0f9a` |
| sourceDigest | `6328354daf726f94be25902bdb8db5abad9dd83b9fa36131ae826ad6d0426548` |
| bindingsDigest | `3a0af510d682de829d7813a75b151be5bb40c1db0a3bcdbfe6969f00ae733283` |

## 未验证清单

`provider.http`、`provider.files`、`title.write`、`subagent.directory`、`api.attachment`、`api.export`、`client.cache`、`sidebar.tasks` 和 `mesh.observer` 仍为 `unverified`。这些行保留待测负例和宿主限制，不能在报告或 README 中写成已防护能力。

本次交付没有改写历史实验、历史报告或归档，也没有把静态源码审查当作真实网络、远程传输、缓存失效或生产 Profile 验证。生产 Mesh 仍应保持关闭。
