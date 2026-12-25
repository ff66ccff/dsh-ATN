# HANDOFF

## 1. 当前总目标与验收标准

为 deepseek harness 与 better-sidebar 做 clean-sheet、面向未来的 multi-agent network 插件：信任强模型、仅保留宿主不可让渡的极小安全/资源边界，以动态自治协作激发涌现能力；不再对旧 ATN/CCE/VAF 做局部修补。验收需同时具备可编码规格、红灯先行的端到端实现、真实 Harness/Sidebar 适配证据，以及以官方 native team、强 single-agent 等为对照的可复现基准；未实测前不得宣称“全面超越”。

## 2. 已完成改动清单

- 旧 CCE/VAF 工作已原样保全为不可发布 WIP 检查点：`69e96ff5cc45ebb16aea425d073fc9c4c699742f`（`wip: checkpoint legacy CCE and VAF before mesh redesign`），已推送至远端独立分支 `codex/wip-legacy-cce-vaf-20261225`。
- 新开发分支 `feat/autonomous-mesh` 从上述检查点创建并已设置远端跟踪。
- 根目录 `.tmp_*` 前 7 个临时文件已写入本地 `.git/info/exclude`，文件未删除、未提交。
- `feat/autonomous-mesh` 当前 HEAD 为 `6ea87a2`：新增 `docs/specs/autonomous-mesh/research.md`（267 行）。**该提交由错误派发的 `ccs-pirten/gpt-6.3-astra` 生成，来源不合规，不得作为正式设计依据；必须撤销或由合规模型彻底重写并重新提交。**
- 尚无下一代业务源码、协议、测试或 benchmark 实现。

## 3. 已运行验证与真实结果

- Git 检查点验证：旧工作 192 个文件进入 WIP 备份提交，7 个 `.tmp_*` 排除；检查点远端 SHA 与本地一致；随后 `git status` 为干净工作树。
- 备份后未运行类型检查、测试、构建或真实 Profile 烟测；不得把历史审计或旧 WIP 结果写成当前新架构已验证。
- 旧实现只读审计的关键结论：不可整体发布；存在 CCE projection 授权风险、声明测试依赖被忽略的本地归档、CI 仍安装 Sidebar 0.32 而契约要求 0.34.0-alpha.3、VAF 最新候选为 REJECT、alpha 使用 latest 发布标签、若干机器路径与文档数字冲突。旧实现仅作对照，不在新分支修补。
- 模型执行结果：`ccs-pirte-copy/gpt-6.3-astra` 多次因并发返回 429；随后该 persistent 槽位提示“本会话累计调用已达 100 次上限，请新开会话继续”。全新子会话仍立即返回同一 400，因此当前顶层会话内无法再派出合规模型。用户已明确禁止 `pirten`，后续只能派发 `ccs-pirte-copy/gpt-6.3-astra`。

## 4. 未完成事项与下一步第一条指令

1. 新会话先读本文件、`AGENTS.md`、`git status --short --branch`、`git log -3 --oneline`；确认当前分支 `feat/autonomous-mesh`。
2. 先处理不合规提交 `6ea87a2`：用合规模型在新的顶层会话中撤销该提交对 `research.md` 的引入（建议新增 revert 提交以保留透明历史，不改写/强推已有远端），随后只用 `ccs-pirte-copy/gpt-6.3-astra` 分短任务核实权威来源、重写 `docs/specs/autonomous-mesh/research.md` 并推送。
3. 再依次派发短任务产出 `docs/specs/autonomous-mesh/design.md`、`spec.md`、`tasks.md`：明确 5–8 条不可再少的协作原语、宿主强制边界、Harness/Sidebar 原生集成、可证伪基准和首个垂直切片。每个短任务限制工具调用数，先落盘、提交、推送。
4. 架构冻结后按红灯先行实现；每个可回退切片单独提交并推送。模型可见规则保持极少，安全/凭据/外部副作用/硬资源上限由宿主强制。

新会话首句发送：`阅读 HANDOFF.md 继续执行`。

## 5. 关键约束与已排雷结论

- **模型限制**：只能派发 `ccs-pirte-copy/gpt-6.3-astra`；禁止 `ccs-pirten/gpt-6.3-astra` 及其他槽位。该模型不启用自动上下文压缩，单会话约 78–80 轮或接近 180K–200K tokens 必须再次写 HANDOFF 并停下。短任务、限制工具调用数、及时落盘提交。
- **Leader 约束**：leader 只负责拆解、派发、审查、集成和验收，不自行编码或调研；用户明确要求大改而非沿用旧 CCE/VAF 打补丁。
- **产品方向**：强模型自主决定拓扑、角色、协商、共享与收敛；宿主只强制身份/能力/权限、custody 与外部副作用、硬预算/并发上限、可靠传输、可观察性与失败封闭。避免重造僵化 DAG、FCFS、强制 Contract–Capability–Evidence 全套流程。
- **平台兼容**：必须针对当前 DSH `0.2.3-alpha.4`、Better Sidebar `0.34.0-alpha.3` 真实接口验证；已知旧组合在 DSH 0.2.3 上 Sidebar 激活有兼容缺口，不能把契约检查冒充真实挂载。
- **工程硬约束**：行为变更先失败测试；不改写历史报告或实验归档；旧 ATN 8 工具固定上下文为 7956 字节（schema 6119 + 规则 1837），关闭 substrate 为 5910 字节，模型工具面变化时同步更新对应闸门测试；只声明有证据支持的事实。
- **回退策略**：旧实现只保留在 WIP 备份分支；新工作全部在 `feat/autonomous-mesh` 小步提交推送，禁止直接推 main 或强推覆盖远端。
