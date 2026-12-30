# 原生 N / P 离线核验

2026-12-26，基线 `2a8b5f0`，红灯 `acb9e4e`，探针 `0dee539`。**真实 N / P benchmark 均为 blocked。** 两个根会话使用真实 DSH Profile，Responses 回包和 usage 来自内存夹具。外部模型请求 0，实际派生 0，计分运行 0。没有测试成员间送达、真实费用或模型能力。

## 运行与判读

用 Node 24.24.0，设置 `DSH_SOURCE` 指向已构建、受信任且受跟踪文件干净的 DSH 检出 `e018ed8b99eca2bef24dcd5299146e4e9ab002c4`。本次使用版本 0.4.0-alpha.1。根项目依赖 0.2.3-alpha.4、全局 CLI 0.3.0-rc.3 和默认 Node 24.19.0 均未用作探针宿主。入口只接受离线参数。

```powershell
node experiments/mesh/native.mjs --offline
node --import tsx/esm --test tests/unit/mesh/native.test.ts
```

[入口](native.mjs) 在临时工作区和独立 HOME 下启动[探针](native-profile.mjs)，不继承日用 Profile 或提供方凭据。输出单行 JSON。退出 1 表示探针完成、实跑仍阻塞，退出 2 表示参数、环境或探针失败。未设置 `DSH_SOURCE` 时测试跳过 Profile 项。同步的 [ArmDriver](driver.ts) 只用于模拟，探针不接入排程、评分或统计。

| 观测项 | N | P |
|---|---|---|
| 官方 Web preset | standard，Team 开 | standard，Team 关 |
| 模型请求中的原生协作工具 | subagent、subagent_fork、list_agents、send_message、wait_agent | 同 N |
| team:policy 与 team_task_create/get/list/update | 有指引及全部四个工具 | 均无 |
| 成员与调用 | root 1 次，read-only | root 1 次，read-only |
| 合成 usage 与请求峰值 | 输入 3，输出 1，总计 4，峰值 1 | 同 N |
| 派生、同伴消息、结算通知 | 均 0 | 均 0 |

`arms[].calls` 记录实际观察到的成员、权限、工具顺序、模型、推理档和 usage。`communication` 只观察收件箱插入的发送方、接收方及类型。两个会话均无 Mesh 工具。探针关闭标题、重试及工具执行，未改变官方协作工具集。只读权限下仍看得到写入、Shell、Web 工具，未验证外部限权。

两组均实测 `maxDepth=1`、`maxActiveSubagents=8`。[示例计划](plan.v2.example.json) 的全树上限是同时 4 个模型请求、累计 8 次派生、64 个请求、120000 token、600 秒、262144 读出字节。活动子代理上限不能保证请求并发。探针每组只允许根的一次请求，未实施全树预算，也没有构造额外的 N_eq。

## 路由与阻塞依据

- DSH 的 `llm-pi-ai` 挂载隔离路由，协议 `openai-responses`，模型 ID 保留完整的 `ccs-pirte-copy/gpt-6.3-astra`，声明 `reasoningEfforts: { max: 'max' }`。根的 `agentOptions` 指定同一路由、完整模型名和 `reasoningEffort: 'max'`。两个请求在内存 fetch 截获点都得到完整模型名与 `reasoning.effort=max`。调用官方 `resolveChildAgentOptions` 检查无覆盖时继承相同选择，未启动孩子。真实网关是否接受请求、子成员覆盖及辅助调用是否严格同路由均未验证。
- 本机 Codex CLI 0.179.0 的目录含完整模型名和 max。离线 `codex app-server generate-json-schema` 显示 `thread/start` 可选 model、modelProvider，`turn/start` 可选 effort，支持协作工具事件和按线程、轮次归属的用量通知。锁定 DSH 的 `packages/subagent/subagent-codex/src/wire.ts` 只在启动时传可选 model，未显式传 provider 或 effort。该外部委派为一次性线程，没有 DSH 本地子 Session 或后续消息，无法代替 [T6](../../docs/specs/autonomous-mesh/tasks.md) 规定的两组。
- 独立锁安装后复跑 `node --import tsx/esm --test tests/integration/mesh/admission.test.ts`，1/4 通过，3 个未读负例仍红。组合负例留下步数变化、11 帧及接收方可见结果。见 [T1](../../docs/specs/autonomous-mesh/t1-admission.md)。宿主整轮原子拒绝仍阻塞。另跑 [v2 预算预检](README.md) 示例，未知价和缺少示例凭据，退出 1，请求 0。
- [新增测试](../../tests/unit/mesh/native.test.ts) 初跑 0/3，实现后 3/3。含新增项的 Mesh 单元测试与 fixed-context、information-boundary 合计 328/328，类型检查和构建通过。根安装遇既有 peer 冲突，本次使用 `npm ci --ignore-scripts --offline --force`，独立测试包使用 `npm ci --ignore-scripts --offline --prefix tests/integration/mesh`。未改锁文件、历史报告或既有测试期望。
