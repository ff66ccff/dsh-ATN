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
