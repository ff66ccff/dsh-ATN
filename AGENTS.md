# dsh-ATN 项目协作指南

DeepSeek Harness 的 ATN Agent preset 插件：TypeScript ESM（Node >= 24.9，npm），拓扑层 + 宿主强制保管层。包名 `dsh-atn`，当前 `package.json` 版本为 1.0.0-alpha.1。该版本仍是 legacy WIP 线，CCE/VAF 与旧 ATN 保留用于迁移和对照，autonomous-mesh 另属 draft/实验规格线。

## 验证快照（主线文档快照 `8183b3b`，2026-12-26；custody 基线 `5c87371`，2026-12-26）

| 目的 | 命令 | 实测结果 |
|---|---|---|
| Custody guard 定向测试 | 主线快照定向 custody tests | ✅ 22/22 通过 |
| 旧固定/信息边界 | `fixed-context` + `information-boundary` | ✅ 29/29 通过 |
| 类型检查 | `npm run typecheck` | ✅ 通过 |
| 生产构建 | `npm run build` | ✅ 通过 |
| T4 完整切片 | 主线已集成的 Team/任务交接切片 | ⚠️ 15/18 通过，仍有 3 个宿主红灯 |
| autonomous-mesh 真实模型 benchmark | T6 验收 | 未运行 |
| 安装依赖 | `npm ci --ignore-scripts` | 本快照未复跑 |
| 打包发布 tarball | `npm run pack:tarball` | 未复跑 |
| Sidebar 契约 | `npm run verify:sidebar` | 需 `SIDEBAR_PACKAGE_DIR` 提供精确依赖；本轮未复跑 |
| 真实 Profile 烟测 | `npm run smoke:profile` | 需可用 DSH Profile；本轮未复跑 |

该快照替代基于 `3918dfe` 的旧 typecheck 失败快照。T4 已集成，但完整切片仍保留 3 个宿主红灯，不能据此启用生产 Mesh。未合入该主线快照的其他新分支、benchmark 或 Profile 结果不在本次通过结论内。不得通过改写历史报告、实验归档或期望值来制造通过。

## 目录与规格索引

- `src/`：插件源码。`index.ts`/`runtime.ts` 是入口与网络运行时；`topology.ts` 拓扑；`information-boundary.ts`/`refusal.ts` 宿主保管与拒绝码；`substrate*.ts` 知识底座；`observer*.ts` 只读观察；`client/` Web GUI。
- `tests/`：`unit/`、`integration/`、`client/`（jsdom）、`fixtures/`、`smoke/`。
- `conformance/`：随 npm 包交付的宿主 custody 一致性套件（独立于仓库内部实现）。
- `scripts/`：构建、截图、审计与实验汇总脚本；`experiments/`：实验驱动与结果。
- `docs/specs/<feature>/`：**新**需求设计/技术规格（首行标 `Status: draft|approved (YYYY-MM-DD)`）。
- `docs/architecture/`：架构入口与源码地图。
- `docs/`：总索引见 `docs/README.md`；历史 brief/报告保留原条件，不代表现行行为。
- `examples/`、`prototype/`、`papers/`：示例、原型与论文素材；`upstream/`：本地上游源码检出（被忽略，不提交）。

## 项目硬约束（改代码前先读）

1. **红灯先行**：任何行为变更或边界修复，先提交失败的测试留档，再实施修复；不得把未测试内容写成已通过。
2. **固定工具上下文字节**：8 工具模式固定上下文为 7,956 字节（schema 6,119 + 规则 1,837），关闭 substrate 为 5,910 字节。改动模型工具面必须同步更新对应闸门测试。
3. **Legacy ATN 的 14 条出站通道**：legacy ATN custody 契约要求所有出站数据受宿主审查；未持有凭证的声称必须以 `evidence-not-owned` 原子拒绝，且无持久化副作用、不扣步数。autonomous-mesh 的整轮原子拒绝仍受当前宿主能力阻塞。
4. **不篡改历史**：`docs/` 下的历史报告、实验数据与 `.artifacts/` 归档不改写来迁就测试或结论。
5. **只声明已验证的事实**：README/报告中的能力声明必须有测试或证据支撑；阴性结果如实保留。

## 编码约定

1. 不确定需求或存在歧义时先提问，不靠猜写代码。
2. 只写满足当前需求的最简实现，不做提前抽象。
3. 只改动与当前任务直接相关的代码行，顺手清理自己引入的无用引用。
4. 动手前先确定可运行的测试或验收命令。

## 常用工作流技能

- `ff66ccff`：工作流导航、恢复进度（resume）、写交接单（handoff）、阶段复盘（retro）
- `ff-design` / `ff-specwrite`：想法收敛出 `design.md`、开源选型与模块解耦出 `spec.md`
- `ff-develop` / `ff-debug`：按 TDD 实现、系统化复现与根因排障
- `ff-review` / `ff-update`：合并前审查与等价简化、收尾清理与提交交付
- `ff-perf` / `ff-visualize` / `ff-initial`：性能基准与调优、架构可视化、项目初始化与 `AGENTS.md` 维护
