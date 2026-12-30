Status: approved (2026-12-07)

# ATN v2 / Agent Commonwealth 技术规格：Phase 0–1

> 用户已于 2026-12-07 批准 [design.md](design.md) 并授权实施。本规格覆盖 Phase 0 基准冻结与 Phase 1 不可变 VAF 内核；Phase 2 自主 Commonwealth 沿用本规格的模块边界另行细化。历史 ATN/CCE 代码在 Phase 5 前保留用于对照，但不再是新默认入口。

## 1. 目标与边界

### 1.1 核心交付物

1. **Phase 0：可复现基准冻结**
   - 固定 SWE-bench Verified dataset revision、30 个 instance_id、列表 SHA-256、harness/task repo commit、容器与测试命令。
   - 固定 DSH `0.2.3-alpha.4`、OpenCode Go `muse-spark-1.3-contributor`、$30 USD 硬预算与 $24 预警线。
   - 先通过 gold 烟测与确定性正确性门，再允许真实模型调用。
2. **Phase 1：不可变 VAF 内核**
   - typed protocol、append-only journal、幂等、确定性 replay、outbox。
   - capability/IFC/epoch、跨主体衰减委托、拒绝零副作用。
   - 持久化 Artifact bytes、provenance、scoped read/search、最小 context compiler。
   - token/金额预算账本、price book、unknown 保守结算。
   - 增量投影、DSH adapter、受管 Actor 生命周期、基础 Sidebar 控制 API。
3. **工程验收**
   - 类型检查、单元/集成/客户端测试、构建、打包与 Sidebar 契约通过。
   - 真实模型基准在 $30 内执行；失败、unknown、截断保留在分母。

### 1.2 明确不做（Phase 0–1）

- 多主机共识、CRDT、跨网络舰队控制。
- MARL 训练、协议自演化、自修改 Agent 代码。
- 多模型路由、语义缓存、自动工作流搜索。
- 任意自然语言 DLP。
- 将 DSH `appendPluginRecord` 作为权威日志。
- 用脚本化模型替代真实模型基准。
- 改写历史文档、实验数据或归档。

### 1.3 基准与回滚条件

- 基准名称：**SWE-bench Verified-30 subset**，不冒充官方 500 题分数。
- 选择算法：`SHA-256("dsh-atn-v2-verified-30-v1\n" + datasetRevision + "\n" + instance_id)` 升序取前 30；看到任何模型结果后不得更换。
- 推理输入必须移除 `patch`、`test_patch` 与答案字段。
- 只有官方 harness 的 FULL resolved 计为成功；PARTIAL、error、empty、incomplete 保留在分母。
- 回滚/停止：安全负例失败、合同绑定可绕过、未知 usage 按零处理、预算达到 $30、质量跌破预注册非劣界、Gold 烟测失败、容器或 endpoint 无法复现。

## 2. 开源选型结论

| 能力 | 候选 | 结论 | 理由 |
|---|---|---|---|
| Actor scheduler | XState、BullMQ、Temporal、自写 | **自写薄 scheduler** | 单进程 Phase 1 不需要 Redis/独立服务器；XState 只适合状态机，BullMQ/Temporal 引入额外运行时与安装脚本 |
| Event journal | 自写、node:sqlite、better-sqlite3、Level | **扩展现有 journal 思路** | Node 24.9 的 sqlite 仍 experimental；原生依赖增加构建与供应链风险；JSONL + fsync + hash chain 足够 |
| 持久 CAS/Artifact | cacache、blake3、自写 | **自写 SHA-256 + temp/fsync/rename + orphan GC** | 保持现有 hash 格式，避免 native/postinstall 与多余依赖 |
| Workflow/DAG | graphology、toposort、自写 | **自写 adjacency + indegree + 稳定优先队列** | 现有依赖 Zod 已足够；候选库不是执行器且维护活跃度不足 |
| Benchmark | node:test/perf_hooks、tinybench | **先用现有；暂不引入 tinybench** | 当前脚本已可复现；tinybench 可选但非 Phase 0–1 必需 |
| SWE-bench harness | 官方 `swebench` Python 包 | **固定 commit 的官方 harness** | MIT；判分权威；TS 只做编排/推理/预算，Python 只做评测 |
| UI push | Socket.IO/ws/EventSource、DSH Typert stream | **复用 DSH projection stream** | 已有认证、WebSocket mux、重连与资源授权；cursor 轮询仅作回退 |
| 存储/执行/传输 | DSH storageDomain、attachments、subagents、agentTeams、Typert | **复用宿主** | 避免重复造轮子；通过窄 Adapter 隔离宿主类型 |

固定版本：

- SWE-bench harness commit：`02e7a74ffd0b707aab73d203fe87bdc7c76afc8e`
- SWE-bench task repo commit：`3d07b464b7b311a0cbfb5ed5b2d8a3b96f84a33d`
- Verified dataset revision：`78f471bf655a3137b2e8a75af1501690ec009ec3`
- DSH：`0.2.3-alpha.4`
- 模型：`dsh-opencode-go/muse-spark-1.3-contributor`

价格目录必须在 Phase 0 重新核验；2026-10-06 记录仅供参考：input $0.1/M、output $0.2/M、cacheRead $0.002/M、cacheWrite $0。无法核验时停止付费运行，不使用缓存猜测。

## 3. 模块依赖表与共享文件清单

### 3.1 核心需求与主负责模块

| 需求 | 主负责模块 | 独占文件 |
|---|---|---|
| FR-1 Protocol / Journal / Replay | DP-1 Protocol、DP-2 Journal | `src/vaf/protocol.ts`、`src/vaf/journal.ts`、`src/vaf/projection.ts` |
| FR-2 Authorization / Delegation / IFC | DP-3 Policy | `src/vaf/policy.ts` |
| FR-3 Evidence / Provenance / Context | DP-4 Evidence | `src/vaf/evidence.ts`、`src/vaf/artifact-store.ts`、`src/vaf/context.ts` |
| FR-4 Budget / Price / Usage | DP-5 Budget | `src/vaf/budget.ts`、`src/vaf/price-book.ts` |
| FR-5 Market / Actor Lifecycle | DP-6 Market & Actor | `src/vaf/market.ts`、`src/vaf/actor.ts` |
| FR-6 Autonomous Commonwealth / Verifier | DP-7 Commonwealth & Host | `src/vaf/runtime.ts`、`src/vaf/commonwealth.ts`、`src/vaf/dsh-adapter.ts`、`src/vaf/plugin.ts`、`src/vaf/tools.ts` |
| FR-7 Benchmark / Observability / Sidebar | DP-8 Bench & Experience | `bench/vaf/**`、`experiments/vaf/**`、`scripts/vaf/**`、`src/client/vaf/**` |

边界说明：标签格代数 `joinLabels` / `canFlow` 属于 DP-1 的纯协议数学定义；权限判定、委托、撤销与放行策略仍归 DP-3。DP-3 必须复用 DP-1 的标签代数，不得复制第二套格规则。

### 3.2 FR × DP 依赖表

`X` 表示该模块参与需求；`0` 表示互不影响。依赖只能向下。

| FR \ DP | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| FR-1 | X | X | 0 | 0 | 0 | 0 | 0 | 0 |
| FR-2 | X | X | X | 0 | 0 | 0 | 0 | 0 |
| FR-3 | X | X | X | X | 0 | 0 | 0 | 0 |
| FR-4 | X | X | X | 0 | X | 0 | 0 | 0 |
| FR-5 | X | X | X | X | X | X | 0 | 0 |
| FR-6 | X | X | X | X | X | X | X | 0 |
| FR-7 | X | X | X | X | X | X | X | X |

右上角全为 `0`。推荐开发顺序：DP-1 → DP-2 → DP-3 → DP-4 → DP-5 → DP-6 → DP-7 → DP-8。DP-1/2/3/4/5 可在接口锁定后并行；DP-8 的基准脚本可在 DP-1 冻结后先行开发。

### 3.3 共享文件（禁止并行修改）

- `package.json`、`package-lock.json`
- `tsconfig*.json`
- `src/index.ts`、`cordis.patch.yml`
- `src/client/index.tsx`、`src/client/styles.ts`
- `.github/workflows/ci.yml`
- `docs/specs/atn-v2/spec.md`、`docs/specs/atn-v2/tasks.md`

## 4. 核心接口与异常边界

### 4.1 端口接口

```ts
interface JournalPort {
  append(command: VafCommand, actor: PrincipalId): Promise<VafEvent>
  view(): VafSnapshot
  eventsSince(cursor: number): readonly VafEvent[]
  replay(events: readonly VafEvent[]): VafSnapshot
  flush(): Promise<void>
}

interface ArtifactStore {
  put(hash: ArtifactHash, bytes: Uint8Array, meta: ArtifactMeta): Promise<void>
  get(hash: ArtifactHash, signal?: AbortSignal): Promise<Uint8Array | undefined>
  verify(hash: ArtifactHash, bytes: Uint8Array): boolean
  gc(referenced: ReadonlySet<ArtifactHash>): Promise<number>
}

interface BudgetStore {
  reserve(key: string, estimateUsd: number): Promise<boolean>
  settle(key: string, actualUsd: number | undefined, usage: ModelUsage): Promise<void>
  release(key: string): Promise<void>
  snapshot(missionId: MissionId): BudgetView
}

interface PriceBook {
  resolve(provider: string, model: string): Promise<Price | undefined>
}

interface AgentPort {
  start(spec: AgentStartSpec): Promise<AgentHandleLike>
  send(sender: Agent, target: SessionId, content: ContentBlock[], signal: AbortSignal): Promise<MessageId>
  interrupt(target: SessionId, authority: InterruptAuthority): void
  drain(roots: readonly Agent[]): Promise<void>
  wait(root: Agent): Promise<boolean>
}
```

### 4.2 协议命令

- `mission.create`、`mission.pause`、`mission.cancel`
- `contract.create`、`contract.claim`、`contract.submit`、`contract.fail`
- `artifact.publish`、`artifact.read`、`artifact.search`
- `attestation.issue`
- `budget.reserve`、`budget.settle`
- `agent.spawn`、`agent.wake`
- `workflow.propose`、`workflow.approve`

所有命令由 broker 统一解析 principal、校验 schema/幂等、capability/labels/epoch、预算与合同约束，再追加 journal。Artifact bytes 与 journal 通过 outbox/两阶段提交关联，允许 orphan content，但拒绝与崩溃不得产生可见业务状态。

### 4.3 状态归属

- **Journal**：唯一权威命令/事件源。
- **ArtifactStore**：唯一权威 bytes 源。
- **BudgetStore**：唯一权威 reserve/settle/unknown 账本。
- **DSH Session log**：镜像与调试，不是权威源。
- **agentTeams task board**：执行适配/投影，不是权限或预算源。
- **Client projection**：只读增量视图。

### 4.4 异常边界

- 稳定错误码在 CCE 基础上增加：`artifact-missing`、`host-unavailable`、`benchmark-blocked`、`budget-hard-stop`。
- 拒绝发生在持久化、扣费、地址分配、邮件/唤醒之前。
- 已提交但镜像失败：`committed-unknown`，不得伪装成功。
- provider usage 缺失：保留 `unknown`，按预注册保守价格占用预算。
- 并发撤销通过 epoch 重验；在途结果标记 tainted/quarantine。
- 任何自组织层提案都不得修改内核代码、权限规则、预算硬上限或证据准入规则。

## 5. 测试入口与验证命令

### 5.1 工程测试

```bash
npm run typecheck
node --import tsx/esm --test "tests/unit/vaf/**/*.test.ts"
node --import tsx/esm --test "tests/integration/vaf/**/*.test.ts"
npm run test:client
npm run build
npm run verify:packaged
```

### 5.2 基准测试

```bash
npm run bench:vaf
npm run experiment:vaf:swebench -- --freeze
npm run experiment:vaf:swebench -- --gold-smoke
npm run experiment:vaf:swebench -- --execute --tasks 30 --budget-usd 30
```

- `--freeze`：生成并校验 `bench/vaf/swebench-verified-30.json`。
- `--gold-smoke`：至少 1 个官方 Gold 样本 FULL resolved。
- `--execute`：仅在前置门通过且预算未被锁定为 closed 时运行。
- 结果写入 `.artifacts/vaf/benchmarks/<run-id>/`，包含 manifest、predictions、harness results、usage、成本上下界与失败分类。

### 5.3 SWE-bench 官方评测

```bash
swebench eval verified \
  --task-repo ./swe-bench-tasks \
  -p predictions.jsonl \
  --run-id <唯一ID> \
  -i <id1> -i <id2> ... -i <id30> \
  -j <workers>
```

- 显式传入 30 个 `-i`，确保 `total_instances=30`。
- `predictions.jsonl` 每行仅含 `instance_id`、`model_name_or_path`、`model_patch`；patch 为纯 git diff。
- 每次尝试使用新 run-id；取消后按 run-id 清理容器。
- Windows 下所有 Python/harness 子进程必须设置 `PYTHONUTF8=1` 与 `PYTHONIOENCODING=utf-8`，避免中文系统默认 GBK 读取 `eval.sh` 失败。
- 官方 v5 本地 image builder 依赖 POSIX `resource` 模块；首选通过 WSL2 Ubuntu 调用固定 Linux venv。Windows 后备路径必须注入仅实现 `RLIMIT_NOFILE/setrlimit` 的兼容 shim，并单独标记为 fallback。
- 当前 Modal 依赖拒绝 Python 3.10（EOL），基准环境必须使用 Python ≥3.11；本机采用用户态 uv 安装 Python 3.12，不依赖 sudo。
- task repo 某些上游 blob 本身含 CRLF；冻结/评测前必须对 `eval.sh`、`patch.diff`、`test.patch`、`gold.patch` 等文本做确定性 CRLF→LF 规范化并记录哈希，不能仅依赖 `core.autocrlf=false`。
- Windows Path.write_text 会把 LF 转回 CRLF；pinned harness 的 `eval.sh` 与 `patch.diff` 写入必须显式使用 `newline="\n"`，并通过幂等 patch 校验。
- 任务容器不挂 Docker socket、宿主凭据或工作区；正式运行使用 WSL2 Ubuntu 或一次性 Linux 环境。

### 5.4 验收映射

- AC-01～AC-05：DP-1～DP-7 单元/集成测试。
- AC-06：`bench/vaf` 控制面与端到端分开报告。
- AC-07～AC-08：SWE-bench Verified-30 真实模型基准。
- AC-09～AC-10：安全负例、故障注入、重放与恢复测试。
- AC-11：Sidebar 契约 + 真实 composition/mount + 缺 Sidebar 回退。
- AC-12～AC-14：trace、声明审计与诚实报告。
