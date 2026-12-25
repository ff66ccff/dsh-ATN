# HANDOFF

## 1. 当前总目标与验收标准

为 deepseek harness 与 better-sidebar 做 clean-sheet、面向未来的 multi-agent network 插件：信任强模型、仅保留宿主不可让渡的极小安全/资源边界，以动态自治协作激发涌现能力；不再对旧 ATN/CCE/VAF 做局部修补。验收需同时具备可编码规格、红灯先行的端到端实现、真实 Harness/Sidebar 适配证据，以及以官方 native team、强 single-agent 等为对照的可复现基准；未实测前不得宣称“全面超越”。

## 2. 已完成改动清单

- 旧 CCE/VAF 工作已原样保全为不可发布 WIP 检查点：`69e96ff5cc45ebb16aea425d073fc9c4c699742f`（`wip: checkpoint legacy CCE and VAF before mesh redesign`），已推送至远端独立分支 `codex/wip-legacy-cce-vaf-20261225`。
- 新开发分支 `feat/autonomous-mesh` 从上述检查点创建并已设置远端跟踪。
- 根目录 `.tmp_*` 前 7 个临时文件已写入本地 `.git/info/exclude`，文件未删除、未提交。
- 已在 `feat/autonomous-mesh` 以 `f64c857` 撤销不合规的 `6ea87a2`。仅删除该提交引入的旧 research.md，保留 `72bd78e` 和全部历史。旧稿不得作为正式设计依据。无需再次 revert。
- 2026-12-25 UTC，本次按用户明确要求由顶层会话亲自完成设计阶段，未派发子任务。会话元数据的模型为 `ccs-pirte-copy/gpt-6.3-astra`。下方派发与 leader 约束继续保留。
- 已分步提交并普通推送至 `origin/feat/autonomous-mesh`。`a0b5882` [独立调研](docs/specs/autonomous-mesh/research.md)，`62f4879` [产品设计](docs/specs/autonomous-mesh/design.md)，`a966530` [技术规格](docs/specs/autonomous-mesh/spec.md)，`7ec780f` [切片与基准](docs/specs/autonomous-mesh/tasks.md)，`5f68427` 补充可执行的 12 项检查与只读视图字段。四份均为 `draft (2026-12-25)`，未冻结。
- 当前草案给模型看、邀、发、读、记五种操作，最后一项随原生 Team 开关提供。模型可独做或自主形成与收缩联系网络。首版建议用同根只读材料验证，用户在原生右栏区分受理与查阅。不得把读过等同于采纳。
- 上一轮只改设计文档与本交接单。T2 已在独立 `feat/mesh-t2` worktree 完成红灯、最小适配器和宿主阻塞报告，设计稿仍为草案。

## 3. 已运行验证与真实结果

- Git 检查点验证：旧工作 192 个文件进入 WIP 备份提交，7 个 `.tmp_*` 排除；检查点远端 SHA 与本地一致；随后 `git status` 为干净工作树。
- 本轮已运行 `node --import tsx/esm --test tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts`，旧基线 29/29 通过。未运行全量测试、类型检查、构建、真实 Profile、浏览器挂载或模型基准。不得把旧 WIP 或局部检查写成新架构已验证。
- 上游锁定 DSH master `e018ed8b99eca2bef24dcd5299146e4e9ab002c4`（0.4.0-alpha.1）、Better Sidebar main `3116c5f34f2a6d439efc7deca474c8474c7b0f9a`（0.36.0）。本机 PATH 的 Node 24.19.0 低于 CLI 要求 `^24.22.3 || >=26.13.1`。四个精确 npm 版本端点均返回对应版本。未更改主项目依赖。
- `spec.md` 第 5 节实跑六项清单断言和六项合成快照断言，全部通过。DSH app-boot 预检接受该 alpha 组合，Sidebar 的 dsh-agent peer 范围仍不匹配。使用 `SIDEBAR_PACKAGE_DIR=upstream/DSH-better-sidebar` 的绝对路径运行 `npm run verify:sidebar`，退出 1，报 `SIDEBAR_CONTRACT_REJECTED`。旧白名单只有 0.34.0-alpha.3，未进入类型和注册器验证。不得放宽白名单来制造通过。
- 最关键的未决问题是原子拒绝。DSH 先记录 step/start，响应流和 assistant/message 也早于工具 guard，另有子代理自动结算。只有在真实宿主快照中验证拒绝无持久副作用、不扣步，才能开放相应能力。流缓冲只是候选策略。
- 旧实现只读审计的关键结论：不可整体发布；存在 CCE projection 授权风险、声明测试依赖被忽略的本地归档、CI 仍安装 Sidebar 0.32 而契约要求 0.34.0-alpha.3、VAF 最新候选为 REJECT、alpha 使用 latest 发布标签、若干机器路径与文档数字冲突。旧实现仅作对照，不在新分支修补。
- 上一会话曾遇到模型调用限制。`ccs-pirte-copy/gpt-6.3-astra` 多次因并发返回 429；随后该 persistent 槽位提示“本会话累计调用已达 100 次上限，请新开会话继续”。全新子会话仍立即返回同一 400，这是上一会话的结果。用户已明确禁止 `pirten`，后续只能派发 `ccs-pirte-copy/gpt-6.3-astra`。

## 4. 未完成事项与下一步第一条指令

1. 新会话先读本文件、`AGENTS.md`、`git status --short --branch`、`git log -3 --oneline`；确认当前分支 `feat/autonomous-mesh`。
2. 阅读上述四份草案，复跑 `spec.md` 第 5 节的源码检查，审阅只读范围、宿主原子性、强单人和官方 native Team 的配对基准及拟定阈值。记录用户确认后再冻结设计，保留未验证结论。
3. 冻结后从 `tasks.md` 的 T1 开始。先用确定性模型在隔离 DSH 中复现一次合法交付和一次分片未持有声明，先提交真实红灯再实施。若宿主步骤已经落盘，保留失败和上游需求，不能靠事后清理或缩小快照过关。每个短任务限制工具调用数，及时落盘、提交、推送。
4. 架构冻结后按红灯先行实现；每个可回退切片单独提交并推送。模型可见规则保持极少，安全/凭据/外部副作用/硬资源上限由宿主强制。

新会话首句发送：`阅读 HANDOFF.md 继续执行`。

## 5. T2 当前交接状态

- 独立 worktree：`E:\dsh-ATN-t2`。分支：`feat/mesh-t2`。主工作树 `E:\dsh-ATN` 未编辑。
- 红灯提交：`be9ae244d8c1bc2477b4047b832b5f9392989076`，`test(mesh): add native T2 peer routing red fixture [red]`。已推送 `origin/feat/mesh-t2`。
- 绿灯提交：`09366e3be3cc9ea139845317b1eafb24cedad639`，`feat(mesh): add native T2 custody adapter`。已推送 `origin/feat/mesh-t2`。
- 新增 `src/mesh/runtime.ts` 只负责按需读取凭证、受众、workspaceId 和 grant epoch 检查，邀请、名称解析、收件投递和冷恢复继续走 DSH 原生服务。未修改旧 CCE/VAF 或 Sidebar 白名单。
- 原生基线通过 3 项。策略聚焦用例通过 10/10。固定上下文与信息边界保护通过 29/29。`npm run typecheck`、`npm run build` 和 `git diff --check` 通过。
- 完整 T2 入口为 13 项，10 项通过、3 项保留红灯。红灯分别是未读拒发仍产生宿主 step/tool/retry 持久事件、撤权竞态仍可先接受冷恢复消息、撤权后旧正文仍进入下一次模型请求。详见 `docs/specs/autonomous-mesh/t2-report.md`。
- 这 3 项需要 DSH 在 pre-step、inbox/activation admission 和恢复上下文过滤处提供宿主原子边界。不得在插件测试中改成 skip、删除快照断言或伪造通过。

## 6. 关键约束与已排雷结论

- **模型限制**：只能派发 `ccs-pirte-copy/gpt-6.3-astra`；禁止 `ccs-pirten/gpt-6.3-astra` 及其他槽位。该模型不启用自动上下文压缩，单会话约 78–80 轮或接近 180K–200K tokens 必须再次写 HANDOFF 并停下。短任务、限制工具调用数、及时落盘提交。
- **Leader 约束**：leader 只负责拆解、派发、审查、集成和验收，不自行编码或调研；用户明确要求大改而非沿用旧 CCE/VAF 打补丁。
- **产品方向**：强模型自主决定拓扑、角色、协商、共享与收敛；宿主只强制身份/能力/权限、custody 与外部副作用、硬预算/并发上限、可靠传输、可观察性与失败封闭。避免重造僵化 DAG、FCFS、强制 Contract–Capability–Evidence 全套流程。
- **平台兼容**：必须针对原基线 DSH `0.2.3-alpha.4`、Better Sidebar `0.34.0-alpha.3` 真实接口验证；已知旧组合在 DSH 0.2.3 上 Sidebar 激活有兼容缺口，不能把契约检查冒充真实挂载。
- **新增平台目标**。上面列出的 0.4.0-alpha.1 与 0.36.0 是本轮最新源码组合，后续在隔离环境中按实际包、插件激活、原生侧栏渲染和用户操作分别取证。保留旧组合回归，两组结果分开。
- **工程硬约束**：行为变更先失败测试；不改写历史报告或实验归档；旧 ATN 8 工具固定上下文为 7956 字节（schema 6119 + 规则 1837），关闭 substrate 为 5910 字节，模型工具面变化时同步更新对应闸门测试；只声明有证据支持的事实。
- **回退策略**：旧实现只保留在 WIP 备份分支；新工作全部在 `feat/autonomous-mesh` 小步提交推送，禁止直接推 main 或强推覆盖远端。
