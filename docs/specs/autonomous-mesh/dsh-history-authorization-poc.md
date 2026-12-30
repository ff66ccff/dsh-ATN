Status: draft (2026-12-26)

# DSH 会话历史读取授权原型

**插件可以过滤自己返回的视图。宿主仍须在最后交付和恢复时确认授权。** [补丁](../../../upstream-patches/dsh-history-authorization.patch)覆盖 Session Controller、Typert Gateway 和 WebSocket 流队列的部分读取路径。授权策略、查看者和记录均来自离线合成夹具。插件证据分支没有启用保护或改动插件运行时，生产 Mesh 保持关闭。

## 谁能看到什么

| 环节 | 原型的行为 | 仍由宿主保证 |
|---|---|---|
| 插件中间层 | [T5 夹具](t5-report.md)在返回快照前复核绑定，过滤联系双方和材料版本。中间件也能停止向下游转交它收到的请求 | 在原生接口、模型上下文和其他观察者拿到内容前独立裁决。已经交给中间件的数据无法收回 |
| 默认路径 | `protectedHistory` 默认关闭，沿用普通权限和数字游标。非 owner 的相关远程读取在交付时按原调用者、动作、已校验参数及**全部已解析资源**复判 | 正确声明每个资源，及时更新权限。保留 Session 角色但失去另一资源角色时，已排队的事件也应拒绝 |
| 受保护路径 | 仅允许有调用上下文、持有目标 Session 完整授权的 owner 读取。覆盖 `events`、被动 `follow`、`projections`、`observeEvent` 和 `observeProjections`。不提供部分字段视图，关闭聚合 `control`、激活式 follow 和迁移缓存提示 | `sessionHistoryAccess.authorize(peer, sessionId)` 为每个连接、目标和授权代次提供独立、稳定的信号。登录、工作区、根、run、Session 身份、权限或策略生命周期变化前须先撤销旧信号。owner 身份本身无法证明本机来源 |
| 发布与排队 | 读取完成后复核。Gateway 在进程内返回、RPC 编码前及产出流项前复核。测试中的 WebSocket 多路复用器在流项排到队首、交给写入器之前再次检查 | 其他传输层须保留并调用 `checkDelivery`。已排队的序列化内容可能驻留内存至出队。已交给写入器、客户端或其他消费者的内容无法撤回 |

受保护分页以当前授权的最新快照为准。重读或向前翻页要回传 `historyToken`，并将 `cursor` 作为 `throughSeq`。每份授权只在内存保留一个快照位置。切换位置或授权代次后，旧令牌失效。被动 `follow` 打开时不接受分页字段。保护检查失败返回固定的 `session/history-unavailable`。Gateway 初次准入仍有自己的拒绝码。

[宿主要求](dsh-host-requirements.md)中的 H09 仅获部分验证。恢复、重连和重新授权时，宿主仍须重建可信身份与会话绑定，重新判断历史、投影和派生缓存的可见范围，再决定是否交付或用于后续请求。旧游标和缓存不能单独证明当前授权。未验收 H08 连接来源、H05 模型上下文再授权、跨进程持久恢复、全出口原子发布或客户端清除已展示内容。验证使用进程内调用和内存写入器，未使用真实账号、凭据、网络连接、模型或 Profile。未跑完整仓库套件。既有 T1、T2、T4 和 T5 记录保持原结论。

## 上游红绿记录

上游分支 `codex/history-authorization-poc` 仅本地提交。下表保留前序提交记录，数字属于各自的测试集合。

| 红灯 | 当时的结果 | 后续提交 |
|---|---|---|
| `4fb419bee9` | 3 个文件中 21 失败、33 通过 | `7b6ce9dac9` 将读取绑定到当前授权，54 项通过 |
| `64308de20d` | 控制器返回后、流打开及排队写入的定向检查有 4 失败、17 通过 | `13253e5e95` 将复核延伸到 Gateway 和流队列 |
| `b78413523d` | 仅撤掉合成组角色时，1 项多资源用例失败 | `565fdcf75f` 复用原始准入决定所需的全部资源。提交记录为定向 59 通过、回归 689 通过和 1 跳过、类型检查 5 项通过 |

收尾时，`565fdcf75f` 构建 10 项通过，变更文件 Oxlint 报 8 项错误。`219fd9857c` 在原有 5 个文件内清理类型、回调和拒绝处理，保留授权回调前后的连接检查、原拒绝原因及测试期望。没有修改旧提交或新增 lint 豁免。提交钩子通过，暂存模式另报 Gateway 基线已有的 3 条未使用豁免警告。

## 收尾复验

Windows，Node 24.19.0，pnpm 11.28.5，Vitest 4.1.11，TypeScript 6.0.3。以下结果对应最终上游树。

| 检查 | 结果 |
|---|---|
| 定向 3 文件 | 历史授权 21、远程权限 15、投影发现 23，共 59/59 通过 |
| 其余 39 文件 | 630 通过、1 跳过。Windows 按既有条件跳过 `media-references.host.spec.ts` 的 FIFO 用例 |
| 合计 42 文件 | **689 通过、0 失败、1 跳过**。已包含上面 59 项 |
| 变更文件 Oxlint | 12 个 TypeScript 文件，退出 0 |
| `pnpm run typecheck` | 5/5 通过 |
| `pnpm run build` | 10/10 通过。缺少 .NET SDK，脚本在安排检查前跳过可选 Computer Use 动画器。Node 低于声明的 `^24.22.3 || >=26.13.1`，未验证受支持 Node 环境 |

上游安装依赖后可在 PowerShell 中按相同分组复核。以下命令从已暂存或提交补丁的上游树运行。

```powershell
$base = 'e018ed8b99eca2bef24dcd5299146e4e9ab002c4'
$focus = @('history-authorization', 'remote-access', 'projection-discovery') |
  ForEach-Object { "packages/api/session-controller/tests/$_.host.spec.ts" }
$suite = git ls-files -- 'packages/api/session-controller/tests/*.host.spec.ts' 'packages/api/gateway/tests/gateway-access.host.spec.ts' 'packages/api/gateway/tests/stream-protocol.host.spec.ts' 'packages/api/remote-access/tests/remote-access.host.spec.ts' 'packages/typert/protocol/tests/*.spec.ts' |
  Where-Object { $_ -notin $focus }
pnpm exec vitest run @focus --reporter=default
pnpm exec vitest run @suite --maxWorkers=4 --reporter=default
$changed = git diff --name-only $base -- '*.ts'
pnpm exec tsx scripts/run-oxlint.ts --format unix @changed
pnpm run typecheck
pnpm run build
```

插件证据分支以 `7b701a6` 为基线。npm 11.17.0 下首次类型检查因缺少 `dsh-session-data` 和 `dsh-workspace` 失败。隔离目录执行 `npm ci --offline --ignore-scripts` 遇到 `dsh-opencode-go@0.5.4` 与 `@deepseek-ai/schemastery@3.20.0-alpha.3` 的 peer 冲突。改用本机缓存中的锁定归档，按锁文件 SHA-512 校验并补齐上述两个包和 `dsh-error`，均为 `@deepseek-ai` 的 `0.2.3-alpha.4`。随后 `npm run typecheck` 和 `npm run build` 均退出 0。未改清单或锁文件，干净安装仍未通过。

## 补丁还原

| 项目 | 值 |
|---|---|
| 上游基线 | `e018ed8b99eca2bef24dcd5299146e4e9ab002c4` |
| 上游本地提交 | `219fd9857cf4d4470dd75ca21c1d4fa19a911b60` |
| 上游树与实际还原树 | `b3ce09cbef2889d57fbe1735ae9bbe980f286186` |
| 补丁 SHA-256 | `ab1dac0458e35c29be61c640fffc29e7754bdc049e4ec179ea602514723adea9` |
| 补丁规模 | 66,773 字节，16 个文件，新增 713 行，删除 32 行 |

补丁由基线至本地提交的 `git diff --binary --full-index` 生成。37 行仅含一个空格的空白上下文行规范化为空行。仅为本补丁固定 LF，避免 Windows 自动换行改变校验值。临时索引中的应用检查、实际应用、`git diff --cached --check` 和与本地提交的逐文件比较均通过。还原校验只需要基线对象和补丁。

在上游树运行下列命令，将 `$patch` 指向下载或检出的补丁。命令使用独立索引，不更新工作区。

```powershell
$patch = (Resolve-Path -LiteralPath '../dsh-ATN-history-doc/upstream-patches/dsh-history-authorization.patch').Path
$base = 'e018ed8b99eca2bef24dcd5299146e4e9ab002c4'
if ((Get-FileHash -LiteralPath $patch -Algorithm SHA256).Hash -ne 'ab1dac0458e35c29be61c640fffc29e7754bdc049e4ec179ea602514723adea9') { throw 'patch hash mismatch' }
$oldIndex = $env:GIT_INDEX_FILE
$index = Join-Path $PWD ('.history-' + [guid]::NewGuid().ToString('N') + '.index')
try {
  $env:GIT_INDEX_FILE = $index
  git read-tree $base
  if ($LASTEXITCODE) { throw 'read-tree' }
  git apply --cached --check --whitespace=error $patch
  if ($LASTEXITCODE) { throw 'apply --check' }
  git apply --cached --whitespace=error $patch
  if ($LASTEXITCODE) { throw 'apply' }
  git diff --cached --check $base
  if ($LASTEXITCODE) { throw 'diff --check' }
  if ((git write-tree) -ne 'b3ce09cbef2889d57fbe1735ae9bbe980f286186') { throw 'tree mismatch' }
} finally {
  $env:GIT_INDEX_FILE = $oldIndex
  Remove-Item -LiteralPath $index -ErrorAction SilentlyContinue
}
```
