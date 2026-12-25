# 架构入口（docs/architecture）

本目录是架构文档入口。已有架构与设计文档仍保留在 `docs/` 平铺目录中，不搬动。

## 现行工作线

仓库的 legacy `1.0.0-alpha.1` WIP 线包含 CCE/VAF、旧 ATN preset 和迁移对照实现。`autonomous-mesh` 是独立的 clean-sheet 研究与规格线。它不替换 CCE/VAF，不把旧 ATN 的局部验证移植成新 Mesh 的通过结论，也不修改历史报告或实验数据。

当前 autonomous-mesh 仍处于 draft/实验阶段，生产入口关闭。T1 已证明插件无法在当前公开宿主钩子下独立完成整轮原子拒绝。T2 的插件侧策略用例通过，但完整切片仍有 3 个宿主侧红灯。T4 已集成，但完整套件仍保留 3 个宿主红灯，审查保留 P0 阻塞。真实 Mesh benchmark 尚未运行。

| 入口 | 用途 | 状态 |
|---|---|---|
| [研究](../specs/autonomous-mesh/research.md) · [设计](../specs/autonomous-mesh/design.md) · [规格](../specs/autonomous-mesh/spec.md) | 记录问题、取舍和拟议边界 | draft |
| [任务](../specs/autonomous-mesh/tasks.md) · [审查](../specs/autonomous-mesh/review.md) · [理论](../specs/autonomous-mesh/theory.md) | 记录验收顺序、P0 风险和形式化范围 | draft，保留阻塞 |
| [T1](../specs/autonomous-mesh/t1-admission.md) · [T2](../specs/autonomous-mesh/t2-report.md) | 记录首个纵切的红灯与有限 green 结果 | 未达到生产启用条件 |
| T4 主线集成 | Team/任务交接切片已集成，仍保留 3 个宿主红灯 | 未达到生产启用条件 |

Sidebar 的公开 API、契约和 registry 检查与宿主实际激活分开计证。当前 DSH `0.2.3-alpha.4` 与 Sidebar `0.34.0-alpha.3` 组合因缺少 `@deepseek-ai/dsh-session/surface` 导出而无法激活，顶栏回退仍可用。autonomous-mesh 的 Sidebar 入口尚未完成真实 Profile 验收。以上主线验证快照为 `8183b3b` / `5c87371`（2026-12-26），未合入主线的其他分支结果不在架构通过结论内。

## Legacy ATN / CCE 分层概览（1.0 alpha WIP）

dsh-ATN 是 DeepSeek Harness 的 Cordis 插件，核心分为两层：

| 层 | 职责 | 关键源码 |
|---|---|---|
| 拓扑层（Topology） | 节点发现、自适应换边、对数级出度上限、遥测捎带 | `src/topology.ts`、`src/substrate-ranking.ts` |
| 保管层（Custody） | 14 条出站通道审查、权属核验、原子拒绝 | `src/information-boundary.ts`、`src/refusal.ts` |

## 源码地图（`src/`）

- `index.ts` / `runtime.ts` / `config.ts` / `schema.ts`：Cordis 插件入口、网络运行时、配置校验与持久化 schema。
- `topology.ts` / `substrate-ranking.ts` / `substrate-options.ts`：自适应拓扑、出度计算与检索排序。
- `information-boundary.ts` / `refusal.ts` / `refusal-counters.ts`：出站保管策略、公开拒绝码与有界计数。
- `substrate.ts` / `knowledge.ts` / `substrate-read-policy.ts`：只追加知识底座、检索与读侧策略。
- `observer.ts` / `observer-access.ts` / `observer-schema.ts` / `observer-types.ts`：只读观察面、读取授权与舰队快照。
- `tasks.ts` / `mailbox.ts` / `messages.ts` / `lifecycle.ts` / `handles.ts` / `governance.ts` / `proposals.ts`：任务、邮箱、生命周期与治理。
- `peer-disclosure.ts`：协作者信息披露（`full` / `coarse` / `minimal`）。
- `verified-feedback.ts` / `requester-feedback.ts` / `local-feedback.ts` / `topology-feedback.ts`：验收与反馈投影。
- `tools.ts`：模型工具面（8 个核心工具）。
- `client/`：Web GUI 客户端（拓扑/网络视图、better-sidebar Tab、i18n）。

## 延伸阅读

- [自适应拓扑机制](../ADAPTIVE_TOPOLOGY.md)
- [威胁模型与读取边界](../THREAT_MODEL.md)
- [观察读取授权](../OBSERVER_READ_AUTHORIZATION.md)
- [14 条出站通道审计](../information-boundary/OUTBOUND_CHANNEL_AUDIT.md)
- [Substrate 协调层实施报告](../SUBSTRATE_COORDINATION_INTEGRATION_IMPLEMENTATION_REPORT.md)
- [宿主一致性套件](../../conformance/README.md)

> 总索引见 [docs/README.md](../README.md)；规格入口见 [docs/specs/README.md](../specs/README.md)。
