Status: draft (2026-12-26)

# Astra 实跑 01 · solo-one 探索性 pilot

**solo-one 在 12 格中成功 10 格（83.3%），另 2 格均在反例题上用尽请求额度，计零。** 这是一次真实模型单人读取预跑，覆盖 4 道题、每题 3 次重复。没有可比较的第二组，不能据此判断批量读取或 Mesh 的收益。[T6](tasks.md) 不可判为 `retain`，归档标记为 `retentionEligible=false`。

## 逐题族结果

| 题族 | 题数 | 成功 / 实跑格 | 达到上限 | 请求 | 输入 token | 输出 token | 合计 token |
|---|---:|---:|---:|---:|---:|---:|---:|
| 串行 serial | 1 | 3 / 3 | 0 | 12 | 142,295 | 2,668 | 144,963 |
| 并行 parallel | 1 | 3 / 3 | 0 | 21 | 225,412 | 6,578 | 231,990 |
| 反例 counterexample | 2 | 4 / 6 | 2 | 45 | 469,446 | 10,618 | 480,064 |
| **solo-one 合计** | **4** | **10 / 12** | **2** | **78** | **837,153** | **19,864** | **857,017** |

- **两格为何计零。** 6 格反例均在第 60 秒开放更新，根收件较计划晚 1 至 14 毫秒。4 格完成修正。另 2 格的第 8 次请求都用于读取，无法再发请求提交修正，终态为 `over-budget`，原因为 `limit`。这两格的 16 次请求和 154,702 个 token 已计入表中。按限额停下与实际越界分开统计，故 `overruns=0`。
- **其余 12 格。** 双组排程共 24 格，`solo-one` 无缺测。`solo-batch` 的 12 格全部保留为 `missing/not-run`，请求数为 0，不计入上表分母。官方 Team（N）、普通子代理（P）和自治组（M）均未运行。
- **样本边界。** 公开题库有 90 份题面，三族各 30 份。[运行器](../../../experiments/mesh/astra-pilot/run.ts)按固定位置只选取首道串行、首道并行和前两道反例。[生成器](../../../experiments/mesh/corpus/generate.ts)将每族的变体归为同一模板簇。重复运行不能增加独立题簇数，本批也没有恢复题或独立留出集。

## 运行与计量条件

模型路由为 `ccs-pirte-copy/gpt-6.3-astra`，`reasoning=max`，归档模式为 `live`。全局并发上限为 8，所有格共享 8 个槽位。每格串行请求，每次读取至多一份材料。轨迹时钟以各格起点为零，无法从这四份文件独立重建跨格实际并发峰值。

[单人协议](../../../experiments/mesh/astra-pilot/solo-one.md)保留每格 8 次请求、600 秒、256 KiB 读取及单次请求 120 秒的限制。12 格合计最多 96 次请求。实际 `issuedRequests=attempts=78`，`unmetered=0`。总量按输入加输出计算，缓存与推理明细不重复相加。

本批显式采用 `waiver=unpriced-unlimited`，`maxTokens=null`。78 次请求均有输入或输出超过原单项 4,096 token 阈值。每次请求及汇总的 `costMicroUsd` 均为 `null`，费用未知，不能视作免费，也不能计算每成功成本、成本倍率或据此支持保留。

## 归档与独立复核

题库为 `astra-pilot-live-c8-01`，结果目录为 `astra-live-solo-one-c8-01-results`。下表仅列脱敏摘要。复核使用 `a1ebfc8` 检出，未重跑模型。

| 对象 | SHA-256 | 复核依据 |
|---|---|---|
| taskbank · `registrationSha256` | `5cbe06992474e89877c0d9532ca904167f6db57c6a307e66daedbb65dec8a49e` | 绑定与报告一致 |
| 单人计划 · `planSha256` | `75bd94c5bec2e5408fd4052260f88f3a0d6e849bcd998ea3d15e3ceafc4e6722` | 绑定、结果、报告和 24 条轨迹一致 |
| `binding.json` · `bindingSha256` | `e31193de09bb329f9cf699ddf2cf5adb4370197f2fb597dd350b155d5103a249` | 原文件重算，与结果和报告一致 |
| `rows.json` · `resultSha256` | `9030ccfbbd78ca3d70425cea1c85cf48dbc6d103c5355c6c0bba5aea5427e26f` | 原文件重算，与报告一致 |
| `traces.jsonl` | `1268ce2ffaf8b7b6b9bce48f4969a6ca0d8b5881fd26679e2c821ec3d7aa7e9b` | 复核时计算的整文件摘要 |
| `report.json` | `f32d2746ea8664e83d7756916b0d33ce40dfe2f54b182898b6e0e0e0361f72a8` | 复核时计算的整文件摘要 |

1. 只检查题库公开目录。90 份题面的字段、任务文本摘要和 240 个初始定位符符合[公开格式](../../../experiments/mesh/corpus/taskbank.ts)。绑定列出的 5 个源码文件按 LF 统一换行后重算，摘要全部匹配。
2. 从结果行提取题号和题族，按[公开协议](../../../experiments/mesh/astra-pilot/protocol.ts)重建三波组序，以绑定中的计划摘要调用双组 [checkResults](../../../experiments/mesh/astra-pilot/results.ts) 并传入本批豁免。24 格通过结构和顺序检查，返回 `missing=12`、`overruns=0`。
3. 对轨迹逐行去掉行尾换行后计算 SHA-256，按 `traceSha256` 与结果行一一匹配。核对各步时间、读出字节、用量和终态，按计划摘要、格序和请求序重算 78 个本地请求标识，无重复。逐组及逐题族重算的计划格、成功、缺测、请求、累计耗时与报告一致。

未访问题库私有清单或隐藏判据，无法独立重算题库和计划的完整摘要或重新判分。上述检查验证归档内部一致性，不能独立证明提供方受理、结算或宿主安全门通过。
