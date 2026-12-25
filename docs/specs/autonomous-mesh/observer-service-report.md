Status: draft (2026-12-25)

# T5 可选 meshObserver 授权投影复核

本报告补充[原 T5 报告](t5-report.md)，范围为 `feat/mesh-observer-service` 的插件出口。以 `03eef82` 为比较起点，最终代码为 `c266476`。未改 DSH 核心、旧 ATN 工具、兼容白名单或历史证据。生产 Mesh 保持关闭。

## 接入与信任边界

宿主在 [AtnRuntimePlugin](../../../src/index.ts) 同时取得 `typert`、`remoteAccess`、`meshObserverSource` 时才注册 [meshObserver](../../../src/mesh/observer.ts)。调用参数只有 `target.sessionId`。登录、来源、授权与工作区均由受信适配器提供。服务不接受客户端指定的身份、代次、游标或工作区。

- Gateway 对方法声明的 Session 资源预授权，无权者在派发前得到 `remote-access/denied`。通过预授权的受限 reader、远程或 API owner、无可信绑定、无 invocation、猜测 ID 和失效登录均不能取得行。接收器对无权和不可用统一返回 `null`。
- 只有明确的本机 owner 可读。读取前核对活 Peer、登录与授权代次、根和目标权限，保存工作区、cwd、根与 run 的标量副本。加载后复核同一绑定范围和记录归属，联系双方、查阅者与材料版本逐行授权。仅返回受理与查阅字段。撤下数据源会取消旧请求，即使重挂后旧加载才结束也不能返回原行。
- [客户端](../../../src/client/mesh/index.tsx) 需要受信只读服务，或由 `connection` 和 `meshObserverLifecycle` 构成的桥。桥须在订阅时同步报告已有的撤权或断线，并在登录、授权、工作区或连接改变时通知失效。注册期间记住失效状态，隐藏、换会话、刷新、卸载或失效均取消相应在途读取。撤权或断线后直至重连都不发新请求。插件卸载时即使 React 尚未卸下面板也会清行、退订并注销 tab。
- **版本校验按宿主能力启用。** 绑定和历史提供相同的公开、不含身份信息的 `viewEpoch`，历史另提供该可见视图的非负整数 `revision`。宿主在换连接、登录、工作区、run 或授权时轮换标记。隐藏行不得推动版本。客户端通过独立的 `currentEpoch(sessionId)` 读取现行标记，读取前后核对，拒绝无标记、错会话、旧代次及当前面板内的版本回退。服务端与客户端都未配置版本接口时保留原 T5 双列表格式，仍依赖可信失效通知，无法独立识别同一授权下的旧版本。

## 红灯与修复

| 失败提交 | 复现结果 | 修复提交 |
| --- | --- | --- |
| `0592a35` | 原 20 项对照通过，新增 13 项宿主与 2 项客户端失败 | `c35c066` 接入插件接收器和可撤销的客户端传输 |
| `29b199e` | 撤权或断线后刷新仍发请求，可见面板卸载后留行或请求未取消，共 4 项失败 | `dcae97a` 将失效状态绑定到注册周期 |
| `6cd2522` | 宿主和客户端各 1 项失败，`3a4e58f` 引入的联测也复现缺少版本标记 | `c266476` 增加版本化授权与响应复核 |

## 实测结果

Windows x64，Node `24.19.0`，npm `11.17.0`。复用已有依赖，未重装。根依赖 DSH `0.2.3-alpha.4`，独立 Mesh 夹具的 Gateway、RemoteAccess、Connection 和 Typert 为 `0.4.0-alpha.1`。Sidebar 源码固定在 `3116c5f34f2a6d439efc7deca474c8474c7b0f9a`，版本 `0.36.0`。在仓库根设置 `$env:SIDEBAR_PACKAGE_DIR = (Resolve-Path -LiteralPath ./upstream/DSH-better-sidebar).Path` 后分开运行下列命令。

| 命令 | 实测 |
| --- | --- |
| `node --import tsx/esm --test tests/integration/mesh/observer.test.ts tests/integration/mesh/observer-service.test.ts` | 39/39 通过，含生产插件、真实 Typert invoke 和共享 /api 请求 |
| `npm run test:client` | 152/152 通过，0 跳过。T5 入口收集 17 项，含 0.36.0 源码注册器重复 ID、渲染、卸载与重挂 |
| `npm run typecheck`、`npm run build` | 均通过 |
| `node --import tsx/esm --test tests/integration/mesh/observer-bundle.smoke.mjs` | 构建后 1/1 通过，撤权前已序列化的响应在重连后抵达，旧材料未回填 |
| `git diff --check 03eef82..HEAD` | 通过 |
| `npm run verify:sidebar` | 退出 1，白名单只接受 `0.34.0-alpha.3`，在契约检查前拒绝 `0.36.0` |
| `npm test` | 退出 1。1453 项中 1440 通过、10 失败、3 跳过，39 项观察测试都通过。脚本短路，客户端另跑 |

**全量失败与跳过。** 3 项 T1 拒绝轮仍改变宿主状态。3 项 T2 分别留下轮记录、冷恢复撤权后仍入箱、撤权后有 2 次模型请求重放旧正文。1 项 T3 在停止后由迟到唤醒触发新工作。另 3 项 `claims-audit.test.ts` 的 LF 正则未匹配工作树中的 CRLF JSON 围栏。跳过项为缺少历史归档 1 项、Python 导入 pandas/pyarrow 超时 2 项，后两项在单跑环境测试时仍跳过。未更改行尾、期望、超时或跳过条件。

**验证边界。** [联测](../../../tests/integration/mesh/observer-bundle.smoke.mjs) 在 jsdom 加载实际 `lib/client.js`、Sidebar 源码注册器、Connection 客户端和 Gateway，通过进程内 fetch 连接宿主插件。登录来源、授权表、历史和通知由夹具提供。未验证真实网络来源证明、生产 Web Profile 或通知可靠送达。原生 history、cursor、follow、control 与其他订阅不经过本插件，仍需[宿主 H08、H09](dsh-host-requirements.md) 保证。此结果不授予 Sidebar 新版本兼容声明或完整 T5 签收。
