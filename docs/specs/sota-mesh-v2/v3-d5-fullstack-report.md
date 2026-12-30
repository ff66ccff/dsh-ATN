Status: draft (2026-12-30)

# Wave D-1 · Mesh v3 D5 全栈装配与验收

在 `feat/sota-mesh-v3-release` 的独立工作树完成。以 D1 `c5433f2` 为起点，按顺序合入 token economics、Profile boot、red team、D2、D3、D4、D6 和 conformance/benchmark，合并点 `e9f551a`。八个分支均无冲突，逐个用 `git merge-base --is-ancestor` 核实。下表最终验证对应代码 `89ec056`。

## 结果与复跑

Windows PowerShell，Node 24.19.0，npm 11.17.0。Node 版本低于清单中 24 系列的 24.22.3 下限。Sidebar 读取指定的 0.37.0 源码，浏览器测量使用本机 Chrome。按以下顺序在 release 工作树根目录运行，环境变量在后续命令中持续生效。

```powershell
npm ci --ignore-scripts --loglevel=error
$env:SIDEBAR_PACKAGE_DIR='E:\dsh-ATN\upstream\DSH-better-sidebar'
$env:MESH_V3_BROWSER='C:\Program Files\Google\Chrome\Application\chrome.exe'
npm run typecheck
npm run build
npm run verify:sidebar
npm run test:client
node --import tsx/esm --test "tests/unit/mesh/v3/**/*.test.ts" "tests/integration/mesh/v3*.test.ts" "tests/integration/mesh/v3/**/*.test.ts"
node --import tsx/esm --test tests/integration/mesh/sota-mesh-v2-fullstack.test.ts tests/integration/mesh/sota-mesh-v2-boundary-qa.test.ts tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts "tests/unit/mesh/custody*.test.ts" tests/integration/mesh/custody-plugin.test.ts
node --import tsx/esm --test tests/unit/mesh/kernel/token-economics.test.ts tests/integration/mesh/kernel/heterogeneous-routing.test.ts tests/unit/mesh/sota-v2-benchmark.test.ts tests/unit/mesh/sota-v3-vs-all-benchmark.test.ts
```

| 命令或切片 | 退出码 | 实测结果 |
| --- | --- | --- |
| npm ci | 0 | 新装 187 包，审计 188 包，npm 报告 3 项高危告警，未归因或自动修复 |
| typecheck | 0 | 服务端与客户端两次 TypeScript 检查通过 |
| build | 0 | 服务端 JS、声明与浏览器 bundle 构建成功 |
| verify:sidebar | 0 | 声明和真实注册表通过，五个标签、混合会话、重复拒绝、释放和重挂，注册 RPC 0、模型调用 0 |
| test:client | 0 | 234/234，失败 0，取消 0，跳过 0，TODO 0，7576.3806 ms |
| v3 单元与集成 | 0 | 116/116，失败 0，取消 0，跳过 0，TODO 0，34178.084 ms |
| v2 全栈、边界 QA、固定上下文、信息边界、custody | 0 | 108/108，失败 0，取消 0，跳过 0，TODO 0，9925.2765 ms |
| 补充计量、异构路由和两组离线基准回归 | 0 | 44/44，失败 0，取消 0，跳过 0，TODO 0，40620.2454 ms |

真实注册表返回 `atn-network`、`cce-mesh`、`vaf-control-plane`、`dsh-atn:mesh`、`dsh-atn:mesh-v3`。另用 Node ESM 导入 `dsh-atn/v3` 和 `dsh-atn/conformance/mesh/v3`，检查三个宿主入口、12 个探针及两份类型声明。对比 D1 的依赖、覆盖项、许可和锁文件未变。legacy ATN 固定上下文仍为 7,956 B，关闭 substrate 为 5,910 B。未改 T1–T4 断言及 autonomous-mesh 历史文档。

## 红灯与修复

- 合并后 v3 基线 104/104。测试提交 `9f4e53e` 首跑因缺少 v3 barrel 报 `ERR_MODULE_NOT_FOUND`，退出 1，尚未运行单项断言。初版联调 1/5，修复 Cordis 异步挂载、显式注入 llm 及 UI 夹具等待注册后，`52b8dca` 首轮 v3 验收 109/109。
- `4cc806f` 先复现五个回归，0/5。切出预设后仍留 dispatching，停止前游标可复用，D1 引用未通过同一保管门，撤回材料后仍能读取，以及预留和缓存字段失配。修复 `a745c72` 后 D5 定向 10/10。
- 首次重启和精简清单探针 0/2。显式加入宿主 mandatory 标记后，`5267017` 的重启与拒绝探针 1/2。旧解析器会一并拒绝合法清单，加入已有合法审批用例复跑为 1/3。修复 `89ec056` 后三项 3/3，最后重跑上表全部验收命令。

## 协议与运行路径

- `enableMeshV3` 缺省关闭。启用后通过原生 agentPresets 注册隔离代次。可信宿主须为 `meshV3.database` 指定独占写入的绝对路径，提供 `meshV3Authority` 连接授权、当前代次和撤权通知，并调用 `ctx.meshV3.open(agent, options)` 绑定隔离 Session、材料凭证、路由上限、验收器和本地仓库。缺少绑定时没有可操作运行。宿主负责会话历史隔离、可信输入上界与无隐式重试保证。
- `contracts.ts` 为服务端和 D6 共用的严格线协议来源。D1 原有本地域对象继续可读。Remote 只收 `MeshV3WireCommand`，启动使用空字符串运行 ID、修订 0 和加权清单，审批使用当前连接读过的 reviewId、reviewRev、expectedRev、epoch 和 opId。冲突在 Typert 业务结果中返回 `code=conflict` 及 `status=409`。同一操作重复提交只复用原结果。路由仅允许非空真子集。
- 公开 `dsh-atn:mesh-v3` 只含 available。私有 `meshv3/snapshot`、`meshv3/subscribe`、`meshv3/control` 核对主体、来源、会话、工作区、活动预设代次、授权代次与凭证。完整替换帧使用连接专属游标，隐藏事件不推进可见序号。
- 测试通过真实 Better Sidebar、React/jsdom、DSH 0.4.1-alpha.1 Connection、Gateway、TypertRemoteService、JSONL Session、SQLite WAL 和临时 Git 仓库。网络载体在进程内桥接，LLM 适配器使用合成输出。一次启动处理一个受控编辑，D2 计算分块、影子价格与可行路由，D3 在 BEGIN IMMEDIATE 中保留三维上界。D4 刷盘回读后准备并只派发一次，工具列表为空。费用结算后保留写租约，独立检查合并树，审批后以旧目标 CAS 更新运行专属集成引用，写回发布回执。
- 合成 Flash 样本 U/H/W/O 为 10/8/2/4，T 为 24，等价用量 25，费用 50 微美元，缓存命中率 40%。等待期间模型调用 0。清单权重 2、3、5，审核前 Y 为 0，交付后为 10，撤回首项及其依赖贡献后为 5。Pro 拒绝样本保留已发生的费用，无候选或发布。独占启动恢复时冻结中断预留，不自动重派。
- 在同一测试中向 `runMeshV3Conformance` 提交 12 组观测。交付、账本、等待、写入、凭证、隔离、侧栏和边界取自多次宿主运行及数据库观测。路由、分块、传输和阈值使用 D2 固定数学见证，并以 D3 受众过滤检查投递。12 项均通过。

## 验证边界

本轮按单机、单写宿主和单次临时审核执行。独占启动恢复要求旧写者已经退出，普通读者不得接管。未合并的候选由宿主保留，Git 和 SQLite 之间仍需对照发布意图、引用与回执进行崩溃后核实。D5 不承诺重建已丢失的临时审批会话。Tier B 保持 `wholeTurnAtomicRollback: false`。本次未运行全仓 npm test、真实供应商、Profile 启动或 Lean 4 终审。Wave D-2 另行处理 Profile 和 Lean 4 收尾。本报告不改变生产开关或历史宿主红灯结论。
