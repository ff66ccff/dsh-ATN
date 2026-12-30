Status: draft (2026-12-30)

# SOTA Mesh v2 边界与可靠性 QA

在 `feat/sota-mesh-v2-redteam` 上从 `eef8ebbc4af2` 开始验证。Windows 本地实测覆盖临时 Git 仓库、实际 linked worktree、独立 WAL、DSH Team、Gateway 与脚本模型。最终代码 `7745bab5a82f` 通过 36 项新增测试和 123 项指定回归。另有三项历史声明审计失败，T5 在并发下可重现临时目录清理失败。未修改这两组用例和历史材料，未改动 T1–T4 宿主探针。

## 红灯与修复

| 失败测试提交 | 修复提交 | 实测变化 |
| --- | --- | --- |
| `11263e6b95dd` | `5486c7609524` | 新矩阵 24/35 → 35/35。失败项为 W1、W2、E2、E4、E5、N2 两例、N3 和 N4 三例 |
| `5206f6c22f88` | `7745bab5a82f` | N3、N4 定向 7/8 → 8/8。新增负推理计数原先未拒绝。最终完整矩阵 36/36 |

- `src/mesh/kernel/workspace-leases.ts:55–64,200–207` 的锁冲突检查原先折叠大小写，实际 glob 授权却区分大小写。Windows 授权现在对两边做相同的大小写处理，组件检查保留路径原拼写。移除非末尾的独立 `.`，保留绝对路径、父段及末尾点段的拒绝。
- `src/mesh/dsh/native-run.ts:336–352,443` 的原生工具原先漏检对象键和不完整引用，凭证查询也直接返回旧缓存。现在检查键、值和标签完整性，列举前重新检查持有权，保留 WAL 历史。
- `native-run.ts:115` 的唤醒资格原先只查授权。现在原生停止屏障生效时，队列不能激活等待者。
- `native-run.ts:307–317` 原先只检查总量，缺少总量时漏计缓存输入。现在校验各分量，拒绝低于可观测分量之和的总量。未提供总量时，按宿主 `TokenUsage` 的独立输入、缓存读写和输出求和。推理细分单独校验，避免重复收取。无效计数不能向下游发布，结算不超过预留上限。

## 逐项记录

测试入口为 `tests/integration/mesh/sota-mesh-v2-boundary-qa.test.ts`。下表每行对应一个实际用例，括号内标识参数化分支。红绿表示先复现再修复，其余通过项从首次有效运行起即通过。

| 用例 | 行为与观察 | 结果 |
| --- | --- | --- |
| W1 | 两个管理器用不同盘符大小写指向同一仓库。斜杠与反斜杠等价，Windows 上 `SRC\Foo.ts` 和 `src/foo.ts` 授权一致，另一持有者冲突。含 glob 大小写 | 红绿 |
| W2 | `./src/a.ts` 与内部点段匹配，`..`、末尾点段、UNC、盘符相对和绝对路径在申请与写入时均拒绝 | 红绿 |
| W3 | 原生 rename 同查来源、目标与嵌套路径。越界不执行工具体、不改变账本，合法重命名只执行一次 | 通过 |
| W4 | 非法 run 和 actor 分支组件在调用 Git 前拒绝 | 通过 |
| W5 | 有效分支经 Git 验名。脏树、未跟踪内容、未合入提交与租约在拒绝清理后仍在 | 通过 |
| E1 | 同工作区另一 run、另一 actor、相同 ID 的 `@2` 均不能使用 `@1`。跨 run 查询为空，正确凭证可完成 | 通过 |
| E2 | 授权撤回后，完成与发帖被拒，已打开的凭证从查询消失，WAL 保留原记录 | 红绿 |
| E3 | 看板核验 Markdown source、代码块 artifact、JSON receipt 和嵌套 refs。拒绝时帖子和通知均为空，合法引用可发布 | 通过 |
| E4 | 原生工具核验三类文本和 JSON 对象键。合法引用可用，错误版本不进入工具体 | 红绿 |
| E5 | 看板与工具一致拒绝缺版本、空版本和重复分隔符 | 红绿 |
| E6 | 非持有人提交、错版本、自审、提交后撤权均不推进版本。恢复授权后独立审核通过 | 通过 |
| R1 | 主题撤权后读、回放、回帖和待发通知均受限。新增成员不能看到旧线程 | 通过 |
| R2 | 跨 session 或失效 run epoch 的快照与控制均被拒绝，原 run 仍在运行 | 通过 |
| C1（同 ID） | 旧租约围栏不能批准。重新审阅后同 RPC ID 双批准仅一次成功，集成引用只推进一次 | 通过 |
| C1（异 ID） | 两个 RPC ID 竞争同一新审阅，仅一次成功。原仓库 HEAD 不变 | 通过 |
| C2（同 ID） | 两次并发 native claim 复用工具调用 ID，只有一次成功，Team 与 DAG 版本同步 | 通过 |
| C2（异 ID） | 不同调用 ID 竞争同一初始版本，只增长一个版本，工具预算无占用 | 通过 |
| C3（同 ID） | assign 返回同一凭证键，实际投递一次，计费一次，重试不重发 | 通过 |
| C3（异 ID） | 只有一次认领成功，另一操作收到旧版本错误。WAL 为 accepted 和 failed，预留清零 | 通过 |
| C4 | 同一 operationId 并发绑定不同收件人发生冲突，仅一条记录和一次计费 | 通过 |
| D1 | 投递回调抛错后状态为 unknown，held 为零。实际尝试消耗一次请求，同键不重发 | 通过 |
| D2 | 截去末帧 12 字节。恢复保留已确认前缀，尾部未确认操作为 unknown，partial-tail 拒绝再写，文件字节不变 | 通过 |
| N1 | 步进额度拒绝零、负数、NaN 与 Infinity。总量配置和账本拒绝负数与非有限数 | 通过 |
| N2（maxTokens） | 零 token 上限拒绝首个请求，待发提及不能唤醒等待者 | 红绿 |
| N2（maxCostMicros） | 零成本上限同样阻止请求与唤醒，未扣请求数 | 红绿 |
| N3 | 零用量可结算。无总数时 1 输入、1 输出、3 缓存读、2 缓存写共计 7，推理明细不重复计费 | 红绿 |
| N4（负总量） | 拒绝输出，按上限结算且无占用 | 通过 |
| N4（NaN） | 非有限输入不发布，预留清零 | 通过 |
| N4（Infinity） | 非有限输出不发布，预留清零 | 通过 |
| N4（负输入） | 负输入不能由正输出抵消 | 红绿 |
| N4（负缓存） | 合法总数不能掩盖负缓存读数 | 红绿 |
| N4（负推理） | 合法总数不能掩盖负推理明细 | 红绿 |
| N4（不一致的零） | 已有正输入与输出时不能上报零总量 | 红绿 |
| M1 | 三节点环、编辑自环和创建自环均被拒，版本与反向边不变 | 通过 |
| M2 | 冷却按主体和原因分别去重，同刻及截止前无重复，恰到截止时再次通知 | 通过 |
| M3 | 先证实唤醒路径可用，再验证 stopAll 阻断已排队的提及和任务就绪通知 | 通过 |

只有 `assign` 以 `operationId` 为持久幂等键。`claim` 接受工具层 `ToolCallId`，依赖预期版本做并发控制。`approveMerge` 使用 Gateway `rpcId`、单次审阅和租约围栏。C1、C2 在真实传输入口分别复用和更换 ID，验证最终副作用只有一次。二者未新增幂等字段，也没有承诺重放相同的响应。C1–C4 在 `5486c7609524` 上另外连续复跑三轮，各 7/7。

## 历史失败归因

### claims-audit

执行 `node --import tsx/esm --test tests/unit/claims-audit.test.ts`，修改前和首轮修复后均为 0/3，退出 1。三项依次检查状态及证据路径、未验证与部分验证清单、限制措辞。三者均在 `tests/unit/claims-audit.test.ts:13–14` 的共享读取函数失败，错误为 `the audit must embed one JSON block`。

`git ls-files --eol` 显示 `docs/specs/greenfield-collaborative-os/claims-audit.md` 为 `i/lf w/crlf`，工作副本有 261 个 CRLF。本机 `core.autocrlf=true`。正则在 JSON 开围栏后只接受紧跟的 LF，遇到 CR 时匹配结果为 null，尚未解析 JSON。

只在诊断进程中对该 Markdown 的读取结果做 `replaceAll('\r\n', '\n')`，保持三项断言原样执行，结果为 2/3。首项继续在第 31 行报告 C-07 缺少 `.artifacts/bench/cce-view-n16384-20261206.json`。逐一检查全部 23 条声明的引用，C-07 至 C-11 各缺一份 bench 文件，C-14 缺一份 experiments 文件，C-22 和 C-23 各缺两份，合计 8 条声明、10 个路径。`git check-ignore -v` 均指向 `.gitignore:13` 的 `/.artifacts/`。换行修复本身不能补齐证据。后续应由维护方分别处理跨平台解析和原始证据供应。本轮未生成替代证据或改动审计文件。

### T5 RPC 撤权

原用例 `tests/integration/mesh/observer-ui.test.ts:14` 包含可见行撤权、旧响应迟到、重连及会话授权撤回。Windows、Node 24.19.0 下原样执行的结果如下。

| 运行方式 | 观察 |
| --- | --- |
| `node --import tsx/esm --test tests/integration/mesh/observer-ui.test.ts` | 前后单跑各 1/1。4 路各 10 次独立进程共 40/40 通过 |
| `node --import tsx/esm --test "tests/integration/mesh/observer*.test.ts"` | 一轮 45/46，失败项为该 UI 用例。后续 46/46 |
| 同一 observer 分组，6 路各 5 次 | 30 组中 23 组成功，7 组失败。采集的前三个失败均为该用例清理时的 `ENOTEMPTY` |
| 仅运行该 UI 用例，在进程内记录定时器和文件操作时序 | 6 路各 4 次出现 4/24 次 `ENOTEMPTY`。附加调用栈采样后，6 路各 5 次为 0/30，8 路各 3 次为 1/24 |

本地捕获的失败发生于清理钩子。`tests/integration/mesh/observer-host.ts:49,52` 先注册递归删除临时目录，再注册 `ctx.fiber.dispose()`。实测 Node 同级 `t.after` 按注册顺序执行。`@deepseek-ai/dsh-session-persistence-jsonl` 的 `enqueueLive` 有 200 ms 批量写入定时器，删除时写入器仍可能工作。一次失败从事件入队计时，205 ms 启动 drain，274 ms 开始 rm，279 ms 以 wx 创建文件，291 ms 删除 `sessions/…/selected` 报 `ENOTEMPTY`，Windows errno 为 -4051。另一次捕获到 `materializeWin` 调用 `writeSyncedTempFile`。这说明清理与后台持久化重叠，单跑通过仍可能留有竞态。

这些失败没有出现撤权内容断言错误。历史汇总缺少原始堆栈，无法逐次认定为同一原因。建议由夹具维护方将释放宿主与清理目录合并到有序的异步钩子，先等待写入器退出，再删除临时目录并复跑同等并发。此次仅归因，未改观察器、客户端或既有测试。

## 验证命令与边界

预装依赖已包含 `node_modules/.bin/tsc`。默认 Node 24.19.0 低于包声明的版本范围。另在工作树内临时解包 `node-win-x64@24.22.3`，仅为验证进程调整 PATH。两种 Node 均使用 npm 11.17.0 和 Git 2.45.1.windows.1。初始 `eef8ebbc4af2` 在默认 Node 下类型检查及指定回归合跑 123/123。下表为 `7745bab5a82f` 两种 Node 各自的相同结果，各组退出 0，无跳过或取消。测试参数列均接在 `node --import tsx/esm --test` 后。

| 命令或测试参数 | 每个环境的结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm run build` | 通过 |
| `tests/integration/mesh/sota-mesh-v2-boundary-qa.test.ts` | 36/36 |
| `"tests/unit/mesh/kernel/**/*.test.ts" "tests/integration/mesh/kernel/**/*.test.ts"` | 32/32 |
| `tests/unit/mesh/preset-v2.test.ts tests/integration/mesh/sota-mesh-v2-e2e.test.ts` | 21/21 |
| `tests/integration/fixed-context.test.ts` | 2/2 |
| `tests/integration/information-boundary.test.ts` | 27/27 |
| `"tests/unit/mesh/custody*.test.ts"` | 23/23 |
| `tests/integration/mesh/custody-plugin.test.ts tests/integration/custody-conformance.test.ts` | 18/18 |
| `conformance/mesh/v2.mjs`，由上述 E2E 调用 `checkMeshV2` | 9/9，已包含在 E2E 中 |

默认 Node 下还独立验证了包导出 `dsh-atn/conformance/mesh/v2`。用进程内加载钩子在原断言执行后复制真实观察值，再交给 `runMeshV2Conformance`。routing、dag、leases、board、switch、barrier、wal、lockout、capabilities 全部通过，18 项 E2E 加一次 runner 复核合计 19/19。没有改动一致性套件文件。

本次只验证指定切片和上述诊断，未运行全仓 `npm test`、真实提供商或生产宿主验收。未改变工具定义、冻结控制协议及 Tier B 原子性边界。并发结论限于本地单宿主和单写入者 WAL。
