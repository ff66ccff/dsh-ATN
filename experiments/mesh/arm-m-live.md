# Astra M/C3 单格接线

[arm-m-live.ts](arm-m-live.ts) 仅用于已登记的合成 pilot 题库。每格返回 `host: 'synthetic-memory'`。只验证了离线 fake SSE。生产 Mesh 继续关闭，未做 DSH 原生 Team、真实计费或 T6 验收。

## 离线复核

```powershell
node --import tsx/esm --test tests/unit/mesh/arm-m-live.test.ts tests/unit/mesh/arm-m.test.ts tests/unit/mesh/raw-responses-transport.test.ts tests/unit/mesh/taskbank.test.ts
npm run typecheck
npm run build
```

[集成测试](../../tests/unit/mesh/arm-m-live.test.ts) 临时生成完整题库，注入内存 fetch。请求经过 raw transport 的序列化和 SSE 解析，未向网络发请求。反例测试使用受信测试时钟。

## 实验运行器接入

```ts
import { createTaskbankMeshCell } from './arm-m-live.ts'
import { createAstraRawResponsesTransport } from './raw-responses-transport.ts'

// 共享 transport。构造本身不会发送请求。
const transport = createAstraRawResponsesTransport({ concurrency: 8 })
const run = createTaskbankMeshCell({
  dir, registeredSha256, questionId, seed, limits,
  call: { maxInputTokens, maxOutputTokens, maxCostMicroUsd, maxResponseBytes },
  maxCellCostMicroUsd,
})
// 仅在外层完成授权、价格和全局预算准入后调用。
// const result = await run(transport, signal)
```

- `registeredSha256` 取独立登记的题库 manifest 摘要。宿主用 `loadTaskbank` 校验全部文件和生成配方，按 `questionId` 选题，用该题登记摘要启动私有评分器。题库种子、清单、隐藏 oracle 和评分反馈不进入请求。`seed` 是实验重复标识，raw 端未提供采样种子控制。
- `rawMeshClient(transport)` 实现 `ModelClient.complete`。固定 Astra max，HTTP 工具数组为空。指令将 C3 schema 当作文本提供。只接收单个 JSON 对象，`tool-call` 的 arguments 为 JSON 字符串，`text` 的根答复为序列化的完整答案。两层均拒绝重复键和越权字段。无 shell、自动执行、隐式重试或额外模型。
- 使用真实 `MeshCommandCore` 做命令授权、引用持有、任务 revision 和回执检查。宿主在内存模拟成员、邀请、投递、任务板、材料交付与交卷。仅支持题库整份 JSON 读取，最多 8192 字节。地址目录按已开放版本过滤，发送引用只交付定位信息。成员可主动转述已知内容。仅限同一公开合成材料域，保守拒绝自由文本中的来源标记和嵌入引用，不能证明任意自然语言或跨消息保管。
- 反例按单格开始后 60 秒的阈值，在根下一次请求前注入 r2。提前答复不交卷，释放物理槽等待再答。没有独立 DSH 定时投递证明。根完成即封闭并等待在途计量。相同 run 闭包复用同一 Promise，仅首次调用的参数生效。重建闭包或进程不会恢复稳定键，外层不得重复创建同一格。
- `limits` 使用 plan 的六项上限。模型请求共用 `ResourceLedger`，工具共享命令预算和整格读取、派生上限。实测输入、输出已含缓存和推理子项。raw 暂无实价，费用保持 null，账本每次按调用费用上界占用。禁止用零价代替未知价。该适配器不提供全局付费授权、价格核验或跨进程并发控制。raw 强制输出 token 上限，输入 token 和聚合响应字节只能事后检查，外层仍须保证派发前输入上界及全局费用准入。
- 将 `outcome, usage, costMicroUsd` 与登记格的 `planSha256, questionId, seed, arm` 组合为 Run，单独保存 `trace` 和宿主标记。提交只表示已交卷，是否答对由私有评分器决定。当前未知费用不能支持正式成本比较。
