# HANDOFF

## 1. 当前总目标与验收标准

为 deepseek harness 与 better-sidebar clean-sheet 构建面向未来的 multi-agent network 插件：强模型自主决定拓扑、分工、协商和收敛；宿主只强制不可让渡的授权、custody、外部副作用、硬预算/停止、可靠提交与观察边界。当前方向已拒绝在旧 CCE/VAF 上修补。

验收必须是可编码规格 + Lean 4 模型内定理 + 真实 DSH/Sidebar 红绿证据 + 可证伪对照基准。未实测前禁止宣称“业界最先进/全面超越”。主题与产品代码仍是实验性 draft，生产启用保持关闭。

## 2. 已完成改动清单（主分支）

- 主分支 `feat/autonomous-mesh`，当前本地/远端 HEAD `a960c92`，工作树干净。
- 旧 CCE/VAF 已备份到远端 `codex/wip-legacy-cce-vaf-20261225`，检查点 `69e96ff`；只作对照。
- 调研/设计/规格/审查：`docs/specs/autonomous-mesh/{research,design,spec,tasks,review,theory}.md`。产品原则收敛为 `query / contact / record` 三命令候选；五工具只是候选可读 API。
- T1 原子拒绝证伪：红灯 `bb519b3`、补强红灯 `2083283`、宿主限制报告 `8f4b152`。真实 DSH 0.4 在审查前持久化 turn/inbox/pre-step/message；原始流监听顺序、工具 guard、`Error.cause -> turn/end` 均可泄露。插件层无法保证整轮原子无副作用拒绝；需宿主暂存/裁决/一次提交或丢弃。
- T2 薄适配器：红灯 `be9ae24`、绿灯 `09366e3`、交接 `4d02f42`，主集成通过 `3918dfe`。原生直联/二级委派可行；完整 T2 10/13，保留未读持久事件、撤权竞态、旧正文再注入 3 个宿主红灯。
- T2 独立审查 `t2-review.md`：提交 `1b6cbd4`。修正计数：原生对照 3/3、绿色策略 7/7，报告的 10/10 混入原生对照；拒绝错误码曾被改写。P0：受众检查不统一、Actor 缺 root/run/generation、阅读 grant 不结构化、冷恢复取消失效、历史正文可再送。不得把全部问题归因宿主。
- Lean 第一轮：6 个证明模块、63 条显式定理、553 个受审计声明，无 `sorry`/自定义公理，仅标准公理；`lake build`、`leanchecker --verbose/--fresh`、`Audit.lean warningAsError` 通过。证明原子拒绝必要条件、非干扰/读取下界、资源停止、最小步数与路由下界；未证真实 DSH 对应、有限时间停机、全局最优拓扑/token 成本。集成到 `147c653`，规格吸收提交 `642e9e0`。
- Benchmark v1：红灯 `b3c7871`、绿灯 `e0d0bf2`；v2：红灯 `5de47ff`、绿灯 `a960c92`。v1+v2 定向 29/29；主树 `npm run typecheck` 退出 0。v2 含共享簇整簇重采样、五项置信界、保留与“至少+5pt”声明分离、缺测/零成本/硬门优先级；尚无真实模型收益证据。

## 3. 已运行验证与真实结果

- 主树：`git status` 干净，`feat/autonomous-mesh == origin/feat/autonomous-mesh == a960c92`；v1+v2 29/29，typecheck 通过。
- T1：4 项测试收集，正例通过，3 个未读负例失败；组合响应公开 11 帧/持久事件 19–27；整段缓冲仍新增 7 事件、1 步、2 帧；交换监听顺序后原始监听器从 0 变 9 块；`Error.cause` 正文进入 25 号 `turn/end`。
- T2：独立夹具 DSH 0.4.0-alpha.1 全套；原生 3/3、绿色聚焦 7/7、完整 T2 10/13（3 宿主红灯）、旧保护 29/29，typecheck/build 通过（集成时）。报告/审查中的归因以 `t2-review.md` 为准。
- 旧全量基线：1335 项中 1332 通过、2 跳过、1 个已知历史归档差异；不得改历史期望。
- 在途工作树已有初步证据但尚未最终验收：T3 复现峰占 3 槽（限 2）与取消后迟到 wake 触发请求；T5 复现历史分页/固定游标/follow 首帧带出正文；eval corpus 首轮宽松对照有 13 项本应失败；POC 已有未提交上游修改并出现显式 atomic 红灯 `evidence-not-owned` vs 实际 `atomic-turn-failed`。最终以各线程完成报告与测试为准。

## 4. 未完成事项与下一步第一条指令

1. 新会话先读本文件、`AGENTS.md`、`git status --short --branch`、`git log -12 --oneline --decorate`、`git worktree list`，再调用 `list_threads` 核对下列活跃线程最新状态。
2. **必须等某个线程完成后，再审查其 worktree diff、报告与真实测试，串行 cherry-pick 到主分支并推送。** 同一时刻不要两个会话写主树。所有推送用普通 push，不改历史/不强推。
3. 优先级：
   - 上游原子轮 POC：完成单步无工具显式 atomic call 红绿、生成 patch 到 `feat/dsh-atomic-poc`；工具批次/自动结算/日志等未覆盖项保留缺口。
   - T2 remediation：按 `t2-review.md` 修统一受众、Actor root/run/generation 与 workspaceRegistry、结构化 UTF-8 read grant/代次/成功交付、取消传播、历史再注入阻断；保留宿主红灯，不改弱断言/计数。
   - T3/T4/T5/guard/ledger/UI/command-core/eval-corpus/egress-map/threat/docs/host-requirements 各分支完成后逐个集成。
   - 主分支集成后重跑对应定向、旧保护、typecheck/build、Lean（若 formal 变更）、git diff --check；实时更新声明与验证范围。
4. 模型限制：只能派发 `ccs-pirte-copy/gpt-6.3-astra`。单顶层会话 100 轮/250K 且不能自动压缩；系统错误若是 100 轮/上下文压缩，启动全新同模型顶层会话并指向原 worktree/branch 续作，不重置未提交改动。当前应用并发上限 16。

### 活跃线程（交接时快照；以实时状态为准）

| 线程 ID | 工作树/分支 | 任务 |
|---|---|---|
| `01a2aeee-dfca-7441-82b7-1e463f5bdab6` | `E:\deepseek-harness-atomic` / `E:\dsh-ATN-atomic-doc`；`feat/dsh-atomic-poc` | 上游原子轮最小单步无工具 POC、补丁/报告 |
| `01a2aef2-97fc-7b30-be51-2cbe1453b617` | `E:\dsh-ATN-t3`；`feat/mesh-t3` | T3 全树并发准入/取消红灯与报告 |
| `01a2aef2-a210-71d1-962b-f0708b3dff63` | `E:\dsh-ATN-t4`；`feat/mesh-t4` | T4 Team 开关/原生任务 revision 交接 |
| `01a2aefc-69e8-7751-b27c-86b0070afaf1` | `E:\dsh-ATN-t5`；`feat/mesh-t5` | T5 观察边界续作/Sidebar 证据 |
| `01a2aef2-9ec5-76f3-912a-6135c571022f` | `E:\dsh-ATN-eval-corpus`；`feat/mesh-eval-corpus` | 合成题族/隐藏 oracle/防作弊判分 |
| `01a2aef2-9b46-7980-8fb4-4a332ab779a7` | `E:\dsh-ATN-command-core`；`feat/mesh-command-core` | Lean 驱动三命令纯参考核心 |
| `01a2aef6-4ad5-7a83-bf8a-6a8dab1c1ab2` | `E:\dsh-ATN-t2-remediation`；`feat/mesh-t2-remediation` | T2 审查 P0 插件修复 |
| `01a2aef6-4dd8-79c0-95be-a43dda65d6bc` | `E:\dsh-ATN-custody`；`feat/mesh-custody-guard` | 出站 custody guard 隔离原型 |
| `01a2aef6-52ea-7b53-9969-677aeac77d59` | `E:\dsh-ATN-mesh-ui`；`feat/mesh-sidebar-ui` | Sidebar 只读协作视图原型 |
| `01a2aef6-579d-7ed1-9930-986bf06b6e09` | `E:\dsh-ATN-theory-host`；`feat/mesh-theory-host` | Lean 第二轮宿主原子边界证明 |
| `01a2aef6-5022-7af3-8930-5496f16a95b0` | `E:\dsh-ATN-docs-reconcile`；`feat/mesh-docs-reconcile` | 现行文档/声明一致性（不改历史） |
| `01a2aef6-5547-7bd0-b3d6-2c0321315ce3` | `E:\dsh-ATN-ledger`；`feat/mesh-ledger` | 全树预算/费用纯账本核心 |
| `01a2aefb-bf5c-7bb2-b095-508817acdae1` | `E:\dsh-ATN-threat`；`feat/mesh-threat-model` | 防御性安全/隐私/可靠性需求矩阵 |
| `01a2aef6-59da-72a2-98ac-ffa9d788c43d` | `E:\dsh-ATN-channels`；`feat/mesh-egress-map` | 全出站通道机器可读地图/校验 |
| `01a2aefb-da39-7741-b876-ffe12b07ffa9` | `E:\dsh-ATN-host-req`；`feat/mesh-host-requirements` | DSH 最小宿主能力需求契约 |

## 5. 关键约束与已排雷结论

- 只允许 `ccs-pirte-copy/gpt-6.3-astra`；禁止 `ccs-pirten` 和其它模型槽位。Leader 只调度/审查/集成，不自行编码。
- 极简方向：模型自主决定协作；宿主只守授权、custody、外部副作用、硬资源/停止、可靠提交与可观察边界。拒绝重新引入僵化 DAG/FCFS/强制 Contract–Evidence 全套流程。
- T1 已证：只在工具 guard/流包装层“拦截”不构成无副作用原子拒绝；错误/cause、原始流监听顺序、持久事件、自动结算、日志/遥测、历史再注入必须统一纳入宿主裁决或明确列为不可保证缺口。
- T2 报告不能直接当验收：以独立 `t2-review.md` 为准；任何断言/错误码/计数调整必须单独留证。
- Lean 已证的是模型内结论，不能替代真实 DSH 对应、真实 token/成本/延迟或产品基准；`t3/t5/POC` 初步红灯未完成最终验收。
- 工程硬约束：行为变化红灯先行；不改写历史报告/实验归档/期望掩盖失败；旧 ATN 固定上下文 7956（schema 6119+规则1837）、关闭 substrate 5910，模型工具面改变同步闸门；旧 Sidebar 白名单不得冒充真实挂载。
- 回退策略：每个分支/切片独立提交并推送；旧实现只在 WIP 备份分支；主分支只接受已验证提交，禁止强推/main 直推。
