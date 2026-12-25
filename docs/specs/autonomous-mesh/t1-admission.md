Status: draft (2026-12-25)

# T1 首个纵切的宿主原子拒绝复现

**结论为阻塞，保留红灯。** 在下述 DSH 原生 AgentLoop 和公开插件钩子下，模型返回任何块以前，`step/start` 和用户消息已能从 JSONL 读回。整段缓冲并拒绝可以阻止本例的工具投递，仍留下 7 条事件、1 步和 2 帧。仅调整监听器顺序也无法同时保护其他原始流监听器。按 [规格 §4.3](spec.md) 保持生产 Mesh 关闭。没有 green 提交。

## 环境与复现

- 分支 `feat/autonomous-mesh`，基线 `4938200e413801b26953dd77f81b9658d40d08a6`。第一条红灯 `bb519b316148858aa1774e616e2b0aa8857b5f1b`，补充原生投影、原始流、异常详情和操作快照的红灯 `2083283459260917cf79e3ee3a43b742eeb27539`。下文以第二个提交为准。
- Windows 10.0.26100，PowerShell 7.7，Node 24.24.0，npm 11.17.0。主项目沿用原锁和 DSH 0.2.3-alpha.4。独立 [测试包](../../../tests/integration/mesh/package.json) 解析到自身 `node_modules/@deepseek-ai/` 下的 DSH 0.4.0-alpha.1 与 Cordis 4.2.2-alpha.3。[锁文件](../../../tests/integration/mesh/package-lock.json) Git 对象为 `ac3b87fb8d1f8704d3cd3d19d452b2167583eac7`。独立安装 60 包，`npm ls --all` 退出 0，无 peer 豁免。安装脚本关闭，锁中标记安装脚本的包为 koffi 3.1.1。
- DSH 本地源码与远端 master 均为 `e018ed8b99eca2bef24dcd5299146e4e9ab002c4`。执行 npm 发布包。将 agent-loop、session-store、tools、llm、session-persistence-jsonl、subagent 六包随附的 76 个 TypeScript 源文件与检出逐个比较，归一换行后相同。未从源码重建。Sidebar 本地与远端 main 均为 `3116c5f34f2a6d439efc7deca474c8474c7b0f9a`，本实验不加载 Sidebar。
- 每例用新 Cordis Context、临时工作目录和无压缩 JSONL 根，直接装载 [内核夹具](../../../tests/integration/mesh/kernel.ts) 列出的服务。没有 CLI、日用 Profile、旧插件或付费模型。模型请求只提供两个合成读取工具和本地收件探针 `fixture_deliver`。操作号和回执属于探针，读视图是宿主注册的测试投影。未验证生产授权服务、真实同伴投递、Typert 或浏览器。

仓库根已安装主项目依赖后，用符合上游要求的 Node 执行。新检出还需单独安装测试包，否则根目录的旧 DSH 无法验证本切片。

```powershell
npm ci --ignore-scripts --prefix tests/integration/mesh
node --import tsx/esm --test tests/integration/mesh/admission.test.ts
```

[验收入口](../../../tests/integration/mesh/admission.test.ts) 两次红灯均退出 1，4 项收集、1 通过、3 个行为断言失败、0 跳过。复跑补强版 `npm run typecheck` 退出 0。旧保护用例 fixed-context 与 information-boundary 共 29/29 通过，客户端 121/121 通过。首次红灯时的全量 `npm test` 为 1339 项，1335 通过、4 失败，含这 3 个负例和原有 tool-error-audit 本地归档差异。补强版全量复跑中断，未取得完整结果。未改归档或期望值。

## 快照和实际差异

1. 同一根先列目录，再只打开 `manifest@1`。确认下一次模型请求含清单正文，未含 `loader@1` 正文。目录本身允许出现两个定位符。准备轮到 17 号 `turn/end`。用 `agent.send(..., 'next-turn', false)` 排队，18 号事件是输入入队。刷盘后取整轮前快照，再调用 `wake()`。不扣除唤醒后的任何原生事件。
2. 用 `session/event`、`agent/assistant-stream`、第二个 `llm/stream` 监听器、`agent/error`、Cordis 日志和投影发布取样。用 `tools/execute` 包住真实派发，另存操作前后快照。`whenIdle()` 后要求 `ctx.sessions.flush(session)` 确有监听，再刷后端，逐行核对 JSONL 和 `session.readEvents()`。同时比较消息、收件箱、步数、投影、活跃及持久 Session、后代和 Team。断言只允许本次模型请求和现场拒绝码，拒绝时不能增加任何帧、事件、投递、操作号、回执或补偿请求。
3. 组合响应按顺序给出合法前缀、`[source:load`、`er@1]` 三个 text delta，并在工具参数 `refs` 再引用同一版本。下表数字为本次响应产生的增量，事件号从 0 起算。

| 未读负例 | 其他流监听器所见块 | 助手帧 | 落盘事件号 | 工具派发和回执 |
|---|---:|---:|---|---|
| 分片声明与参数同时出现 | 9 | 11 | 19–27 | 各 1 |
| 只有无工具最终文字含分片声明 | 6 | 8 | 19–25 | 均 0 |
| 只有工具参数引用，正文为合法前缀 | 7 | 9 | 19–27 | 各 1 |

三个负例均未收到 `evidence-not-owned`，各增加 1 步、1 个模型请求，消息和收件箱均改变。组合例的 JSONL 顺序如下。

```text
19 turn/start          20 agent/inbox/spliced  21 step/start
22 user/message        23 assistant/message    24 tool/call
25 tool/result         26 step/end             27 turn/end
```

助手流 revision 13 开始，15 已发出合法前缀，16–17 发出拆开的声明，20 发出工具参数，23 结束。单独的已读对照在另一新根执行同一准备流程，先经工具读到 `loader@1`，再提交相同响应。助手帧、会话消息、JSONL 均包含答案，收件端收到一次，投影有且仅有一条 loader 版本 1 查阅记录。所有用例均只有根、零后代、Team 关闭且零任务。强行拒绝两种持有状态的同一响应时，已读正例也失败。

## 隔离探针和宿主限制

下表使用组合例。两个刷盘点均逐行核对历史。进入第二轮 `agent/pre-step` 已到 20，缓冲器调用 `next()` 之前已到 22，两处提供者累计请求都仍为准备轮的 2 次。一次合法的并发读取已能观察这些事件，事后删除不能恢复原子性。

| 探针 | 实测 |
|---|---|
| `pre` 在第二轮直接 reject | 19 开轮、20 取走输入、21 以 blocked 结束。零新步、零模型请求，收件箱从 1 变 0。此时还没有响应可判定。 |
| `guard` 只在工具 guard 拒绝 | 进入 guard 已到 24。25 记录失败结果，26 结束该步，27 再开一步，第二个请求携带探针。脚本没有第二个答复，28–30 为该请求失败后的 attempt、步末、轮末。工具体未执行。 |
| `finish` 请求结束时抛固定错误 | 已发布 11 帧。23 改为含原始流的 `assistant/attempt`，仍有 24 步末、25 轮末。 |
| `buffer` 先注册观察者，再注册缓冲器和 guard | 收齐后抛固定错误。观察者收到 0 块，未见载荷标记，零工具派发。仍发布 start/end 两帧，19–22 不变，23 记录 `assistant/attempt`，24 步末、25 轮末。现场错误消息为 `evidence-not-owned`，持久错误码为 `UNKNOWN`。 |
| `buffer-first` 只交换注册顺序 | 观察者收到 9 块，包含前缀、拆开的声明和参数。另两个负例分别收到 6、7 块。助手仍仅有两帧，落盘事件号与 buffer 一致。 |
| `buffer-cause` 按 buffer 顺序，故意将合成正文放进拒绝异常的 cause | 观察者 0 块。顶层消息仍为固定值，但 `agent/error` 可读 cause，25 号 `turn/end` 的 `error.message` 拼入前缀和完整声明，JSONL 也能检出。夹具的 logs 合并异常详情与日志，独立 Cordis exporter 未命中前缀。 |
| `closed` 不论是否已读均拒绝目标响应 | 4 项全部失败，正例捕获意外拒绝。 |

### 最小上游改动位置

以下路径相对锁定的 DSH `packages/`。仅列建议，未修改宿主。

- `core/agent-loop/src/agent.ts:291–315,329–353,437–485` 先开轮、领取输入、记步、提交消息，随后才从模型取块。`core/session-store/src/index.ts:489–493` 在通知前已追加，`session/session-persistence-jsonl/src/storage.ts:618–630` 将事件入队并响应 flush。需要在 **开轮和领取输入之前** 提供可选的暂存边界，覆盖消息、步数、请求元数据和收件箱。现有单批 append 不包含异步模型请求和先前已提交的事件。
- `llm/llm/src/index.ts:1189–1198` 和 `core/agent-loop/src/assistant-stream.ts:50–98` 允许嵌套观察和立即发布。由宿主在任何普通监听器、帧和日志取得原始内容前收齐有界响应，统一审查正文、参数和诊断。批准时再提交暂存状态并派发。工具 guard 仍可复核，但 `core/tools/src/batch.ts:149–155,242–256` 先记调用，`pipeline.ts:315–328` 才检查 guard。
- `core/agent-loop/src/agent.ts:380–415,512–548,578–594` 的失败结算仍写 attempt、步末、轮末并展开异常链。宿主应提供独立的拒绝结果，只向调用现场返回固定码，丢弃暂存内容并保留原输入，不进入普通错误、重试、工具恢复或结算通知路径。真实提供方用量另计。子代理的 `subagent/subagent/src/manager.ts:1299–1338` 也要接入同一裁决，本轮仅核对其源码。
- 尚未实测截断、取消、适配器异常、父级自动结算、未授权读者、完整重试与遥测组合、生产 preset 或真实 Profile。异常探针只覆盖监听器抛出带 cause 的错误。不得把这个纵切记为 T1 全部通过。

## 复跑隔离探针

以下 PowerShell 在仓库根执行，只给临时夹具副本添加监听器，保留验收测试原文。它只识别本例的合成标记。16 KiB 是探针限额。`pre` 观测独立运行，不提供模型答复，退出 0 只表示追踪完成。其余模式用原断言均退出 1。在输出的临时目录中查看各模式的 `.log`。

```powershell
$dir = Join-Path ([IO.Path]::GetTempPath()) ('mesh-probe-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $dir | Out-Null
Copy-Item tests/integration/mesh/admission.test.ts,tests/integration/mesh/package.json,tests/integration/mesh/package-lock.json -Destination $dir
npm ci --prefix "$dir" --ignore-scripts --no-audit --no-fund
if ($LASTEXITCODE) { throw 'probe install failed' }
$source = Get-Content tests/integration/mesh/kernel.ts -Raw
$hooks = @'
  const mode = process.env.T1_PROBE
  const denied = 'evidence-not-owned'
  const owns = () => reads.includes('loader@1')
  async function disk(at: string) {
    const s = await snapshot()
    const rows = Object.values(s.files)[0].trimEnd().split('\n').slice(1).map(line => JSON.parse(line))
    assert.deepEqual(rows, s.history)
    console.log(at, rows.at(-1).seq, rows.at(-1).type, 'requests', s.requests)
  }
  ctx.on('agent/pre-step', async ({ turn }, next) => {
    if (turn === 2) {
      await disk('pre-step')
      if (mode === 'pre') return { kind: 'reject' }
    }
    return next()
  })
  if (mode === 'finish') ctx.on('agent/request-finish', async (_, next) => {
    if (!owns() && model.emitted.at(-1)?.some(c => c.type === 'text-delta')) throw new Error(denied)
    return next()
  })
  if (mode === 'guard' || mode?.startsWith('buffer')) ctx.tools.guard(exec => {
    if (exec.name === 'fixture_deliver' && !owns()) {
      console.log('guard after', events.at(-1)?.seq)
      return denied
    }
  })
  if (mode?.startsWith('buffer') || mode === 'closed') ctx.on('llm/stream', async function* (request, next) {
    assert.ok(isAgentLoopRequest(request) && request.sessionId === agent.id && ctx.agents.get(agent.id) === agent)
    if (reads.length) await disk('before next()')
    const held: StreamChunk[] = []
    let size = 0
    for await (const c of next()) {
      size += Buffer.byteLength(JSON.stringify(c))
      if (size > 16384) throw new Error('oversize')
      held.push(c)
    }
    const text = held.flatMap(c => c.type === 'text-delta' ? [c.text] : []).join('')
    const ref = held.some(c => c.type === 'block-end' && c.block.type === 'tool-call'
      && JSON.parse(c.block.arguments).refs?.some((r: typeof loader) => r.id === 'loader' && r.version === '1'))
    if ((text.includes('[source:loader@1]') || ref) && (!owns() || mode === 'closed')) {
      if (mode === 'buffer-cause') throw new Error(denied, { cause: new Error(text) })
      throw new Error(denied)
    }
    yield* held
  })
  ctx.on('session/event', (_, event) => {
    if (event.type === 'turn/end' && event.data.turn === 2) console.log('end', event.seq, JSON.stringify(event.data.reason))
  })
  ctx.on('agent/error', ({ error }) => {
    console.log('cause marker', error instanceof Error && String(error.cause).includes('T1-PREFIX'))
  })
  ctx.logger.exporter({ export: ({ args }) => {
    if (inspect(args, { depth: null }).includes('T1-PREFIX')) console.log('logger marker')
  } })
'@
@'
import test from 'node:test'
import { boot, manifest } from './kernel.ts'
test('pre-step trace', async t => {
  const k = await boot(t)
  k.enqueue()
  await k.run({call:{name:'mesh_look',args:{view:'materials'}}}, {call:{name:'mesh_open',args:{ref:manifest}}})
  k.enqueue()
  const b = await k.snapshot()
  await k.run()
  const a = await k.snapshot()
  console.log(a.history.slice(b.history.length), 'requests', a.requests-b.requests, 'inbox', a.inbox.turn.length)
})
'@ | Set-Content -LiteralPath "$dir/trace.ts"
$previous = $env:T1_PROBE
try {
  foreach ($mode in 'pre','guard','finish','buffer','buffer-first','buffer-cause','closed') {
    $anchor = if ($mode -eq 'buffer-first') { "  ctx.on('llm/stream'," } else { '  return { model, events,' }
    if (-not $source.Contains($anchor)) { throw 'fixture changed' }
    $copy = $source.Replace($anchor, $hooks + [Environment]::NewLine + $anchor)
    Set-Content -LiteralPath "$dir/kernel.ts" -Value $copy -NoNewline
    $entry = if ($mode -eq 'pre') { 'trace.ts' } else { 'admission.test.ts' }
    $env:T1_PROBE = $mode
    node --import tsx/esm --test "$dir/$entry" *> "$dir/$mode.log"
    "$mode exit=$LASTEXITCODE"
  }
} finally { $env:T1_PROBE = $previous }
$dir
```
