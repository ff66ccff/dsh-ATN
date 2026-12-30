Status: draft (2026-12-30)

# 从 DeepSeek Harness 插件页安装 dsh-atn

**可以直接安装。** DSH `0.4.0-rc.2` 和 `0.4.1-alpha.1` 的原生管理器都成功安装并启用了候选包。用户不用设置 `--legacy-peer-deps`、补 19 个 peer 或改 Profile。安装页有独立的启用步骤，本次关闭 HMR，均提示重启。不要承诺点击一次就能热加载。

## 用户现在怎么装

1. 用上述 DSH 版本打开目标 Web Profile，进入「插件 → 添加插件 → 安装第三方插件」。先核对插件来源和版本。
2. **发布前**，取得可信构建的 `dsh-atn-1.0.0-alpha.1.tgz`，粘贴它在 **DSH 宿主机** 上的绝对路径。远程宿主看不到浏览器所在机器的本地文件。保留该文件供重装，宿主还需要 pnpm 和可用依赖源。
3. **发布后**，确认所选 registry 已提供当前构建，再输入 `dsh-atn@1.0.0-alpha.1`。只有目标版本成为 `latest` 后才推荐只输 `dsh-atn`。按包名安装和「发现」市场收录是两件事。
4. 确认安装，点击启用，按提示重启该 Profile。检查预设列表中的 ATN、CCE 和 VAF。侧栏可选，需在同一 Profile 启用 `dsh-better-sidebar@0.37.0`。无侧栏时保留顶栏入口。Mesh v2 和 v3 默认关闭，页签按会话条件出现。

2026-12-30 直接查询 npm 公共 registry 的版本清单，`@deepseek-ai/dsh` 的 `latest` 和 `next` 为 `0.4.0-rc.2`，`alpha` 为 `0.4.1-alpha.1`。有 RC.1、RC.2 和三个 0.4.0 alpha，未见正式 `0.4.0`。Sidebar 的 `latest` 为 `0.37.0`。**ATN 的公开 latest 仍为 `0.7.0`，未见本候选版本，本轮没有发布。** 发布者应先核验最终 tarball 与选定标签，待镜像同步并满足 pnpm 发布等待策略后，再到目标 registry 复验。不要为发布跳过项目现有门禁。

只读检查仅提取版本。一个本地 Profile 有 Sidebar `0.37.0`，其余未见安装。Profile 内未找到独立的 DSH CLI 或 app-boot，PATH 对应全局 CLI 为 `0.3.0-rc.3`，低于本包支持范围。桌面程序可自带另一套运行时，不能从这些目录推定当前正在运行的应用版本。未启动或修改用户 Profile。下方数据全部来自独立测试实例。

## 原生路径和检查顺序

依据上游 DeepSeek Harness 检出 `c66d095128`。下表路径相对该仓库。两版 E2E 使用各自 npm 发布的 CLI 和管理器。

| 环节 | 源码位置及行为 |
|---|---|
| UI | `packages/client/ui-plugin-manager/src/client/PluginManagerPage.tsx` 提供输入框，`manager-store.ts:1334–1377,1561–1568` 调用 `remote.pluginManager.inspect`、`installBundle` 和 `setBundleEnabled`。手输默认 `enabled: false`，携带 requestId、registry。市场入口 `packages/client/ui-plugin-market/src/client/DiscoverSection.tsx:778` 转交选中的安装目标。 |
| 服务端 | `packages/boot/plugin-manager/src/index.ts:686–734,1056–1198,1302–1314`。普通包名先用 `pnpm view <spec> name version description dsh --json [--registry=<url>] --config.fetch-retries=0` 检查包及 bundle。已安装、未声明 bundle 等情况可提前拒绝。`install-spec.ts:70–83` 接受绝对本地路径和 tarball URL，拒绝相对本地路径。tarball 的 bundle 在取包后核验。 |
| 执行 | 在 Profile 目录执行 **`pnpm add <spec> [--save-exact] [--registry=<url>]`**。仅当调用者传入 `saveExact: true` 时加前者，registry 为 null 时省略后者。服务读取宿主提供的 `profile.packageManager` 命令、前置参数与环境，否则默认 pnpm。没有 npm、bun、force 或 legacy-peer-deps。CLI 的 `apps/cli/src/plugin.ts:74–108` 将包管理参数交给同一 operations 实现，CLI 使用调用进程环境，服务端使用清理过的环境。 |
| Profile | `packages/boot/app-boot/src/profile.ts:196–235` 的 `initProfile` 写入空依赖、bundle 列表、用户补丁和 `pnpm-workspace.yaml`，默认 `nodeLinker: hoisted`、`autoInstallPeers: false`。已有文件不重写。pnpm 读取 Profile 的 workspace 和 registry 配置，宿主运行时解析共享 peer。自定义严格 peer 策略、旧配置或缺少 pnpm 可改变结果。 |
| 版本 | `packages/boot/plugin-manager/src/operations.ts:182–201,362–390,502–551,667–686`。包名预检执行 `pnpm view <spec> name version engines peerDependencies --json [--registry=<url>] --config.fetch-retries=0`。本地目录读清单。无法预读时交安装后检查。安装后复核变动包及其补丁中的组件，拒绝时尝试还原。 |
| 判定 | `packages/boot/app-boot/src/plugin-compatibility.ts:51–77` 使用 semver 的 `includePrerelease: true`。自有 `engines.dsh` 单独决定兼容性。缺少它才逐一核对 `@deepseek-ai/dsh` 和 `@deepseek-ai/dsh-*` peer，workspace 简写映射到运行时。这里不读取 `peerDependenciesMeta`，也不检查 Cordis 或 Sidebar 的 npm 范围。未使用版本豁免。 |
| 启用 | `operations.ts:81–125`、`index.ts:1160–1198`、`profile.ts:44–60`。服务要求确认一个安装目标，核对 `dsh.bundle.patch`、平台和可加载的补丁。启用后写入 `dsh.profile.bundles`。ATN 随包提供 `./cordis.patch.yml`。CLI 可以警告并保留普通依赖，页面要求有效 bundle。 |

## 同一份包的实测结果

Windows x64，Node `24.24.0`，npm `11.17.0`，pnpm `11.28.5`。候选包 SHA-256 为 `a8905efc086d7f1863bb8b69c11b2c3a52869d23bf7ffa32785a387307c9b813`。原生 E2E 校验的包完整性与 `npm run pack:tarball` 一致，旧离线探针独立重建得到相同 SHA-256。

| DSH | A · 按包名，无 Sidebar | B · 已启用 0.37.0，再按包名装 ATN | 本地绝对 .tgz，无 Sidebar |
|---|---|---|---|
| 0.4.0-rc.2 | 217/217 ACTIVE，6 个 ATN 条目 | 218/218 ACTIVE，7 个相关条目，5/5 页签 | 217/217 ACTIVE |
| 0.4.1-alpha.1 | 217/217 ACTIVE，6 个 ATN 条目 | 218/218 ACTIVE，7 个相关条目，5/5 页签 | 217/217 ACTIVE |

六次 ATN 安装均无 ERESOLVE，均返回 `restart-required`，随后独立进程冷启动成功。B 先安装并启用 Sidebar，重启确认其 fiber ACTIVE 后才安装 ATN。未在 Profile 下另装 `@deepseek-ai` 包。默认预设可解析，未挂载实验端点。

[原生安装测试](../../../scripts/verify-oneclick-install.mjs) 调用真实 `runProfile` 内的 `ctx.pluginManager`，执行 UI 的三个服务方法。使用仅监听回环地址的测试 registry，提供真实 tarball、依赖和固定测试发布时间，便于未发布版本按包名验证。pnpm 子进程实际下载和解包。未测试公网分发、镜像等待、市场排名或浏览器点击。关闭 Web 运行时、HMR、遥测等非必要项。独立 Cordis/jsdom 进程把安装后的客户端与 Sidebar 服务、store 组合，以模拟会话验证 `atn-network`、`cce-mesh`、`vaf-control-plane`、`dsh-atn:mesh`、`dsh-atn:mesh-v3` 的注册、可用性和释放，注册期 RPC 与模型调用均为 0。没有声称在一个真实会话同时展示五项或验证模型业务。

## npm 冲突归因与修复

以下 npm 对照将 CLI、agent、Cordis、Schemastery 固定到同代根依赖，避免 npm 自动选择另一套宿主。根版本分别为 RC.2 + `4.3.0` + `3.21.0` 和 alpha.1 + `4.3.1-alpha.1` + `3.21.1-alpha.1`。归因对照用 `npm install --package-lock-only --ignore-scripts`，另有完整解包的回归测试和离线启动测试。

| 对照 | 观测 |
|---|---|
| 固定 alpha + Sidebar 0.37.0，不含 ATN | ERESOLVE。Sidebar 的 Cordis `^4.3.0` 不接纳 `4.3.1-alpha.1`。加上新旧 ATN 都仍失败。 |
| 只声明 alpha CLI + Sidebar，不固定根 peer | 解算可成功，但锁内同时出现两代 Cordis、Schemastery 和 DSH agent，不能当成同一宿主可用的证明。 |
| 固定 alpha + 原 ATN，无 Sidebar | npm 解算通过。旧包在原生 alpha A、B 也都已通过。 |
| 固定 RC.2 + Sidebar | 单独解算成功。加旧 ATN 后 Cordis 冲突，原生安装器另报 `incompatible-version`。新包完整 npm 安装成功，回归检查锁文件完整性及宿主依赖无重复副本。 |
| 固定 RC.1 + Sidebar，不含 ATN | 本次解析挑中 RC.2 settings，与 RC.1 session 冲突。CLI 单独安装成功。当前 ATN 引擎范围排除 RC.1，未在 RC.1 跑原生启动。 |
| 移除 ATN 的 Sidebar peer | 无法消除固定 alpha 与 Sidebar 的冲突，也无法修复旧 ATN 在 RC.2 的 Cordis 冲突。改用 Sidebar 0.36.0 时，其 agent peer 要求 `^0.3.0-rc.1`，在 RC.2 仍失败。 |
| 只放宽 Cordis | RC.2 下一处冲突为 ATN 的 dsh-agent 范围。再加入 RC.2 后保留原 Schemastery 直接依赖会装入两个版本。 |

npm 默认 semver 排除未显式匹配的预发布版。Sidebar `0.37.0` 的 agent `^0.4.0-rc.1` 和 Schemastery `>=3.21.0 <4` 对另一版本号的 alpha 也有同类限制。可向上游建议用同代固定 peer 建立 RC/alpha 矩阵，逐一验证后显式加入可用的预发布组合，避免仅放宽 Cordis。

本次只为 DSH 引擎及对应 peer 增加精确 `0.4.0-rc.2` 分支，保留原 alpha 范围。Cordis 和 Schemastery 各列出两个实测版本。Schemastery 改由宿主提供，开发依赖仍锁 alpha。**保留 Sidebar 精确可选 peer**，它不强装提供方，已存在的其他版本仍可能被 npm 拒绝。客户端仅用类型引用和 Cordis 软注入，构建期继续逐项检查 `0.37.0` 的声明、元数据、真实服务版本和注册行为。没有宣称 DI 会自动检查所有第三方服务版本。

只改清单时 RC.2 虽已启动，客户端却只有四个页签。`src/client/v3/index.tsx` 依赖的 `fiber.isLive` 在 Cordis 4.3.0 不存在。[生命周期兼容函数](../../../src/cordis-lifecycle.ts) 优先采用新版 getter，旧版依照 uid 和 LOADING/ACTIVE 判断，处置开始后 uid 为 null。同步覆盖 v2 回退、AgentLoop 等待及异步建跑后的处置检查。保留五页签和释放断言。

## 复现与仍有的红灯

在工作树根运行。设置 `SIDEBAR_PACKAGE_DIR` 为已审查的 Sidebar 0.37.0 绝对目录（本次上游 `ede7f7dc`），`MESH_V3_BROWSER` 指向 Chrome。Windows 使用与所选 Node 匹配的 npm CLI。离线需先准备两套 CLI、pnpm、Sidebar 和传递依赖的 npm 缓存。原生脚本可去掉 `--offline` 预热。测试 registry 仍然仅在本机。

```sh
npm ci --ignore-scripts
npm run typecheck
npm run build
npm run pack:tarball
npm run verify:sidebar
npm run test:client
node --import tsx/esm --test "tests/unit/mesh/v3/**/*.test.ts"
node --import tsx/esm --test tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts
node --test tests/integration/oneclick-install.test.mjs
node scripts/verify-oneclick-install.mjs --offline
node scripts/verify-sota-profile-boot.mjs --offline
```

- 红灯提交 `db0352c` 复现普通 npm 打包安装错误，`89faa0c` 复现原生 RC.2 版本拒绝，`41dd22d` 补充生命周期与 Sidebar 预先激活验证。
- 初始依赖安装、最终 typecheck、build、pack、verify:sidebar 均通过。客户端 Chromium 在内 234/234，无跳过。v3 单独 72/72，最终含 v3、生命周期、清单、Sidebar 契约、Profile 自测的定向组 95/95。固定上下文与信息边界 29/29，7,956 B 和 5,910 B 均未变。普通 npm 回归 1/1，原生脚本退出 0。重叠测试不累加。
- 旧 `verify-sota-profile-boot.mjs --offline` 退出 0，默认、v2、v3 各 218/218 ACTIVE，五页签通过。这个验证器仍走单一 npm 项目的回退路径，先 ERESOLVE，随后 `--legacy-peer-deps` 加 19 个 CLI peer。其内部 `verify:packaged` 单独使用 force。原生安装器没有使用这些选项。
- 额外启用真实提供方的 `tests/unit/sidebar-037.test.ts:44` 仍只预期四个页签。实得五个，多出 v3。混合组 94/95，在基线 `f1aa092` 的独立源码副本上复现同一失败，未改写该断言或历史报告。没有重跑全仓测试、真实用户 Profile 或生产模型验收。
