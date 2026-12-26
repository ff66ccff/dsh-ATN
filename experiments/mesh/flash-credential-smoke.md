# DeepSeek Flash 单请求烟测记录

2026-12-26 UTC，基线 `80fa7a1`，状态 **blocked**。运行环境的自动审批审查在推理子进程启动前拒绝了向该进程临时传入凭据并执行一次受限请求的命令，返回 `blocked by policy`。已停止，没有重试、账号切换或其他模型调用。

| 检查项 | 实测 |
|---|---|
| DPAPI 可解密 | `true` |
| 目录检查时间 | 2026-12-26T07:33:06.896Z |
| 目录来源 | `experiments/provider.ts` 的 `discoverPilotModels()`，独立 DSH_HOME，无凭据，实时目录 |
| 路由 | `dsh-opencode-go` 0.5.4 |
| 目标模型 | `deepseek-v4.1-flash` |
| 目录可见 | `true` |
| 目录协议 | `openai-completions` |
| 模型推理 POST | 0 |
| 推理结果、HTTP 状态、token 用量、延迟 | 均为 `null`，没有发出请求 |

目录参考价按每百万 token 的美元数记录。输入 0.15，输出 0.60，缓存读取 0.003，缓存写入 0。该快照无法验证订阅实际扣费、账号权限、可用额度或推理可用性。计划的 32 token 输出上限没有执行。未运行 benchmark。
