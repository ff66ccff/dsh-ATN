Status: approved (2026-12-06)

# 真实 DSH Profile 验证证据

## 1. 方法

`npm run smoke:profile` 在临时 `DSH_HOME` 中执行，不触碰用户自己的 Profile、凭据或会话：

1. 以 `--from-default-profile web` 初始化基线 Profile 与目标 Profile。
2. 用 `dsh plugin add` 安装 `.artifacts/dsh-atn-1.0.0-alpha.1.tgz`（真实 pnpm 安装）。
3. `--dump-config` 比对：完整行集合、preset 行与新增行。
4. 可选安装 `dsh-better-sidebar@0.34.0-alpha.3`。
5. 用一个仅测试用的 `appReady` 观察器启动真实 Web Profile，脚本化 LLM adapter，零付费调用。

本次记录使用的 CLI：`@deepseek-ai/dsh@0.2.3-alpha.4`（安装在 `.artifacts/dsh-cli`，与插件 `engines.dsh` 一致）。

## 2. 结果

| 步骤 | 结果 |
|---|---|
| 基线/目标 Profile 初始化 | 通过 |
| `dsh plugin add dsh-atn` | 通过（真实 pnpm 安装，无版本豁免） |
| Bundle 列表 | `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`、`dsh-atn` |
| Loader 合成 | 通过：`dsh-atn`、`dsh-atn/tools`、`dsh-atn/cce`、`dsh-atn/cce/tools`、`dsh-atn/cce/model-guard`、`preset-atn`、`preset-cce` |
| 既有行未被覆盖 | 225 条完整既有行不变，只新增 ATN/CCE 行与 preset |
| 用户 patch | 安装前后逐字节一致 |
| Web 启动 | 通过 |
| ATN preset | 8 个 `atn_*` 工具；子节点继承 preset；substrate publish=1、reads=2 |
| CCE preset | 5 个 `cce_*` 工具；Mission 与 Contract 创建成功；预算 reserved → settled，amount=1 |
| Better Sidebar | 安装成功，但宿主激活失败（见下） |

## 3. Better Sidebar 兼容性缺口

`dsh-better-sidebar@0.34.0-alpha.3`（当前 npm 最新）在 DSH `0.2.3-alpha.4` 上无法激活：

```
better-sidebar (dsh-better-sidebar): failed to import:
Error [ERR_PACKAGE_PATH_NOT_EXPORTED]: Package subpath './surface' is not defined by "exports"
in .../@deepseek-ai/dsh-session/package.json
```

- DSH `0.2.3-alpha.4` 的 `@deepseek-ai/dsh-session` 只导出 `.`、`./types`、`./src/*`、`./package.json`，没有 `./surface`。
- 已发布的所有 Sidebar 版本（最高 `0.34.0-alpha.3`）都早于该破坏性变更，因此**没有可用版本**。
- 这不是本插件的缺陷：宿主只把该条目标记为未激活并继续启动；ATN/CCE 功能完整可用。

### 3.1 本插件的应对

- `dsh-better-sidebar` 保持**可选 peer**，未安装时一切照常。
- 无 Sidebar 时走顶栏 Modal 回退（`registerCceHeader` / `NetworkAction`），真实 Profile 已验证可注册。
- Sidebar 的**契约与注册生命周期**验证仍然有效（`npm run verify:sidebar`），但明确标注“不等于宿主激活”。
- smoke 把该缺口归类为 `incompatible-dsh-session-surface`；其他任何加载失败都判为硬错误。上游修复后该分类会变为 `active`，测试自动跟上。

## 4. 复现命令

```bash
npm run build && npm run pack:tarball
DSH_CLI=/path/to/dsh npm run smoke:profile
```

Windows PowerShell：

```powershell
$env:DSH_CLI='E:\dsh-ATN\.artifacts\dsh-cli\node_modules\.bin\dsh.cmd'
npm run smoke:profile
```

## 5. 未覆盖

- 真实浏览器交互（DOM 渲染、点击）与截图对比。
- 真实模型推理；所有请求由脚本化 adapter 应答。
- Sidebar 面板在 DSH 0.2.3 上的实际显示。
