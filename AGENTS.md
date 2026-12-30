# dsh-ATN 项目协作指南

DeepSeek Harness 的 ATN Agent preset 插件，包名 `dsh-atn`，版本 `0.8.0`，许可证 `LicenseRef-MITNC-1.1`。使用 TypeScript ESM、npm 和 Node `^24.22.3 || >=26.13.1`。Clean-Slate v3 与 Mesh v2 均需显式启用，默认保留 ATN、CCE 和 VAF。DSH `0.4.0-rc.2` 与 `0.4.1-alpha.1` 已验证原生插件管理器安装。Better Sidebar `0.37.0` 是可选 peer，5 个标签按会话条件显示。历史 `autonomous-mesh` 仍属实验规格线。

## 验证快照（0.8.0，2026-12-30）

Windows x64，Node `24.24.0`，npm `11.17.0`。详见[发布验证记录](docs/specs/sota-mesh-v2/release-080-verify.md)，含完整命令、安装限制和宿主失败明细。

| 目的 | 命令或范围 | 实测结果 |
|---|---|---|
| 安装、类型与构建 | `npm ci --ignore-scripts --loglevel=error`、`npm run typecheck`、`npm run build` | 全部退出 0，npm 报告 3 项高危漏洞 |
| Sidebar | `npm run verify:sidebar`，上游源码及 npm 发布包 | 0.37.0 两路各 5 个标签，含 `dsh-atn:mesh-v3` |
| 客户端与 Clean-Slate v3 | `npm run test:client`、v3 单元与集成测试 | 234/234、116/116 |
| 兼容与边界 | Sidebar、v2、固定上下文、信息边界、custody、conformance、适配器与 Flash 回归 | 219/219 |
| 安装与 Profile | 安装及启动测试、两个 `--offline` 验证脚本 | 13/13，原生管理器 6/6，alpha 离线 Profile 3/3 |
| Lean 4 | `lake build`、`leanchecker --fresh`、`Audit.lean` | 214 条显式定理（含 12 条私有），审计 1,758 项声明 |
| 打包 | `npm run pack:tarball` | `dsh-atn-0.8.0.tgz` 共 438 个文件，许可证及 NOTICE 字节一致 |
| 宿主探针 | HostBridge 与 T1–T4 独立复跑 | HostBridge 8/8，T1 1/4、T2 21/24、T3 12/13、T4 15/18 |

**Tier B 仍为 `wholeTurnAtomicRollback: false`。** T1–T4 合计 49/59，10 项失败。局部拒绝无法撤回已公开的流、工具副作用或持久记录。不得据此启用生产 Mesh 或宣称全仓 CI 全绿。alpha 宿主与 Sidebar 组合在普通 npm 解析下触发 `ERESOLVE`，离线 Profile 使用既有的固定 peer 回退路径。未运行用户 Profile、T6 真实模型 benchmark 或付费实验。不得通过改写历史报告、实验归档或期望值来制造通过。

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
