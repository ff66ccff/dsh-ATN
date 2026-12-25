Status: approved (2026-12-26)

# Sidebar 0.36.0 隔离适配审查

本记录只批准 0.36.0 的实验适配证据收尾，不批准生产启用。

## 审查范围

- 仓库 `E:\dsh-ATN-sidebar-adapter`
- 分支 `feat/sidebar-036-adapter`
- 适配差异 `03eef82..6332a45`
- 差异内只有 `experiments/sidebar-036/` 下的 6 个文件
- 未修改 DSH 核心、正式 Sidebar 白名单或日用 Profile
- `main...HEAD` 包含更早的项目历史，本次不把那些历史改动归入 0.36 适配审查

## Spec & Architecture

- `detector.mjs` 只在实验目录识别 `dsh-better-sidebar@0.36.0`，并要求 `registerTab`、`getTab`、`agentCardBadges` 和 `registerAgentCardBadge`。
- `scripts/sidebar-compatibility.mjs` 仍固定 `0.34.0-alpha.3`。
- `detector.spec.mjs` 直接断言正式契约拒绝 0.36.0，且没有修改正式 allowlist。
- `profile-smoke.mjs` 使用临时 `DSH_HOME`、独立 Profile 和临时探针包。
- 根包 `package.json` 的 `files` 白名单不包含 `experiments`，实验代码不会进入正式 tarball。

### 证据边界

真实 Web Profile 结果使用临时 client 夹具和隔离合成 observer。它证明 0.36.0 注册器和插件适配层的实验行为，未证明以下事项。

- 当前 `dsh-atn` 发布 tarball 在宿主中完成安装与挂载
- Better Sidebar 宿主真实打开 Tab 后的可见性
- `autonomous-mesh` 真实 Session 下的 `available` 门控
- DSH 核心对该插件行为的兼容性
- 生产 allowlist 已接受 0.36.0

## State, Security, Reliability & UX

成功路径显式覆盖了以下清理行为。

- 无 observer 时 Mesh Tab 保持关闭
- React 根卸载
- Mesh fiber 卸载
- observer 订阅归零
- Tab 卸载后可重挂
- 重挂 fiber 和 provider 释放
- Profile smoke 的 `finally` 关闭浏览器、终止 server 并等待 close 事件
- 临时 Profile 使用 `mkdtempDisposable`，本轮失败重跑后没有留下 `mesh-sidebar-*` 临时目录

残余项保留如下。

- `profile-client.jsx` 的外层异常路径只记录错误，provider、fiber 或 React root 可能在中途异常时未统一释放。成功路径已有实测清理证据。该项属于 test-only 探针的后续改进。
- 生产 `src/client/mesh/index.tsx` 的 observer 接口没有 AbortSignal。该代码不在本适配差异内，本轮没有把它改写成已解决。
- Profile smoke 没有 npm script，复现需要手工传入 DSH CLI 和 Chrome 的绝对路径。

## 实测证据

| 检查 | 实测结果 |
| --- | --- |
| `node --import tsx/esm --test experiments/sidebar-036/detector.spec.mjs` | 6/6 通过 |
| `SIDEBAR_PACKAGE_DIR=<0.36.0> npm run verify:sidebar` | 预期退出 1，输出 `SIDEBAR_CONTRACT_REJECTED`，版本为 0.36.0，声明范围和验证集合仍为 `0.34.0-alpha.3` |
| `SIDEBAR_PACKAGE_DIR=<0.36.0> node scripts/test-client.mjs` | 145/145 通过 |
| `npm run typecheck` | 退出 0 |
| `npm pack --ignore-scripts --dry-run --json` | 271 个发布文件，未包含 `experiments/sidebar-036` |
| `git diff --check` | 退出 0 |
| `git diff 03eef82..HEAD --check` | 退出 0 |

### 隔离 Web Profile

已有证据文件如下。

- `.artifacts/green-profile.log`
- `.artifacts/profile-0.0.2.log`
- `.artifacts/profile-boot.log`

`green-profile.log` 记录的 DSH 版本为 `0.3.0-rc.3`，Chrome 版本为 `159.0.8154.113`。见证结果为 `recognized:true`、`reads:1`、`closedWithoutObserver:true`、`registered:true`、`duplicateRejected:true`、`rendered:true`、`unmounted:true`、`remounted:true`、`released:true`。

本轮尝试使用现有 `@deepseek-ai/dsh@0.2.3-alpha.4` 重跑时，DSH 在安装阶段按插件 engines `>=0.3.0-rc.1 <0.4.0` 拒绝 0.36.0。没有使用风险豁免，因此这次失败不能改写为 Profile 失败，也不能把它当作新的绿证据。

## 结论

0.36.0 适配保持在隔离实验线。正式验证仍拒绝 0.36.0，正式白名单没有变化。现有绿证据支持注册、重复 ID 拒绝、渲染、卸载、重挂和订阅释放的实验结论。它不支持生产 Sidebar 激活或正式包兼容性结论。
