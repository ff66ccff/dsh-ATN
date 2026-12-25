Status: draft (2026-12-25)

# dsh atomic boundary POC

## 1. 目的与边界

本 POC 为 DeepSeek Harness agent-loop 增加一个显式、单步、无工具的 atomic turn 入口。它服务于需要在宿主审查完成前保持候选结果私有的受信隔离宿主。

实现位于上游工作树 E:/deepseek-harness-atomic 的分支 codex/atomic-turn-poc。上游基线为 e018ed8b99，当前提交为 a7b3855b8d。插件工作树只交付补丁和本说明，没有把上游实现直接复制进插件源码，也没有向上游仓库 push。

## 2. 显式 API

入口由 Agent 的可选方法提供。

    agent.runAtomicTurn(input: UserMessage): Promise<AtomicTurnResult>

宿主通过 AgentOptions.atomicTurn.gate 注册审查回调。回调收到冻结的 AtomicTurnPreview，其中包含候选 turn 编号、候选 Session 事件和 assistant stream frames，并收到同一个取消信号。

    type AtomicTurnDecision =
      | { kind: 'commit' }
      | { kind: 'reject'; code: 'evidence-not-owned' | 'custody-unavailable' }

LLM 的 prepared call 需要提供可选的 streamAtomic()。该方法代表已经准备好的私有 adapter dispatch。缺少它时，atomic turn 直接返回 custody-unavailable，不会退回普通 stream()。

Session store 需要提供可选的 beginTurnScope()。该 scope 基于 live Session 的已提交前缀创建未发布 overlay。候选 append 只写 overlay。commit() 一次发布候选事件批次，discard() 放弃候选事件。

## 3. 状态机

状态转换保持在一个显式调用内。

    idle
      |
      | runAtomicTurn(input)
      v
    running { atomic: true }
      |
      | 私有准备、单次无工具 stream、gate 审查
      |
      +--> commit --> idle，返回 accepted
      |
      +--> reject / cancel / stream failure --> idle，返回 rejected

调用不会 claim nextTurn 或 nextStep inbox。atomic 状态期间的取消始终保留 inbox。审查等待被取消后，晚到的 gate 结果不会改变结果，也不会提交候选批次。

候选流程会组装 system prompt，准备一次 LLM call，发送一个不带 tool declarations 的 request，并把完整的 assistant response 留在内存中。只有收到 finish 且原因为 stop 时才进入 gate。工具调用 chunk、缺少 finish、max-tokens 截断、adapter 异常和超过 1 MiB 的序列化 stream 数据都会在提交前拒绝。

commit 决策会先验证 live Session 前缀未被改变，再发布候选事件。提交完成后才释放 assistant frames 和更新 agent 的 request、attempt、stream revision 状态。审查异常、缺失 custody 能力和无效审查结果均 fail closed。evidence-not-owned 会作为固定拒绝码返回给调用方，并保留原始 input。

## 4. 已覆盖的旁路和保护

已覆盖的行为包括以下内容。

- atomic turn 不经过 ordinary pre-step、request、raw stream、retry 和 turn-stopping middleware。
- 私有 dispatch 使用 streamAtomic()，缺少该能力时不会使用 legacy prepared stream 代替。
- request 不暴露工具 schema，工具 chunk 在 dispatch 后、gate 前拒绝，且不会执行工具。
- 被拒绝的响应、assistant frames、候选 Session 事件和持久化内容保持私有。
- gate 看到的是已组装的完整 assistant message，包含分片拼接后的文本。
- gate 期间发生 inbox 写入时，atomic commit 变为 stale commit 并拒绝，inbox 写入继续保留。
- review exception、取消、缺少 finish、截断、adapter exception 和 oversized stream 都不会产生 attempt 或 durable Session 记录。
- session observer 或 assistant-stream observer 抛出不可字符串化值时，已提交结果仍保持可见，listener 日志使用固定 fallback 文本。
- ordinary followup 仍使用原来的普通 streaming 路径，且没有 gate 的显式调用直接返回 custody-unavailable。
- 忙碌和已 disposal 的 agent 返回固定拒绝码，不启动第二个 atomic turn。

## 5. 未覆盖的能力

该 POC 有意保持为单步边界。以下能力没有纳入本次实现或验收。

- 工具批次、工具执行、工具结果回合和多步 atomic turn。
- 自动结算、自动 ownership adjudication、跨 turn 的证据登记和回收。
- provider logging、普通 llm/stream middleware、retry、request-finish 和外部 telemetry。
- 外部副作用、网络动作、文件写入、消息发送和宿主外部事务。
- 并发 atomic turn、跨 agent 的批量事务和分布式 Session commit。
- 持久化 flush 的额外事务语义。已提交批次仍依赖正常 persistence flush。
- 生产宿主对 gate、streamAtomic 和 beginTurnScope 的真实 custody 集成。
- 性能、内存上限以外的资源预算和真实模型质量评估。

## 6. 兼容与回滚

atomicTurn、runAtomicTurn、streamAtomic 和 beginTurnScope 都是可选扩展。普通 inbox send、wake、followup、工具调用和既有 streaming 路径保持原有行为。

回滚方式是停止应用该补丁，或在宿主不提供 atomicTurn.gate 时不调用 runAtomicTurn。补丁不改变上游基线文件，应用前后的差异均由 upstream-patches/dsh-atomic-turn.patch 表达。应用前应以 e018ed8b99 初始化目标 index，再执行 git apply --cached --check。

## 7. 真实验证记录

在 E:/deepseek-harness-atomic 执行了以下命令。

    pnpm exec vitest run packages/core/agent-loop/tests/atomic-turn.spec.ts

结果为退出码 0，1 个测试文件通过，14 个测试通过。

选取的最小旧行为回归集为 agent、loop、cancel 和 request-reconstruction 四个文件。

    pnpm exec vitest run packages/core/agent-loop/tests/agent.spec.ts packages/core/agent-loop/tests/loop.spec.ts packages/core/agent-loop/tests/cancel.spec.ts packages/core/agent-loop/tests/request-reconstruction.spec.ts

结果为退出码 0，4 个测试文件通过，170 个测试通过。

未运行全量仓库测试。此次交付没有发现需要扩大范围修复的真实失败。

## 8. 补丁校验

补丁内容由下列命令的二进制输出生成。为通过插件树对补丁文件本身执行的 git diff --cached --check，最终文件把 29 个只含单个空格的 unified diff 空白上下文行规范化为空行，并在补丁末尾加入一行非 diff trailer。该 trailer 不改变任何文件路径、hunk、索引或代码内容，且 git apply 会忽略它。

    git diff --binary --full-index e018ed8b99..HEAD --

补丁文件为 upstream-patches/dsh-atomic-turn.patch。

    bytes 48987
    sha256 A99600AA77D669BEECB7E4150F65AC66BE6D7BE176C244EED415548D2F23FC94

校验时先在临时 index 上执行 git read-tree e018ed8b99，随后运行 git apply --cached --check，退出码为 0。未初始化 index 的同一命令逐文件报告 does not exist in index，退出码为 1。该失败来自临时 index 没有基线树，不是补丁内容被伪造或测试被绕过。
