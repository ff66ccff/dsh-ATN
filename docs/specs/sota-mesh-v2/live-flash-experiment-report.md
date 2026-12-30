Status: draft (2026-12-30)

# 付费 OpenCode Go 上的 HY 4.1 Flash 三臂实测

2026-12-30，分支 `feat/sota-v3-live-flash-exp`，基线 `d49c944`，现场执行器 `1052418`。本轮 26 次编码请求加 1 次烟测都返回 HTTP 200，共 22,995 token。Team-v2 全部通过，v3 少通过 1 个模块且总用量较低，Solo 的所有响应都未通过编辑格式校验。旧实验中的 429 只描述当时的 Free 请求。

## 付费路由与隔离

上次只装入了 `profiles/desktop`。本机上游源码在 `packages/credentials/credentials-local/src/index.ts` 和 `packages/util/home-paths/src/index.ts`。未显式指定 path 或 dshHome 时，凭据服务使用 `$DSH_HOME/.credentials.yaml`。Desktop 安装的 `dsh-opencode-go/lib/index.js` 先通过原生服务解析所选账号，再按可用状态注册 Go。Free 有独立开关。根目录的这个文件确实存在，原隔离布局缺少它。保留 Desktop 配置，并补齐该文件后即可注册 Go，无需复制全局缓存、会话或其他设置。

未检查凭据内容或加密形式。每次启动先在工作树忽略目录下为当前 Windows 用户建立专用目录，用系统文件复制原样放入上述文件和 Profile，跳过链接、插件管理缓存及备份。子进程只继承最小系统环境，重定向用户目录、临时目录及 DSH_HOME。只有原生服务和适配器处理认证。子进程标准输出和错误输出丢弃，实验只保存公开目录、固定烟测回复、计数、枚举结果和校验摘要。模型只接触合成任务，未向其提供项目文件或用户配置。

Desktop 内置 Node `v24.22.3` 的 `runProfile` 核验挂载目录及插件后，通过 `ctx.get('llm')` 枚举付费 provider。只对 `dsh-opencode-go` 调用 `listModels` 和 `resolveModelInfo`，不查询 Free 目录。未注册、仅有 Free、模型 ID 后缀为 `-free`、显示名标有 Free、目标不唯一、准备后路由变化均不能进入推理。不会改用 DeepSeek。下表来自 `--catalog`，推理 0 次。默认输出缺失记为 —。

| 付费 modelId | displayName | contextWindow | defaultMaxTokens |
|---|---|---:|---:|
| `deepseek-v4.1-flash` | DeepSeek V4.1 Flash 1214 | 1000000 | 65536 |
| `glm-5.3` | GLM-5.3 | 1000000 | 65536 |
| `gemini-4-argon` | Gemini 4 Argon | 1048576 | — |
| `hy4` | Hy4 | 1048576 | — |
| `qwen4-max` | Qwen4 Max | 1000000 | 65536 |
| `longcat-2.5` | LongCat-2.5 | 1000000 | 65536 |
| `step-5` | Step 5 | 1000000 | — |
| `hy4-flash` | Hy4.1 flash | 1048576 | — |
| `beam-contributor` | Beam Contributor | 1048576 | 65536 |
| `glm-5.4` | GLM-5.4 | 1000000 | 65536 |
| `minimax-m4` | MiniMax M4 | 1000000 | 65536 |
| `muse-ember-1.1` | Muse Ember 1.1 | 1048576 | 65536 |
| `deepseek-v4.1-flash-fast` | DeepSeek V4.1 Flash 1214 Fast | 1000000 | 65536 |
| `glm-5.3-fast` | GLM-5.3 Fast | 1000000 | 65536 |
| `kimi-k3.1-pro-fast` | Kimi K3.1 Pro Fast | 1048576 | 65536 |
| `kimi-k3.2-flash` | Kimi K3.2 Flash | 1048576 | 65536 |
| `subq-savant-1.4` | SubQ Savant 1.4 | 4194304 | 65536 |
| `subq-savant-1.5` | SubQ Savant 1.5 | 4194304 | 65536 |

## 单次付费烟测

`dsh-opencode-go/hy4-flash` 对应 `Hy4.1 flash`。原生 `prepareCall` 和 `stream` 使用空工具和提示 `Reply with OK only.`。本地首次预检错将目录前缀当作推理前缀，在 19 ms 时拦截 1 次，发出 0 个 POST。核对插件的 `modelBaseURL` 后，锁定目录 GET 为 `/inference/go/v1/models`，推理 POST 为 `/inference/go/openai/v1/chat/completions`，均限 HTTPS 的 `opencode.ai`。禁止重定向、第二次 POST 和 Free 的 Bun worker。预检结果单独留存。

| 实际发送 | HTTP | 回复 | finish | maxTokens | 超时上限 | 耗时 | inputTokens | cacheReadTokens | cacheWriteTokens | outputTokens | totalTokens |
|---:|---:|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 200 | `OK`（2 字符） | max-tokens | 64 | 45 s | 2,327 ms | 26 | — | — | 64 | 90 |

未重试。HTTP 状态取自实际 fetch 响应。旧准入函数仅允许 `stop`，现场返回了完整的两个目标字符，但刚好触及输出上限。按本次以 HTTP 200、真实回复及用量为准的要求，补测后增加窄例外，要求恰好两字符、回复匹配、输出量等于 64、单次发送、零拦截、无错误。没有再次烟测。三臂编码仍要求 `stop` 和严格的 JSON 编辑格式。

## 配对协议

每个任务在三臂间共享相同的基线、规格、整文件 edit 模板和宿主测试。按题号轮转首发臂，各臂各题重新开始。一次请求最多 1,024 个输出 token，截止 60 秒。整次调用上限 48，含烟测。没有自动重试。仅第 4 题允许宿主检查失败后提供首条反例再修复一次。拒绝或失败不会替换成离线结果。

| 任务 | 工作单元 | 独立检查 |
|---|---|---|
| T1 | 修复转义键值对解析 | 9 例，覆盖首个未转义等号、空值、反斜线和非法转义 |
| T2 | ranges、rotate、runs、balance 四个独立模块 | 5 + 5 + 5 + 6 例，包括负数、旋转取模、Unicode 码点、首个平衡点 |
| T3 | span 共享契约，width 和 intersection 两个依赖模块 | 4 + 4 + 5 例，依赖测试实际加载同一份 span.ts，包括负端点和半开区间 |
| T4 | 修复含负数的最短非空子数组 | 9 例，包括非正阈值、空数组及无解。有限用例不证明 O(n) 复杂度 |

- **Solo** 在同一题内按顺序追加用户消息和模型原始文本。后续轮次保留先前失败的文本历史。
- **Team-v2** 由宿主逐个分配独立 worker，声明 claim_task、send_message、handoff 三个工具，完整传递先前任务及回复。协调由宿主执行，要求模型返回编辑。测量的是该交接协议，未运行完整的 DSH Team 产品调度器。
- **Clean-slate-v3** 使用 D1 冻结检查清单和依赖，D2 的 `solveOptimalContextChunks` 切分独立工作，Dinkelbach 在等预测收益下按序列化字节数选择必要证据或广播。每块固定附加费为 0，题面平均字节数作为重放规划参数。D3 在 SQLite WAL 里登记工作、版本依赖、预留、租约、结算及判定。D4 的 `dispatchReasoning` 为每次调用新建有持久化日志的 DSH Session，通过同一原生 LlmRuntime 发送结构化材料和空工具。T2 可并发，T3 仅在契约通过后传递经版本和摘要校验的代码。受控编辑在独立合成 Git 仓库的真实 worktree 上执行，宿主检查合并树快照，通过才发布到实验集成引用。

宿主在独立 Node 进程读取实际 TypeScript 文件并剥离类型，在受限 VM 运行模块，依赖仅允许指定的本地 span 模块。期望值留在 VM 外。检查覆盖运行时行为，不等同于编译所有模型输出。实验宿主的类型检查另行运行。

## 现场结果

三臂使用同一付费模型，选用该路由列出的最低推理档 `off`。共完成 12 个任务格。26 次编码 POST 全部 HTTP 200、`finish=stop`，无重发、拦截或超时，返回总量 26/26。编码合计 U = 15,504、O = 5,865、T = 22,905，任务格墙钟时间之和 183,718 ms。烟测另计。计时涵盖各格的本地准备、推理、检查和 Git 操作，不含 Profile 复制、启动和关闭。并发任务按经过时间计。

Y 是 D1 接受的模块数。每套模块测试全部通过且依赖成立才给 1 分，每臂上限 9。未通过和依赖跳过分别列出，两者都不计分。执行器的 `failed` 为两列之和。拒绝统计显式拒绝或 HTTP 401/403/429，格式错误单列说明。修复不增加分值上限。U、H、W、O 依序是 TokenUsage 的 inputTokens、cacheReadTokens、cacheWriteTokens、outputTokens。T 取 totalTokens，失败和修复均计入。汇总比率直接用总分和总量。— 表示字段缺失或分母组成不全。

### 三臂合计

| 任务 | 臂 | POST | Y | 未通过 | 跳过 | 拒绝 | 修复 | U | H | W | O | 原始 T | 10⁶ Y/T | 命中率 | 墙钟 ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 合计 | solo | 7 | 0 | 7 | 2 | 0 | 0 | 2560 | — | — | 2065 | 6161 | 0.00 | — | 39143 |
| 合计 | team-v2 | 9 | 9 | 0 | 0 | 0 | 0 | 9005 | — | — | 1757 | 10762 | 836.28 | — | 60532 |
| 合计 | clean-slate-v3 | 10 | 8 | 1 | 0 | 0 | 1 | 3939 | — | — | 2043 | 5982 | 1337.35 | — | 84043 |

### 逐题配对

| 任务 | 臂 | POST | Y | 未通过 | 跳过 | 拒绝 | 修复 | U | H | W | O | 原始 T | 10⁶ Y/T | 命中率 | 墙钟 ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| T1 | solo | 1 | 0 | 1 | 0 | 0 | 0 | 218 | — | — | 475 | 693 | 0.00 | — | 5109 |
| T1 | team-v2 | 1 | 1 | 0 | 0 | 0 | 0 | 576 | — | — | 392 | 968 | 1033.06 | — | 8646 |
| T1 | clean-slate-v3 | 1 | 1 | 0 | 0 | 0 | 0 | 360 | — | — | 411 | 771 | 1297.02 | — | 11176 |
| T2 | solo | 4 | 0 | 4 | 0 | 0 | 0 | 1879 | — | — | 949 | 4364 | 0.00 | — | 20187 |
| T2 | team-v2 | 4 | 4 | 0 | 0 | 0 | 0 | 5108 | — | — | 746 | 5854 | 683.29 | — | 25465 |
| T2 | clean-slate-v3 | 4 | 4 | 0 | 0 | 0 | 0 | 1310 | — | — | 717 | 2027 | 1973.36 | — | 23978 |
| T3 | solo | 1 | 0 | 1 | 2 | 0 | 0 | 193 | — | — | 218 | 411 | 0.00 | — | 5154 |
| T3 | team-v2 | 3 | 3 | 0 | 0 | 0 | 0 | 2692 | — | — | 332 | 3024 | 992.06 | — | 20398 |
| T3 | clean-slate-v3 | 3 | 3 | 0 | 0 | 0 | 0 | 1118 | — | — | 327 | 1445 | 2076.12 | — | 33025 |
| T4 | solo | 1 | 0 | 1 | 0 | 0 | 0 | 270 | — | — | 423 | 693 | 0.00 | — | 8693 |
| T4 | team-v2 | 1 | 1 | 0 | 0 | 0 | 0 | 629 | — | — | 287 | 916 | 1091.70 | — | 6023 |
| T4 | clean-slate-v3 | 2 | 0 | 1 | 0 | 0 | 1 | 1151 | — | — | 588 | 1739 | 0.00 | — | 15864 |

### 失败与缓存证据

- Solo 的 7 次响应均被判为 `invalid-candidate`，未进入代码测试。T3 的 span 未获接受，width 和 intersection 因此跳过。T4 没有可测候选，未触发反例修复。无法凭格式拒收推断其算法能力。未保留响应正文，不能断言具体语法原因。
- Team-v2 通过 9 套。v3 的 T4 两次都提交了可执行编辑。初次检查在 0 起算的第 2、4、5、6 例失败，使用 718 token。宿主只反馈首条反例和原候选，修复使用 1021 token，仍在第 2、5 例失败。对应输入为 `([-5,-1,-4], -2)` 与 `([0,0], 0)`，两者预期均为 1。
- H 只在 Solo T2 的 runs、balance 两次有值，分别为 512 和 1,024。W 在 26 次中均未提供。表中不把缺失值补为零，无法直接计算完整的 H/(U+H+W)。按分离计数恒等式用 T−O 表示输入总数，这两次可分别计算 512/1,073 = **47.72%** 和 1,024/1,442 = **71.01%**。
- 额外的代数核对依赖 T 完整、四类互斥且非负这一前提。其余 24 次均有 T−U−O = 0。在该前提下，Solo T2 的隐含命中占比为 1,536/3,415 = **44.98%**，Solo 合计为 1,536/4,096 = **37.50%**，其余格的隐含占比为 0%。这是推导值，未回填 TokenUsage 或用作已报告的缓存读写量。
- D1 三账本中可核实的是原始 token 账。没有本次订阅的可验证分项价格和成本数据，等价 token、美元成本和收益率均未知。预留中的货币维度未用于报价。不得把缺失计费解释为免费。

### 解释边界

T1 的 Solo 与 v3 都只调用一次，v3 多用 78 token，无法支持“零协调开销”的结论。T2 两个全通过臂中，v3 用 2,027 token，Team-v2 用 5,854。T3 两臂也均通过，v3 用 1,445 token，Team-v2 用 3,024。跨题累计，v3 比 Team-v2 少用 4780 token，但少通过 1 套，墙钟多 23511 ms。不能据此推断 v3 在等质量下整体占优。

每题每臂仅一次，题目少且任务难度、格式约束、系统说明、工具声明、并发、缓存顺序及本地 Git 成本都会影响结果。Solo 的格式失败和跳过使三臂实际调用数不等。本轮无法分离每个机制的因果效果，不能估计稳定性或推广到生产负载。

## 隔离校验和复核

全树 SHA-256 覆盖 `~/.dsh/profiles/desktop` 中 8,923 个文件、目录结构和 1 个符号链接的链接文本。按名称排序，对相对路径、类型标识、文件字节或链接文本及 NUL 分隔符取摘要。不会跟随链接。覆盖范围与下方旧记录的 12 文件摘要不同。另对 `~/.dsh` 顶层 53 个条目的名称及类型排序取摘要，不读根目录凭据文件的内容做校验。

| 阶段 | Desktop 前 SHA-256 | Desktop 后 SHA-256 |
|---|---|---|
| 目录 | `13783c8d1205e6148c33487ab30976956e7569cc18e8ba852b91f0e0b7d517ee` | `13783c8d1205e6148c33487ab30976956e7569cc18e8ba852b91f0e0b7d517ee` |
| 本地发送前拦截 | `13783c8d1205e6148c33487ab30976956e7569cc18e8ba852b91f0e0b7d517ee` | `13783c8d1205e6148c33487ab30976956e7569cc18e8ba852b91f0e0b7d517ee` |
| 付费烟测 | `13783c8d1205e6148c33487ab30976956e7569cc18e8ba852b91f0e0b7d517ee` | `13783c8d1205e6148c33487ab30976956e7569cc18e8ba852b91f0e0b7d517ee` |
| 三臂实跑 | `13783c8d1205e6148c33487ab30976956e7569cc18e8ba852b91f0e0b7d517ee` | `13783c8d1205e6148c33487ab30976956e7569cc18e8ba852b91f0e0b7d517ee` |

顶层结构 8 个检查点均为 `b944a7dac27599ff0d347b9481295635e1330745195b9a601b531431eeb0a7c2`。检查点一致，未发现源 Profile 内容变化。摘要不能证明两次检查之间没有瞬时变化，也不覆盖源 Profile 之外的文件内容或时间戳。实跑退出后，`.artifacts/mesh/live-v3-flash-paid/` 下没有 scratch 子目录。27 份 HTTP 状态记录均为 200，保留在忽略目录，未提交本地原始记录。

## 验证与入口

- 目录、烟测和实跑依次使用 `node --import tsx/esm experiments/mesh/live-v3-flash-experiment.ts`，参数分别为 `--catalog`、`--smoke`、`--run-live`。后两项会消费付费额度，均已锁定。
- 红灯提交 `b0e16a6`、`ad1c817`、`16ea316` 分别复现免费回退、端点路径错误、精确 OK 触顶及三臂能力缺失。
- `npm run typecheck` 通过。`node --import tsx/esm --test tests/unit/mesh/live-v3-flash-experiment.test.ts` 通过 15/15，包含脚本化离线三臂演练。演练数据不进入现场表。
- `node --import tsx/esm --test "tests/unit/mesh/v3/*.test.ts"` 通过 72/72。`npm run build` 通过。
- 额外直接用 Desktop 内置 Node 跑离线演练时，临时 Git 目录的退出清理报 EPERM。已核对并移除该演练目录。正式入口由外层 Node 清理，各阶段均完成前后校验和清理。付费烟测子进程成功返回，外层当时按旧准入条件报未通过，随后按上文所述补测处理。
- 逐项核对 26 个请求与 12 格的 U、O、T，以及各臂请求量、修复、分数、耗时和总量。现场结果包括所有格式失败、依赖跳过和两次未通过的 T4 候选。

---

以下为 `d49c944` 保存的 Free 历史记录，时间、结果和验证范围保持原样。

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
