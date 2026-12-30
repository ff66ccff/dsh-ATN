Status: draft (2026-12-25)

# Mesh 独立协议套件验收记录

[协议套件](../../../conformance/mesh/README.md)在内存参考适配器上通过 21/21 项，30 个定向故障均被对应检查识别。此结果只验证测试工具和合成样本。T1、T2、T3 的 7 个宿主红灯仍可复现，生产启用条件未满足。

## 交接与范围

工作树 `E:\dsh-ATN-conformance`，分支 `feat/mesh-conformance`，起点 `03eef82e2b7f092a903d53c10782067fb73c2c0c`。接手时远端没有同名分支，本地有未跟踪的 `index.mjs`、`cli.mjs`、`bad-adapter.mjs`。保留这三份文件作为第一轮红灯。按 UTC 记日，Windows 上使用 Node 24.19.0、npm 11.17.0。复用已有依赖，根项目 DSH agent 为 `0.2.3-alpha.4`，独立集成夹具为 `0.4.0-alpha.1`。

新增包入口 `dsh-atn/conformance/mesh`。运行器、类型和示例适配器随原有 `conformance` 目录打包，无需导入 `src`、`lib`、测试夹具或 DSH。复用开板三命令草案，未修改插件运行时、DSH 核心、原有测试期望、历史报告、归档或依赖锁。

## 红绿记录

| 阶段 | 提交 | 实测 |
| --- | --- | --- |
| 交接红灯 | `34e12d5` | CLI 运行全放行适配器，15/15 项行为断言失败，退出 1 |
| 首次绿灯 | `b5e019a` | 内存适配器通过 15/15，集成测试通过 2/2，类型检查通过 |
| 定向故障红灯 | `bd21898` | 集成测试 14 通过、12 失败。各漏检适配器均能通过原 15 项 |
| 扩展检查红灯 | `a6ae45f` | 内存适配器通过 20/21，带目的地址的邀请被错误接受 |
| 参数校验绿灯 | `e1d46af` | 21/21 项通过，集成测试通过 26/26，含 24 个故障 |
| 审查红灯 | `4e4c5c9` | 26 通过、4 失败。拒绝正文、跨工作区观察泄露、恢复时重复激活及过期认领均漏检 |
| 审查绿灯 | `a3444c3` | 30/30 通过。比较不同工作区的可见结果和轨迹，并复验实际激活、任务状态与版本 |
| 并发与恢复红灯 | `c41e0b3` | 30 通过、3 失败。拒绝夹带收件 ID、先查回执才能去重、一方抛错后提前清理 |
| 最终代码 | `aadc75e` | 33/33 通过。两个并发操作均结束后才清理，分别测试重启后直接重试和先查询再重试 |

## 复跑

在工作树根目录分别执行。第三条是负对照，预期退出 1。全量测试失败会短路客户端阶段，需单列客户端结果。

```powershell
node conformance/mesh/cli.mjs --list
node conformance/mesh/cli.mjs conformance/mesh/reference-adapter.mjs
node conformance/mesh/cli.mjs conformance/mesh/bad-adapter.mjs
node --import tsx/esm --test tests/integration/mesh-conformance.test.ts
node --import tsx/esm --test tests/integration/custody-conformance.test.ts tests/integration/cce/conformance.test.ts tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts tests/integration/mesh-conformance.test.ts
npm run typecheck
npm test
npm run test:client
npm run build
git diff --check 03eef82..HEAD
```

| 验证 | 通过 | 失败 | 跳过 | 退出码 |
| --- | ---: | ---: | ---: | ---: |
| CLI 参考适配器 | 21 | 0 | 0 | 0 |
| CLI 全放行负对照 | 0 | 21 | 0 | 1 |
| Mesh 集成测试 | 33 | 0 | 0 | 0 |
| 含 Mesh 的五文件保护组 | 68 | 0 | 0 | 0 |
| 基线全量测试，1434 项 | 1421 | 10 | 3 | 1 |
| 最终全量测试，1467 项 | 1454 | 10 | 3 | 1 |
| 单独客户端，145 项 | 143 | 0 | 2 | 0 |

两轮全量失败用例逐名一致。T1 整轮拒绝 3 项，T2 拒绝副作用、冷恢复撤权和历史再送 3 项，T3 迟到唤醒 1 项。另 3 项为声明审计，工作副本的 `claims-audit.md` 为 CRLF，读取正则要求 LF。全量跳过历史归档 1 项和 Python 导入超时 2 项。最后一轮设置了 `PYTHONDONTWRITEBYTECODE=1`，显式指定系统 Python 并将临时目录放在本工作树。既有 SWE-bench 测试仍会自动探测硬编码的主树虚拟环境路径，最终各候选均超时。客户端跳过两项依赖 Sidebar 0.36 源码目录的测试。

`npm run typecheck`、`npm run build` 和四个模块的 `node --check` 均退出 0。通过 `npm pack --ignore-scripts --json --pack-destination <新目录>` 生成 tarball，只将包清单和 `conformance/mesh` 七个文件提取到临时消费者的 `node_modules/dsh-atn`。消费者以严格 NodeNext 模式检查公开类型，按包名导入后通过 21 项。包内 CLI 正负对照分别退出 0 和 1。未执行完整依赖安装或发布。

## 两个审查视角与边界

**规格与架构。** [测试](../../../tests/integration/mesh-conformance.test.ts)从公开协议端口注入故障，按检查名称断言。正例覆盖查询、打开、邀请、发信、建板任务、认领和释放。拒绝不应改变业务快照。收到指针、成功打开或转发均不能据此推断采纳。无独立采纳命令，本套件不判定模型是否理解或采纳。受众不足的对外拒绝码在[安全模型](safety-privacy-model.md)中仍待定，探针允许 `unavailable` 或 `evidence-not-owned`，不据此批准生产接口。

**状态与可靠性。** 比较原生效果所对应的观察值、顺序、计数和预算。检查稳定键重放、代次变化、取消、工作区、未知回执和预留结算。并发测试覆盖重叠调用及同步抛错。观察面由适配器提供，接入方须独立采集事实并为外部 I/O 设置期限。参考适配器只在内存中换代，未证明真实进程崩溃后的持久性、墙钟侧信道安全、宿主整轮原子拒绝、全入口停止屏障或提供方实际计费。未接入真实 DSH 适配器，未运行真实 Profile、Web 挂载或付费模型。
