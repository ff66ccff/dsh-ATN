Status: draft (2026-12-30)

# Track 4 原生 Mesh v2 预设验收

本分支为 `feat/sota-mesh-v2-preset`。预设默认关闭。定向测试、类型检查和构建通过。全量服务端仍有 12 项失败。未做真实供应商计费、真实 Profile、合并后侧栏或竞品性能验收。

## 基线和变更

- `bb05d55` 和 `c1be119` 两个工作树均无待提交改动。按 upstream 在前、kernel 在后的顺序完成非快进合并 `8c4cd33`。
- 红灯 `b6794dc`、`8cada6c` 记录缺少模块和流式订阅入口。首轮实现 `5cba876` 在真实 Cordis 服务中通过 12 项测试。临时会话只写可忽略的插件刷新记录，避免 fork 重读 JSONL 时遇到未知必需事件。
- 红灯 `8426519` 的聚焦测试 1/5 通过。实现 `302dba7` 对齐冻结协议并恢复切出后的普通工具作用域。红灯 `025fde3` 的聚焦测试 1/5 通过。实现 `b13dce7` 修复首次工具捕获、任务写范围、替换结果记账和流式标签。最终新增 21/21 通过。
- 对比合并基线和 Track 3 的 `69c55e6`，改动文件交集为零。未改动客户端、共享协议、上游检出、历史报告、旧 T1–T4 断言或旧工具定义。

## 宿主接入和权限

在 ATN 插件配置中显式开启 `enableMeshV2`，选择 `mesh-v2`，或使用隐藏别名 `atn-mesh`。配置项和默认值见 `cordis.patch.yml`。配置 `meshV2.estimate` 时在创建阶段接入。需要逐会话授权、材料、工作区、独立验证或日志路径时，省略静态估算，在首次驱动前由可信宿主调用 `ctx.meshV2.open(agent, options)`。未提供充分估算时保持 solo。空模型列表只允许沿用初始模型。写入须显式授权并取得租约。

| 组件 | 实测边界 |
| --- | --- |
| `src/mesh/preset.ts` | 原生注册、隔离的工具注册表、动态提示词。solo 无新增工具或指导。Team 关闭、只读、可写分别为 4、5、6 个工具，UTF-8 总计 1397、1836、2163 B。旧门禁仍为 7956 和 5910 B |
| `src/mesh/dsh/native-wiring.ts` | 通过 HostBridge 监听四个钩子。工具体执行前还经过同步 guard。每次远程调用和每次流发布都复核活动会话、预设、owner、本地来源、工作区和双授权代次。需可信 `meshV2Authority` 或兼容的 `meshObserverSource`，缺失时拒绝 |
| `src/mesh/dsh/native-run.ts` | 共享 ResourceLedger 预留模型预算，限制输出上限，有 usage 时按报告结算，缺失时按预留结算。成本以配置的每步微美元计。实际供应商价格和全树跨进程硬限额未验证。Monitor 在步骤边界检查停滞、闭合等待和限额。无法验证目标的 shell 和原始 patch 保守拒绝 |
| `src/mesh/dsh/native-team.ts` | 在私有候选图验证后调用 TeamService 的原生修订号条件更新。Mesh 中间状态用保留 writeScopes 的原生 edit 推进修订。外部无证完成拒绝导入。验证器默认不通过。多服务之间没有原子事务 |
| 工作区与交付 | 临时 Git 仓库中验证分支与 detached worktree、冲突、过期 fence 和审核合并。只有同一连接先读取快照取得相应审查版本后才允许审批，合并只推进 integration ref。WAL 实测重新打开后保留读取事实。任务覆盖层、运行中权限、路由和账本未做完整冷恢复 |
| `conformance/mesh/v2.mjs` | 独立导出九类观察断言及 runner，配套声明文件。真实接入测试向断言传入实测结果 |

`dsh-atn:mesh-v2` 的公共投影不包含私有任务、成员、预算明细和帖子。仅在授权 Remote 中返回对应的详细快照。DSH 0.4.1-alpha.1 的 Typert namespace 只接受单个合法段。`dsh-atn/mesh-v2` 是可调用的快照资源端点，传入 `sessionId` 和 `method=getSnapshot`。三个独立调用为 `dsh-atn/getSnapshot`、`dsh-atn/executeControl` 和流式 `dsh-atn/subscribe`。动作使用 `type` 字段。

**Phase 3 尚需对接**。Track 3 的 `69c55e6` 仍按 `autonomous-mesh` 判断可见性，并查找 `remote:dsh-atn/mesh-v2`。本实现报告真实活动预设。两轨合并时需在客户端对齐预设和 Typert 服务映射。通过 JSON schema 校验不代表已经验证客户端连接。

Tier B 保持 `wholeTurnAtomicRollback: false` 和 H01–H09。pre-step 可拒绝 step/start，turn/start 可能已存在。流检查不撤销步骤。pre-tool 拒绝不撤销已记录的 tool/call。post-tool 不撤销工具体副作用。宿主原生 API、未经过此管线的写入以及跨进程竞争不在本地 guard 的保证内。

## 命令与结果

在专用工作树执行。初始安装与基线类型检查使用系统 Node 24.19.0。验收使用工作树内 Node 24.22.3、npm 11.17.0，DSH 版本由测试断言锁定为 0.4.1-alpha.1。脚本模型不发送外部推理请求。

```powershell
npm ci --ignore-scripts --loglevel=error
npm run typecheck
npm pack node-win-x64@24.22.3 --registry=https://registry.npmjs.org --ignore-scripts --pack-destination .scratch --loglevel=error --fetch-retries=1
tar -xf .scratch/node-win-x64-24.22.3.tgz -C .scratch
$env:PATH="$(Resolve-Path .scratch/package/bin);$env:PATH"
$env:TMP=$env:TEMP="$(Resolve-Path .scratch/tmp)"
npm run typecheck
npm run build
```

安装新增 187 包，npm 报告 3 个高危依赖告警，未修改锁文件。类型检查、构建均退出 0。下表分组有重叠，不累加。各定向组均退出 0，无跳过或取消。

| 实际命令 | 通过/总数 |
| --- | ---: |
| `node --import tsx/esm --test "tests/unit/mesh/kernel/**/*.test.ts" "tests/integration/mesh/kernel/**/*.test.ts"` | 32/32 |
| `node --import tsx/esm --test tests/integration/mesh/host-bridge.test.ts` | 8/8 |
| `node --import tsx/esm --test tests/integration/fixed-context.test.ts` | 2/2 |
| `node --import tsx/esm --test tests/integration/information-boundary.test.ts` | 27/27 |
| `node --import tsx/esm --test "tests/unit/mesh/custody*.test.ts"` | 23/23 |
| `node --import tsx/esm --test tests/integration/mesh/custody-plugin.test.ts tests/integration/custody-conformance.test.ts` | 18/18 |
| `node --import tsx/esm --test tests/integration/cce/dsh-adapter.test.ts tests/integration/vaf/dsh-adapter.test.ts` | 52/52 |
| `node --import tsx/esm --test tests/integration/custody-conformance.test.ts tests/integration/cce/conformance.test.ts tests/integration/mesh-conformance.test.ts` | 39/39 |
| `node --import tsx/esm --test tests/integration/preset.test.ts tests/unit/harness-adaptation.test.ts` | 9/9 |
| `node --import tsx/esm --test tests/unit/mesh/preset-v2.test.ts tests/integration/mesh/sota-mesh-v2-e2e.test.ts` | 21/21 |

`npm test` 服务端退出 1。共 2032 项，2014 通过，12 失败，6 跳过，0 取消。失败分布为 T1 admission 3 项、T2 peers 和 recovery 各 1 项、T3 stop 1 项、T4 team 3 项、claims-audit 3 项。未改动历史期望或文档来消除红灯。

`npm run test:client` 单独执行首次为 170/172，2 项因缺少 Sidebar 源码而跳过。以下命令使用工作树内独立解包的 npm 发布包，复跑 172/172，0 跳过，0 失败。

```powershell
npm pack dsh-better-sidebar@0.37.0 --registry=https://registry.npmjs.org --ignore-scripts --pack-destination .scratch --silent --fetch-retries=1
tar -xf .scratch/dsh-better-sidebar-0.37.0.tgz -C .scratch/sidebar037
$env:SIDEBAR_PACKAGE_DIR=(Resolve-Path .scratch/sidebar037/package).Path
npm run test:client
```

附加本地验证使用未纳入包的临时只读校验器，命令为 `node --import tsx/esm --import ./.scratch/protocol.mjs --test tests/integration/mesh/sota-mesh-v2-e2e.test.ts`。校验器通过 `git show e5ad349:src/mesh/mission-control-protocol.ts` 读取冻结 schema，对 NativeRun.snapshot 的实际返回值运行 safeParse。18 项集成测试通过，采集到 18 份快照，0 份无效。该协议文件从 `e5ad349` 到 `69c55e6` 无差异。

`npm pack --ignore-scripts --dry-run --json` 的文件列表通过断言，包含预设 JS、声明、v2 conformance 两个文件和 Cordis patch。构建后用 Node ESM 导入 `dsh-atn/mesh` 与 `dsh-atn/conformance/mesh/v2` 成功，返回 9 个 conformance 项。未发布包。
