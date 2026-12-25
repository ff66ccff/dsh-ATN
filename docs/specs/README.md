# 规格入口（docs/specs）

本目录用于存放**新**需求的设计与技术规格。历史文档仍保留在 `docs/` 平铺目录中，不搬动、不改写。

## 约定

- 每个功能一个子目录：`docs/specs/<feature>/`
  - `design.md`：需求收敛与交互方案（可用 `ff-design` 产出）
  - `spec.md`：技术规格、FR/DP 模块拆分与验收标准（可用 `ff-specwrite` 产出）
  - `tasks.md`：任务清单与进度（可选）
- 每份文档首行标注状态，例如：
  ```
  Status: draft
  Status: approved (2026-12-06)
  ```
- 规格获批后再进入实现；实现与验证记录写回同一子目录或对应的 `docs/*_IMPLEMENTATION_REPORT.md`。

## 新规格

- [ATN v2 / Agent Commonwealth 设计草案](atn-v2/design.md)：受控自组织的多智能体协作网络，以不可变 VAF 内核为安全底座。
  - [研究地图](atn-v2/research.md)：1995–2026 关键机制、工程落点、证据等级与可测预测。
  - [技术规格](atn-v2/spec.md)：Phase 0–1 模块边界、接口、基准冻结与验证命令。
  - [Phase 0 报告](atn-v2/phase0-report.md)：Verified-30 冻结项、Gold Smoke 证据与环境修复。
- [Greenfield Collaborative OS 设计草案](greenfield-collaborative-os/design.md)：CCE Mesh 重构方向、性能/成本口径与首期边界。
  - [研究地图](greenfield-collaborative-os/research.md)：1996–2026 相关论文与机制适用性矩阵。
  - [威胁模型](greenfield-collaborative-os/threat-model.md)：主体、能力、信息流、broker、撤销与未知状态契约。
  - [技术规格](greenfield-collaborative-os/spec.md)：Phase 0–1 模块边界、接口与验证命令。
  - [性能基线](greenfield-collaborative-os/perf.md)：0.7.0 控制面 P50/P95/P99 原始结果与限制。
  - [任务清单](greenfield-collaborative-os/tasks.md)：T-1..T-17 依赖顺序与独占文件。
  - [Phase 1 实施报告](greenfield-collaborative-os/implementation-report.md)：交付、验证证据、性能基线与已知限制。
  - [最终审查记录](greenfield-collaborative-os/review.md)：双视角 P0/P1 闭环与复核结论。
  - [真实 DSH Profile 证据](greenfield-collaborative-os/profile-evidence.md)：真实安装、合成、启动与 Better Sidebar 兼容性缺口。
  - [CCE 等预算臂](greenfield-collaborative-os/equal-budget-arm.md)：脚本化预跑指标、可证明边界与接入真实模型的改动清单。
  - [声明审计](greenfield-collaborative-os/claims-audit.md)：21 条对外声明的状态、证据路径与未验证理由（机器校验）。
  - [交接说明](greenfield-collaborative-os/handoff.md)：当前状态、复现命令、拿到凭据后的执行清单与已知缺口。

## 已有规格类文档（仍在 `docs/`）

- [最小插件包规格](../MINIMAL_BUNDLE_SPEC.md)
- [V2 合并实施计划](../MASTER_EXECUTION_PLAN_V2.md)
- 各轮 brief（如 `../SUBSTRATE_COORDINATION_INTEGRATION_BRIEF.md`、`../PROBE_LIVENESS_AUDIT_V2_BRIEF.md`）是实施前输入，不是现行产品说明。

> 总索引见 [docs/README.md](../README.md)。现行行为以根 [README.md](../../README.md)、阶段实施报告与 [声明审计](../DECLARATION_AUDIT.md) 为准。
