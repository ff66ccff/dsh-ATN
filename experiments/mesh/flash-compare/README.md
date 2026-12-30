# DeepSeek Flash 探索性对照冻结协议

此目录冻结 dsh-opencode-go/deepseek-v4.1-flash 的离线对照配置。它复用 experiments/mesh/corpus 的私有题库和原判分器，使用同一题目登记、重复号和外生更新时间点。

当前配置包含四道题，题族顺序为串行、并行、反例更新、反例更新。重复号固定为 17、31、47。每个题目和重复号都生成三个同题绑定单元。

| 臂 | 状态 | 作用 |
|---|---|---|
| solo-one | enabled | 单根、read-submit-json-v1，没有工具或协作者 |
| M/C3 | benchmark-only | 仅保留现有 C3 命令面绑定，用于离线 benchmark 计划，不派发模型请求 |
| N | reserved | 为真实 DSH Native Team 预留同题、同重复绑定，不在本离线批次执行 |

每格固定最多 8 次请求、0 次自动重试、单请求 120 秒、单格 600 秒、输入和输出各 4096 token、原文读出 256 KiB、动作 16 KiB。反例更新固定在 60,000 ms，允许根收件最多晚 1,000 ms。

## 冻结前提

`--catalog` 接收 `experiments/provider.ts` 中 `checkEqualBudgetModelCatalog` 生成的只读目录记录。记录须为 available、readOnly 且模型调用数为零，包含唯一的 `deepseek-v4.1-flash` 记录和四项费率。只登记固定路由、上下文窗口、时间、费率和摘要，不复制显示名、说明或其他模型。离线校验无法证明记录的来源和实时性。

当前目录记录没有独立的每请求固定费字段。因此冻结结果只保留 token 费率上界，costClaimsAllowed 固定为 false。这允许后续运行报告实际账单，同时禁止把目录参考价伪装成完整费用或成本结论。

## 离线命令

先在模型不可访问的目录生成并核验 taskbank。bankSha256 和目录文件都来自独立登记，不从待验目录临时推导。

~~~powershell
$recipe = 'experiments/mesh/flash-compare/protocol.example.json'
$cli = 'experiments/mesh/flash-compare/cli.ts'
$catalog = 'catalog-live-readonly.json'
$out = Join-Path $env:TEMP ('flash-compare-' + [guid]::NewGuid())

node --import tsx/esm $cli --schema
node --import tsx/esm $cli --freeze --recipe $recipe --bank $bank --bank-sha256 $bankSha256 --catalog $catalog --out $out
$pin = (Get-Content (Join-Path $out 'manifest.sha256') -Raw).Trim()
node --import tsx/esm $cli --verify $out --sha256 $pin --catalog $catalog
~~~

以上命令只读写本地文件，不创建模型请求。失败退出 2，错误输出不回显输入。示例用于同次冻结后复核。正式复核须使用从外部独立登记取得的 `$pin`。它绑定 manifest.json 的精确字节。内部 registrationSha256 仅核对题库、目录和四行题目登记的一致性。

冻结目录只包含公开协议登记。它不复制 taskbank 的 private/fixtures.json、seed.txt 或 oracle。评测端必须让模型只看到当前题的 brief、宿主成功交付的正文和统一更新目录。真实 N 接线时使用同一个 questionId、questionSha256、family、clusterId 和 seed 单元，不能重新抽题。

## 离线运行一个 solo-one 格

[`runFlashSoloOne`](solo-one.ts) 默认只执行首动作，不判分。显式传入 `mode: 'cell'` 才运行整格。两种模式都校验 manifest 摘要、目录、题库、单元和实际路由。调用方注入带 Desktop 路由信息的客户端。每轮都要求同一路由、空工具和零重试，Desktop 烟测每轮新建一次性绑定。

每轮请求只携带固定指令和当前的 `task`、`index`、`reads`、`last`、`results`。读取未开放地址返回 `denied` 和 `[null]`。读取成功才解锁 `next`，重读按正文 JSON 的 UTF-8 字节再次计量，正文在上下文中只保留一份。反例的早交答案保存在宿主，根等待更新期间不发请求。更新可在请求执行中进入收件箱，已经发出的请求不能使用新地址。计时结果分别记录计划时刻、根收件时刻和首次携带更新的请求时刻。

- `status` 为 `success` 或 `failure` 时，判分来自宿主 `trial.finish()`。每次提交只使用当时已获得的证据，最后一次提交决定分数。宿主不向模型反馈判分。
- 根收件晚于 61,000 ms 或注入失败记为 `missing`。请求排队计入超时，达到截止时间记为 `timeout`。取消、超预算和非法动作分别记为 `cancelled`、`over-budget` 和 `invalid-action`。这些停止状态优先于判分。
- 发送失败或运行中路由、报价失配记为 `provider-failed`。成功回复缺少有效用量记为 `unknown-usage`。Desktop 客户端把重复用量事件作为失败流处理。任一请求无法计量时整格 `usage` 为 `null`。输入上限依赖客户端报价和返回用量核对，未独立验证供应商分词。费用保持未知。

在仓库根目录运行以下命令。烟测使用已安装的 Desktop 和临时空 Profile，内存适配器根据三份串行材料生成答案。反例时序由单元测试的假时钟验证。

~~~powershell
node --import tsx/esm --test tests/unit/mesh/flash-solo-one.test.ts tests/unit/mesh/flash-solo-cell.test.ts
node --import tsx/esm tests/smoke/desktop-flash-offline.mjs --solo-cell
~~~

## 校验范围和限制

- 校验重复 JSON 键、目录状态、目标路由、目录摘要、题目登记、题族顺序、重复号、C3 绑定、N 预留绑定、反例更新时间点和所有 cell 的同题关系。
- 公开 manifest 保留排程号 orderSeed 和三次公开重复号 seed。题库生成种子、题面、原文、隐藏答案、判分器和评测结果留在宿主。
- M/C3 仅是 benchmark-only 计划记录。它不证明真实模型行为，也不等同于 DSH Native Team。
- N 只是未来真实 DSH 接入的预留位。当前批次不执行 N，不能据此报告 Native Team 结果。
- 当前 4 道题来自 3 个模板簇，只适合探索性配对检查。不能支持功效、非劣、成本优势或生产启用结论。

定向验证命令如下。

~~~powershell
node --import tsx/esm --test tests/unit/mesh/flash-compare.test.ts tests/unit/mesh/corpus.test.ts
npm run typecheck
npm run build
~~~
