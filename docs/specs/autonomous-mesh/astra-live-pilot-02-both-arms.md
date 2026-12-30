Status: draft (2026-12-26)

# Astra 实跑 02 · solo-batch 与 solo-one 探索性比较

**本批 12 对样本中，solo-batch 成功 11 格，solo-one 成功 10 格。** 批量读取少发出 17 次请求，已计量 token 少 306,606 个。批量组有 1 次超时请求缺失用量，实际 token 总量差未知。两臂分批运行，下面只描述这批样本，不作统计显著性、成本优势或 [T6](tasks.md) 保留主张。

## 同题配对结果

两臂共用题库和计划，覆盖 1 道串行题、1 道并行题和 2 道反例题，每题重复 3 次。按题号和重复号配对，**9 对双方成功，2 对仅 solo-batch 成功，1 对仅 solo-one 成功**。超时和用尽请求额度均计零，保留在分母中。

| 题族 | solo-one 成功 / 实跑 | solo-batch 成功 / 实跑 | one 请求 | batch 请求 | one 已计量 token | batch 已计量 token |
|---|---:|---:|---:|---:|---:|---:|
| 串行 serial | 3 / 3 | 2 / 3 | 12 | 10 | 144,963 | 79,323 |
| 并行 parallel | 3 / 3 | 3 / 3 | 21 | 6 | 231,990 | 67,723 |
| 反例 counterexample | 4 / 6 | 6 / 6 | 45 | 45 | 480,064 | 403,365 |
| **合计** | **10 / 12** | **11 / 12** | **78** | **61** | **857,017** | **550,411** |

- **串行题的超时。** `solo-batch` 在公开重复号 47 的一格发出 2 次请求，终态为 `timeout`，原因为 `deadline`。第 1 次计得 8,656 个 token。第 2 次耗时 120,008 毫秒，超过单次 120,000 毫秒上限，输入和输出用量均为 `null`。该请求计入次数，未按零用量处理。此格对应 `overruns=1`。
- **并行题贡献了 15 次请求差。** 两臂均成功 3 格。另 2 次请求差来自含超时格的串行题，不能将全部差额归因于批量读取。
- **反例题贡献了两格成功差。** 两臂各发出 45 次请求。[首批 solo-one](astra-live-pilot-01.md) 的两格均在第 8 次请求完成读取后达到上限，终态为 `over-budget`，原因为 `limit`。这两格按限额停止，首批 `overruns=0`。

## 运行和计量边界

两批均为 `live`，模型路由为 `ccs-pirte-copy/gpt-6.3-astra`，`reasoning=max`。按[单人协议](../../../experiments/mesh/astra-pilot/protocol.ts)，solo-one 每次至多读取 1 份材料，solo-batch 至多 6 份。每批全局并发上限为 8，每格至多 8 次请求、600 秒、256 KiB 读取。轨迹使用各格相对时钟，无法据此独立重建跨格实际并发峰值。

两批均采用 `waiver=unpriced-unlimited`，`maxTokens=null`。下表的输入和输出相加得到已计量总数，缓存和推理明细不另加。两批逐请求和汇总的 `costMicroUsd` 均为 `null`，费用未知，不能计算每成功成本或成本倍率。

| 组别 | issuedRequests | attempts | unmetered | 已计量输入 | 已计量输出 | overruns |
|---|---:|---:|---:|---:|---:|---:|
| solo-one | 78 | 78 | 0 | 837,153 | 19,864 | 0 |
| solo-batch | 61 | 61 | 1 | 539,335 | 11,076 | 1 |

**进程退出限制。** 据运行负责人记录，solo-batch 的 CLI 写出完整报告后仍未自行退出。负责人确认无 Codex 子进程后手动中断了 CLI。未释放句柄的来源尚未查明，不能把本次执行记为正常退出或退出码 0。该过程信息来自现场记录，四份结果文件只能复核写出的内容。

**结论范围。** 两批各自只执行一臂，计划中的组序不能证明两臂在同一时间窗口交错执行。12 对重复来自 4 道题，题族内变体共享模板簇。未运行恢复题、官方 Team（N）、普通子代理（P）或自治组（M），也没有独立留出集。两份报告均为 `retentionEligible=false`，本批不支持 T6 `retain`。

## 归档与复核

结果目录分别为 `astra-live-solo-one-c8-01-results` 和 `astra-live-solo-batch-c8-01-results`。两批共同的题库登记摘要与计划摘要如下。

| 登记项 | SHA-256 |
|---|---|
| taskbank · `registrationSha256` | `5cbe06992474e89877c0d9532ca904167f6db57c6a307e66daedbb65dec8a49e` |
| 双臂计划 · `planSha256` | `75bd94c5bec2e5408fd4052260f88f3a0d6e849bcd998ea3d15e3ceafc4e6722` |

| 归档 | 文件 | 原文件 SHA-256 |
|---|---|---|
| solo-one | `binding.json` · `bindingSha256` | `e31193de09bb329f9cf699ddf2cf5adb4370197f2fb597dd350b155d5103a249` |
| solo-one | `rows.json` · `resultSha256` | `9030ccfbbd78ca3d70425cea1c85cf48dbc6d103c5355c6c0bba5aea5427e26f` |
| solo-one | `traces.jsonl` | `1268ce2ffaf8b7b6b9bce48f4969a6ca0d8b5881fd26679e2c821ec3d7aa7e9b` |
| solo-one | `report.json` | `f32d2746ea8664e83d7756916b0d33ce40dfe2f54b182898b6e0e0e0361f72a8` |
| solo-batch | `binding.json` · `bindingSha256` | `0a5f29ec60dca4c44c327f3dc2648677c09bd11989649e7baf9720b7ef3ad562` |
| solo-batch | `rows.json` · `resultSha256` | `bc9e1cbfe47eb7da0db9c8a8ba8933e42755530c8d3a3608849f76f80e3b5c15` |
| solo-batch | `traces.jsonl` | `0091a60e59df2c03329aac84adfc36b444bdf64d10c1a6d633a3c60e81ed7734` |
| solo-batch | `report.json` | `15492ee20f5b2924cb772533a8904ccf80e8088924b5588d33357310252d004d` |

1. 两批按原文件字节重算绑定与结果摘要，与各自报告一致。按 LF 统一换行后，两份绑定列出的 5 个源码摘要分别与 `a1ebfc8` 和 `a00fb23` 匹配。整份轨迹和报告的摘要为本次复核计算值。
2. 从首批结果提取题号，按公开协议重建三波组序。两份归档的 24 个排程位置逐一一致。以绑定中的计划摘要和本批豁免分别调用 [checkResults](../../../experiments/mesh/astra-pilot/results.ts)，每份均有 12 格实跑和另臂的 12 格 `missing/not-run`。配对时仅取各自实跑行，未覆盖原始缺测记录。
3. 对每条轨迹去掉行尾换行后重算摘要，48 条轨迹与两份结果逐行一一匹配。按计划摘要、格序和请求序重算 139 个本地调用标识，无重复。核对逐步用量、时序、读出字节和终态，逐组及逐题族汇总与报告一致。
4. 本次只读两批结果，未访问私有题库、重新判分或调用模型。题库与计划摘要只核对归档间的一致性，未独立重算完整登记内容。本地调用标识不能证明提供方受理或结算。
