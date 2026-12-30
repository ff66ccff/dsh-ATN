# Custody guard report

Date 2026-12-25

## Scope

本次验证聚焦 `src/mesh/custody/guard.ts` 的输入解析、授权检查和错误分类。验证覆盖插件提供给调用方的 `provider`、`history`、`diagnostic`、`error` 与 `stream` 出口。

本次没有把插件检查结果扩展成宿主原子性结论。宿主的 admission、step、事件和持久化边界仍按现有宿主行为单独判断。

## Plugin-layer blocking

| Surface | Guard behavior | Evidence |
| --- | --- | --- |
| Stream | 收齐并复制全部 chunk 后校验 block、tool 参数和最终可见 text。text block 被 reasoning block 分隔时仍按可见输出拼接检查。未持有声明返回 `evidence-not-owned`，不调用发布 sink。 | `tests/unit/mesh/custody-stream.test.ts` |
| Provider | 先复制完整 wire value，再解析声明和工具参数，最后重验 live grant。未持有声明不调用 provider sink。 | `tests/unit/mesh/custody.test.ts` |
| History | 撤权或未持有时不调用 history sink。授权恢复后，原始 value 只交付一次。 | `tests/unit/mesh/custody.test.ts` |
| Diagnostic | 组合字段和转义文本参与声明检查。未持有声明不调用 diagnostic sink。 | `tests/unit/mesh/custody.test.ts` |
| Error | `Error: ` 等常见前缀后的结构化 JSON 会进入同一解析路径。普通的 `Error: provider unavailable` 保持可交付。 | `tests/unit/mesh/custody.test.ts` |
| Duplicate JSON keys | JSON 先解析成最终对象，再进行声明检查，因此重复键使用 JSON 解析器的末值。 | `tests/unit/mesh/custody.test.ts` |

## Error classification

guard 内部拒绝使用私有拒绝哨兵。只有该哨兵会转换成固定的 `evidence-not-owned` 返回值。

provider sink 已经执行后抛出的普通运行时错误会保留原始 Error 对象和自定义错误字段，包括 cause 中出现声明的普通运行时错误。stream source 抛出的异常仍会做安全的 `message`、`cause` 数据属性检查，异常自身带有未持有声明时返回固定拒绝，以保留现有泄露封闭行为。

## Host persistence boundary

插件层可以阻断发布、provider dispatch、history delivery、diagnostic delivery 和 error sink 回调。现有宿主测试同时显示，拒绝发生后宿主仍可能持久化本轮生命周期事件，包括 request、step、start/end frame 以及 turn 事件。guard 不回滚这些宿主事件，也不声称它能提供宿主级原子拒绝。

在 `custody-host.test.ts` 的 guard 拒绝路径中，业务 dispatch、delivery 和 receipt 保持为空，事件和生命周期帧仍按宿主流程产生。该结果支持插件流出口的阻断能力，同时保留宿主持久化残留这一限制。

## Verification

- 定向 custody tests 通过 22 项
- `npm run typecheck` 通过
- `git diff --check` 通过

未把本报告中的插件层阻断结果表述成宿主无持久化副作用。宿主原子性仍需要宿主侧 admission 和提交边界提供证据。
