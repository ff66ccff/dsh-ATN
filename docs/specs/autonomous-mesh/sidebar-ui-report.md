Status: draft (2026-12-25)

# Mesh 只读协作标签验证记录

本次覆盖 [T5](tasks.md) 的独立前端部分。分支 `feat/mesh-sidebar-ui` 从 `3918dfe` 创建，工作树为 `E:\dsh-ATN-mesh-ui`。没有接入真实后端、注册生产 preset、修改 CCE/VAF、依赖锁或 Sidebar 兼容范围。真实 Profile 挂载仍待验收。

## 组件与接线条件

[createMeshTab](../../../src/client/mesh/MeshSidebar.tsx) 返回 `dsh-atn:mesh` 的单实例描述符，使用小写 `component`、`scope.sessionId` 和 `visible`。只有调用方注册才会出现。面板只有刷新和展开材料两个操作。关闭只释放视图，取消交由宿主。单轮取消请求、单轮已取消、全树停止中和已停止分别显示。

| 页面事实 | 必需来源 |
| --- | --- |
| `received` 宿主已接收 | 对应草案的现场受理 `accepted`。持久性未知时同时显示“保存未确认” |
| `opened` 已查阅 | 宿主向成员提供过材料片段。不能据此认定核实了整份材料 |
| `adopted` 成员自述已采纳 | 仅消费显式 `source: 'member'` 行。不得从受理、查阅或多数意见推断 |

这是组件侧的展示契约。草案的 `VisibleRow` 和 T2 当前未定义采纳回执。真实接线若没有获准的自述来源，就不提供该行。材料仅展示服务器允许的别名与版本。具体区间、换版提示和分页仍需真实读接口支持。

[MeshSource](../../../src/client/mesh/MeshSidebar.tsx) 只提供状态订阅和首屏快照。宿主须先完成查看者与目标授权，再返回仅含可见行的页面，拒绝时只返回 `'denied'`。禁止传入原始 Session、消息正文、例外文本或待过滤行。服务器必须在交付前复核权限。客户端的代次校验无法代替服务器授权。

- `getSnapshot()` 在绑定不变时保持对象身份。连接、登录、工作区、run 或授权变更时必须更换绑定和 epoch 并通知订阅者。连接断开、身份未知、拒绝或标签隐藏时移除内容。
- 通过同一绑定通知事实变化可触发重读。每次成功后 30 秒兜底刷新，读取期间不叠加定时请求。隐藏或卸载会取消读取并清理订阅、计时器。手动刷新只读快照。
- 只接受当前请求、当前会话、当前 epoch 的结果。读取失败清除页面，保留本次挂载已接受的最高 revision。新会话或新代次重新取首屏。

## 测试与复查

| 提交 | 观察结果 |
| --- | --- |
| `5010667` 红灯 | 挂载占位描述符，定向 11 项全部失败，退出 1。没有加载、未发起快照读取、隐藏后仍有 DOM |
| `c3d7f5b` 绿灯 | 定向 11/11，客户端 132/132，类型检查和构建通过 |
| `9865e7e` 复查红灯 | 14 项中 5 项失败，退出 1。复现读错后版本回退、漏收同绑定通知、缺少兜底刷新、插入首行丢焦点和缺少材料空态 |
| `8828ce0` 修复 | 定向 14/14，客户端 135/135，类型检查、构建与 `git diff --check` 通过 |

[测试入口](../../../tests/client/mesh-sidebar.test.tsx) 已加入 [客户端运行器](../../../scripts/test-client.mjs)。jsdom 用不理会取消信号的延迟数据源模拟 A → B → A、撤权及断线恢复，并用 MutationObserver 检查旧响应有没有短暂进入 DOM。未对真实网络上的数据过滤作结论。

Windows、Node 24.19.0、npm 11.17.0。默认根安装因 `dsh-opencode-go` 与预发布 `schemastery` 的 peer 约束报 ERESOLVE。`--legacy-peer-deps` 缺少类型检查所需依赖。以下隔离安装复用了锁文件，根安装使用了 `--force`，不构成 peer 兼容证据。

```powershell
npm ci --ignore-scripts --force --prefer-offline --no-audit --no-fund
npm ci --ignore-scripts --prefix tests/integration/mesh --prefer-offline --no-audit --no-fund
$env:TSX_TSCONFIG_PATH = 'tsconfig.client-test.json'
node --import tsx/esm --test tests/client/mesh-sidebar.test.tsx
Remove-Item Env:TSX_TSCONFIG_PATH
npm run test:client
npm run typecheck
npm run build
git diff --check 3918dfe
```

## Sidebar 源码与浏览器

本地上游与远端 main 均为 Better Sidebar 0.36.0，`3116c5f34f2a6d439efc7deca474c8474c7b0f9a`。用 esbuild 加载上游 `src/client/service.ts` 的 `createBetterSidebarService` 和 `src/client/shell/state.ts` 的 `createSidebarStore`。初次直接加载 DSH UI 包因缺少宿主模块加载器失败。独立页面改用仓库的 `tests/client/modal-fixture.tsx` 替代无关文件图标，使用合成快照，直接渲染注册器返回的组件。

- Chrome 159.0.8154.113，Playwright Core 1.66.0。验证注册前后未读取、重复 id 被拒、注销和重挂、隐藏后重显重新读取。页面未捕获 JS 错误。
- Tab 到刷新按钮，Enter 刷新，再 Tab 到材料摘要，Enter 和空格可展开。用长别名与版本展开测试，320 和 240 CSS 像素下，面板 clientWidth、scrollWidth、整页 scrollWidth 分别都为 320、240。
- 本地辅助脚本、预览和日志在本工作树忽略目录 `.artifacts/mesh-check/`。可在此工作树运行 `node .artifacts/mesh-check/verify.mjs`，这些临时产物未随分支提交。

## 保留的失败与未验证项

- 指向上述源码运行 `npm run verify:sidebar` 退出 1，报 `SIDEBAR_CONTRACT_REJECTED`。原白名单只接受 `0.34.0-alpha.3`。独立注册器检查不能证明旧插件已兼容 0.36.0。
- 额外执行 `node --import tsx/esm --test --test-concurrency=5 "tests/**/*.test.ts"`，退出 1。共 1,371 项，1,361 通过，9 失败，1 跳过。T1 未读声明原子拒绝 3 项、T2 宿主原子性及撤权 3 项、旧 claims-audit 3 项失败。后者的正则要求 LF，当前 Windows 文件为 CRLF，正则对基线 Git 内容匹配、工作副本不匹配，两者仅换行不同。历史归档缺失用例跳过。相关源码、测试与历史文件保持原样。
- 未验证真实 DSH Profile 的安装、激活、原生右栏与 Tasks 共存、卸载重挂、Typert 序列化、本机 owner 身份、撤权网络过滤、宿主取消和关闭后任务继续执行。未验证真实模型调用次数、真实主题与读屏器。当前生产构建入口未引入该组件。
