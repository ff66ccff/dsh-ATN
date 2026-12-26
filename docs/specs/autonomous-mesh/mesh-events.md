Status: draft (2026-12-26)

# Mesh 最小事件契约 v1

事件记录宿主允许观察的状态。**事件流不授予读取权限。** 即使 `query.capability` 为 `granted`，也不能据此认定调用者取得了某个材料版本或片段。每次读取仍须由宿主按当前工作区、主体、代次、受众、材料版本和范围复核。回执事件本身无法证明投递或持久化完成，`unknown` 不能推断为成功。

[TypeScript 实现](../../../src/mesh/events.ts) 定义 `MeshEvent` 判别联合和运行时校验。[JSON Schema](mesh-events.schema.json) 使用 Draft 2020-12，描述单条事件的字段和分支。包根入口与 `src/mesh/index.ts` 导出相同的事件 API。此切片没有接入宿主发布、历史回放、模型工具或观察路由，也没有启用生产 Mesh。

## 信封与顺序

| 字段 | v1 约束 |
| --- | --- |
| `schemaVersion` | 固定为数字 `1`。未知版本、种类和字段均拒绝 |
| `workspaceId`、`runId`、`actorId`、`actorEpoch` | 工作区、运行和观察主体的宿主别名，以及该主体的当前正整数代次 |
| `visibility` | 宿主分配的 `model`、`host` 或 `user`。三者使用相同的字段限制 |
| `streamId`、`eventId`、`previousEventId` | 同一流内事件 ID 唯一。首条前序为 `null`，随后必须指向前一条，禁止自指 |
| `seq`、`at` | 流内序号从 1 连续递增。时间为带时区的 ISO 日期时间，最长 35 个字符。重放按序号和前序 ID 检查输入顺序，不依赖墙钟递增 |
| `kind`、`data` | 种类决定封闭的数据结构。各分支只接收列明的字段 |

所有 ID 都是按用途区分的宿主别名，格式为固定小写前缀、下划线和 2 至 64 位小写十六进制字符，例如 `workspace_01`、`actor_0a` 和 `event_02`。前序 ID 使用 `event_`，父级、子级、接收人和所有者使用 `actor_`。宿主应以独立生成的别名映射原始标识，禁止直接编码材料内容、密钥或路径。

## 十类事件

| 种类 | 可观察字段的含义 |
| --- | --- |
| `network` | 网络状态、成员数和活动数 |
| `actor` | 成员状态、目标成员及可选父级别名 |
| `query` | 操作、查询目标与能力结果。获准后可带结果数和游标，只有材料查询可带材料与版本别名 |
| `contact` | 操作、邀请或发送、能力结果与受理状态。获准后须标识接收人，发送可带消息别名，邀请可带子成员别名 |
| `record` | 操作、动作、能力结果与受理状态。获准后须带记录别名，可带版本和所有者 |
| `receipt` | 操作、回执别名、持久状态和关联的消息、子成员或记录别名 |
| `budget` | 资源维度、限额、已用量、预留量与余量 |
| `stop` | 停止状态、枚举原因、在途数、活动子成员数及可选屏障序号 |
| `error` | 固定错误码、阶段、能否重试、诊断级别及可选操作别名和重试次数。诊断级别仅有 `redacted` 和 `opaque` |
| `projection` | 能力结果与投影状态。获准后须带投影别名、版本、行数和变更数 |

`query`、`contact`、`record` 和 `projection` 对 `denied`、`unknown` 使用独立分支，拒收对象别名、结果数、游标和成功效果。操作别名可用于关联前三类请求。无论可见范围如何，信封与事件体都没有正文、自由文本、模型推理、凭据、异常链、堆栈或通用扩展字段。

## 校验与使用

1. 宿主通过 `createMeshEvent` 创建事件，默认版本为 1、序号为 1、前序为 `null`。`MeshEventCreateInput` 按 `kind` 限制 `data` 类型。`serializeMeshEvent` 会重新校验并按键递归排序输出 JSON。两者仅处理事件格式和单条事件约束。
2. 接收解码后的 JSON 时使用 `parseMeshEvent(value, context)` 或 `parseMeshEventStream(values, context)`。宿主必须独立提供可信的 `workspaceId` 和 `actorEpoch`。已知目标运行、流、主体或可见范围时，一并提供 `runId`、`streamId`、`actorId`、`visibility`。未指定的维度只能在流内检查一致性，无法确认首条属于预期目标。
3. 流解析接收从首条开始的数组，逐条检查作用域、连续序号、前序链接与重复 ID。同一流只对应一个工作区、运行、主体、代次和可见范围。空数组仍需有效的上下文。校验失败抛出固定错误，不返回部分结果。
4. 单条运行时校验还要求计数为非负安全整数、活动数不超过成员数、变更数不超过行数，且 `spent + reserved + remaining = limit`。跨字段运算、链接关系和宿主上下文需要运行时检查。直接使用 `meshEventSchema` 无法检查宿主上下文，其原始 Zod 诊断可能包含输入键名，禁止转发。

```ts
import { parseMeshEventStream } from 'dsh-atn'

// 由宿主在接收侧独立解析当前身份与目标范围。
const events = parseMeshEventStream(decodedEvents, {
  workspaceId: 'workspace_01', runId: 'run_01', streamId: 'stream_01',
  actorId: 'actor_01', actorEpoch: 3, visibility: 'user',
})
```

字段格式不能证明 ID 的来源、事件真实性、授权仍然有效或事件流没有被截尾。合法的 ID、计数、错误差异与时序也可能泄露信息。发布前仍需宿主审查实际受众和数据来源。本契约不证明全出口无泄露、撤权屏障或整轮原子拒绝。

## 验证记录

以 `03eef82` 为事件分支基线。Windows、Node `24.19.0`、npm `11.17.0`。本次保留原始 Schema 去除首尾空白后的逐字节比对，生成命令从仓库根目录执行。

```powershell
node --import tsx/esm --input-type=module -e "import {writeFileSync} from 'node:fs'; import {canonicalMeshEventJson, MESH_EVENT_JSON_SCHEMA} from './src/mesh/events.ts'; writeFileSync('docs/specs/autonomous-mesh/mesh-events.schema.json',canonicalMeshEventJson(MESH_EVENT_JSON_SCHEMA)+'\n')"
node --import tsx/esm --test tests/unit/mesh/events.test.ts
node --import tsx/esm --test tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts
npm run typecheck
npm run build
npm test
npm run test:client
git diff --check 03eef82..HEAD
```

| 红灯 | 实现 | 本轮复核 |
| --- | --- | --- |
| `3a2e6db` | `b66cd9e` | 原快照因缺少 `events.ts` 在加载时退出 1，未执行行为断言。对接手的实现恢复原断言后 4/5 通过，规范化 Schema 后 5/5 通过 |
| `f92f0d4` | `1f81053` | 6/13 通过，另有 TS2578 暴露创建器接受错误分支。修复后 13/13 通过，类型检查通过 |
| `6f2832b` | `5ddeed9` | 13/17 通过。收紧时间戳、动作字段、空流上下文和公开序列化入口后 17/17 通过 |

在 `5ddeed9` 上，固定上下文与信息边界合计 29/29 通过，类型检查和生产构建均退出 0。另用本地 Ajv 8.20.0 编译签入文件，对照构建后的包根入口，18 个有效样例均接受，296 个无效样例均拒绝。这是一次性结构抽查，未新增项目依赖。

| 检查 | 总数 | 通过 | 失败 | 跳过 | 退出码 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `npm test` 的 Node 阶段 | 1,451 | 1,440 | 10 | 1 | 1 |
| 单跑 `npm run test:client` | 145 | 143 | 0 | 2 | 0 |
| 基线 `03eef82` 复跑发生失败的 5 个文件 | 21 | 11 | 10 | 0 | 1 |

基线用 `git archive` 在当前工作树的临时目录中提取，复用相同的 Mesh 夹具依赖。复跑 `tests/integration/mesh/` 下的 `admission.test.ts`、`peers.test.ts`、`recovery.test.ts`、`stop.test.ts` 和 `tests/unit/claims-audit.test.ts`。两次失败用例名的差集为空。

- 宿主 T1 拒绝原子性 3 项，T2 原子性与撤权 3 项，T3 停止后迟到唤醒 1 项。
- 声明审计 3 项均停在 [JSON 块提取](../../../tests/unit/claims-audit.test.ts#L13)。当前检出为 CRLF，正则要求 LF。在内存中切换到 LF 后能匹配，未改动审计原文和断言。
- Node 跳过 1 项本地历史归档复现。全量命令在 Node 阶段退出，单跑客户端时有 2 项因缺少指向 Sidebar 0.36.0 检出的 `SIDEBAR_PACKAGE_DIR` 跳过。
