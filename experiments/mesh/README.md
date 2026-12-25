# Mesh 基准计划与统计

对应 [T6 草案](../../docs/specs/autonomous-mesh/tasks.md)。`run.ts` 只预览排程和预算。`simulate.ts` 用[合成题库](corpus/README.md)跑完整的 v2 预跑流程。两个入口都不需要密钥，不连接模型或 DSH。

## 一次离线 dry-run

**stub/simulation 只能验证驱动、判分和统计流程，不能证明模型性能。** 在仓库根目录执行，每次指定一个新目录。

```powershell
node --import tsx/esm experiments/mesh/simulate.ts --dry-run --out .artifacts/mesh/driver-demo-01
node --import tsx/esm --test "tests/unit/mesh/*.test.ts"
```

内置示例使用公开夹具种子 `mesh-public-demo`、顺序种子 321、重复种子 17、31、47。三个题族各一题，八组，每组九格。协议摘要仅哈希示例标识 `mesh-script-stub-v1`。一次运行的标准输出如下。

```json
{"mode":"stub/simulation","notice":"仅用于验证离线流程，脚本模拟不能证明模型性能。","sha256":"36f13a7ed9d23bc85d6251a3a1a77b6eebd1f53349220dcba9f404280e801a88","runs":72,"maxRequests":4608,"maxTokens":8640000,"maxCostMicroUsd":43200000,"issuedRequests":0,"actualCostMicroUsd":0,"simulatedRequests":366,"simulatedCostMicroUsd":87360,"decision":"insufficient","reason":"unverified-gates"}
```

运行器独占创建目录及 `result.json`，已有目录即使为空也拒绝写入。文件包含 `plan`、逐格 `rows`、同序 `traces`、独立硬门 `checks` 和 v2 `report`。不保存题面、正文、隐藏答案或脚本提交。运行时返回对象逐层冻结，文件本身仍需按归档要求保管。

也可以一次传入三项外部输入。清单须为 v2 `pilot`，题库文件是按原键序保存的 `Fixture[]`，摘要取自预先登记的 `makePlan(manifest).sha256`。驱动在首格执行前核对清单、各题登记行和反例时点，拒绝缺题、额外夹具、重复夹具或留出集。

```powershell
node --import tsx/esm experiments/mesh/simulate.ts --dry-run --out .artifacts/mesh/driver-demo-02 --plan pilot.json --corpus fixtures.json --sha256 $registeredSha256
```

## 脚本适配器与边界

[driver.ts](driver.ts) 的 `simulate({ manifest, registeredSha256, fixtures, drivers, checks })` 按计划块顺序调用 `drivers[arm]`。可用 `drivers: { ...scriptDrivers, M: myDriver }` 替换一组。每格新建一个同步 `ArmDriver`，只接收 `{ arm, seed, brief }`，返回 `(host, update) => void`。首次 `update` 为空。脚本只用 `host` 模拟操作，不传入评分或累计用量。仅运行受信任的本地脚本，进程内回调没有沙箱。

- 串行组逐份读取。反例组读取旧记录，再按目标匹配新证据。所有组从虚拟时间零开始，统一于 60,000 ms 开放 r2 并投递到根。提前回答也会收到更新。若仍有在途批次，在该批结束时中断旧回调，先交付更新再继续。轨迹分别记录计划、开放、根收件和脚本可见时刻。未发生的时刻为 `null`。
- [stubs.ts](stubs.ts) 在并行题中分成员保存报告。根编号为 0。S 自读，N 和 P 模拟原生消息，M 和 no-board 转发引用。N 和 M 各增加一次开板请求。双成员默认按 1→2→0 汇集，tree 改走 1→0→2→0，text 仅转述地址并由收件者重读，fixed 固定三人各自回根。轨迹中的 `readsByMember`、`repeatReads` 和 `messages` 可核对路径及读取开销。
- 每格全树共用一份限额。`spawn` 累计派生，`batch([每请求的 token 数], 毫秒)` 按数组长度记录请求数和并发峰值，时间只加一次。`send` 每跳模拟 24 token 和 10 ms。`read` 在交付前按正文 JSON 的 UTF-8 字节计费，重复读取重新累计。被拒的操作不获凭证、不扣本次用量。超限记 `over-budget`，超时记 `timeout`，已受理批次保留费用，脚本异常记失败。`submit` 由题库即时判分，`missing()` 保留已花用量并单列缺测。
- 模拟成本取已计 token 数乘以清单上界单价，缺价保留 `null`。示例的 87,360 微美元只用于核对算术。v2 按来源簇配对重采样 100,000 次。三族示例没有恢复题，成本倍率和不完整的置信界保留 `null`。默认硬门未验，任一显式失败优先否决。即使传入全部通过的检查，预跑也只能是探索结果。

**插件与宿主分工**　排程、虚拟时钟、读出准入、脚本路由、计量、判分和统计全部在 dsh-atn 的实验目录完成。适配层用本地收件箱和虚拟批次替代实际投递与模型调用，不改宿主、默认 preset 或工具面，不依赖上游补丁。真实运行的跨进程隔离、成员权限、流式输出前的整轮拒绝、持久化与恢复的一致性、停止屏障和实际计费仍需宿主提供可核验证据。模拟不会把这些硬门设为已通过。

## 只预览排程

```powershell
node --import tsx/esm experiments/mesh/run.ts --plan experiments/mesh/plan.json --dry-run
node --import tsx/esm --test tests/unit/mesh/plan.test.ts tests/unit/mesh/stats.test.ts
```

[示例](plan.json) 是 4 道合成占位题的预跑。每道题 3 次、每次 8 组，共 96 次运行。每次最多 64 个请求、120,000 个 token。示例假设每 token 至多 5 微美元，纯属算例。输出一行 JSON。

```json
{"sha256":"31609025de4c3477e57108d85b77b4645c3b2898a60744b419914d23828b013f","runs":96,"maxRequests":6144,"maxTokens":11520000,"maxCostMicroUsd":57600000,"issuedRequests":0}
```

1 美元等于 1,000,000 微美元。`maxMicroUsdPerToken` 是覆盖输入、输出、缓存、推理等全部计价方式的保守整数上界。须向上取整。若存在无法折算的额外费用或价格未知，填 `null`，只看用量。费用上界假设宿主严格执行全树上限。未给出 `--dry-run` 或传入 `--holdout` 会退出失败。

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
