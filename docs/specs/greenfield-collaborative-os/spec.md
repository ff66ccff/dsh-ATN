Status: approved (2026-12-06)

# CCE Mesh 技术规格：Phase 0–1

> 用户已于 2026-12-06 明确要求按推荐方案直接实施。本规格覆盖可复现基线和首个垂直切片；后续市场、路由、缓存、多主机与形式化轨道另行规格化。

## 1. 目标与边界

### 1.1 交付物

- Phase 0：0.7.0 控制面基线、固定 fixture、原始 JSON 与 `perf.md`。
- Phase 1：单 Mission、静态 Contract DAG、FCFS + lease、单模型预算账本、统一 broker、capability/IFC、append-only journal/snapshot、Artifact/Attestation/provenance、只读 Sidebar 视图。
- 新代码位于 `src/cce/`，旧 0.7.0 实现保持可运行，直到 Phase 1 验收后切换包入口。

### 1.2 明确不做

- 竞价/组合拍卖、工作窃取、动态组织。
- 多模型路由、级联、提示压缩、语义缓存、技能复用。
- 多主机共识、CRDT、MARL、协议自演化。
- 旧八工具协议兼容；允许 major version 断裂。
- 改写历史文档、实验数据或归档。

### 1.3 硬约束

- 所有工具、模型、UI、存储和观察出口经过同一 admission broker。
- 拒绝发生在业务事件、预算、地址和唤醒之前。
- provider usage 未知保持 unknown，不按零费用结算。
- 每个模型可见输入必须可由 session event 重建。
- 控制面 1000× 与成本 ≤1% 是研究 gate，不用控制面数字冒充端到端结果。

## 2. 开源选型结论

| 能力 | 候选 | 结论 | 理由 |
|---|---|---|---|
| Schema/校验 | Zod、schemastery | 复用 Zod | 已是依赖；CCE 内部类型用 Zod 校验，DSH 边界用 schemastery/typert |
| 事件日志 | 自写 append-only journal | 自写薄实现 | Phase 1 单进程、单日志，<300 行；不引入分布式数据库 |
| 内容寻址 | Node crypto SHA-256 | 复用 Node | 无新依赖；Artifact hash 与审计 hash chain 足够 |
| 权限/IFC | 自写确定性策略引擎 | 自写薄实现 | 标签格、capability 子集和 epoch 检查可在一个模块闭合 |
| 持久化 | DSH Session log + storageDomain | 复用宿主 | Mission journal 写 root Session；Artifact 内容按 root Session 分区存 storageDomain per-record domain，缺少 durable domain 时 fail-closed |
| 子 Agent | ctx.subagents / ctx.agentTeams | 仅 adapter | 不把 Team 任务板当作市场或权限系统 |
| Token 估算 | ctx.tokenMeter | 复用 | 只做请求前估算；结算以 provider usage 为准 |
| UI | React + DSH primitives + Better Sidebar | 复用 | 不引入新 UI 框架；共享 store，push/增量优先 |
| 基准 | Node perf_hooks + test kernel | 自写 measurement-only | 零付费调用，真实 Harness kernel，固定 source hash |

未引入新第三方运行时依赖。

## 3. 模块依赖表与共享文件

### 3.1 核心需求

- FR-1：Mission/Contract 生命周期与静态 DAG。
- FR-2：Principal/Capability/Delegation/IFC 与统一 broker。
- FR-3：Artifact/Attestation/Evidence 与 provenance。
- FR-4：预算预留、结算、unknown 与成本账本。
- FR-5：FCFS 认领、lease、失败转移。
- FR-6：Append-only journal、snapshot、确定性投影与重放。
- FR-7：DSH/Sidebar 垂直切片与端到端验收。

### 3.2 模块与独占文件

| 模块 | 责任 | Owned Files |
|---|---|---|
| DP-1 Protocol | 品牌 ID、schema、Command/Event、状态联合 | `src/cce/protocol.ts` |
| DP-2 Journal | 追加、快照、重放、hash chain | `src/cce/journal.ts` |
| DP-3 Policy | capability、标签格、委托、epoch、决策收据 | `src/cce/policy.ts` |
| DP-4 Budget | reserve/settle/unknown、账本投影 | `src/cce/budget.ts` |
| DP-5 Evidence | Artifact hash、Attestation、provenance 闭包 | `src/cce/evidence.ts` |
| DP-6 Market | 静态 DAG、FCFS、lease、失败转移 | `src/cce/market.ts` |
| DP-7 Runtime | application service、broker、command/query 编排 | `src/cce/runtime.ts` |
| DP-8 DSH Adapter | session log、subagent、tokenMeter、Sidebar 路由 | `src/cce/dsh-adapter.ts` |
| DP-9 Client | 只读 Mission/Contract/Evidence/Budget 视图 | `src/client/cce/**` |

### 3.3 FR × DP 依赖表

`X` 表示该模块参与需求；`0` 表示不参与。依赖只能向下。

| FR \ DP | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 |
|---|---|---|---|---|---|---|---|---|---|
| FR-1 | X | X | 0 | 0 | 0 | X | X | X | X |
| FR-2 | X | X | X | 0 | X | 0 | X | X | X |
| FR-3 | X | X | X | 0 | X | 0 | X | X | X |
| FR-4 | X | X | 0 | X | 0 | 0 | X | X | X |
| FR-5 | X | X | X | X | X | X | X | X | X |
| FR-6 | X | X | 0 | X | X | X | X | X | X |
| FR-7 | X | X | X | X | X | X | X | X | X |

右上角无反向依赖；DP-1→DP-9 可顺序锁定接口后并行开发。

### 3.4 共享文件（禁止并行修改）

- `src/index.ts`、`src/client/index.tsx`、`src/client/styles.ts`
- `package.json`、`package-lock.json`、`tsconfig*.json`
- `docs/specs/greenfield-collaborative-os/spec.md`
- `bench/control-plane.ts`

## 4. 核心接口与异常边界

### 4.1 协议原语

```ts
type Brand<Name extends string, Value> = Value & { readonly __brand: Name }
type PrincipalId = Brand<'PrincipalId', string>
type MissionId = Brand<'MissionId', string>
type ContractId = Brand<'ContractId', string>
type ArtifactHash = Brand<'ArtifactHash', string>
type CommandId = Brand<'CommandId', string>
type EventId = Brand<'EventId', string>

type PrincipalKind = 'human' | 'agent' | 'service'
type MissionStatus = 'draft' | 'open' | 'executing' | 'verifying' | 'settled' | 'failed' | 'cancelled'
type ContractStatus = 'open' | 'leased' | 'submitted' | 'accepted' | 'rejected' | 'settled'
type Action = 'principal.register' | 'mission.create' | 'contract.claim' | 'contract.submit' | 'artifact.read'
  | 'artifact.publish' | 'attestation.issue' | 'budget.reserve' | 'budget.settle' | 'capability.issue'
  | 'capability.revoke' | 'observe'

interface LabelSet { readonly confidentiality: number; readonly integrity: number }

interface Principal {
  readonly id: PrincipalId
  readonly kind: PrincipalKind
  readonly displayName: string
  readonly epoch: number
}

interface Mission {
  readonly id: MissionId
  readonly objective: string
  readonly successCriteria: string
  readonly constraints: string
  readonly budget: number
  readonly deadlineAt: number
  readonly status: MissionStatus
  readonly contractIds: readonly ContractId[]
  readonly createdAt: number
}

interface Capability {
  readonly id: string
  readonly issuer: PrincipalId
  readonly principal: PrincipalId
  readonly action: Action
  readonly resource: string
  readonly labels: LabelSet
  readonly expiresAt: number
  readonly epoch: number
  readonly caveats: readonly string[]
  readonly parentId?: string
}

interface Contract {
  readonly id: ContractId
  readonly missionId: MissionId
  readonly description: string
  readonly dependsOn: readonly ContractId[]
  readonly budget: number
  readonly deadlineAt: number
  readonly status: ContractStatus
  readonly submittedArtifactHash?: ArtifactHash
  readonly lease?: { readonly principal: PrincipalId; readonly expiresAt: number }
}

interface Artifact {
  readonly hash: ArtifactHash
  readonly bytes: Uint8Array
  readonly labels: LabelSet
  readonly producer: PrincipalId
}

interface ProvenanceEdge {
  readonly artifactHash: ArtifactHash
  readonly inputArtifactHashes: readonly ArtifactHash[]
  readonly contractId: ContractId
  readonly producer: PrincipalId
  readonly at: number
}

interface Attestation {
  readonly id: string
  readonly artifactHash: ArtifactHash
  readonly contractId: ContractId
  readonly issuer: PrincipalId
  readonly verdict: 'accepted' | 'rejected'
  readonly labels: LabelSet
  readonly createdAt: number
  readonly expiresAt: number
}

interface BudgetReservation {
  readonly id: string
  readonly missionId: MissionId
  readonly contractId?: ContractId
  readonly amount: number
  readonly state: 'reserved' | 'settled' | 'released' | 'unknown'
  readonly usage?: ModelUsage
  readonly createdAt: number
  readonly settledAt?: number
}

interface ModelUsage {
  readonly inputTokens?: number
  readonly outputTokens?: number
  readonly cacheReadTokens?: number
  readonly cacheWriteTokens?: number
  readonly amount?: number
}

interface ContractInput {
  readonly id: ContractId
  readonly description: string
  readonly dependsOn?: readonly ContractId[]
  readonly budget: number
  readonly deadlineAt: number
}

type CceCommand =
  | { readonly type: 'principal.register'; readonly id: CommandId; readonly at: number
      readonly principal: Principal }
  | { readonly type: 'mission.create'; readonly id: CommandId; readonly at: number
      readonly missionId: MissionId; readonly objective: string; readonly successCriteria: string
      readonly constraints: string; readonly budget: number; readonly deadlineAt: number
      readonly contracts: readonly ContractInput[] }
  | { readonly type: 'contract.claim'; readonly id: CommandId; readonly at: number
      readonly missionId: MissionId; readonly contractId: ContractId; readonly leaseMs: number }
  | { readonly type: 'contract.submit'; readonly id: CommandId; readonly at: number
      readonly missionId: MissionId; readonly contractId: ContractId; readonly artifactHash: ArtifactHash }
  | { readonly type: 'artifact.publish'; readonly id: CommandId; readonly at: number
      readonly missionId: MissionId; readonly contractId: ContractId; readonly artifactHash: ArtifactHash
      readonly labels: LabelSet; readonly inputs?: readonly ArtifactHash[] }
  | { readonly type: 'attestation.issue'; readonly id: CommandId; readonly at: number
      readonly missionId: MissionId; readonly contractId: ContractId; readonly artifactHash: ArtifactHash
      readonly verdict: 'accepted' | 'rejected'; readonly labels: LabelSet; readonly expiresAt: number }
  | { readonly type: 'budget.reserve'; readonly id: CommandId; readonly at: number
      readonly missionId: MissionId; readonly contractId?: ContractId; readonly amount: number }
  | { readonly type: 'budget.settle'; readonly id: CommandId; readonly at: number
      readonly reservationId: string; readonly outcome: 'completed' | 'failed' | 'unknown'
      readonly usage?: ModelUsage }
  | { readonly type: 'capability.issue'; readonly id: CommandId; readonly at: number
      readonly capability: Capability }
  | { readonly type: 'capability.revoke'; readonly id: CommandId; readonly at: number
      readonly capabilityId: string; readonly epoch: number }

interface CceEvent {
  readonly id: EventId
  readonly commandId: CommandId
  readonly type: CceCommand['type']
  readonly at: number
  readonly actor: PrincipalId
  readonly actorEpoch: number
  readonly payload: CceCommand
  readonly previousHash: ArtifactHash | null
  readonly hash: ArtifactHash
}

interface PolicyReceipt {
  readonly id: string
  readonly commandId: CommandId
  readonly principal: PrincipalId
  readonly action: Action
  readonly resource: string
  readonly allowed: boolean
  readonly reasonCode: CceErrorCode | null
  readonly policyVersion: string
  readonly epoch: number
  readonly decidedAt: number
}

interface CceSnapshot {
  readonly principals: Readonly<Record<string, Principal>>
  readonly missions: Readonly<Record<string, Mission>>
  readonly contracts: Readonly<Record<string, Contract>>
  readonly capabilities: Readonly<Record<string, Capability>>
  readonly artifacts: Readonly<Record<string, Omit<Artifact, 'bytes'>>>
  readonly attestations: Readonly<Record<string, Attestation>>
  readonly provenance: Readonly<Record<string, readonly ProvenanceEdge[]>>
  readonly budget: Readonly<Record<string, BudgetReservation>>
  readonly revokedCapabilities: Readonly<Record<string, number>>
  readonly lastHash: ArtifactHash | null
  readonly eventCount: number
}

type CceErrorCode =
  | 'invalid-request' | 'not-live-principal' | 'capability-missing'
  | 'capability-expired' | 'capability-revoked' | 'label-denied'
  | 'epoch-stale' | 'budget-exceeded' | 'invalid-transition'
  | 'lease-expired' | 'already-claimed' | 'unknown-resource'
  | 'idempotency-conflict' | 'journal-corrupt' | 'usage-unknown' | 'committed-unknown'

class CceError extends Error {
  constructor(readonly code: CceErrorCode, message: string, readonly details?: Readonly<Record<string, unknown>>) {
    super(message)
    this.name = 'CceError'
  }
}
```

协议模块还需导出：

- 品牌构造器：`principalId`、`missionId`、`contractId`、`artifactHash`、`commandId`、`eventId`。
- Zod schema：`labelSetSchema`、`principalSchema`、`missionSchema`、`capabilitySchema`、`contractSchema`、`artifactMetadataSchema`、`attestationSchema`、`budgetReservationSchema`、`commandSchema`、`eventSchema`、`snapshotSchema`。
- 标签运算：`joinLabels`、`canFlow`。
- 空快照：`emptySnapshot`。
- 错误：`CceError` 与 `CceErrorCode`。

#### 4.1.1 标签、资源与委托规则

- `joinLabels`：confidentiality 取 `max`，integrity 取 `min`。
- `canFlow(source, destination)`：`source.confidentiality <= destination.confidentiality` 且 `source.integrity >= destination.integrity`。
- 资源匹配仅支持精确字符串或 `prefix:*` 前缀；不接受空泛全局通配。
- 委托 capability 必须设置 `parentId`，且：action 相同、resource 相同或更窄、confidentiality 不低于父能力、integrity 不高于父能力、expiry 不晚于父能力、caveats 包含父能力全部 caveats。
- Phase 1 委托保持相同 principal；跨 principal 委托后置。
- `capability.revoke` 不删除 capability，而是在 `revokedCapabilities[capabilityId]` 记录最大撤销 epoch；撤销 epoch >= capability epoch 时拒绝。

#### 4.1.2 稳定 ID 派生

- `event.id = event-<n>`，n 为追加顺序（从 1 开始）。
- `attestation.id = attestation-<event.id>`。
- `reservation.id = reservation-<event.id>`。
- `commandId` 由调用方提供，必须稳定；Runtime 在 hostNow 规范化前按 id 查找首次 event，比较时忽略 runtime-owned `at`（用 existing.at 归一）。同 id 同业务 payload/actor 幂等返回首次 event，同 id 异业务 payload/actor 返回 `idempotency-conflict`。

### 4.2 Journal 与 Broker

```ts
interface Journal {
  append(event: CceEvent): Promise<CceEvent>
  snapshot(): CceSnapshot
  replay(events: readonly CceEvent[]): CceSnapshot
}

interface Admission {
  readonly accepted: true
  readonly event: CceEvent
  readonly receipt: PolicyReceipt
}

interface Broker {
  admit(command: CceCommand, principal: PrincipalId): Promise<Admission>
}
```

- 所有命令先校验 schema、幂等键、revision、capability、labels、epoch 和预算。
- 业务事件追加是线性化提交点；outbox、Agent 唤醒和工具调用发生在提交后。
- 拒绝使用稳定错误码，不包含被拒正文或隐藏资源存在性。
- 崩溃恢复重放 journal 与 outbox；无法确定的状态进入 `unknown`。

#### 4.2.1 Journal 规范

```ts
export interface Journal {
  append(command: CceCommand, actor: PrincipalId): Promise<CceEvent>
  lookup(commandId: CommandId): CceEvent | undefined
  runExclusive<T>(operation: () => Promise<T>): Promise<T>
  snapshot(): CceSnapshot
  replay(events: readonly CceEvent[]): CceSnapshot
  events(): readonly CceEvent[]
}

export class InMemoryJournal implements Journal {
  constructor(seed?: readonly CceEvent[])
}
```

- Canonical JSON：对象键按字典序递归排序，数组保持顺序，无空白，UTF-8 编码；非有限数字拒绝。
- Hash 输入：`{ id, commandId, type, at, actor, actorEpoch, payload, previousHash }` 的 canonical JSON；SHA-256 输出为 64 位小写 hex。
- Genesis `previousHash = null`；后续事件必须等于前一事件 hash。
- `append` 校验 command schema，计算 event id/hash，追加后更新 snapshot 与 command index。
- 构造与 `replay` 验证 event schema、id 序列、previousHash、hash、commandId 幂等；失败抛 `CceError('journal-corrupt', ...)`。
- 投影规则：
  - `principal.register`：写入/更新 principal。
  - `mission.create`：创建 open Mission 与 open Contracts。
  - `contract.claim`：仅 open 可认领，写 lease 并设 leased；随后重算 Mission 状态（`executing`）。
  - `contract.submit`：仅当前 lease holder 且提交 Artifact 已发布时可提交；记录提交的精确 hash，设 submitted 并清 lease。
  - Mission 状态不由命令写入，而是纯投影：任一 Contract rejected → `failed`；全部 accepted/settled → `settled`；全部 submitted 及以上 → `verifying`；任一 Contract 已离开 open → `executing`；否则 `open`。
  - `artifact.publish`：写 Artifact metadata 与 ProvenanceEdge；同 hash 同内容幂等，冲突报 `invalid-transition`。
  - `attestation.issue`：仅可验收该 Contract 最近提交的精确 Artifact hash，labels 必须与 Artifact metadata 相等；写 Attestation，并按 verdict 将 Contract 设 accepted/rejected。
  - `budget.reserve`：写 reserved BudgetReservation。
  - `budget.settle`：写 settled/unknown；unknown 不补零。
  - `capability.issue`：写 capability。
  - `capability.revoke`：写 revokedCapabilities 最大 epoch。
- Journal 不决定权限、预算充足或任务质量；这些由 broker/policy/budget/market 在 append 前判定。

### 4.3 Budget Ledger 契约

```ts
interface BudgetView {
  readonly missionId: MissionId
  readonly total: number
  readonly reserved: number
  readonly settled: number
  readonly unknown: number
  readonly available: number
}

interface BudgetDecision {
  readonly allowed: boolean
  readonly reasonCode: CceErrorCode | null
  readonly view: BudgetView
}

class BudgetLedger {
  constructor(snapshot: CceSnapshot)
  decideReserve(command: Extract<CceCommand, { type: 'budget.reserve' }>, actor: PrincipalId): BudgetDecision
  decideSettle(command: Extract<CceCommand, { type: 'budget.settle' }>, actor: PrincipalId): BudgetDecision
  view(missionId: MissionId): BudgetView
}
```

- `reserved` 为 state=reserved 的 amount；`unknown` 为 state=unknown 的 amount；`settled` 为 state=settled 的 usage.amount。
- `available = total - reserved - settled - unknown`；unknown 按保守占用处理。
- reserve 仅允许 open/executing/verifying Mission，且 amount <= available。
- settle 仅允许 live human/service principal；completed/failed 必须带 usage.amount，否则调用方必须使用 outcome=unknown。
- 已 settled 的 reservation 不接受不同结算命令；相同 commandId 幂等由 Journal 处理。

### 4.4 Evidence Store 契约

```ts
interface EvidenceStore {
  put(artifact: Artifact, edge: ProvenanceEdge): Promise<void>
  get(hash: ArtifactHash): Promise<Uint8Array | undefined>
  verify(hash: ArtifactHash, bytes: Uint8Array): boolean
  closure(hash: ArtifactHash, snapshot: CceSnapshot): readonly ArtifactHash[]
  deriveLabels(inputs: readonly ArtifactHash[], snapshot: CceSnapshot): LabelSet
  validateAttestation(snapshot: CceSnapshot, command: Extract<CceCommand, { type: 'attestation.issue' }>, actor: PrincipalId, now: number): void
}

class InMemoryEvidenceStore implements EvidenceStore {}
class StorageDomainEvidenceStore implements EvidenceStore {}
```

- `put` 验证 SHA-256、labels、producer 与 provenance edge，但不替代 broker 授权。
- `get` 是可信宿主读取原语；对外读取必须先由 broker 授权。
- `StorageDomainEvidenceStore` 按 root Session 隔离、用 schema 化 base64 记录耐久保存任意 bytes；attach 时与 Session journal 的 metadata/provenance 核对 hash/labels/producer/edge，缺失或不匹配内容 fail-closed，并清理该 Session 未被 journal 引用的 orphan bytes。
- `closure` 按 snapshot.provenance 递归去重排序；缺失输入返回 `unknown-resource`。
- `deriveLabels` 对输入 Artifact labels 做 join；无输入返回 `{0,0}`。
- `validateAttestation` 要求 Artifact 存在且其 hash 与该 Contract 的 `submittedArtifactHash` 完全相同；Attestation labels 必须与 Artifact metadata labels 相等；Contract 必须属于同一 Mission 且处于 submitted；actor 必须是 live human/service，且 `command.expiresAt > host now`。

### 4.5 Market 契约

```ts
class Market {
  constructor(snapshot: CceSnapshot)
  readyContracts(missionId: MissionId): readonly Contract[]
  decideClaim(command: Extract<CceCommand, { type: 'contract.claim' }>, actor: PrincipalId): Contract
  decideSubmit(command: Extract<CceCommand, { type: 'contract.submit' }>, actor: PrincipalId): Contract
  expiredLeases(at: number): readonly Contract[]
}
```

- ready 条件：Contract open、所有 dependsOn 为 accepted/settled、Mission 未终态；按 deadlineAt、id 稳定排序。
- claim 允许 open 或 lease.expiresAt <= command.at 的 leased Contract；后者视为失败转移。
- submit 仅允许当前 lease holder 且 lease.expiresAt > command.at。
- Market 只做纯判定；状态提交由 Journal 负责。

### 4.6 Runtime 与 Broker 契约

```ts
interface CceRuntimeOptions { readonly now: () => number }

class CceRuntime {
  constructor(journal: Journal, evidence: EvidenceStore, options: CceRuntimeOptions)
  admit(command: CceCommand, actor: PrincipalId): Promise<Admission>
  publishArtifact(command: Extract<CceCommand, { type: 'artifact.publish' }>, actor: PrincipalId, bytes: Uint8Array): Promise<Admission>
  registerPrincipal(command: Extract<CceCommand, { type: 'principal.register' }>, actor: PrincipalId): Promise<Admission>
  createMission(command: Extract<CceCommand, { type: 'mission.create' }>, actor: PrincipalId): Promise<Admission>
  claim(command: Extract<CceCommand, { type: 'contract.claim' }>, actor: PrincipalId): Promise<Admission>
  submit(command: Extract<CceCommand, { type: 'contract.submit' }>, actor: PrincipalId): Promise<Admission>
  attest(command: Extract<CceCommand, { type: 'attestation.issue' }>, actor: PrincipalId): Promise<Admission>
  reserve(command: Extract<CceCommand, { type: 'budget.reserve' }>, actor: PrincipalId): Promise<Admission>
  settle(command: Extract<CceCommand, { type: 'budget.settle' }>, actor: PrincipalId): Promise<Admission>
  snapshot(): CceSnapshot
  eventsSince(cursor: number): readonly CceEvent[]
}
```

Broker 顺序固定为：

1. Zod 解析 command。
2. Journal lookup 原始 id 幂等检查；同 id 同 actor/业务 payload 返回首次 event，冲突抛 `idempotency-conflict`。
3. 将 command.at 规范化为 hostNow，并通过 `journal.runExclusive` 包住后续判定与 append。
4. `evaluateCommand(snapshot, command, actor, hostNow)`；拒绝立即抛稳定 `CceError`。
5. 模块纯判定：Market、BudgetLedger、EvidenceStore 或静态 DAG 校验。
6. Journal append 作为线性化提交点。
7. 提交后返回 Admission；outbox 由 `eventsSince` 派生。

- `publishArtifact` 在授权与模块判定通过后写入 content-addressed bytes，再 append journal；append 失败留下 orphan content，由 root Session 下次 attach/recovery 时清理，不产生未授权业务写入。
- Artifact labels 必须等于输入 Artifact labels 的 join；不得由模型低报。宿主先签发并校验每个 input 的 `artifact.read` capability，再读取 metadata 派生 labels；模型工具不得在 broker 前读取 input metadata，unknown input 统一 `label-denied`。
- Mission.create 校验 Contract id 唯一、依赖存在、无环、Contract 预算合计不超过 Mission 预算。
- budget.reserve 带 contractId 时，Contract 必须存在且属于同一 Mission。
- Runtime 在幂等检查前将 command.at 规范化为宿主 now()；此后 command.at 是可信时间。Policy 仍直接使用 hostNow 防御回绕，Market/Journal 使用规范化后的 command.at 判定 lease。

### 4.7 DSH Adapter 契约

```ts
interface CceDshAdapter {
  readonly runtime: CceRuntime
  attachSession(session: Session): Promise<void>
  snapshot(session: Session): CceSnapshot
  events(session: Session, cursor: number): readonly CceEvent[]
  admitFromAgent(agent: Agent, command: CceCommand): Promise<Admission>
}
```

- live Agent 映射为 `Principal { id: principalId(agent.id), kind: 'agent', displayName, epoch: 0 }`；host/service 主体由宿主显式注册。
- 每个 accepted CceEvent 通过 `appendPluginRecord(session, 'plugin:cce/event', event)` 以 ignorable plugin record 追加到 root Session；读取用 `pluginRecordOf` 映射。
- Adapter 按 Session 维护 runtime cursor/lastHash；mirror 使用 `eventsSince(cursor)`，校验 Session 日志是 runtime 日志的前缀且 hash 连续，再追加缺失事件；分歧 fail-closed。
- `cce` session projection 从 `plugin:cce/event` 重建 CceSnapshot；客户端只读该投影。
- `admitFromAgent` 从真实 live Agent 取 principal，不接受模型自报身份。
- provider usage 必须由调用方按具体 reservation/调用显式提供；adapter 不得用 Session 最后一条 assistant usage 推断结算。缺失 usage 的 completed/failed 结算转为 unknown。
- admit/settle 在提交前复检 live Agent；提交后复检失败抛 `committed-unknown`，不得伪装成无副作用拒绝。

### 4.8 Client 契约

```tsx
interface CceViewProps {
  readonly snapshot?: CceSnapshot
  readonly loading: boolean
  readonly stale: boolean
  readonly error?: string
  readonly onRetry?: () => void
}
```

- 只读 Mission/Contract/Evidence/Budget 四个分区。
- 必须覆盖 loading、empty、stale/disconnected、error/retry、permission-denied。
- 使用 DSH locale 与 primitives；颜色不是唯一状态通道；支持键盘与 reduced motion。
- Sidebar 不可用时保留顶栏回退；不得把 Tab 注册当作授权边界。

### 4.9 状态归属

- Mission/Contract/lease：Market + Journal。
- Capability/Policy receipt：Policy + Journal。
- Artifact 内容：Evidence store；hash/Attestation/provenance：Journal。
- Budget reservation/settlement：Budget + Journal。
- Client 只读投影：Journal snapshot 的纯函数投影。

## 4.10 模型工具与预算前置闸门

CCE preset 必须注册模型工具，所有工具从 live Agent 取 principal 并调用同一 broker：

- `cce_create_mission`：创建 Mission 与静态 Contract DAG。
- `cce_claim`：认领 ready Contract。
- `cce_publish`：发布 Artifact，labels 由输入证据派生。
- `cce_submit`：提交 Artifact hash。
- `cce_status`：读取当前 Session 的模型安全摘要，仅含 Mission/Contract/Budget；宿主签发 exact observe capability 后授权，不返回 Artifact、Attestation、provenance、capability 或 principal 明细。

CceService 在首次接入 live Agent 时注册 Session 内 principal，并按 baseline action set（mission.create、contract.claim/submit、artifact.publish/read、budget.reserve）在命令到达时由宿主签发**精确 resource** capability；不发放无法匹配现有 ID 字面量的通配符，epoch 与 Agent 一致。

模型步骤在 `agent/pre-step` 前通过预算闸门：

- 无 active Mission 时允许一次 bootstrap 步骤，供模型创建 Mission。
- 有 active Mission 时，Agent 必须持有 budget.reserve capability；闸门预留 1 个预算单位并记录 reservation。
- `step/end` 后按该 reservation 结算 1 个单位；若步骤未正常结束或 Session 销毁，标记 unknown。
- 无 capability 或预算不足时拒绝模型步骤。provider token usage 仍按真实 usage 显式结算，未知保持 unknown。

## 4.11 Session 级服务与重启恢复

- `CceService` 按 root Session 维护独立 journal/evidence/runtime/adapter，禁止跨 Session 共享 Mission 或 Evidence。
- attach 已存在 Session 时，若 runtime 为空则从 `plugin:cce/event` 恢复 journal/runtime；若非空则校验 Session 事件是 runtime 日志的连续前缀。
- 恢复后新事件必须延续原 event id 与 previousHash；分歧 fail-closed。

## 4.12 增量客户端传输与顶栏回退

- Typert 提供 `cce/events(sessionId, cursor, signal)`，按 owner 授权返回增量事件。
- Sidebar store 首次读取 snapshot，然后按 cursor 增量拉取事件并应用到浏览器安全投影；断档时重新拉取 snapshot。
- 无 Better Sidebar 时，CCE header action 使用同一 store 在 Modal 中呈现只读投影。

## 6. Phase 2：成本与质量门（规格已定，尚未执行）

本节定义 99% 成本与质量不退化两项硬验收门的**可执行协议**。截至 2026-12-06，**没有任何一次真实模型运行被执行**：本机既无 `DEEPSEEK_API_KEY`、也无 `OPENCODE_API_KEY`，且本轮未获付费授权。任何据此声称的成本或质量结论都无效。

### 6.1 对照臂

| 臂 | 说明 |
|---|---|
| `single` | 单智能体，直接读证据并提交答案 |
| `native-team` | Harness 原生 Team 任务板 + 可继续 subagent |
| `cce` | CCE preset：Mission + 单 Contract + Artifact 提交，模型只经 `cce_*` 工具 |

### 6.2 等预算规则

- 每个臂获得相同的每 Agent 步数、相同的总模型调用上限、相同的输出 token 上限。
- 预算由宿主 admission 强制；任一臂超限即该次运行判失败，不重试、不补齐。
- 三个臂使用同一 fixture、同一模型、同一温度/effort、同一工具集之外无额外提示。

### 6.3 指标定义

- **每次成功任务成本** = 该臂全部已计费调用成本 / 通过验收的任务数；失败任务成本计入分母。
- **质量** = 宿主独立判定（精确 JSON 与 fixture oracle），不是模型自评，也不是本插件的验收器。
- **协议开销** = 模型可见的工具 schema 字节 + 工具往返次数 + 工具结果字节；与 token 成本分开报告。
- 未知 usage 保持 `unknown`，不得按 0 计入；`unknown` 存在时该臂成本区间只能给上下界。

### 6.4 停止与裁决条件

- 任一次运行出现 `unknown` 成本即停止该臂统计，先修复计量再重跑。
- 配对样本不足 14 个 seed 时只报区间，不报点估计，也不宣称 99%。
- 质量门：`cce` 的精确通过率置信区间下界不得低于 `single` 的上界（非劣性），否则该版本不得作为默认 preset。
- 成本门：只有在质量门通过后，才允许比较每次成功任务成本；未通过则成本数字仅作诊断。

### 6.5 前置条件

- 授权并配置 `DEEPSEEK_API_KEY`（或 `OPENCODE_API_KEY`），明确允许付费调用与预算上限。
- 运行 `experiments/run.ts` 的等预算批次，产物写入 `.artifacts/`，原始 JSON 不改写。

### 6.6 序贯设计（V4 预注册选项，降低门禁执行成本）

固定样本设计要跑满全部配对；序贯设计在预设查看点上提前决策，可在**同一类错误控制**下显著减少付费运行次数。实现：`experiments/sequential-plan.ts`；测试：`tests/unit/cce/sequential-plan.test.ts`。

- 统计量：仅用不一致对（discordant pairs）的单侧精确符号检验。
- 多查看点误差：第 k 个查看点花 `alpha/K`（Bonferroni），用并集界保证总体 type-I ≤ alpha，不依赖联合分布假设。
- 提前停止：达到显著性即停；若“剩余全部获胜或全部打平”仍达不到最终边界，则因徒劳而停。
- 全程确定性算术：无随机数、无 provider 调用。

备择假设（不一致率 0.5、效应 0.3）下的精确枚举结果：

| 最大配对 | 查看点 | 每点 alpha | 检验效能 | 期望配对 | 相对跑满节省 | 零假设下 type-I |
|---:|---|---:|---:|---:|---:|---:|
| 16 | 8,16 | 0.025 | 0.272 | 15.24 | 4.8% | 0.0111 |
| 32 | 16,32 | 0.025 | 0.644 | 27.74 | 13.3% | 0.0211 |
| 64 | 32,64 | 0.025 | 0.933 | 44.01 | **31.2%** | 0.0257 |
| 64 | 16,32,48,64 | 0.0125 | 0.902 | 40.57 | **36.6%** | 0.0189 |

裁决：

- 64 配对、2–4 个查看点可把期望付费配对从 64 降到 40–44（节省 31–37%），type-I 仍被并集界压住。
- Bonferroni 比 spending function 保守：同样最大样本下效能 0.93 vs 0.97，这是为**精确**误差控制付出的代价。
- 16/32 配对在此效应下效能不足，不应作为正式设计。
- 属 **V4**，与已冻结的 V3 五臂设计并存；使用前必须注册查看点，事后更改查看点或边界即作废。

## 5. 测试入口与验证命令

### 5.1 单元测试

```bash
node --import tsx/esm --test "tests/unit/cce/**/*.test.ts"
```

覆盖：标签格、capability 子集、epoch 撤销、拒绝零副作用、预算 unknown、journal 字节一致重放、Artifact hash 与 provenance 闭包、FCFS/lease 状态机。

### 5.2 集成测试

```bash
node --import tsx/esm --test "tests/integration/cce/**/*.test.ts"
```

覆盖：真实 Harness kernel + CCE runtime、单 Mission 静态 DAG、工具 broker、崩溃注入、重复投递、Sidebar 只读投影。

### 5.3 客户端与工程门禁

```bash
npm run typecheck
npm run test:client
npm test
```

### 5.4 性能基线

```bash
node --expose-gc --import tsx/esm bench/control-plane.ts \
  --nodes 8 --tasks 64 --messages 128 --samples 100 --warmup 5
node --expose-gc --import tsx/esm bench/control-plane.ts \
  --nodes 32 --tasks 256 --messages 128 --samples 100 --warmup 5
node --expose-gc --import tsx/esm bench/control-plane.ts \
  --nodes 128 --tasks 1024 --messages 128 --samples 100 --warmup 5
```

原始结果写入 `.artifacts/bench/`，摘要与限制写入 `perf.md`。
