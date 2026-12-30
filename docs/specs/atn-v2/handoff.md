Status: approved (2026-12-08)

# 交接说明：ATN v2 / VAF Phase 1

## 1. 当前现场

- 分支 / 工作树：`greenfield-cce-mesh` / `E:/dsh-ATN`（唯一工作树）。
- HEAD：`246fcc4`（`test: settle setup mail before substrate purity assertions`）。
- 工作树仍有大量未提交修改与未跟踪文件；VAF、CCE 和 `docs/specs/` 尚未整体提交。本次文档更新不提交代码。
- T-1..T-8 已完成；T-7 Phase 1 由 task-27 验收接受。
- T-9（客户端控制面与最终验证）和 T-10（真实模型 SWE-bench 基准）仍待执行。
- Phase 2 autonomous Commonwealth 未在本轮扩展；不得把现有或后续自治层行为记为 Phase 1 验收证据。

## 2. T-7 Phase 1 验收证据

- `npm run typecheck`：通过。
- `npm run test:vaf`：485/485 通过。
- `npm run test:client`：36/36 通过。
- `npm run build`：通过。
- build-gated fresh `npm run verify:packaged`：13/13 CCE + 44 VAF + 4 tools 通过。
- `npm test`：1291/1292 通过；唯一失败为既有历史归档差异，见下节。
- `verify:packaged` self-tests：7/7 通过。

已验收的 Phase 1 行为包括 scoped model search、outbox/recovery、mirror retry、authorization boundary 和 Phase 1 public exports。没有付费模型或 T-10 结果声明。

## 3. 已知历史例外

`npm test` 的唯一失败是 `tests/integration/tool-error-audit.test.ts` 的“历史归档审计”：本机 `.artifacts/experiments/full-feedback-live-20261005` 与签入分类不一致。该用例在无本地归档的干净检出会 skip。不得改写历史归档、测试期望或文档来消除此差异；由于 `npm test` 会短路客户端测试，客户端结果以单独 `npm run test:client` 为准。

## 4. 剩余任务与非阻塞跟进

- T-9：客户端控制面与最终验证；独占 `src/client/vaf/**`、`tests/client/vaf/**`、`docs/specs/atn-v2/implementation-report.md`。
- T-10：真实模型 SWE-bench 基准；独占 `bench/vaf/inference.ts`、`scripts/vaf/run-swebench-inference.ts`、`tests/integration/vaf-bench/inference.test.ts`。执行前必须通过协议/内核单测、集成测试、Gold Smoke、价格核验与预算闸门。
- task-46（非阻塞 P2）：将 reentrant close guard 扩展到 exclusive drain window 与 async admission callback 路径。
- task-47（非阻塞 P2）：让 Sidebar disposal 可重试并保留清理 handle。
- task-46/task-47 排在 T-7 文档与 T-9 规划之后，除非被升级为阻塞项。

## 5. 下一会话建议

先调用 `ff66ccff` 恢复现场，再调用 `ff-develop` 按 [tasks.md](tasks.md) 执行 T-9。T-10 涉及付费调用，必须在用户授权、凭据可用且预算门通过后进行。

## 6. 复现命令

```bash
node --import tsx/esm --test "tests/integration/vaf/**/*.test.ts"
npm run typecheck
npm run test:vaf
npm run test:client
npm run build
npm run verify:packaged
npm test
```
