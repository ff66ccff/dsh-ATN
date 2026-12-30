Status: draft (2026-12-30)

**Could a preset ask DSH to stage a turn and publish it only after one approval?** Suppose a model proposes two calls. The first sends a message to a teammate. The second cites evidence the agent never read. Our policy must reject both before the teammate sees anything. The plugin can judge the citation. Only the host controls when the message leaves.

We're building a multi-agent preset on DeepSeek Harness **0.4.1-alpha.1** (`c66d095`) with Better Sidebar **0.37.0**. [`agentPresets.register`][preset], [`prepareCall`][prepare], [`agent/pre-step`][pre], [`llm/stream`][stream] and [`tools/pre-execute`][gate] / [`tools/post-execute`][post] already give us composition and per-call policy. [`Session.append`][append] validates a single Session batch before publication. [`sessionProjections` and `TypertRemoteService`][services] give us native views and controls.

We'd keep the defaults and start with **one queued input, one Session, one response, no tools**. H and T labels refer to downstream requirements and tests.

## 1. Decide before the first visible effect (H01–H02)

[`agent/pre-step` runs after the turn opens and before the step starts][step]. It cannot inspect future output. The loop emits [live frames][frames] and appends [`assistant/message` before `tools.execute`][message]. For logged calls, [`BatchSettlement.start` appends `tool/call` with arguments][log] before [`pipeline.prepare`][schedule]. Call A can run before policy sees B.

**Probe.** Queue input without waking. Snapshot the queue, log and step count. Wake with a stub that emits an unread reference in text. Repeat with two calls, A incrementing a counter and B carrying the reference only in its arguments. Deny B in `tools/pre-execute`. Check the counter, observed frames and flushed log against the baseline.

**Proposed contract** for an opt-in `agent/pre-commit-turn` hook

1. Stage privately before publishing status or claiming input. Review a bounded, immutable candidate covering text and the full call batch. Reject tools whose effects cannot be staged.
2. Keep later steps private until the entire turn passes. On approval, synchronously recheck queue and authority versions, then publish once.
3. On an unread citation, return `evidence-not-owned` only to the caller. Preserve input. No new frames, diagnostics, log entries, tool effects, deliveries or logical steps. Account for physical inference separately.

Could this share the [proposed input rewrite point][note] discussed in [#1895](https://github.com/deepseek-ai/deepseek-harness/discussions/1895) and [#6009](https://github.com/deepseek-ai/deepseek-harness/discussions/6009)?

## 2. Recheck Team writes and reads (T4 · H04–H05, H09)

**Write probe.** In `TeamService`, enable Team and [reassign a ready task][reassign] to a continuable child. Pause [`listDescendants`][recheck] after the [mode][enabled] and [revision checks][check]. Call [`setEnabled(root, false)`][mode], then release discovery. The final checks cover cancellation and live ancestry. [`team/task` can append][journal] after `team/mode(false)`. Letting admitted work finish is documented behavior.

**Read probe.** Have [`team_task_list`][teamlist] return a distinctive task title, then disable Team. Inspect [live and migration-cache reads][cache] in separate fixtures. The [`agentTeam` wire view][projection] still includes non-deleted tasks with `enabled: false`. [Sidebar hides them client-side][visible]. Resume the Session and check the next request for that title. A persisted [`tool/result`][surface] can re-enter [model history][derive] without renewed visibility authorization.

**Opt in** to checking current mode, authority epoch and revision immediately before append, with no intervening await. Filter server responses per viewer before serialization, including cache hits. Reauthorize history before request assembly or block reuse if safe tool pairing is impossible. Keep the original log intact.

## 3. Close a run before draining it (T2–T3 · H03–H04, H06–H07)

- **Stop.** Queue input with `root.inject(message)`, [drain descendants][drain], then call [`root.wake()`][wake]. A live [root can still start work][restart]. Close admission for that run before draining. Check the same barrier before enqueue, wake and dispatch, including delayed callbacks.
- **Revoke.** Call `sendMessage` for a [cold child][restore]. Revoke the plugin grant at [`subagent/start`][start] while leaving the caller signal live. [Sender admission][send] and [final signal and teardown checks][deliver] can still pass. Bind workspace, root, run and generation to a grant epoch. Recheck it at native inbox acceptance. If stale, publish neither activation nor delivery.
- **Budget.** Race two branches for one remaining request. Reserve from a shared budget before every physical send, including retries. One [adapter dispatch][adapter] can involve [another HTTP attempt][retry]. At most one send should reach the transport.

This extends [#15970](https://github.com/deepseek-ai/deepseek-harness/discussions/15970) and [#16869](https://github.com/deepseek-ai/deepseek-harness/discussions/16869) with concrete acceptance points for native delivery and root wake.

## 4. Which peer policy should plugin authors target?

Reproduced on Node 24.22.3 and npm 11.17.0 with only `{"private":true}` in `package.json`. Omit `--offline` for a cold cache.

```sh
npm install --offline --dry-run --ignore-scripts --no-audit --no-fund --save-exact @deepseek-ai/dsh@0.4.1-alpha.1 @deepseek-ai/dsh-agent@0.4.1-alpha.1 @deepseek-ai/cordis@4.3.1-alpha.1 dsh-better-sidebar@0.37.0
```

```text
npm error code ERESOLVE
npm error Found: @deepseek-ai/cordis@4.3.1-alpha.1
npm error peer @deepseek-ai/cordis@"^4.3.0" from dsh-better-sidebar@0.37.0
```

[Sidebar peers][sidebar] also specify `@deepseek-ai/dsh-agent` `^0.4.0-rc.1`. [DSH ships Cordis 4.3.1-alpha.1][cordis]. The [loader][compat] honors [`engines.dsh`][engines] (`>=0.4.0-rc.1 <0.5.0`) first and includes prereleases. Sidebar and our preset loaded together in an isolated Profile after pinning CLI peers and using `--legacy-peer-deps`. This npm result leaves [marketplace][market] one-click installation via [`pnpm add`][install] untested.

Following [#9194](https://github.com/deepseek-ai/deepseek-harness/discussions/9194) and [#15622](https://github.com/deepseek-ai/deepseek-harness/discussions/15622), should plugins declare explicitly tested prerelease peers, or should the installer flag differences between runtime compatibility and npm resolution?

**Would a no-tools admission probe be a useful first contribution?** We have minimal reproducers and independent black-box conformance tests ready to share. We can supply focused patches for any item and split them into small PRs if invited under the [contribution policy][contrib].

## 中文摘要

建议由预设选择启用整轮暂存，插件判断引用是否有据，宿主在首次公开前统一提交或丢弃。先验证单会话、单响应、无工具的最小场景。拒绝时保留输入，不发帧、不落日志、不扣逻辑步，实际模型用量另计。

另外三点可以独立处理。任务改派在追加前复核模式和权限，关板后在服务端过滤投影、缓存和模型历史。停树先封住新入箱和唤醒，冷恢复在受理时复核授权代次，每次实际请求都预留全树预算。最后，希望明确插件预发布版 peer 声明建议。上述版本能在隔离 Profile 加载，npm 默认共装仍报 `ERESOLVE`。

[preset]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/preset/agent-preset/src/index.ts#L25-L30
[prepare]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/llm/llm/src/index.ts#L963-L973
[pre]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/core/agent-loop/src/agent.ts#L291-L305
[stream]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/llm/llm/src/index.ts#L1184-L1197
[gate]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/core/tools/src/pipeline.ts#L313-L344
[post]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/core/tools/src/pipeline.ts#L604-L613
[append]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/core/session/src/session.ts#L122-L131
[services]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/team/agent-team/src/index.ts#L48-L82
[step]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/core/agent-loop/src/agent.ts#L329-L354
[frames]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/core/agent-loop/src/agent.ts#L467-L486
[message]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/core/agent-loop/src/agent.ts#L578-L597
[log]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/core/tools/src/batch.ts#L238-L260
[schedule]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/core/tools/src/batch.ts#L149-L169
[note]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/.agents/notes/proposed/feature/2026-06-30-pre-tool-input-rewrite.md#L48-L52
[reassign]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/team/agent-team/src/task-board.ts#L192-L206
[recheck]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/team/agent-team/src/task-board.ts#L222-L241
[enabled]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/team/agent-team/src/task-board.ts#L42-L45
[check]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/team/agent-team/src/task-board.ts#L124-L138
[mode]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/team/agent-team/src/index.ts#L101-L120
[journal]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/team/agent-team/src/journal.ts#L63-L74
[teamlist]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/team/tool-agent-team/src/index.ts#L187-L203
[cache]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/api/session-controller/src/history/controller.ts#L76-L92
[projection]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/team/agent-team/src/projection.ts#L175-L182
[visible]: https://github.com/omdsh-dev/DSH-better-sidebar/blob/ede7f7dc2fe9ea822af932f53b7f925e0de3c03d/src/client/tasks/team-projection.ts#L72-L81
[surface]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/core/session/src/surface.ts#L120-L146
[derive]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/core/agent-loop/src/agent.ts#L730-L747
[drain]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/subagent/subagent/src/index.ts#L407-L420
[wake]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/core/agent-loop/src/agent.ts#L168-L203
[restart]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/core/agent-loop/src/agent.ts#L237-L258
[restore]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/subagent/subagent/src/manager.ts#L1410-L1422
[start]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/subagent/subagent/src/manager.ts#L1140-L1149
[send]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/subagent/subagent/src/manager.ts#L621-L636
[deliver]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/subagent/subagent/src/manager.ts#L1548-L1565
[adapter]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/llm/llm/src/index.ts#L1127-L1134
[retry]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/llm/llm-deepseek/src/adapter.ts#L162-L187
[sidebar]: https://github.com/omdsh-dev/DSH-better-sidebar/blob/ede7f7dc2fe9ea822af932f53b7f925e0de3c03d/package.json#L100-L102
[cordis]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/vendor/cordis/package.json#L1-L4
[compat]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/boot/app-boot/src/plugin-compatibility.ts#L51-L72
[engines]: https://github.com/omdsh-dev/DSH-better-sidebar/blob/ede7f7dc2fe9ea822af932f53b7f925e0de3c03d/package.json#L77-L80
[market]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/boot/plugin-market/src/index.ts#L546-L552
[install]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/boot/plugin-manager/src/index.ts#L1124-L1136
[contrib]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/CONTRIBUTING.md#L9-L12
