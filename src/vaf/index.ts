/** Public VAF host entry, broker, runner, adapter, and protocol surface. */
export { default } from './plugin.ts'
export * as vafTools from './tools.ts'
export { VafService, type VafServiceOptions, type VafWorkflowView } from './plugin.ts'
export { VafRuntime, type VafRuntimeOptions, type ReserveEstimatedRequest, type ReserveEstimatedResult, type SettleReservationRequest } from './runtime.ts'
export { VafDshAdapter, type VafAgentOptions, type VafDshAdapterOptions } from './dsh-adapter.ts'
export { InMemoryJournal, FileJournal, createJournal, type Journal, type JournalPort } from './journal.ts'
export { FileArtifactStore, createArtifactStore, hashArtifactBytes, type ArtifactStore } from './artifact-store.ts'
export { BudgetStore, HARD_CAP_USD, WARNING_USD, budgetKey } from './budget.ts'
export { StaticPriceBook, priceUsage, resolveUsageCost, estimateUsageCost, type PriceBook, type Price, type UsageEstimate } from './price-book.ts'
export { Market, type MarketBroker, type TerminalizePort, type TerminalizeRequest } from './market.ts'
export { Actor, Supervisor, Mailbox, type AgentPort, type AgentStartSpec, type AgentHandleLike } from './actor.ts'
export { Evidence, provenanceClosure } from './evidence.ts'
export { compileContext, estimateTokens } from './context.ts'
export { Policy, evaluatePolicy, evaluateCommand, POLICY_VERSION, type PolicyReceipt } from './policy.ts'
export {
  VafError, artifactHash, commandId, contractId, eventId, missionId, principalId,
  commandSchema, eventSchema, snapshotSchema, emptySnapshot, joinLabels, canFlow,
  type Action, type Artifact, type ArtifactHash, type Attestation, type BudgetReservation,
  type BudgetView, type Capability, type Command, type Contract, type ContractInput,
  type ContractStatus, type ErrorCode, type Event, type LabelSet, type Mission,
  type MissionId, type MissionStatus, type ModelUsage, type Principal,
  type PrincipalId, type PrincipalKind, type ProvenanceEdge, type Snapshot, type VafCommand,
  type VafErrorCode, type VafEvent, type VafSnapshot,
} from './protocol.ts'
