/** Native DSH 0.4.1-alpha.1 operations. No aggregate commit or rollback boundary. */
import type { Context, Events } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type { TeamService } from '@deepseek-ai/dsh-agent-team'
import type {} from '@deepseek-ai/dsh-llm'
import type { Session, SessionEventInput } from '@deepseek-ai/dsh-session'
import type { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import type { SubagentRuntime } from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-tools'
import type { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

/** API support in the pinned driver. Optional services must also be mounted in the current scope. */
const capabilities = Object.freeze({
  tierA: Object.freeze({
    preStepRejection: true,
    modelStreamInterception: true,
    preToolDenialOrApproval: true,
    postToolBlockOrReplace: true,
    validatedSessionBatch: true,
    sessionProjections: true,
    typertControls: true,
    subagents: true,
    agentTeams: true,
  }),
  tierB: Object.freeze({
    wholeTurnAtomicRollback: false,
    unsupported: Object.freeze(['H01', 'H02', 'H03', 'H04', 'H05', 'H06', 'H07', 'H08', 'H09'] as const),
  }),
})

export type HostCapabilityReport = typeof capabilities

/** Listeners belong to the caller's Cordis scope and return individual disposers. */
export function createHostBridge(ctx: Context) {
  return {
    capabilities,
    get subagents(): SubagentRuntime | undefined { return ctx.get('subagents') },
    get agentTeams(): TeamService | undefined { return ctx.get('agentTeams') },

    // The inbox claim and turn/start may already be visible here.
    onPreStep(listener: Events['agent/pre-step']) {
      return ctx.on('agent/pre-step', listener)
    },
    onModelStream(listener: Events['llm/stream']) {
      return ctx.on('llm/stream', listener)
    },
    // Denial prevents dispatch, but tool/call can already be in the log.
    onPreTool(listener: Events['tools/pre-execute']) {
      return ctx.on('tools/pre-execute', listener)
    },
    onPostTool(listener: Events['tools/post-execute']) {
      return ctx.on('tools/post-execute', listener)
    },

    /** One session only. Validation precedes publication. Durability still requires flush. */
    appendBatch(session: Session, inputs: readonly SessionEventInput[]) {
      return session.append(inputs)
    },
    get registerProjection(): SessionProjectionRegistry['register'] {
      const registry = ctx.sessionProjections
      return registry.register.bind(registry)
    },
    /** The service owns its @Remote descriptors, resource readers and invocation checks. */
    mountControls(service: new (ctx: Context) => TypertRemoteService<unknown>) {
      return ctx.plugin(service)
    },
  }
}
