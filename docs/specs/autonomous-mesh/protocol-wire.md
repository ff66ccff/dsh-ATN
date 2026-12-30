Status: draft (2026-12-25)

# 三命令线协议 v1

本切片在 `feat/mesh-protocol-wire` 上独立验证[协议入口](../../../src/mesh/protocol/index.ts)，不依赖 DSH。宿主负责签发、持久化、投递和最终提交。没有新增 preset 注册或 npm 导出。[原子拒绝与停止条件](spec.md)仍须单独验收。

## 模型输入

[工具定义](../../../src/mesh/protocol/commands.ts)按 `query`、`contact`、`record` 排序。参数中禁止重复传工具名。适配器从受信工具名构造 `command` 判别字段，不能让模型覆盖。用 `parseCommand` 校验合并后的命令，拒绝未知字段。原始 JSON 必须在丢失重复键之前校验，已经解析过的对象无法恢复重复键。

| 工具 | 判别字段 | 约束 |
|---|---|---|
| `query` | `view` | `peers`、`materials`、`tasks` 可带 `cursor`。`receipt` 须给 `key`。`fragment` 须给 `ref: { id, version }`，可带 `offset` 和 `bytes` |
| `contact` | `action` | `invite` 只收问题 `question` 和可选引用。`send` 要求 `to` 和 `text`。两者正文各限 4,096 个 UTF-8 字节，`refs` 最多 4 项 |
| `record` | `action` | `create` 要求 `subject`、`description`。`claim`、`release`、`complete`、`reopen` 要求 `id`、`revision`。`reassign` 还要求 `to`，且调用会话须是根 |

## 签发与验证

1. `negotiateVersion` 接收互不重复的正安全整数数组。仅支持版本 1，无交集时返回 `unsupported-version` 错误。
2. 宿主从活对象重建 `actor`，包含 `workspaceId`、`rootId`、`runId`、`sessionId`、`generation` 和非负整数 `grantEpoch`。宿主确定稳定的 `requestId` 与批内非负序号 `index`，按实际目标、受众、游标和资源权限审查本次完整命令。
3. `grant.actor` 必须与当前主体完全相同。`grant.capability` 等于命令的 `view` 或 `action`。授权只适用于这份签名中的命令。读取要求 `grant.read`，引用要求 `grant.opened` 和 `grant.share`。
4. 对 `{ version, actor, grant, requestId, index, command }` 调用 `requestSigningBytes`。签名输入是 UTF-8 编码的 `mesh/request/v1`、一个 LF 和规范 JSON。对象键递归按 UTF-16 码元排序，数组顺序不变，字符串遵循 JSON.stringify 转义，不做 Unicode 归一化。禁止重复键、孤立代理码元、负零、小数、指数和非安全整数。
5. 宿主用 Ed25519 签名，将无填充的规范 base64url 字符串作为顶层 `signature` 追加到同一报文。接收端向 `verifyRequest(raw, host)` 提供原始 JSON 文本，可信公钥和当前主体由宿主独立注入。固定公钥、签名、规范字节及摘要见[互操作测试](../../../tests/unit/mesh/protocol.test.ts)。

## 读取、引用与重试

- 所有片段为 `{ id, version, start, end }`，区间按 UTF-8 字节计为 `[start,end)`。`offset` 默认 0，省略 `bytes` 时取授权剩余字节与 8,192 的较小值。`readFragment` 先验签、核对主体和范围，再核对可信快照标识和版本，检查历史后才取正文。越过快照末尾或截断字符均报 `invalid-range`，不移动端点。
- 引用先检查同版本已交付区间的连续覆盖，缺失报 `evidence-not-owned`，再检查获准转述的连续覆盖。每个端点还须出现在同版本的签名 `opened` 或 `share` 区间端点中。宿主依据不可变快照确定合法字符边界，引用子区间时可在该处拆分授权范围。协议不会为核对引用打开正文。
- 操作键是规范数组 `[workspaceId, rootId, runId, sessionId, requestId, index]` 的 SHA-256 摘要，编码为无填充 base64url。内容指纹沿用同一算法，输入为 `[version, command]`，片段读取另追加实际区间作为第三项。激活或授权换代后需重新签发并通过当前授权。
- `host.lookup(key)` 只能查询当前获准查看的历史。无记录返回 `undefined`，查询失败须抛错。同键异指纹报 `operation-conflict`，同指纹返回 `replay: true`。宿主须在生效点联合复核授权、占键和提交，禁止凭重放结果再次派发。协议本身不写入回执，不保证跨系统至多一次。
- `advanceEvidence` 只校验同一主体的 `received → opened → adopted`。从定位符到片段必须同材料同版本，采纳必须保持精确区间且标明 `source: "self-report"`。只有宿主确认实际交付才能记录打开，状态机不会签发授权。

## 验证记录

Windows、Node 24.19.0、npm 11.17.0。根依赖 DSH `0.2.3-alpha.4`，Mesh 独立夹具 DSH `0.4.0-alpha.1`。按 UTC 记日。以下红灯从对应提交提取协议源码和测试复跑，退出码均为 1。

| 失败提交 | 失败数 / 总数 | 实现提交 |
|---|---:|---|
| `5b44335` | 18 / 18 | `b1ff16e` |
| `79695cb` | 4 / 23 | `5ca47ae` |
| `7911ae8` | 5 / 29 | `0503990` |
| `ddcc031`、`e2eb409` | 各 4 / 35 | `ff5445b` |

在 `ff5445b` 运行以下命令。定向测试 35/35，扩展回归 118/118，类型检查和构建均通过。三工具定义序列化为 3,432 字节。旧版固定上下文仍为 7,956 和 5,910 字节。

```powershell
node --import tsx/esm --test "tests/unit/mesh/protocol*.test.ts"
node --import tsx/esm --test tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts "tests/unit/mesh/**/*.test.ts"
npm run typecheck
npm run build
npm test
npm run test:client
```

`npm test` 第一阶段共 1,469 项，1,456 通过、10 失败、3 跳过，退出码 1。T1 整轮拒绝 3 项、T2 原子性与撤权 3 项、T3 停止屏障 1 项失败。另有 3 项声明审计按 LF 匹配 JSON 块，工作树文件为 CRLF。单独运行客户端测试共 145 项，143 通过、2 跳过，退出码 0。未改动上述夹具、历史文档或实验归档。
