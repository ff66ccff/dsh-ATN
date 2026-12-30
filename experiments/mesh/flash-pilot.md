# DeepSeek Flash 单请求探索

[入口](flash-pilot.ts) 在独立进程中新建 Cordis 与 DSH LlmRuntime，挂载锁定的 `dsh-opencode-go@0.5.4`。目标为 `dsh-opencode-go/deepseek-v4.1-flash`。它只验证提供方、一次最小的面板判断和用量链路。没有运行 Agent Loop、原生 Team、Mesh 或 T6 留出评估。

## 2026-12-26 本机检查

- 07:28:02 UTC 用全新临时 DSH_HOME 和插件的 `OpencodeGoCatalog.snapshot(true)` 只读 GET。返回 `live=true`，精确 ID 可见，协议为 `openai-completions`。插件目录每百万 token 的美元参考价为普通输入 0.15、输出 0.60、缓存读 0.003、缓存写 0。仅记录该时点目录字段，无订阅账单推断。
- 07:32:45 UTC 隔离进程缺少 `OPENCODE_API_KEY`，入口返回 `blocked / missing-credential`。真实派发 0 次，用量、费用和评分均未知。未读取日用 Profile，未换账号或重试。离线测试中的响应与用量来自本地夹具。

## 复核

在仓库根目录执行。离线测试的 DSH 适配器覆盖目录失败、近似 ID、重试策略、异常和用量缺失。另用真实插件连接内存目录与 SSE，测试进程禁用套接字连接，并核对一次模拟 GET 和一次模拟 POST。

```powershell
node --import tsx/esm --test tests/unit/mesh/flash-pilot.test.ts
npm run typecheck
npm run build
git diff --check 80fa7a1
```

在本次授权的隔离启动环境已提供上述环境变量时，以下命令会尝试一次真实推理。不要把凭据写入命令、文件或报告。每次使用已存在的父目录和全新的输出子目录。

```powershell
$out = Join-Path $env:TEMP ('dsh-flash-result-' + [guid]::NewGuid())
node --import tsx/esm experiments/mesh/flash-pilot.ts --smoke --out $out
```

入口先独占创建结果目录，设置临时 DSH_HOME，结束时释放内核并清理临时目录。凭据缺失时不发网络请求。挂载后用插件的 `discoverModels` 强制刷新公开目录，拒绝非实时结果。插件内部可能对只读目录的传输错误再试一次。核对精确路由、输出上限和零重试策略后，最多调用一次 `prepareCall` 绑定的流。关闭账号切换、Free、工具、标题和其他辅助调用。没有直接 HTTP 推理路径。

固定题面和 SHA-256，工具数 0，请求数 1，输出上限 64 token，准备与推理共享 45 秒取消信号。没有独立的输入 token 硬上限。退出 0 表示判断正确且收到可用的输入和输出计数，退出 1 表示阻塞或失败，退出 2 表示参数、目录或初始化异常。保留原结果，不续跑失败格。

`result.json` 只留固定路由、限额、题面摘要、时点、状态、判断和数值用量。dispatched 是交给 DSH 的流调用数，不证明上游已计费。沿用 [normalizeUsage](../telemetry.ts)，普通输入与缓存读写分列，推理是输出子集。无法取得的字段与真实成本填 null，不保存原始提示、答复、推理、错误、请求头或凭据。

## 后续配对

另开实验，冻结同题同版本、共同只读工具、相同全树请求和 token 限额及超时。分别挂载官方 Team 和隔离 Mesh，登记各自实际工具、提示和宿主差异，以同一模型逐格新建根并交替先后。先用离线轨迹核验读取、拒绝、停止和账本，再单独授权实跑。当前单步结果不能比较协作收益或解除宿主安全阻塞。
