# dsh-atn 0.8.0 发布验证

2026-12-30 · Track A · Windows x64 · 本地 `main` · 候选提交 `3529d7f`

指定发布检查通过。独立 T1–T4 宿主探针仍有 **10 项失败**，npm 安装报告 **3 项高危漏洞**。Tier B 的 `wholeTurnAtomicRollback` 保持 `false`。本记录覆盖本机验收，未运行 GitHub Actions、全仓 `npm test`、用户 Profile 或付费模型实验。未发布、推送或打标签。

## 合并与红灯

从 `246fcc4` 创建独立工作树。按下表顺序执行非快进合并。四次 `git merge-base --is-ancestor <branch> main` 均退出 0。

| 分支 | 分支头 | 合并提交 |
|---|---|---|
| `feat/sota-mesh-v3-release` | `f1aa092` | `58ffd82` |
| `feat/sota-v3-oneclick-install` | `2d803a5` | `5e0d292` |
| `feat/sota-v3-live-flash-exp` | `c5ef021` | `687854e` |
| `feat/sota-v3-dsh-discussion` | `903cd68` | `c710a32` |

首次合并完整引入 `f1aa092`。第二次合并保留 Track B 分叉点的 README，其他路径与安装分支逐项对齐。最终 `README.md`、`CHANGELOG.md` 及 `docs/specs/autonomous-mesh/` 与 `f1aa092` 无差异。`git merge-tree --write-tree` 对 Track B 的 `20a342b` 试合并退出 0，仅涉及两份根文档。未将该分支合入本次候选。

- `c710a32` 的 `sidebar-037.test.ts:44` 实跑 1/2，实际比预期多 `dsh-atn:mesh-v3`。客户端注册和真实服务均返回第 5 项，修正了测试的精确列表，保留重复注册、注销、重挂载、会话门控及零调用断言。
- 测试提交 `e1535bb` 记录 CI 仍使用 `0.32.0`、包许可证仍为 `Apache-2.0`。兼容测试 4/6。最初附加的离线安装尝试缺缓存，报 `ENOTCACHED`。正常安装后复现安装包的许可证断言失败。缓存补齐后，两个离线脚本均使用 `--offline`。
- 与 `c710a32` 逐字段比较，清单及锁文件仅根版本和许可证变化。保留所有导出、打包清单、引擎和依赖字段。打包自测和两个旧实验入口改用清单版本，RC.5 专用版本保持固定。安装与启动验证原本就按清单校验文件名。历史报告和实验结果保持原样。

## 环境与命令

使用工作树内的 Node `v24.24.0`，npm `11.17.0`，Git `2.45.1.windows.1`。系统 Node `24.19.0` 低于引擎下限。CI 两个任务均固定验证过的 Node 版本，保留 Windows、Ubuntu 及两种 Sidebar 来源的矩阵。已在本机解析 YAML 并核对脚本名。命令中仅列出可复现检查，省略本机临时工具路径。

```powershell
$env:SIDEBAR_PACKAGE_DIR='E:\dsh-ATN\upstream\DSH-better-sidebar'
$env:MESH_V3_BROWSER='C:\Program Files\Google\Chrome\Application\chrome.exe'
npm ci --ignore-scripts --loglevel=error
npm run typecheck
npm run build
npm run verify:sidebar
npm run test:client
node --import tsx/esm --test "tests/unit/mesh/v3/**/*.test.ts" "tests/integration/mesh/v3*.test.ts" "tests/integration/mesh/v3/**/*.test.ts"
node --import tsx/esm --test tests/unit/sidebar-037.test.ts tests/unit/sidebar-contract.test.ts tests/integration/mesh/sota-mesh-v2-fullstack.test.ts tests/integration/mesh/sota-mesh-v2-boundary-qa.test.ts tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts "tests/unit/mesh/custody*.test.ts" tests/integration/mesh/custody-plugin.test.ts tests/integration/custody-conformance.test.ts tests/integration/cce/conformance.test.ts tests/integration/mesh-conformance.test.ts tests/integration/cce/dsh-adapter.test.ts tests/integration/vaf/dsh-adapter.test.ts tests/unit/mesh/live-v3-flash-experiment.test.ts
node --test tests/integration/oneclick-install.test.mjs tests/unit/verify-sota-profile-boot.test.mjs
node scripts/verify-oneclick-install.mjs --offline
node scripts/verify-sota-profile-boot.mjs --offline
node --test tests/unit/latest-upstream-compatibility.test.mjs
npm run test:verify-packaged
node --import tsx/esm --test tests/unit/cordis-lifecycle.test.ts tests/unit/harness-adaptation.test.ts
npm run pack:tarball
```

`npm ci` 退出 0，输出 `added 187 packages, and audited 188 packages in 16s` 和 `3 high severity vulnerabilities`。未调整依赖或运行自动修复。类型检查和生产构建均退出 0。

| 测试 | 通过 / 总数 | 失败 | duration_ms | 退出码 |
|---|---:|---:|---:|---:|
| 客户端 | 234/234 | 0 | 7926.4953 | 0 |
| Clean-Slate v3 | 116/116 | 0 | 54705.6443 | 0 |
| Sidebar、v2、固定上下文、信息边界、custody、conformance、适配器、Flash | 219/219 | 0 | 63204.7156 | 0 |
| 一键安装与 Profile 测试 | 13/13 | 0 | 101333.8382 | 0 |
| 清单、锁文件和 CI | 6/6 | 0 | 115.0756 | 0 |
| 打包脚本自测 | 7/7 | 0 | 77.7285 | 0 |
| Cordis 生命周期及宿主适配 | 4/4 | 0 | 388.957 | 0 |

各组 `cancelled`、`skipped`、`todo` 均为 0。最终安装测试使用已预热的 npm 离线缓存。

### Better Sidebar 0.37.0

上游 HEAD 为 `ede7f7dc2fe9ea822af932f53b7f925e0de3c03d`。另用 CI 的隔离前缀方式安装 `dsh-better-sidebar@0.37.0`，将 `SIDEBAR_PACKAGE_DIR` 切换到该包后复跑。两路均退出 0，声明来源分别为 `compiled-upstream-source`、`published`，声明 SHA-256 同为 `294b28ac49d3d2ba2c33be8bb4d460e350bb96f775a91a3e006724cca6e13d9d`。

两路注册顺序均为 `atn-network`、`cce-mesh`、`vaf-control-plane`、`dsh-atn:mesh`、`dsh-atn:mesh-v3`。注册、拒绝重复、释放、重挂载、预设门控、混合会话和通知均为 `true`。`rpcCalls=0`、`modelCalls=0`。单次会话的可见项取决于预设，注册检查没有渲染宿主 UI。

## 离线安装和启动

### 原生 Web 插件管理器

`node scripts/verify-oneclick-install.mjs --offline` 退出 0。真实插件管理器与 pnpm `11.28.5` 在隔离 Profile 中完成 6/6 次安装和冷重启。A 通过包名安装，无 Sidebar。B 先启用 Sidebar `0.37.0`，再通过包名安装。file 通过本地绝对路径安装同一 tarball，无 Sidebar。按包名安装使用回环测试 registry，未验证公网发布或浏览器点击。

| DSH | A 重启 active / fibers | B 重启 active / fibers | file 重启 active / fibers |
|---|---:|---:|---:|
| `0.4.1-alpha.1` | 217 / 6 | 218 / 7 | 217 / 6 |
| `0.4.0-rc.2` | 217 / 6 | 218 / 7 | 217 / 6 |

六次均返回 `{"package":"dsh-atn","version":"0.8.0","activation":"restart-required"}`，重启预设均为 `["atn","cce","vaf"]`。两组 B 客户端均返回上述五个标签。

### 三模式 Profile

`node scripts/verify-sota-profile-boot.mjs --offline` 退出 0。DSH `0.4.1-alpha.1` 三种模式均满足 `broken=[]`、`inactiveEntries=[]`、`networkAttempts=0`、`modelCalls=0`。客户端验证 `disposed=true`、`rpcCalls=0`。打包复验通过 CCE 13/13 项，VAF 导出 44 个成员及 4 个工具成员。

| 模式 | 注册预设 | 投影 | 端点数 | SQLite WAL |
|---|---|---|---:|---|
| default | atn, cce, vaf | 无 | 0 | false |
| v2 | atn, cce, vaf, mesh-v2, atn-mesh | `dsh-atn:mesh-v2` | 4 | false |
| v3 | atn, cce, vaf, mesh-v3 | `dsh-atn:mesh-v3` | 3 | true |

**npm 解析限制**。alpha 的 Cordis `4.3.1-alpha.1` 与 Sidebar 的 `@deepseek-ai/cordis@^4.3.0` 发生 peer 冲突。该脚本报告 `default=ERESOLVE`、`legacyPeerDeps=true`、`overrides=false`、`pinnedCliPeers=19`。普通 npm 安装 RC.2 与 Sidebar 的独立测试通过，未使用上述回退。

## Lean 4 与打包

Lean `4.36.0`。在 `formal/` 下执行下列命令，三条退出码均为 0。首次合并后启动 Lean 验证，后续合并及发布改动均未改变 `formal/`。

```powershell
lake build
lake env leanchecker --fresh --verbose Mesh
lake env lean -DautoImplicit=false -DwarningAsError=true Audit.lean
```

```text
Build completed successfully (24 jobs).
replaying Mesh with --fresh
214 explicit theorems (12 private), 787 including generated theorems.
Audited 1758 declarations in [Mesh.HostBoundary,
 Mesh.HeterogeneousTokenOpt,
 Mesh.Boundary,
 Mesh.Admission,
 Mesh.Resources,
 Mesh.Comparison,
 Mesh.NetworkTokenTopology,
 Mesh.Collaboration,
 Mesh.Information,
 Mesh.Routing]. Axiom dependencies [propext, Quot.sound, Classical.choice].
```

`npm run pack:tarball` 退出 0。`.artifacts/dsh-atn-0.8.0.tgz` 共 438 个文件，871,902 字节，npm 报告解包大小 4.3 MB。校验了包内文件范围、版本、许可证标识、导出、引擎和依赖。原始 LICENSE、NOTICE 与工作树、Git 暂存对象和 tarball 内文件逐字节相同。两文件指定 LF，防止 Windows 自动转换行尾。

| 校验对象 | 校验值 |
|---|---|
| tarball SHA-256，含 Profile 独立重建 | `e4316e900a8d6de33a40d835ed76023d3a52210678b1358c942f75112229dfb5` |
| npm shasum | `5631a4584b10ba523c35b6473545b1cd281cfbdd` |
| 原生安装 PACK 与本地 tarball 的 SRI | `sha512-4pTGFGZHS833vUB3rO+ysAF30aE8QiVGDSDRJX5Zj7Dc4Wjl+pyY8AnHTZHkVTx2ySy9DDr00uLEecIBRCPjHg==` |
| LICENSE SHA-256 | `81db0b81328411b2908fd55ff6ff17ebda7eaf9a910f475a0213cbc69642809b` |
| NOTICE SHA-256 | `7738459dd89822e0171c33e02bf26dcdb9e49ab0a9c771b862ece9486b353d28` |

以上哈希仅对应 Track A 候选包。根文档随包分发，合入 Track B 后需重新打包校验。本次验证产物和临时目录均在提交前清理。

## 宿主边界

按以下顺序独立运行原始探针，未调整断言。每组取消、跳过、待办均为 0。

```powershell
node --import tsx/esm --test tests/integration/mesh/host-bridge.test.ts
node --import tsx/esm --test tests/integration/mesh/admission.test.ts
node --import tsx/esm --test tests/integration/mesh/peers.test.ts tests/integration/mesh/recovery.test.ts
node --import tsx/esm --test tests/integration/mesh/limits.test.ts tests/integration/mesh/stop.test.ts
node --import tsx/esm --test tests/integration/mesh/team.test.ts
```

| 探针 | 通过 / 总数 | 失败 | 退出码 | 本次观察 |
|---|---:|---:|---:|---|
| HostBridge | 8/8 | 0 | 0 | 能力声明与局部边界一致 |
| T1 | 1/4 | 3 | 1 | 文本和工具引用组合、仅文本、仅工具引用均未实现整轮拒绝 |
| T2 | 21/24 | 3 | 1 | 未读发送留有副作用，冷恢复撤权和父级结算未阻断收件 |
| T3 | 12/13 | 1 | 1 | 停止后的迟到唤醒仍可触发新工作 |
| T4 | 15/18 | 3 | 1 | 异步查找后追加前未复核模式，关闭后投影缓存和历史重放仍暴露旧任务 |

T1–T4 共 **49/59**。与[既有报告](FINAL-RELEASE-REPORT.md)的 50/59 相比，T2 父级结算用例本次失败。局部钩子无法撤回已经公开的流、工具副作用或持久记录。上述发布检查不能作为启用生产 Mesh 或整轮原子回滚的依据。
