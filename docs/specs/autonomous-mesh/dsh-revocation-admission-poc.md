Status: draft (2026-12-26)

# 撤权与消息入箱受理

**结论仍为阻塞。** 插件可以在冷恢复时传递撤权信号。若撤权发生在宿主为入箱事件准备监听器时，发布包仍会入箱并返回消息 ID。上游原型在写入日志前再次检查信号，挡住了这次写入。冷恢复仍会发布生命周期事件并留下恢复标记，无法保证拒绝时零副作用。

## 两组对照

插件使用锁定的 DSH `0.4.0-alpha.1`、脚本模型和临时 JSONL。仅[测试适配器](../../../tests/integration/mesh/peer-kernel.ts)显式开启 `bindGrant` 时，解析名字和发送消息才会传入 `AbortSignal.any([调用信号, 授权信号])`。未改插件运行时代码、模型工具面或原有 T2 断言。

| [适配器用例](../../../tests/integration/mesh/revocation-adapter.test.ts) | 现场观察 |
|---|---|
| A 第二次启动时撤权 | 同一 Session、不同激活。B 发送取消，无入箱和受理回执，A 的模型请求仍只有首次 1 次 |
| B → A 入箱通知时撤权 | 入箱 1 次，发送方保留对应消息 ID，A 后续打开失败 |
| 宿主准备 B → A 入箱事件的监听器时撤权 | **红灯**。期望入箱和回执均为 0，实测各 1。回执按工具结果中匹配的消息 ID 计数 |

上游使用独立源码夹具。调用 `sendMessage(sender, targetId, content, { signal, grant })` 时，`grant` 是本次授权的失效信号，由可信调用方持有。未传时沿用普通路径。传入后，管理器在等待目标锁和恢复期间使用合并信号，根、运行中的子级和冷恢复目标经 `steerIfActive`、`appendIfActive` 提交。缺少任一能力即拒绝。旧信号失效后，重新授权只作用于新发送。

最终检查在 `packages/core/session-store/src/index.ts:417–418`，同步分发校验完成后、日志插入前。入箱通知发生在提交后。通知分发准备抛错时记录警告并保留已受理 ID。此处 ID 仅证明现场受理。两个夹具分别测试发布包和上游源码，没有把补丁安装到发布包。

## 持久状态与剩余红灯

- 冷目标已有待办时，原有清理路径可对旧消息追加 `outcome: canceled`。带授权的原型要求冷目标投影可读且两条队列都为空，否则在激活前以 `CONTINUATION_UNAVAILABLE` 拒绝。两条队列分别预置一条消息，拒绝前后读出的头、继承计数和事件均相同。
- 三个冷恢复用例分别在第二次启动时通过适配器合并信号撤权、通过独立授权信号撤权，以及在写入校验时撤权。发送均以 `AbortError` 结束。新入箱、目标新增模型请求和新增入箱事件均为 0，已存事件前缀相同，重新观察的两条队列为空，激活的 start/end 配对，运行槽位只剩发送方。
- **三项均失败在日志增量应为空的断言**。每项仍增加一条 `session/end-seed`。恢复构造时已写标记（`session-store/src/index.ts:279–280`），`subagent/src/manager.ts:1127` 已发布启动，之后才检查入箱。没有删除标记、回写历史或放宽断言。比较范围为读回的事件，未证明存储文件逐字节相同。

## 提交和复现

上游基线 `e018ed8b99eca2bef24dcd5299146e4e9ab002c4`。测试先行的本地提交为 `bf9592f3a7`、`8534cbc7d9`、`3992e49cde` 和 `11b96fc3ca`，实现为 `b369dba52175d293402858ac193d818b6b7fc65b`。接手时已有五个未提交的核心文件改动，补齐管理器前原 9 项均失败。追加的两项独立信号测试均先失败。接通写入后新增的旧队列和通知异常测试也先复现了 3 项失败。

插件 `4d357a6` 保存最初红灯补丁，`45cecfb` 的适配器测试先得 1/2，`27655cc` 传递信号后为 2/2，`97ef299` 加入写入时点对照后为 2/3。[完整补丁](../../../upstream-patches/dsh-revocation-admission.patch)包含上游测试及实现，直接应用于基线。临时 Git 索引应用后得到与实现提交相同的树 `2b5157bc3060aa796ee0ab58853e880c47b2646e`。Windows 检出须保持该补丁为 LF。

| 本地验证 | 结果 |
|---|---|
| 插件原 T2 两文件 | 10/13。整轮拒绝仍请求 2 次，冷恢复仍入箱，撤权后含旧正文的请求仍有 2 次 |
| 新适配器对照 | 2/3。写入校验时撤权仍失败 |
| 上游 sibling-messages | 28/31。新增撤权组 11/14，原有 17/17 |
| 上游定向 11 文件，含上行 | 446 项，442 通过、3 失败、1 跳过。跳过来自 `resume.spec.ts:1103` 既有 Windows 条件 |
| 插件固定上下文与信息边界 | 29/29 |
| 类型及构建检查 | 插件 typecheck、build 通过。上游 typecheck 5/5、build:check 2/2 通过，未构建上游完整产物 |

Windows 本次使用 Node `24.19.0`、npm `11.17.0`、pnpm `11.28.5`。上游要求 Node `^24.22.3 || >=26.13.1`，本机有引擎警告。插件根目录普通离线安装因 `dsh-opencode-go` 与 `schemastery` 的 peer 约束冲突失败。`--legacy-peer-deps` 缺少两个模块，改用 npm 的 `--force` 离线安装锁内 peer 依赖后类型检查通过。未修改锁文件。独立 Mesh 夹具按原锁正常离线安装。

在插件证据分支运行下列命令。原 T2 和新适配器测试分别退出 1。

```powershell
npm ci --offline --ignore-scripts --no-audit --no-fund --prefix tests/integration/mesh
node --experimental-transform-types --test --test-reporter=spec tests/integration/mesh/peers.test.ts tests/integration/mesh/recovery.test.ts
node --experimental-transform-types --test --test-reporter=spec tests/integration/mesh/revocation-adapter.test.ts
npm ci --offline --ignore-scripts --no-audit --no-fund --force
npm run typecheck
npm run build
node --import tsx/esm --test --test-reporter=spec tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts
git diff --check 4d357a6 HEAD
```

在已应用完整补丁且已有依赖的上游独立工作树运行。定向测试退出 1。

```powershell
pnpm exec vitest run --maxWorkers=3 `
  packages/subagent/subagent/tests/sibling-messages.spec.ts `
  packages/subagent/subagent/tests/continuation.spec.ts `
  packages/subagent/subagent/tests/continuation-messages.spec.ts `
  packages/subagent/subagent/tests/continuation-messages-adapter.spec.ts `
  packages/core/agent-loop/tests/inbox.spec.ts `
  packages/core/agent-loop/tests/inbox-projection.spec.ts `
  packages/core/agent-loop/tests/inbox-settlement.spec.ts `
  packages/core/agent-loop/tests/input-lifecycle.spec.ts `
  packages/core/agent-loop/tests/resume.spec.ts `
  packages/core/session-store/tests/append.spec.ts `
  packages/core/session-store/tests/session.spec.ts
pnpm run typecheck
pnpm run build:check
git diff --check e018ed8b99
```

## 仍需宿主提供的保证

按 [T2 审查](t2-review.md)、[T3 报告](t3-report.md) 和 [宿主要求](dsh-host-requirements.md)，生产启用仍受以下条件阻塞。

1. H01–H04 需要在同一提交点核对工作区、根、run、双方身份和授权代次，把冷恢复标记、激活发布、旧输入认领和新入箱一起提交或一起放弃。可见 start 回调只能证明启动后的撤权。还需在发布前设独立测试点，并覆盖中断认领恢复。
2. H05–H07 需要对历史重建、模型派发、唤醒、停止与预算独立复核。已提交消息保留，不由此获得后续读取或唤醒许可。
3. H10–H11 需要跨恢复的操作身份和持久受理证明。未验证进程崩溃、重启去重、真实 Profile 或模型服务，不能据此开放生产 Mesh。
