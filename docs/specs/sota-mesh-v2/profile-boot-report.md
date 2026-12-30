Status: draft (2026-12-30)

# 发布包离线 Profile 启动验收

**结论有两个条件。** 在 Windows 上，真实 DSH 0.4.1-alpha.1 加载了 `dsh-atn@1.0.0-alpha.1` 发布格式的本地 tarball 和 npm 发布的 Better Sidebar 0.37.0。默认和显式启用两次启动均为 218/218 个启用条目处于 ACTIVE。npm 11.17.0 默认共装失败，成功路径使用 `--legacy-peer-deps` 并显式补齐 19 个 CLI peer。打包客户端能注册四个页签，但当前分支只有 `autonomous-mesh` 触发第四个页签，单独的 `mesh-v2` 不触发。仍需客户端接线，不据此启用生产 Mesh。

基线 `eef8ebb`，分支 `feat/sota-mesh-v2-profile-boot`。红灯 `01ac9d3` 和 `9d619e4`，实现 `e092cec`。本报告按要求使用上方草案日期。验证只涉及本分支的打包、注册和离线启动，未运行全仓测试、真实推理、已授权控制操作或生产验收。

## 复现

在独立 worktree 根执行。系统 Node v24.19.0 用于初始安装，实际验收切到项目引擎范围内的 Node v24.22.3 和 npm 11.17.0。安装增加 187 个包，npm 报告 3 个高危依赖告警。没有执行依赖升级。

```powershell
npm ci --ignore-scripts --loglevel=error
New-Item -ItemType Directory -Path .scratch/tool -Force | Out-Null
npm install --offline --prefix .scratch/tool --ignore-scripts --no-audit --no-fund node-win-x64@24.22.3 --loglevel=error
$env:npm_execpath=(Join-Path (Split-Path (Get-Command node.exe).Source) 'node_modules/npm/bin/npm-cli.js')
$env:PATH="$(Resolve-Path '.scratch/tool/node_modules/node-win-x64/bin');$env:PATH"
$env:SIDEBAR_PACKAGE_DIR='E:\dsh-ATN\upstream\DSH-better-sidebar'
$env:TEMP=(Resolve-Path '.scratch').Path
$env:TMP=$env:TEMP
node -v
node $env:npm_execpath -v
node --test tests/unit/verify-sota-profile-boot.test.mjs
node scripts/verify-sota-profile-boot.mjs --self-test
npm run test:verify-packaged
npm run typecheck
node scripts/verify-sota-profile-boot.mjs --offline
```

`--offline` 要求已有 npm 缓存。首次准备依赖可能需要访问 npm。此次 Node 二进制已缓存。检查发布物时还执行了以下命令。一次预热使用 `--prefer-offline` 遇到 `ETARGET`，通过 npm 公共仓库刷新后独立 CLI 安装成功，增加 669 个包。冷缓存机器可在准备阶段去掉 Node 安装和验证器的 `--offline`，再以 `--offline` 重跑。Profile 子进程始终禁止外连。

```powershell
New-Item -ItemType Directory .scratch/inspect -Force | Out-Null
node $env:npm_execpath pack '@deepseek-ai/dsh@0.4.1-alpha.1' '@deepseek-ai/dsh-app-boot@0.4.1-alpha.1' '@deepseek-ai/dsh-web-app@0.4.1-alpha.1' '@deepseek-ai/dsh-base@0.4.1-alpha.1' 'dsh-better-sidebar@0.37.0' --pack-destination .scratch/inspect --ignore-scripts --loglevel=error --fetch-retries=1
node $env:npm_execpath install --prefix .scratch/inspect/cli --ignore-scripts --no-audit --no-fund --loglevel=error --registry=https://registry.npmjs.org --fetch-retries=2 --fetch-timeout=24000 --maxsockets=16 '@deepseek-ai/dsh@0.4.1-alpha.1'
```

验证器执行 `npm run build`、`npm pack --ignore-scripts --json --pack-destination <本次目录>`、`npm run verify:packaged` 和带上述 `SIDEBAR_PACKAGE_DIR` 的 `npm run verify:sidebar`，四步退出码均为 0。侧栏契约脚本在临时项目视图中运行，输出留在该目录。现有 packaged 检查自行重建、打包并以 `--force` 安装验证 CCE/VAF，它的安装结果不参与下述 peer 结论。

## npm 共装和产物来源

1. 在空目录用下列直接依赖执行 `npm install --ignore-scripts --no-audit --no-fund`。固定 CLI 和核心 peer 以免 npm 换成稳定版。React 和 jsdom 供客户端探测使用。默认解算实际报 `ERESOLVE`，第一个冲突为 Cordis。Sidebar 的 `engines.dsh` 是 `>=0.4.0-rc.1 <0.5.0`，其 agent peer 是 `^0.4.0-rc.1`。DSH 加载器接受该 bundle，npm 单独检查 peer。
2. 调试时只加 `--legacy-peer-deps` 可以完成 npm 安装，却遗漏 CLI 默认安装中的 19 个 peer。其中 ATN 直接依赖的 `dsh-scope`、`dsh-session-data`、`dsh-session-search` 缺失。隔离检查捕获了向上层工作树解析 `dsh-scope` 的尝试。
3. 最终脚本只在实测 `ERESOLVE` 后回退。在另一个空目录对仅依赖 `@deepseek-ai/dsh@0.4.1-alpha.1` 的项目执行 `npm install --package-lock-only --ignore-scripts`。将其锁文件中标为 `peer: true` 的顶层 `@deepseek-ai` 包及确切版本加入共装清单，再执行 `npm install --ignore-scripts --no-audit --no-fund --legacy-peer-deps`。成功，未使用 overrides。此路径未验证其他解法。
4. 核对 npm pack 文件清单、类型和运行时入口，比较本次 tarball 与安装锁的 integrity，比较安装后的补丁与原补丁 SHA-256。实际导入包根、Mesh、两代 conformance 和浏览器入口。补丁通过 DSH 的 bundle 加载器解析。工作进程拒绝从隔离安装以外加载文件模块。

```json
{"@deepseek-ai/dsh":"0.4.1-alpha.1","@deepseek-ai/dsh-agent":"0.4.1-alpha.1","@deepseek-ai/cordis":"4.3.1-alpha.1","@deepseek-ai/schemastery":"3.21.1-alpha.1","dsh-better-sidebar":"0.37.0","dsh-atn":"file:../dsh-atn-1.0.0-alpha.1.tgz","react":"18.3.1","react-dom":"18.3.1","jsdom":"26.1.0"}
```

## 宿主、客户端与隔离边界

- 每个模式使用独立进程、工作目录、HOME、USERPROFILE、DSH_HOME、应用数据目录、临时目录和空启动环境。使用发布版 CLI 的 INSTALL_ANCHOR、initProfile、loadProfile、runProfile 和 shutdown。关闭 web-runtime、harness-dev-context、remote-connection、modules、client-hmr、hmr 和两个遥测条目。默认分支沿用包中开关，启用分支仅覆盖 ATN 的 `enableMeshV2: true`。
- 两次均检查所有启用的 loader 条目、七个目标 fiber、bundle 路径和跳过项。通过 agentPresets 的 list、resolve、inspectCompositions 和 remoteExportList 区分已注册预设与可选预设。隐藏别名 `atn-mesh` 可解析且未列入选择器。真实临时 Session 数据返回 `dsh-atn:mesh-v2` 投影，空值为 null，摘要排除该键。
- 该服务使用 Remote 装饰器，单查 `typert.local` 不足以判断可用性。两次启动后各用真实 Typert Gateway 针对不存在的会话进行四个进程内探测。关闭时得到 `gateway/invocation-unavailable`，开启时三个一元调用返回 null，订阅流无数据并结束。这些探测与客户端注册分开计数。
- `contract.registry` 来自既有上游源码契约检查。`client` 来自安装包内真实 Sidebar service 和 store 源码，配合打包的 `dsh-atn/client` factory 和 Cordis 在 jsdom 中运行。宿主槽位、语言、会话列表、连接和 UI primitives 使用夹具，未渲染浏览器。先使用 `mesh-v2` 记录 `meshV2Tab`，再切为 `autonomous-mesh` 记录最终四个 ID。两次注册检查均无 RPC 或模型调用。
- 子进程拦截 Socket.connect、fetch、UDP socket 创建及 LlmRuntime.prepareCall/stream。只允许绑定 127.0.0.1 的端口 0。每个 Profile 实际创建一个临时监听，shutdown 后均为 0。子进程在 beforeExit 检查活动资源（排除标准管道和终端类型），父进程要求结果标记和正常退出，超时判失败。
- 强制 Node 权限模式禁用了 DSH 需要的 fsync，曾导致 workspace 和三个依赖条目未激活。最终采用 Node 权限审计、独立目录与模块来源检查，允许宿主原生扩展。三个进程均未观察到工作目录外的 Node 文件写入。未读取或对比任何用户 Profile。该审计不覆盖原生扩展绕过 Node 文件 API 的系统调用。
- 调试保留参数为 `--keep-scratch`。最终不带该参数的运行返回 0，确认其随机工作目录已移除。带保留参数的成功运行与最终 JSON 一致。

## 测试和标准输出

初次 `node --test tests/unit/verify-sota-profile-boot.test.mjs` 因缺少脚本报 `ERR_MODULE_NOT_FOUND`，退出 1。增加全部宿主条目及写入检查时为 6 通过、1 失败。最终定向测试、脚本自测、原有打包自测各 7/7，退出 0。前两者运行同一组用例。基线 preset、harness-adaptation、sidebar-037 三个定向测试文件合计 11/11。以下为最终定向测试摘要及类型检查输出。

```text
ℹ tests 7
ℹ suites 0
ℹ pass 7
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 149.5753

> dsh-atn@1.0.0-alpha.1 typecheck
> tsc -p tsconfig.json --noEmit && tsc -p tsconfig.client-test.json
```

`node scripts/verify-sota-profile-boot.mjs --offline` 的完整 stdout 如下，退出码 0。

```json
{
  "node": "v24.22.3",
  "npm": "11.17.0",
  "offline": true,
  "tarball": "dsh-atn-1.0.0-alpha.1.tgz",
  "sha256": "243881293b9274fda0e398cda0e95874bbf188f150e775cff549cb92a316c037",
  "files": 388,
  "entries": [
    ".",
    "./mesh",
    "./conformance/mesh/v2",
    "./conformance/mesh",
    "./client"
  ],
  "patch": "./cordis.patch.yml",
  "packaged": {
    "contracts": 13,
    "passedContracts": 13,
    "vafMembers": 44,
    "vafToolMembers": 4
  },
  "contract": {
    "basis": "compiled-upstream-source",
    "declarationSha256": "294b28ac49d3d2ba2c33be8bb4d460e350bb96f775a91a3e006724cca6e13d9d",
    "registry": {
      "version": "0.37.0",
      "registered": true,
      "tabIds": [
        "atn-network",
        "cce-mesh",
        "vaf-control-plane",
        "dsh-atn:mesh"
      ],
      "duplicateRejected": true,
      "disposed": true,
      "remounted": true,
      "presetGating": true,
      "mixedSessions": true,
      "registryNotifications": true,
      "bottomOnly": false,
      "rpcCalls": 0,
      "modelCalls": 0,
      "implementationBasis": "provider src/client/service.ts and src/client/shell/state.ts",
      "hostUi": "fixture-only; not rendered",
      "hostActivation": "not-tested-by-this-check"
    }
  },
  "peers": {
    "default": "ERESOLVE",
    "legacyPeerDeps": true,
    "overrides": false,
    "conflict": [
      "@deepseek-ai/cordis",
      "^4.3.0",
      "dsh-better-sidebar@0.37.0"
    ],
    "pinnedCliPeers": 19,
    "enginesDsh": ">=0.4.0-rc.1 <0.5.0",
    "agentPeer": "^0.4.0-rc.1"
  },
  "client": {
    "version": "0.37.0",
    "meshV2Tab": false,
    "tabIds": [
      "atn-network",
      "cce-mesh",
      "vaf-control-plane",
      "dsh-atn:mesh"
    ],
    "rpcCalls": 0,
    "disposed": true,
    "networkAttempts": 0,
    "modelCalls": 0,
    "outsideWrites": 0,
    "loopbackServers": 0,
    "listening": 0,
    "remaining": []
  },
  "default": {
    "runtime": "0.4.1-alpha.1",
    "started": [
      "@deepseek-ai/dsh-base",
      "@deepseek-ai/dsh-web-app",
      "dsh-better-sidebar",
      "dsh-atn"
    ],
    "skipped": [],
    "enabledEntries": 218,
    "inactiveEntries": [],
    "fibers": [
      {
        "id": "better-sidebar",
        "state": 2,
        "disabled": false
      },
      {
        "id": "atn",
        "state": 2,
        "disabled": false
      },
      {
        "id": "preset-atn",
        "state": 2,
        "disabled": false
      },
      {
        "id": "cce",
        "state": 2,
        "disabled": false
      },
      {
        "id": "preset-cce",
        "state": 2,
        "disabled": false
      },
      {
        "id": "vaf",
        "state": 2,
        "disabled": false
      },
      {
        "id": "preset-vaf",
        "state": 2,
        "disabled": false
      }
    ],
    "presets": [
      "atn",
      "cce",
      "vaf"
    ],
    "broken": [],
    "offered": [
      "atn",
      "cce",
      "vaf"
    ],
    "projections": [],
    "endpoints": [],
    "networkAttempts": 0,
    "modelCalls": 0,
    "outsideWrites": 0,
    "loopbackServers": 1,
    "listening": 0,
    "remaining": []
  },
  "enabled": {
    "runtime": "0.4.1-alpha.1",
    "started": [
      "@deepseek-ai/dsh-base",
      "@deepseek-ai/dsh-web-app",
      "dsh-better-sidebar",
      "dsh-atn"
    ],
    "skipped": [],
    "enabledEntries": 218,
    "inactiveEntries": [],
    "fibers": [
      {
        "id": "better-sidebar",
        "state": 2,
        "disabled": false
      },
      {
        "id": "atn",
        "state": 2,
        "disabled": false
      },
      {
        "id": "preset-atn",
        "state": 2,
        "disabled": false
      },
      {
        "id": "cce",
        "state": 2,
        "disabled": false
      },
      {
        "id": "preset-cce",
        "state": 2,
        "disabled": false
      },
      {
        "id": "vaf",
        "state": 2,
        "disabled": false
      },
      {
        "id": "preset-vaf",
        "state": 2,
        "disabled": false
      }
    ],
    "presets": [
      "atn",
      "cce",
      "vaf",
      "mesh-v2",
      "atn-mesh"
    ],
    "broken": [],
    "offered": [
      "atn",
      "cce",
      "vaf",
      "mesh-v2"
    ],
    "projections": [
      "dsh-atn:mesh-v2"
    ],
    "endpoints": [
      "dsh-atn/getSnapshot",
      "dsh-atn/executeControl",
      "dsh-atn/subscribe",
      "dsh-atn/mesh-v2"
    ],
    "networkAttempts": 0,
    "modelCalls": 0,
    "outsideWrites": 0,
    "loopbackServers": 1,
    "listening": 0,
    "remaining": []
  }
}
```
