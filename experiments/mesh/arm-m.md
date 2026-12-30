# M 臂离线原型与接线

[runMeshArm](arm-m.ts) 面向单格异步实验，标记 `arm=M, layout=C3`。只使用现有两句协作指引和 protocol v1 的 `query/contact/record`。模型可独自答复、自选邀人、直联、建板或结束。每次响应只收一个工具调用或一段最终文本。根提交即停止新工作并等待在途结算。不要与草案 M5、同步 `simulate` 或正式 T6 成绩合并。

```powershell
node --import tsx/esm --test tests/unit/mesh/arm-m.test.ts
```

[离线夹具](../../tests/unit/mesh/arm-m.test.ts) 以脚本客户端和内存 MeshCommandCore 验证接口。未发真实模型请求。

## 共享边界

```ts
const result = await runMeshArm({ host, client, seed, limits, call, signal })
```

- S/N/P/M 可共用计划的 seed、六维 `Usage` 限额、物理请求计费与独立判分。各臂保留自己的提示和工具。M 返回 `status, reason, usage, costMicroUsd, trace`。只有 `submitted` 表示根提交已获确认，正确性由宿主独立判定。由 runner 绑定 planSha256、questionId、seed 和 arm 后生成 Run，未知用量或未评分不可算成功。
- `MeshHost.next(member)` 提供私有历史和活的 HostCall。稳定身份由 workspace、root、run、成员、宿主 requestId 和批内序号 0 组成。全树复用同一 ResourceLedger，模型请求在派发前预留。重复身份拒绝重发。调用总并发取单格限额与 8 的较小值，同一模块实例的多格共享 8 个槽。跨进程需外层统一限流。
- `permit` 必须针对真实路由、上下文及完整回复核验授权和声明。`commit` 必须同步复核活身份、受众、停止位、剩余读出字节、派生额度和稳定键，原子地执行并更新获准历史或私下交卷。只在已确认时返回 ok 和 resultBytes，读取另报 readBytes，联系方式另报获准的 peer。发送引用不授予收件人持有资格。测试夹具仅处理公开合成数据，不可作为真实授权实现。

## Live transport 接线条件

1. 在冻结计划、价格、授权和全局预算预检通过后，将每次物理调用的可信上界填入 `call` 的 maxInputTokens、maxOutputTokens、maxCostMicroUsd、maxResponseBytes。只允许 `ccs-pirte-copy/gpt-6.3-astra` 和 `reasoning=max`。禁用隐式重试、辅助请求和自动执行工具。
2. `ModelClient.complete(request, signal, id)` 的第三参仅供 runner 作稳定调用 ID。传输层应强制上下文和输出上界、响应字节及取消。保留原始 arguments 字符串交给严格解析器。返回 `{output, usage}`，其中 output 是 `{type:'tool-call', name, arguments}` 或 `{type:'text', text}`，usage 包含 inputTokens、outputTokens、costMicroUsd。可附缓存读写与推理子计数，已包含在输入或输出中。用量未知时按预留上界占用资源，费用报告 null。
3. 并行分支 live-runner 的 `LiveHost.request({id, kind:'main', prompt})` 只返回字符串。需由可信桥接层在 send 端封装已核验回复和实测账单，再在 complete 端还原，禁止从模型正文取用量。物理账只计一次，工具端同步对接 spawn/read。缺少可信账单、最终授权提交或停止屏障时保持离线。此分支未接通真实 transport、DSH 或外生更新调度。
