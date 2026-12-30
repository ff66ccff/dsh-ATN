# dsh-ATN Autonomous Mesh 主控交接

## 0. 主控续作现场（2026-12-26 20:34 +08，主线 `70d1c49` 合并后）

- **用户连续授权 Astra 自主推进；生产 Mesh 仍关闭。** 第三阶段由新的 Flash solo-cell 长线程和既有 rc.5 回移线程完成，主控逐 diff 审查并集成。真实模型、付费 alias、日用 Profile 和 T6 均未调用。
- **完整 Flash solo-one cell 已集成。** `feat/mesh-astra-solo-cell@c2e96ac`（主线快进到该提交，随后 `70d1c49` 合并 rc.5 实验）。默认 `runFlashSoloOne` 保留未评分首动作；显式 `mode:'cell'` 支持串行/并行读取、拒绝不可见引用、UTF-8 字节计费、最终提交、60s 外部 r2、忙碌时收件、后续重读与覆盖提交、宿主 corpus 判分、取消/超时及共享八物理槽。红绿：`c482627→337fccb`，Desktop 四动作烟测 `d49b09e→1d60fa0`，解析期跨截止边界 `0e7d8ca→89348bc`。主树独立：typecheck/build 通过，新/既有定向 31/31，真实 Desktop 空 Profile 内存适配器完成 read→read→read→submit，宿主 success、284 字节、4 请求/1 提交、usage 16+8、网络/工具/重试均 0；成本固定 null。Astra 复跑 Mesh 全量 449 通过、1 环境跳过、0 失败。
- **rc.5 私有回移候选已作为实验集成。** `feat/mesh-astra-dsh03-backport@8f76d1b` 由主线合并 `70d1c49` 带入同源适配和候选生成器；根 package/lock 仍是 0.4。`src/runtime.ts` 以同 SDK 捕获对象是否自有 `execHosts` 配对写入方式，不按函数长度/版本/any 猜；0.4 原行为不变，rc.5 本机委派可继承三条策略，rc.5 不支持远端执行宿主时在 custody 批准后、分配节点/建 Agent 前以 `exec-host-unavailable` 原子拒绝。
- **rc.5 回移实测范围。** 私有候选 `dsh-atn@1.0.0-rc5-backport.0` 普通三包安装 `npm ls` 0、无豁免 Profile 启动五目标行、10/10 服务端入口可导入；rc.5 新委派 6/6，0.4 本机策略、旧远端、固定字节/信息边界与 custody conformance 在主树独立复跑 43 通过、6 个 opt-in rc.5 明示跳过，typecheck/build 通过；Mesh custody 四文件 39/39。rc.5 完整类型仍需单独 `agent/request-error` 测试补丁；原远端委派断言在 rc.5 保留失败，不把私有候选写成正式发布或完整 0.4 等价。
- **固定上游。** DSH `origin/master` / npm `alpha` = `22f5e5ba5fe4990824a6d5101e75d752763d9ac0` / `0.4.0-alpha.2`（npm `latest` 仍为旧 `0.1.0-rc.6`）。Better Sidebar `origin/main`、`v0.36.0`、npm `0.36.0` = `3116c5f34f2a6d439efc7deca474c8474c7b0f9a`，源码与 npm 480 文件归一后一致。DSH `latest`/`next` 发布线为 `0.3.0-rc.5`，Git tag 记录 `42235f1263a2e7bd2e07617d27f498dcbb77a261`。
- **0.4 核心与 Sidebar 已集成。** `feat/mesh-astra-dsh04-fixes@46cb2ad` 修复 0.4 API：子会话委派主机、恢复/投影/重试、Native Team 官方 continuable 工具和累计创建名额。`feat/mesh-astra-sidebar-036@f4e08ee` 将正式 peer 锁为 `0.36.0` 并验证真实声明图、四 tab、通知/注销/重挂与发布文件。主树复跑 typecheck/build/pack、29/29 legacy、106/106 宿主集成、172/172 客户端、`verify:sidebar` 均通过；固定字节 7,956 / 5,910 未变。
- **DSH alpha.2 真实离线 Profile 已补证。** `feat/mesh-astra-runtime-next@8eee2b0`（主线快进）用 Node 24.24.0、published CLI/app-boot/runtime 0.4.0-alpha.2 加载实际打包的 `dsh-atn`，退出 0；loaded/started bundles 含 dsh-base、dsh-web-app、dsh-atn，无 skip，6 个插件行均 fiber state 2，atn/sessions 服务存在。关闭 web-runtime 后仍有本地 TCP 监听，已如实记录；仅证明离线包启动，无模型调用。
- **Flash Desktop 离线接线基础。** `feat/mesh-astra-runtime-next@8eee2b0` 将真实 Desktop `runProfile`（自带 0.4.0-alpha.1/Node24.22.3）接到一次、无工具、零重试客户端，并贯通 digest 固定 manifest/catalog/taskbank 的首动作；第三阶段已把它扩展为上面的完整 cell。仍明确拒绝免费别名、N、M/C3。
- **rc.5 + Sidebar 0.36 联合矩阵已审计。** `feat/mesh-astra-dsh03-matrix-v2@92ecba0`（主线合并 `12fa80f`）实测 pair 普通安装 667 包、真实 Web Profile Sidebar ACTIVE、零豁免；加入当前 ATN 普通解析 ERESOLVE，legacy/force/临时精确豁免后即使 ACTIVE，rc.5 缺少 `execHosts`/`setHost` 且三参策略写入 0 条，委派测试 rc.5 0/2、0.4 对照 2/2。故当前主干只支持 DSH >=0.4.0-alpha.2；Sidebar0.36 对 DSH0.4 仍是上游声明不支持的矩阵，不能声称联合支持。
- **保留红灯与下一步。** 主树 alpha.1 宿主集成仍 50/59（T1 3、T2 2、T3 1、T4 3）。Flash 真实 `FREE_QUOTA` 429、真实 usage/费用、真实模型完整判分、N/M/C3、T6 仍未验证；Desktop 当前只有免费 alias，调度器正确拒绝。接真实模型前先只在隔离 Profile 只读确认精确 `dsh-opencode-go/deepseek-v4.1-flash` 可用及零重试/usage 契约。rc.5 下一代实验应决定是否接受“仅本机委派”的支持范围，并分别维护两版请求错误事件；不得把私有候选发布或混称稳定联合支持。
- **验证总额。** 第三阶段主树独立：typecheck/build、Flash 定向 31/31、完整串行 Desktop solo-cell 烟测成功、0.4 宿主/边界/custody 43 通过（6 opt-in skip）、Mesh custody 39/39、clean rc.5/backport 探针 3 通过/13 明示跳过；Astra 的 Mesh 全量 449 通过/1 环境跳过/0 失败已记录但主控未重复全量。详见 `docs/specs/autonomous-mesh/{runtime-next,dsh03-sidebar-matrix,dsh03-backport}.md` 与 `experiments/mesh/flash-compare/README.md`。
- **历史保留。** 更早的 Flash 客户端报告、Desktop `FREE_QUOTA` 两次新证据（`7ad9d73`、`6e6b221`）与 `774c629` 当时的 430 单测/无 Profile 状态均保留为历史快照；`12fa80f` 时 rc.5 仅有审计的结论也由 `dsh03-backport.md` 的私有实验补充，主干引擎门槛未改。

## 1. 当前总目标与验收标准

**生产 Mesh 保持关闭。** 交接基线为 `origin/feat/autonomous-mesh@662c32cd78845313483a831ab2a9ece13e536763`，主集成树 `E:\dsh-ATN`，快照时工作树干净并与远端同步。

目标是在 DeepSeek Harness 与 Better Sidebar 上做插件优先、少规则、强模型自主的 multi-agent network。宿主只强制不可让渡的授权/custody、外部副作用、硬预算与停止、可靠提交、观察边界；模型自主决定邀请、直联、任务板、协作拓扑与收敛。尽量把能力留在 `dsh-atn` 中间层，不把上游实验补丁变成默认依赖。

- 安全验收：T1–T5、AC1–AC8 与宿主硬门。任何越权、泄露、重复副作用、超硬限、停止后启动、整轮拒绝留痕或必测项缺证都阻止生产启用。
- 收益验收：T6 预先注册的等预算强模型留出集。M5 对 N/S 的反例通过率差双下界 >5pp、两项每成功成本比上界 ≤1.15、串行 M5−S ≥−3pp，且独立安全硬门全过。当前没有达到该验收。
- 主控职责：拆解、派发、审查 diff/报告、复跑证据、串行集成和推送；不要用线程自述替代本机真实测试，不要把模拟或 Lean 模型结论写成真实产品效果。

接手先执行只读核对：

```powershell
Set-Location E:\dsh-ATN
git fetch origin
git status --short --branch
git log -12 --oneline --decorate
git worktree list --porcelain
Get-Content -Raw AGENTS.md
```

## 2. 已完成改动与证据（主线 `662c32c`）

### 2.1 插件内核与宿主边界

- 设计与规格：`docs/specs/autonomous-mesh/{research,design,spec,tasks,review,theory}.md`；候选协议是 `query / contact / record`，五工具仅是候选可读 API。
- T1 原子拒绝反例与独立审查：`docs/specs/autonomous-mesh/{t1-admission,dsh-atomic-turn-review}.md`、`upstream-patches/dsh-atomic-turn*.patch`。当前插件层不能保证整轮无痕拒绝；原始流监听、持久事件、步数、`Error.cause` 等仍可留痕。上游补丁仅作最小宿主契约证据。
- T2 修复：`src/mesh/runtime.ts`、`tests/integration/mesh/{peers,recovery}.test.ts`、`t2-remediation-report.md`。统一正文/邀请受众、Actor root/run/generation/workspace/grantEpoch 绑定、精确 UTF-8 范围、取消、幂等与 provider 前历史检查。
- T3/生命周期/预算：`src/mesh/runtime.ts`、`src/mesh/ledger/index.ts`、`src/mesh/lifecycle/index.ts`、`tests/unit/mesh/{ledger,lifecycle}.test.ts`。commit 预留/回收/结算，unknown 保持占用，子树 stop 屏障与序列化启动。
- custody 与出站：`src/mesh/custody/{guard,plugin}.ts`、`src/runtime.ts::AtnRuntime.installMeshCustody`、`tests/integration/mesh/custody-plugin.test.ts`、`docs/specs/autonomous-mesh/egress-map-report.md`。真实 `llm/stream` 中间件检查历史、provider 与完整响应；不声称能回滚宿主生命周期事件。
- T4 Team：`src/mesh/dsh/team.ts`、`tests/integration/mesh/team.test.ts`、`t4-report.md`。按调用者过滤、CAS 绑定授权快照。
- 协议与一致性：`src/mesh/protocol/*`、`src/mesh/command-core.ts`、`conformance/mesh/*`、`docs/specs/autonomous-mesh/protocol-wire.md`。
- 回执/WAL/计量/事件：`src/mesh/{receipts,receipt-wal,context-meter,events}.ts` 及对应单元测试。
- T5 服务、UI、Sidebar：`src/mesh/{observer,observer-schema,observer-protocol}.ts`、`src/client/mesh/*`、`docs/specs/autonomous-mesh/{t5-report,observer-service-report,t5-ui-remote}.md`。0.36 仅隔离实验适配，正式 Sidebar 白名单仍是 `0.34.0-alpha.3`。
- 历史/停止上游原型：`docs/specs/autonomous-mesh/{dsh-history-authorization-poc,dsh-stop-barrier-poc}.md` 与 `upstream-patches/dsh-history-authorization.patch`、`dsh-stop-barrier.patch`。仅本地实验证据，未加载生产。

### 2.2 真实 Astra 探索性 pilot 与传输

- 两次真实实跑均使用 `ccs-pirte-copy/gpt-6.3-astra`、`reasoning=max`、全局并发 8；模型由 Codex CLI transport 以独立无工具只读临时目录调用。两批分开运行，均显式 `waiver=unpriced-unlimited`，费用 `null`。
- [solo-one 报告](docs/specs/autonomous-mesh/astra-live-pilot-01.md)：10/12 成功（83.3%），78 次请求，已计量 857,017 token，未计量 0；2 个反例题用尽每格 8 次请求。串行 3/3、并行 3/3、反例 4/6。
- [双臂报告](docs/specs/autonomous-mesh/astra-live-pilot-02-both-arms.md)：solo-batch 11/12 成功（91.7%），61 次请求，已计量 550,411 token，未计量 1；串行 2/3、并行 3/3、反例 6/6。solo-batch 的串行 seed 47 第二请求 120,008ms 超时，终态 timeout/deadline、`overruns=1`，该请求无 usage。
- 12 对中 9 对双方成功、2 对仅 batch 成功、1 对仅 one 成功。batch 少 17 请求、已知已计量 token 少 306,606，但有一请求未计量，真实总量差未知；样本只有 4 题/3 模板簇，不能作统计显著、成本或 T6 retain 结论。
- 归档在忽略目录 `E:\dsh-ATN\.artifacts\mesh\astra-live-solo-one-c8-01-results` 与 `astra-live-solo-batch-c8-01-results`。`report.json` 为检查后摘要；binding/taskbank/plan 摘要保存在报告内。
- `experiments/mesh/codex-astra-transport.ts`：CLI transport，默认共享并发槽 8，固定 Astra/max，实测原始 probe 输入 3,486、输出 7、耗時 3.532s；之前 CLI 路径原始 probe 输入 8,438、输出 7、约 5.661s。各仅一次，只作描述。超时/取消时关闭继承 stdio，修复了辅助进程持有管道导致 CLI 不退出。
- `experiments/mesh/raw-responses-transport.ts` 已真实 probe HTTP 200（见 `raw-responses-live-probe.md`），支持无 tools 的 raw Responses SSE。`astra-pilot/run.ts --transport raw` 可显式接入，默认仍是 CLI。
- `experiments/mesh/astra-pilot/v2-profile.ts` 提供显式 `--profile v2`：requests 32、requestMs 300000、cellMs 900000、并发 8、`unpriced-unlimited`，保留实际 usage 记录且 cost=null。v1 冻结文件与既有结果未修改。
- `experiments/mesh/arm-m.ts` / `arm-m-live.ts` 提供 benchmark-only C3/M 原型；真实 raw SSE 仅 fake fetch 集成，成员/板/消息仍为内存宿主，不具备真实 M 成绩。N/P 只有离线工具面探针；真实 N/P/M benchmark 均未完成。

### 2.3 Lean 4 比较模型

- `formal/Mesh/Comparison.lean` + `docs/specs/autonomous-mesh/comparison-theory.md`。新增 20 条显式定理；项目共 104 条显式定理、Audit 共 1,042 个声明。
- `lake build`、`lake env leanchecker --fresh --verbose Mesh`、`lake env lean -DautoImplicit=false -DwarningAsError=true Mesh/Comparison.lean`、`lake env lean -DwarningAsError=true Audit.lean` 均通过；无 sorry/自定义公理，仅 `propext / Classical.choice / Quot.sound`。
- 条件性结论：相同有效直联下 C3、DSH Team、Claude agent teams 最少都只需 1 次单播；按需邀请收益取决于需求揭晓和成员不可替代性；授权过滤后的共享板也可满足模型内隔离；版本读取/预算依赖宿主最终生效点复核。
- 这些不是对真实厂商实现或任务成功率的实测证明。Claude `ultracode` 与 agent teams 分开建模，Antigravity Swarm/verifier 仅按公开文档抽象；未知内部行为不得臆造。

### 2.4 DeepSeek Flash 基础设施与 Desktop 实测

- 实时目录已确认 `deepseek-v4.1-flash` 可见，参考价：输入 $0.15/M、输出 $0.60/M、缓存读 $0.003/M、缓存写 $0。价目必须带 checkedAt/source，不当作订阅账单。
- `experiments/mesh/flash-pilot.ts`：隔离 `DSH_HOME` + `LlmRuntime` + OpenCode Go 插件的一次工具禁用 smoke；当前 CLI 独立环境无 `OPENCODE_API_KEY` 时派发 0。
- `experiments/mesh/flash-compare/{protocol.ts,cli.ts,README.md}` 冻结私有配对协议；`experiments/mesh/{flash-compare-runner,provider-usage,flash-cost-ledger}.ts` 提供显式 Flash route、DSH usage 映射、恢复、精确整数微美元 ledger。Flash 结果不能与 Astra 混用，`costClaimsAllowed=false` 时禁止成本保留主张。
- **正确 Desktop 路径已打通。** [Desktop 运行时验证结果](experiments/results/desktop-flash-runtime-validation-20261226.json) 与脚本 `experiments/desktop-flash-runtime-validation.mjs`：在 `E:\dsh-ATN-desktop-flash-run` 的 scratch Profile `desktop-flash` 中安装了当前 `dsh-atn@1.0.0-alpha.1`，真实 `runProfile` startedBundles 含 `dsh-atn`、`dsh-opencode-go`、`dsh-better-sidebar`。
- Desktop 运行时实际映射为包 `dsh-opencode-go`、运行时 provider `dsh-opencode-free`、模型 `deepseek-v4.1-flash-free`；只发 1 次 `maxTokens=32`、30s、无工具无重试请求，返回 `finish.error=FREE_QUOTA`、status 429，无文本/usage。源 `C:\Users\66ccff\.dsh\profiles\desktop` 前后树哈希相同（12 文件，SHA `22912fcc...`）。
- **不要手工解密或注入凭据。** Desktop/DSH 自己用存储凭据服务即可；从 scratch Profile 直接调用真实 provider。前序尝试 DPAPI 解密后再子进程注入被自动审批 `blocked by policy`，未执行 POST；那是已废弃绕路。

## 3. 已运行验证与真实失败点

Windows，Node 24.19.0；最新完整验证在 `e0525ab`，其后只有文档与 Desktop 脱敏验证脚本/JSON：

- Mesh unit：425/426 通过、0 fail、1 skip（`node --import tsx/esm --test "tests/unit/mesh/*.test.ts"`）。
- Flash/live-runner 定向：48/48；verify runner 自测 3/3；legacy fixed-context + information-boundary 29/29。
- 客户端：170/172 通过、0 fail、2 skip（缺 Sidebar 0.36 检出条件）。
- `npm run typecheck`、`npm run build`、`git diff --check`：通过。Desktop 新脚本另做 `node --check`。
- Mesh 集成含 conformance：169/178，退出 1；9 个稳定宿主红灯。T2 父级结算有间歇性（有时 10 fail），任何偶尔通过都不能当撤权保护证据。

保留红灯：

| 切片 | 失败 | 真实含义 |
|---|---|---|
| T1 admission 3 项 | 未读正文、工具引用、组合响应 | DSH 在整轮裁决前已写 turn/inbox/pre-step/message/request/step/stream；插件层不能回滚 |
| T2 stable 2 项 | 未读发送留痕；冷恢复撤权仍入箱 | 需宿主最终追加前同步复核与原子提交 |
| T2 波动 1 项 | 父级结算正文可能进入 inbox | 夹具未强制撤权/等待投递；需固定时序或宿主 pre-insert 钩子 |
| T3 1 项 | 迟到 `wake()` 仍启动根请求 | H07 补丁仅在隔离上游验证，生产未加载 |
| T4 3 项 | 异步查人后关板仍追加；关板投影/缓存仍含正文；模型历史重放 | 需最终追加、缓存/恢复投影及历史重放的服务端过滤 |

仍未验证/未完成：真实 Flash 成功输出与 usage（429），DSH 原生 Team N 的真实 Flash 成绩，真实 M/C3 成绩，独立留出集，真实付费/订阅计费，强模型 T6 收益，断电/强杀恢复，生产 Sidebar 激活。`npm test` 全量受历史归档/环境与已知宿主红灯影响，不能宣称全绿。

## 4. 未完成事项与第一步

**第一步指令：** 先做只读现场核对，再决定是否继续真实推理；不要立即补开一批线程。

1. **Flash 成功调用。** 读 `experiments/results/desktop-flash-runtime-validation-20261226.json` 与 `experiments/desktop-flash-runtime-validation.mjs`。运行时把 `dsh-opencode-go/deepseek-v4.1-flash` 映射为 `dsh-opencode-free/deepseek-v4.1-flash-free`，`FREE_QUOTA` 429 是当前唯一真实模型阻塞。等账号/提供方额度恢复后，只在新的 report path（设置 `DSH_FLASH_REPORT`）重跑一次该验证，不能覆盖历史 JSON，不重试风暴。若 UI/目录出现真实付费 alias，需以运行时证据记录其 provider/model，不从包名猜。
2. **Flash 对照真实跑。** `flash-compare` 题包、runner、ledger 已合入；下一步把 Desktop `runProfile` 的真实 `LlmRuntime` 与这些协议对接，先跑有界的 solo-one，再实现/运行真实 DSH Native Team N 与 benchmark-only M/C3。M 的内存 host 目前不能冒充真实 DSH；必须逐项记录模型、工具、通信、usage、隔离和隐藏判分。
3. **host-probes pending。** `E:\dsh-ATN-host-probes` 的 `feat/mesh-host-probes-rebalance@4a19dc9` 尚未合入。此前摘入主树时 `tests/unit/mesh-host-probes.test.mjs` 仅 2/4 且 root typecheck 新增 5 个宿主 API/缺包错误，已撤回。需要先保留现场，用当前 DSH/Node 版本修清兼容再评估；不要改弱原断言。
4. **最终收口。** 每片完成后：保留 red/green SHA；复跑相关定向、旧固定字节/信息边界、typecheck/build/diff；仅主线集成人写 `E:\dsh-ATN`；普通 push，不强推、不直推 main。

### 线程与调度现场

- 当前交接时没有必须继续运行的 worker。最近真实 Desktop 验证线程 `01a2b16f-f5f4-71a3-a903-b9ec5223e843` 已完成；根 HANDOFF 文档线程 `01a2afde-3359-78e2-bb04-fad4ab32ff91` 已完成。实时状态以 `list_threads` / `read_thread` 为准。
- 仅允许派发 `ccs-pirte-copy/gpt-6.3-astra`；用户明确要求强实验用 `max`。不派 `ccs-pirten` 或其他模型，不让 worker 再派生子代理。
- 用户说明当前提供方并发可到 16，但此前大量短线程触发 429，且有线程因用户交互/系统指令/工具交互不足导致评分下降。**不要刷线程、不要空消息养号、不要复用已到 100 轮或接近上限的会话。** 优先 1–2 个长生命周期、完整工作包的真实线程；每包必须包含角色/系统约束、实际多次工具调用/返回、验证、提交和最终答复。
- 单会话硬上限 100 次模型调用、250K 输入、无自动压缩。到约 70 轮开始收束，78–80 轮写局部交接并停；禁止撞到 100 才转交。若必须新线程，需用户授权且完整重述上下文，不能仅发一句模糊任务。
- 不要信任 sidebar `idle/notLoaded/systemError` 当验收；以 worktree diff、commit、真实测试输出为准。
- 历史线程 IDs 仅用于追查，不代表可继续使用：原始技术 worker（transport/runner/audit/protocol 等）多数已耗尽或接近耗尽；不要复用。旧分支可能已摘入主线，按 `git log --cherry-pick --left-right` 判断，不重复合入。

### 特殊环境/隔离

- scratch Desktop 现场：`E:\dsh-ATN-desktop-flash-run\.tmp\desktop-flash\home`（忽略目录）。脚本和结果已在主线 `662c32c`；若 scratch 清理则需从只读 Desktop profile 重新隔离安装，不能直接改日用 Profile。
- `git worktree list` 中有一个路径显示为 `E:/[密钥]` 的旧 credential-smoke worktree/branch `feat/mesh-flash-credential-smoke@6925a93`。不要递归打印其中配置/秘密，不合并该实验；先只列非敏感元数据，若清理需确认绝对路径且不触碰真实 Desktop Profile。
- 大量 `.artifact`、依赖目录被忽略；不要试图提交 node_modules、scratch secret、隐藏 oracle、私 seed 或原始模型私密数据。

## 5. 关键约束、已排雷结论与沟通口径

- **插件优先。** 输入/输出绑定、材料范围、custody、预算、停止、回执、自有观察和 Sidebar 适配优先放插件中间层；原生不可控出口服务端关闭。只有最终追加、原子发布、停止屏障等无法由插件保证的语义才要求宿主契约。
- **不能夸大。** Lean 是带假设的协议性质；stub/模拟/单次 probe/单个便宜模型结果都不能证明超过 Claude Code UltraCode/agent teams、Antigravity Swarm 或 DSH Agent Team。真实性能必须同模型、同题、同预算、完整计价、独立留出集和独立安全门。
- **真实成功与失败都要保留。** Astra 已跑数据不能删除失败格；Flash 429、unmetered=1、T2 flake、上游原型未加载、Sidebar 0.36 未真实生产启用都要保留。
- **凭据纪律。** 不输出、读取到报告或提交任何 key/token；不使用 DPAPI 解密绕路。真实 Desktop 集成让 DSH 自己读取存储凭据；源 Profile 哈希前后必须一致。
- **红灯先行，不改历史。** 行为改动先提交失败测试；不得修改历史报告、实验归档、期望值或跳过失败来绿化。缺依赖/工具环境不算行为红灯。
- **Legacy 兼容。** 旧 ATN 固定 8 工具上下文 7,956 字节（schema 6,119 + 规则 1,837），substrate-off 5,910；模型工具面变化须跑闸门。CCE/VAF/旧 ATN 是 legacy WIP，与 autonomous-mesh draft 分开陈述。
- **回退。** 每个切片独立提交并普通 push；旧 CCE/VAF 备份 `origin/codex/wip-legacy-cce-vaf-20261225@69e96ff`。主树当前 `662c32c` 可直接回退到 `3a06562`/`e0525ab` 等已验证 checkpoint。
