# Changelog

## [0.8.0] - 2026-12-30

本版引入 Clean-Slate v3，按已验收交付与实际用量衡量协作收益。默认仍提供 `atn`、`cce`、`vaf` 三个预设。`enableMeshV2`、`enableMeshV3` 均为 `false`。下面的安装与启动结果来自 `1.0.0-alpha.1` 候选包，`0.8.0` 的 npm 分发需单独核验。

### 安装与兼容性

- 支持从 DeepSeek Harness `0.4.0-rc.2` 和 `0.4.1-alpha.1` 的「插件 → 添加插件 → 安装第三方插件」安装。发布并同步后可指定 `dsh-atn@0.8.0`，本地包使用宿主机上的绝对 `.tgz` 路径。安装后需启用并重启 Profile。
- [原生安装验证](README.md#evidence)覆盖两个版本各三种组合。按包名、预先启用 Better Sidebar 后按包名、本地 tarball 共 6 次安装与冷启动成功。包名测试使用本机 registry，原生 pnpm 路径无需手工补 peer。公网分发和市场收录未测。
- 安装适配覆盖两代 Cordis 生命周期，修复 RC.2 只注册四个页签的问题。Better Sidebar `0.37.0` 为可选依赖，按会话注册 `atn-network`、`cce-mesh`、`vaf-control-plane`、`dsh-atn:mesh`、`dsh-atn:mesh-v3`。无侧栏时保留顶栏入口或引导。

### Clean-Slate v3

- **D1–D2** 冻结去重的带权验收清单、依赖和观察窗，撤回失效收益并保留全部消耗。分别核算原始 token、等价 token 与总费用。使用有理数 Dinkelbach 证书比较可行路由，用动态规划计算 KV 缓存与上下文分块成本。
- **D3–D4** 引入 Node SQLite WAL 单写者，事务认领、预留 token / 微美元 / 请求数、授予写租约并保存回执。隔离 Session 刷盘回读后以空工具列表调用 `prepareCall`。在受控 Git worktree 中检查合并树，复核审批版本后通过 CAS 推进专属集成引用。
- **D5–D6** 新增 `mesh-v3` 预设及 Typert `meshv3/snapshot`、`meshv3/subscribe`、`meshv3/control`。可信宿主须绑定 `meshV3.database`、`meshV3Authority` 和 `ctx.meshV3.open(agent, options)`。侧栏提供交付、效率、路由、上下文与可靠性五个视图，审批冲突时刷新并撤销确认。
- **包入口** 新增 `dsh-atn/v3` 与 `dsh-atn/conformance/mesh/v3`。ATN、CCE、Mesh、v2、v3 五套[一致性检查](README.md#verify)分别含 46、13、21、9、12 项，合计 101 项。Legacy ATN 八工具固定上下文保持 7,956 字节，关闭 substrate 后为 5,910 字节。

### 验证与实验

- [统一发布验收](docs/specs/sota-mesh-v2/FINAL-RELEASE-REPORT.md)记录类型检查、构建、Sidebar 契约通过，v3 单元与集成 116/116、客户端 234/234。默认、仅 v2、仅 v3 的隔离 Profile 在 DSH `0.4.1-alpha.1` 上各 218/218 ACTIVE。[Chromium 独立面板](docs/specs/sota-mesh-v2/v3-d6-sidebar-report.md)测量 48 组，横向溢出 0 处。另有旧断言仍预期四个页签，接入真实提供方的额外切片为 94/95。
- [Lean 4.36.0](README.md#proofs) 构建、fresh 重放及统一审计通过。10 个模块共 214 条显式定理、1,758 个声明，0 `sorry`。覆盖逐任务比率贪心反例、全局影子价格、级联边界、重复采样、分块、传输和确定性控制成本。
- [付费 HY 4.1 Flash 配对实验](README.md#results)共 27/27 次 HTTP 200，22,995 token 含 1 次烟测。四道题中 Solo 因编辑格式失败及依赖跳过得 0/9。Team-v2 为 9/9、10,762 token，v3 为 8/9、5,982 token。v3 每百万 token 产出高 59.9%，但 T4 修复后仍失败，总墙钟多 23,511 ms。缺少订阅分项价格，不能推断费用优势。
- [确定性离线五臂基准](docs/specs/sota-mesh-v2/v3-conformance-and-benchmark.md)在短输入下测得 v3 每百万估算 token 产出约 6,603。长输入的并行子任务使用 7,243 个估算 token，模拟跨度 5,342 ms。两种规模的六项总跨度均长于 Team。未与闭源产品直接对测。

### 已知限制与许可

- [宿主探针](README.md#boundary) T1–T4 合计 50/59，`wholeTurnAtomicRollback: false`。Git 与 SQLite 之间的中断仍须人工或宿主对账。H01–H09 尚待宿主验收，大规模真实模型 T6 尚未运行，两个 Mesh 预设继续默认关闭。
- 已向上游发布 [deepseek-ai/deepseek-harness#17017](https://github.com/deepseek-ai/deepseek-harness/discussions/17017)，讨论整轮准入、Team 可见性、子树停止及预发布版兼容。
- `0.8.0` 的目标发布许可为 [MIT + No Capture License (MITNC-1.1)](https://github.com/the-shop/mitnc)，`SPDX-License-Identifier: LicenseRef-MITNC-1.1`。以所用版本的 [LICENSE](LICENSE) 与 [NOTICE](NOTICE) 为准。

## 1.0.0-alpha.1 — 2026-12-06

- 新增 CCE Mesh 主线：Contract–Capability–Evidence 协议、append-only journal、统一 admission broker、capability/IFC、静态 DAG/FCFS lease、Artifact/Attestation/provenance、预算账本和确定性重放。
- 新增 `dsh-atn/cce` Host 入口、`cce` preset、Typert `cce/snapshot` 只读 API 与 Better Sidebar `cce-mesh` 控制面；旧 ATN preset 保留用于迁移与对照。
- 宿主基线升级到 DSH `0.2.3-alpha.4`、Cordis `4.2.0-alpha.3`、Better Sidebar `0.34.0-alpha.3`；迁移旧 ATN 与实验 API，固定上下文 7956/5910 不变。
- 增加控制面基准脚本与 0.7.0/CCE 原始结果；不宣称 1000× 加速或 99% 成本降低，真实模型端到端基准尚未执行。
- Journal 改为 copy-on-write 追加并复用 canonical payload，纯判定命令 N=128 P95 提升 4.2–4.8×；`snapshot`/`replay` 未变。
- 新增真实 DSH `0.2.3-alpha.4` Profile 冒烟：真实安装、配置合成、Web 启动、ATN/CCE preset 与 CCE 预算结算全部通过。
- 记录上游兼容性缺口：`dsh-better-sidebar@0.34.0-alpha.3` 在 DSH 0.2.3 上因 `dsh-session/surface` 子路径缺失而无法激活；插件保持可选 peer 与顶栏回退。
- 新增随包交付的 CCE 一致性套件 `dsh-atn/conformance/cce`：13 条协议契约（含恢复失败封闭与恢复后续写）、12 个负例自检与可替换适配器。
- 事件游标读取改为浅切片（N=128 P95 0.4003 → 0.0043 ms），适配器快照按日志版本缓存重放。
- 新增 O(1) 只读视图 `view()`：16,384 Contract 时对拷贝快照为 1,247×（仅只读观察路径），并给出写路径不可达 1000× 的实测论证。
- 新增 CCE 等预算臂脚本化预跑：零付费调用下证明协议可承载宿主可验证的评测答案。
- 新增 V4 序贯门禁设计（Bonferroni 精确误差控制 + 徒劳停止）：64 配对下期望付费配对 44，节省约 31%。
- 新增对外声明审计（22 条：18 已验证 / 1 部分验证 / 3 未验证），并由测试校验证据路径与未验证理由。
- 新增 `experiment:live-free-cce`：用 OpenCode Go 的零价格模型 `subq-savant-1.4-free` 端到端跑通 CCE 工具链，2 个 seed 均与 oracle 一致、0 工具错误。
- 新增 `experiment:live-paired-free`：single vs cce 配对 7 个 seed，7/7 vs 6/7，1 个不一致对，精确符号检验 p=1.0（未见质量差异，样本不足以宣称非劣性）。
- 验证：干净锁文件安装、类型检查、449 项单元测试、36 项客户端测试、生产构建、tarball、Sidebar 发布声明/真实 registry、真实 DSH Profile 冒烟与 `npm audit`（0 vulnerabilities）通过；全量回归 807 项中 806 通过，唯一失败为 AGENTS 已记录的历史归档分类差异。

完整交付与限制见 [Phase 1 实施报告](docs/specs/greenfield-collaborative-os/implementation-report.md)。

## 0.7.0 — 2026-11-13

- 适配 Harness `0.2.2-rc.2`，同步 Cordis `4.1.0`、schemastery `3.19.0`、Zod `4.6.6` 和 include/loader `1.1.0`；直接使用宿主保证存在的 `Agent.model.current()`，手动装配内核使用官方 native tool executor。
- 可选 Better Sidebar 基线更新到 `0.32.0`；发布声明与固定上游源码分别验证，CI 不跳过 peer 检查，并拒绝缺失的传递声明或组件 props 漂移。
- 增加宿主 `peerDisclosure=full|coarse|minimal`，默认完整响应不变，创建网络时固化；限制仅作用于协作者卡片及拓扑反馈，自己的工作、显式证据读取与授权观察不受影响。
- 粗粒度视图只采用真实 custody 对应的宿主 catalog topics 和来源区分的定性结果，不回退到资产 ID 分词或任务正文；最小视图只显示身份/生命周期。隐藏数值变化不新增反馈唤醒，保留有界且可重放的反馈确认。
- 原生 Team 实验迁移到公开 subagent/控制工具与共享任务板，更新真实收据和成本口径，记录新基线并拒绝混合旧/新原生 Team 样本；旧实验结果不改写。
- OpenCode Go 开发依赖更新到 `0.4.0`，私有 SDK 回归改为公开 adapter 的本地 HTTP/SSE 测试，未知价格不能被当作免费价格。
- 增加实际模型请求/日志的三档配对控制、冻结策略恢复、白名单裁剪、独立 custody/read ACL 及反馈字节上限测试。论文 `arXiv:2611.07667` 仅作为经济博弈启发，不宣称编码效果提升或论文复现。
- 修复省略宿主 `config` 时默认插件加载失败，保留非法披露模式拒绝，并增加 schema 默认值与真实 Cordis 加载回归；两个实验源码哈希清单补入披露模块。
- 修复可视化烟测 CLI 参数向观察器的传递，实际验证新版 Sidebar 挂载、未认证拒绝、只读观察与舰队授权；浏览器登录仍受本地权限策略限制。

从 `0.6.3` 升级需同步更新宿主依赖；默认 `peerDisclosure=full`、八工具协议及独立 custody/read ACL 保持。旧版 `0.6.3` 的适配与发布证据保留在历史记录中。

发布验证：干净源码副本的锁文件安装、类型检查、629 项内核/单元测试、17 项客户端测试及构建通过，1 项可选历史归档审计跳过；发布包真实 Profile 安装、八工具与子节点 preset 继承、substrate 读写、原配置保持，以及 Sidebar 发布声明/源码和注册生命周期检查通过。Web Profile 联合接口烟测通过；浏览器登录受本地权限策略限制，不宣称交互式界面已验证。

## 0.6.3 — 2026-10-26

- 对齐本地 upstream DeepSeek Harness `0.2.1-rc.3`；`engines.dsh` 与全部 Harness peer 依赖改为 `>=0.2.1-rc.3`，开发依赖及实验 provider overrides 固定 rc.3。Node.js 最低版本与上游对齐为 24.9.0。
- 适配 upstream `Agent.model.current()`：启动与创建子节点读取当前模型选择，避免使用过时 options，并允许显式省略 reasoning effort；npm rc.3 使用既有 options 路径。
- 复核 Better Sidebar `0.28.0` 的声明与注册生命周期，保留可选 peer 和顶栏入口。
- 更新锁文件、最低版本契约、安装说明、兼容范围和文档索引。

验证与发布状态见 [0.6.3 发布记录](docs/RELEASE_0_6_3.md)。

## 0.6.2 — 2026-10-18

- 对齐本地 upstream DeepSeek Harness `0.2.1-rc.2`，全部宿主 peer/dev 依赖、实验 provider overrides 与 `engines.dsh` 同步更新，重新正常解析锁文件。
- 复核 rc.2 的搜索/抓取 API、设置和模型标签变更；ATN 消费的运行接口与 Better Sidebar `0.28.0` Tab API 保持兼容。
- 保留 Better Sidebar `0.28.0` 可选 peer 与固定 upstream CI 目标，重新验证声明、实际注册生命周期和 rc.2 Web Profile 联合启动。
- 更新版本号、安装示例、现行兼容说明与文档索引。八工具协议与保管、观察授权行为保持。
- 修正知识反馈集成测试的收据等待：测量反馈副作用前显式完成既有消息收据，避免 Windows 慢文件系统造成偶发误报。

验证与发布状态见 [0.6.2 发布记录](docs/RELEASE_0_6_2.md)。

## 0.6.1 — 2026-10-17

- 对齐 upstream DeepSeek Harness `0.2.1-rc.1`，全部宿主依赖、实验 provider overrides 与 `engines.dsh` 同步更新。
- 升级 Cordis `4.0.5`、schemastery `3.18.5`、include `1.0.10` 与 loader `1.0.6` 正式版，并重新生成锁文件。
- 可选 Better Sidebar peer 更新为 `0.28.0`；分别检查 npm 包与固定 upstream 提交的声明及真实注册、卸载、重挂载。旧版 `webRuntime` 依赖已由上游改为宿主 `connection` 服务。
- 更新 Ubuntu / Windows 侧栏 CI、版本徽章、安装命令、兼容说明与文档索引；八工具协议与固定上下文不变。

验证与发布状态见 [0.6.1 发布记录](docs/RELEASE_0_6_1.md)。

## 0.6.0 — 2026-10-17

- 将全部 Harness 依赖及实验 provider overrides 对齐 `0.2.1-alpha.5`，`engines.dsh` 精确限定已验证版本；Node.js 要求为 24 及以上。
- 适配 Better Sidebar `0.26.1` npm 包及 `0.27.0` 上游源码，分别检查 Tab 类型契约、实际注册、卸载和重挂载。0.27.0 尚未发布 npm；其 host 仍依赖目标 Harness 已移除的 `webRuntime`，完整侧栏联合启动有限制，ATN 顶栏入口可用。
- 汇总 0.5.0 之后的动态出度上限、结构化网络面板、只追加共享 substrate（`atn_publish` / `atn_search` / `atn_visit`）。默认工具面为八个；关闭 substrate 可恢复五工具。
- 增加观察 RPC 的 principal/resource/action 授权、可选 substrate 读侧策略、跨网络地址与保管边界验证。
- 随包交付 `dsh-atn/conformance` 宿主一致性套件；增加显式授权的舰队观察及有界易失拒绝计数。拒绝日志仍为设计稿。
- 修正版本号、安装包名称、现行兼容说明和历史报告索引；随 npm 包发布本变更记录。

升级及验证范围见 [0.6.0 发布记录](docs/RELEASE_0_6_0.md)。

## 0.5.0

历史 npm 发布版本：宿主强制 artifact 保管边界、宿主派生发现与自由文本白板移除。后续未发版工作从本次 0.6.0 起统一交付；原始分阶段证据保留在 `docs/`。
