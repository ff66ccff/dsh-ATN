Status: draft (2026-12-26)

# DSH 0.3.0-rc.5、Better Sidebar 0.36.0 与 ATN c354f18

**两包能正常安装，Sidebar 服务端行 ACTIVE。当前 ATN 不能签署联合兼容。** 普通三包解析失败。即使临时放行并启动 ATN，子会话仍会漏记委派策略，选定的执行宿主也没有得到保留。保留现有 engine 和 peer，不开启生产 Mesh。

## 固定对象

Windows x64，Node `v24.22.3`，npm `11.17.0`，TypeScript `5.9.3`。旧日志的 Node 24.19.0 低于 CLI 的 `^24.22.3 || >=26.13.1`。本轮没有放宽 Node 要求。未读日用 Profile 或凭据，未调用真实模型。旧现场有 `runtime/node_modules`，`trio` 为空，三包均在本 worktree 重建。

- 官方仓库 `git ls-remote --tags https://github.com/deepseek-ai/deepseek-harness.git refs/tags/dsh-v0.3.0-rc.5` 的旧现场记录为 `42235f1263a2e7bd2e07617d27f498dcbb77a261`。本轮 `npm view <包@版本> version gitHead dist.integrity --prefer-offline` 对 CLI、Sidebar 分别返回 `0.3.0-rc.5` 和 `0.36.0`，均未返回 gitHead。按 npm 完整性值固定发布物，不凭 tag 推断字节相同。
- `git get-tar-commit-id` 对旧 source.tar 返回 `c354f187453e1e5792b16aafa186b7fe2608a01d`。用 `git archive c354f18` 在隔离目录重建源码，复用该版 0.4 开发依赖，`npm run build` 退出 0，`npm pack --ignore-scripts --offline --silent` 返回 `dsh-atn-1.0.0-alpha.1.tgz`。新旧包的 `Get-FileHash` SHA-256 都是 `10382C5035FBDD6CC47AE99E4281863DA3D74EE836A308770F14C4B949EF271B`。
- [红灯摘录和三包 SHA-512](../../../experiments/dsh03-matrix/red.json) 提交 `7b37730c3ae702b826e0212bbb0e5e3f30a68e94`。[复测入口](../../../experiments/dsh03-matrix/matrix.test.mjs) 和 [子进程探针](../../../experiments/dsh03-matrix/probe.mjs) 提交 `6b759dd9fc7ee79ce78ec0f2d2320b2c0d4243a3`。

## 安装与启动分开审计

每行使用独立空 npm 项目。所有安装均加 `--ignore-scripts --no-audit --no-fund`。使用隔离缓存，除 legacy 补取一个包外均加 `--offline`。表中 problems 来自 `npm ls --all --json --offline` 的顶层数组。仅 pair 的 ls 退出 0。

| 目录与解析方式 | npm 输出 | problems | 不授予版本豁免的 CLI 结果 |
| --- | --- | ---: | --- |
| pair，普通两包 | `added 667 packages` | 0 | Sidebar ACTIVE，skipped 为空 |
| trio，普通三包，`--package-lock-only` | `ERESOLVE`，退出 1 | — | 未安装 |
| legacy，三包 `--legacy-peer-deps` | `added 648 packages` | 126 | app-boot 缺 `@deepseek-ai/cordis-plugin-group`，ATN 根入口缺 `@deepseek-ai/dsh-scope` |
| complete，legacy 显式补 pair 有而 legacy 没有的 22 个包 | `added 670 packages` | 21 | Sidebar ACTIVE，跳过 ATN |
| force，三包 `--force` | `added 728 packages`，`ERESOLVE overriding peer dependency` | 11 | CLI 实际仍跳过 ATN |

普通解析输出为 `Found: @deepseek-ai/cordis@4.2.2-alpha.4` 和 `Conflicting peer dependency: @deepseek-ai/cordis@4.2.1`。ATN 精确要求前者，Sidebar 要求 `^4.2.0`，其 DSH peers 为 `^0.3.0-rc.1`。ATN 的可选 Sidebar peer 无法消除此冲突。旧普通安装日志也为 ERESOLVE。legacy 首次纯离线报 `ENOTCACHED @opentelemetry/api@1.10.0`，改用 `--prefer-offline` 后该 tgz 返回 HTTP 200。缓存问题与缺 peer 是两件事。

`node --test experiments/dsh03-matrix/matrix.test.mjs` 实测如下。临时 HOME、USERPROFILE、DSH_HOME 及白名单环境，每次新建 Profile，将 npm 插件原样放入 Profile 的 node_modules。真实 `initProfile → loadProfile → runProfile → shutdown`，空启动快照，环回地址和临时端口，关闭 Web runtime、远程连接、modules、HMR、遥测等。成功启动的各行均有 webServer 和 sessions。仅验证服务端，没有打开浏览器。

| Profile | startedBundles（前两项均为 `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`） | skippedBundles | 行和服务 |
| --- | --- | --- | --- |
| pair | 再加 `dsh-better-sidebar` | `[]` | `better-sidebar=2`，`atn=false` |
| complete、force | 再加 `dsh-better-sidebar` | `["dsh-atn"]` | `better-sidebar=2`，`atn=false` |
| complete-grant、force-grant，独立临时 Profile，仅精确豁免 ATN 1.0.0-alpha.1 对 rc.5 | 再加 `dsh-better-sidebar`、`dsh-atn` | `[]` | `better-sidebar=2, atn=2, preset-atn=2, preset-cce=2, preset-vaf=2`，`atn=true` |

- 首次仅在安装根提供 Sidebar，尽管 startedBundles 有它，实际警告 `failed to import: ModuleNotFoundError: Cannot find package 'dsh-better-sidebar'`。补入 Profile 后才有 fiber.state 2。探针同时核对行、服务和列表。
- force 根目录有 41 个 0.4.0-alpha.2 的 DSH 包，根 app-boot 为 0.4，CLI 下的 app-boot 却为 rc.5。根模块误报 ATN accepted。探针以 CLI 的 INSTALL_ANCHOR 解析，核对 runtime rc.5、Cordis 4.2.1。两组默认三包均返回 `requirements={"engines.dsh":">=0.4.0-alpha.2"}, exempted=false`。见 rc.5 `dsh-app-boot/lib/index.js:1458,3043`。
- complete 无 0.4 DSH 包，宿主 Schemastery 3.20.1，ATN 嵌套 3.20.2-alpha.4。complete、force 均成功导入所有 10 个带 import 条件的入口，含根、CCE、VAF、tools 及 conformance。force 的直接导入会命中混合树，判断 rc.5 接口以 complete 为准。未测浏览器 default 入口。
- `npm install --offline @deepseek-ai/dsh-session-search@0.3.0-rc.5` 退出 1，`ETARGET No matching version found`。`npm view` 同版本返回 `E404 No match found for version 0.3.0-rc.5`。rc.5 树有 `dsh-experimental-session-search`，未假设可替代。根锁中 0.4 的 `dsh-api-session-controller` 依赖正式 search。ATN 未直接导入它，缺包阻塞按版本平移清单，不能解释委派失败。另一个未随 CLI 安装的 `dsh-client-store` 用 `npm view` 确认可取 rc.5。

## 行为红灯

用同一份 c354f18 的 src、tsconfig、package.json 和原样 `tests/integration/agent.test.ts`、`tests/fixtures/{kernel,network}.ts`。rc.5 副本的 node_modules 指向已验证的 runtime 中的 @deepseek-ai、zod、react、react-dom 和 Sidebar，另接 0.4 开发树的 @types、csstype 和 tsx。runtime 与本次 pair 两份安装锁各 667 项，逐项 integrity 差异 `[]`。对照副本直接接原开发树。两边用同一 tsc，测试仅使用仓库 ScriptedModel。

| 命令 | rc.5 | 0.4.0-alpha.2 |
| --- | --- | --- |
| `tsc -p tsconfig.build.json --noEmit` | 退出 2，runtime.ts:1172 TS2339、1175 TS2554 | 退出 0 |
| `tsc -p tsconfig.client.json --noEmit` | 退出 0 | 退出 0 |
| `node --import tsx/esm --test --test-name-pattern="delegation preserves" tests/integration/agent.test.ts` | 0/2，退出 1 | 2/2，退出 0 |

[当前调用](../../../src/runtime.ts#L1089)先捕获策略，再在 [子会话 setup](../../../src/runtime.ts#L1172) 读取 execHosts 并传入三个参数。rc.5 的 `dsh-subagent/src/child-agent.ts:244,262` 未捕获 execHosts，写入函数签名只有 `(childSession, overrides)`。实测相同内存会话和策略，当前三参调用记录 `[]`，按 rc.5 两参调用记录 `["sandbox/mode","approval/policy","permission/preset"]`。rc.5 的 WorkingDirectoryService 也没有 setHost。原测试挂载工作目录时 [第 150 行](../../../tests/integration/agent.test.ts#L150) 为 `actual: undefined`，期望 remote-test 允许列表。未挂载时 [第 142 行](../../../tests/integration/agent.test.ts#L142) 为 `Missing expected rejection.`。只改参数个数仍不能恢复执行宿主约束。

## 复跑

无外部依赖时直接执行上述 node --test 命令。对 `git archive 6b759dd` 的空依赖副本实测 `pass 2, fail 0, skipped 6`，原因 `BLOCKED: set DSH03_MATRIX_DIR`。指定不存在的目录并筛选 pair 得到 `BLOCKED: missing npm installation for pair`，退出 1。真实安装目录下 `pass 8, fail 0, skipped 0` 表示复现了上述阴性结果。

以下 PowerShell 在仓库根执行。准备 Node 24.22.3、npm 11.17.0 和上述精确 tgz，放在新建的 `.scratch/dsh03` 内。仅在各空子目录安装。首次无缓存可联网安装，探针本身不运行 npm。传递依赖可能随仓库变化，核对表中数量和版本。

```powershell
$base = (Resolve-Path .scratch/dsh03).Path
$pair = @('@deepseek-ai/dsh@0.3.0-rc.5','dsh-better-sidebar@0.36.0')
$trio = $pair + (Join-Path $base 'dsh-atn-1.0.0-alpha.1.tgz')
function Install-MatrixCase($name, $packages) {
  $dir = New-Item -ItemType Directory -Path (Join-Path $base $name) -ErrorAction Stop
  Push-Location $dir.FullName
  try {
    @{name=$name;version='1.0.0';private=$true} | ConvertTo-Json | Set-Content package.json -Encoding utf8
    npm install --ignore-scripts --no-audit --no-fund @packages
    Write-Output "$name exit=$LASTEXITCODE"
  } finally { Pop-Location }
}
Install-MatrixCase pair $pair
Install-MatrixCase trio ($trio + '--package-lock-only')
Install-MatrixCase legacy ($trio + '--legacy-peer-deps')
$extra = node -e 'const [p,l]=["pair","legacy"].map(d=>require(process.argv[1]+"/"+d+"/node_modules/.package-lock.json").packages);for(const [k,v] of Object.entries(p))if(!l[k])console.log(k.slice(13)+"@"+v.version)' $base
if ($extra.Count -ne 22) { throw 'Dependency tree differs from the captured matrix' }
Install-MatrixCase complete ($trio + '--legacy-peer-deps' + $extra)
Install-MatrixCase force ($trio + '--force')
$env:DSH03_MATRIX_DIR = $base
node --test experiments/dsh03-matrix/matrix.test.mjs
```

## 迁移决策

第一步是在独立 rc.5 发布线上为 [agent.test.ts](../../../tests/integration/agent.test.ts) 增加子会话三条策略事件的断言，保留现有两条执行宿主测试。先确定宿主可提供的等价授权与选址接口。若无法保留远端目标，应在创建子会话前拒绝此类委派并明确缩减支持范围。不要按函数 length 猜宿主能力。

只有解决上述差异后才考虑改该线的 `src/runtime.ts` 和独立 `package.json`、`package-lock.json`。候选清单精确锁定 engines.dsh 和实际 DSH peers/dev 为 `0.3.0-rc.5`、Cordis `4.2.1`、插件组依赖按 rc.5 宿主、Schemastery `3.20.1`、Sidebar 保持可选 `0.36.0`。重新核对并移除无直接引用的正式 search peer/dev，重算 controller 依赖和 overrides，重新生成锁。上述候选未验证，需普通安装、无豁免启动、委派及 custody 回归通过后再评估发布。本分支未改根清单、锁、生产代码或历史报告，未执行全仓测试、桌面登录或 T6。
