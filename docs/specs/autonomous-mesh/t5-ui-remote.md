Status: draft (2026-12-25)

# T5 只读协作面板接线与复测

分支 `feat/mesh-ui-remote`，基线 `03eef82`，代码复测点 `b58e696`。本次只覆盖[规格 §4.5](spec.md) 的插件投影与读端接线。[先前的 T5 报告](t5-report.md)保留原验证条件。

## 数据源与授权

有 Mesh 会话时，插件注册一个“协作”标签。只有当前会话的 `agentPreset` 用于判断面板是否适用。没有合格的 `meshObserver` 时显示不可用，不读原生消息、成员或统计，也不尝试通用 RPC。

| 由插件提供的来源 | 接线契约 |
| --- | --- |
| [MeshSource](../../../src/client/mesh/MeshSidebar.tsx) | `getSnapshot()` 在绑定不变时返回稳定值。连接、登录、工作区、运行或授权变化时更新绑定及 epoch，并通过 `subscribe` 通知。只读 `snapshot({ sessionId }, signal)` 返回服务端已授权的 `MeshPage` 或 `denied`。同一授权下版本不能回退。 |
| [T5 快照适配器](../../../src/client/mesh/snapshot.ts) | `snapshot({ sessionId })` 返回已过滤的 contacts、reads 或 null。必须另发断线、撤权和重连通知。隐藏时只保留绑定通知，暂停页面请求。适配器使用本地连接代次和固定 revision 0，无法证明服务端版本顺序。未提供的统计与保存状态显示未知。 |

[宿主侧投影](../../../src/mesh/observer.ts)在异步读取前后调用授权函数，核对目标、根、工作区、目录、运行、登录与授权代次，按联系双方、查阅者与材料版本过滤，再按白名单构造响应。[共享结构校验](../../../src/mesh/observer-protocol.ts)拒绝额外字段、混合行种类和无效字段。客户端拒收整页，清除旧数据，不挑选其中的行继续显示。结构校验无法判定某个合法形状的事实是否获准，提供者必须在发送前授权。

受理、查阅和成员自述采纳分开显示。只有显式 `adopted` 且来源为 `member` 的行可显示采纳。T5 的两类事实无法推出第三类。

## 复测

使用 Node 24.19.0、npm 11.17.0。根客户端依赖为 DSH 0.2.3-alpha.4，独立 Mesh 集成夹具为 DSH 0.4.0-alpha.1。`SIDEBAR_PACKAGE_DIR` 指向 Better Sidebar 0.36.0 的源码检出 `3116c5f34f2a6d439efc7deca474c8474c7b0f9a`。先运行客户端套件生成定向测试入口。

| 命令 | 实测 |
| --- | --- |
| `npm run test:client` | 161/161，含实际 Sidebar 注册器和完整插件按会话注册、注销测试 |
| `node --test .artifacts/tests-client/mesh-sidebar.test.mjs .artifacts/tests-client/mesh-sidebar-t5.test.mjs` | 39/39，计入上行 |
| `node --import tsx/esm --test tests/integration/mesh/observer.test.ts tests/integration/mesh/observer-ui.test.ts` | 25/25，含授权数据改变前后的 RPC 字节比较和撤权后旧响应晚到 |
| `npm run typecheck`、`npm run build`、`git diff --check 03eef82...HEAD` | 均通过 |
| `npm test` | 1,439 项，1,426 通过，10 失败，3 跳过。客户端阶段被短路，已单独运行 |

全量失败分布为 T1 整轮拒绝 3 项、T2 原子性与撤权 3 项、T3 停止后唤醒 1 项、声明审计 3 项。声明审计在当前 CRLF 工作副本上按 LF 匹配 JSON 块失败。跳过项为未分发的历史归档和两项 VAF Python 环境测试。后两项的既有探针调用主树虚拟环境的解释器超时，备用 Python 缺少 pyarrow。没有调整历史文件、测试期望或版本白名单来消除这些结果。

红灯提交为 `34c35e8`、`c18d28d`、`4da946c`、`b557e26`、`e300300`、`7fdf091`。接线与修复分别见 `20c1b1c`、`02fb414`、`fc5c018`、`b58e696`。另在 `9b455fc` 验证了持有一份成功 RPC 响应跨越授权撤销后再交付的场景。

## 仍需宿主验证

集成测试使用真实 Typert Gateway 与共享 /api 序列化，接收器、连接证明、Mesh 授权通知和延迟交付由夹具控制。DSH 的 owner 访问基线不提供 Mesh 材料撤权通知。生产提供者须补齐可信绑定和变更通知。未安装生产 Remote，未做真实登录、Web Profile 或完整宿主兼容性验收。未修改 DSH 核心。
