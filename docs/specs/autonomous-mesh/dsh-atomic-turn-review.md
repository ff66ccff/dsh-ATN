Status: draft (2026-12-25)

# DSH atomic turn 独立审查

**结论为阻塞。** 保留显式单输入、单步、无工具的实验，生产 Mesh 继续关闭。默认安装、运行和 CI 不依赖补丁。两份实现上都复现了提交后轮号重复、内存与文件分歧以及提交前可重入的问题。当前 HEAD 修复了旧补丁的公开状态通知，原生队列 T1 仍有三个失败。

本次只交付审查记录。日期按 UTC。审查基线为 dsh-ATN `03eef82e2b7f092a903d53c10782067fb73c2c0c`。下文上游路径相对 DSH `packages/`，行号取本次 HEAD，`agent.ts` 指 `core/agent-loop/src/agent.ts`，`store` 指 `core/session-store/src/index.ts`。字母 A–I 对应文末可运行的独立探针。P0 阻止依赖该保证，P1 须在集成前解决或明确限制组合。故障注入结果只适用于所列触发条件。

## Spec & Architecture

### 交付物和版本

| 对象 | 实际核对结果 |
|---|---|
| 上游基线 | `e018ed8b99eca2bef24dcd5299146e4e9ab002c4` |
| [签入补丁](../../../upstream-patches/dsh-atomic-turn.patch) | Git blob `d3d45c21d40fa799745d30cf0529c60d8d5df36a`。针对基线的独立 index 正向检查、应用、反向检查和 `diff --cached --check` 均通过。11 个文件，+630/−53，生成树 `df4753d236f2ebf033ebc3cfd5bd34c3ba73bec8`，与 `a7b3855b8d1a6c70cf453891f1a20ffe75f0def1` 完全相同 |
| `codex/atomic-turn-poc` 实际 HEAD | `892c36e6e73d4e5cd51f852d0d3154cb7e43a1a8`，树 `93f48ccd28c45ccc28407ef5e10db2a042088548`。相对补丁只变更 `agent.ts:160–166` 的状态映射及 `core/agent-loop/tests/atomic-turn.spec.ts:152–175` 的状态测试，+30/−1 |
| P1 · Windows 复现 | 签入 LF 为 48,987 字节，SHA-256 `a99600aa77d669beecb7e4150f65ac66be6d7be176c244eed415548d2f23fc94`，与[交付说明 §8](dsh-atomic-boundary-poc.md)一致。此处 `core.autocrlf=true`，检出 CRLF 为 49,979 字节，SHA-256 `34d49d72b8a3b74714a8460de685cdb9e2e997bc717f13bdf64bbe6f05828bee`。同一临时 index 直接检查检出文件退出 128，`corrupt patch at line 6`。内存中仅归一 CRLF 后逐字节相等。复核用 Git blob 原字节，保留原文件和历史哈希 |

**P0 · 仅旧补丁。** 将 HEAD 状态用例单独放到补丁快照，审查中 getter 为 `running`，拒绝完成前后累计收到 `running, idle`，Session 快照始终相等。对应[理论记录第 88 行](theory-host-boundary.md#L88)与[补丁第 93 行](../../../upstream-patches/dsh-atomic-turn.patch#L93)。HEAD 相同测试通过。不能把旧反例直接归到 HEAD，也不能依据 HEAD 宣称补丁已修复。

### T1 分层判定

对照[规格 §4.3](spec.md#L117)、[任务 T1a–c](tasks.md#L24)和[宿主模型](theory-host-boundary.md#L9)。重新运行未改动的[队列验收](../../../tests/integration/mesh/admission.test.ts#L75)与[独立内核](../../../tests/integration/mesh/kernel.ts)。实际执行 npm 发布包 DSH `0.4.0-alpha.1`，锁文件 Git blob `86dcab7eeaa89e96dc0b66a867eac0d48a10fccb`。这是原生对照，未给队列注入 POC。

| 未读响应 | 普通流块 | 助手帧 | 持久事件号 | 工具派发 |
|---|---:|---:|---|---:|
| 分片文字与工具引用 | 9 | 11 | 19–27 | 1 |
| 只有分片文字 | 6 | 8 | 19–25 | 0 |
| 只有工具引用 | 7 | 9 | 19–27 | 1 |

- **T1a 反证成立。** 三例现场拒绝列表都为空，各有 1 次目标请求。19–22 依次为开轮、移出队列、开步、用户消息。历史、文件、步、消息、队列和投影均改变。已读同一响应的对照通过。提供者调用前主动 flush 与缓冲后仍多 7 事件、2 帧来自[既有隔离探针](t1-admission.md#L45)，本轮未复跑那组临时探针。
- **T1b 尚未验收。** 私有流能绕开普通 `llm/stream`。探针 I 用 `draft` 增量和 `final` 闭块，模拟只看最终内容的 gate，得到 accepted，帧含前者，JSONL 含两者。`llm/llm/src/assembler.ts:62–83,108–112` 在组装时优先采用闭块，`core/agent-loop/src/assistant-stream.ts:60–71,112–120` 另存流。预览已将两种表示交给策略方。插件须比对二者并检查推理、重放、参数与诊断，不能只审最终文字。此例没有加载真实所有权策略。
- **T1c 仍为 P0 阻塞。** 直接输入不认领队首，正常尺寸的工具调用测试在 gate 前返回 `atomic-tool-unsupported`。这条路径没有已读工具合法投递正例。普通 `wake/followup` 不受 gate 约束。原生成功、拒绝、独立并发写和跨步效果都要分别验收。

### 默认兼容与生产分工

普通调用沿用 `agent.ts:440–466,469–503,585–635,786–809` 的认领、预处理、请求与流。`llm/llm/src/index.ts:998–1029,1197–1206` 让普通与私有派发共享配置比对和单次使用限制，普通流仍走中间件。私有派发直接调用适配器，未证明适配器的日志、遥测或物理请求可回滚。本仓没有将补丁接入默认执行路径。

- **P1 · 组件兼容。** `core/agent/src/dispatch.ts:10,113–120` 和 `store:11,81–89` 对普通监听器也改变了异常格式化。`util/values/src/index.ts:8–14` 仅在字符串转换失败时回退固定文案。三个包仍标 `0.4.0-alpha.1`。在独立夹具对发布版 util-values 做具名导入，Node 退出 1，缺少 `listenerErrorText` 导出。混用新版静态导入与旧导出会在模块加载时失败，即使不启用 atomic。完整同源组合的通过结果不覆盖混装。实验锁定同一源码树，避免局部覆盖同版本包。
- **P1 · 策略归属。** `core/agent/src/runtime-types.ts:45–73` 把 `evidence-not-owned` 等写进通用宿主类型。生产上将材料、证据版本、受众、预算规则、错误映射、工具计划、协作及视图留在 dsh-ATN 或中间层。可从[现有 open 与 send](../../../src/mesh/runtime.ts#L159)着手，将查阅登记与最终交付绑定，核对完整载荷和接收者。宿主只需提供与业务无关的受控准备、一次决定与提交结果。
- **上游只验证不可替代的契约。** 继续使用原生 AgentLoop 时，插件不能撤销已被读取的认领、事件、帧或已启动的效果。最小实验应让原生入口在首次公开变化前私有准备，把最终版本检查和整批安装放进一个不可重入的决定，再从已安装事实通知。插件掌握整个流程时优先在隔离中间层实现。无法约束原生入口或必须提前产生外部效果的组合保持关闭。无需为默认安装引入这份补丁或复制一套宿主运行时。

## State, Security, Reliability & UX

### 两个版本共同的 P0

**1. 提交后首帧分发失败会破坏下一轮历史（C）。** `agent.ts:327–340` 先提交 Session，再发帧。`core/agent/src/dispatch.ts:105–121` 在单个监听器的 try 之外枚举回调。让 Cordis `internal/dispatch` 仅在首次发帧时抛错，首次调用的 Promise 抛出，普通帧为 0，9 条历史已可刷盘读回且含答案。`agent.ts:221–229` 因未取得 accepted 跳过 `phase.turn++`，finally 仍写回旧轮号。卸载该回调再正常提交，返回 accepted，内存两次 `turn/start` 为 `[1, 1]`。第二次 flush 后重开读取报 `SessionPersistenceCorruptionError`，原因是 `turn/start does not open the expected turn`，见 `session/session-format-v3-to-v4/src/relationships.ts:297–300`。这是临时测试文件上的读回错误，未测试跨进程重启。

**2. 监听器和日志同时失败会把已安装批次报成拒绝（D）。** 让普通 `session/event` 在 `turn/start` 抛错，同时使 `ctx.logger.warn` 抛错。`store:445–457` 已装入整个批次，`store:81–89` 的二次异常中断后续通知，`agent.ts:328–333` 统一返回 `atomic-turn-failed`。实测内存 9 条，flush 后另开只读句柄只有 1 条。此注册顺序下 JSONL 只接到首条通知，未注入磁盘错误。原先单个监听器抛不可字符串化值的两例仍通过。批量通知机制原已存在，POC 新增的错误是把安装后的异常解释为可丢弃的失败。

**共同验收条件。** 在放行任意回调前，先不可分割地确定历史、轮号、请求状态、attempt、revision 和待发布批次。回调枚举、执行和诊断须各自隔离。受理后通知失败仍返回受理，持久化有独立确认和恢复路径。修复后的测试应要求两轮编号为 `[1, 2]`，每轮只提交一次，读回完整且顺序一致。不能靠重跑模型修复。

**3. 最终检查与安装之间仍执行回调（A、B）。** `agent.ts:308–328` 最后检查 signal，`store:275–294` 检查 scope 开放和 `baseSeq` 后调用普通批量 append。`store:69–70,429–452` 先收集全批回调，再装入日志。上游根目录 `vendor/cordis/src/events.ts:184–193,207–209` 在收集时同步发出 `internal/dispatch`。[补丁入口](../../../upstream-patches/dsh-atomic-turn.patch#L804)复用了这条路径。上游原有 `core/session-store/tests/append.spec.ts:207–230` 明确允许最后一条被校验否决。

| 探针 | 可重复观察 | 适用边界 |
|---|---|---|
| A · gate 提议通过，末条校验否决 | 内部回调看到 9 个候选事件，读到合成答案时 live seq 仍为 0。最终返回 `atomic-turn-failed`，普通监听、帧、历史和文件快照与基线一致 | 若内部观测器处于受保护出口，就已违反拒绝无痕。若它被明确限制在受信区，需验证其输出和迟到任务也留在区内。普通 gate 主动拒绝不会进入这里 |
| B · 同一位置执行用户取消 | `turn/end` 校验时 live seq 为 0，gate 收到的 signal 已 aborted，最终仍 accepted，9 事件、13 帧 | 只在进入 commit 前检查取消。按生效点仍须有效的 T1c 要求阻塞。此例为同步重入，未推断任意时间的取消都须撤销已提交结果 |

将允许否决的私有校验移到最终决定前。最后一次异步工作及可重入校验完成后，再同步核对当前前缀、输入、停止位与插件给出的有效版本，直接安装，期间不调用扩展。A、B 用现有回调定位时序。若去掉该回调，回归应独立注入私有否决或取消，并单独断言外部观察为空。

### 状态、拒绝和剩余 P1

| 阶段 | 已验证的范围和限制 |
|---|---|
| 进入 | `agent.ts:204–230` 对未配置、已处置、占用分别返回 `custody-unavailable`、`atomic-turn-disposed`、`atomic-turn-busy`。内部保留 running，HEAD 对外仍 idle。E 在 gate 挂起时观察到第二次调用 busy、`runMaintenance` 同步抛错、`whenIdle()` 等待到释放，前后对照可立即收敛。见 `agent.ts:355–375,410–415`。**P1** 明确哪些控制接口只向受信调度者开放。若承诺所有调用者完全看不出活动，这些差异仍阻塞该承诺。未观察到此处暴露正文 |
| 准备和流 | `agent.ts:245–306` 未提供 scope 或私有流时返回 unavailable，不回落普通流。原测试覆盖无 finish、截断、适配器异常、超 1 MiB 的序列化块及工具拒绝。G 补测适配器响应 abort 时中止，未调用 gate，快照相等，随后处置再调用得到 disposed。字节限制只计序列化 chunk，不约束总堆、全历史复制或等待时长 |
| 审查与丢弃 | `agent.ts:308–333,343–352` gate 抛错转 `custody-unavailable`，固定的未持有拒绝保留原输入。等待中取消保留 inbox，晚到批准无效。普通拒绝无新 attempt。测试快照含 `agent/error`，未采集所有日志、后台 promise 或遥测。普通循环 `agent.ts:540–565` 仍有错误链和轮末记录 |
| 并发 | `core/agent-loop/tests/atomic-turn.spec.ts:201–213,263–284` 覆盖非唤醒插入与 gate 取消。F 在 gate 内调用一次独立 followup，旧批因 seq 冲突返回 `atomic-turn-failed`。收敛后共 2 次适配器请求、1 次普通流、只提交普通轮 1，未见被拒答案。见 `agent.ts:178–202,226–229,386–408`。额外请求属于独立唤醒。**P1** 还需测无 Session 追加时的授权代次变化、重复 wake、非协作适配器、处置与迟到任务交错 |
| 持久化 | `session/session-persistence-jsonl/src/storage.ts:279–318,618–630` 按通知入队，正常写失败会保留已入队批次。`store:815–832` 等待 flush 回调后传播失败。H 在 accepted 后注入额外 flush 监听器失败，移除后再次 flush 并读回 9 条。**P1** 未覆盖实际 I/O 失败、部分写入和崩溃恢复。D 中未入队的事件不能依赖该缓冲重试找回 |

[Lean 模型](../../../formal/Mesh/HostBoundary.lean#L64)的 `commit_iff` 要求输入可用、基线未变且当前权限有效，`conflict` 要求冲突时保留并发新状态。单独比较 seq 只覆盖其中一部分。第 170–211 行的 `strict_iff`、`publish_after`、`witness` 分别区分完整丢弃、提交后消费者可滞后和无法抹去的观察。A 说明仅比较最终快照的局限，C、D 超出了单纯通知滞后的情形。本轮没有重跑 Lean，也没有证明实现与模型逐步对应。无 UI 改动，界面和无障碍审查不适用。

## 复核记录

Windows，PowerShell 7.7.0，Git 2.45.1.windows.1，Node 24.19.0，npm 11.17.0，Vitest 4.1.11。本树忽略目录中使用两个独立 index 和裁剪源码快照，复用上游已装依赖，关闭 Vitest 缓存，临时 JSONL 位于本树。两份快照各自核对了所有变更的 TypeScript 文件。早期快照缺 `flock.ts` 导致 atomic 套件无法收集，补齐基线源码后才计入结果。类型构建首次缺 `p-limit`，lint 首次缺 `tsgolint` 路径，下表取补齐依赖解析后的结果。

| 操作 | 结果 |
|---|---|
| 补丁原套件与状态对照 | `atomic-turn.spec.ts` 14/14 通过。先前同一快照日志中的旧路径四文件 170/170 通过。独立移入 HEAD 状态测试，筛选该 1 项失败，其余 14 项未选 |
| HEAD 原套件 | `core/agent-loop/tests/` 下 `atomic-turn`、`agent`、`loop`、`cancel`、`request-reconstruction` 五个 `.spec.ts` 文件，185/185 通过 |
| HEAD 补充回归 | `core/session-store/tests/{append,session}`、`llm/llm/tests/service`、`core/agent-loop/tests/{inbox,request-finish,interception}` 六个 `.spec.ts` 文件，243/243 通过 |
| 两份快照分别运行文末探针 | 每份 9 项，A–D 失败，E–I 通过，退出 1。筛选排除原有 14 或 15 项。E、I 断言现象，不能计作生产能力通过 |
| HEAD 定向构建与 lint | `node node_modules/typescript/bin/tsc -b packages/core/agent-loop --pretty false` 退出 0。对基线至 HEAD 改动的 9 个 TS 文件运行 `node node_modules/oxlint/bin/oxlint` 退出 1，`agent.ts:163:10,317:18` 各有一条 `typescript(no-unnecessary-condition)`。前者涉及状态收窄，后者涉及 gate 判定。修订时保留对运行时无效结果的拒绝 |
| 本仓 T1 | `npm ci --offline --ignore-scripts --prefix tests/integration/mesh --no-audit --no-fund` 成功，`node --test tests/integration/mesh/admission.test.ts` 退出 1，1 过 3 败，0 跳过 |

未跑两仓全量测试、正式打包发布、真实 Profile、提供方网络、跨进程恢复、完整 14 通道或多步工具及父子结算。未改历史报告、补丁、夹具期望、生产代码或上游。

### 如何复核

在 dsh-ATN 审查树读取签入原字节。下例只在一个新的本地临时 Git 库操作 index，以上游对象库作为只读来源。每次使用独立目录。PowerShell 7.7 的原生命令重定向保留二进制字节。

```powershell
$root = Join-Path (Get-Location) ".artifacts/atomic-review/recheck-$([guid]::NewGuid())"
git init -q $root
$patch = Join-Path $root 'committed.patch'
git cat-file blob 03eef82:upstream-patches/dsh-atomic-turn.patch > $patch
Get-FileHash -Algorithm SHA256 -LiteralPath $patch
$objects = git -C E:/deepseek-harness-atomic rev-parse --path-format=absolute --git-path objects
Set-Content -LiteralPath "$root/.git/objects/info/alternates" -Encoding utf8NoBOM -NoNewline -Value $objects
git -C $root -c core.autocrlf=false read-tree e018ed8b99
git -C $root -c core.autocrlf=false apply --cached --check $patch
git -C $root -c core.autocrlf=false apply --cached $patch
git -C $root write-tree
git -C $root diff --cached --check e018ed8b99
git -C $root diff --cached --exit-code a7b3855b8d
git -C $root apply --cached --reverse --check $patch
```

<details>
<summary>九个探针的完整增量（只追加到一次性测试副本）</summary>

分别在补丁对应的源码快照和 HEAD 源码快照中，复制 `packages/core/agent-loop/tests/atomic-turn.spec.ts` 为同目录 `atomic-review.spec.ts`，在副本末尾追加下段。沿用原 harness、MockAdapter、checkpoint 和 JSONL 服务。于各快照根运行 `node node_modules/vitest/vitest.mjs run --no-cache packages/core/agent-loop/tests/atomic-review.spec.ts -t 'review [A-I] ' --reporter=verbose`。C 的 `threw` 是探针捕获 Promise 异常的标志，宿主没有返回这个拒绝码。

```typescript
it('review A — veto keeps candidates private', async () => {
  const { ctx, agent, run, snapshot } = await harness([textResponse('probe-A')], () => ({ kind: 'commit' }))
  const before = await snapshot()
  const seen: string[] = []
  ctx.on('internal/dispatch', (_, name, args) => {
    if (name !== 'session/event' || args[0] !== agent.session) return
    const e = args[1] as SessionEvent
    seen.push(e.type)
    if (e.type === 'assistant/message') console.log('A', agent.session.seq, JSON.stringify(e.data).includes('probe-A'))
    if (e.type === 'turn/end') throw new Error('veto')
  })
  expect(await run(input('A'))).toMatchObject({ kind: 'rejected', code: 'atomic-turn-failed' })
  expect(await snapshot()).toEqual(before)
  expect(seen).toEqual([])
})

it('review B — cancel while the live prefix is unchanged', async () => {
  let signal: AbortSignal | undefined
  const { ctx, agent, run, snapshot } = await harness([textResponse('probe-B')], (_, s) => {
    signal = s
    return { kind: 'commit' }
  })
  ctx.on('internal/dispatch', (_, name, args) => {
    if (name === 'session/event' && args[0] === agent.session && args[1].type === 'turn/end') {
      agent.cancel({ kind: 'user' })
      console.log('B', agent.session.seq, signal?.aborted)
    }
  })
  const result = await run(input('B'))
  const after = await snapshot()
  console.log('B', result.kind, after.history.length, after.frames.length)
  expect(result.kind).toBe('rejected')
})

it('review C — first frame dispatch fails after installation', async () => {
  const { ctx, agent, run, snapshot } = await harness([textResponse('probe-C'), textResponse('next')], () => ({ kind: 'commit' }))
  const off = ctx.on('internal/dispatch', (_, name) => {
    if (name === 'agent/assistant-stream') throw new Error('dispatch unavailable')
  })
  const first = await run(input('C')).catch(() => ({ kind: 'threw' }))
  off()
  const after = await snapshot()
  console.log('C', first.kind, after.history.length, after.frames.length, after.jsonl[0]?.includes('probe-C'))
  const second = await run(input('next'))
  const turns = (await agent.session.readEvents()).flatMap(e => e.type === 'turn/start' ? [e.data.turn] : [])
  console.log('C', second.kind, turns)
  await snapshot()
  expect({ first, turns }).toEqual({ first: { kind: 'accepted' }, turns: [1, 2] })
})

it('review D — failed warning cannot interrupt session publication', async () => {
  const { ctx, agent, run } = await harness([textResponse('probe-D')], () => ({ kind: 'commit' }))
  const warn = ctx.logger.warn
  const off = ctx.on('session/event', (_, e) => { if (e.type === 'turn/start') throw new Error('notify') })
  ctx.logger.warn = () => { throw new Error('logger') }
  const result = await run(input('D')).finally(() => {
    ctx.logger.warn = warn
    off()
  })
  const live = (await agent.session.readEvents()).length
  await ctx.sessions.flush(agent.session)
  const reader = await ctx.sessionPersistence.open(agent.id, 'read')
  try {
    const stored = (await reader.read()).events.length
    console.log('D', result, live, stored)
    expect([result.kind, live, stored]).toEqual(['accepted', 9, 9])
  } finally {
    await reader.close()
  }
})

it('review E — control surface during pending rejection', async () => {
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const { agent, run, snapshot } = await harness([textResponse('private')], async () => {
    entered.resolve(undefined)
    await release.promise
    return { kind: 'reject', code: 'evidence-not-owned' }
  })
  const before = await snapshot()
  const check = () => Promise.race([agent.whenIdle().then(() => 'idle'), setImmediate('waiting')])
  expect(await check()).toBe('idle')
  const pending = run(input('E'))
  await entered.promise
  expect(await check()).toBe('waiting')
  expect(await run(input('other'))).toMatchObject({ kind: 'rejected', code: 'atomic-turn-busy' })
  expect(() => agent.runMaintenance(async () => {})).toThrow()
  release.resolve(undefined)
  expect(await pending).toMatchObject({ kind: 'rejected', code: 'evidence-not-owned' })
  expect(await check()).toBe('idle')
  expect(await snapshot()).toEqual(before)
})

it('review F — independent waking followup', async () => {
  const { agent, run, snapshot, adapter } = await harness([textResponse('private'), textResponse('ordinary')], () => {
    agent.followup(input('ordinary'))
    return { kind: 'commit' }
  })
  expect(await run(input('F'))).toMatchObject({ kind: 'rejected', code: 'atomic-turn-failed' })
  await agent.whenIdle()
  const state = await snapshot()
  expect([state.streams, adapter.requests.length, state.boundary.lastTurn]).toEqual([1, 2, 1])
  expect(JSON.stringify(state)).not.toContain('private')
  expect(state.jsonl[0]).toContain('ordinary')
})

it('review G — cooperative stream cancellation and later disposal', async () => {
  const gate = vi.fn(() => ({ kind: 'commit' as const }))
  const { ctx, agent, run, snapshot, adapter } = await harness(['hang'], gate)
  const before = await snapshot()
  const pending = run(input('G'))
  await vi.waitFor(() => expect(adapter.requests).toHaveLength(1))
  agent.cancel({ kind: 'user' })
  expect(await pending).toMatchObject({ kind: 'rejected', code: 'atomic-turn-failed' })
  expect(gate).not.toHaveBeenCalled()
  await agent.whenIdle()
  expect(await snapshot()).toEqual(before)
  await ctx.fiber.dispose()
  expect(await run(input('later'))).toMatchObject({ kind: 'rejected', code: 'atomic-turn-disposed' })
})

it('review H — flush failure after acceptance', async () => {
  const { ctx, agent, run, snapshot } = await harness([textResponse('probe-H')], () => ({ kind: 'commit' }))
  const off = ctx.on('session/flush', async () => { throw new Error('flush failed') })
  expect(await run(input('H'))).toEqual({ kind: 'accepted' })
  await expect(ctx.sessions.flush(agent.session)).rejects.toThrow()
  off()
  const after = await snapshot()
  expect(after.jsonl[0]).toContain('probe-H')
  expect(after.history).toHaveLength(9)
})

it('review I — different delta and closing text reach the gate', async () => {
  const chunks: StreamChunk[] = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: 'draft' },
    { type: 'block-end', index: 0, block: { type: 'text', text: 'final' } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
  const { run, snapshot } = await harness([chunks], preview => {
    const answer = preview.events.find(e => e.type === 'assistant/message')?.data.message
    return JSON.stringify(answer?.content).includes('final') ? { kind: 'commit' } : { kind: 'reject', code: 'custody-unavailable' }
  })
  expect(await run(input('I'))).toEqual({ kind: 'accepted' })
  const state = await snapshot()
  expect(JSON.stringify(state.frames)).toContain('draft')
  expect(state.jsonl[0]).toContain('draft')
  expect(state.jsonl[0]).toContain('final')
})
```

</details>
