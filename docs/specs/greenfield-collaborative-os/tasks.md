# CCE Mesh Phase 1 任务清单

## [x] T-1 Protocol 与品牌类型（FR-1/2/3/4/5/6，DP-1）

- 前置：无。
- Owned Files：`src/cce/protocol.ts`、`tests/unit/cce/protocol.test.ts`。
- 验证：`node --import tsx/esm --test tests/unit/cce/protocol.test.ts`。

## [x] T-2 Append-only Journal 与确定性重放（FR-6，DP-2）

- 前置：T-1。
- Owned Files：`src/cce/journal.ts`、`tests/unit/cce/journal.test.ts`。
- 验证：`node --import tsx/esm --test tests/unit/cce/journal.test.ts`。

## [x] T-3 Capability / IFC / Epoch Policy（FR-2，DP-3）

- 前置：T-1。
- Owned Files：`src/cce/policy.ts`、`tests/unit/cce/policy.test.ts`。
- 验证：`node --import tsx/esm --test tests/unit/cce/policy.test.ts`。

## [x] T-4 Budget Ledger 与 Unknown（FR-4，DP-4）

- 前置：T-1、T-2。
- Owned Files：`src/cce/budget.ts`、`tests/unit/cce/budget.test.ts`。
- 验证：`node --import tsx/esm --test tests/unit/cce/budget.test.ts`。

## [x] T-5 Artifact / Attestation / Provenance（FR-3，DP-5）

- 前置：T-1、T-3。
- Owned Files：`src/cce/evidence.ts`、`tests/unit/cce/evidence.test.ts`。
- 验证：`node --import tsx/esm --test tests/unit/cce/evidence.test.ts`。

## [x] T-6 Static DAG / FCFS / Lease Market（FR-1/5，DP-6）

- 前置：T-2、T-3、T-4、T-5。
- Owned Files：`src/cce/market.ts`、`tests/unit/cce/market.test.ts`。
- 验证：`node --import tsx/esm --test tests/unit/cce/market.test.ts`。

## [x] T-7 CCE Runtime 与统一 Broker（FR-1..6，DP-7）

- 前置：T-2、T-3、T-4、T-5、T-6。
- Owned Files：`src/cce/runtime.ts`、`tests/integration/cce/runtime.test.ts`。
- 验证：`node --import tsx/esm --test tests/integration/cce/runtime.test.ts`。

## [x] T-8 DSH Adapter 与真实 Kernel 集成（FR-7，DP-8）

- 前置：T-7。
- Owned Files：`src/cce/dsh-adapter.ts`、`tests/integration/cce/dsh-adapter.test.ts`。
- 验证：`node --import tsx/esm --test tests/integration/cce/dsh-adapter.test.ts`。

## [x] T-9 Sidebar 只读 CCE 视图（FR-7，DP-9）

- 前置：T-7。
- Owned Files：`src/client/cce/**`、`tests/client/cce-view.test.tsx`、`tests/client/observer-ui.test.tsx`、`tests/client/modal-fixture.tsx`。
- 验证：`npm run test:client`。

## [x] T-12 CCE Cordis Service 与只读 Remote API（FR-7，DP-7/8）

- 前置：T-7、T-8。
- Owned Files：`src/cce/plugin.ts`、`tests/integration/cce/plugin.test.ts`。
- 验证：`node --import tsx/esm --test tests/integration/cce/plugin.test.ts && npm run typecheck`。

## [x] T-13 CCE Sidebar Transport 与 Tab 组件（FR-7，DP-9）

- 前置：T-7、T-9。
- Owned Files：`src/client/cce/CceSidebar.tsx`、`src/client/cce/transport.ts`、`tests/client/cce-sidebar.test.tsx`、`tests/client/observer-ui.test.tsx`。
- 验证：`npm run test:client && npm run typecheck`。

## [x] T-14 重启恢复与依赖 DAG 强制

- 前置：T-7、T-8。
- Owned Files：`src/cce/{journal,runtime,market,dsh-adapter,policy}.ts` 与对应测试。
- 验证：CCE 单元/集成 126/126，`npm run typecheck`。

## [x] T-15 Session 级 CceService 与 cce/events

- 前置：T-14。
- Owned Files：`src/cce/plugin.ts`、`tests/integration/cce/plugin.test.ts`。

## [x] T-16 CCE 模型工具与步骤预算闸门

- 前置：T-15。
- Owned Files：`src/cce/tools.ts`、`src/cce/model-guard.ts` 与对应集成测试。

## [x] T-17 CCE 增量客户端与顶栏回退

- 前置：T-9、T-13。
- Owned Files：`src/client/cce/**`、`tests/client/cce-*`。
- 验证：`npm run test:client` 35/35，client test typecheck 通过。

## [x] T-18 真实 DSH Profile 验证与 CCE 生命周期

- 前置：T-15、T-16。
- 交付：`npm run smoke:profile` 覆盖真实安装、配置合成、Web 启动、ATN/CCE preset 与 CCE 预算结算；Mission 状态改为 Contract 状态的纯投影。
- 证据：`docs/specs/greenfield-collaborative-os/profile-evidence.md`。

## [x] T-19 Journal copy-on-write 与只读视图

- 前置：T-2、T-7。
- 交付：按命令复制记录表、复用 canonical payload、`Journal.view()`；新增视图稳定性测试。
- 证据：`perf.md` §6，N=128 P95 claim/publish/reserve 提升 4.2–4.8×。

## [x] T-20 CCE 端到端 DAG 与固定上下文预算

- 前置：T-16。
- 交付：`tests/integration/cce/mission-dag.test.ts`、`tests/integration/cce/context-budget.test.ts`、`bench/cce-context-cost.ts`。
- 证据：`perf.md` §7；依赖未验收不可 claim，Mission 最终 settled；schema 预算 3,122 / 上限 3,600 字节。

## [x] T-22 游标读取与适配器快照缓存

- 前置：T-19。
- 交付：`Journal.eventsSince(cursor)`、`CceDshAdapter` 的 `(sessionId, eventCount, lastHash)` 重放缓存。
- 证据：`perf.md` §7.2/§7.3；游标读取 93×，快照命中不重放。

## [x] T-23 CCE 随包一致性套件

- 前置：T-20。
- 交付：`conformance/cce/**`、`tests/integration/cce/conformance.test.ts`、`docs/CONFORMANCE_CCE.md`。
- 证据：11 条契约在正确宿主上 11/11；10 个负例全部被检出；换时钟的宿主仍通过。

## [x] T-24 快照形状专用克隆与恢复扩展性

- 前置：T-19。
- 交付：`cloneSnapshot`、`journal.restore` 基准、深隔离测试。
- 证据：`perf.md` §7.4/§7.5；snapshot 2.19×，恢复近似线性。

## [x] T-25 O(1) 只读视图与 1000× 边界测量

- 前置：T-24。
- 交付：`Journal.view()` 公开、`CceRuntime.view()`、`modelStatus` 改用只读视图、`--only` 基准过滤。
- 证据：`perf.md` §7.6；128→16,384 Contract 时只读读取与拷贝比值 46×→1,247×，视图成本恒定。

## [x] T-26 写路径上限分析与规模回归守卫

- 前置：T-25。
- 交付：`tests/integration/cce/control-plane-scaling.test.ts`、`perf.md` §7.7/§7.8。
- 结论：写路径 O(N) 部分仅占 claim 的约 45%，持久化 map 上限 <2×；不做 HAMT，避免在安全核心引入风险。

## [x] T-27 CCE 等预算臂脚本化预跑

- 前置：T-20。
- 交付：`tests/integration/cce/equal-budget-arm.test.ts`、`equal-budget-arm.md`、`.artifacts/experiments/cce-scripted-arm-20261206.json`。
- 结果：9 次模型调用 / 8 次工具往返 / 4 文档全部读取 / 宿主判定 score 1.0；零付费调用，不作成本或质量结论。

## [x] T-28 确定性模型化模糊测试

- 前置：T-19、T-24。
- 交付：`tests/integration/cce/journal-fuzz.test.ts`。
- 覆盖：5 seed × 80 步随机命令；每步校验 replay 一致、哈希链、Mission 派生、`view()` 与 snapshot 一致、拒绝零副作用。

## [x] T-29 一致性套件补齐恢复契约

- 前置：T-23。
- 交付：`journal.restore-fail-closed`、`journal.restore-continues` 两条契约与对应负例，套件从 11 条增至 13 条。
- 证据：正确宿主 13/13；12 个负例全部被检出；随包 CLI 对示例适配器 13/13。

## [x] T-30 V4 序贯门禁设计

- 前置：T-21 协议。
- 交付：`experiments/sequential-plan.ts`、`tests/unit/cce/sequential-plan.test.ts`、`spec.md` §6.6。
- 结果：64 配对 2 查看点，效能 0.933、期望配对 44.01（节省 31.2%）、type-I 0.0257；4 查看点节省 36.6%。
- 边界：Bonferroni 保守，跑满效能 0.966；16/32 配对效能不足，不作正式设计。

## [x] T-31 对外声明审计与机器校验

- 前置：T-27 之后的所有证据。
- 交付：`docs/specs/greenfield-collaborative-os/claims-audit.md`、`tests/unit/claims-audit.test.ts`。
- 结果：20 条声明（16 已验证 / 1 部分验证 / 3 未验证）；未验证必须写理由，证据路径必须存在，未验证集合被测试锁定。

## [x] T-32 打包产物独立验证

- 前置：C-02 打包。
- 交付：`scripts/verify-packaged.mjs`、`npm run verify:packaged`、审计条目 C-21。
- 结果：干净项目中安装 tarball，通过 `dsh-atn/cce` 入口运行 13/13 契约。

## [x] T-33 零价格真实模型端到端验证

- 前置：T-27。
- 交付：`experiments/live-free-cce.ts`、`npm run experiment:live-free-cce`、两个 seed 的产物、审计条目 C-22。
- 结果：`subq-savant-1.4-free` 完成 create_mission → claim → 4×read_document → publish → submit，0 工具错误，答案与 oracle 一致，score 1.0。
- 边界：零价格模型不构成付费成本口径，也不构成三臂非劣性证据。

## [x] T-34 免费模型 single vs cce 配对

- 前置：T-33。
- 交付：`experiments/live-paired-free.ts`、`npm run experiment:live-paired-free`、7 个 seed 的两批产物、审计条目 C-23。
- 结果：single 7/7、cce 6/7、仅 single 通过 1（seed 29，模型读完未发布），符号检验 p=1.0。
- 边界：7 对样本不足以宣称非劣性，且不外推到付费模型。

## [ ] T-21 Phase 2 成本与质量门（需付费授权）

- 前置：T-20、真实模型凭据。
- 协议：`spec.md` §6。
- 状态：未执行；缺 `DEEPSEEK_API_KEY`/`OPENCODE_API_KEY`。

## [x] T-10 串行集成与工程门禁（FR-7，共享文件）

- 前置：T-8、T-9、T-11。
- Owned Files：`src/index.ts`、`src/client/index.tsx`、`src/client/styles.ts`、`package.json`、`tsconfig*.json`、`docs/specs/greenfield-collaborative-os/tasks.md`。
- 验证：`npm run typecheck && npm run test:unit && npm run test:client && npm run build`。

## [x] T-11 DSH 0.2.3 API 迁移（共享基线）

- 前置：无。
- Owned Files：`experiments/*.ts`、`tests/fixtures/kernel.ts`、旧集成测试与 smoke 中受 DSH API 升级影响的文件。
- 验证：`npm run typecheck && npm run test:unit`。

## [x] T-35 CCE 服务级拒绝原子性与提交前 Agent 检查

- 前置：已批准 Phase 1 安全/威胁模型；拒绝前服务副作用和 Agent 等锁期间 dispose race 的测试先红灯。
- Owned Files：`src/cce/{plugin,runtime,dsh-adapter}.ts`、`tests/integration/cce/{plugin,dsh-adapter}.test.ts`。
- 交付：Runtime 在 journal 单写临界区预演 host/Agent principal 与 exact baseline capability，并完整预检业务命令后才提交；同 root Session 服务调用串行化。未知 Artifact、hash/bytes 不匹配、非法 DAG/预算及无效首次 settle 的拒绝不留下 principal/capability/event/Session/Evidence 变化；Agent 等待 journal 后已 dispose 则 append 前拒绝。`committed-unknown` 的已提交后失效语义保持。
- 验证：`npm run typecheck && node --import tsx/esm --test tests/integration/cce/plugin.test.ts tests/integration/cce/dsh-adapter.test.ts tests/integration/cce/runtime.test.ts`。

## [x] T-36 Contract 提交 Artifact 与 Attestation 标签绑定

- 前置：T-35；先增加 A/B hash、未知提交、错误标签和重放回归测试并确认红灯。
- Owned Files：`docs/specs/greenfield-collaborative-os/{spec,threat-model}.md`、`src/cce/{protocol,journal,runtime,evidence}.ts`、`tests/integration/cce/runtime.test.ts`、兼容语义夹具 `tests/integration/cce/{mission-dag,conformance}.test.ts`、`conformance/cce/index.mjs`、`tests/unit/cce/{evidence,journal}.test.ts`。
- 交付：Contract 投影保存 payload 中的 `submittedArtifactHash`；submit 要求 Artifact 已发布，attestation 只接受精确提交 hash 且 labels 与 artifact metadata 严格匹配。投影由现存事件重放恢复，不改变 event schema。
- 验证：`node --import tsx/esm --test tests/integration/cce/runtime.test.ts tests/integration/cce/mission-dag.test.ts tests/integration/cce/conformance.test.ts tests/unit/cce/evidence.test.ts tests/unit/cce/journal.test.ts`。

## [x] T-37 CCE Evidence storageDomain 持久化和恢复

- 前置：T-35；先增加 durable-backend close/reopen、Session 隔离、missing-content 与 orphan 回收测试。
- Owned Files：`src/cce/{evidence,plugin}.ts`、`tests/integration/cce/evidence-persistence.test.ts`。
- 交付：新建 schema 化 per-record domain；key 按 root Session SHA-256 namespace 与 Artifact hash 组合，bytes 使用 base64 编码。Session journal 是 metadata/provenance 权威源；恢复核对 bytes、metadata、provenance 和 SHA-256，缺失时 fail-closed，未引用内容在该 Session attach 时回收；缺 storageDomain 不退化到易失存储。
- 验证：`node --import tsx/esm --test tests/integration/cce/evidence-persistence.test.ts`（2/2）。

## [x] T-38 CCE 安全闭环回归验证

- 前置：T-35–T-37。
- Owned Files：`docs/specs/greenfield-collaborative-os/tasks.md`。
- 验证：`npm run typecheck`、`node --import tsx/esm --test tests/integration/cce/*.test.ts tests/unit/cce/*.test.ts`（183/183）。`npm run test:client`（121/121）、`npm run build` 与 `npm run verify:packaged` 通过；全量测试的历史归档差异按 AGENTS.md 如实记录。

