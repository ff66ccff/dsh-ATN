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
