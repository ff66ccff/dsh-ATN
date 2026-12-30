Status: approved (2026-12-07)

# ATN v2 实施任务清单

## 当前阶段

Phase 0–1：T-7 已验收（task-27 ACCEPT）；T-9 共享集成（task-53）已完成，最终验收（task-54）待执行；T-10 待执行。Phase 2 自主 Commonwealth 在 Phase 1 验收后另行细化，不在本轮扩展。

## 任务

- [x] **T-1 / FR-1 / DP-1：协议与 schema**
  - 前置：无
  - 独占：src/vaf/protocol.ts；tests/unit/vaf/protocol.test.ts
  - 验证：node --import tsx/esm --test tests/unit/vaf/protocol.test.ts
- [x] **T-2 / FR-1 / DP-2：Journal 与增量投影**
  - 前置：T-1
  - 独占：src/vaf/journal.ts；src/vaf/projection.ts；tests/unit/vaf/journal.test.ts；tests/unit/vaf/projection.test.ts
  - 验证：node --import tsx/esm --test tests/unit/vaf/journal.test.ts tests/unit/vaf/projection.test.ts
- [x] **T-3 / FR-2 / DP-3：权限与信息流**
  - 前置：T-1, T-2
  - 独占：src/vaf/policy.ts；tests/unit/vaf/policy.test.ts
  - 验证：node --import tsx/esm --test tests/unit/vaf/policy.test.ts
- [x] **T-4 / FR-3 / DP-4：持久证据与上下文**
  - 前置：T-1, T-2, T-3
  - 独占：src/vaf/evidence.ts；src/vaf/artifact-store.ts；src/vaf/context.ts；对应单测
  - 验证：node --import tsx/esm --test tests/unit/vaf/evidence.test.ts tests/unit/vaf/artifact-store.test.ts tests/unit/vaf/context.test.ts
- [x] **T-5 / FR-4 / DP-5：预算与价格账本**
  - 前置：T-1, T-2, T-3
  - 独占：src/vaf/budget.ts；src/vaf/price-book.ts；对应单测
  - 验证：node --import tsx/esm --test tests/unit/vaf/budget.test.ts tests/unit/vaf/price-book.test.ts
- [x] **T-6 / FR-5 / DP-6：市场与 Actor 生命周期**
  - 前置：T-1..T-5
  - 独占：src/vaf/market.ts；src/vaf/actor.ts；对应单测
  - 验证：node --import tsx/esm --test tests/unit/vaf/market.test.ts tests/unit/vaf/actor.test.ts
- [x] **T-7 / FR-6 / DP-7：Commonwealth 与 DSH 适配**
  - 前置：T-1..T-6
  - 独占：src/vaf/runtime.ts；src/vaf/commonwealth.ts；src/vaf/dsh-adapter.ts；src/vaf/plugin.ts；src/vaf/tools.ts；src/vaf/index.ts；tests/integration/vaf/**
  - 验证：node --import tsx/esm --test "tests/integration/vaf/**/*.test.ts"
  - Phase 1 验收（task-27 ACCEPT，2026-12-08）：scoped search、outbox/recovery、mirror retry、authorization boundary 与 Phase 1 public exports 已落地；未扩展 Phase 2 autonomous Commonwealth。
  - 证据：`npm run typecheck` 通过；`npm run test:vaf` 485/485；`npm run test:client` 36/36；`npm run build` 通过；build-gated fresh `npm run verify:packaged` 13/13 CCE + 44 VAF + 4 tools；`npm test` 1291/1292，仅既有历史归档差异；`verify:packaged` self-tests 7/7。
  - 非阻塞 P2 跟进：task-46（exclusive drain / async admission 的 reentrant close guard）、task-47（Sidebar disposal retry）；排在 T-7 文档与 T-9 规划之后，除非升级。
- [x] **T-8 / FR-7 / DP-8：SWE-bench 基准冻结**
  - 前置：无（可并行）
  - 独占：bench/vaf/**；experiments/vaf/**；scripts/vaf/**；tests/integration/vaf-bench/**
  - 验证：node --import tsx/esm --test "tests/integration/vaf-bench/**/*.test.ts"；npm run experiment:vaf:swebench -- --freeze
- [ ] **T-9 / FR-7 / DP-8：客户端控制面与最终验证**
  - 前置：T-7, T-8
  - 独占：src/client/vaf/**；tests/client/vaf/**；docs/specs/atn-v2/implementation-report.md
  - 验证：npm run typecheck；npm run test:vaf；npm run test:client；npm run build；npm run verify:packaged
  - task-53 共享集成（2026-12-09）：VAF locale、header/Modal、optional Sidebar、客户端测试聚合、registry 检查与 VAF service/preset 安装行已接入；`npm run typecheck`、`npm run test:client` 126/126、`npm run build`、`npm run verify:sidebar`（0.34.0-alpha.3，3 tabs）及 preset integration 6/6 通过。T-9 整体验收仍由 task-54 执行。
- [ ] **T-10 / FR-7 / DP-8：真实模型 SWE-bench 基准**
  - 前置：T-7, T-8
  - 独占：bench/vaf/inference.ts；scripts/vaf/run-swebench-inference.ts；tests/integration/vaf-bench/inference.test.ts
  - 验证：假 model/subprocess 测试；小规模付费 pilot；30 任务官方 harness 评测；$30 硬预算

## 共享文件（仅 root 修改）

- package.json、package-lock.json
- tsconfig*.json
- src/index.ts、cordis.patch.yml
- src/client/index.tsx、src/client/styles.ts
- .github/workflows/ci.yml
- docs/specs/atn-v2/spec.md、tasks.md

## 执行规则

1. 每个行为变更先写失败测试并保留红灯证据，再实现修复。
2. 不修改历史文档、实验数据或 .artifacts 归档。
3. 第三方库类型必须封装在窄 Adapter 后。
4. 真实模型调用前必须通过：协议/内核单测、集成测试、Gold 烟测、价格核验、预算闸门。
5. 每阶段结束运行 typecheck、unit、integration、client、build、packaged 验证。
6. 未达到的 1000×/99%/质量目标如实报告，不用局部数字替代。
