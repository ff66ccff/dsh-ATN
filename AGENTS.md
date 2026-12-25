# dsh-ATN 项目协作指南

DeepSeek Harness 的 ATN Agent preset 插件：TypeScript ESM（Node >= 24.9，npm），拓扑层 + 宿主强制保管层。包名 `dsh-atn`，当前 `package.json` 版本为 1.0.0-alpha.1。该版本仍是 legacy WIP 线，CCE/VAF 与旧 ATN 保留用于迁移和对照，autonomous-mesh 另属 draft/实验规格线。

## 常用命令（基于 3918dfe 的隔离工作树本轮复核，2026-12-25）

| 目的 | 命令 | 实测结果 |
|---|---|---|
| 安装依赖 | `npm ci --ignore-scripts --force` | 本轮未复跑 |
| 类型检查 | `npm run typecheck` | ❌ 3 个 Mesh 夹具类型错误，见下 |
| 单元测试 | `npm run test:unit` | ⚠️ 696 项：693 通过、3 失败，失败集中在 `claims-audit.test.ts` 读取声明审计 JSON |
| 全量测试 | `npm test` | ⚠️ 1371 项：1350 通过、20 失败、1 跳过；失败使脚本短路客户端阶段 |
| 客户端 UI 测试 | `npm run test:client` | ✅ 121/121 通过 |
| 生产构建 | `npm run build` | ✅ 通过（生成 `lib/`） |
| 打包发布 tarball | `npm run pack:tarball` | 未复跑 |
| Sidebar 契约 | `npm run verify:sidebar` | 需 `SIDEBAR_PACKAGE_DIR` 提供精确依赖；本轮未复跑 |
| 真实 Profile 烟测 | `npm run smoke:profile` | 需可用 DSH Profile；本轮未复跑 |

当前失败必须按证据区分。`tests/unit/claims-audit.test.ts` 读取 `docs/specs/greenfield-collaborative-os/claims-audit.md`，并用 LF 分隔符匹配 JSON 块；当前签入文件是 CRLF，因此 3 个声明审计测试失败。`npm run typecheck` 的 3 个类型错误位于 `tests/integration/mesh/kernel.ts` 和 `peer-kernel.ts`，涉及 `Agent.wake` 与 `SessionProjectionRegistry.getProjections`。全量测试还包含 Mesh 独立夹具的版本守卫失败，该夹具要求 DSH `0.4.0-alpha.1`，本轮根依赖解析为 `0.2.3-alpha.4`。不得通过改写历史报告、实验归档、行尾或期望值来制造通过。打包、Sidebar、Profile 三项验收命令仍未复跑，`npm ci` 也未重跑。由于脚本是 `node --import tsx/esm --test "tests/**/*.test.ts" && npm run test:client`，全量阶段失败会短路客户端测试，需单独运行 `npm run test:client`。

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
