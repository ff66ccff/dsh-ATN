/**
 * `dsh-atn` runtime entry: a Cordis service plugin that owns every ATN network
 * and every Agent the network creates.
 *
 * The bundle patch loads this host row and an ATN preset declaration. The
 * preset's `./tools` row injects the `atn` service this class registers.
 * @module dsh-atn
 */
import { Service, type Context } from '@deepseek-ai/cordis'
import { fiberIsLive } from './cordis-lifecycle.ts'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { assertConfigRelations, Config, type Config as AtnConfig } from './config.ts'
import { AtnRuntime } from './runtime.ts'
import { AtnObserver } from './observer.ts'
import { createHostBridge } from './mesh/dsh/host-bridge.ts'
import { installMeshV2, meshSettings } from './mesh/preset.ts'
export { installMeshV2, meshSettings }
export type { MeshOptions } from './mesh/preset.ts'
import { MeshObserver } from './mesh/observer.ts'

export { default as CcePlugin } from './cce/index.ts'
export * from './cce/index.ts'

export const name = 'atn'
/** Services the runtime needs before it can own networks. */
export const inject = ['agents', 'tools', 'sessions']
export { Config, AtnRuntime }
export { createExactJsonValidator, isTaskAccepted } from './tasks.ts'
export type { TaskValidator, TaskValidationOutcome } from './tasks.ts'
export type { TaskRecord, TaskAcceptance, TaskAcceptanceMetrics } from './schema.ts'
export type { RequesterFeedbackInput } from './requester-feedback.ts'
export { AtnRefusal, INFORMATION_BOUNDARY_REFUSAL_CODES } from './refusal.ts'
export { defineCustodyPolicy, OUTBOUND_CHANNELS } from './information-boundary.ts'
export type { InformationBoundaryRefusalCode } from './refusal.ts'
export type { NetworkOutboundPolicy, OutboundOperation, OutboundChannel, CustodyResolver,
  CustodyPolicyOptions, ArtifactDescriptor, ArtifactIds } from './information-boundary.ts'
export type { NetworkSendPolicy, AtnRuntimeDeps, PeersResult } from './runtime.ts'
export { isFullPeerSummary } from './peer-disclosure.ts'
export type { PeerSummary, FullPeerSummary, CoarsePeerSummary, MinimalPeerSummary, PeerDisclosure, OutcomeCategory } from './peer-disclosure.ts'
export type { KnowledgeMetadata } from './knowledge.ts'
export type { PublishInput, SubstrateMessageView } from './substrate.ts'
export type { SubstrateState, SubstrateMessage } from './schema.ts'
export { ATN_OBSERVATION_RESOURCE, ATN_CONTENT_READER, ATN_METADATA_READER } from './observer-access.ts'
export type { AtnObserverMetadata } from './observer-schema.ts'
export { defineSubstrateReadPolicy, substrateResourceId, ATN_SUBSTRATE_READER } from './substrate-read-policy.ts'
export type { SubstrateReadPolicy, SubstrateReadPolicyOptions } from './substrate-read-policy.ts'
export { ATN_FLEET_READER, fleetNetworkResourceId } from './observer-access.ts'
export type { AtnFleetSnapshot } from './observer-schema.ts'
export * from './mesh/ledger/index.ts'
export { MESH_EVIDENCE_NOT_OWNED, MeshRuntime } from './mesh/index.ts'
export { measureTrace, meterContext } from './mesh/index.ts'
export type {
  ContextMeterReport,
  ContextMetrics,
  MeshActor,
  MeshNative,
  MeshPolicy,
  MeshRange,
  MeshReadResult,
  MeshRef,
  MeshResources,
  Trace,
  TraceEvent,
  TraceKind,
  TraceRoute,
} from './mesh/index.ts'
export { createCustodyGuard, meshLogExclusion, installMeshCustodyMiddleware } from './mesh/index.ts'
export type { Claim, CustodyPolicy, CustodyChannel, CustodyVerdict, MeshCustodyPolicyForSession } from './mesh/index.ts'
export { createHostBridge }
export type { HostCapabilityReport } from './mesh/dsh/host-bridge.ts'
export type { MeshObserverSource, MeshObserverBinding, MeshObserverHistory } from './mesh/observer.ts'
export type { MeshSnapshot } from './mesh/observer-schema.ts'
export {
  MESH_EVENT_JSON_SCHEMA,
  MESH_EVENT_KINDS,
  createMeshEvent,
  meshEventSchema,
  parseMeshEvent,
  parseMeshEventStream,
  serializeMeshEvent,
} from './mesh/index.ts'
export type {
  MeshEvent,
  MeshEventCreateInput,
  MeshEventData,
  MeshEventKind,
  MeshEventValidationContext,
  MeshEventVisibility,
} from './mesh/index.ts'

/**
 * Cordis service plugin for the ATN runtime.
 *
 * The class coordinates host startup and hands the validated configuration to
 * {@link AtnRuntime}; every durable or model-facing decision lives in the
 * runtime so tests can exercise it with an explicit store and clock.
 */
export default class AtnRuntimePlugin extends AtnRuntime {
  /**
   * @param ctx - Plugin context, captured as the owner of ATN-created Agents.
   * @param config - Validated plugin configuration.
   */
  constructor(ctx: Context, config: AtnConfig) {
    assertConfigRelations(config)
    super(ctx, config)
    if (config.enableMeshV3 === true) {
      ctx.inject(['agentPresets', 'sessionProjections', 'llm'], async inner => {
        const { installMeshV3 } = await import('./mesh/v3/preset.ts')
        await installMeshV3(inner, config.meshV3)
      })
    }
    if (config.enableMeshV2) {
      const settings = meshSettings(config.meshV2)
      ctx.inject(['agentPresets', 'sessionProjections', 'systemPrompt'], inner => installMeshV2(inner, settings))
    }
    ctx.inject(['typert'], inner => { inner.plugin(AtnObserver) })
    ctx.inject(['typert', 'remoteAccess', 'meshObserverSource', 'sessions', 'agentPresets'], inner => {
      createHostBridge(inner).mountControls(MeshObserver)
    })
  }

  protected async [Service.init](): Promise<void> {
    // Late sessionData can start the loop asynchronously. Embedded hosts create
    // their first agent as soon as this plugin loads. Only join a live sibling.
    const { parent } = this.ctx.fiber
    for (const loop of this.ctx.registry.get(AgentLoop)?.fibers ?? []) {
      if (loop.parent === parent && fiberIsLive(loop)) await loop.await()
    }
  }
}
