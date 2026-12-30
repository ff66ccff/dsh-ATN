Status: draft (2026-12-30)

# Clean-Slate v3 D3 SQLite WAL 权威存储验证报告

在 `feat/sota-v3-d3-store` 上，从 `8240500` 合并蓝图 `5802d9c`，合并提交为 `21dd508`。本报告验证到 `67b73d8`。D3 定向测试通过 20/20，其中单元测试 15 项，独立磁盘集成测试 5 项。结论限于本机单库与合成数据。

## 实现与宿主对接

- `src/mesh/v3/store.ts` 导出 `AuthorityStore` 和结构类型。基线尚无 D1 的 `contracts.ts`。D3 只使用现有 Zod 和 Node 内置模块，未改包清单、锁文件或注册入口。
- `new AuthorityStore(file, { authorize, now? })` 以一个宿主库覆盖所有运行。七组记录落在 12 张表。每次变更都在同步 `BEGIN IMMEDIATE` 内更新权威状态、修订与事件。授权回调只做可信宿主的本地同步判断。网络、模型、会话刷盘与实际写入均在事务外执行。
- `createRun` 冻结目标、基线、策略与预算，初始 epoch 和 rev 均为 1。`reviseCriteria` 保留旧版本，存在认领时拒绝修改。`addWork` 和 `addDependency` 校验修订及依赖图。宿主提供同一仓库的规范 `repoKey`、完整物理路径别名、独占逻辑资源和截止时间。D3 对路径大小写、分隔符、祖先和通配前缀保守判冲。
- `admitPlan(runId, plan, expectedRev, expectedEpoch, opId)` 按组重验工作修订和范围。宿主须核准 `max` 与 `unheldMandatoryTail` 的三个维度。成功一次提交认领、预留、租约、意图、初始回执及事件。重复操作按运行和完整计划比对，同内容返回当前记录，异内容抛出 `op-id-conflict`。重新认领使用新的操作 ID。
- D5 在会话刷盘后调用 `markDispatching`，通过授权回调核对持久化的 `opId`。D4 在执行前调用 `assertLease` 复核整组租约，另行核对实际根目录和写目标。租约到期仍排斥冲突资源。执行器排空后由宿主调用 `confirmDrained`，后续申请取得更高的 fence。
- `settleAttempt` 按尝试与终值去重，迟到材料隔离且保留计费。超出预留的终值会被拒绝并保留预留，需由宿主转入未知状态后对账。只有获准的独立验收器可通过 `recordVerdict` 推进证据。`invalidateArtifact` 追加事件并使受影响的下游修订失效。`recordReceipt` 按序记录接收方已读和确认。
- 宿主取得独占恢复权后，在重新调度前执行 `recoverInterrupted`。它将遗留的 reserved 和 dispatching 转为 unknown。仅打开连接不会判定其他写者失联。`markUnknown` 冻结占款与执行权，`reconcileUnknown` 需要授权及审计引用。`releaseHold` 仅适用于未派发的 reserved。停止时递增 epoch，待对账为 unresolved，待结算或排空为 stopping，全部完成后为 stopped。
- 对外仅使用 `readAuthorizedEventsSince` 的受权投影。宿主从当前连接确定 scopeId、授权代次和受众。游标绑定运行及视图，每帧的 rev 只计可见事件，控制写入用的权威 rev 由宿主另行核对。内部读取接口只供可信宿主使用。

## 红绿记录

| 提交 | 观察结果 |
| --- | --- |
| `caf8f1f` | 两个测试文件在实现前均因缺少 store.ts 报 ERR_MODULE_NOT_FOUND，退出码 1。 |
| `cd62f35` | 初跑 14/16，修正依赖插入的占位符后 15/16。最后一项将同 ID 重放与新 ID 认领分开断言，分别验证返回已释放记录和拒绝新认领。16/16 通过。 |
| `0247210` | 追加四个失败用例，16/20 通过。复现多级证据失效、历史失败版本误重开工作、派发授权缺少操作 ID、摘要空白被归一化。 |
| `67b73d8` | 传递失效同时保留历史判决，防止旧失败候选重开工作，派发授权绑定操作 ID，保留原始摘要。20/20 通过。 |

## 环境与复验

本机 Node v24.19.0，SQLite 3.53.3。该 Node 低于包声明的 `^24.22.3 || >=26.13.1`。本轮未在声明范围内的其他 Node 版本上复跑。

| 命令或检查 | 实测结果 |
| --- | --- |
| `node -e "import('node:sqlite').then(m=>console.log(Object.keys(m)))"` | 退出 0，导出 DatabaseSync、Session、StatementSync、backup、constants、default。 |
| `npm ci --ignore-scripts --loglevel=error` | 退出 0，新增 187 个包，审计 188 个包。 |
| `npm run typecheck` | 基线及最终均退出 0，主项目与客户端测试配置通过。 |
| `node --import tsx/esm --test tests/unit/mesh/v3/store.test.ts tests/integration/mesh/v3/store-crash-recovery.test.ts` | 最终退出 0，20 通过，0 失败，0 取消，0 跳过，0 待办，1284.5603 ms。 |
| `node --import tsx/esm --test tests/integration/mesh/v3/store-crash-recovery.test.ts` | 另行连续复跑三次，每次 5/5 通过，均退出 0。 |
| `node --import tsx/esm --test "tests/unit/mesh/kernel/*.test.ts"` | 基线及最终均 26/26 通过。 |
| `node node_modules/typescript/bin/tsc -p tsconfig.build.json --noEmit` | 退出 0，生产配置类型检查通过。 |
| 独立临时磁盘库的同连接 PRAGMA 抽查 | journal_mode=wal、synchronous=2（FULL）、foreign_keys=1、busy_timeout=5000，integrity_check=ok，foreign_key_check 返回 0 行。内存单测库的 journal_mode 为 memory。 |

`tests/unit/mesh/v3/store.test.ts` 覆盖三维额度边界、分组认领与租约、幂等与重复结算、版本化 DAG、判决与失效、停止、对账及授权游标。`tests/integration/mesh/v3/store-crash-recovery.test.ts` 让两个子进程从同一修订竞争同一工作或剩余额度。另在 dispatching 与 unknown 两个点强制终止子进程，检查 WAL 文件、重开隔离、对账和再次重开。事件插入故障由 SQLite 触发器注入，验证认领、额度、租约、发件箱、回执和运行修订一起回滚。

## 验收边界

本轮没有执行全仓测试、生产打包、真实 Profile 或供应商请求。进程强制终止覆盖应用崩溃，不覆盖整机断电。文件系统别名枚举、会话刷盘证明、实际排空、可信计费和连接授权仍由宿主提供。未验证 D1、D4、D5 或侧栏的联调，也未建立跨 SQLite、Git、会话和供应商的分布式原子性。
