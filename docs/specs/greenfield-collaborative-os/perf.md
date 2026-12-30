Status: approved (2026-12-06)

# dsh-ATN 0.7.0 控制面基线（Phase 0）

## 1. 方法

- 测量脚本：[bench/control-plane.ts](../../bench/control-plane.ts)。
- 真实 Harness deterministic kernel；仅模型决策为脚本化，无付费调用。
- 固定单 NetworkRecord；每个样本前恢复到同一 snapshot，恢复与 GC 不计入耗时。
- 每组 5 次预热、100 次独立样本；报告 P50/P95/P99、ops/s 和 heap delta。
- 场景：N=8/T=64/M=128、N=32/T=256/M=128、N=128/T=1024/M=128。
- 环境：Windows x64、Node v24.19.0、AMD Ryzen 9 8945HX、32 GiB RAM。
- 基线提交：`246fcc43c23ae289a42beeaed8779fa18497cd4e`；完整 source hash 在原始 JSON。

## 2. 结果

### 2.1 P95 延迟（ms）

| 操作 | N=8 | N=32 | N=128 |
|---|---:|---:|---:|
| network.read | 0.0764 | 0.0787 | 0.0778 |
| tasks.read | 0.2229 | 0.2012 | 0.5544 |
| peers.read | 0.2721 | 0.5159 | 2.9996 |
| peers.discover | 0.6051 | 2.7461 | 87.1474 |
| status.read | 0.5228 | 0.6863 | 3.8038 |
| substrate.search | 0.7970 | 0.8397 | 1.4096 |
| substrate.visit | 0.3546 | 0.4514 | 1.0943 |
| substrate.publish | 0.3673 | 0.4562 | 1.1165 |
| topology.rewire | 0.4054 | 0.5921 | 2.3188 |
| step.admit | 0.2424 | 0.3387 | 0.9953 |
| scheduler.tick | 0.3258 | 0.4236 | 1.1216 |
| observer.export | 0.7886 | 0.7481 | 0.8741 |

### 2.2 关键观察

- `peers.discover` 是当前最差热点：N=128 时 P95 87.15ms，约 12.38 ops/s；与 O(N×T) 扫描和重复知识/反馈投影一致。
- `peers.read` 与 `status.read` 随 N/T 明显增长；N=128 P95 分别约 3.00ms 和 3.80ms。
- `substrate.search`、`visit`、`publish` 在 M=128 时已产生 0.5–1.6MB 级 heap delta；全量 token 化、citers 扫描和整记录复制是主要嫌疑。
- `network.read` 已接近内存读取下限，1000× 不能作为所有操作的统一目标；必须按操作混合和绝对延迟分别裁决。
- N=128 `peers.discover` 的 heap delta 中位数为负，说明单样本 heap delta 受 GC 影响，不能当作泄漏或真实分配量；后续使用 allocation profiling 与 soak。

## 3. 原始工件

- [N=8 原始结果](../../.artifacts/bench/control-plane-n8-20261206.json)
- [N=32 原始结果](../../.artifacts/bench/control-plane-n32-20261206.json)
- [N=128 原始结果](../../.artifacts/bench/control-plane-n128-20261206.json)

## 4. 限制

- 这是控制面微基准，不是端到端模型任务墙钟。
- 使用 MemoryNetworkStore；真实 JSON/SQLite 持久化的 fsync 成本未包含。
- 每个样本前重置状态，未测长期日志增长、索引膨胀和 soak。
- 未做 CPU profile、allocation profile、并发吞吐或多进程一致性。
- 1000× 研究 gate 必须固定操作混合、冷/热态、fsync 语义和绝对 p95；不能把本表所有操作打包宣称 1000×。

## 5. CCE 垂直切片基准（2026-12-06）

使用 [bench/cce-control-plane.ts](../../bench/cce-control-plane.ts)，每组 5 次预热、100 次样本；每个样本使用全新确定性 fixture，setup 与 GC 不计入耗时。

### 5.1 P95 延迟（ms）

| 操作 | N=8 | N=32 | N=128 |
|---|---:|---:|---:|
| mission.create | 0.3437 | 0.5481 | 1.2624 |
| contract.claim | 0.2727 | 0.3452 | 0.6059 |
| artifact.publish | 0.2946 | 0.3241 | 0.7135 |
| budget.reserve | 0.2108 | 0.2758 | 0.6438 |
| snapshot | 0.0608 | 0.0917 | 0.2539 |
| journal.replay | 0.3230 | 0.4425 | 1.0655 |

原始结果：[N=8](../../.artifacts/bench/cce-control-plane-n8-20261206.json)、[N=32](../../.artifacts/bench/cce-control-plane-n32-20261206.json)、[N=128](../../.artifacts/bench/cce-control-plane-n128-20261206.json)。

### 5.2 裁决

- CCE 已具备可复现控制面基线，但**尚未证明 1000× 加速**。
- 两套基准的操作集合不同：旧版测网络/拓扑/substrate，CCE 测 Mission/Contract/Artifact/Budget/Journal，不能直接相除得到加速比。
- N=128 时 mission.create P95 1.26ms、journal.replay P95 1.07ms；后续优化对象是全量 snapshot clone、Zod 解析、hash canonicalization 与 replay 全量重放。
- 99% 成本目标仍需真实模型配对基准；本表不含模型推理、账单或任务质量。

## 6. Copy-on-write 追加优化（2026-12-06）

优化对象：[journal.ts](../../src/cce/journal.ts) 的 append/read 路径。

- 追加不再 `structuredClone` 整份快照，只复制该命令会改动的顶层记录表，并先隔离会被原位修改的单条 Contract / Reservation。
- 事件 hash 与幂等键复用同一份 canonical payload 序列化；`validateEvent` 仍用通用编码器重算全链 hash，任何分歧都会 fail-closed。
- 新增 `Journal.view()`：admission 热路径读取只读视图而不复制；视图稳定性由“追加从不修改已发出视图可达对象”保证，并有专项测试。

### 6.1 P95 延迟对比（ms，100 样本，5 次预热，同机同 fixture）

| 操作 | N=128 优化前 | N=128 优化后 | 比值 |
|---|---:|---:|---:|
| mission.create | 1.2624 | 0.9545 | 1.32× |
| contract.claim | 0.6059 | 0.1431 | 4.23× |
| artifact.publish | 0.7135 | 0.1525 | 4.68× |
| budget.reserve | 0.6438 | 0.1341 | 4.80× |
| snapshot | 0.2539 | 0.2517 | 1.01× |
| journal.replay | 1.0655 | 1.0987 | 0.97× |

原始结果：[优化后 N=8](../../.artifacts/bench/cce-cow-n8-20261206.json)、[N=32](../../.artifacts/bench/cce-cow-n32-20261206.json)、[N=128](../../.artifacts/bench/cce-cow-n128-20261206.json)；优化前见 §5。

### 6.2 裁决

- 三个纯判定命令（claim / publish / reserve）提升约 4.2–4.8×，因为其原有成本几乎全部是整份快照深拷贝。
- `mission.create` 只提升 1.32×：其成本由 128 个 Contract 的 Zod 校验、canonical 序列化与 Contract 表复制构成，均随命令自身规模增长，与快照规模无关。
- `snapshot` 与 `journal.replay` 基本不变：前者按契约必须返回可修改的深拷贝，后者本就是全量重放；二者是当前的剩余热点。
- **仍未达到 1000×**。绝对 P95 已在亚毫秒到毫秒级；后续 1000× 需要改变契约（例如不再返回可修改快照、增量投影与持久化日志），属于独立设计议题，不能用现有微基准宣称。

## 7. CCE 固定上下文成本（2026-12-06）

测量脚本：[bench/cce-context-cost.ts](../../bench/cce-context-cost.ts)。真实 kernel + CCE preset，统计模型可见的工具定义 UTF-8 字节，零模型调用。

| Preset | 工具数 | 工具 schema 字节 |
|---|---:|---:|
| CCE Mesh | 5 | 3,122 |
| ATN | 8 | 6,303 |

- CCE 的工具面比 ATN 少 3 个，固定 schema 成本约为其一半。
- 该数字**只含工具 schema**，不含会话历史、persona 前缀或工具返回；不能当作端到端 token 成本。
- `tests/integration/cce/context-budget.test.ts` 把 CCE 固定在 `<= 3,600` 字节并断言两个 preset 不互相泄漏工具，防止静默膨胀。

### 7.1 端到端 DAG 场景（零模型调用）

`tests/integration/cce/mission-dag.test.ts` 证明：

- 依赖未验收的 Contract 无法被 claim（经真实 `cce_claim` 工具，拒绝且不产生 lease）。
- 宿主逐一 `accepted` 后，依赖 Contract 才可 claim、publish（带两个输入 Artifact 的 provenance）、submit。
- 三个 Artifact 全部内容寻址入库；全部 Contract accepted 后 Mission 由投影变为 `settled`。
- 该场景也实际触发了模型步预算闸门：预算耗尽后模型步被拒绝，脚本队列剩余命令不再执行。

这是**协议正确性**证据，不是模型质量证据。

### 7.2 事件游标读取（N=128，127 条事件）

adapter 每次 admission 的 reconcile 与客户端增量轮询都只需要「游标之后」的事件，但旧实现先深拷贝整段日志再切片。新增 `Journal.eventsSince(cursor)` 后：

| 读法 | P95 | ops/s |
|---|---:|---:|
| `events.cursor`（新） | **0.0043 ms** | 424,809 |
| `events.clone-all`（旧等价：`events().slice(1)`） | 0.4003 ms | 3,043 |

约 **93×**，且这是可归因的同一操作对比（相邻两个 bench case，共享同一 fixture）。

- 返回的是浅拷贝数组；事件对象不可变，契约要求调用方只读。
- `snapshot()` 与 `replay` 未变（仍是深拷贝/全量重放）。
- 原始结果：[cce-cursor-n128-20261206.json](../../.artifacts/bench/cce-cursor-n128-20261206.json)。

### 7.3 适配器快照读取缓存

`CceDshAdapter.snapshot()` 此前每次调用都 `new InMemoryJournal().replay(events)`：对 N=128、约 5 条事件的日志 P95 1.05 ms，且每次 UI 轮询或 `cce_status` 都付一次。现在按 `(sessionId, eventCount, lastHash)` 缓存上一次通过校验的重放结果，命中时只返回防御性副本：

| 路径 | P95 |
|---|---:|
| 未命中（真正重放） | ~1.05 ms |
| 命中（`structuredClone` 副本） | ~0.23 ms（`snapshot` bench 同口径） |

日志变化（长度或 hash 改变）即自动失效；`dispose()` 清空缓存。测试 `tests/integration/cce/snapshot-cache.test.ts` 用原型计数证明未变日志只重放一次、变更后恰好再重放一次，且每次读取都是独立副本。

### 7.4 形状专用快照克隆（2026-12-06）

`snapshot()` 按契约必须返回可修改副本，旧实现用 `structuredClone` 复制整份状态。改为按已知记录形状逐层复制（lease / labels / caveats / provenance 边 / usage / 依赖与 contractIds 数组）：

| 操作（N=128） | 优化前 P95 | 优化后 P95 | 比值 |
|---|---:|---:|---:|
| snapshot | 0.2269 ms | 0.1034 ms | 2.19× |

原始结果：[cce-snapshot-clone-n128-20261206.json](../../.artifacts/bench/cce-snapshot-clone-n128-20261206.json)。

深隔离有专项测试：`tests/unit/cce/snapshot-isolation.test.ts` 逐层修改副本（principal、missions.contractIds、contracts.dependsOn/lease、capability labels/caveats、artifact labels、provenance 输入、budget usage/state、revokedCapabilities、eventCount），断言 journal 快照逐字节不变。

### 7.5 冷恢复扩展性

新增 `journal.restore` 基准（构造 `new InMemoryJournal(events)`，含逐事件 schema/hash 校验与投影）：

| 事件数 | P95 |
|---:|---:|
| 127 | 1.89 ms |
| 511 | 5.97 ms |

近似线性（4× 事件 ≈ 3.2× 时间），未发现二次复杂度；单次恢复成本仍由逐事件校验决定，属于完整性契约的一部分。

### 7.6 O(1) 只读视图与 1000× 的边界（2026-12-06）

`snapshot()` 按契约返回可修改副本，成本随状态规模线性增长；新增 `Journal.view()` / `CceRuntime.view()` 是显式的只读 API，返回稳定引用、零拷贝，并由 `CceModelStatus` 等纯观察路径使用。

同一 fixture、同一台机器，两个相邻 bench case：

| Mission 内 Contract 数 | `snapshot` P95 | `snapshot.view` P95 | 比值 |
|---:|---:|---:|---:|
| 128 | 0.1049 ms | 0.0023 ms | 46× |
| 512 | 0.3390 ms | 0.0026 ms | 130× |
| 2,048 | 3.0604 ms | 0.0074 ms | 413× |
| 4,096 | 3.6637 ms | 0.0076 ms | 482× |
| 8,192 | 5.8010 ms | 0.0067 ms | 866× |
| 16,384 | 8.8542 ms | 0.0071 ms | **1,247×** |

结论必须精确表述：

- **只读观察路径**在 16,384 个 Contract 时达到 1,247×，因为拷贝是 O(状态)、视图是 O(1)；比值随状态规模增长，在 8k–16k 之间跨过 1000×。
- 这不是"所有操作快 1000×"。`contract.claim`/`artifact.publish`/`budget.reserve` 仍约 4.2–4.8×，`mission.create` 约 1.3×，`journal.replay` 未变（逐事件校验是完整性契约）。
- `snapshot()` 语义未变，调用方需要可修改副本时仍用它；`view()` 在 JSDoc 中明确"只读、跨追加稳定"，并有 `tests/unit/cce/runtime-view.test.ts` 断言 5,000 次读取的均值上限与追加后旧视图不变。

原始结果：[n128](../../.artifacts/bench/cce-view-n128-20261206.json)、[n512](../../.artifacts/bench/cce-view-n512-20261206.json)、[n2048](../../.artifacts/bench/cce-view-n2048-20261206.json)、[n4096](../../.artifacts/bench/cce-view-n4096-20261206.json)、[n8192](../../.artifacts/bench/cce-view-n8192-20261206.json)、[n16384](../../.artifacts/bench/cce-view-n16384-20261206.json)。

复现：`node --expose-gc --import tsx/esm bench/cce-control-plane.ts --nodes 16384 --samples 20 --only snapshot,snapshot.view`。

### 7.7 写路径上限分析：为什么写操作达不到 1000×

在 N=128/512/4096 三个规模上测写路径 P95：

| 操作 | N=128 | N=512 | N=4096 | 随状态增长 |
|---|---:|---:|---:|---|
| mission.create | 1.22 ms | 3.53 ms | 25.42 ms | 随**命令自身**大小线性 |
| contract.claim | 0.154 ms | 0.317 ms | 1.650 ms | 随 Mission Contract 数线性 |
| artifact.publish | 0.227 ms | 0.158 ms | 0.266 ms | 基本持平 |
| budget.reserve | 0.132 ms | 0.152 ms | 0.167 ms | 基本持平 |

对 `contract.claim` 在 N=4096 做成分拆分（同一进程、同一状态）：

| 成分 | 时间 |
|---|---:|
| 复制 4096 键 contracts 记录表 | 0.7374 ms |
| `structuredClone(整份状态)`（旧写法，仅作对照） | 5.8703 ms |
| 单次 claim 总计 | ~1.65 ms |

结论（负面结果，但可决策）：

- 只有 claim/submit/attestation 依赖 O(Contract 数) 的记录表复制，约占其总耗时 45%。即使换成持久化 map（HAMT），上限也只有约 2×，**不可能到 1000×**。
- `mission.create` 的成本由命令自身规模（Zod 校验 + canonical 序列化 + 投影 4096 个 Contract）决定，与状态无关；去掉校验才会有数量级变化，但那等于放弃完整性契约。
- `artifact.publish` / `budget.reserve` 已经与状态规模无关，进一步优化空间在微秒级。

因此本项目的裁决是：

1. **读路径**已达 1,247×（§7.6），这是 1000× gate 唯一真正成立的类别。
2. **写路径**不再投入 HAMT 等结构性改造：收益 <2×，而风险落在安全核心（授权/投影/哈希链）上，与"质量不退化"硬验收冲突。
3. 若未来要在写路径拿到数量级提升，只能改变契约（例如异步批量提交、把完整性校验移出关键路径），必须单独立项并重新定义 gate。

原始结果：[n128](../../.artifacts/bench/cce-write-n128-20261206.json)、[n512](../../.artifacts/bench/cce-write-n512-20261206.json)、[n4096](../../.artifacts/bench/cce-write-n4096-20261206.json)。

### 7.8 规模回归守卫

`tests/integration/cce/control-plane-scaling.test.ts` 把上述结论变成可执行门禁（不依赖绝对机器速度）：

- 同一测试内比较 128 与 4096 个 Contract 的单次 claim 中位耗时，要求比值 < 80；二次复杂度在此规模会显示约 1000×，线性路径实测远低于阈值。
- 在 4096 Contract 状态下执行 20,000 次 `view()`，要求单次均值 < 0.05 ms，锁定 O(1) 读取。

阈值刻意放宽以免 CI 抖动误报，但足以拦截"复制整份状态"之类的结构性退化。

## 8. 下一步

1. 用 CCE 垂直切片实现同口径基准，先验证正确性与安全负例。
2. 对 `peers.discover`、`substrate.search`、整记录持久化做 profile-first 优化。
3. 真实模型基准单独测量每次成功任务成本，未知 usage 保守计价。
