Status: draft (2026-12-25)

# 整轮拒绝无痕需要哪些宿主能力

**最弱条件取决于可行的拒绝轨迹。** 对每一次仍可能拒绝的执行，宿主须拦住从本轮到每个受保护出口的**每条路径**，包括取消后才生效的路径。拒绝时保留当前已发布状态和原输入，不留下可发布的工作。几个消费者只从同一已提交源取数时，共用一个拦截点就够了。若继续推理必须先让外部工具产生不可撤回的效果，且随后仍可拒绝，严格整轮保证不可达。

这是 [Lean 模型](../../../formal/Mesh/HostBoundary.lean) 的安全结论。它细化[第一轮的发布边界](theory.md)，对应 [T1a–c](tasks.md) 和[规格 §4.3](spec.md)。**T1 仍是红灯，生产 Mesh 保持关闭。** [显式单输入 POC](#显式单输入-poc) 的原 14 例通过，但新增探针在拒绝时观测到 `agent/status` 的两次通知和可读的中间状态。以下日期按 UTC，dsh-ATN 基线为 `3918dfe3b0514eb5b9899d4a367cf4d234a1c50f`。

## 一次尝试的语义

| 操作 | 模型内可做的事 | 宿主需要保证的事 |
|---|---|---|
| `begin(base, input)` | 取得已发布的 `Live` 快照，建立空的私有 `Scope`。输入为直接传入的消息或已在队首的 ID | 在开轮、公开认领、步计数、请求头和 checkpoint 之前开始。普通读取继续得到现有 Session |
| `stage` | 追加私有事件、步数和待释放序列。可反复调用 | 完整响应、工具计划、凭证与预算变化须同裁决。普通回调不能通过别名、投影计算、异常或日志读到副本 |
| `Scope.decide` | 在生效点比较当前状态和基线，核对队首并执行整份 `Authority`。三者都通过才提交 | 身份、受众、停止位、权限代次、整包、资源和私有计划一起复核。异步 gate 提议通过后仍可能冲突 |
| commit | 一次安装整批历史、步数、队列变化和新版本，给出有序的释放计划。直接输入不动队列，排队输入只移除匹配的首项 | 调用监听器之前批次已经可读。之后的消费者失败不能倒签成拒绝。需要可靠恢复时，发布意图须与事实一致恢复 |
| reject / `discard` | 结果为当前 `Live`、现场拒绝及原输入、空释放序列。没有新的业务步骤、回执或补偿 | 丢弃私有内容，作废迟到的裁决及发布权。不得把旧快照写回覆盖并发入队。未持有声明的现场码仍为 `evidence-not-owned` |

`Live` 显式保存版本、事件序列、步数和收件箱，事件与载荷用自然数编码。版本须反映所有影响裁决的变化。相等比较是一个保守的充分实现，工程上还可证明更细的冲突检测正确。`commit_iff`、`reject`、`conflict`、`install_once`、`queued_commit` 分别核对准入、丢弃、并发写入、成功后用同一副本在新状态上重提必拒，以及恰好移除队首一项的模型正例。这里的纯函数不强制调用者销毁旧引用，也不保证新建副本后跨重启去重。

## 如何判定有无痕迹

`Run` 给出私有候选、裁决时已发布的状态、提前路径 `early` 和迟到路径 `late`。后者包括拒绝结算自己产生的诊断、重试，以及先前派发在拒绝后才完成的工作。并发写入以同一调度下**没有本轮贡献**的当前状态为基线。没有并发时它等于唤醒前快照。任何可读的短暂写入都要另记一次，随后复原也算发生过。

每条 `Path` 携带一次出口事件和沿途能够阻止它的宿主位置 `via`。`Barrier` 选择实际启用的位置。路径上有任一处能扣住该次发生，就从绕过裁决的轨迹中移去它。否则 `escaped` 按原顺序记入轨迹。正常放行另走已审查的 `deferred` 计划。仅能在事后发补偿的位置不能填入 `via`。

观察值是已发布状态、调用现场答复和按 `View` 过滤的有序历史。历史依次拼接既往记录、提前绕行、释放序列的任意前缀和迟到绕行。拒绝基线只含现状、同一固定类别的拒绝与原输入、既往记录。所有观察者合在一起取全出口时，空帧、重复字节、外部执行和新增记账都计次。仅比较最终消息文本会漏掉这些区别。

| 定理 | 可复核的结论 |
|---|---|
| `visible_append`、`hidden_iff` | 保序过滤与追加相容。绕行序列对指定观察者为空，当且仅当每条指向其可见出口的路径都经过至少一个启用位置 |
| `strict_iff` | 对**任意实现结果**，全出口下对每个释放进度都等于拒绝基线，当且仅当结果恰为 `discard` 且覆盖全部提前和迟到路径。必要性取释放到队尾的进度，排除“刚好还没人消费”的假阴性 |
| `rejection_iff`、`boundary_iff` | 对上述状态机，拒绝分支已实现丢弃。单条拒绝轨迹无痕等价于该轨迹路径全覆盖。再对可行拒绝轨迹取全称，得到任意既往历史、任意释放进度的充要条件 |
| `private_prefix`、`rejected_pair` | 被覆盖序列的任一前缀都不增加观察。相同公开状态、原输入和既往历史下，两次拒绝即使暂存内容不同，整个观察仍相同。这给出拒绝分支内的内容隔离 |
| `witness`、`early_example` | 在同一拒绝轨迹中漏过一次可见事件，任意追加清理都不能恢复历史。对任意出口和载荷可构造只漏一次的抽象反例。某条反例在真实系统可达还要另证。一次空帧已足以反驳无痕，未必泄露正文 |
| `open_frontier` | 若每条提前路径序列都有保留该前缀的可拒绝延伸，则全部可行执行都须在裁决前静默，且拒绝后的迟到路径也须覆盖。这两个条件合起来充分。若某前缀已经强制接受，单靠拒绝无痕推不出它必须静默，见第一轮 `Admission.refute_unconditional` |
| `publish_after` | 无绕行的获准执行中，已安装状态可与释放序列的任意前缀共存，包括尚未投递。定理不要求或保证最终送达 |

## 最小接口和外部效果

只需要一个对整轮负责的决定。实际 API 可以合并上述操作。能否延后某个出口，取决于它能否仅由**已提交**的数据驱动，以及后续决策是否依赖它的真实效果。

| 出口 | 必须与同一决定绑定的部分 | 可以延后的部分及条件 |
|---|---|---|
| `session`、`step`、`claim`、`budget` | 公开历史、收件认领、步和业务扣费、查阅凭证、操作号的生效 | 私有计算可早做。任何并发读者能看见的中间值都破坏边界 |
| `listener`、`projection`、`jsonl` | 只能从已提交批次读取，封闭独立 checkpoint、旁路订阅和提前刷盘 | 普通通知、派生视图和异步写文件可随后处理。若承诺成功即持久，还需要耐崩溃的事实源，单次内存 append 不足 |
| `providerStream`、`frame`、`diagnostic`、`other` | 原始块在任何普通监听器之前进入受信边界，含参数、重放、错误链、日志和遥测。助手 start 也要扣住 | 可禁用原始流广播，在批准后重放经过审核的帧。插件监听器调序无法封住另一个先看到原始流的监听器 |
| `dispatch`、`toolEffect`、`receipt`、`spawn`、`settlement`、`retry` | 拦截实际派发、唤醒或外部受理之前的最后可控点。跨对象联合受理承诺须由同一决定或等价协议保证 | 仅需后续通知或工作意图时可提交后派发，另验生效点授权、幂等与对账。意图不等于已送达或已查阅 |
| `modelRequest` | 将真实请求和响应流分别计量。T1 单响应夹具仅放行预先授权的一次必要请求 | 该物理请求须独立准入并付费。不能把补发、重试或新增宿主持久账目藏进例外 |

`minimal_example` 在一个明示的 11 路示例上求出恰好五个必需位置。Session 可直读，普通通知、投影和 JSONL 都经同一 append。认领、原始流、助手帧、派发各有独立直达路径。派发还控制后续工具效果与回执。此时覆盖等价于同时守住 `append`、`inbox`、`stream`、`frames`、`launch`。额外的四个消费者位置可省。若帧也只从提交源产生，或有独立日志写入，必须重新列路径求解。五这个数字只适用于该示例，不约束 API 名称或真实宿主。

`attainable_iff` 和 `maximum` 给出更一般的最优集合。固定可行执行、所需行为和权限策略，假定列出的拦截点可以同时启用且不改变这些执行的语义。一个出口属于 `Protectable` 当且仅当在所有可行拒绝执行里，每条到它的路径都有至少一个可用拦截点。启用所有可用位置可同时保护整个集合。任何能保证无痕的观察范围都包含在该集合内。缺少可拒绝轨迹的出口会平凡地满足条件，须用正负对照防止空验收。

**多步反例。** A 必须先让 B 收到信并取得回答，下一步才发现未持有声明。若保持该流程意味着第一步实际交付无法延期，投递效果的 `via` 为空。`irreversible_tool` 证明只要有这样一条可行拒绝轨迹，全出口原子拒绝就不可能。`late_only` 进一步构造现场快照完全相同、之后才出现不可取消效果的例子。只丢本地 Promise、发 abort 或另发撤回信都不够。若可改为私有模拟、隔离的可丢弃准备或提交后才启动，须重新验证语义和路径。否则该流程保持关闭。移除不可控出口只能给出局部保证，不能算 T1c 通过。

## T1 与上游 POC 的实测对照

### 原生队列入口

在本工作树根用 Node 24.19.0、npm 11.17.0 和[夹具锁文件](../../../tests/integration/mesh/package-lock.json) `596883e68c14cd96075f2cf6e28b47bc54eb991c` 离线复跑。[内核](../../../tests/integration/mesh/kernel.ts) 装载发布包 DSH 0.4.0-alpha.1、确定性适配器和本地投递探针。原 [T1 断言](../../../tests/integration/mesh/admission.test.ts) 保持原样。

```powershell
npm ci --offline --ignore-scripts --prefix tests/integration/mesh --no-audit --no-fund
node --test tests/integration/mesh/admission.test.ts
```

安装成功。测试退出 1，共 4 项，已读正例通过，未读三例均未返回拒绝码。每例只有一次目标模型请求。取用户入队后、唤醒前的快照，负例的历史、文件、步数、消息、收件箱和投影都变了。

| 未读响应 | 普通原始流监听器收到的块 | 助手帧 | 事件号 | 工具派发 |
|---|---:|---:|---|---:|
| 跨块文字和工具参数 | 9 | 11 | 19–27 | 1 |
| 仅跨块文字 | 6 | 8 | 19–25 | 0 |
| 仅工具参数 | 7 | 9 | 19–27 | 1 |

三个负例都先有 19 开轮、20 认领、21 记步、22 用户消息。仅文字一例已排除“拦住工具即足够”。这些轨迹显示默认入口没有执行要求的拒绝。[T1 报告](t1-admission.md) 的 `buffer` 探针另展示了确实返回现场拒绝码仍有两帧和七条事件的情况。两种失败分开记录。

### 显式单输入 POC

独立上游 `codex/atomic-turn-poc`，基于 `e018ed8b99`，下面锁定 `a7b3855b8d1a6c70cf453891f1a20ffe75f0def1`。路径相对上游 `packages/`，行号为该提交的 `core/agent-loop/tests/atomic-turn.spec.ts`。测试通过只涉及所列断言。

| POC 测试起行 | 源码与模型的对应关系 | 仍需区分 |
|---|---|---|
| 99、176 | `core/session-store/src/index.ts:275–294,428–463` 从前缀建立私有 Session，检查打开状态和 `baseSeq`。审查期间读活 Session 和 JSONL、批量追加后通知、冲突时保留插入的消息，分别对应 `private_prefix`、`publish_after`、`conflict` | 显式输入不领取既有队列。序号相等不足以证明权限、计量和所有派生状态仍有效。成功后仍须 flush |
| 152、190、220、238、261 | `core/agent-loop/src/agent.ts:229–336` 与 `llm/llm/src/index.ts:188,1028` 检查私有流入口，收集候选帧，处理异常、截断、超限、模拟持有状态、取消审查和迟到结果 | 适配器已接触请求。关闭普通 raw stream 不证明提供者、其他插件、重放、遥测或原生状态都隔离 |
| 162、206、277 | 未请求的工具调用在派发前拒绝。普通 followup 仍可流式执行。提交后监听器抛异常不推翻本批成功 | 未实现授权工具正例、多步原子工具或对普通唤醒路径的保护。不能替代队列 T1 |

**新增反例，活动状态绕过 Session。** 在 `core/agent-loop/src/agent.ts:160–171,200–225`，`runAtomicTurn` 先切到 running，再进入私有执行，最后切回 idle。`setPhase` 改变 getter 并通知 `agent/status`。我暂停 gate，用外部观察者同时读 getter 和普通事件。审查中及拒绝后的原快照都等于基线，现场码和输入也正确，但观察结果为下表所示。

| 观察 | 调用前 | 审查未结束 | 拒绝返回后 |
|---|---|---|---|
| `agent.status` | idle | **running** | idle |
| 累计 `agent/status` | 空 | **running** | **running, idle** |

这实例化了 `witness`。将状态通知记在 `listener`，可并发读取的阶段记在 `other`，两者都不经私有 Session append。只关闭通知仍留直接读取路径。即使从未发布拒绝正文，也已经违反全出口无痕。该结论针对这个提交和此处的严格观察口径。原 POC 关注的 Session、流与 JSONL 快照仍可相等。

**复现探针。** 在本工作树的忽略目录复制上游上述测试和同目录的 `mock-adapter.ts`，仅向测试副本追加下段。用上游已安装的 Vitest 4.1.11、Node 24.19.0 运行该文件。临时配置用上游 `tsconfig.base.json` 的非通配路径映射到该提交源码，采用 `vitest.shared.ts` 的 `standardDecoratorPlugin`、`vitestExecArgv` 和 forks，关闭缓存，未加载上游全套测试 setup。原 14 项通过，新增第 15 项在最后的观察断言失败，进程退出 1。两次核对上游检出均干净。未修改上游或主树。

```typescript
it('hides public activity while a rejected turn is under review', async () => {
  const reviewing = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const trace: string[] = []
  const { ctx, agent, run, snapshot } = await harness([textResponse('private')], async () => {
    reviewing.resolve()
    await resume.promise
    return { kind: 'reject', code: 'evidence-not-owned' }
  })
  ctx.on('agent/status', ({ status }) => { trace.push(status) })
  const before = await snapshot()
  const initial = agent.status
  const message = input('test')
  const result = run(message)
  await reviewing.promise
  const during = { status: agent.status, trace: [...trace], snapshot: await snapshot() }
  resume.resolve()
  expect(await result).toEqual({ kind: 'rejected', code: 'evidence-not-owned', input: message })
  expect(during.snapshot).toEqual(before)
  expect(await snapshot()).toEqual(before)
  expect(initial).toBe('idle')
  expect({ during: during.status, early: during.trace, final: agent.status, trace })
    .toEqual({ during: initial, early: [], final: initial, trace: [] })
})
```

## 证明审计与未证假设

在本分支证明提交 `15f52de` 上可从仓库根复核。新模块仅导入 `Init`，由 [Mesh.lean](../../../formal/Mesh.lean) 纳入默认目标和 [Audit.lean](../../../formal/Audit.lean) 的传递公理检查。

```powershell
Set-Location -LiteralPath formal
lean --version
lake clean
lake build
lake env leanchecker --verbose Mesh
lake env leanchecker --fresh --verbose Mesh
lake env lean -DautoImplicit=false -DwarningAsError=true Mesh/HostBoundary.lean
lake env lean -DwarningAsError=true Audit.lean
```

本机 Lean 4.36.0、Lake 5.0.0，工具链提交 `611c117bfaf7b7ae1cfcf246ce6fba31e8f509e9`。干净构建 18 项、逐模块与从空环境重放、两项警告即错误检查均退出 0。新模块 21 条显式定理，项目声明由 553 增至 938，含生成声明。传递依赖仅有 `propext`、`Classical.choice`、`Quot.sound`。无占位证明或自定义公理。

- **观察范围待证。** 宿主须证明编码完整、受信区私有、路径枚举完备，尤其要纳入短暂读取、控制面、其他监听器、原有 14 通道、拒绝后的任务和重启。每个真实拒绝类别要分别实例化 `Reply.rejected`。若类别、成功与否或时延受秘密控制，`rejected_pair` 不能证明整体非干扰。
- **实现对应待证。** 未证明 TypeScript 到该状态机的逐步模拟、真实声明提取、授权策略正确性、线性化、跨进程崩溃恢复或异步交付。有限轨迹允许任意迟到位置，未证明最终静止。所有 release 前缀可被观察是严格必要性所用的假设。
- **请求与费用不可抹除。** T1 在比较本轮贡献时单列已授权的必要请求。若将这个请求本身作为不可延后且不得出现的 `modelRequest` 路径，全出口也不可达。新增持久计量仍须计入宿主快照，物理成本参见第一轮 `Resources.billed_not_rollback`。不能通过缩小验收范围把上述红灯记为通过。
