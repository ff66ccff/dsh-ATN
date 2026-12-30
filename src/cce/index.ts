/** Public CCE Mesh host entry and protocol surface. */
export { default } from './plugin.ts'
export * as cceTools from './tools.ts'
export * as cceModelGuard from './model-guard.ts'
export { CceService, type CceServiceOptions } from './plugin.ts'
export { CceRuntime, type Admission, type Broker, type CceRuntimeOptions } from './runtime.ts'
export { CceDshAdapter } from './dsh-adapter.ts'
export { InMemoryJournal, type Journal } from './journal.ts'
export { InMemoryEvidenceStore, type EvidenceStore } from './evidence.ts'
export { Policy, evaluatePolicy, evaluateCommand, POLICY_VERSION } from './policy.ts'
export { BudgetLedger, type BudgetDecision, type BudgetView } from './budget.ts'
export { Market } from './market.ts'
export {
  CceError, artifactHash, commandId, contractId, eventId, missionId, principalId,
  commandSchema, eventSchema, snapshotSchema, emptySnapshot, joinLabels, canFlow,
  type Action, type Artifact, type ArtifactHash, type Attestation, type BudgetReservation,
  type Capability, type CceCommand, type CceErrorCode, type CceEvent, type CceSnapshot,
  type Contract, type ContractInput, type ContractStatus, type LabelSet, type Mission,
  type MissionId, type MissionStatus, type ModelUsage, type PolicyReceipt, type Principal,
  type PrincipalId, type PrincipalKind, type ProvenanceEdge,
} from './protocol.ts'
