Status: draft (2026-12-26)

# H07 全树停止的离线验证

**同一组 18 项合成测试，原宿主加测试适配器通过 10 项，应用[上游补丁](../../../upstream-patches/dsh-stop-barrier.patch)后通过 18 项。** 原版插件的 [T3 停止用例](../../../tests/integration/mesh/stop.test.ts)仍失败。结果限于隔离宿主的 POC，保留[原报告](t3-report.md)和[宿主要求](dsh-host-requirements.md)的验收边界，生产 Mesh 继续关闭。

## 插件先做什么，哪里必须由宿主检查

适配器在启动 Agent 前安装，用独立 SQLite 库保存成员归属与停止记录。每个根 Session ID 对应一次运行。停止先撤销本次安装授予的准入，再尝试写入停止记录，调用原生 `drainDescendants`、取消根及已登记工具，等待根空闲、后代排空和工具主体退出。同一活根重复停止共享一个 Promise。写入失败也要排空，最后拒绝并报告 `Stop durability unknown`。

在基线源码中只加入最终的 `packages/subagent/subagent/tests/stop-barrier-adapter.ts` 和 `stop-barrier.spec.ts`，复用本地依赖运行 Vitest，得到 10 通过、8 失败。失败包括迟到唤醒进入运行态、已准备的流进入模型适配器、直接工具替换信号、同一驱动又开一轮、恢复监听器提前派生的两种路径，以及直接工具仍在运行时两个提前完成的回执。

补丁将业务决定留在适配器，宿主按需读取 `sessionWorkGuard`。AgentLoop 在唤醒与开轮前检查，SubagentManager 复用原准入检查，LLM 与工具在中间件后、实际派发前检查。工具流水线在获准时通过可选的 `trackTool` 登记，合并取消信号，在主体退出时释放。仅用 `root.whenIdle()` 无法覆盖空闲根上的直接调用。尚未进入工具主体的中间件无需占用登记，迟到委托仍须通过最终检查。

## 两种停止结果

| 情况 | 当前宿主 | 新宿主重新打开磁盘数据 |
|---|---|---|
| 写入成功 | 停止后禁止新派发，排空后回执成功 | 新连接读到停止行。恢复排空前的 JSONL 副本，旧根、子孙、冷提示与派生均无新增工作 |
| 写入失败 | 立即撤销本地准入，排空后拒绝回执 | 成员行存在，停止表为空。旧输入保留，唤醒不启动工作，工具返回 `ABORTED_BEFORE_DISPATCH`，派生返回 `DRAINING` |

**失败的写入没有持久化。** 空停止表无法区分从未停过的根和写入失败的根。测试适配器只放行本次安装首次登记的新根，所有旧运行在重启后均被隔离，包括正常结束且没有请求停止的旧根。新根仍可工作。此策略牺牲旧运行的自动续跑，不能从隔离结果反推旧停止已成功。

失败重启用例用 `PRAGMA query_only = ON` 注入故障，先确认当前宿主无新增工作，再于正常销毁清空收件箱前复制已刷新的 JSONL，关闭旧 Context 和 SQLite 连接，用新 Context、同一 SQLite 文件和该副本恢复。工具测试用显式放行信号暂停主体，记录进入、退出和回执次序，分别覆盖驱动调用、空闲根直接调用以及写入成功、失败四种组合。取消期间无提前结果或轮次结束，退出后只结算一次，驱动没有后续请求。

## 失败记录与修复

| 上游本地提交 | 实测结果 |
|---|---|
| `ffb4b714d0` | 12/13。写失败后原宿主封锁有效，重启后新增一轮、一次模拟模型请求和一次直接工具执行 |
| `5f36cc5a7a` | 13/13。适配器隔离无法证明可恢复的旧根 |
| `68a2cd3f84` | 14/16。直接工具尚未退出，停止成功和失败回执均提前完成 |
| `bd795b1293` | 工具主体登记与退出等待修复，16 项通过 |
| `caa62229df` | 两个故障分别复现。创建监听器先停根、写失败后注册又放行一次请求和工具。成员表不可读且停止写入失败时，维护退出重放唤醒抛错，清理超时 |
| `ae66a92997` | 18/18。已开始停止的根不能重新获得准入，读取失败时封锁唤醒。其余两条回归保留工具拒绝码与退出顺序断言 |

早期试验中，正常销毁后再复制会丢失待处理输入，创建监听器内部等待自身排空会超时。最终夹具在销毁前留存副本，监听器发起停止后在外部等待回执。交接改动中的 `AsyncDisposableStack` 未通过项目类型检查，改用 Vitest 清理钩子按宿主、数据库、临时目录的次序释放。

## 复现与交付

Windows、Node 24.24.0、pnpm 11.28.5、Vitest 4.1.11。所有行为测试使用仓库合成数据、本地脚本模型和临时存储。插件依赖来自现有离线副本，两个锁文件均与证据分支一致，未重新安装依赖。

在上游 `codex/stop-barrier-poc` 执行以下检查。

```powershell
pnpm exec vitest run packages/subagent/subagent/tests/stop-barrier.spec.ts --reporter=verbose
pnpm exec vitest run packages/core/agent-loop/tests/ packages/core/tools/tests/ packages/llm/llm/tests/ packages/subagent/subagent/tests/ --maxWorkers=3
pnpm run typecheck --serial
pnpm run build --serial
```

定向 18/18。回归 84 个文件，1,780 通过，2 个 Windows 条件跳过，已包含定向测试。跳过的是 `resume.spec.ts` 的空闲注入恢复与 `out-of-process.spec.ts` 的目录搜索权限。类型检查 5/5，构建 10/10。缺少 .NET SDK，构建脚本未生成可选 Computer Use 动画组件。修改涉及的五对双语文档配对一致。

插件证据分支 `feat/dsh-stop-barrier-poc` 的对照使用独立夹具 DSH `0.4.0-alpha.1`，未加载上游补丁。

```powershell
node --import tsx/esm --test tests/integration/mesh/limits.test.ts
node --import tsx/esm --test --test-name-pattern="native control" tests/integration/mesh/peers.test.ts tests/integration/mesh/recovery.test.ts
node --import tsx/esm --test tests/integration/mesh/stop.test.ts
node --import tsx/esm --test tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts
npm run typecheck
npm run build
```

限额 7/7，原生对照 3/3，旧固定上下文与信息边界 29/29，类型检查与构建退出 0。原生停止 0/1，退出 1，迟到唤醒仍新增一次根请求和 10 条事件。未修改插件源码、原用例、历史报告或验收状态。

补丁来自上游本地基线 `e018ed8b99eca2bef24dcd5299146e4e9ab002c4` 到 `ae66a9299775b2098a0596ce49a57c05226d792b` 的 `git diff --binary --full-index`。仅把 34 条只含一个空格的上下文行规范化为空行。LF 文件 55,959 字节，SHA-256 为 `A5C77A059968B415295BA1BAAE2C1B54D2B8823ADAC5486FAFCCD81B24B9368E`。在独立临时索引以 `git read-tree` 载入基线，`git apply --cached --check --whitespace=error` 通过，实际应用后 `git write-tree` 与上游提交的树 `d362bfb699bd28c9d4635dcadf85b023b899a8c1` 相同。上游提交仅保存在本地。

## 尚未验证

恢复模拟在同一 Node 进程内更换宿主和数据库连接，未测试进程强杀、断电、数据库回滚、并发写入者或跨主机恢复。未证明工具一定按时退出、子代理作用域一定保留到独立工具退出、外部副作用可回滚，或脱离 Agent 的工具、缺少 Session ID 的模型调用和辅助路由均受控。未测试生产 Profile、真实账户或模型、联网服务、全仓测试、完整 H07 或生产 Mesh。
