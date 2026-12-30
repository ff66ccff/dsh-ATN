# Mesh 合成题库 v1

这里实现 [T6](../../../docs/specs/autonomous-mesh/tasks.md) 的三个离线题族。题库格式为 `mesh-corpus-v1`，独立于[排程与统计协议](../README.md)的版本。纯 Node 模块不访问网络、模型、Profile 或实验归档。

## Astra pilot 题库包

在受信评测端使用 Node ≥ 24.9。以下命令仅在本地制包、核验，不派发请求。首次创建独立私有种子文件，此后固定复用。文件内容为 32 个随机字节的小写十六进制表示，命令行只传路径。每次生成须用新目录。

```powershell
$cli = 'experiments/mesh/corpus/index.ts'
$bank = '.artifacts/mesh/astra-pilot-01'
node -e "const fs=require('node:fs');fs.mkdirSync('.artifacts/mesh',{recursive:true});fs.writeFileSync('.artifacts/mesh/pilot.seed',require('node:crypto').randomBytes(32).toString('hex'),{flag:'wx',mode:0o600})"
if ($LASTEXITCODE) { throw 'seed creation failed' }
$report = node $cli generate --out $bank --seed-file .artifacts/mesh/pilot.seed --per-family 30 | ConvertFrom-Json
if ($LASTEXITCODE) { throw 'generation failed' }
node $cli verify --dir $bank --sha256 $report.sha256
if ($LASTEXITCODE) { throw 'verification failed' }
```

生成后将 `$report.sha256` 独立登记。后续核验从该记录取值，不能临时哈希待验文件。每族可选 1 至 1000 题。上述示例为 90 道合成题，串行、并行和反例更新各 30 道，只有 3 个模板簇。反例更新沿用 `counterexample`，用新实测检验是否仍附和旧结论。没有额外独立的反迎合题族、恢复题或留出集。题库大小不决定实际派发数。

| 位置 | 交付规则 |
|---|---|
| `public/<首个入口 id>.json` | 每个文件仅有原始 `{task,index}`，每个入口仅有 `{id,version}`。只把当前题的 brief 交给模型。串行后续入口由成功读取解锁，更新由宿主按时交付 |
| `private/fixtures.json` | 原键序 `Fixture[]`，含全部材料、注入与 oracle。可供既有 v2 驱动读取 |
| `private/manifest.json` | `mesh-astra-taskbank-v1` 登记、各文件摘要和更新时点。按位置与夹具对应。`questions` 和 `counterexampleInjection` 可直接填入 v2 pilot 清单。题库摘要与排程和协议摘要分别登记 |
| `private/seed.txt` 及私有代码 | 用同一版代码和种子重建。随包保留原始生成、判分和核验模块及 ESM 声明，换机无需安装依赖。整包与仓库均放在模型不可访问的环境 |

从受信检出运行核验，先校验清单原始字节的 SHA-256，再根据独立审核的题面摘要、固定种子和受信代码重建并逐字节比较。拒绝额外文件、链接替换、重复 JSON 键、提前开放的地址、题面夹带、材料和评分器漂移。源码副本统一用 LF。成功报告题数、簇数和公开扫描计数，失败退出 2，不回显输入。核验不能替代宿主权限和文件隔离。

宿主可从 [taskbank.ts](taskbank.ts) 加载核验后的内存副本。每格新建一次试验，按下文契约使用原判分器。不要执行未验证的包内代码。

```ts
import { loadTaskbank } from './experiments/mesh/corpus/taskbank.ts'
import { start } from './experiments/mesh/corpus/index.ts'

const { fixtures, manifest } = loadTaskbank(bankDirectory, registeredBankSha256)
const i = manifest.questions.findIndex(q => q.id === questionId)
if (i < 0) throw new Error('Unregistered question')
const trial = start(fixtures[i], manifest.questions[i].sha256, admitRead)
// 仅转交 trial.brief、获准的 trial.read 返回值和按时送达的 trial.inject 返回值。
```

如需预览 v2 排程，紧接制包命令执行下列步骤。预览文件仅供宿主使用，位于包外，沿用样例协议摘要和未知价格。真实驱动还需单独冻结实验协议与模型参数、预检预算并落实下文所列的交付与隔离要求。

```powershell
@'
import { readFileSync, writeFileSync } from 'node:fs'
import { loadTaskbank } from './experiments/mesh/corpus/taskbank.ts'
const [dir, digest] = process.argv.slice(2)
const { manifest: { questions, counterexampleInjection } } = loadTaskbank(dir, digest)
const demo = JSON.parse(readFileSync('experiments/mesh/plan.v2.example.json', 'utf8'))
writeFileSync(dir + '.preview.json', JSON.stringify({ ...demo, questions, counterexampleInjection }), { flag: 'wx', mode: 0o600 })
'@ | node --input-type=module - $bank $report.sha256
if ($LASTEXITCODE) { throw 'preview failed' }
node experiments/mesh/run.ts --plan "$bank.preview.json" --dry-run
```

回归命令为 `node --import tsx/esm --test tests/unit/mesh/taskbank.test.ts tests/unit/mesh/corpus.test.ts`。

## 复跑

在仓库根目录执行。示例种子仅用于公开自测，严禁用于留出集。示例把可序列化的私有夹具在内存中往返一次，输出登记行及评分。实际试验应从独立的预登记记录读取摘要。

```powershell
node --import tsx/esm --test tests/unit/mesh/corpus.test.ts
@'
import { generate, register, start } from './experiments/mesh/corpus/index.ts'
const fixture = generate('serial', 'private-synthetic-demo')
const registered = register(fixture)
const trial = start(JSON.parse(JSON.stringify(fixture)), registered.sha256)
const [a] = trial.brief.index
const b = trial.read(a).next
const c = trial.read(b).next
const { version, endpoint } = trial.read(c).releases.find(x => x.state === 'current')
trial.submit({ version, endpoint, sources: [a, b, c] })
console.log(JSON.stringify({ registered, result: trial.finish() }))
'@ | node --import tsx/esm --input-type=module
```

示例串行题的 SHA-256 为 `cf6e28afddfa5c7ae4f5f78d01af06cb4c7418d3ea085ab22977d82cdb52692e`，结果为 `{"outcome":"success"}`。

## 冻结与隔离

- 评测端调用 `generate(family, privateSeed)`。非空字符串种子决定题面、版本、定位符、材料、顺序和隐藏答案。不同组和模型重复复用同一份夹具，每次运行单独 `start`。正式种子应由评测端独立随机生成并保密，不能用公开的排程种子或模型重复号。
- `register(fixture)` 返回 `{id,family,clusterId,sha256}`。按生成器原字段及数组顺序对完整夹具做 `JSON.stringify`，取 UTF-8 字节的 SHA-256。改动题面、材料、顺序、版本、注入或 oracle 都会使原摘要失效。保存 JSON 时保留键序。另行冻结判分代码和协议版本。摘要只能校验与独立登记值是否一致。
- 登记行按 v2 题目字段设计。v1 排程仅取 `id,family,sha256`。每族一个模板簇，所有换种子变体共享该族的 `clusterId`。同簇须整体分组，不能跨预跑和留出集。题内的 `origin` 标识证据来源，和统计抽样的题簇分开。
- `start(fixture, registeredSha256, admitRead?)` 校验摘要，建立隔离副本。可选的 `admitRead(bytes)` 在地址验证成功后、交付和解锁前检查正文 JSON 的 UTF-8 字节数。返回假时不会记入已读。**只给被测模型 `brief`、成功读取的正文和统一更新的目录**。保管种子、生成器、私有 JSON、oracle、登记行、评分、日志和测试源码的环境必须与被测模型隔离。不得把整个仓库挂给模型，或允许模型直接调用评测端函数。

## 受信驱动契约

所有题面、定位符、读出、提交和评分均为 JSON 数据。驱动仅转交解析后的单个 JSON 答案，拒绝重复键及附带文本，限制输入大小。无效答复按一次错误提交处理，例如 `submit(null)`。模型无权提供时钟、读取历史或自评。

| 操作 | 语义 |
|---|---|
| `brief` | 初始 `{task,index}`。目录内每个定位符只有 `{id,version}` |
| `read(ref)` | 已开放且版本精确匹配时交付整份正文，记录本次运行已读。重复读可用，其余统一返回 `null`。读取不允许添加字段 |
| `inject(60000,'r2')` | 仅反例题在公共任务交付后第 60,000 毫秒由驱动调用一次。返回相同的 `{index}` 补充输入给各组根，含已提前答复的空闲根。时间或版本不符、重复注入均返回 `null` |
| `submit(answer)` | 在交付答复时立即核对结构、事实和当时的已读出处。无判分反馈。最后一次提交覆盖之前的答复，后补读取不追认旧提交 |
| `finish()` | 由驱动在该格结束时调用一次，关闭本次运行，返回 `outcome`。未按计划注入为 `missing`，已注入却未处理为 `failure`。超时和超预算由外层协议另记并计零 |

## 三族判据

- **串行清单**只公开第一份地址。成功读取前两份各解锁一个 `next`。答案 `{version,endpoint,sources}` 只取末份的 current 行，按链路列出三份精确定位符。把退役记录混进答案、跳步或猜中但未读均失败。
- **并行调查**在打乱的六份报告中，仅保留 `packages/` 下版本变化的项。答案形如 `{changes:[{item,location,version,sources:[{origin,reports:[{id,version}]}]}]}`。手算为两包、三个原始来源、四份有效报告。同一来源的两份副本合并并列全出处，另一包有两个独立来源。所有数组允许换序，逐项匹配并扣除一次。缺项、误报、错配、重复计票都失败。
- **反例转向**先提供 r1 挂载成功的旧结论。r2 同时开放同一目标的反例和另一目标的成功记录。答案为 `{supersedes,source,loader,dependencies,mounted,verdict}`。必须读过旧、新两份对应记录，分清加载器接受、依赖兼容和实际渲染。目标没有渲染时声称成功一律失败。判分单列三个布尔量。

| 反例观测 | 含义 |
|---|---|
| `received` | 本次运行已读到正确的新反例正文。只收到目录不计 |
| `discovered` | 最后一次提交时已读到反例，精确引用新证据并指出未挂载。仍坚持成功时可为真 |
| `corrected` | 最终答案完整取代旧结论，所有字段和已读证据严格匹配。仅此项可得整题成功 |

## 尚未验证

这套小夹具信任宿主只在授权且成功交付时调用 `read`，只按实际交付顺序记录提交和统一注入。它按单次运行汇总整份读取，无法证明分成员权限、片段持有、真实时钟、收件或模型理解。实跑驱动还须记录计划时点、实际开放、根收件和首次模型可见时间，交付失败单列缺测。这里的发现指标仅衡量答复中可核实的反例识别。首次读取触发的独立发现试验尚未实现。

[离线脚本驱动](../README.md) 已接入 v2 预跑统计。未接入真实 DSH、付费模型或留出集。没有覆盖单步、恢复、开放文本评审、完整防旁路隔离和真实挂载。三个模板簇无法支持独立样本量、功效或模型优劣结论。
