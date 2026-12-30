Status: approved (2026-12-06)

# 交接说明：CCE 1.0.0-alpha.1

## 1. 现在处于什么状态

CCE 垂直切片可安装、可运行、可验证；三项对外声明仍未验证（成本、质量、Better Sidebar 激活），详见 [声明审计](claims-audit.md)。

## 2. 一条命令复现全部已验证结论

```bash
npm ci --ignore-scripts --force
npm run typecheck
npm run test:unit          # 463 项
npm run test:client        # 36 项
npm test                   # 807 项，1 项为已记录的历史归档差异
npm run build && npm run pack:tarball
npm run verify:packaged    # 干净项目安装 tarball，13/13 契约
SIDEBAR_PACKAGE_DIR=<发布包目录> npm run verify:sidebar
DSH_CLI=<dsh 0.2.3 启动器> npm run smoke:profile
```

性能证据：`perf.md` §5–§7；基准脚本 `bench/cce-control-plane.ts`（`--only` 可只跑单项）。

## 2.1 零成本真实模型验证（已完成）

用 OpenCode Go 通道的零价格模型 `subq-savant-1.4-free` 跑通了完整 CCE 工具链（不需要付费模型）：

```bash
# 密钥来自 DSH 凭据库的 OPENCODE_API_KEY（不要写进文件或仓库）
$env:OPENCODE_API_KEY = '<your key>'
npm run experiment:live-free-cce -- --seed 17 --shards 1
```

结果（seed 17 与 29 各一次）：8 次工具调用（create_mission → claim → 4×read_document → publish → submit）、0 次工具错误、Mission `verifying`、Contract `submitted`、发布答案与 oracle 逐字节一致、宿主判定 score 1.0。

产物：`.artifacts/experiments/live-free-cce-subq-savant-1.4-free-seed17-shards1.json` 与 `-seed29-shards1.json`。

**边界**：零价格模型证明管线、提示与工具协作可用；它不能替代付费模型的成本口径。

### 2.2 single vs cce 配对（7 个 seed，已完成）

```bash
npm run experiment:live-paired-free -- --seeds 17,29,41
npm run experiment:live-paired-free -- --seeds 53,67,79,97
```

| 指标 | 结果 |
|---|---|
| single 通过 | 7 / 7 |
| cce 通过 | 6 / 7 |
| 仅 single 通过 | 1（seed 29） |
| 仅 cce 通过 | 0 |
| 精确符号检验 | p = 1.0 |

seed 29 的 cce 失败原因：模型读了 4 份文档后**停手，没有调用 publish/submit**；0 次工具错误、无框架拒绝，属于模型指令跟随问题。

结论：该模型与 fixture 下**未见质量差异**；7 个配对不足以宣称非劣性，也不能外推到付费模型。

## 3. 拿到凭据后要做什么

1. 在具备 `DEEPSEEK_API_KEY`（或 `OPENCODE_API_KEY`）且允许付费的环境执行等预算批次。
2. 质量门：`single` / `native-team` / `cce` 三臂同 fixture、同模型、同预算；用 `evaluateEqualBudgetTask` 判定；质量不劣于 `single` 才看成本。
3. 用 V4 序贯设计（`experiments/sequential-plan.ts`）在预设查看点提前停止，期望约 44 配对而非 64。
4. 未知 usage 保持 `unknown`，成本只报上下界。
5. 结果写入新的 `.artifacts/` 目录，**不改写**历史实验。

CCE 臂的接入点：`tests/integration/cce/equal-budget-arm.test.ts`（把脚本化 adapter 换成 `liveProviderMount`）。

## 4. 已知缺口与边界

| 缺口 | 具体条件 |
|---|---|
| 99% 成本 | 无 API 凭据与付费授权，零真实模型运行 |
| 质量不劣 | 同上 |
| Better Sidebar 激活 | `dsh-better-sidebar@0.34.0-alpha.3` 依赖已被 DSH 0.2.3 移除的 `dsh-session/surface`；npm 无更新版本 |
| 控制面 1000× | 只读观察路径成立（1,247× @16,384 Contract），写路径实测上限 <2× |

## 5. 不要做的事

- 不要把脚本化预跑当作成本或质量证据。
- 不要改写 `.artifacts/` 或历史文档来让测试通过。
- 不要在没有新证据的情况下把审计里的“未验证”改成“已验证”——`tests/unit/claims-audit.test.ts` 会失败。
- 不要删除 `tests/integration/tool-error-audit.test.ts` 的已知失败；它是历史归档差异的显式记录。
