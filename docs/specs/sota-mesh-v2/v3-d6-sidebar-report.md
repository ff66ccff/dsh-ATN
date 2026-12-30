Status: draft (2026-12-30)

# D6 · Mesh v3 原生任务面板

本次交付覆盖独立的 `registerMeshV3Sidebar(ctx)` 和五个视图。Better Sidebar 0.37.0 的真实注册表与 DSH 客户端 Gateway 已在 jsdom 中挂载，传输层使用合成数据。共享入口仍保持原状，当前生产入口不会自动加载 v3。Wave D 需要在共享入口调用注册函数，并与 D1、D5 对齐协议后验证真实 Profile。

## 范围和提交

专属分支为 `feat/sota-v3-d6-sidebar-ui`，起点为 `8240500`。合并蓝图的提交为 `c1e9b0b`。此后只涉及 `src/client/v3/` 下的六个文件、`tests/client/v3/sidebar-v3.test.tsx` 和本报告。未改动旧面板、宿主、共享入口、包清单、锁文件或上游检出。

| 提交 | 实测记录 |
| --- | --- |
| `9367a39` | 首轮 RED，仅测试。缺少 v3 注册模块，Node 报 `ERR_MODULE_NOT_FOUND` |
| `afd3eb1` | 首次实现后 19/23。按真实 Gateway 的位置参数和 jsdom 的 FormData 校正夹具，保持请求断言，随后 23/23 |
| `b1057d9` | 第二轮 RED，24/31。复现静默撤权、公开可用性否决、重复操作、停止后迟到审查、审查代次回退、费用覆盖不一致和 Escape 取消失败 |
| `443e992` | 修复七个红灯并增加浏览器测量，最终 32/32 |

## 注册、会话和控制

- `index.tsx` 按宿主会话列表和 `agentPreset === 'mesh-v3'` 维护可见成员。晚注入 Better Sidebar，只注册一个 `dsh-atn:mesh-v3`，省略 `bottomOnly`。通过 Cordis effect 同步释放。缺少服务时仅向合格会话的标题栏提供启用提示。注册期间未触发 RPC、订阅或模型请求。
- `MeshV3Session.tsx` 在显示时先取快照，再按原样回传游标。每次订阅、异步响应、渲染和操作都核对会话与预设。隐藏、撤权、服务解绑或换会话会释放流并清除视图。同批撤权和重新授权会分配新的成员代次。重复及旧帧忽略，断档或代次前进先移除旧视图，再读取完整快照，并拒收低于已观察版本的结果。
- `MeshV3Sidebar.tsx`、`panels.tsx` 和 `styles.ts` 提供交付、效率、路由、上下文、可靠性五个子页，支持方向键、Home、End、Escape。紧急停止常驻顶部，仅受其自身请求和授权限制，不排在普通操作或审查请求后。
- 启动提交非空、不重复的验收项及正权重。停止、中止、缩小路由和批准均需显式确认。批准前再次读取当前连接的审查，核对作用域、代次、运行、修订和审查版本。409 触发刷新并撤销确认，绝不重放批准。成功回执到达后，在新修订前阻止重复提交。错误不回显宿主消息。

## Wave D 的接口对齐点

以 [蓝图 §4.4](heterogeneous-deepseek-design.md) 为依据。`types.ts` 是客户端本地投影，以下细化字段须由 D1、D5 联调确认。

| 接口 | D6 当前约定 |
| --- | --- |
| `meshv3/snapshot` | 命名参数 `sessionId`。返回 `{scopeId, epoch, rev, cursor, summary, items}`，代次和修订为非负整数。作用域和游标由服务端签发。若回显会话、预设或授权标志则必须匹配 |
| `meshv3/subscribe` | 命名参数 `sessionId, cursor`。帧提供 `prevCursor, cursor, epoch, rev` 及完整替换的 `summary, items`。不从旧快照补回缺失的私有行。空帧、流结束、格式错误或作用域变化会锁定视图 |
| `meshv3/control` | Typert 将位置参数映射为平铺的 `{sessionId, runId, expectedRev, epoch, opId, type, args}`。每次人工操作生成独立 opId。启动用空运行、修订 0 和 `criteria: [{id, weight}]`。批准用 `reviewId, reviewRev`。缩小路由用 `allowedRoutes`。其余动作参数为空对象 |
| 可见性和权限 | 公开的同名可用性投影可以否决展示。私有快照的 `summary.actions` 控制按钮，缺省不授权。审查包含 `id, rev, changeSummary, checksVersion`，只显示授权摘要。宿主仍须逐帧、逐操作复核主体、权限、审批绑定与幂等性 |
| 计量 | `partial` 标记局部视图，`usageCoverage` 和 `costCoverage` 使用 0–1，省略后者表示同一覆盖范围。费用单位为 USD，等价用量采用宿主的 `equivalentTokens`。预留 `held` 单列。若用量不完整，展示可信 `totalRange` 或 N/A。零用量、局部范围及明细冲突不算产出率。仅有权威总数时保留原始用量口径，价格和命中率未知 |
| 路由与上下文 | `tier` 为 0–3，`rho` 和预测、实测增量来自投影。命中率按 H/(U+H+W) 计算，只有 `attribution: 'exclusive'` 标为互斥拆账，其余标为估算。归因不加入总量 |

## 验证与复跑

在专属工作树根目录，Node 24.19.0，PowerShell 下执行。两个环境变量分别指定只读 Sidebar 源码和用于布局测量的本机 Chromium 可执行文件。未设置对应变量时，相关集成用例会跳过。本次两者均已设置。

```powershell
$env:SIDEBAR_PACKAGE_DIR = 'E:\dsh-ATN\upstream\DSH-better-sidebar'
$env:MESH_V3_BROWSER = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
npm ci --ignore-scripts --loglevel=error
npm run typecheck
npm run build
npm run verify:sidebar
npm run test:client
$env:TSX_TSCONFIG_PATH = 'tsconfig.client-test.json'
node --import tsx/esm --test tests/client/v3/sidebar-v3.test.tsx
```

| 验证 | 结果与边界 |
| --- | --- |
| 安装 | 成功。npm 报告 3 项高危告警，未归因、未改包或自动修复 |
| 类型检查和生产构建 | 均通过。生产构建沿用共享入口。另用 esbuild 对 v3 独立入口做浏览器 CJS 内存打包，确认包含注册函数和标签 ID |
| `verify:sidebar` | 通过。对照上游源码编译的 0.37.0 声明和现有入口的真实注册表 |
| 现有 `test:client` | 基线和最终均 202/202，0 跳过。该脚本使用固定入口清单，因此 D6 单独运行 |
| D6 定向测试 | 32/32，0 跳过。含真实 0.37.0 注册表、真实 Typert 与客户端 Gateway、合成 RPC 载体，以及 jsdom 生命周期和控制测试 |
| Chromium 159 布局 | 280、320、420 px × 明暗两种配色 × 五个子页及中止、停止、启动三种状态，共 48 组。合成长标识下逐元素测得 0 处横向溢出。浏览器使用独立面板和系统配色回退，未加载完整 DSH 主题外壳 |

另在本会话分别复核了规格与文件边界、异步竞态与无障碍操作。未运行全仓 `npm test`、真实 D5 服务、Profile 或供应商实验。`sleepCalls` 为零、非零及未知时分别展示核实、异常及未知状态。客户端只核对宿主上报值，实际等待期间是否零模型调用仍需宿主侧证据。
