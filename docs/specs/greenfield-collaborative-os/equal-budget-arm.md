Status: approved (2026-12-06)

# CCE 等预算臂：脚本化预跑

## 1. 目的

把 CCE 接入等预算评测的最小闭环，使真实模型运行只需要替换 adapter，而不是重写评测代码。

- 实现：`tests/integration/cce/equal-budget-arm.test.ts`
- 产物：`.artifacts/experiments/cce-scripted-arm-20261206.json`
- 使用与五臂评测相同的 fixture 与 oracle：`getEqualBudgetTask` / `constructEqualBudgetSubmission` / `evaluateEqualBudgetTask`

## 2. 本次脚本化预跑结果（seed 17，1 shard，4 文档，compact answer）

| 指标 | 值 |
|---|---:|
| 模型调用 | 9（8 次脚本决策 + 1 次收尾纯文本回合） |
| 工具往返 | 8 |
| 工具结果字节 | 12,277 |
| 读取文档数 | 4 / 4（全部由同一工作 Agent 读取） |
| 发布 Artifact | 1（内容寻址） |
| 宿主独立判定 | passed，score 1.0 |
| 付费调用 | 0 |

流程：`cce_create_mission` → `cce_claim` → `read_document` ×4 → `cce_publish` → `cce_submit`，宿主用 `evaluateEqualBudgetTask` 独立判定发布内容。

## 3. 这证明了什么、没证明什么

**证明**：CCE 的模型工具面可以端到端承载一个真实评测 fixture 的答案；宿主能独立验证 Artifact 内容；每次模型调用与工具往返都可计量；预算闸门与 bootstrap 规则在真实组合下生效（首次尝试把 4 次读放在 Mission 之前即被闸门拒绝，测试因此固定了"先建 Mission 再读证据"的顺序）。

**未证明**：脚本化模型不产生 token、不产生费用、不反映真实模型质量。任何成本或质量结论都不能来自本产物。

## 4. 接入真实模型需要改什么

1. 把 `bootKernel` 的 `ScriptedModel` 换成 `experiments/run.ts` 的 `liveProviderMount` 路径，保留同一工具注册与 `read_document`。
2. 用 `spec.md` §6 的等预算规则分配 `maxCalls` / per-agent steps，并让 CCE 臂与 `single`、`native-team` 使用同一 fixture、同一模型、同一输出上限。
3. 成本按 provider usage 结算，未知保持 unknown；质量用同一 `evaluateEqualBudgetTask` 判定。
4. 结果写入新的 `.artifacts/` 目录，不改写历史实验。

## 5. 限制

- 单 shard 只是最小闭环；正式运行应使用冻结设计的 shard 数与 seed 集。
- 脚本化适配器不测量提示词有效性、思考预算或工具误用率。
- 本臂尚未进入 `EQUAL_BUDGET_V3_MODES`；V3 已冻结的五臂设计不得改动。
