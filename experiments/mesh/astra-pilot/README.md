# Astra 单人读取 pilot v1

本协议只探索批量读取能否减少请求、是否影响答案完整性。[T6 草案](../../../docs/specs/autonomous-mesh/tasks.md)的原生对照和保留检验仍未运行。基线为 `2a8b5f0`，配置见 [pilot.json](pilot.json)。此目录只提供离线登记、动作解析和结果核验，没有付费入口。

## 从仓库根复跑

```powershell
$cli = 'experiments/mesh/astra-pilot/cli.ts'
node --import tsx/esm --test "tests/unit/mesh/astra-pilot*.test.ts"
node --import tsx/esm $cli --schema
node --import tsx/esm $cli --result-schema
node --import tsx/esm $cli --dry-run
```

Schema 导出退出 0。默认计费模式的离线检查退出 1。参数、摘要或数据无效退出 2，错误不回显输入。

## 本批次已授权免价格检查

```powershell
$dir = Join-Path $env:TEMP ('astra-' + [guid]::NewGuid())
node --import tsx/esm experiments/mesh/astra-pilot/cli.ts --dry-run --pricing-mode unlimited-unpriced --out $dir
```

也可在配置副本显式设置 `"pricingMode": "unlimited-unpriced"`。模式写入冻结摘要，复核和结果检查沿用同一开关，冲突或拼写错误拒绝。此模式下退出 0 表明协议检查成功，适配器读取 `pricingAllowed=true` 可跳过本批次美元报价、账本、预警和硬停。即使夹带旧报价，费用仍未知，逐请求 costMicroUsd 必须填 null，禁止推算费用、成本排名和保留结论。总 token 不另设计费额度，两个组仍共用下述每格请求、token、读出和超时限制。此 CLI 不发送请求，`executable=false` 和 `live-adapter-unverified` 记录真实适配器仍须独立核验。

## 可比较的范围

| 标签 | 本次安排 |
| --- | --- |
| solo-one | 单根、每次读一份。能力接近 S，未经强层校准 |
| solo-batch | 单根、按输入顺序一次读一至六份。与前组只有读取宽度不同 |
| N / P | 排除。需要官方 DSH preset、原生 Team 开关及横向消息的真实适配。现有 [T4 夹具](../../../docs/specs/autonomous-mesh/t4-report.md)使用脚本模型，不能当作在线 N 或 P |
| M / M5 | 排除。整轮拒绝、撤权、停止等宿主条件仍有缺口，生产 Mesh 关闭 |

两种单人方案只需文本请求和受信评测端，当前仓库可验证动作与夹具，尚未验证真实提供方、最大推理档或并发执行。禁止用 Codex 角色扮演、多次独立回答或 [模拟驱动](../driver.ts)补原生组。[plan.ts](../plan.ts) 固定八组，[stats.ts](../stats.ts) 需要原组别和完整登记。这里的记录独立保存，不改名灌入 v2。

## 给后续真实适配器的约定

1. 固定 `ccs-pirte-copy/gpt-6.3-astra` 和 `reasoning=max`，每次核对实际路由与生效参数。禁止降档、回退、额外工具、委派、标题、压缩、辅助调用及自动重试。各格新会话，禁用跨格记忆和可控缓存，记录不可控缓存。其余参数保留提供方默认，冻结实际版本与设置，无法核验则不启动。
2. [题库](../corpus/README.md)串行 1、并行 1、反例 2，共 4 题、3 个模板簇。预跑整簇排除于留出集。重复号 17、31、47 各一波，提供方支持时用作请求 seed，否则记录不支持与独立请求 ID 摘要。顺序种子 20261226，每波四对镜像交替发起，两组各先发两次。每格最多一个在途请求，所有登记格按波次展开后的顺序进入全局 8 槽位池，允许跨波填充，结果仍按登记顺序归档。共 12 对、24 格，只跑一次。
3. 评测端用各题私有随机种子调用 `generate`，核对 `register` 后每格独立 `start`。仅发登记的 `prompts[arm]`、`brief`、本格动作历史、逐项 `read` 返回的正文或 null、统一更新目录。模型侧隔离评测端，禁止挂载仓库、文件、网络、种子、未来索引、oracle、评分或其他格记录。无原生工具。每次只解析一个 JSON 动作，用 [parseAction](protocol.ts) 校验，最大 16 KiB。按顺序执行读取，重复读重复扣字节。答复即时 `submit(answer)`，无反馈。格式错误含重复键按 `submit(null)` 处理，结束该轮，禁止修复重试。只在格末 `finish()` 一次。
4. 以各根收到题面时的单调时钟为零。反例在 60,000 ms 调用 `inject(60000,'r2')`，同时投递给根，包括已答复的空闲根。在途请求不抢断，下一请求携带更新。不强制暂停或返还预算。分别记录计划、实际开放、根收件、首次可见毫秒数，未发生填 null。提前开放、未交付或根收件晚于 61,000 ms 记缺测。交付后未处理记失败。保留 received、discovered、corrected，最后一次完整提交决定成绩。
5. 单请求 120 秒，单格 600 秒、8 次请求、256 KiB 正文，先到即停。每次输入至多 4096 token（含系统与历史），输出至多 4096（含推理），全程最多 192 次、1,572,864 token。失败、超时、耗尽均计零，不重开。传输、夹具故障、未评分和未启动格明确记 missing，保留已用量，禁止补抽。分题族和组报告成功数、完整率、缺测计零敏感性、同题同重复完整配对差及耗时和请求量。无功效、保留、安全等价或生产结论。

## 费用与冻结

默认模式（省略 pricingMode 或指定 metered）沿用[预检](../preflight.ts)的每百万 token 美元十进制费率。每次按普通输入、缓存读写最高价乘输入上限，加含推理输出价乘输出上限，向上取整到微美元再加固定费。已花、未结预留及全计划上界合计达到 $24 预警，达到 $30 硬停。实跑每次派发前全局原子预留，未知结算不释放，取消和失败照计。价格、附加费、已有支出或预留未知即阻断实跑和费用主张。真实 inputTokens 已含互斥的缓存读写，outputTokens 已含 reasoningTokens，子项不重复加。每次按已核账单记 costMicroUsd，未知填 null。仅在完整计价且无缺测时用含失败的总费用除成功数，零成功不可达。

核实报价和共享账本后，用 `--config` 指向填好 price 与 budget 的本地副本，各命令保持相同配置。先在模型不可访问、已限制权限的目录登记。下例用默认未知价演示离线路径，目录须全新，严禁提交私有文件。

```powershell
$dir = Join-Path $env:TEMP ('astra-' + [guid]::NewGuid())
node --import tsx/esm $cli --dry-run --out $dir
node --import tsx/esm $cli --dry-run --verify $dir --sha256 $registeredSha256
node --import tsx/esm $cli --dry-run --verify $dir --sha256 $registeredSha256 --results $resultsFile
node --import tsx/esm $cli --dry-run --verify $dir --sha256 $registeredSha256 --results $resultsFile --result-sha256 $registeredResultSha256
```

首条创建 private-seeds.json 和 manifest.json。运行前独立登记输出的 sha256，复核时从登记处取回 `$registeredSha256`。另登记 bindingSha256 对应的环境清单，含协议文档、实际提交、适配器、宿主、运行环境、提示与路由证据及本批次授权，计费模式另登记费率依据和预算许可。缺少受信适配器、隔离或强制限额时保持关闭。

每批新建只写一次的受限结果目录。按结果 Schema 将 planSha256、bindingSha256 和按 waves 展平顺序的全部 24 行写入 `$resultsFile`。逐格 traceSha256 绑定脱敏起止、实际请求、动作回执、注入、用量和原始判分记录，物理请求 idSha256 全批唯一。缺测保留占位和原因。独立封存结果原始字节摘要 resultSha256，复核时取回 `$registeredResultSha256`。失败与超限原件一并保留，禁止覆盖、筛选或事后重算登记值。[结果校验](results.ts)只核对结构和内部一致性，无法证明日志真实、账单完整或宿主强制执行。
