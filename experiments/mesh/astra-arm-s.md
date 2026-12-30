# S 组单人 Astra max 接口

[runAstraArmS](astra-arm-s.ts) 一次处理 [mesh-corpus-v1](corpus/README.md) 的一格。支持串行、并行调查和定时反例。与 [simulate](driver.ts) 分开调用。没有默认模型客户端、网络请求、文件工具、命令执行、派生或团队操作。

## 上层接线

```ts
import { runAstraArmS, type Clock, type ModelClient } from './experiments/mesh/astra-arm-s.ts'

const result = await runAstraArmS({ fixture, registeredSha256, limits, client, clock })
```

- 受信运行器提供私有 `fixture`、**独立预登记的夹具摘要** `registeredSha256` 和 [Usage](plan.ts) 形状的单格 `limits`。保留完整计划限额也只能同时调用一次，派生数恒为零。每格新建读历史，调用题库的 `start/read/inject/submit/finish`。本入口不绑定计划摘要、种子或组序。
- `ModelClient(request, signal)` 为异步函数。路由固定为 `ccs-pirte-copy/gpt-6.3-astra`，`reasoning` 固定为 `max`。仅把 `system` 和 `input` 作为指令和用户消息发给模型。每次 `input` 都是完整 JSON 快照，含 `task`、当前 `index`、去重后的 `reads` 和上一步结果 `last`。不要追加工具、历史、日志、判分或后台请求。
- 传输层收到的 `remainingTokens` 是本格剩余输入加输出总额，`timeoutMs` 是剩余时间。上层须在派发前核实上下文、最大输出、计价和预算，传递取消信号。一次调用对应一次物理请求，不自动重试或切换模型。返回 `{text, usage:{inputTokens,outputTokens}, costMicroUsd?}`，输出含推理，计价为实际整数微美元，未知留空。回复正文不能提供用量。
- 可省略 `clock` 使用本机单调时间。注入的 `Clock.now()` 返回单调整数毫秒，`setTimer(ms, fire)` 按相对延迟安排一次回调，返回取消函数。
- 受信端保管 `grade`。用 `outcome` 作为最终结果，超时、预算和执行错误优先于题库原始判定。`trajectory` 每次调用一行，保存起止、请求摘要、合法响应摘要、动作、结果、成功或尝试读取的公开引用摘要与版本、费用和用量。无原文、原始错误或答案。缺价时 `costMicroUsd` 为 `null`。挂起、异常或计量无效时 `usageComplete=false`，已记请求保留，已知用量仅作下界。

## 单步动作

每次一个 JSON 对象，最多 65,536 个 UTF-8 字节。重复键、附文、未定义动作和多余字段按一次错误提交结束。

| JSON | 结果 |
|---|---|
| `{"action":"read","ref":{"id":"…","version":"…"}}` | 必须精确匹配当前模型已见的目录。不可用时返回 `denied`。重复读照收正文 UTF-8 字节。 |
| `{"action":"next"}` | 按目录顺序读第一份未读材料。读完时有待投递更新则等待，否则返回 `empty`。 |
| `{"action":"submit","answer":{}}` | `answer` 按题面填写。立即交给题库，无评分反馈。提前提交的反例题仍接收更新，后一次完整提交替换旧答案。 |

反例以题面交付为零点，计划在 60,000 ms 开放 r2。计时器记录实际开放和根收件。正在执行的请求仍按旧目录解释，首次包含更新的下一次派发记为 `visibleAtMs`。预算耗尽不会重新开格。该时刻只表示交给客户端，无法证明服务端实际收到或理解。

## 离线复跑

```powershell
node --import tsx/esm --test tests/unit/mesh/astra-arm-s.test.ts
```

以下公开串行样例临时生成夹具和摘要。脚本从已读材料拼答案，每次固定增加 5 ms 和 10 个模拟 token，不请求任何模型。仅用于核对接口与记账。

```powershell
@'
import { runAstraArmS } from './experiments/mesh/astra-arm-s.ts'
import { generate, register } from './experiments/mesh/corpus/index.ts'

const fixture = generate('serial', 'public-only-s')
const limits = { requests: 10, tokens: 1000, elapsedMs: 90000, readBytes: 4096, concurrency: 1, spawns: 0 }
let ms = 0
const clock = {
  now: () => ms,
  setTimer() { return () => {} }, // 本例只有串行题，固定 20 ms 内结束
}
async function client({ input }) {
  ms += 5
  const { reads } = JSON.parse(input)
  const current = reads.at(-1)?.body.releases?.find(r => r.state === 'current')
  const op = current
    ? { action: 'submit', answer: {
        version: current.version, endpoint: current.endpoint, sources: reads.map(m => m.ref),
      } }
    : { action: 'next' }
  return { text: JSON.stringify(op), usage: { inputTokens: 8, outputTokens: 2 } }
}
const r = await runAstraArmS({ fixture, registeredSha256: register(fixture).sha256, client, clock, limits })
console.log(JSON.stringify({
  mode: 'offline-script', arm: r.arm, state: r.state,
  trajectory: r.trajectory.map(t => [t.step, t.action, t.result, t.endedAtMs, t.readBytes]),
  usage: r.usage, costMicroUsd: r.costMicroUsd, outcome: r.outcome,
}))
'@ | node --import tsx/esm --input-type=module
```

实测精简轨迹中，各列依次为调用序号、动作、结果、结束毫秒和本次读取字节。

```json
{"mode":"offline-script","arm":"S","state":{"reads":3,"repeatReads":0,"submissions":1},"trajectory":[[1,"next","read",5,57],[2,"next","read",10,57],[3,"next","read",15,170],[4,"submit","submitted",20,0]],"usage":{"requests":4,"tokens":40,"elapsedMs":20,"readBytes":284,"concurrency":1,"spawns":0},"costMicroUsd":null,"outcome":"success"}
```

## 真实运行限制

未接入真实提供方、DSH 或留出集。进程内客户端和夹具登记端必须可信，模型运行环境不能挂载仓库或访问私有夹具。上层负责隔离、付费许可、预算预检和实际路由核验。超时结束等待并发送 `AbortSignal`，无法保证远端停算或停止计费。真实请求和费用需与传输层对账。此样例不提供模型能力或 T6 验收证据。
