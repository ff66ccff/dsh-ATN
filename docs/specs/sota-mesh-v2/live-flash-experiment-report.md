Status: draft (2026-12-30)

# Desktop 隔离 Profile 上的 HY 4.1 Flash 实测

2026-12-30 06:48:17 UTC，唯一一次真实推理请求在 4,666 ms 后收到 **HTTP 429 `FREE_QUOTA`**。Desktop 成功启动并加载 `dsh-opencode-go`。这个 Profile 在该插件下只注册了 `dsh-opencode-free`，未提供可用的非 Free 路由。烟测未通过，按约定停止，未换模型或重试。没有三臂样本。

## 现场模型目录

Desktop 内置 Node 为 `v24.22.3`，`@deepseek-ai/dsh-llm` 为 `0.4.1-alpha.1`。用原生 `runProfile` 启动副本，核对 `profileContext.dir` 和 `startedBundles` 后，通过 `ctx.get('llm')` 取得 LlmRuntime。先筛选插件的 Go 和 Free provider，逐个调用 `listModels(providerId)`，再用 `resolveModelInfo` 补充上下文及默认输出量。目录发现使用 0 次推理。

下表列出该次现场目录的全部 9 行。两项 limits 的单位均为 token。破折号表示没有返回该字段，默认输出量不能用作最大输出上限。

| providerId | modelId | displayName | contextWindow | defaultMaxTokens |
|---|---|---|---:|---:|
| dsh-opencode-free | big-pickle | Big Pickle | 200000 | — |
| dsh-opencode-free | mimo-v2.6-flash-free | MiMo-V2.6-Flash Free | 200000 | — |
| dsh-opencode-free | deepseek-v4.1-flash-free | DeepSeek V4.1 Flash 1214 Free | 200000 | — |
| dsh-opencode-free | iceman-free | Iceman Free | 262144 | 65536 |
| dsh-opencode-free | nemotron-3.5-super-vl-free | Nemotron 3.5 Super VL Free | 1048576 | 65536 |
| dsh-opencode-free | nemotron-3.5-lightning-free | Nemotron 3.5 Lightning Free | 262144 | 65536 |
| dsh-opencode-free | hy4-flash-free | Hy4.1 flash Free | 1048576 | — |
| dsh-opencode-free | muse-ember-1.1-free | Muse Ember 1.1 Free | 1048576 | 65536 |
| dsh-opencode-free | flint-v1.1-free | Flint 1.1 Free | 262144 | 65536 |

用户指定的 **HY 4.1 Flash** 对应显示名 `Hy4.1 flash Free`，模型 ID 中省略了小版本号。首次只读发现时，仅按 ID 匹配会误选 DeepSeek。补上显示名回归测试并修正后，第二次只读发现锁定 `hy4-flash-free`，烟测启动后再次核对该路由。没有向 DeepSeek 或其他模型发请求。没有发现另一个 HY、Hunyuan 或非 Free 的 4.1 Flash 条目。这里仅描述副本当时可见的目录，无法推断账号订阅状态或配额恢复时间。

## 一次真实请求

经原生 LlmRuntime 的 `prepareCall` 和 `stream` 调用 `dsh-opencode-free/hy4-flash-free`。提示为 `Reply with OK only.`，无工具，`maxTokens=64`。45 秒截止时间涵盖准备和流式读取，耗时不含 Profile 复制与启动。Free 路由使用独立的 Bun 进程。本次为该进程预加载同一份单次 POST 限制，使用独占文件防止重复发出，并仅从 HTTP 响应读取数字状态码。没有改写插件文件。

| 观察项 | 实测 |
|---|---|
| 推理 POST / 重试 / 拦截的重复 POST | 1 / 0 / 0 |
| HTTP / finish.kind / failure.code | 429 / error / FREE_QUOTA |
| 请求耗时 / 超时 | 4666 ms / 否 |
| 文本字符 / 精确回复 OK | 0 / 否 |
| 请求错误 / 配额拒绝 | 1 / 1，指同一次失败 |
| U / H / W / O / totalTokens | 未返回 / 未返回 / 未返回 / 未返回 / 未返回 |

HTTP 状态文件和 DSH 的失败结果一致。没有可供计量的 TokenUsage，无法从空文本推断零用量、零费用或缓存命中情况。

## 三臂与计量边界

真实配对实验要求烟测返回 HTTP 200。此次在首个任务之前停止，未启动三臂调度，未调用 v3 的 D1–D4 生产链路。该提交提供目录、单次烟测、准入判断与离线判分计量函数。完整三臂执行器和多文件题库仍未实现。

| 臂 | 实际任务数 | 推理次数 | Y | U / H / W / O | T | 10⁶ Y/T | 缓存命中占比 | 耗时 |
|---|---:|---:|---:|---|---:|---:|---:|---:|
| solo | 0 | 0 | — | — | — | — | — | — |
| dsh-native-team-style | 0 | 0 | — | — | — | — | — | — |
| clean-slate-v3 | 0 | 0 | — | — | — | — | — | — |

没有逐题记录、可求和的分母或有效配对。烟测不计入任何臂。样本量为一次失败的探测和零组配对，不能比较质量、速度、收益、成本或可用性。

离线单测用独立的确定性用例检查提交的有限状态转移表，只有宿主检查通过才计入 Y。按 DSH 0.4.1 的分离计数定义，U 是 `inputTokens`，H、W 是 `cacheReadTokens`、`cacheWriteTokens`，O 是 `outputTokens`。完整时 T = U + H + W + O，缓存命中占比为 H / (U + H + W)。任一请求缺少总量且无法完整重建时，整格 T 与 10⁶ Y/T 留空。缺失的缓存字段保留未知。模拟用量仅用于测试。

## 隔离与证据

基线为 `f1aa092`，工作分支为 `feat/sota-v3-live-flash-exp`。每次启动前在本 worktree 的 `.artifacts/mesh/live-v3-flash/` 下创建新目录，用文件系统复制 Profile 和插件，跳过符号链接、插件管理缓存及备份。只让 Desktop 子进程将 `DSH_HOME` 指向该副本，凭据处理留给 DSH 原生服务。子进程标准输出和错误输出不入日志，退出后清除副本。最终复核没有残留 scratch 目录。

源 Profile 为 `~/.dsh/profiles/desktop`。按 `experiments/desktop-flash-runtime-validation.mjs` 的排序及分隔符规则，将相对路径、NUL、文件字节流、NUL 依次送入 SHA-256。排除 `node_modules`、`.plugin-manager` 和 `.backup-*`。本次结果证明纳入校验的 12 个文件路径和字节在检查点一致。该方法不覆盖排除项、文件时间戳或检查点之间的瞬时状态。

| 检查点 | 文件数 | SHA-256 |
|---|---:|---|
| 目录核验前 | 12 | `a7d3c6a34db8d7aef49aa403c94d764488c48e0859d86d2cdce2be47ed587be3` |
| 目录核验后 | 12 | `a7d3c6a34db8d7aef49aa403c94d764488c48e0859d86d2cdce2be47ed587be3` |
| 烟测前 | 12 | `a7d3c6a34db8d7aef49aa403c94d764488c48e0859d86d2cdce2be47ed587be3` |
| 烟测后 | 12 | `a7d3c6a34db8d7aef49aa403c94d764488c48e0859d86d2cdce2be47ed587be3` |

本地保留的 `catalog.json`、`smoke.json`、`*-hashes.json`、单个 `*.http` 状态文件与 `smoke.lock` 均在上述忽略目录中。没有提交副本、原始请求、响应正文或历史 JSON 变更。

## 验证记录

- `npm run typecheck` 通过。外层 Node 为 `v24.19.0`。
- `node --import tsx/esm --test tests/unit/mesh/live-v3-flash-experiment.test.ts` 通过 10/10。覆盖目录别名、分离计量、进程间单次发送、超时、429、准入、判分和隔离目录校验。
- 改动前执行 `node --import tsx/esm --test "tests/unit/mesh/v3/*.test.ts"`，通过 72/72。
- 现场入口为 `node --import tsx/esm experiments/mesh/live-v3-flash-experiment.ts`，分别使用 `--catalog` 和 `--smoke`。后者会实际发送推理请求，本次已经锁定。收到 429 后仅做离线核验，未复发请求。
- 烟测后按 Desktop 对应版本的类型定义修正缓存计量，补强了启动路径、截止时间和发送保护。最终版本用离线测试和保留的记录核对，未对这些后续调整重新做线上验证。
