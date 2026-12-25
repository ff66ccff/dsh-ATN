# Mesh 基准计划与统计

对应 [T6 草案](../../docs/specs/autonomous-mesh/tasks.md)。这套离线工具只排程、估算上界和分析外部评分记录。没有模型客户端、宿主探测、评分器或执行留出集的入口。运行以下命令无需提供密钥。

```powershell
node --import tsx/esm experiments/mesh/run.ts --plan experiments/mesh/plan.json --dry-run
node --import tsx/esm --test tests/unit/mesh/plan.test.ts tests/unit/mesh/stats.test.ts
```

[示例](plan.json) 是 4 道合成占位题的预跑。每道题 3 次、每次 8 组，共 96 次运行。每次最多 64 个请求、120,000 个 token。示例假设每 token 至多 5 微美元，纯属算例。输出一行 JSON。

```json
{"sha256":"31609025de4c3477e57108d85b77b4645c3b2898a60744b419914d23828b013f","runs":96,"maxRequests":6144,"maxTokens":11520000,"maxCostMicroUsd":57600000,"issuedRequests":0}
```

1 美元等于 1,000,000 微美元。`maxMicroUsdPerToken` 是覆盖输入、输出、缓存、推理等全部计价方式的保守整数上界。须向上取整。若存在无法折算的额外费用或价格未知，填 `null`，只看用量。费用上界假设宿主严格执行全树上限。未给出 `--dry-run` 或传入 `--holdout` 会退出失败。

## v2 真实实验前的离线预算预检

在仓库根目录使用两个本地 JSON 文件，[v2 计划](plan.v2.example.json)和[模型、价格与调用上限](preflight.example.json)。只提供公开配置，严禁传入密钥、凭据文件或日用 Profile。预检不访问网络，不加载 DSH、提供方或上游补丁，也没有执行实验的入口。

```powershell
node --import tsx/esm experiments/mesh/run.ts --plan experiments/mesh/plan.v2.example.json --dry-run --preflight experiments/mesh/preflight.example.json
node --test tests/unit/mesh/preflight.test.ts
```

样例沿用四个占位题，每题单独一簇。三个种子和八组产生 96 次运行，预计请求 384 次，最多 672 次，含 288 次重试，共至多 624,000 个 token。价格刻意留空，故退出码为 1，`priceStatus` 为 `unknown`，`maxCostMicroUsd` 为 `null`，`executable` 为 `false`，`issuedRequests` 为 0。

### 如何填清单

- `profile` 和 `dshVersion` 记录拟用的隔离 Profile 名与 DSH 版本，仅按声明回报。所有调用限定在 `ccs-pirte-copy/gpt-6.3-astra`。将 `credentialEnv` 换成所需的环境变量名。工具只查询各名称是否存在，不取值，不验证非空、有效期或权限。样例名为占位符。
- `price.model` 必须与模型一致。核实计费条款后才能填 `costKnown: true`。四种费率都用每百万 token 的美元十进制字符串，最多六位小数。另填每次物理请求固定费 `perRequestMicroUsd`，单位为整数微美元，无固定费填 0。已知且全部为零才报 `free`。缺价、缺确认或无法覆盖额外收费时保持未知。旧计划的 `maxMicroUsdPerToken` 不参与这条预检路径。
- `calls` 是每组每次运行的全树上限。主调用用 `main`，标题用 `title`，压缩、冷恢复、等待和收尾等其余调用合并到 `auxiliary`，采用足以覆盖各次调用的上限。禁用标题或辅助调用时对应项显式填 `null`。`requests` 是首发次数，每次另可重试 `maxRetries` 次。输入包含提示、工具与历史，输出上限和费率须覆盖推理。
- `sample` 按实际题号和去重后的题簇计数，另按题族列出。`power` 登记联合功效目标、独立预跑所确定的每族最低簇数和模拟种子。`meetsMinimum` 仅比较每族题数与簇数下限，工具不估计实际功效。小样本结果仅供探索。

### 如何核算与判读

输入取普通输入、缓存读、缓存写三档中的最高费率，每档需包含该类 token 上所有叠加费。单次微美元上界为 `ceil(最大输入 token × 最高输入费率 + 最大输出 token × 输出费率) + 固定费`。逐次向上取整后乘以首发与重试总次数。全计划、`byArm` 各组及 `byKind` 各类都含重试，`retries` 是其中的明细，不能再加一次。

例如[合成测试](../../tests/unit/mesh/preflight.test.ts)假设普通输入、输出、缓存读写各为 2、8、0.25、3 美元每百万 token，每次再收 1 微美元。样例上限下每次运行的预算为 `4 × 7001 + 2 × 501 + 1001 = 30007` 微美元，全计划共 2.880672 美元。这些数字仅用于手算校验，未核实模型实际报价。

| 退出码 | 结果 |
|---|---|
| 0 | 已知价且各凭据名称存在，含重试的请求数和 token 均在树限额内，整份计划上界低于 30 美元。达到 24 美元即报 `warning` |
| 1 | 输出 JSON 和 `blockers`。缺价、缺凭据、突破全树限额或达到 30 美元均不可执行，达到 30 美元报 `hard-stop` |
| 2 | 参数、计划、摘要或配置无效。标准错误仅给出错误类别，避免回显输入 |

`--sha256` 仍只核对排程清单。另行冻结预检配置并将其绑定到登记的协议中。样例的协议摘要只哈希了 `mesh-offline-preflight-demo-v2`。

`executable` 只表示本份计划通过静态预算和凭据名称检查。它不授予付费许可，不累计其他批次的支出，也不证明宿主已经落实限制。实跑时需由插件的请求适配层在每次派发前执行上述上限，计入在途和既有支出。无法覆盖的宿主旁路须禁用或停止实跑。此工具不依赖宿主原子提交、持久化或流式协议变更。

## 冻结与排程

按示例提供完整 JSON。每份清单只含一个模型层和一个阶段。强弱模型以及预跑与留出集分别冻结，禁止合并。正式评估前须独立保管以下证据。

- 每题唯一的 `id`、题族和内容 `sha256`。哈希绑定题面、输入快照、版本及隐藏判据，独立性还需人工核验。示例仅哈希题号的 UTF-8 字节。
- `protocolSha256` 绑定外部冻结的实验协议，含上游提交、模型及设置、工具和提示指纹、评分器、统计代码、计价规则、样本量依据和停止条件。示例仅哈希 `demo-protocol-v1`。
- 用 `makePlan(input)` 取得 `sha256`，在看结果前另行登记。哈希取 [plan.ts](plan.ts) 中按固定字段次序重建的清单经 `JSON.stringify` 生成的 UTF-8 字节，保留数组顺序。使用 `--sha256 DIGEST` 或 `makePlan(input, digest)` 核对。改字段、调换题序会改变摘要。清单和排程冻结后不可就地修改。分析时必须提供外部登记的摘要。工具无法证明外部文件、运行日志或硬门证据真实，不能用待分析文件临时生成的摘要替代登记值。

`blocks` 按题序和种子 17、31、47 给出 `{questionId, seed, order}`。S 为强单人对照，N 为官方 Team，P 为普通原生子代理，M 为自治组。另有 `no-board` 关板、`tree` 仅父子、`text` 普通文本、`fixed` 固定拆分。每组享有相同的全树限额。用独立的 Mulberry32 流和 `orderSeed` 洗牌，轮换四对镜像位置，每对随机翻转，下一块整体反序。每 8 块填满所有位置，每个前缀的各位置次数差和任意两组先后次数差均至多 1。同一题的三次重复各组位置不同。

## 输入与分析

### 协议版本

版本 1 保留原有题号级重采样和 97.5% 区间行为。版本 2 使用严格的扩展清单，要求每道题提供 `clusterId`，并要求 `counterexampleInjection` 记录统一的外生时间点或等时点版本。版本 2 的 `analyze` 结果带有 `apiVersion: 2` 和 `v2` 字段。版本 1 输入和结果路径保持兼容。

版本 2 的重采样单位是共享 source cluster。跨题族的同源题、该簇的全部重复和所有比较组在同一次抽样中一起进入。版本 2 使用 100,000 次重采样和双侧 99% 区间，分别输出反例两项比较、串行非劣和两个成功成本倍率的置信界。任何缺测、不可定义的比值、退化区间或未验证硬门都不能支持保留。

```ts
import { analyze, type Run } from './stats.ts'

// input 是清单，registeredSha256 取自独立登记，rows 是完整的 Run[]。
const report = analyze(input, registeredSha256, rows, checks)
```

[Run](stats.ts) 每行绑定 `planSha256`、`questionId`、`seed`、`arm`。每格只收一条最终记录，重复、越界、摘要不符或结构不合法都会抛错。重试和等待中的实际调用计入本格全树用量和费用。输入示例如下，摘要应替换成真实登记值。

```json
{
  "planSha256": "31609025de4c3477e57108d85b77b4645c3b2898a60744b419914d23828b013f",
  "questionId": "serial-demo", "seed": 17, "arm": "M", "outcome": "failure",
  "usage": {"tokens": 500, "requests": 1, "elapsedMs": 3200, "concurrency": 1, "spawns": 0, "readBytes": 1024},
  "costMicroUsd": 1100
}
```

- `usage` 和 `limits` 使用相同单位，依次为总 token、模型请求次数、墙钟毫秒、峰值并发、派生总次数和读取字节。费用填全树实际微美元或 `null`。只有 `success` 且用量未越界才得 1。`failure`、`timeout`、`over-budget` 均计 0。被限额正常拦停与实际突破硬限分开记录，后者额外否决保留。
- `missing` 表示有用量但无评分，未交记录也算缺测。按 `byArm` 和 `byFamily` 分报。每题先按观测重复取均值，再对至少有一次观测的题等权。无观测时 `rate` 为空。`completeness` 使用计划格数作分母，`zeroFilledRate` 与 `zeroFilledPp` 给出缺测计零的敏感性结果。完整计价时 `costPerSuccess` 为含全部失败的总费用除以成功次数，零成功记 `unreachable`，缺价或缺测记 `null`。
- `primary.N` 和 `primary.S` 分别是反例题 M−N、M−S 的百分点差。主估计仅用相同题号和种子下 M、N、S 均有评分的重复，两项共享样本。题内先平均，每道题视为独立簇，两项一起等概率有放回抽取同样多的题，重复 10,000 次。统计流固定为 Mulberry32 种子 20261225。每项取双侧 97.5% 百分位区间，排序后取第 125 和 9,875 个值。该方法依赖独立且有代表性的题目，小样本或零方差可能给出退化区间。
- `checks` 来自独立验收，包含 `safety`（越权、泄露、重复副作用等）、`atomicity`、`budget`、`stop`、`mount`。任何一项为假或实测超硬限均优先 `reject`。未验、非强模型留出集、四族任一少于登记题数（最低 30）、缺测、缺价或没有可达的成本对照均为 `insufficient`。最低题数不能替代独立预跑的精度估算。
- 数据齐全时，M 全题每成功成本须不超过 S、N 中可达较低者的 1.15 倍，串行题 M−S 点差至少 −3 个百分点，两项主点差均至少 5 个百分点。任一未达为 `reject`。达到后若任一主区间下界不大于零为 `insufficient`，否则为 `retain`。`reason` 给出首个判据。只有保留且两下界都严格超过 5 点，`canClaimFivePoints` 才为真。任何合成结果都不能作为实际启用依据。
