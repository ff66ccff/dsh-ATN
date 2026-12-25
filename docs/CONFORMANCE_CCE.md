# CCE 一致性套件（随包交付）

`conformance/cce/` 随 npm 包发布，只依赖 Node 24，不导入仓库内部实现、测试夹具、模型提供方或测试框架。

```sh
node node_modules/dsh-atn/conformance/cce/cli.mjs --list
node node_modules/dsh-atn/conformance/cce/cli.mjs ./cce-adapter.mjs
```

## 覆盖的 13 条契约

| 契约 | 证明什么 |
|---|---|
| `journal.hash-chain` | 事件 id 单调、SHA-256、previousHash 链接 |
| `journal.replay-determinism` | `replay(events)` 与实时 snapshot 一致 |
| `journal.idempotency` | 重试复用首个事件；冲突不追加 |
| `journal.restore-fail-closed` | 哈希链损坏或乱序的日志被拒绝，而不是被采纳 |
| `journal.restore-continues` | 恢复后事件 id 与哈希链继续延伸 |
| `events.cursor` | 游标尾巴与全量一致；非法游标被拒 |
| `policy.capability` | 缺失 capability 被原子拒绝 |
| `policy.revocation` | 撤销后停止授权，且原子 |
| `market.dependency` | 依赖未验收不可 claim 且不产生租约 |
| `market.holder` | 非当前持有者 submit 被拒且原子 |
| `budget.conservative` | 超额预留被拒；unknown 继续占满额度 |
| `mission.derivation` | open → executing → verifying → settled |
| `refusal.atomicity` | 任何拒绝前后 events 与 snapshot 完全一致 |

## 负例与自检

`negative-fixtures.mjs` 提供 12 个故意破坏的适配器；`tests/integration/cce/conformance.test.ts` 断言：

- 正确宿主 13/13 通过；
- 每个负例都会让对应契约失败；
- 换一个 `now()` 的宿主仍通过（证明套件不依赖单一实现）；
- 负例适配器不会污染基础适配器。

宿主适配器契约见 [cce/README.md](../../conformance/cce/README.md)（英文版，随包发布）。
