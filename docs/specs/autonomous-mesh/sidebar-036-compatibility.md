Status: draft (2026-12-26)

# Better Sidebar 0.36.0 客户端兼容复核

本轮基线 `774c629da2070bb8e71ae7cf69f7ad8144aa16fc`。保留 [T5](t5-report.md)、[只读联测](t5-ui-remote.md)和[隔离实验](../sidebar-036-adapter/review.md)的原条件。这里单独验证正式客户端契约，不签署生产 Mesh、宿主登录或模型验收。

## 上游盘点

在忽略目录 `upstream/DSH-better-sidebar` 克隆 [上游](https://github.com/omdsh-dev/DSH-better-sidebar)，执行 `git fetch origin main --tags`。本次 `origin/main` 和 `v0.36.0^{}` 都是 [3116c5f34f2a6d439efc7deca474c8474c7b0f9a](https://github.com/omdsh-dev/DSH-better-sidebar/commit/3116c5f34f2a6d439efc7deca474c8474c7b0f9a)，提交时间 `2026-12-22T18:09:37+08:00`。旧标签 `v0.34.0-alpha.3` 是 `f035f4bc4d8b2761b6004455335a436dc4bf40dc`。

`npm view dsh-better-sidebar@latest` 返回 0.36.0。用 `npm pack dsh-better-sidebar@0.36.0 --ignore-scripts` 获取 npm 构建包，解包后和检出逐项比较。480 个源码文件换行归一后均一致。清单的版本、engines、peer、exports 和 dsh 相同，npm 去掉了 packageManager、prepare、prepublishOnly。未使用 npm gitHead 推断源码身份。发布的 `lib/types/client/service.d.ts` SHA-256 为 `7b8a5bd9ea1db6d1a7e98f780cb9447f564cd6904561349495d45f293bf5e2e1`。

| 核对项 | 0.34.0-alpha.3 | 0.36.0 |
| --- | --- | --- |
| engines.dsh | `>=0.2.3-alpha.3 <0.3.0` | `>=0.3.0-rc.1 <0.4.0` |
| DSH peer | `^0.2.3-alpha.3` | `^0.3.0-rc.1`，含 agent、session、client UI 等，sidebar-right 可选 |
| 其他 peer | Cordis `^4.2.0-alpha.2`，Schemastery `>=3.20.0-alpha.2 <4`，React/DOM `^18.2.0` | Cordis `^4.2.0`，Schemastery `>=3.20.0 <4`，React/DOM `^18.2.0 || ^19.0.0` |
| 服务类型 | `./client/service` 和旧别名 `./client/api` | 删除旧别名，`./client/service` 声明位于 `./lib/types/client/service.d.ts`，default 为 `./lib/client.js` |
| 注册器实现 | `src/client/service.ts` + `src/client/state.ts` | service 入口不变，store 搬到 `src/client/shell/state.ts`，上下文移至 `src/shared/context-types.ts` |

0.36 的 Node 范围为 `>=20`。单包 pnpm 11.8.0 workspace 的 `build` 生成 Mermaid 资产、清理 lib、用 `tsc -p tsconfig.build.json` 生成声明，再由 tsdown 打包。根入口和 `./client`、`./clues` 分别映射到 `lib/index.js`、`lib/client.js`、`lib/clues.js` 及对应的 lib/types 声明。服务的 default 共用 Web 客户端包，消费者只导入类型。

`dsh.manifestVersion` 为 1，补丁为 `./cordis.patch.yml`，Web 注入模块为 locale、ui-slots、ui-conversation、ui-sidebar-right、modules（均以 `@deepseek-ai/dsh-client-` 开头）。`src/client/index.tsx` 依赖 slots、sessions、locale、modules、connection、remote，创建 store 和 service 后提供 `betterSidebar`。消费者按需注入 betterSidebar 和 sessions。同步 `registerTab` 拒绝重复 id，返回注销函数。注册表变化经 `subscribe` 通知，状态变化另用 `subscribeState`。

小写 `component(props)` 返回 ReactNode，输入有 ctx、store、scope、tab、visible。新增可选 onAddToConversation 不进入只读投影。`available(ctx, scope, state)` 返回布尔值。scope 必需 sessionId，cwd 和 repoRoot 可选，均不能代替宿主工作区和授权校验。新增 agentCardBadges 使用大写 Component，只收 sessionId，Mesh 不注册徽章。

## 基线和红灯

Windows，Node 24.19.0，npm 11.17.0。旧闸门对 npm 0.34.0-alpha.3 退出 0，对 npm 0.36.0 退出 1。旧契约单测 3/3，0.36.0 npm 包下 `npm run test:client` 172/172。分别设置 `SIDEBAR_PACKAGE_DIR` 为上述 0.36.0 源码和解包目录的绝对路径，执行 `node --import tsx/esm --test tests/unit/sidebar-036.test.ts`，两次均 0 通过、2 失败、0 跳过，均在旧白名单拒绝，未跑到类型与注册验证。不设置变量时 0 通过、0 失败、2 明示跳过。

## 交接与版本矩阵

分支 `feat/mesh-astra-sidebar-036`，最后代码提交 `879508f7a29cf018d73d0eacc3619e0fb2c0ad6b`。本分支未改 package.json、package-lock.json、DSH 核心、工具面、历史报告或实验归档。主控应同时集成另一分支的根清单和锁根，保留 optional 元数据，唯一 Sidebar peer 行如下。

```json
"dsh-better-sidebar": "0.36.0"
```

0.34.0-alpha.3 只保留在旧基线，升级后的正式闸门实测对该 npm 包退出 1。0.36.0 是新客户端唯一白名单项。两版需要不同宿主范围。本轮不声明 DSH 0.4 联合支持。旧 `experiments/sidebar-036/detector.spec.mjs` 中要求正式闸门拒绝 0.36 的断言只适用于旧快照，本轮未改写或用它签署升级验收。

| 红灯 | 修复 | 范围 |
| --- | --- | --- |
| `eb9545b`、`1c02259` | `fa5565e` | `tests/unit/sidebar-036.test.ts` 增加真实包入口，`tests/unit/sidebar-contract.test.ts` 保留原漂移检查并增加清单、签名、版本反例。更新 `scripts/sidebar-compatibility.mjs`、`scripts/verify-sidebar-contract.mjs` 和 `src/client/better-sidebar-contract.d.ts`，核对服务公开导出、注入清单、声明图和 registerTab。 |
| `eb9545b`，解开版本门后仍找不到旧 state.ts | `f01b866` | `scripts/verify-sidebar-registry.mjs` 改用 shell/state.ts。保留 ATN、CCE、VAF 断言，实测 Mesh 会话进出、重复注册拒绝、通知、注销、重挂和注册期零 RPC。 |
| `6c286e8` | `879508f` | 复现缺 lib/client.js 仍通过。要求构建包同时提供客户端 JS、客户端类型和服务类型，拒绝 any 注册参数与异步注销。 |

## Spec & Architecture

依照分工在本会话独立复核。检查按消费者锁定的 Cordis 与 React 解析共享类型。首次跨目录联测遇到两份 Cordis Context 身份不一致，统一解析后源码生成和发布声明的 SHA-256 均为上文值。服务类型来自真实声明图。源码路径额外载入上游的 CSS Modules 声明，未安装上游全部开发依赖或复跑整个 pnpm build。运行注册器时用 esbuild 加载真实 service 和 store，图标用已有 primitives 夹具替代。既有 `src/client/mesh` 已使用正确的小写 component、visible 和 sessionId 门控，无需改动 UI。

### 运行条件

- 本分支根清单仍为 DSH 0.2.3-alpha.4 和 Sidebar 0.34.0-alpha.3。`npm ci --ignore-scripts` 遇到 dsh-opencode-go 与 Schemastery 预发布 peer 冲突。改用 `npm ci --ignore-scripts --legacy-peer-deps`，再执行 `npm ci --prefix tests/integration/mesh --ignore-scripts` 安装 DSH 0.4.0-alpha.1 夹具。通过独立 npm 前缀补齐根 node_modules 中缺失的 dsh-workspace、dsh-session-data 和 dsh-error，均为 0.2.3-alpha.4。此前根 typecheck 退出 2，observer 及 bundle 首次因缺 dsh-error 未加载，补齐后按下表复跑。
- 联测副本位于忽略的 `.scratch/stage`，用 `git archive` 提取另一 worker 的 `b80054e6afb8b19a72ccc4bafa8634bbc3989429` 代码与原样清单、锁文件，覆盖本分支的 Sidebar 脚本、声明及测试。该快照的 DSH 为 0.4.0-alpha.2、Cordis 为 4.2.2-alpha.4、Sidebar peer 为 0.36.0。使用相同 legacy-peer-deps 安装法和独立 Mesh 夹具。此前 `f77f07b` 的普通 ci 曾因 DSH peer 冲突退出 1。联测是工作树内副本验证，未合并主集成树。

### 验收命令和结果

指定真实包时使用绝对路径 `$env:SIDEBAR_PACKAGE_DIR = (Resolve-Path upstream/npm-0.36.0/package).Path` 或 `(Resolve-Path upstream/DSH-better-sidebar).Path`，切换到副本前设置。下表测试分数为通过数/总数，除单列缺包情形外均 0 跳过。

| 命令 | 本分支旧清单 | 新清单联测副本 |
| --- | --- | --- |
| `node --import tsx/esm --test tests/unit/sidebar-contract.test.ts tests/unit/sidebar-036.test.ts`，npm 包 | 0/5，退出 1。PACKAGE 直接检出旧 peer，SOURCE、PUBLISHED 和真实声明、注册两项均在消费端清单门拒绝 | 5/5，退出 0 |
| `npm run verify:sidebar` | npm 包退出 1，拒绝 package.json 旧 peer | 真实源码、npm 构建包各退出 0，两次均验证四个 tab。另以源码单跑 sidebar-036.test.ts 2/2 |
| `npm run test:client`，npm 包 | 172/172 | 172/172 |
| `npm run typecheck`、`npm run build` | 各退出 0 | 各退出 2。typecheck 有 14 条核心及关联测试诊断，包括 prepareContinuable、agent/request-error、viewCheckpoint。build 停在 src/runtime.ts:1171，调用需 3 个参数，现有 2 个 |
| `node node_modules/typescript/bin/tsc -p tsconfig.client-test.json` | 包含于 typecheck | 单独退出 0 |

未设路径时真实 `sidebar-036.test.ts` 0 通过、0 失败、2 跳过，副本 `npm run verify:sidebar` 明示 BLOCKED，退出 1。旧根清单的漂移断言仍有效。

## State, Security, Reliability & UX

以下命令在本分支补齐依赖并构建后运行。

- `node --test .artifacts/tests-client/mesh-sidebar.test.mjs .artifacts/tests-client/mesh-sidebar-t5.test.mjs` 在真实 Git 源码下 50/50，和全客户端中的 Mesh 用例重叠。
- `node --import tsx/esm --test tests/integration/mesh/observer.test.ts tests/integration/mesh/observer-service.test.ts tests/integration/mesh/observer-ui.test.ts` 为 45/45。
- `node --import tsx/esm --test tests/integration/mesh/observer-bundle.smoke.mjs` 对源码和 npm 包各 1/1。实际 dsh-atn 的 lib/client.js 通过进程内 Connection 与 Gateway 读 snapshot，撤权后拒绝旧响应，释放订阅。jsdom、登录授权、会话和事件是夹具。未读取原生 follow 或写任务板，未调用模型。未证明原生 history/follow 出口安全、真实网络登录或生产 Browser UI。

### 离线 Profile

在忽略目录用 `npm install --prefix .scratch/host --no-save --no-package-lock --ignore-scripts @deepseek-ai/dsh@0.4.0-alpha.2` 安装 CLI。另用同样的独立前缀方式安装 node-win-x64@24.22.3，满足 CLI 的 `^24.22.3 || >=26.13.1`。临时探针用白名单子进程环境、空启动环境快照、独立 HOME 和 DSH_HOME。用 initProfile 创建新 Profile，将原样解包的 npm 0.36.0 放入其 node_modules，调用真实 loadProfile 和 runProfile，最后 shutdown。Web 模板探针关闭 web-runtime、远程连接、HMR、modules、遥测等，不打开浏览器。未用豁免、日用 Profile、真实凭据或模型。

| Node 24.22.3，DSH CLI 和 app-boot 均 0.4.0-alpha.2 | startedBundles | skippedBundles | better-sidebar 行 | 退出码 |
| --- | --- | --- | --- | --- |
| 只装 Sidebar | `["dsh-better-sidebar"]` | `[]` | PENDING (0)，无 webServer/sessions | 0 |
| 隔离 Web 组合 | `["@deepseek-ai/dsh-base","@deepseek-ai/dsh-web-app","dsh-better-sidebar"]` | `[]` | ACTIVE (2)，webServer/sessions 已提供 | 0 |

常规 semver 对 0.4.0-alpha.2 与 Sidebar engines.dsh 返回 false。DSH agent peer `^0.3.0-rc.1` 即使包含预发布版仍不匹配。实测 app-boot 的 evaluatePluginCompatibility 优先使用 engines.dsh 并启用 includePrerelease，预发布版返回 undefined，显式传入稳定版 `0.4.0` 则返回不兼容且 exempted=false。此处 ACTIVE 仅代表 Sidebar 服务端行，未把 dsh-atn 加入该 Profile。不得由此推断联合支持。

主控下一步应合入精确 peer 及 DSH 核心修复后复跑上表，保留宿主版本阻塞。未运行全仓 npm test、生产 Desktop Profile 或 T6。生产 Mesh 保持关闭。
