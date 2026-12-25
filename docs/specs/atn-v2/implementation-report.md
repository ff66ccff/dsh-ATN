# T-9 客户端控制面独立验收报告

- 日期：2026-12-09
- 共享任务：task-54
- 评审者：t9-final-review（独立只读代码评审；仅授权撰写本文件）
- 分支 / HEAD：greenfield-cce-mesh / 246fcc43c23ae289a42beeaed8779fa18497cd4e
- 包版本：dsh-atn 1.0.0-alpha.1
- 声明宿主：DSH 0.2.3-alpha.4
- 当前运行 GUI：DSH 0.2.2-rc.5

## 结论

**REJECT。**

类型检查、客户端测试、构建、打包验证、打包验证器自测和 Sidebar 契约均通过；但 T-9 不能验收：

1. **P0**：VAF 客户端直接把宿主 Session projection 当作观察权威，该 projection 没有 VAF owner 校验且默认进入 Session summary，非 owner 在拥有普通 Session 读权限时可绕过 owner-only Remote 边界取得 VAF 快照。
2. **P1**：真实非 owner 拒绝码 unknown-resource 未被客户端识别为拒绝，已缓存数据可能保留或重新显示；读取 readiness/staleness 切换也存在竞态。
3. **P1**：要求的 npm run test:vaf 与 npm test 在本机没有终止；已定位到环境测试对 Python 使用无超时 spawnSync，本地 venv Python 导入 pandas/pyarrow 不返回。除文档允许的历史归档失配外，又增加了验收命令不终止的问题。
4. **P1 证据缺口**：没有真实 DSH 0.2.3-alpha.4 Profile/GUI composition/mount、action round-trip、session switch、disconnect、HMR 与真实 Better Sidebar host activation 证据。rc.5 GUI 不能替代 alpha.4。

因此不能使用 ACCEPT，也不能降级为 AUTOMATED ACCEPT WITH GUI SMOKE PENDING。

## 评审范围与方法

已阅读：

- [AGENTS.md](<../../../AGENTS.md>)
- [spec.md](<spec.md>)、[design.md](<design.md>)、[tasks.md](<tasks.md>)、[handoff.md](<handoff.md>)
- task-48 宿主兼容性结论（完整结论由 t9-host-compat 返回；未单独落盘）
- 完整 [src/client/vaf/**](<../../../src/client/vaf/>)
- 共享集成：[src/client/index.tsx](<../../../src/client/index.tsx>)、[src/client/styles.ts](<../../../src/client/styles.ts>)、[scripts/test-client.mjs](<../../../scripts/test-client.mjs>)、[scripts/verify-sidebar-registry.mjs](<../../../scripts/verify-sidebar-registry.mjs>)、[scripts/build-client.mjs](<../../../scripts/build-client.mjs>)、[scripts/sidebar-compatibility.mjs](<../../../scripts/sidebar-compatibility.mjs>)、[cordis.patch.yml](<../../../cordis.patch.yml>)、[package.json](<../../../package.json>)
- 相关客户端测试、VAF Remote owner 测试、宿主 projection/RemoteAccess 实现和 Better Sidebar 包导出

按 ff-review 分为 Spec & Architecture 与 State, Security, Reliability & UX 两个独立只读视角复核。未修改代码、未提交、未启动替代服务器、未访问凭据。

## 宿主兼容性结论

- 目标 alpha.4 CLI 已存在于 [.artifacts/dsh-cli/node_modules/@deepseek-ai/dsh/package.json:2–4](<../../../.artifacts/dsh-cli/node_modules/@deepseek-ai/dsh/package.json#L2-L4>)；当前桌面运行时为 [0.2.2-rc.5](<D:/DeepSeekDesktop/resources/app.asar/dsh/package.json#L2-L13>)。包声明 [engines.dsh >=0.2.3-alpha.4](<../../../package.json#L8-L10>)。
- useProjection、projectionsBySession、refreshProjections、header slot、locale 与 HMR effect 生命周期在 alpha.4 契约上可用；raw Connection RPC 是当前最安全的 VAF Remote 路径。
- Better Sidebar 0.34.0-alpha.3 静态导入 @deepseek-ai/dsh-session/surface（[sidechat-core.ts:26](<../../../.artifacts/sidebar-package/package/src/sidechat-core.ts#L26>)），但 alpha.4 的 dsh-session exports 没有 ./surface（[package.json:16–27](<../../../.artifacts/dsh-cli/node_modules/@deepseek-ai/dsh-session/package.json#L16-L27>)）。rc.5 虽有 ./surface，但 rc.5 不在本包支持范围内。
- HMR 的“回滚”是失败时不保留部分注册、卸载后干净重挂；宿主不会在 teardown 后恢复旧代码。

## 精确命令结果

| 顺序 | 命令 | 结果 |
|---|---|---|
| 1 | npm run typecheck | ✅ exit 0；tsc + client-test tsconfig 通过 |
| 2 | npm run test:vaf | ❌ 未正常完成。首次运行 180s 后转为后台，约 12 分钟无最终摘要后停止；清理子进程后再次精确运行仍在 600s 外层预算内未返回。隔离结果见下 |
| 3 | npm run test:client | ✅ exit 0；126/126 通过 |
| 4 | npm run build | ✅ exit 0；lib/client.js 565.1 kb |
| 5 | npm run verify:packaged | ✅ exit 0；13/13 CCE、44 VAF members、4 VAF tool members |
| 6 | npm run test:verify-packaged | ✅ exit 0；7/7 通过 |
| 7 | SIDEBAR_PACKAGE_DIR=.artifacts/sidebar-package/package npm run verify:sidebar | ✅ exit 0；0.34.0-alpha.3 契约通过，registry 注册 atn-network、cce-mesh、vaf-control-plane 三 tab；输出明确 hostUi=fixture-only; not rendered、hostActivation=not-tested-by-this-check |
| 8 | npm test | ❌ 未正常完成。跟踪运行超过 20 分钟无最终摘要后停止；输出已出现文档允许的历史归档失配，但因环境测试不终止，客户端阶段未到达 |

### test:vaf 隔离诊断

- VAF unit：214/214 通过。
- VAF integration：230/230 通过。
- swebench-cli：13/13 通过。
- swebench-manifest：5/5 通过。
- swebench-harness：21/21 通过，duration_ms 66300.8129。
- swebench-budget：4/4 通过。
- swebench-environment：单独运行也不终止；观察到 venv Python 与 D:\Python\python.exe 子进程持续不退出，随后停止。

根因证据：[`tests/integration/vaf-bench/swebench-environment.test.ts`:12](<../../../tests/integration/vaf-bench/swebench-environment.test.ts#L12>) 与 [`:19`](<../../../tests/integration/vaf-bench/swebench-environment.test.ts#L19>) 对 Python 使用无 timeout 的 spawnSync；本地 Python 导入 pandas/pyarrow 未返回，测试调用无法进入 skip 或失败路径。

### npm test 历史例外复核

单独运行 `node --import tsx/esm --test tests/integration/tool-error-audit.test.ts`：4/5 通过，唯一失败为：

> full local archive reproduces the checked-in classification when available  
> Archive/report failure census mismatch for .artifacts/experiments/full-feedback-live-20261005/deepseek-v4.1-flash-fixed-seed-17

这与 [AGENTS.md](<../../../AGENTS.md>) 和 [handoff.md](<handoff.md>) 记录的既有历史归档差异一致。未改写归档、测试期望或历史文档。

## GUI / Profile smoke

- 实际 smoke:profile 入口是 [`tests/smoke/profile-smoke.ts`](<../../../tests/smoke/profile-smoke.ts>)。它在 [`:106`](<../../../tests/smoke/profile-smoke.ts#L106>) 创建全新临时 DSH_HOME，并在 [`:193`](<../../../tests/smoke/profile-smoke.ts#L193>) 启动 dsh Web server（--port 0）。因此它**不满足**“只使用现有真实 Profile 且不启动替代服务器”的执行条件，本次未运行。
- 未发现现有 alpha.4 Profile；[`.artifacts/dsh-cli/profiles`](<../../../.artifacts/dsh-cli/profiles/>) 为空。
- 尝试打开现有 rc.5 GUI URL http://127.0.0.1:51610 做有限兼容 smoke；页面只显示 “dsh web authentication required; reopen the URL printed by dsh web.”。没有可借用的已登录 GUI tab，未提取 URL token、cookie 或凭据；浏览器会话已关闭。

明确状态：

| 项目 | 状态 |
|---|---|
| 真实 alpha.4 Profile 安装 / composition | **UNVERIFIED** |
| 真实 alpha.4 GUI mount / header fallback | **UNVERIFIED** |
| 真实 alpha.4 action round-trip / session switch / disconnect | **UNVERIFIED** |
| 真实 alpha.4 HMR 卸载 / 重挂 | **UNVERIFIED** |
| 真实 Better Sidebar host activation | **UNVERIFIED**；静态证据表明当前 0.34.0-alpha.3 + alpha.4 组合存在缺失 ./surface export 的激活障碍 |
| rc.5 有限兼容 smoke | **未完成**（认证页阻挡） |

## P0 / P1 / P2 findings

### P0-1：VAF projection 观察出口绕过 owner-only Remote 边界

- VAF Remote 明确拒绝非 owner，即使该 principal 已有 vaf-observation grant：[plugin.ts:1148–1151](<../../../src/vaf/plugin.ts#L1148-L1151>)，回归测试 [plugin-phase1.test.ts:526–548](<../../../tests/integration/vaf/plugin-phase1.test.ts#L526-L548>)。
- 但 VAF projection 注册没有授权钩子，且未设置 summary:false：[dsh-adapter.ts:117–127](<../../../src/vaf/dsh-adapter.ts#L117-L127>)、[dsh-adapter.ts:863–870](<../../../src/vaf/dsh-adapter.ts#L863-L870>)。
- 宿主把未声明 summary:false 的 projection 放入 Session summary：[session-projection/src/index.ts:403–409](<../../../node_modules/@deepseek-ai/dsh-session-projection/src/index.ts#L403-L409>)、[summaryKeys:592–604](<../../../node_modules/@deepseek-ai/dsh-session-projection/src/index.ts#L592-L604>)。
- Session list/control 只按普通 session 资源过滤：[session-controller/src/index.ts:214–217](<../../../node_modules/@deepseek-ai/dsh-api-session-controller/src/index.ts#L214-L217>)、[control:445–456](<../../../node_modules/@deepseek-ai/dsh-api-session-controller/src/index.ts#L445-L456>)。
- 客户端直接发布 projectionsBySession[sessionId].values.vaf：[index.tsx:42–50](<../../../src/client/vaf/index.tsx#L42-L50>)、[snapshot-source.ts:163–170](<../../../src/client/vaf/snapshot-source.ts#L163-L170>)。

影响：拥有普通 Session list/control 权限、但没有 VAF owner 权限的 principal 可接收完整 VAF 快照；完整快照还会进入 Session summary。违反 AC-09/AC-11 的观察出口授权与 principal 隔离要求。

验收前必须：为 projection 出口增加 VAF 专用授权，或停止把该 projection 作为 VAF 读取权威；设置 summary:false；增加“非 owner 有普通 Session 权限但仍不得取得 VAF projection”的回归测试。

### P1-1：真实拒绝码未 fail-closed，缓存数据可能保留或重现

- 服务端非 owner 使用 unknown-resource 隐藏资源存在性（上述 plugin.ts:1150）。
- 客户端明确把 unknown-resource 排除在拒绝码之外：[permission.ts:2–22](<../../../src/client/vaf/permission.ts#L2-L22>)，测试也固化了该分类 [permission.test.ts:21–37](<../../../tests/client/vaf/permission.test.ts#L21-L37>)。
- 非拒绝失败保留 snapshot/events/workflows：[snapshot-source.ts:120–129](<../../../src/client/vaf/snapshot-source.ts#L120-L129>)；retry 与 ready projection push 可清除 permissionDenied 并重新发布投影：[snapshot-source.ts:163–170](<../../../src/client/vaf/snapshot-source.ts#L163-L170>)、[retry:308–319](<../../../src/client/vaf/snapshot-source.ts#L308-L319>)。
- 拒绝 banner 只显示通用文案，没有设计要求的稳定拒绝码：[VafView.tsx:123–125](<../../../src/client/vaf/VafView.tsx#L123-L125>)。

验收前必须：将实际非披露拒绝码纳入 fail-closed 分类；拒绝时清除所有 principal 数据；在重新显示投影前完成 Remote 再授权；展示脱敏稳定码与修复建议。

### P1-2：readiness / staleness 切换围绕错误 await 边界

- applyProjection 在 events/workflows 读取完成前将 loading 设为 false 并发布 snapshot：[snapshot-source.ts:163–170](<../../../src/client/vaf/snapshot-source.ts#L163-L170>)、[events:186–196](<../../../src/client/vaf/snapshot-source.ts#L186-L196>)、[workflows:235–238](<../../../src/client/vaf/snapshot-source.ts#L235-L238>)。
- VafView 在 loading=false 时即可显示空 workflow/trace 分区并启用控制：[VafView.tsx:110–112](<../../../src/client/vaf/VafView.tsx#L110-L112>)、[VafView.tsx:152–159](<../../../src/client/vaf/VafView.tsx#L152-L159>)。
- cursor 已前进后，stale 直到 projection refresh 与 workflow 读取结束才更新：[snapshot-source.ts:205–210](<../../../src/client/vaf/snapshot-source.ts#L205-L210>)、[235–252](<../../../src/client/vaf/snapshot-source.ts#L235-L252>)，期间可对已知落后于 journal 的快照启用写控制。

验收前必须：把“可用/可写”门控保持到必要读取完成；cursor 前进后立即标记 stale；补充 pending events/workflows 与 post-event refresh 窗口的确定性测试。

### P1-3：必需测试命令不终止

`npm run test:vaf` 与 `npm test` 均未在合理验收预算内结束。已定位到 [swebench-environment.test.ts:12](<../../../tests/integration/vaf-bench/swebench-environment.test.ts#L12>) 和 [`:19`](<../../../tests/integration/vaf-bench/swebench-environment.test.ts#L19>) 的无超时 spawnSync；本地 venv Python 导入 pandas/pyarrow 持续不返回。该问题超出允许的历史归档例外，阻塞工程验收。

验收前必须：为 Python 探测/执行增加明确超时、取消与失败降级；确保精确 npm run test:vaf 与 npm test 可终止并仅保留文档化的历史归档失配。

### P1-4：AC-11 真实目标宿主证据缺失

[design.md:239](<design.md#L239>) 要求安装、API 注册、真实 composition/mount、HMR 回滚、session/principal 隔离、缺 Sidebar 回退分别验证。当前 registry 检查明确声明 fixture-only / hostActivation not-tested：[verify-sidebar-registry.mjs:62](<../../../scripts/verify-sidebar-registry.mjs#L62>)；profile smoke 只断言 ATN/CCE marker，不挂载 VAF 控制面 [profile-smoke.ts:212–223](<../../../tests/smoke/profile-smoke.ts#L212-L223>)。

验收前必须：在真实 0.2.3-alpha.4 Profile/GUI 上完成 composition/mount、header fallback、至少一次 action round-trip、session switch、disconnect/reconnect、HMR 卸载/重挂，以及 actual Better Sidebar host activation（或明确记录其不兼容并证明顶栏回退）。

### P2 非阻塞项

1. **render 阶段获取 lease 可能泄漏 consumer**：VafSidebar/VafAction 在 useMemo 中调用 acquireStore，render 未提交时 effect cleanup 不会执行：[VafSidebar.tsx:34–35](<../../../src/client/vaf/VafSidebar.tsx#L34-L35>)、[VafAction.tsx:51–52](<../../../src/client/vaf/VafAction.tsx#L51-L52>)。
2. **stale banner 提示 Retry 但没有按钮**：[VafView.tsx:129–131](<../../../src/client/vaf/VafView.tsx#L129-L131>) 与 [locales.ts:10–11](<../../../src/client/vaf/locales.ts#L10-L11>) 不一致。
3. **审批 pending 身份丢失**：VafView 传 pendingProposalId=''，WorkflowList 只对精确 ID 显示 Approving：[VafView.tsx:152–154](<../../../src/client/vaf/VafView.tsx#L152-L154>)、[WorkflowList.tsx:79–85](<../../../src/client/vaf/WorkflowList.tsx#L79-L85>)。
4. **“Every intervention is recorded as an event” 过度声明**：no-op / exact retry 可能不产生新事件；见 [locales.ts:19](<../../../src/client/vaf/locales.ts#L19>) 与 [plugin.ts:687–697](<../../../src/vaf/plugin.ts#L687-L697>)。
5. **locale 不完整**：artifact status 与 budget outcome 直接显示英文 enum：[VafView.tsx:238](<../../../src/client/vaf/VafView.tsx#L238>)、[VafView.tsx:296](<../../../src/client/vaf/VafView.tsx#L296>)。
6. **Sidebar 类型注释版本漂移**：consumer contract 仍写 0.32.0，而验证版本为 0.34.0-alpha.3：[better-sidebar-contract.d.ts:1–4](<../../../src/client/better-sidebar-contract.d.ts#L1-L4>)。

## AC-11 状态矩阵

| AC-11 子项 | 当前证据 | 结论 |
|---|---|---|
| 安装行 | cordis.patch.yml 含 VAF service/preset；packaged 验证通过 | 自动化层面通过；真实 Profile composition 未验证 |
| API 注册 | 8 个 unary Remote endpoint 契约测试、header/Sidebar registry fixture | 自动化层面通过；真实 host 注册未验证 |
| 真实 composition/mount | 无 alpha.4 GUI 证据 | **UNVERIFIED** |
| HMR 回滚 | fixture 验证 unload/remount；宿主语义为清理后重挂 | fixture 通过；真实 host **UNVERIFIED** |
| session/principal 隔离 | session switch 测试通过；P0-1/P1-1 表明 principal 边界不完整 | **FAIL** |
| 缺 Sidebar 回退 | header/Modal fixture 测试通过 | fixture 通过；真实 host **UNVERIFIED** |
| 真实 Better Sidebar activation | 契约通过；alpha.4 缺少被导入的 ./surface export | **UNVERIFIED / 当前组合静态不兼容** |
| action round-trip | mock RPC 测试通过 | 自动化层面通过；真实 host **UNVERIFIED** |

## 验收前最小闭环

1. 修复 P0-1 的 projection 授权与 summary 泄漏，并补非 owner + Session 权限回归。
2. 修复 P1-1/P1-2 的拒绝、缓存、readiness 与 stale 语义。
3. 修复或隔离 P1-3 的无超时 Python 测试，重新取得精确 test:vaf / npm test 可终止结果。
4. 在真实 alpha.4 Profile/GUI 完成 AC-11 smoke；Better Sidebar 若仍不兼容，必须明确记录并真实验证顶栏回退，不能把 fixture 当 host activation。
5. 复跑本报告全部命令；只有所有目标验收（含真实 alpha.4 smoke）均验证后，才可将 T-9 标为完成。

本次未声明任何 T-10 付费模型结果，未修改历史文档、实验数据或 .artifacts 归档。
