Status: draft (2026-12-25)

# 三命令参考核心报告

## 范围

本切片在 `feat/mesh-command-core` worktree 中实现了一个纯 TypeScript 参考模型，文件为 `src/mesh/command-core.ts`。它没有导入 DSH、Sidebar、网络、持久化或生产 preset，也没有从 `src/mesh/index.ts` 导出。

模型只执行三类判别命令。

- `query` 支持成员和材料指针、receipt、任务列表以及指定版本的 UTF-8 片段读取
- `contact` 支持邀请和定向发送
- `record` 支持创建任务和按 revision 做状态推进

命令本身不携带 actor、workspace、generation 或 grant 字段。每次调用都必须同时提供宿主生成的 `HostCall`。核心会把 actor、grant、workspace、root、run、generation、grantEpoch、能力集合和宿主预算作为准入条件重新核对。测试中加入模型伪造的 actor 字段，发送方仍来自 `HostCall`。

核心不声称能验证签名。`HostCall` 是宿主适配器已经验证并注入的输入，`rotateActor` 用来模拟宿主撤权或激活换代。

## 参考状态转移

`prepare` 先校验当前授权、稳定操作键、内容指纹和预算上界，然后保留 `pending` receipt 与 held 预算。`settle` 才提交业务效果。`failed` 释放预留，`unknown` 保留预留并禁止再次派发，`received` 提交一次效果。

receipt 的 `received` 表示参考模型中的送达事实。当前主线 receipt 接口使用 `accepted` 表示对应事实，真实适配时需要显式映射。`opened` 和 `adopted` 只能按状态顺序推进，发送者不能替收件者采纳。

材料读取只返回指针或指定字节范围。已读范围按 actor、generation 和 grantEpoch 保存。发送引用必须被当前代次实际打开的连续范围覆盖，并且还要在当前 share grant 内。任务更新使用 revision CAS，旧 revision 拒绝且不改变状态。

核心不创建 DAG、角色模板、固定调度顺序或强制邀请人数。成员、材料、任务和效果都由调用者提供或由参考状态转移产生。

## Lean 映射

| Lean 结果 | 参考模型对应 | 证据范围 |
|---|---|---|
| `Collaboration.roundtrip` 与 `merged_history` | `query` 在目录和片段读取间选择，`contact` 在 invite 和 send 间选择，`record` 保留任务版本语义 | 14 项契约测试覆盖五种动作。没有证明 TypeScript 与 Lean 状态机逐步双模拟 |
| `Information.pointer_only` | `query.materials` 只返回 `{ id, version }`，不返回正文 | 测试检查指针中不存在材料正文 |
| `Information.owned`、`content_needed` | 片段读取要求 grant，引用要求当前 actor 的已读范围 | 覆盖未授权读取、先引用后读取、读取后引用和代次隔离 |
| `Information.refute_global_dependence` | 核心只读取请求的片段。测试用第一份材料足以决定 OR 时确认第二份没有读取记录 | 这是状态记录测试，不是对任意模型策略的证明 |
| `Admission.denied_iff_unchanged` | 准入失败发生在写入 receipt、效果或预算之前 | 覆盖 grant、workspace、range、evidence、operation conflict、budget 和 cancel 拒绝 |
| `Resources.at_most_once` 与 `lost_receipt` | host operation tuple 生成稳定键。同键同内容 replay，同键不同内容 `operation-conflict`。unknown 不再派发 | 纯内存单线程模型中的性质已测。跨进程和并发提交仍未证明 |
| `Resources.stop_barrier` | `cancel` 后新命令返回 `cancelled`，不新增 receipt、效果或预算变化 | 只覆盖未准入的新命令。已在途工作的宿主停止顺序仍需实测 |
| `Resources.robust_iff_fits` | `upperBound` 先进入 held 预算，超过剩余额度的第二个操作拒绝，失败释放预留 | 当前模型只有一个标量预算维度，不代表主线多维 ledger |

## 已运行验证

- `node --import tsx/esm --test tests/unit/mesh/command-core.test.ts`，14/14 通过
- 独立 TypeScript 检查 `src/mesh/command-core.ts` 与对应测试，通过
- `npm run build`，通过
- `git diff --check`，通过

项目级 `npm run typecheck` 没有作为本切片的通过结论。当前 worktree 的依赖和既有测试类型环境仍报以下基线问题，未修改它们来迁就本切片。

- 缺少 `@deepseek-ai/dsh-workspace/types`
- 缺少 `@deepseek-ai/dsh-session-data`
- 现有 mesh kernel 使用的 `Agent.wake` 不在当前依赖类型中
- 现有 projection 测试使用的 `SessionProjectionRegistry.getProjections` 不在当前依赖类型中

构建只编译 `src/`，因此不能替代完整项目类型检查。完整 `npm test`、真实 Profile、Sidebar 挂载和 benchmark 本轮未运行。

## 与真实宿主的差距

参考模型没有实现以下宿主保证。

- 原始 JSON 解析、重复键拒绝、规范 JSON、签名和公钥验证
- DSH 收件箱、spawn、任务板、Session、流、错误、重试、日志、遥测、投影和缓存的真实出站审查
- Receipt WAL、崩溃恢复、跨进程锁和写入未知状态
- 并发调用在宿主最终提交点的原子占键、授权复核和预算复核
- 多维资源额度、供应商实际费用以及停止后的冷恢复屏障
- 真实 UTF-8 快照版本、字符边界和材料受众策略的宿主来源
- `received` 与真实受理、投递、模型上下文查阅之间的可观测对应
- 五种协作语义在 DSH 中的可用性、成本、清晰度和收益比较

因此本切片是 Lean 驱动的参考语义和差分 oracle。它支持测试命令编码、拒绝码、receipt 状态、幂等和状态转移。它不能替代生产 preset，也不能证明三命令比四命令或五命令更便宜、更清晰或更可靠。
