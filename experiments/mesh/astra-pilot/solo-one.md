# Astra 单人实跑

在合并 transport 和 runner 的同一检出根目录执行。先离线冻结并独立保存计划路径与摘要。每批单独创建，登记格按三波展开后的顺序进入全局 8 槽位池，预演无请求并报告 `concurrency=8`。

```powershell
$base = Join-Path $env:TEMP ('astra-solo-' + [guid]::NewGuid())
$plan = "$base-plan"
$pin = node --import tsx/esm experiments/mesh/astra-pilot/cli.ts --dry-run --pricing-mode unlimited-unpriced --out $plan | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$pin.sha256) { throw 'Pilot freeze failed' }
node --import tsx/esm experiments/mesh/astra-pilot/run.ts --dry-run --pilot $plan --sha256 $pin.sha256 --arm solo-one --waiver unpriced-unlimited
if ($LASTEXITCODE) { throw 'Dry run failed' }
```

以下命令会调用 Codex。仅由获授权的运行方在同一 PowerShell 会话执行。

```powershell
node --import tsx/esm experiments/mesh/astra-pilot/run.ts --live --pilot $plan --sha256 $pin.sha256 --arm solo-one --waiver unpriced-unlimited --out "$base-results"
```

也可把两条 run.ts 命令中的 `--pilot $plan --sha256 $pin.sha256` 同时换为 `--bank $bank --sha256 $bankSha256`。使用独立登记的 taskbank 摘要，每族至少两题，固定取第 1 道串行、第 1 道并行和前两道反例。

- `unlimited-unpriced` 冻结定价模式，`unpriced-unlimited` 另行豁免 token 上限。两者均须显式选定。费用保留 null，报告实测 token、缺测次数和超过原 4096 阈值的次数。每格最多 8 次、600 秒、256 KiB 读取，每次最多 120 秒。无自动重试。
- 运行前在登记目录旁独占创建 `.live.started`，阻止同路径重复执行。异常中断不自动重放，跨主机或目录副本需要外部协调。结果目录独占创建，包含 `binding.json`、`traces.jsonl`、`rows.json`、`report.json`。每条轨迹摘要取不含换行的 JSON 原文。调用标识为本地幂等键摘要，不能证明服务端实际受理。
- 按 `checkResults(plan, rowsFile, 'unpriced-unlimited')` 复核。原离线 CLI 默认仍按 4096 检查。未跑的 solo-batch 保留 12 条 missing/not-run。没有 N/P/M、T6 或成本结论。
