# Astra 离线计分审计

在仓库根目录使用 Node 24.9 或更高版本。只读输入，标准输出为 JSON。两个摘要必须来自看结果前独立保存的登记记录。

```powershell
node experiments/mesh/score-audit.ts --plan plan.json --plan-sha256 $planPin --manifest audit.json --manifest-sha256 $auditPin --log public.jsonl
node --test tests/unit/mesh/score-audit.test.ts
```

- `plan.json` 使用 [v2 八组计划](plan.v2.example.json)，登记值为 `makePlan(plan).sha256`。审计清单 `audit.json` 的登记值为文件 UTF-8 原文的 SHA-256 小写十六进制，包含换行。两者和每行日志都使用 JSON.stringify 的值写法，可加空白，字段名不得重复。
- 清单格式如下。将占位摘要替换成外部登记值。来源选 `synthetic` 或 `recorded`，仅标记输入来源。价格未知用 `null`。有已核实报价时可填 [预检示例](preflight.example.json) 的完整 `price` 对象，单位相同。

```json
{"version":1,"source":"synthetic","planSha256":"<planPin>","model":"ccs-pirte-copy/gpt-6.3-astra","reasoning":"max","maxConcurrency":8,"price":null}
```

- 公共 JSONL 每格一条终态记录，完整可运行输入见[合成测试](../../tests/unit/mesh/score-audit.test.ts)中的 `sample`。字段为 `planSha256, manifestSha256, questionId, seed, arm, startedAtMs, endedAtMs, readBytes, spawns, outcome, reason, attempts`。结局和原因的允许组合见 [reasons](score-audit.ts)。禁止附带题面、答案、响应文本、错误原文或自报硬门。题号须是登记过的公开标识。
- 每次物理请求记录 `requestSha256, retryOf, kind, model, reasoning, startedAtMs, endedAtMs, status, usage, costMicroUsd`。请求摘要全局唯一。首发的 `retryOf` 为 null，重试引用同格前一次失败请求的摘要。类型为 main、title 或 auxiliary，状态为 ok、timeout 或 error。所有起止使用同一时间轴的整数毫秒，按左闭右开区间重算峰值。
- `usage` 含非负整数 `input, output, cacheRead, cacheWrite, reasoning`。输入包含互斥的缓存读写，输出包含推理。逐请求合计费率后向上取整到微美元再加固定费。缺用量或费用分别填 null。已知 token 和已报费用小计保留，不能核清的总费用留空。
- 退出 2 表示输入被拒。退出 0 仅表示已生成计分板。按排程通过 `cells[].line` 回查原文，未交格保留为 no-record。`outcomes` 分开列出终态和未交格，`report` 沿用 stats v2 的计零、缺测和区间规则。日志不能证明真实性、没有删改、真实报价或独立宿主硬门，故不授予 retain。该入口不直接消费模拟器输出、预约流水或双组试验。
