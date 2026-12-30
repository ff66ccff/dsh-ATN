Status: draft (2026-12-30)

# Mesh v2 上游兼容性实测

**结论**　DSH 0.4.1-alpha.1 和 Better Sidebar 0.37.0 的定向适配通过。生产 Mesh 继续关闭。整轮原子拒绝、撤权、停机及 Team 隔离仍有宿主失败。全量测试未通过。

## 版本与范围

- 基线 `779372f`，分支 `feat/sota-mesh-v2-upstream`。首轮红灯 `efdafd5`，适配 `65c06e6`，启动复现 `eb98eba`。
- Harness `c66d0951286d8351e85186dc50d660ae2703ba4c`，Sidebar `ede7f7dc2fe9ea822af932f53b7f925e0de3c03d`。两个目标版本均由 npm 查询确认。安装使用发布包，未在上游目录构建。
- Windows，工作树内 Node v24.22.3，npm 11.17.0。Node 范围 `^24.22.3 || >=26.13.1`，DSH 范围 `>=0.4.1-alpha.1 <0.5.0`。根和 Mesh 夹具锁定 DSH 0.4.1-alpha.1、Cordis 4.3.1-alpha.1，根使用 Schemastery 3.21.1-alpha.1 和 Cordis 插件 1.3.1-alpha.1。修正开发工具遗留 peer 覆盖。测试从根 node_modules 解析，未另装嵌套副本。
- Sidebar 保持精确可选 peer。使用 `dsh-better-sidebar/client/service` 的类型投影。校验真实源码声明与 npm 包声明，两者 SHA-256 一致。校验器拒绝未审版本、错误导出、未解析类型及异步清理。jsdom 覆盖四个页签、重复注册、混合会话、切换、释放和重挂。Sidebar 的 npm peer 范围未显式纳入这组 alpha，未验证同一 Profile 的 npm 自动解算、启动或真实模型。
- ATN 的 `MessageSourceMap` 合并到 `@deepseek-ai/dsh-llm/types`。未发现生产代码调用旧 `recompose()` 或旧点号关联服务。保留现有声明式 preset、挂载和继承路径。真实夹具用 `agentPresets.register()`、`select()` 和 `connection:authentication`。Web 默认 ptc，须明确选定目标预设。未新增生产 Mesh 入口。
- `src/mesh/observer.ts` 在读取前及序列化前通过 `sessions.get()` 和 `agentPresets.presetForSession()` 复核同一活动会话，继续检查工作区、授权、登录代次及来源。预设切出返回 null。菜单 `available()` 仅控制可选性。
- 晚装 sessionData 时，驱动注册 model、inbox、admitting 投影后才安装工厂。嵌入式宿主曾在此之前创建 Agent。插件初始化现在等待同一父上下文中已启动的 AgentLoop fiber。启动复现及四组相关回归通过。实验文件、历史报告、T1–T4 行为断言及工具面未改。

## 宿主桥接 API

包根导出 `createHostBridge(ctx)` 和 `HostCapabilityReport`，实现见 `src/mesh/dsh/host-bridge.ts`。只读 `capabilities` 描述锁定版本的 API 支持，当前作用域仍须提供相关服务。

| Tier A 接口 | 原生生效边界 |
| --- | --- |
| `onPreStep` | 可在 step/start 之前拒绝。turn/start 和领信可能已经发生 |
| `onModelStream` | 拦截 llm/stream 的异步块。不能撤销已记步骤 |
| `onPreTool` | 允许、拒绝、取消或请求批准。无批准服务时 ask 拒绝。tool/call 可能已写入 |
| `onPostTool` | 阻断或替换结果。工具体副作用已发生 |
| `appendBatch(session, inputs)` | 原生 Session.append 先校验同一会话整批。持久化另需 flush |
| `registerProjection` | 保留 sessionProjections.register 的 ProjectionDefinition 重载和异步句柄 |
| `mountControls` | 挂载 TypertRemoteService，返回 Cordis fiber。服务自行声明 @Remote、资源和调用检查 |
| `subagents`、`agentTeams` | 当前作用域的 SubagentRuntime、TeamService，未加载时可缺省 |

四个监听接口返回独立 disposer。Tier B 明确返回 `wholeTurnAtomicRollback: false`，`unsupported` 包含 H01–H09。整轮一次提交、统一出口、全树工作区绑定、撤权和受理同步、历史重授权、全树硬限额、停止后封锁、本机登录证明、原生观察过滤均不能由本桥保证。

## 命令与结果

在专用工作树根运行。临时目录指向工作树内 .scratch。基线安装曾因旧版本覆盖冲突使用 --legacy-peer-deps，最终安装未使用该选项。

```powershell
npm view '@deepseek-ai/dsh-agent@0.4.1-alpha.1' version --registry=https://registry.npmjs.org --fetch-retries=1 --fetch-timeout=12000
# 0.4.1-alpha.1
npm view 'dsh-better-sidebar@0.37.0' version --registry=https://registry.npmjs.org --fetch-retries=1 --fetch-timeout=12000
# 0.37.0
npm ci --ignore-scripts --loglevel=error
# added 187 packages in 17s
$env:SIDEBAR_PACKAGE_DIR='E:\dsh-ATN\upstream\DSH-better-sidebar'
```

以下三条命令退出码均为 0。

```text
npm run typecheck
> dsh-atn@1.0.0-alpha.1 typecheck
> tsc -p tsconfig.json --noEmit && tsc -p tsconfig.client-test.json

npm run build
> dsh-atn@1.0.0-alpha.1 build
> node scripts/clean-build.mjs && tsc -p tsconfig.build.json && node scripts/build-client.mjs

  lib\client.js  577.1kb
Done in 713ms

npm run verify:sidebar
> dsh-atn@1.0.0-alpha.1 verify:sidebar
> node scripts/verify-sidebar-contract.mjs && node scripts/verify-sidebar-registry.mjs

{
  "package": "dsh-better-sidebar",
  "version": "0.37.0",
  "declarationBasis": "compiled-upstream-source",
  "declarationSha256": "294b28ac49d3d2ba2c33be8bb4d460e350bb96f775a91a3e006724cca6e13d9d",
  "consumerDescriptorAssignableToPublished": true,
  "consumerKeysExistInPublished": true,
  "consumerPropsAcceptPublishedProps": true,
  "consumerPropKeysExistInPublished": true,
  "consumerRegistrationCompatible": true,
  "availableSignatureChecked": true,
  "scope": "Public tab and registration types only; not whole-provider or host activation."
}
SIDEBAR_REAL_REGISTRY {"version":"0.37.0","registered":true,"tabIds":["atn-network","cce-mesh","vaf-control-plane","dsh-atn:mesh"],"duplicateRejected":true,"disposed":true,"remounted":true,"presetGating":true,"mixedSessions":true,"registryNotifications":true,"bottomOnly":false,"rpcCalls":0,"modelCalls":0,"implementationBasis":"provider src/client/service.ts and src/client/shell/state.ts","hostUi":"fixture-only; not rendered","hostActivation":"not-tested-by-this-check"}
```

另将 `npm pack dsh-better-sidebar@0.37.0 --ignore-scripts --pack-destination .scratch --silent` 的产物解压，设置 `$env:SIDEBAR_PACKAGE_DIR=(Resolve-Path .scratch/sidebar037/package).Path` 后复跑 `npm run verify:sidebar`，退出 0，declarationBasis 为 published。注册检查使用包内源码。构建产物联测使用真实 Connection、Gateway 与夹具授权。

### 分组测试

下表取 Node 输出的计数，分组存在重叠，不能累加。八工具实测 6,119 B schema 加 1,837 B 规则共 7,956 B。关闭 substrate 为 5,910 B。OUTBOUND_CHANNELS 实测 14 项。

| 命令 | tests | pass | fail | skipped | cancelled | exit |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `node --import tsx/esm --test tests/integration/fixed-context.test.ts` | 2 | 2 | 0 | 0 | 0 | 0 |
| `node --import tsx/esm --test tests/integration/information-boundary.test.ts` | 27 | 27 | 0 | 0 | 0 | 0 |
| `node --import tsx/esm --test tests/unit/information-boundary-inventory.test.ts` | 3 | 3 | 0 | 0 | 0 | 0 |
| `node --import tsx/esm --test "tests/unit/mesh/custody*.test.ts"` | 23 | 23 | 0 | 0 | 0 | 0 |
| `node --import tsx/esm --test tests/integration/mesh/custody-plugin.test.ts tests/integration/custody-conformance.test.ts` | 18 | 18 | 0 | 0 | 0 | 0 |
| `node --import tsx/esm --test tests/integration/cce/dsh-adapter.test.ts tests/integration/vaf/dsh-adapter.test.ts` | 52 | 52 | 0 | 0 | 0 | 0 |
| `node --import tsx/esm --test tests/integration/preset.test.ts tests/unit/harness-adaptation.test.ts` | 9 | 9 | 0 | 0 | 0 | 0 |
| `node --import tsx/esm --test tests/integration/mesh/host-bridge.test.ts` | 8 | 8 | 0 | 0 | 0 | 0 |
| `node --import tsx/esm --test "tests/integration/mesh/observer*.test.ts"` | 46 | 46 | 0 | 0 | 0 | 0 |
| `node --import tsx/esm --test tests/integration/mesh/admission.test.ts` | 4 | 1 | 3 | 0 | 0 | 1 |
| `node --import tsx/esm --test tests/integration/mesh/peers.test.ts tests/integration/mesh/recovery.test.ts` | 24 | 21 | 3 | 0 | 0 | 1 |
| `node --import tsx/esm --test tests/integration/mesh/limits.test.ts tests/integration/mesh/stop.test.ts` | 13 | 12 | 1 | 0 | 0 | 1 |
| `node --import tsx/esm --test tests/integration/mesh/team.test.ts` | 18 | 15 | 3 | 0 | 0 | 1 |
| `node --import tsx/esm --test tests/unit/latest-upstream-compatibility.test.mjs tests/unit/sidebar-037.test.ts tests/unit/sidebar-contract.test.ts` | 9 | 9 | 0 | 0 | 0 | 0 |
| `node --import tsx/esm --test tests/integration/mesh-conformance.test.ts` | 33 | 33 | 0 | 0 | 0 | 0 |
| `node --import tsx/esm --test tests/integration/mesh/observer-bundle.smoke.mjs` | 1 | 1 | 0 | 0 | 0 | 0 |
| `npm run test:client` | 172 | 172 | 0 | 0 | 0 | 0 |
| `node --test .artifacts/tests-client/mesh-sidebar.test.mjs .artifacts/tests-client/mesh-sidebar-t5.test.mjs` | 50 | 50 | 0 | 0 | 0 | 0 |
| `npm test` | 1979 | 1963 | 14 | 2 | 0 | 1 |
| 独立复跑 `node --import tsx/esm --test tests/integration/mesh/peers.test.ts tests/integration/mesh/recovery.test.ts` | 24 | 22 | 2 | 0 | 0 | 1 |
| 独立复跑 `node --import tsx/esm --test "tests/integration/mesh/observer*.test.ts"` | 46 | 46 | 0 | 0 | 0 | 0 |

### 失败与复跑

- 最后一次完整分组中 T1–T4 合计 49/59。T1 的文字与参数组合、纯文字、纯参数三例仍有副作用。T2 的未读发送原子性、冷恢复撤权、父级结算三例失败。T3 停止后迟到唤醒仍可能产生新工作。T4 在追加前开关复核、禁用后的投影缓存和历史重放处失败。
- 首轮分组 T2 为 22/24，父级结算用例当时通过。末轮分组和全量运行均出现该失败，保留为不稳定项。全量另有一项 T5 RPC 到侧栏的撤权 UI 用例失败，观察器分组 46/46 通过。未将单独通过视为消除全量失败。
- `npm test` 的服务端阶段退出 1。除上述十项 T1–T4 及一项 T5 外，另有三项 claims-audit 失败。未改写历史声明或断言。客户端因脚本短路单独运行。分组、全量及复跑各自独立记录。
