Status: draft (2026-12-26)

# rc.5 本地委派回移实验

[原始审计](dsh03-sidebar-matrix.md)的补充。起点为 `origin/feat/autonomous-mesh@f795bacd75388f0b2db68a866940abe712fdd086`，实验分支为 `feat/mesh-astra-dsh03-backport`，代码与探针截至 `8c4fd6878bd82ddaa47e5c62e43c1c5de1f919be`。本次只向该分支交付，未合入主干，未发布 npm 包。

**私有候选支持 rc.5 本机委派。** DSH 0.3.0-rc.5、Sidebar 0.36.0 和候选 tarball 普通安装通过，无版本豁免启动。rc.5 无法保留非本机执行宿主，主动拒绝该类委派。生产 Mesh、远端委派和完整 0.4 等价性仍未验收。

## 红灯与实现

| 提交 | 证据 |
| --- | --- |
| `b13857c` | [委派测试](../../../experiments/dsh03-backport/delegation.test.mjs)在 rc.5 初跑 0/4。三条策略实际为 `[]`，三种远端输入均报 `Missing expected rejection`。0.4 的策略对照 1/1。候选清单生成器尚不存在，清单测试报 `ERR_MODULE_NOT_FOUND`。 |
| `0301016` → `85d6f22` | 新安装下客户端出现 TS7006、TS18046 共六处。清单测试期望 rc.5 的 client-store，实际为 undefined。补入精确开发依赖后生产类型检查通过，rc.5 初始委派测试转为 4/4。 |
| `647527b` → `4fa2ea5` | 加测同时含未持有凭证和远端选择的 spawn，初跑 5/6，错误地先返回 `exec-host-unavailable`。改为先走 custody 再拒绝宿主，最终 6/6。测量前等待入口任务结束，消除入口自身从 1 步到 2 步的并发写入，保留完整记录比较。 |
| `9a49a9b`、`8c4fd68` | [Profile 探针](../../../experiments/dsh03-backport/profile.test.mjs)对旧 complete 三包仍检出 `engines.dsh >=0.4.0-alpha.2, exempted=false`。新增精确导入路径检查和独立的 rc.5 事件补丁。 |

[同源适配](../../../src/runtime.ts#L73)将实际捕获值与同一 SDK 的写入函数配对。0.4.0-alpha.2 的返回对象始终有自有字段 execHosts，未挂载策略时其值为 undefined。rc.5 不返回该字段。前者沿用三参数写入与 workingDirectory.setHost，后者使用两参数写入。没有按函数长度、版本字符串或 any 转型分派。只验证这两个固定 SDK。

rc.5 用 workingDirectory.host 读取选择。投影未挂载时，以会话最后一条 workspace-root/change 为准，回到本机后可以继续委派。额外挂载 execHostPolicy 的 rc.5 组合也拒绝，因为其允许列表无法由 rc.5 原生 API 继承，即使当前策略仅允许本机也不声明支持。先同步捕获，再在 [spawn 原子检查](../../../src/runtime.ts#L1142) 内通过出站审查后拒绝，不分配节点、不调用 agents.create。测试检查 session/created 为空，网络记录及步数未变。正常子会话恰好收到 sandbox/mode、approval/policy 和 permission/preset 各一条，检查了值和来源。

## 候选清单和三包

[生成器](../../../experiments/dsh03-backport/manifest.mjs)在全新的忽略目录生成 `dsh-atn@1.0.0-rc5-backport.0`，`private=true`。保留包名以匹配 cordis.patch.yml，保留 exports 和客户端声明。固定 Node `^24.22.3 || >=26.13.1`、DSH engine 和 DSH peers `0.3.0-rc.5`、Cordis `4.2.1`、Schemastery `3.20.1`、可选 Sidebar `0.36.0`。没有正式 session-search 依赖、发布配置或根 overrides。根 package.json 和锁保持 0.4。

对原审计的环境补充：原 runtime 的 UI 声明在上层目录解析到了 `dsh-client-store@0.2.3-alpha.4`。独立安装的 CLI 不含该包。用 `tsc -p tsconfig.client.json --noEmit --traceResolution` 定位后单独安装 `@deepseek-ai/dsh-client-store@0.3.0-rc.5`，输出 `added 1 package`，六处类型错误归零。候选显式声明该开发依赖。没有改 UI 或放宽类型。

Windows x64，Node 24.22.3、npm 11.17.0、TypeScript 5.9.3。使用独立缓存，固定版本预热后两次安装都带 `--offline --ignore-scripts --no-audit --no-fund`。无 --force 或 --legacy-peer-deps。

| 命令 | 实测 |
| --- | --- |
| 候选目录 `npm install`、`npm ls --all --json --offline` | `added 678 packages`，ls 退出 0 |
| `npm run typecheck:production`、`npm run build` | 两者退出 0，包含服务端与客户端类型，`lib/client.js 577.1kb` |
| `npm pack --ignore-scripts --offline --silent` | `dsh-atn-1.0.0-rc5-backport.0.tgz`，SHA-256 `DC1DAB9CDEABFD56030995C0CBF9396388D0055FE843010AED6C6DB4D942BDA7` |
| 空消费目录普通三包安装、`npm ls --all --json --offline` | `added 668 packages`，ls 退出 0。两树安装锁都没有 0.4.0-alpha.2。安装后的 lib/runtime.js 与候选构建逐字节相同 |
| 0.4 开发树 `npm run typecheck`、`npm run build`、`npm pack --ignore-scripts --offline --silent` | 均退出 0，`dsh-atn-1.0.0-alpha.1.tgz`，SHA-256 `5B422F30D8142151DDAAAB80BCD6B9198FE2E4360CBB92778ABFA16BE90B85A3` |

两侧 Profile 各 1/1。rc.5 用真实三包安装。0.4 用原 0.4.0-alpha.2 CLI 安装、解开的本次根包和独立的原版 Sidebar 目录组装对照，不据此声明 0.4 普通三包解析成功。两个子进程都从 CLI 锚点加载 app-boot，白名单环境、临时 HOME 与 DSH_HOME、空启动快照、仅环回、关闭远程连接、HMR、Web runtime、modules 和遥测，最后 shutdown。未读日用 Profile 或凭据，未调用真实模型。

```text
runtime=0.3.0-rc.5    atn=1.0.0-rc5-backport.0  imports=10/10
runtime=0.4.0-alpha.2 atn=1.0.0-alpha.1          imports=10/10
startedBundles=["@deepseek-ai/dsh-base","@deepseek-ai/dsh-web-app","dsh-better-sidebar","dsh-atn"]
skippedBundles=[]  exemptions={}
states={"better-sidebar":2,"atn":2,"preset-atn":2,"preset-cce":2,"preset-vaf":2}
```

## 两轮核对

按任务约束在当前工作树串行审查，没有派生线程。只改动 src/runtime.ts 的委派逻辑，未改历史报告、旧测试、工具面或模型规则。仓库无 lint 脚本。以下由真实内核和 ScriptedModel 驱动，得分有重叠，不相加。

### Spec & Architecture

| 测试 | rc.5 | 0.4.0-alpha.2 |
| --- | --- | --- |
| 新委派测试，含本地策略和 rc.5 限制 | 6/6，原 complete 与全新开发树均通过 | 1/1 本地策略，另有旧远端用例 2/2 |
| 新委派 + 原 agent、fixed-context、information-boundary | 46/47 | 42/42 |
| custody-conformance | 2/2 | 2/2 |
| Mesh custody 四文件，原测试，基线 → 实验 | 38/39 → 38/39 | 39/39 → 39/39 |

两份源码副本分别接旧 complete 的 rc.5 SDK 和 0.4 开发依赖。0.4 模拟宿主允许列表与选择仍得到保留，缺工作目录仍拒绝。rc.5 的唯一委派红灯为 [agent.test.ts 挂载工作目录分支](../../../tests/integration/agent.test.ts#L148)，旧断言要求成功继承 remote-test，实际 `AtnRefusal: execution host delegation requires working-directory.setHost and host policy inheritance`。没有伪造宿主授权或改写断言。

### State, Security, Reliability & UX

全仓类型和 Mesh 对照另用 f795bac 与实验源码两套副本。rc.5 侧用候选 SDK，另接根测试工具并在该副本内解析 dsh-opencode-go 0.5.4，避免跨目录引用 0.4 Cordis 类型。两侧先按仓库要求执行 `npm ci --prefix tests/integration/mesh --ignore-scripts --offline`，安装 71 包。该独立夹具固定 agent-loop 0.4.0-alpha.1。未装时七项被版本断言挡住，不能算作 rc.5 运行失败，也不能把夹具通过记成原生 rc.5 覆盖。

- rc.5 全仓 `npm run typecheck` 基线 9 条诊断，实验剩 6 条，退出 2，均在 [custody-plugin.test.ts:277、297](../../../tests/integration/mesh/custody-plugin.test.ts#L277) 的 0.4 事件绑定。0.4 基线及实验均退出 0。
- rc.5 原重试监听得到 `actual: []`，期望 `['provider unavailable']`。rc.5 的 `dsh-agent-loop/src/agent.ts:531` 发出 agent/request-error，载荷是 failure。0.4 用 agent/request-finish 的 reason.failure。仅在一次性副本应用[独立测试补丁](../../../experiments/dsh03-backport/rc5-request-error.patch)，保留全部断言，rc.5 全仓类型检查退出 0，custody-plugin 16/16，四文件 39/39。该补丁没有应用到仓库测试或产品。
- 下一步是确定是否接受 rc.5 仅本机支持范围，并为两版宿主分别维护错误事件测试。完整远端支持仍需宿主提供允许列表继承与选址接口。未跑全仓 npm test、浏览器交互、登录、T6 或生产 Mesh。

## 复跑

干净归档无需 node_modules、upstream 或 scratch。运行 `node --test "experiments/dsh03-backport/*.test.mjs"` 得到 1 通过、7 明示 BLOCKED 跳过。原 `node --test experiments/dsh03-matrix/matrix.test.mjs` 为 2 通过、6 跳过。指定无安装的 Profile 路径时退出 1，`BLOCKED: missing installed ATN tarball`。

在 Node 24.22.3 的 PowerShell 中，从仓库根运行下列步骤。首次准备 npm 缓存可能需要访问公共 registry。离线复跑可在 install 后加 --offline。新建消费目录使用不同项目名，避免 ESM 自引用指向仓库根包。

```powershell
$stage = node experiments/dsh03-backport/manifest.mjs
$env:DSH_BACKPORT_TARGET = 'rc5'
Push-Location $stage
try {
  npm install --ignore-scripts --no-audit --no-fund
  npm run typecheck:production
  npm run build
  node --import tsx/esm --test experiments/dsh03-backport/delegation.test.mjs
  $tgz = Join-Path $stage (npm pack --ignore-scripts --silent)
} finally { Pop-Location }
$consumer = New-Item -ItemType Directory -Path "$stage-trio" -ErrorAction Stop
Push-Location $consumer.FullName
try {
  '{"name":"rc5-check","private":true,"version":"1.0.0"}' | Set-Content package.json -Encoding utf8
  npm install --ignore-scripts --no-audit --no-fund '@deepseek-ai/dsh@0.3.0-rc.5' 'dsh-better-sidebar@0.36.0' $tgz
  npm ls --all --json --offline
} finally { Pop-Location }
$env:DSH_BACKPORT_PROFILE_DIR = $consumer.FullName
node --test experiments/dsh03-backport/profile.test.mjs
```

以下在两套完整源码和对应依赖的隔离副本分别运行，DSH_BACKPORT_TARGET 各设为 rc5、alpha。Profile 使用各自独立的消费目录。补丁只用于额外的 rc.5 副本，先留存未打补丁的结果。

```powershell
node --import tsx/esm --test experiments/dsh03-backport/delegation.test.mjs tests/integration/agent.test.ts tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts
node --import tsx/esm --test tests/integration/custody-conformance.test.ts
npm run typecheck
node --import tsx/esm --test tests/unit/mesh/custody-host.test.ts tests/unit/mesh/custody-stream.test.ts tests/unit/mesh/custody.test.ts tests/integration/mesh/custody-plugin.test.ts
```

本轮从仓库根使用 `git apply --no-index --directory=.scratch/backport/patched03 experiments/dsh03-backport/rc5-request-error.patch` 定向到一次性归档，再在该副本复跑后两条命令。
