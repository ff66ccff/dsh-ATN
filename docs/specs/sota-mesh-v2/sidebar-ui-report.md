Status: draft (2026-12-30)

# Mesh v2 协作面板验收记录

分支 `feat/sota-mesh-v2-sidebar-ui` 从 `feat/sota-mesh-v2-upstream` 的 `bb05d55` 分出。下列最终结果对应代码提交 `3bd0de2`。本次验收包含 Better Sidebar 0.37.0 的真实类型、注册表和存储实现。远端控制使用合成会话与 Typert 形状的测试服务，尚未与 Track 2B 实例或真实 DSH Profile 联调。

## 运行环境与结果

在独立 worktree 根目录执行。Windows，最终验证使用工作树内的 Node v24.22.3、npm 11.17.0。首次安装用系统 Node v24.19.0 运行 `npm ci --ignore-scripts --loglevel=error`，退出码 0，新增 187 个包，审计 188 个包。npm 报告 3 个高危依赖问题。未升级依赖或修改清单、锁文件。实现复用现有 React 和 Zod。

以下环境变量在客户端基线、红灯及最终验收中均已设置，以启用真实 Sidebar 夹具。

```powershell
$env:SIDEBAR_PACKAGE_DIR='E:\dsh-ATN\upstream\DSH-better-sidebar'
```

| 命令 | 退出码 | 最终结果 |
| --- | --- | --- |
| `npm run typecheck` | 0 | 主工程和客户端测试两份 TypeScript 配置均通过 |
| `npm run build` | 0 | 服务端编译及浏览器打包完成，esbuild 报告 `lib/client.js` 612.4kb |
| `node --import tsx/esm --test tests/unit/mesh/mission-control-protocol.test.ts` | 0 | 4 项通过，0 失败、取消、跳过或待办，242.296 ms |
| `npm run test:client` | 0 | 196 项通过，0 失败、取消、跳过或待办，7788.2993 ms。原有 172 项全部保留，新增 24 项 |
| `npm run verify:sidebar` | 0 | 0.37.0 类型契约和真实注册表均通过。作用域、可用性、重复注册、混合会话、释放、重挂及通知检查通过。注册期间 RPC 与模型调用均为 0 |
| `node --test .artifacts/tests-client/mesh-sidebar.test.mjs .artifacts/tests-client/mesh-sidebar-t5.test.mjs` | 0 | 两个 Mesh 入口单独复跑，74 项通过，0 失败、取消、跳过或待办，1621.3803 ms |

类型验证使用 `compiled-upstream-source`。描述符和属性可赋值性、字段覆盖、注册签名、同步清理与 `available` 检查通过。真实注册表包含 `atn-network`、`cce-mesh`、`vaf-control-plane`、`dsh-atn:mesh`。新增 jsdom 用例通过真实注册表挂载协作组件，并将操作发送到所选作用域的测试服务。

## 红灯留档

| 提交 | 观测结果 | 修复 |
| --- | --- | --- |
| `fcfbad4` | 初始协议模块缺失，单测以 `ERR_MODULE_NOT_FOUND` 失败。客户端 188 项中原有 172 项通过，新增 16 项失败 | `6310701` 的协议测试 4/4 通过。`e5ad349` 的客户端测试 188/188 通过 |
| `386efa4` | 194 项中 6 项失败，涉及徽标颜色、紧急停止被阻塞、原地撤权、批量重新授权、预设切换提示与旧请求错误 | `7759770` 后 194/194 通过 |
| `1fcb114` | 196 项中 2 项失败，涉及读取返回时预设已变化和宽字符标签越界 | `3bd0de2` 后 196/196 通过 |

初次类型检查发现新夹具使用 ES2024 的 `Promise.withResolvers`。改用 ES2023 兼容的 Promise 辅助函数后通过。测试入口 `tests/client/mesh/sidebar.test.tsx` 只增加一行导入，原断言保持不变。

## Spec & Architecture

- `src/mesh/mission-control-protocol.ts` 定义 `mesh-v2.1` 严格快照、十种动作及布尔类型守卫 `validateControlAction(value)`。投影键为 `dsh-atn:mesh-v2`，远端资源为 `dsh-atn/mesh-v2`，页签沿用 `dsh-atn:mesh`。
- `src/client/mesh/index.tsx` 根据 `autonomous-mesh` 会话注册单实例原生页签。没有 Sidebar 时，Mesh 会话标题栏提示如何启用。仅有旧观察器时保留只读界面。无控制权限或服务时，授权快照可只读显示。Tier B 固定显示宿主不支持整轮原子回滚。
- `MissionSession.tsx` 处理快照读取、订阅、控制及过期回复。`MissionControl.tsx`、`Overview.tsx`、`Operations.tsx`、`Board.tsx` 分别负责概览导航、SVG 图与详情、成员和工作区及审计、看板和凭证。`mission-styles.ts` 在页签内使用 DSH 颜色变量。
- 仅改动指定的协议、客户端、测试和本报告。没有改动宿主、内核、运行时、预设、包清单或历史归档。

### 需要与 Track 2B 核对的消息格式

需求给出了动作名称和三个方法，未逐项指定动作对象的判别字段、返回信封或流元素。本分支以共享协议文件为准。会话 ID 独立传给 `executeControl(sessionId, action)`，额外动作字段会被拒绝。

| `action.type` | 除判别字段外的必填字段 |
| --- | --- |
| `pause`、`resume`、`wake`、`retire` | `actorId` |
| `switchModel` | `actorId`、`model`、`effort`、`reason` |
| `postBoard` | `channel`、`body`、`mentions: string[]`、`evidenceIds: string[]` |
| `approveMerge`、`abortMerge` | `workspaceId` |
| `overrideRoute` | `mode` 取 `solo` 或 `mesh` |
| `stopAll` | 无 |

客户端从 Cordis 服务 `remote:dsh-atn/mesh-v2` 取得方法。`getSnapshot(sessionId)` 接收 Typert 成功或失败结果，也接受直接返回的快照或 null。`generatedAt` 采用字符串。`subscribe(sessionId)` 返回带 `dispose()` 的异步流，每项为完整快照或 null。`executeControl` 检查外层调用失败和内层 `ok: false`，界面以宿主快照更新事实。未使用原始 RPC 模拟 v2 控制。

## State, Security, Reliability & UX

- 挂载、异步返回及操作前独立检查会话、预设和数据来源。关闭面板释放订阅。授权变化清空旧草稿、详情和在途反馈。隐藏状态不读快照。无效快照、越权数据和远端错误详情不会作为内容展示。
- 脱敏条目仅显示提示，筛选选项也排除隐藏字段。合并仅在待审且无冲突的分支开放批准。停止、退役、合并和中止均需确认。紧急停止可独立于阻塞中的普通请求发出，同一在途请求防重。
- 本地无头 Chrome 使用合成数据，在 280、320、420 CSS 像素和浅色、深色两种配色下切换五个页面。初测发现通用徽标颜色覆盖状态色，长中文节点名越界且任务 ID 与验证状态重叠。修复后六组复测均未检测到页面横向溢出、被测 SVG 文本越界或同排文字重叠，守卫、告警与路由色可区分。键盘可打开完整详情。
- 在本会话分两个视角复核。未执行真实模型、完整宿主回归或生产 Profile 验收。授权执行、合并结果、停机屏障和整轮原子性仍由宿主决定。本报告不能作为生产 Mesh 启用依据。
