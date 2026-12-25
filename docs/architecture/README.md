# 架构入口（docs/architecture）

本目录是架构文档入口。已有架构与设计文档仍保留在 `docs/` 平铺目录中，不搬动。

## 分层概览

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
