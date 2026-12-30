Status: draft (2026-12-30)

# DeepSeek Harness 社区查重与发布审阅

**建议在 [Ideas](https://github.com/deepseek-ai/deepseek-harness/discussions/categories/ideas) 发一篇，以整轮准入为主问题。** 本次只读检索未发现同时提出相同裁决点和验收条件的帖子。工具参数改写、项目守卫和 npm 预发布兼容性已有讨论，正文已交叉引用。若只反馈安装差异，建议补充到 [#9194](https://github.com/deepseek-ai/deepseek-harness/discussions/9194)。**本次未发帖、评论、投票或提交上游 PR。**

- 标题为 `[RFC] Opt-in turn admission for agent presets, Team visibility and subtree stop`
- 正文为 [英文 RFC 与中文摘要](dsh-discussion-rfc.md) 全文，含首行草案日期和文末链接定义。只发布这一份文件。
- [上游贡献指南][contrib] 当前引导问题反馈到 Discussions，暂不接受外部 PR。先提供最小复现和独立探针，维护者邀请后再分拆补丁。

## 查重范围与判断

2026-12-30 交叉检查公开网页和 GitHub GraphQL。仓库 `deepseek-ai/deepseek-harness` 的 `hasDiscussionsEnabled=true`、`hasIssuesEnabled=false`，`issues(first:1, states:[OPEN,CLOSED]).totalCount=0`。另外用 `search(type:ISSUE)` 加 `is:issue` 分查 `"pre-commit" "agent"`、`"team/mode"`、`"subtree"`、`"peerDependencies"`，均为 0。未将 PR 计为 Issue。

讨论按 `search(type:DISCUSSION)` 限定 `repo:deepseek-ai/deepseek-harness in:title,body`，从宽词缩到下列组合。阅读邻近帖正文及关键回复，尤其是 #9194 与 #15970。结果受索引、措辞和发布时间限制，未穷举所有评论。发布前再看一次[最近讨论](https://github.com/deepseek-ai/deepseek-harness/discussions)。

| 代表性检索式 | 命中数 | 相关帖子及本稿增量 |
| --- | ---: | --- |
| `"agent/pre-commit-turn"`、`"evidence-not-owned"` | 各 0 | [#506](https://github.com/deepseek-ai/deepseek-harness/discussions/506) 提议观察轮次边界，[#10064](https://github.com/deepseek-ai/deepseek-harness/discussions/10064) 关注人类输入暂存。本稿在首次发布前审查模型输出，保留原输入。 |
| `"tools/pre-execute" "assistant/message"` | 8 | [#1895](https://github.com/deepseek-ai/deepseek-harness/discussions/1895)、[#6009](https://github.com/deepseek-ai/deepseek-harness/discussions/6009) 和[上游设计笔记][note]讨论参数改写一致性。[#12639](https://github.com/deepseek-ai/deepseek-harness/discussions/12639) 希望流中提前派发。这里对受保护预设整批裁决，含纯文本和第二个调用拒绝。 |
| `"team/mode" "reassign"`、`"team/mode" "projection"` | 1、4 | [#14434](https://github.com/deepseek-ai/deepseek-harness/discussions/14434) 讨论租约与陈旧所有者，[#14435](https://github.com/deepseek-ai/deepseek-harness/discussions/14435) 讨论写入范围。[#15970](https://github.com/deepseek-ai/deepseek-harness/discussions/15970) 已问到项目级守卫。本稿给出关板插入异步改派的顺序，另核验缓存和模型历史。 |
| `"drainDescendants"`、`"cold" "revocation"` | 6、1 | [#4093](https://github.com/deepseek-ai/deepseek-harness/discussions/4093) 关注释放子级时的唤醒，[#4909](https://github.com/deepseek-ai/deepseek-harness/discussions/4909) 关注父子生命周期，[#16869](https://github.com/deepseek-ai/deepseek-harness/discussions/16869) 讨论 MCP 委派的身份和代次。这里检查仍存活的根、原生收件和首次激活。 |
| `"stop barrier"`、`"subtree budget"` | 1、0 | [#11801](https://github.com/deepseek-ai/deepseek-harness/discussions/11801) 明确针对另一原型。[#9933](https://github.com/deepseek-ai/deepseek-harness/discussions/9933) 按操作设限。本稿按每次实际请求在树内竞争最后额度，包含重试。 |
| `"dsh-better-sidebar" "ERESOLVE"`、`"0.37.0" "4.3.1-alpha.1"` | 1、0 | [#9194](https://github.com/deepseek-ai/deepseek-harness/discussions/9194) 回复已区分 npm 与 Profile 的 pnpm 行为。[#15622](https://github.com/deepseek-ai/deepseek-harness/discussions/15622) 是旧版仅靠 peer 判断后运行崩溃，[#7610](https://github.com/deepseek-ai/deepseek-harness/discussions/7610) 是宿主内部 peer 警告。本稿补充显式 `engines.dsh` 下的新版本共装失败，不另开安装帖。 |

## 证据和边界

- DSH [CLI 0.4.1-alpha.1][cli] 对应 `c66d0951286d8351e85186dc50d660ae2703ba4c`，也是查询时的默认分支提交。Better Sidebar [0.37.0][sidever] 对应 `ede7f7dc2fe9ea822af932f53b7f925e0de3c03d`。RFC 的源码链接均固定到这两个提交。H、T 为下游验收编号。
- 按 `worker-b-contract.md`、[发布报告 §4–5](FINAL-RELEASE-REPORT.md) 和[宿主需求 H01–H09](../autonomous-mesh/dsh-host-requirements.md)回查实际代码。旧需求的行号未直接沿用。发布报告记录 T1 **1/4**、T2 **22/24**、T3 **12/13**、T4 **15/18**，合计 **50/59**。这是既有结果。本轮未重跑这些集成测试、完整 Profile 或付费模型。
- H01–H02 需要覆盖[状态发布][status]、[输入认领][claim]和整个工具批次。[单 Session 批量提交][batch]已有校验和观察者顺序。流帧可先被看见，日志追加与落盘确认分开。逻辑拒绝不能退回已发生的推理用量。
- T4 的[现行语义][mode]允许已受理操作完成，提议保留默认行为。[投影注册][projectiondef]、[缓存身份][cacheid]和[缓存转视图][wire]没有共同的查看者代次。重放另走[消息派生][history]。应分别测关板前后和恢复后的实际出口。
- T2–T3 已有[根级排空][manager]、[取消信号][signal]和[关闭检查][auth]。把撤权传给信号可以阻止相应入箱，但冷激活的 [start][start] 可早于[提交][cold]和[实际投递][dispatch]。建议把[工作区归属][workspace]、代次和停止状态带到同一次裁决。双分支争最后一份预算是拟议验收条件。
- 本轮用 Node `24.22.3`、npm `11.17.0`、隔离目录和已缓存的公开包元数据，按正文四包命令离线 dry-run，退出 1，首个 `ERESOLVE` 为 `@deepseek-ai/cordis@4.3.1-alpha.1` 与 Sidebar 的 `^4.3.0`。缺少缓存时可去掉 `--offline`。发布报告另记载固定 19 个 CLI peer 后用 `--legacy-peer-deps` 完成共装并加载两个插件。本轮未运行商城一键安装，npm 的结果不能推断 [pnpm 安装器][install]也会失败。
- 本轮运行 [独立 Mesh 套件](../../../conformance/mesh/README.md) 的 `node conformance/mesh/cli.mjs conformance/mesh/reference-adapter.mjs`，21/21 通过，退出 0。换成 `bad-adapter.mjs` 后 0/21 通过，退出 1，符合负例预期。两者验证探针能区分对照，不能证明 DSH 通过新增契约。

## GitHub 发布准备

`gh` 已安装，`github.com` 当前认证有效。当前 scopes 为 `gist`、`read:org`、`repo`、`workflow`。只读请求成功，未以写入测试发布权限。仓库 `repositoryId` 为 `R_kgDOT3T1gw`。分类查询返回 6 个，`hasNextPage=false`，没有 RFC 专区。

| 分类 | slug | categoryId |
| --- | --- | --- |
| **Ideas** | `ideas` | `DIC_kwDOT3T1g84DDSUd` |
| General | `general` | `DIC_kwDOT3T1g84DDSUb` |
| Q&A | `q-a` | `DIC_kwDOT3T1g84DDSUc` |
| Announcements | `announcements` | `DIC_kwDOT3T1g84DDSUa` |
| Polls | `polls` | `DIC_kwDOT3T1g84DDSUf` |
| Show Your Plugins! | `show-your-plugins` | `DIC_kwDOT3T1g84DDSUe` |

用以下只读命令复核仓库和分类。

```powershell
gh api graphql --hostname github.com -f 'query=query($org: String!, $repo: String!) { repository(owner: $org, name: $repo) { id nameWithOwner hasDiscussionsEnabled hasIssuesEnabled discussionCategories(first: 100) { totalCount pageInfo { hasNextPage } nodes { name slug id } } } }' -f 'org=deepseek-ai' -f 'repo=deepseek-harness'
```

## 人工审阅后发布

**下一条命令会立即公开发帖。** 在本分支仓库根目录检查标题、全文、链接和分类后，仅由人工决定是否运行一次。已通过只读查询核对 GraphQL 输入和返回字段，未执行该写入命令。命令用 [`gh api` 的 `-F` 文件参数](https://cli.github.com/manual/gh_api)读取 UTF-8 正文，成功后仅输出讨论链接。若网络中断，先在 Discussions 按标题查找，避免重复提交。

```powershell
gh api graphql --hostname github.com -f 'query=mutation($repositoryId: ID!, $categoryId: ID!, $title: String!, $body: String!) { createDiscussion(input: {repositoryId: $repositoryId, categoryId: $categoryId, title: $title, body: $body}) { discussion { url } } }' -f 'repositoryId=R_kgDOT3T1gw' -f 'categoryId=DIC_kwDOT3T1g84DDSUd' -f 'title=[RFC] Opt-in turn admission for agent presets, Team visibility and subtree stop' -F 'body=@docs/specs/sota-mesh-v2/dsh-discussion-rfc.md' --jq '.data.createDiscussion.discussion.url'
```

[contrib]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/CONTRIBUTING.md#L9-L12
[note]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/.agents/notes/proposed/feature/2026-06-30-pre-tool-input-rewrite.md#L48-L52
[cli]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/apps/cli/package.json#L1-L4
[sidever]: https://github.com/omdsh-dev/DSH-better-sidebar/blob/ede7f7dc2fe9ea822af932f53b7f925e0de3c03d/package.json#L1-L4
[status]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/core/agent-loop/src/agent.ts#L158-L165
[claim]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/core/agent-loop/src/inbox.ts#L370-L375
[batch]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/core/session-store/src/index.ts#L391-L416
[mode]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/team/agent-team/src/index.ts#L101-L120
[projectiondef]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/team/agent-team/src/projection.ts#L207-L214
[cacheid]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/session/session-projection-cache/src/index.ts#L175-L183
[wire]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/session/session-projection/src/index.ts#L628-L645
[history]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/core/session-store/src/index.ts#L583-L604
[manager]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/subagent/subagent/src/manager.ts#L303-L311
[signal]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/subagent/subagent/src/types.ts#L92-L96
[auth]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/subagent/subagent/src/manager.ts#L903-L916
[start]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/subagent/subagent/src/manager.ts#L1140-L1149
[cold]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/subagent/subagent/src/manager.ts#L1517-L1535
[dispatch]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/subagent/subagent/src/manager.ts#L856-L867
[workspace]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/workspace/workspace/src/index.ts#L984-L993
[install]: https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/boot/plugin-manager/src/index.ts#L1124-L1136
