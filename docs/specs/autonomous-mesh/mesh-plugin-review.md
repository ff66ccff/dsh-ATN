Status: draft (2026-12-25)

# Mesh 插件核心功能与可靠性审查

**优先修复账本恢复。** 同一个实例用两笔合法小数费用生成的完整快照，原样交回恢复接口就会失败。另有普通提供者异常误分类、极大整数限额失真、重复读取误计和等待时间溢出。新增 [10 项回归测试](../../../tests/unit/mesh/plugin-review.test.ts)，5 项红灯，5 项对照通过。仅提交测试和本报告。

审查基线为 `origin/feat/autonomous-mesh` 的 `834bab237ff3611a8975e6f54687d12572df10ad`，测试提交为 `7b4f4a0e1c447a78205f939e6ef67d5933a79a09`。日期按 UTC。只验证普通功能、边界值和单写者下的状态顺序。分级按已观察的功能影响和适用条件，未推断已上线影响。

| 等级 | 本次判定 |
|---|---|
| P0 | 未观察到正常负载下不可逆的外部重复生效、已保存内容丢失或全局不可用。未接入实际投递服务 |
| P1 | 3 项。完整账本无法恢复、普通流错误类别改变、已接受的大整数配置无法兑现硬限额。前两项能用小输入复现，第三项有明确的数值门槛 |
| P2 | 2 项。特殊复合标签误计重复读取、极大有限等待时长使 JSON 报表类型改变。未发现它们改变主账本或投递次数 |

## Spec & Architecture

- [包导出表](../../../package.json#L14)、[根入口](../../../src/index.ts#L42)与 [Mesh 入口](../../../src/mesh/index.ts#L13)公开 `meterContext`、`measureTrace` 及相关类型。构建后通过包名 `dsh-atn` 自引用，两函数对一次“蓝🙂”读取均计 7 字节，报告一致。它们报告 UTF-8 字节，不提供 token 估计。
- [guard](../../../src/mesh/custody/guard.ts#L248)、[ReceiptJournal](../../../src/mesh/receipts.ts#L119) 和 [ResourceLedger](../../../src/mesh/ledger/index.ts#L328) 是源码模块导出。包根没有 `createCustodyGuard`、`meshLogExclusion`、`ReceiptJournal` 或 `ResourceLedger`，也没有对应 Mesh 子路径。下列模块测试直接调用各自 API，未将它们接入默认 preset。没有使用上游补丁。
- 按[规格 §4.4](spec.md#L150)分开核对资源预留、回执与实际生效。账本调用同步、快照由调用者持久化。回执使用[单写者的完整检查点](receipt-journal-report.md#L34)。本次没有把一次 `dispatch: true` 当作对端已收件，也没有将本地恢复归为跨进程事务。

## State, Security, Reliability & UX

### P1 · 两笔小数费用即可使完整账本无法恢复

[复现与对照](../../../tests/unit/mesh/plugin-review.test.ts#L14)在同一 tree、run、actor 下设置 `externalCost` 限额 1。预留两笔，再释放第一笔。所有其他维度为零。

| 预留顺序 | 快照 held | 按记录汇总的 held | 恢复结果 |
|---|---:|---:|---|
| 0.25、0.5 | 0.5 | 0.5 | 成功。结算第二笔报告成本 0.5，重复结算不再扣费 |
| 0.1、0.2 | 0.20000000000000004 | 0.2 | `LedgerError`，代码 `invalid-snapshot`，消息 `snapshot totals do not match reservations` |

[数值检查](../../../src/mesh/ledger/index.ts#L200)允许有限非负小数费用。[预留](../../../src/mesh/ledger/index.ts#L366)和[释放](../../../src/mesh/ledger/index.ts#L437)增减累计值。[恢复](../../../src/mesh/ledger/index.ts#L341)按[仍在途的记录](../../../src/mesh/ledger/index.ts#L526)重算，再严格比较序列化后的合计。两条求和路径的浮点舍入不同。构建产物上直接传快照和经 JSON 往返都失败，排除了文件截断。原始两条记录仍在，未证明数据丢失。

**建议** 确定费用精度和最小计量单位，使在线计算、分组汇总和恢复采用一致的精确表示。保留快照一致性检查。补充不同释放与结算顺序、全部释放后归零、费用上界恰好用满的回归。当前[随机用例](../../../tests/unit/mesh/ledger.test.ts#L210)未覆盖本例。

### P1 · 普通提供者错误复用同一 cause 时被改判

[复现与对照](../../../tests/unit/mesh/plugin-review.test.ts#L50)在流开头后抛 `AggregateError`，消息为 `provider unavailable`。其 `cause` 和 `errors[0]` 均为内容相同的普通 `Error('offline')`。两份对象时保留原异常，同一对象时 Promise 正常完成并返回 `evidence-not-owned`。两组均无材料声明，均未调用输出回调。

[错误快照](../../../src/mesh/custody/guard.ts#L150)把遇到的对象加入同一集合，遍历完 cause 后仍保留引用。随后遍历 errors 时，共享子节点被当成循环。[错误分类](../../../src/mesh/custody/guard.ts#L176)把检查异常归为拒绝，最终[流入口](../../../src/mesh/custody/guard.ts#L290)改变了原故障类别。[既有用例](../../../tests/unit/mesh/custody-stream.test.ts#L65)要求普通提供者故障保留原异常。

**建议** 区分当前递归路径和已完成遍历的子节点。对无环共享引用保留普通故障语义，同时保留真实循环、深度和未通过检查时的现有保护。补测共享 cause 和独立 cause 的一致行为。

### P1 · 已用尽的整数预算在 2⁵³ 处还能预留 1

[复现](../../../tests/unit/mesh/plugin-review.test.ts#L33)设置 tokens 上限 `9007199254740992`，先预留 `9007199254740991` 和 `1`。此时 available 已为 0，换一个操作号再预留 1 仍被接受。用 BigInt 对构建产物返回的三笔记录求和为 `9007199254740993`，账面 held 仍为 `9007199254740992`。对照上限为 `Number.MAX_SAFE_INTEGER` 时，依次预留上限减一、1、1，最后一笔正确拒绝。

[整数校验](../../../src/mesh/ledger/index.ts#L204)使用 `Number.isInteger`，随后[加法](../../../src/mesh/ledger/index.ts#L160)与[上界比较](../../../src/mesh/ledger/index.ts#L366)使用 Number。2⁵³ 可表示，增加一单位后却无法区分。[预算不变量](spec.md#L154)对已接受的配置不成立。**该量级远超常规测试预算**，没有证据表明日常预算也发生同一整数问题。

**建议** 整数维度对配置、预留、结算和恢复统一明确精确范围。可在配置入口拒绝超出安全整数域的限额，或提供精确累计。测试允许明确拒绝该配置。

### P2 · context meter 的两处计量边界

| 位置与复现 | 实际观察 | 回归建议 |
|---|---|---|
| [重复读键](../../../src/mesh/context-meter.ts#L385) · [测试](../../../tests/unit/mesh/plugin-review.test.ts#L75) | 两个首次读取的 `(actor, ref)` 分别是 `("A", "B\u0000C")` 和 `("A\u0000B", "C")`。两个字符串拼接后相同。总读取数仍为 2，第二位读者多记 1 次重复、3 个重复字节。仅涉及允许 U+0000 的标签，未观察到普通可打印标签发生该现象 | 使用按读者分组的引用集合或无歧义的二元组编码，沿用[按读者和版本区间归类](../../../tests/unit/mesh/context-meter.test.ts#L88)的语义 |
| [等待累计](../../../src/mesh/context-meter.ts#L302) · [测试](../../../tests/unit/mesh/plugin-review.test.ts#L86) | 两个 `Number.MAX_VALUE` 均通过[单项校验](../../../src/mesh/context-meter.ts#L157)，合计为 `Infinity`，JSON 往返后 `waitMs` 为 `null`。这是数值边界，未模拟实际等待 | 合计超出可表示范围时明确拒绝或限定支持范围。成功报告中的数值应能往返 JSON |

[UTF-8 对照](../../../tests/unit/mesh/plugin-review.test.ts#L65)将两次“蓝🙂”读取倒序记录并重复采集第一条。序号按 `[1, 2]` 去重，实际读取 14 字节，重复读取 7 字节。重复捕获与再次展示的计量一致。

### 回执、时序和恢复

在本次单写者样本中没有复现重复授予派发许可。

- [跨确认快照](../../../tests/unit/mesh/plugin-review.test.ts#L104)先调用 `snapshot()`，不等其完成就同步提交 durable，再取新快照。[快照实现](../../../src/mesh/receipts.ts#L179)在首次 await 前固定前缀。旧快照恢复为 unknown，新快照恢复为 accepted。对两者重放都无派发许可。unknown 再次恢复后快照相同。含中文和 emoji 的确认快照在 emoji 中间截断，恢复返回 `invalid-snapshot`。
- [同键并发提交](../../../tests/unit/mesh/plugin-review.test.ts#L125)让两份不同修订同时调用 begin。测试不预设先完成的一方。仅一份得到许可，另一份为 `operation-conflict`，恢复后原绑定仍在。对应[同步占键](../../../src/mesh/receipts.ts#L129)。既有[进程退出测试](../../../tests/unit/mesh/receipts.test.ts#L71)也通过，使用管道传送检查点。
- **待明确的账本语义**。[账本 unknown](../../../src/mesh/ledger/index.ts#L389)按上界转入 spent 并固定终态，[现有测试](../../../tests/unit/mesh/ledger.test.ts#L145)明确采用此口径。[资源模型](theory.md#L93)保留在途票据，[回执](../../../src/mesh/receipts.ts#L89)允许后到证明更新 unknown。三者都能保守占额，但回执的后续确认不会自行核销账本差额。建议在适配器契约中确定后续费用核销规则，未计作已复现错账。

## 执行证据

Windows，Node 24.19.0，npm 11.17.0。根锁和独立夹具锁的 Git blob 分别为 `892ea8d705e9de381e8b293652eb2272d87662f1`、`b1efc16a435e2d2562520360858e0c7952a286a7`。根目录离线安装首次报 ERESOLVE，涉及 `dsh-opencode-go@0.5.4` 与 `@deepseek-ai/schemastery@3.20.0-alpha.3`，按项目命令加 `--force` 后安装 185 包。上轮留下的独立夹具未装本基线新增的 team 包，首次类型检查在 `team-kernel.ts:22` 失败。按本基线的独立锁安装 71 包后通过。两个锁文件均未修改。

```powershell
npm ci --offline --force --ignore-scripts --no-audit --no-fund
npm ci --offline --ignore-scripts --prefix tests/integration/mesh --no-audit --no-fund
npm run typecheck
npm run build
node --import tsx/esm --test tests/unit/mesh/plugin-review.test.ts
node --import tsx/esm --test "tests/unit/mesh/*.test.ts"
npm run test:unit
```

| 范围 | 实际结果 |
|---|---|
| 类型检查、生产构建 | 各退出 0。构建产物另做包入口、费用恢复及整数边界核对 |
| 原有定向用例 | `tests/unit/mesh/` 下 `context-meter`、`custody`、`custody-host`、`custody-stream`、`ledger`、`receipts` 六个 `.test.ts` 文件，95/95 通过 |
| 本次新增 | 10 项，5 过、5 败，退出 1 |
| Mesh 单元目录 | 167 项，162 过、5 败，退出 1。仅新增回归失败 |
| 全部单元测试 | 844 项，836 过、8 败，退出 1。除上述 5 项外，[声明审计](../../../tests/unit/claims-audit.test.ts#L11)的 3 项均停在第 14 行。该用例按 LF 识别 JSON 块，本地文档为 CRLF，Git index 为 LF。未改行尾、历史文件或旧期望 |

各行覆盖范围重叠，不能相加。测试保留真实红灯，未修改实现。未执行全量 `npm test`、客户端 UI、真实 Profile、模型计费或真实跨系统派发。未验证断电、磁盘持久性、多进程同时写和写者交接。本轮不作安全性或生产可用性结论。
