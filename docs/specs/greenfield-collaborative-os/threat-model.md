Status: approved (2026-12-06)

# CCE Mesh 威胁模型与执行边界

> 本文是 [design.md](design.md) 的安全执行基线。目标不是证明“任意自然语言泄漏不可能”，而是定义可执行的主体、能力、信息流、效果和审计契约。

## 1. 资产与对手

### 1.1 资产

- Mission、Contract、Capability、Delegation、Artifact、Evidence/Attestation。
- 模型预算、provider usage、路由选择、缓存条目。
- 事件日志、投影、审计记录、拒绝计数。
- 宿主凭据、工具执行权、文件/数据库/网络访问权。

### 1.2 对手能力

- 控制节点的全部工具输入、自然语言、引用、重试和可选传输字段。
- 猜测 nodeId、taskId、artifactId、sessionId、networkId 和 capability id。
- 重放旧请求、旧 capability、旧日志片段；并发提交撤销与执行。
- 串通多个 Agent，尝试通过引用闭包、缓存、计数、时序和错误消息侧信道推断隐藏信息。
- 以已认证非 owner Peer 调用 RPC 或 Sidebar 控制 API。

### 1.3 信任前提

- DSH Host、已加载插件、认证载体、存储后端和进程内对象属于可信计算基。
- 模型、模型输出、工具参数、Sidebar 输入和不可信传输字段均不可信。
- networkId 是业务分区键，不是认证主体；Session id 也不自动等于权限。
- 不防御恶意宿主插件、进程内对象篡改、物理侧信道或 ATN 之外的宿主能力。

## 2. 主体与原语

- **Principal**：宿主绑定的真实身份，来自 live Agent / Peer，不接受模型自报。
- **Capability**：宿主或策略引擎签发的权限令牌，包含 principal、action、resource scope、expiry、epoch 和 caveat。
- **Delegation**：父 capability 的衰减；子权限必须是父权限子集，不能扩权。
- **Contract**：义务、预算、期限、依赖和验收器；不直接授予权限。
- **Artifact**：内容寻址的数据对象。
- **Attestation**：对 Artifact 的可验证声明，包含 issuer、contract、artifact hash、verdict、labels 和有效期；必须绑定该 Contract 已提交的精确 Artifact hash，labels 与 Artifact metadata 一致。
- **Evidence**：Artifact + Attestation + provenance 的引用闭包。

只有宿主/策略引擎可铸造 capability 和 attestation；Agent 只能请求、持有、衰减和提交证据。

## 3. 标签格与信息流

- 每个 Artifact、Evidence、消息、缓存键和模型请求带 confidentiality 与 integrity 标签。
- 派生产物标签为输入标签的 join（就保密性取更高、就完整性取更低）。
- 读取要求 principal 同时满足 capability 和标签支配关系。
- 转交要求 share capability；declassify 必须由显式权限的宿主主体执行。
- 检索、排序、缓存、引用闭包、观察投影和导出都先过滤再计算。
- 隐藏地址与未知地址返回同一类拒绝；计数、时序、错误文本不得泄露隐藏内容存在性。

## 4. 统一效果 broker

所有模型、工具、UI、存储和观察出口必须经过同一个 admission pipeline：

1. 解析 live principal 与资源。
2. 校验请求 schema、幂等键、revision 和协议状态。
3. 校验 capability、标签、epoch 和策略版本。
4. 原子预留预算/lease/address。
5. 追加事件并确定线性化提交点。
6. 提交后执行 outbox、工具或模型调用。
7. 结算 usage、释放或撤销资源，记录结果。

拒绝发生在步骤 5 之前，不追加业务事件、不消耗地址、不扣预算、不唤醒 Agent。审计拒绝可以单独记录，但必须内容最小化、权限独立，且不能改变业务拒绝原子性。

## 5. DSH 集成的限制

- `remoteAccess` 主要提供 Gateway 方法级 ACL，不能替代 CCE 的资源级 capability 和标签检查。
- 子 Agent 权限在创建时固定，工具过滤主要在创建期生效；不能覆盖在途调用和后续撤销。
- 存储后端的 per-record 批量操作不保证崩溃原子性；不能把“写多个 key”当作单事务。
- `agentTeams` 是根 Session 日志上的 CAS 任务板，不是竞价、预算或 lease 市场。

因此 CCE 必须：

- 在工具执行器和模型调用入口再做一次 epoch/capability 检查。
- 使用单日志提交点 + outbox，而不是跨多个存储键模拟事务。
- 将 Agent Teams 仅作为 adapter/投影，不作为权威调度器。
- 对 Sidebar 控制 API 使用宿主连接准入 + CCE principal/capability 双重检查。

## 6. 并发撤销与在途调用

- 撤销提升 principal/resource 的 epoch。
- 已提交且正在执行的调用不能被“回滚”，但结果标记为 tainted/quarantined。
- 执行前、工具返回后、模型输出提交前分别检查 epoch；发现撤销则停止下游传播。
- 预算预留与模型调用分离：调用前 reserve，调用后 settle；崩溃导致 unknown，不按零费用处理。
- 缓存命中前重新授权；缓存键包含 principal scope、labels、policy version 和 epoch 代际。

## 7. 审计与未知状态

- 业务事件日志是权威状态源；审计日志是派生证据，不能替代业务日志。
- 审计事件只含 principal、action、resource id、拒绝码、时间和策略版本，不含被拒正文。
- provider usage 缺失时保留 unknown；成本报告给已知下界与未知计数，不补零。
- 崩溃恢复读取事件日志与 outbox，重放幂等效果；无法确定的状态进入人工/宿主仲裁队列。
- 重启恢复必须同时验证 CCE Session journal metadata 与其引用的 Evidence bytes；缺失/哈希不匹配 fail-closed，未引用 bytes 在该 Session 恢复时清除。

## 8. 必测负例

- 伪造 sender/role/nodeId/sessionId。
- 重放旧 capability、旧 epoch、旧请求和旧 attestation。
- 并发撤销与工具/模型调用。
- 通过引用闭包、缓存、计数、时序或错误消息探测隐藏内容。
- 存储写入中途崩溃、outbox 重复投递、预算预留后崩溃。
- 非 owner Peer 指名他人 Mission/Session/Artifact。
- Sidebar 控制 API 越权、HMR 重复注册与卸载竞态。
- Agent 串谋、伪造证据、自报完成和 stale acceptance。

## 9. 不做声明

- 不证明任意自然语言 DLP。
- 不证明 networkId 等于租户。
- 不防御恶意宿主或进程内对象篡改。
- 不把审计日志称为不可篡改；只承诺在宿主可信前提下的哈希链与重放验证。
