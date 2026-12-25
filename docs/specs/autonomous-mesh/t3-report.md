Status: draft (2026-12-25)

# T3 全树邀请限额与停止

**插件入口的 7 项测试通过，宿主停止屏障仍为红灯。** 在同一个运行实例内，确定未受理的邀请可以退还槽位和启动额度，同时保留操作键与原文的绑定。子代理清空后，迟到的 `root.wake()` 仍使根发出 1 次模型请求、写入 10 条事件。[T3 验收项](tasks.md) 保持开放，生产 Mesh 继续关闭。

## 提交与复现

分支 `feat/mesh-t3`。报告按 UTC 记日，验证机本地为 2026-12-26（UTC+08）。Windows 10.0.26100、PowerShell 7.7.0、Node 24.19.0、npm 11.17.0。项目根的 DSH subagent 为 `0.2.3-alpha.4`，[独立夹具](../../../tests/integration/mesh/package.json) 使用 DSH `0.4.0-alpha.1` 与 Cordis `4.2.2-alpha.3`，锁文件 Git 对象为 `596883e68c14cd96075f2cf6e28b47bc54eb991c`。夹具运行原生子代理、收件箱与持久化服务，模型由本地脚本提供。

| 阶段 | 提交 | 证据 |
|---|---|---|
| 首轮红灯 | `d1fa18cb36cd153e9375529e05b2d7e0493cca83` | 据提交记录，Node 24.24.0 下出现超额派生、重放新增子代理、停止后仍受理和迟到唤醒 4 项失败。 |
| 首轮插件绿灯 | `b68ead88ffc216d560bedc22b6d05c35659c19a2` | 据提交记录，原 3 项限额测试通过，原生唤醒仍失败。 |
| 预留与正文红灯 | `b0b03b148670bc612d8118cbb5d079680b935a2a` | 本次复跑 7 项，4 通过、3 失败。调用方取消、原生深度拒绝后，下次合法邀请均为 `rejected`。收件箱出现 `Changed after submission.`。 |
| 补充撞键红灯 | `42356820fb67ac0db2fc538d0eda9b75136b5ed0` | 加强两个原有拒绝用例，保留额度断言。该提交配套的旧运行时复跑仍为 4 通过、3 失败。 |
| 本轮插件绿灯 | `06451e91c9db00fed8874995a6b14206f587eee5` | 同一组加强后的 7 项全部通过，宿主停止用例单独失败。 |

两份红灯快照均从 Git 提取原始运行时、测试和夹具，复用独立测试包的依赖，运行下方第一条命令，退出码均为 1。另用加强后的断言检查交接时**未提交**的实现，得到 5 通过、2 失败。该实现退还预留时删除操作键，取消后同键换文得到 `fulfilled`，深度拒绝后同键换文使原生调用累计达到 3 次，预期 2 次。最终实现将启动计数与键表分开。

## 验证命令与输出

在工作树根目录执行。直接运行 `node --test tests/integration/mesh/limits.test.ts` 退出 1，Node 的 strip-only 模式无法解析构造函数参数属性，报 `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`。该次没有执行行为断言。以下测试使用仓库配置的 `tsx/esm`。

```powershell
node --import tsx/esm --test tests/integration/mesh/limits.test.ts
node --import tsx/esm --test tests/integration/mesh/stop.test.ts
node --import tsx/esm --test --test-name-pattern="native control" tests/integration/mesh/peers.test.ts tests/integration/mesh/recovery.test.ts
node --import tsx/esm --test tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts
npm run typecheck
git diff --check b0b03b1..06451e9
```

| 检查 | tests | pass | fail | skipped | 退出码 |
|---|---:|---:|---:|---:|---:|
| [T3 限额与重放](../../../tests/integration/mesh/limits.test.ts) | 7 | 7 | 0 | 0 | 0 |
| [T3 原生停止](../../../tests/integration/mesh/stop.test.ts) | 1 | 0 | 1 | 0 | 1 |
| T2 原生对照，按名称筛选 | 3 | 3 | 0 | 0 | 0 |
| 旧固定上下文与信息边界 | 29 | 29 | 0 | 0 | 0 |
| TypeScript 主项目及客户端测试 | — | — | — | — | 0 |
| Git 差异检查 | — | — | — | — | 0 |

## 插件可保证的范围

[运行时](../../../src/mesh/runtime.ts) 要求每个活根和 run 共用一个实例，宿主提供可信操作键、根归属、限额、停止信号和拒绝判定。以下结果只覆盖经该实例进入的请求。

- 根和后代争最后一个槽位时只有一个成功，实测峰值 2。并发同键请求共用一次激活，子代理结束释放槽位，累计启动 3 次后拒绝新邀请。
- 提交时复制邀请内容，用同一份快照比对输入并派发给 DSH。调用方随后改写文本块，原生收件箱仍收到 `Check original.`。已登记的键换正文会在派发前被拒绝。
- 派发前取消或宿主确认未受理时，退还槽位和启动额度。失败结果仍与原键绑定，新键能继续使用额度。实测覆盖 `DEPTH_EXCEEDED`。夹具也识别 `ACTIVATION_LIMIT_REACHED`，本次未直接触发该分支。
- 真实收件后注入丢回执异常，同键重试没有新增激活、收件、模型请求或事件。未知结果继续占用预留，插件不会自动重发，也无法自行确认何时可以回收。
- 根停止信号封锁受控的邀请、打开与发送，已受理子代理按 `aborted` 结算一次。`drained` 只表示后代清理调用完成。

## 宿主红灯与未验证项

[原生停止断言](../../../tests/integration/mesh/stop.test.ts#L51) 独立于插件。保留收件箱取消根、等待后代清理后，运行槽位为 0，根仍有一条子代理结算通知。没有新用户输入，迟到的 `wake()` 使根消费通知。断言要求请求和事件均为空，实际输出如下。

```text
actual: { requests: [ 'root' ], events: [ 'turn/start', 'agent/inbox/spliced', 'step/start', 'system/message', 'user/message', 'request/header', 'request/context', 'assistant/message', 'step/end', 'turn/end' ] }
expected: { requests: [], events: [] }
```

宿主须封锁所有唤醒与派发入口，持久识别已停止的 run，并在实际受理点原子核对授权、停止位、操作键与预算。跨重启去重和未知回执核销仍依赖可信的持久受理证据。[T1 整轮原子拒绝](t1-admission.md) 与 [T2 冷恢复、撤权及拒绝副作用](t2-report.md) 沿用既有红灯记录，本次未重跑这些负例。

本轮未验证跨进程恢复、永久丢回执时的有界等待、降配与辅助模型调用的全树计量、全部新出口或真实 Profile。失败键在活实例内保留，记录数可能随不同拒绝键增加，未做内存压力测试。未跑全量测试、构建或客户端运行时测试。
