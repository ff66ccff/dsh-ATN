Status: draft (2026-12-26)

# Desktop Flash 复测与有界客户端

2026-12-26，主线现场从 `60e3710` 继续。生产 Mesh 保持关闭；真实 Flash 成功输出、usage、N/P/M benchmark 和 T6 收益均未取得。

## 配额复测

使用 Desktop 自带 Electron 运行时以 Node `v24.22.3` 启动隔离的 `desktop-flash` Profile，沿用 [既有验证脚本](../../../experiments/desktop-flash-runtime-validation.mjs) 和 scratch HOME。结果写入新文件 [desktop-flash-runtime-validation-20261226T0904Z.json](../../../experiments/results/desktop-flash-runtime-validation-20261226T0904Z.json)，旧报告未改。

- 运行时仍将请求路由 `dsh-opencode-go/deepseek-v4.1-flash` 映射为 `dsh-opencode-free/deepseek-v4.1-flash-free`。
- 只发出一次无工具、无重试、`maxTokens=32` 的请求；流只给出 `finish/error`，错误为 `FREE_QUOTA`、status 429。
- 响应字符数为 0，没有文本、usage 或费用事实。已挂载 `dsh-atn@1.0.0-alpha.1` 与 `dsh-opencode-go`。
- 源 Desktop Profile 前后均为 12 个文件、SHA-256 `22912fcc…`。验证只由 DSH 凭据服务取用凭据，报告未读取或保存凭据值。

这次阴性结果只说明该时刻别名路由仍拒绝配额；不能判断真实路由是否可用，也不能作付费或订阅账单结论。

## 适配器边界

红灯 `b2a510f` 先固定 [Desktop Flash 客户端测试](../../../tests/unit/mesh/desktop-flash-client.test.ts)，当时因实现不存在失败。绿灯 `6e6b221` 增加 [desktop-flash-client.ts](../../../experiments/mesh/desktop-flash-client.ts)：

- `resolveDesktopFlashRoute` 只接受运行时明确列出的原路由或已观测到的 `dsh-opencode-free` 别名；两者并存时选原路由，均不存在时拒绝。别名身份原样返回，不能当作精确原路由。
- `createDesktopFlashClient` 每次只执行一次 `prepareCall` 与一次无工具的 `stream`，核对实际 provider、model、输出上限和冻结逻辑路由。provider 错误、缺少终止原因、工具调用终止、异常均返回失败，不切换路由、不自动重试。
- 文本只累计 `text-delta`；原始 usage 交回现有 runner 的严格 DSH usage 映射。名义成功但无 usage 会降为失败并由 runner 按 `unknown-usage` 停止，不会变成零成本成功；流失败前已计量的 usage 仍保留。
- `quote` 只登记请求的输入、输出 token 上界；离线测试不声称 provider 已遵守该上界，实际 usage 超过上界仍由 runner 的 `bound-exceeded` 路径拒绝。

该客户端已通过类型约束接入 `FlashCompareClient`。尚未有调用方把它接到真实 `runProfile` 的会话创建、冻结 Flash manifest 的 solo-one 调度、Native Team N 或 benchmark-only M/C3；因此当前没有新的真实成绩。

## 验证与后续

- 定向 Flash 相关测试 17/17 通过：Desktop 客户端、runner/usage、cost ledger。
- `npm run typecheck`、`npm run build`、`git diff --check` 通过；未重跑完整 `npm test`，也不覆盖已知宿主红灯。
- 下一步是在独立 Desktop 入口中注入真实 `LlmRuntime` 与 `createUserMessage`，先实现并离线核验冻结 manifest 的单格/有界 solo-one，再等待额度恢复做真实派发；真实 N 与 M/C3 仍需各自宿主接入和隐藏判分，不能用此适配器替代。
