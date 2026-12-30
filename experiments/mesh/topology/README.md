# Mesh 拓扑和消息成本模拟器

给定相同的请求、节点状态和权限变化，比较经根中转、合法直联与共享材料。所有数据都是离线抽象模拟。时间单位是逻辑 tick。这里没有调用 DSH、模型、Profile 或 Sidebar，也没有测量 token、墙钟、答案质量或生产环境的安全性。

在仓库根目录用 Node 24.9+ 运行。默认输出一行 JSON，`--table` 输出 TSV。两种形式来自同一组结果。

```powershell
node experiments/mesh/topology/run.ts
node experiments/mesh/topology/run.ts --table
node --test tests/unit/mesh/topology.test.ts tests/unit/mesh/topology-report.test.ts
npm run typecheck
```

## 如何看结果

[示例驱动](run.ts) 将三种策略分别放入七个独立场景。默认一次单播、一次发布、一次读取各耗 1 tick，互不争用带宽。下表列出部分结果。最大延迟只在完成的请求上计算，需同时看完成数。空值在 JSON 中为 `null`，表格中为 `-`。

| 场景 | 策略 | 完成 | 最大延迟 | 单播 | 中转 | 重复送达 | 发布 | 成功读取 | 读取字节 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| pair | star | 1 | 2 | 2 | 1 | 0 | 0 | 0 | 0 |
| pair | direct | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 0 |
| pair | blackboard | 1 | 2 | 0 | 0 | 0 | 1 | 1 | 7 |
| fanout | star | 3 | 3 | 6 | 3 | 3 | 0 | 3 | 21 |
| fanout | direct | 3 | 2 | 3 | 0 | 1 | 0 | 3 | 21 |
| fanout | blackboard | 3 | 2 | 0 | 0 | 0 | 1 | 3 | 21 |

- `pair` 只要求 B 获知 A 已知的一项事实。单播允许直接转述，接收者没有因此获得原文查阅记录。共享板先发布定位符，B 再从固定材料集中读取。
- `fanout` 要求 B、C 核对原文。相同请求键的重放合并一次，B 换新键再读一次，贡献 7 个重复读取字节。共享板能复用一次发布，每次核对仍各自计费。星形策略逐请求转发，不合并公共前缀。
- `outage` 在 tick 1 令 B 离线，`reconnect` 在此基础上于 tick 4 恢复。三种策略的完成延迟依次为 6、6、5。直联首跳在截止时丢失，共享板已完成发布。将故障时刻或操作耗时换掉，顺序可能改变。
- `revoke` 在 tick 2 撤销 B 对该版本的权限。三组都无法完成核对，成功读取字节均为 0。先前已发生的尝试仍计入成本。`root-offline` 从 tick 0 暂停全部动作，包括直联。
- `counterexample` 使用[公开合成题库](../corpus/README.md)的 `topology-public-demo` 种子。只取一份 r1 和两份 r2 材料的版本、正文 JSON 字节及开放时点。把外部注入的 60,000 映射为逻辑时刻，假设 A 当时已知相应事实，B 逐份复核。三组各读 3 次、261 字节。没有运行评分、使用隐藏答案或判定成员是否发现反例。不可把这里的结果交给 [T6 统计](../README.md)当成真实运行。

## 接入自己的路由策略

[纯 TS 核心](simulator.ts) 只接收数据和策略。策略函数返回中转节点序列，空数组表示直达，`'board'` 表示共享板。下例从仓库根的 ES 模块调用，沿三条有向边转述后核对一次正文，得到 3 条单播、2 次中转和 4 tick 延迟。

```ts
import { simulate } from './experiments/mesh/topology/simulator.ts'

const result = simulate({
  root: 'R', nodes: ['A', 'R', 'C', 'B'],
  links: [['A', 'R'], ['R', 'C'], ['C', 'B']],
  facts: [{ id: 'f@1', source: 'A', content: '证据', allowed: ['A', 'R', 'C', 'B'] }],
  requests: [{ id: 'q1', at: 0, fact: 'f@1', to: 'B', verify: true }],
}, { name: 'relay', via: (_from, _to, root) => [root, 'C'] })
```

- `links` 只约束单播，省略表示所有不同节点之间可直联。缺边返回 `unreachable`，不改道。中转必须是已知节点，路径不许成环。源端就是目标时零跳，核对原物仍要读。策略须为确定性的纯函数，选路时只收到源、目标和根。
- 用唯一事实 ID 区分版本。省略 `allowed` 表示全员获准，显式空数组表示无人获准。重放同一请求 ID 时按最早到达的请求执行一次，事实、目标或核对要求冲突则报错。`ticks` 可独立设置 `send`、`publish`、`read` 的正整数耗时。时间和截止时刻必须是非负安全整数。
- 时钟跳到下一次状态变化、截止或请求到达。同刻先按输入顺序应用 `fail`、`reconnect`、`revoke` 等变化，再结算在途动作、接收入队请求、按请求到达顺序推进。同刻到达保留输入顺序。没有随机数、网络或轮询。
- 根控制面必须在线。当前动作的任一端或根离线，已发出的动作在原截止时记 `lost`。即使中途已重连也要重新发起该步。此前成功的步骤保留，假定不存在回执不明。无后续事件可推进时返回 `blocked`。这一假设无法推出真实宿主的恰好一次交付。
- 单播和读取在开始及完成时检查整条路径的权限。按节点和事实永久撤权，重连不会恢复权限。撤权中止尚未完成的请求，已发生的丢失仍计数。共享发布由源端独立授权，一份材料只需一次成功发布，撤销某位读者不会撤掉其他读者的入口。`@store` 是可信的常在线存储，发布后无需源端保持在线。目录发现、授权判定和存储本身无额外成本。

## 计数和适用范围

JSON 的 `outcomes` 给出每个唯一请求的状态和从到达到完成的延迟。`attempts` 按启动顺序列出端点、版本、时间及结果。共享发布的 `requestId` 为 `null`。跟踪只供实验者分析，不可作为成员可见的授权视图。

- `messages` 和 `writes` 分别计单播与发布尝试，含失败。`retellings` 是非源端发送的单播次数。`repeatMessages` 计同一接收节点再次成功收到同一事实的单播次数。中转和重复可重叠，不能直接相加。
- `reads` 只计成功交付的正文。`readBytes` 按原始字符串的 UTF-8 字节计，`repeatReadBytes` 只含同一节点重复打开同一事实的部分。没有计算消息文本、指针、协议头或提示大小。`duplicates` 是合并的请求数，`losses` 是中断的动作数，重试可在轨迹中逐次核对。

[边界测试](../../../tests/unit/mesh/topology.test.ts)与[报告测试](../../../tests/unit/mesh/topology-report.test.ts)对照[理论假设](../../../docs/specs/autonomous-mesh/theory.md)，只做有限实例检查。

1. [Routing](../../../formal/Mesh/Routing.lean) 的 `path_minimum` 和 `shortcut` 假定只有源头知道一个事实，每次只向一个相邻节点传递。对 d = 0…7 枚举每一步可达的知情节点集合，检查在 d 步之前到不了终点，并实跑 d 跳策略。不同端点有合法直边时只需 1 条，d ≥ 2 才严格节省。共享读取、广播、已有副本和重试不属于这一最短路径比较。
2. [Information](../../../formal/Mesh/Information.lean) 的 `vector_bound` 和 `vector_attained` 要求恢复任意 k 位向量，每次成功读取只揭示一个独立位，没有其他相关信道。对 k = 0…6 的全部 127 个向量检查 k 次读取可达。对 120 个不完整地址集合，翻转一个遗漏位，哪怕将所选地址各读两遍，观察仍一致而正确答案不同。短路 OR 在首位为真时只需一次读取。无法把 k 推广为一般任务的读取量或字节下界。

可在 `formal/` 用锁定的 Lean 工具链单独复核。内核重放不证明模拟器与 Lean 的逐步等价。

```powershell
lake build Mesh.Routing Mesh.Information
lake env leanchecker --fresh Mesh.Routing
lake env leanchecker --fresh Mesh.Information
```

**不能据此选出全局最优拓扑。** 这些例子固定了路由、受众、读取需求和故障时刻，假设并发无争用、共享板立即可发现。真实网络的排队、扇出规模、发现和鉴权成本、压缩、模型误述与决策质量都会改变代价。延迟、投递数和读取字节之间也没有给定统一权重。
