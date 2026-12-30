Status: draft (2026-12-26)

# T5 只读协作面板与正式 observer 联测

`feat/mesh-ui-remote-rebalance` 从 `8cd4b1e` 移植 `feat/mesh-ui-remote` 的只读 UI，代码复测点为 `7933fe537e080d3387621577d0071cd1f3e1ef2b`。范围限于[规格 §4.5](spec.md) 的插件出口与面板。旧分支保留在 `af72f7d`，原验证条件可用 `git show af72f7d:docs/specs/autonomous-mesh/t5-ui-remote.md` 查阅。另见[主线 observer 复核](observer-service-report.md)及[原 T5 报告](t5-report.md)。

## 协议与界面

[宿主接收器](../../../src/mesh/observer.ts)及[真实 Gateway 夹具](../../../tests/integration/mesh/observer-host.ts)沿用基线实现。Gateway 预审会话权限。服务只接受有可信本机连接证明的显式 owner，异步加载前后核对登录代次、授权代次、工作区、目录、根、运行与目标会话。服务按联系双方、查阅者和材料版本过滤，逐字段投影后再校验。[共享快照结构](../../../src/mesh/observer-schema.ts)保留可选 `view`，拒绝空白标识、负时间戳及超出 Date 范围的时间戳。

[面板入口](../../../src/client/mesh/index.tsx)只在存在 Mesh 会话时注册“协作”。未绑定合格来源时，Mesh 会话仅显示不可用提示，不从原生投影补行，也不尝试通用 RPC。会话离开 Mesh 后即使在同一批通知中重新加入，也会重建面板并取消旧读取。

| 读取来源 | 约束 |
| --- | --- |
| [正式快照适配器](../../../src/client/mesh/snapshot.ts) | 支持受信只读服务，或 Connection 与 `meshObserverLifecycle` 同时存在的桥。RPC 只发送 `target.sessionId`。有 `currentEpoch` 时，读取前后均须与返回的 `view.epoch` 一致，且 `view.sessionId` 必须匹配。无版本能力的双方只用旧双列表格式，依赖可信失效通知，无法独立识别同一授权下的旧版本。 |
| [MeshSource](../../../src/client/mesh/MeshSidebar.tsx) | 由提供者返回已授权的 [MeshPage](../../../src/client/mesh/page.ts)。连接、登录、工作区、运行或授权变化时须轮换绑定。可见事实的变更通知合并为读取和一次后续刷新。受理、查阅与成员自述采纳分别显示，只有来源为 `member` 的显式采纳行才表示采纳。 |

两条路径都在展示前校验整页，任一行格式不合法都会清空旧行，且不会抬高版本。面板拒绝版本回退，丢弃被替换、已取消或失效的请求。隐藏时停止读取和轮询，正式快照订阅仍记住撤权、断线和重连。撤权或断线立即清空，重连后只为当前可见会话读取。正式快照刷新时先清行，可能重置展开的材料详情。同代次的普通事实变化在正式桥上依赖手动刷新或可见时 30 秒轮询。

## 复测

Windows x64，Node 24.19.0，npm 11.17.0。根依赖 DSH 0.2.3-alpha.4，隔离夹具 DSH 0.4.0-alpha.1。两项 Team 依赖已与夹具锁文件一致，无需安装。两个锁文件均无改动。Better Sidebar 0.36.0 使用独立检出 `3116c5f34f2a6d439efc7deca474c8474c7b0f9a`。在该工作树设置 `$env:SIDEBAR_PACKAGE_DIR = (Resolve-Path -LiteralPath .tmp/sidebar-036).Path` 后按表中顺序运行。

| 命令 | 结果 |
| --- | --- |
| `npm run test:client` | 172/172 通过，0 跳过，含实际 Sidebar 源码注册器 |
| `node --test .artifacts/tests-client/mesh-sidebar.test.mjs .artifacts/tests-client/mesh-sidebar-t5.test.mjs` | 50/50 通过，已计入上一行 |
| `node --import tsx/esm --test tests/integration/mesh/observer.test.ts tests/integration/mesh/observer-service.test.ts tests/integration/mesh/observer-ui.test.ts` | 45/45 通过，含隐藏数据字节对照、可见行撤权清空、成功响应跨撤权晚到 |
| `npm run typecheck` 与 `npm run build` | 均通过 |
| `node --import tsx/esm --test tests/integration/mesh/observer-bundle.smoke.mjs` | 1/1 通过，构建后的插件经真实 Connection 与 Gateway 读取版本化快照 |
| `git diff --check 8cd4b1e..7933fe5` | 通过 |
| `npm run verify:sidebar` | 退出 1。现行白名单仅接受 0.34.0-alpha.3，拒绝 0.36.0，未进入契约检查 |

移植前基线通过客户端 152 项、observer 39 项及类型检查。先移入原分支测试，在 `e2e2b2b` 复现客户端 16 项、集成 2 项失败。旧测试只轮换连接代次，正式宿主还独立维护授权代次。`4622e1e` 增加两者不同步时持续拒绝的断言，并补测非法时间、空白代次及坏页不能推进版本，此时客户端 19 项、集成 2 项失败。`8ee15cf` 收紧结构，`ba77003`、`92c66e2`、`b2f131a` 完成接线与轮询。`9e4a287` 另复现同批切换 preset 后在途请求未取消，`7933fe5` 修复。

## 验证边界

bundle 烟测在 jsdom 中加载实际 `lib/client.js` 及 Sidebar 源码注册器，通过进程内 fetch 调用共享 `/api`。登录来源、授权表、历史、通知和交付延迟仍由夹具提供。未验证真实登录、生产 Web Profile、网络来源证明、通知可靠性及原生 history、cursor、follow、control 等出口。未复跑整个仓库的 `npm test` 或真实模型 benchmark。未扩大 Sidebar 兼容范围，未启用生产 Mesh，完整 T5 仍待宿主验收。
