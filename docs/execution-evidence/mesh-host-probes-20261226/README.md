# DSH 宿主契约离线探针 · 2026-12-26

**生产 Mesh 保持关闭。** 对照[宿主需求草案](../../specs/autonomous-mesh/dsh-host-requirements.md)，P0/P1 共 11 项，6 项出现反例，5 项仅局部对照通过。完整需求为 `pass` 0、`fail` 6、`blocked` 0、`unverified` 5，跳过 0。可选 H12 未测。

[原始矩阵 report.json](report.json) 由代码提交 `4ff1e0b0628ce6030949b936b2931173b48911bc` 的[探针脚本](../../../scripts/probe-mesh-host.mjs)生成。每行含单项命令、版本、入口、所在层、事件、证据、判据说明和适用范围。单独执行 11 条命令，逐项的需求状态、探针状态和版本与整表一致。

## 运行条件

Windows，Node `v24.19.0`，npm `11.17.0`，tsx `4.23.15`，TypeScript `5.9.3`。使用本地已安装的独立夹具 DSH `0.4.0-alpha.1`、Cordis `4.2.2-alpha.3`。[夹具锁文件](../../../tests/integration/mesh/package-lock.json)按 LF 规范化后的 SHA-256 为 `706c469b3f61d6b410b60b3a877fff9005b95f587aa1cb429f5bec4be20b5ad3`。核对了锁中必需包的安装位置和版本，未重新安装依赖。

每个需求单独启动进程。真实 DSH 组件使用临时目录、进程内 spawn、脚本模型和合成材料。RPC 使用进程内分派。未连接真实账户、网络、凭据或模型。上游原型未运行，`upstreamPrototype` 为 `unverified`。未验证真实登录、真实 Profile、Sidebar 或 T6 benchmark。

## 结果

`status` 表示被测组合对完整需求的结论。`probeStatus` 仅表示下表中的局部断言。原生队列未安装保管策略，H01/H02 记录该配置与草案的差距。适配器结果包含插件和夹具策略的影响，不能单独归责于宿主。下表中 # 后是各自 Session 的真实序号，长 ID 只列前八位。不同会话的序号不可比较，回调计数仅说明本进程内的先后。

| 需求 | 需求 / 探针 | 入口层 | 事件与证据 | 仍缺的证明 |
|---|---|---|---|---|
| P0 H01 整轮原子性 | fail / fail | DSH | root 从 #18 增至 #27。提供方首块前磁盘已到 #22，已认领 1 次、开 1 步并投递 1 次。已读对照也投递 1 次 | 私有认领及联合提交 |
| P0 H02 流与工具 | fail / fail | DSH | root #23 助手消息、#24 工具调用、#25 结果。普通监听器见 9 块、11 帧，工具派发 1 次 | 私有收集、畸形批次和诊断隔离 |
| P0 H03 工作区绑定 | unverified / pass | DSH | first、second 各 #0 入箱。同目录两个工作区可区分，重复挂接被拒，解除后可重绑 | 子树和提交时的绑定失效 |
| P0 H04 撤权与受理 | fail / fail | Mesh 适配器 | A 第二次激活时撤权。本地回调顺序为 74 撤权、75 入箱。B `cbda6858` 发给 A `2ed39cb3` 的入箱为 A #15，通知 1 次且消息 ID 一致 | 授权信号传播、私有提交屏障和其他并发交错 |
| P0 H05 历史再授权 | fail / fail | Mesh 适配器 | `68dd6bca` #19 读取后撤权，#23、#30 记录两次尝试。中间件两次看到旧正文并阻断，提供方请求 0 次 | 组装前授权、摘要和冷恢复 |
| P0 H06 全树限额 | unverified / pass | Mesh 适配器 | 最后一槽 2 争 1，1 次明确限额拒绝。两名子级各 #5 开步并正常结束。根在 #5、#16 开步，共派发 4 次，子级 2、根 2 | 只限制子级槽位。未验证全树请求、token、重试、辅助路由和期限硬限额 |
| P0 H07 停树 | fail / fail | Mesh 适配器 | 排空后仅保留结算，未加入新输入。再次唤醒新增 root #2–11 和 1 次请求 | 持久关闭、跨重启和多根并发 |
| P0 H08 本机登录 | unverified / pass | 夹具 RPC | 纯 RPC 无 Session 事件。获准联系人 1 条，模拟远程、API、读者、未绑定和旧登录被拒，撤权后材料隐藏 | 连接来源和登录代次由夹具提供 |
| P0 H09 查看者过滤 | fail / fail | DSH | selected #1 任务、#2 关板。游标 #13 分 3 页，历史、重放、follow 首帧及投影仍含标记。撤销访问后旧游标被拒，刷新新增请求 0 次 | 活跃订阅撤权和迁移缓存 |
| P1 H10 幂等身份 | unverified / pass | Mesh 适配器 | B `0f79ebe9` 同键 3 次，前两次同回执，改载荷冲突。A `4d32ad7b` 仅 #11 受理，通知 1 次且 ID 一致 | 跨进程身份、并发重放和持久去重 |
| P1 H11 受理与持久确认 | unverified / pass | DSH | 注入一次 flush 失败，返回未确认。root #1 有 1 条任务，内存可见 1 条，后续成功 flush 后 JSONL 有 1 条 | 失败当刻的持久性、崩溃及对账 |

H04/H10 分别从 `session/event` 和 `agent/inbox/inserted` 计数，按消息 ID 核对。`acceptedFrom` 标在真实接收方的目标插入事件上。H05 要求读后有续请求和排队复查，分别核对阻断与物理派发。H06 只计明确的 `limit reached` 拒绝，所有竞争者都须有可解释的结果，结算后按请求归属核对计数。未到达对照条件或工作进程异常时，探针不能记为通过。

## 离线复查

在仓库根目录执行。生成新报告时使用新的输出位置，保留此快照。

```powershell
node scripts/probe-mesh-host.mjs
node scripts/probe-mesh-host.mjs --id H04
node scripts/probe-mesh-host.mjs --verify docs/execution-evidence/mesh-host-probes-20261226/report.json
node --test tests/unit/mesh-host-probes.test.mjs
node --import tsx/esm --test --test-concurrency=1 --test-reporter=spec "tests/integration/mesh/*.test.ts"
npm run typecheck
npm run build
git diff --check 2a13450...HEAD
```

- 整表退出 1。单项出现反例退出 1，只有部分证据或受阻退出 2。缺失、版本不符或越界的独立依赖记为 `blocked`。没有整项通过的路径。报告不接受跳过标记冒充执行证据。
- `--verify` 退出 0，只验证 v2 结构、锁文件摘要和证据一致性，不能证明数据来源或宿主合规。将 H04 的 #15 改成邀请事件 #2 的副本被拒，退出 2。v1 缺失这些证据，须重新实测。
- [报告契约测试](../../../tests/unit/mesh-host-probes.test.mjs) 4/4，0 跳过。类型检查、生产构建、差异空白检查均通过。
- 完整 Mesh 夹具在上述代码提交上连续两次均为 65/74，失败 9，跳过 0，退出 1。T1 为 1/4，T2 为 22/24，T3 为 7/8，T4 为 15/18，T5 为 20/20。失败包括 T1 三种未读响应，T2 未读发送的整轮副作用与冷恢复撤权后入箱，T3 排空后再次唤醒，T4 异步查人后追加、关板投影及缓存、关板后模型和恢复历史重放。T2 适配器的提供方拦截测试通过，H05 的中间件仍看到了正文。
- **另有一条间歇性红灯。** 早一轮为 64/74，多出[父级结算用例](../../../tests/integration/mesh/recovery.test.ts#L68-L71)。用下列命令独立复跑 8 次，其中 1 次失败。另直接运行 `play` 的 `settlement-body` 场景 12 次，均未触发撤权，7 次看到携正文的 C → A 结算，5 次未观察到该结算。此用例的通过不能证明撤权后正文受到保护，未改其期望或历史报告。

```powershell
node --import tsx/esm --test --test-name-pattern="parent settlement" tests/integration/mesh/recovery.test.ts
```

## 待处理项（pending）

- `pending` 修复并复验上表 6 个反例、完整夹具的 9 个持续红灯。两组观察有重叠，不能相加。另需在父级结算场景明确触发撤权、确认结算可观察后再判定。
- `pending` 补齐 H03、H06、H08、H10、H11 的完整宿主证据。上游原型、可选 H12、真实登录与模型验证均留待独立验收。
