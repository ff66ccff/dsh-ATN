Status: draft (2026-12-30)

# Clean-Slate v3 D4 推理驱动与受控工作区验证报告

在 `feat/sota-v3-d4-dsh-workspace` 的专属 worktree 内，从 `8240500` 合入蓝图 `5802d9c`，合并提交为 `03222fb`。本报告对应代码 `f308bdd`。D4 定向测试 27/27，旧边界回归 40/40，类型检查、生产构建均通过。实验使用真实 DSH 0.4.1-alpha.1、脚本适配器、JSONL 和临时 Git 仓库，无供应商请求。

## 交付范围

| 路径 | 内容 |
| --- | --- |
| `src/mesh/v3/dsh.ts` | `dispatchReasoning`、`readMeshRequest`、`parseCandidate`、`normalizeUsage`、`AttemptError` |
| `src/mesh/v3/workspace.ts` | `resourcesOverlap` 和候选工作树的创建、编辑、检查、合并、发布、释放 |
| `tests/integration/mesh/v3/dsh-driver.test.ts` | 14 项 DSH、协议与用量测试 |
| `tests/unit/mesh/v3/workspace.test.ts` | 13 项路径、写入、联合检查与真实 Git 测试 |
| `docs/specs/sota-mesh-v2/v3-d4-driver-report.md` | 本报告 |

## 红灯与修复记录

| 提交或阶段 | 实测结果 |
| --- | --- |
| 合并后基线 | `npm ci --ignore-scripts --loglevel=error` 退出 0，安装 187 个包。系统 Node 下 `npm run typecheck` 退出 0 |
| `33a456c` RED | 下列 D4 命令退出 1，两个测试文件均因对应模块不存在而触发 `ERR_MODULE_NOT_FOUND`，0/2 个文件通过。此时行为断言尚未执行 |
| DSH 首轮 | 4/9 通过。定位到 `dsh.ts` 的 `checkpoint` 在原生 turn 外写入请求头，V4 读取器拒绝。改为在同一批次依次追加 turn、step 和 header，调用结束时关闭 step 与 turn |
| DSH 冷重放复测 | 8/9 通过。原断言把系统提示内的事实枚举当成了输出。改用仅出现在脚本回答中的标记，同时逐项断言重放事件序列，无模型消息投影 |
| `9305653` GREEN | DSH 9/9，工作区 10/10，类型检查通过 |
| `64425c5` RED | 追加 8 项中 2 项通过、6 项失败。覆盖输出上限被宿主下调、截断用量遗失、额外内容块、目录尾分隔符、验收文件缺失、发布前目录变脏 |
| `f308bdd` GREEN | 追加切片 8/8，完整 D4 27/27。详情见下表 |

## 最终复跑

Windows，Git 2.45.1.windows.1，npm 11.17.0。默认 Node 24.19.0 低于项目 `engines.node`。从本地 npm 缓存离线提取 `node-win-x64@24.22.3` 到该 worktree 的 `node_modules/.d4-node-24/`，仅调整验证进程的 PATH 和临时目录。未改动项目依赖、锁文件或全局 Node。旧回归生成的临时文件和缓存也保留在这个忽略目录内。

| 验证 | Node 24.19.0 | Node 24.22.3 |
| --- | --- | --- |
| `npm run typecheck` | 退出 0 | 退出 0 |
| `npm run build` | 退出 0 | 退出 0 |
| D4 定向 | 27 通过，0 失败，0 跳过，62836.2404 ms | 27 通过，0 失败，0 跳过，41883.2635 ms |
| 旧边界回归 | 40 通过，0 失败，0 跳过，13177.6774 ms | 40 通过，0 失败，0 跳过，10278.3433 ms |

两个版本都执行了下列命令。各版本结果单列，未累加重复测试。

```sh
npm run typecheck
npm run build
node --import tsx/esm --test tests/unit/mesh/v3/workspace.test.ts tests/integration/mesh/v3/dsh-driver.test.ts
node --import tsx/esm --test tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts tests/integration/mesh/host-bridge.test.ts tests/unit/mesh/kernel/workspace.test.ts tests/integration/mesh/kernel/workspace.test.ts
```

## 实际接口和验证结论

### 一次派发与重放

- D5 传入隔离 Session、已授权切片、路由白名单、`opId`、`attemptId`、`reservationId`、输出上限、即时授权回调及可选取消信号。匹配唯一 provider/model。实际 API 为 `ctx.llm.listModels(provider)`。目录可用时必须命中。最大输出、路由族、披露许可和无隐式重试声明取自可信策略。私有切片仅允许同族且显式允许的路由。
- **原生事件兼容决定**。该版本的持久化读取器使用固定事件目录，普通 `Session.append` 无法给任意新顶层类型设置可忽略标记。采用原生 `request/header` 的 `data['mesh-v3/request']` 保存版本 1 记录。读取方使用 `readMeshRequest(event)`，不能按顶层事件名过滤。未修改上游目录。冷重放由新建的 Cordis 上下文直接打开 JSONL，逐项比对路由、配置、操作号、材料、系统提示与重建消息。
- 真实 `Session.append` 在准备前完成。要求 `ctx.sessions.flush(session)` 返回 true，等待实际后端 `flush()`，再按序号回读比对。无后端、监听器未确认、刷新失败均不准备调用。会话内重复操作、尝试或预留及并发重复请求被拦截。刷新无法确认时保留待对账状态。
- 在 `prepareCall` 和 `stream` 前分别执行 `recheckAuth`。冻结配置须与准备结果一致。若路由有默认推理强度，宿主应显式提供匹配值。按锁定版单文本输入的输出上限规则拒绝会被下调的请求。没有 AgentLoop、Team、子代理、shell、patch、ptc、工具声明和自动重试循环。
- 仅从已组装的文本块读取结果，遇工具帧立即取消。正常结束后严格校验五种互斥候选及字段边界。只用最后一个用量样本，U/H/W/O 分别对应未缓存输入、缓存读、缓存写、输出。推理量已包含在输出中。四项齐全时校验总数，明细缺失但有总数时为 `total_only`，无可信总数也无完整明细时为 `missing`。无效候选和截断调用的终值通过 `AttemptError.usage` 保留。

### 写入与发布

- `resourcesOverlap` 对完整写集先做校验，覆盖目录包含、大小写与盘符、反斜杠、保守通配前缀、重命名两端和逻辑资源。写入只允许宿主枚举的相对路径别名。首版只替换既有 UTF-8 普通文件的有限 UTF-16 区间，拒绝链接、越界、冻结路径、基线不符和未受管 HEAD。
- `createCandidateWorktree` 建立 detached 工作树并记录 Git common directory。每次 `applyControlledEdit` 对照 HEAD 的 blob 和工作文件字节，调用同步 `verifyLease({runId, epoch, workRev, root, fence, target})`，落盘前再核对路径和字节。每次成功编辑只提交该路径到候选 HEAD。
- `computeMergeCandidate` 以当前集成目标计算合并树。通过 `--no-renames` 检查候选差异和合并实际差异。联合 `runFrozenChecks(worktree, review)` 使用独立索引导出无 .git 的快照，调用预先登记的宿主验收函数。局部检查不授予发布资格。失败与不可用分别返回 `failed-check` 和 `check-unavailable`。
- `commitReviewedIntegration` 核对已检查的 `base, head, target, tree, paths, fence, epoch, checksVersion`，重新计算合并结果并复核租约及工作树。只以 `git update-ref --no-deref <ref> <newOid> <expectedOldOid>` 推进 `refs/mesh-v3/<run>/integration`。测试在最后复核中实际改变引用，旧审批 CAS 失败，原分支未被执行器推进。脏树、冲突和未合并提交保留，`disposeCandidateWorktree` 不强制删除。

## 适用边界

按规格与状态安全两方面在当前会话内复核。蓝图合并后的基线没有 D1、D3、D5 实现，D4 暴露独立值对象和即时回调。D5 仍需负责真实权限、证据所有权、跨会话预算和预留、租约有效期及单写串行化，宿主需确认适配器及 `llm/stream` 插件不另行重试。受控目录要求排除旁路写者。验收快照提供文件隔离，运行不可信程序仍需宿主提供受限环境。集成引用不代表最终交付。

本次未运行全仓 `npm test`、真实 Profile、真实供应商或生产 Mesh 验收。未启用入口、调整既有工具面、修改历史结果或声称解决宿主整轮原子拒绝。
