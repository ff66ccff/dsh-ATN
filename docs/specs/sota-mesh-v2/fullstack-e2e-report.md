Status: draft (2026-12-30)

# Mesh v2 全栈联调验收

`feat/sota-mesh-v2-integrated` 在 `fa8c92e` 合并预设 `eef8ebb` 和侧栏 `69c55e6`。以下结果对应实现 `d3337d7`。指定验收及附加回归共 340 项通过，失败、取消、跳过和待办均为零。

## 接线与实测行为

- 宿主和客户端共用 `mission-control-protocol.ts` 的快照与动作校验，保留原生输入限额。页签 `dsh-atn:mesh` 支持 `mesh-v2`、`atn-mesh`、`autonomous-mesh`，逐次核对会话和预设。客户端绑定 `remote:dsh-atn`，缺少预装服务时可由 Gateway 挂载三个方法。保留旧资源夹具和只读观察器。
- 自动路由在独立并行写任务选择 Mesh，单项任务选择 Solo，额外 Mesh 工具与指导为 0 B。分支工作者认领任务后，重叠租约被拒绝，越界编辑在工具体执行前被拦截。隔离工作树完成真实 Git 提交，未持证提交失败，读证后提交成功。自审失败，独立审核者校验凭证和提交内容后解锁依赖。
- 未持证的看板发送返回 `evidence-not-owned`，无新增帖子或唤醒。持证的 `@mention` 让休眠工作者在原会话多发起一次脚本模型请求。
- 真实 Better Sidebar 0.37.0 注册表及存储在 jsdom 挂载 React 页签。真实 DSH 0.4.1-alpha.1 客户端和宿主通过进程内 Connection Fetch 与 Gateway `wireStream.open` 相连，使用同一授权 Peer。实测 `dsh-atn/getSnapshot`、`dsh-atn/subscribe`、`dsh-atn/executeControl` 及宿主资源 `dsh-atn/mesh-v2`。公开投影不含成员，实时成员来自授权连接。
- 点击切换模型、批准合并和紧急停止，界面分别显示新模型与推理强度、已合并和停止屏障。提交和休眠释放租约，测试宿主在面板打开后重新授予写租约。打开审批时读取审查版本，确认时不刷新版本。合并推进 `refs/mesh/wire/integration`，原仓库 HEAD 和工作目录不变。
- DSH 的 `dsh-agent-preset-registry/src/index.ts` 第 462–463 行限制已开始回合的会话切换预设。实测工作会话返回 `agent-preset/locked`。在另一条允许切换的真实会话从 `mesh-v2` 切至 `standard` 后，Gateway 结束订阅，列表刷新前 UI 已锁定，刷新后页签注销。

## 红灯与修复

| 红灯 | 失败证据 | 修复 |
| --- | --- | --- |
| `a582c31` | 全栈 0/3，客户端 196/200。缺少原生页签、服务和统一动作校验，空白正文可借提及被接收 | `a5c8e7b` 统一协议和服务绑定，分开实测宿主允许及拒绝切换的条件 |
| `4047899` | 全栈 3/4，客户端 199/202。打开审批未重新读取审查版本，通用 Gateway 遮蔽旧源，只读投影仍显示控制 | `d3337d7` 修复首次审批读取、旧源共存和投影降权 |

## 复跑

Windows，Node v24.19.0，npm 11.17.0，Git 2.45.1.windows.1。工作树内 `npm ci --ignore-scripts --loglevel=error` 安装 187 包，npm 报告 3 个高危依赖告警，未改锁文件。运行前将临时目录设在工作树内，并设置 `$env:SIDEBAR_PACKAGE_DIR='E:\dsh-ATN\upstream\DSH-better-sidebar'`。下表中测试文件均以 `node --import tsx/esm --test` 运行。

| 命令或测试文件 | 结果 |
| --- | --- |
| `npm run typecheck`、`npm run build` | 均退出 0 |
| `npm run verify:sidebar` | 退出 0，0.37.0 类型及真实注册表通过，注册期 RPC 和模型调用均为 0 |
| `npm run test:client` | 202/202，含原有 196 项 |
| `tests/integration/mesh/sota-mesh-v2-fullstack.test.ts` | 4/4 |
| `tests/unit/mesh/preset-v2.test.ts tests/integration/mesh/sota-mesh-v2-e2e.test.ts` | 21/21 |
| `"tests/unit/mesh/kernel/**/*.test.ts" "tests/integration/mesh/kernel/**/*.test.ts"` | 32/32 |
| `tests/integration/custody-conformance.test.ts tests/integration/cce/conformance.test.ts tests/integration/mesh-conformance.test.ts` | 39/39 |
| `tests/unit/mesh/mission-control-protocol.test.ts tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts tests/integration/mesh/observer-ui.test.ts tests/integration/mesh/host-bridge.test.ts` | 42/42 |

本轮在同一会话复核了协议、授权失效、流释放和审查版本。会话列表和授权绑定由测试提供。未连接外部模型或生产 Profile，未测试网络 WebSocket，也未复跑全量服务端 `npm test`。既有 T1–T4 结果与 Tier B 整轮回滚限制保持原状。
