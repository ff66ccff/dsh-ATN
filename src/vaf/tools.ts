/**
 * Minimal VAF model tool surface. Every call resolves the exact live Agent and
 * delegates admission to the VAF service/broker.
 *
 * @module dsh-atn/vaf/tools
 */

import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import {
  VafError,
  artifactHash,
  commandId,
  contractId,
  missionId,
  type CommandId,
  type VafCommand,
} from './protocol.ts'

export const name = 'vaf-tools'
export const inject = ['tools', 'vaf']

function toJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

function renderJson(_args: unknown, value: JsonValue): { type: 'text'; text: string }[] {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }]
}

const jsonOutput = { schema: { type: 'json' } as const, render: renderJson }

function requireAgent(exec: ToolRunContext): Agent {
  const agent = exec.agent
  if (agent === undefined) throw new VafError('not-live-principal', 'this VAF tool requires a calling agent')
  return agent
}

async function ensureCaller(ctx: Context, exec: ToolRunContext): Promise<Agent> {
  const agent = requireAgent(exec)
  await ctx.vaf.ensureAgent(agent)
  await ctx.vaf.beforeTool(agent, exec.toolStep)
  return agent
}

function callerSession(ctx: Context, agent: Agent) {
  const subagents = ctx.get('subagents')
  return subagents?.rootOf(agent).session ?? agent.session
}

function toolCommandId(agent: Agent, type: string, payload: unknown): CommandId {
  const digest = createHash('sha256').update(JSON.stringify({ agent: agent.id, type, payload })).digest('hex')
  return commandId('vaf:tool:' + type + ':' + digest)
}

function reuseToolCommand<T extends VafCommand>(ctx: Context, agent: Agent, command: T): T {
  const session = callerSession(ctx, agent)
  const principal = ctx.vaf.adapter(session).principalOf(agent).id
  return ctx.vaf.runtime(session).reuseCommittedCommand(command, principal)
}

/** Register exactly the six VAF model tools on a host or child Agent scope. */
export function registerVafTools(ctx: Context): void {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'vaf_start_mission',
    description: 'Create a VAF Mission and its initial Contract DAG.',
    parameters: {
      missionId: { type: 'string', required: true, description: 'Stable Mission id.' },
      objective: { type: 'string', required: true, description: 'Shared Mission objective.' },
      successCriteria: { type: 'string', required: true, description: 'How the Mission decides success.' },
      constraints: { type: 'string', required: true, description: 'Constraints every Contract must respect.' },
      budget: { type: 'number', required: true, description: 'Total Mission budget in USD.' },
      deadlineAt: { type: 'integer', required: true, description: 'Absolute Mission deadline in epoch milliseconds.' },
      contracts: {
        type: 'array', required: true, description: 'Initial Contract DAG.',
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            id: { type: 'string', required: true, description: 'Stable Contract id.' },
            description: { type: 'string', required: true, description: 'Work assigned to this Contract.' },
            dependsOn: { type: 'array', items: { type: 'string' }, description: 'Contract ids that must be accepted first.' },
            budget: { type: 'number', required: true, description: 'Contract budget in USD.' },
            deadlineAt: { type: 'integer', required: true, description: 'Absolute Contract deadline in epoch milliseconds.' },
          },
        },
      },
    },
    output: jsonOutput,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const agent = await ensureCaller(ctx, exec)
      const contracts = args.contracts.map(contract => ({
        id: contractId(contract.id), description: contract.description,
        ...(contract.dependsOn === undefined ? {} : { dependsOn: contract.dependsOn.map(contractId) }),
        budget: contract.budget, deadlineAt: contract.deadlineAt,
      }))
      const payload = {
        missionId: missionId(args.missionId), objective: args.objective, successCriteria: args.successCriteria,
        constraints: args.constraints, budget: args.budget, deadlineAt: args.deadlineAt, contracts,
      }
      const command: Extract<VafCommand, { type: 'mission.create' }> = reuseToolCommand(ctx, agent, {
        type: 'mission.create', id: toolCommandId(agent, 'mission.create', payload), at: ctx.vaf.now(), ...payload,
      })
      return toJson(await ctx.vaf.startMission(agent, command))
    },
  })), 'vaf_start_mission')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'vaf_read',
    description: 'Read authorized VAF Artifact bytes and provenance closure.',
    parameters: {
      missionId: { type: 'string', required: true, description: 'Mission id.' },
      artifactHash: { type: 'string', required: true, description: 'Artifact SHA-256 hash.' },
    },
    output: jsonOutput,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const agent = await ensureCaller(ctx, exec)
      const payload = { missionId: missionId(args.missionId), artifactHash: artifactHash(args.artifactHash) }
      const command: Extract<VafCommand, { type: 'artifact.read' }> = reuseToolCommand(ctx, agent, {
        type: 'artifact.read', id: toolCommandId(agent, 'artifact.read', payload), at: ctx.vaf.now(), ...payload,
      })
      return toJson(await ctx.vaf.readArtifact(agent, command))
    },
  })), 'vaf_read')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'vaf_search',
    description: 'Search authorized Artifact evidence within one Mission and return bounded provenance-safe hits.',
    parameters: {
      missionId: { type: 'string', required: true, description: 'Mission id that scopes the search.' },
      query: { type: 'string', required: true, description: 'Case-insensitive Artifact text query.' },
      limit: { type: 'integer', description: 'Maximum evidence hits to return (1-20; default 20).' },
    },
    output: jsonOutput,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const agent = await ensureCaller(ctx, exec)
      const payload = {
        missionId: missionId(args.missionId), query: args.query, limit: Math.min(args.limit ?? 20, 20),
      }
      const command: Extract<VafCommand, { type: 'artifact.search' }> = reuseToolCommand(ctx, agent, {
        type: 'artifact.search', id: toolCommandId(agent, 'artifact.search', payload), at: ctx.vaf.now(), ...payload,
      })
      return toJson(await ctx.vaf.searchArtifacts(agent, command))
    },
  })), 'vaf_search')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'vaf_publish',
    description: 'Persist UTF-8 VAF Artifact bytes and admit their provenance.',
    parameters: {
      missionId: { type: 'string', required: true, description: 'Mission id.' },
      contractId: { type: 'string', required: true, description: 'Producing Contract id.' },
      content: { type: 'string', required: true, description: 'UTF-8 Artifact content; the host computes SHA-256.' },
      inputs: { type: 'array', items: { type: 'string' }, description: 'Existing Artifact hashes used as provenance inputs.' },
    },
    output: jsonOutput,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const agent = await ensureCaller(ctx, exec)
      const bytes = new TextEncoder().encode(args.content)
      const hash = artifactHash(createHash('sha256').update(bytes).digest('hex'))
      const payload = {
        missionId: missionId(args.missionId), contractId: contractId(args.contractId), artifactHash: hash,
        labels: { confidentiality: 0, integrity: 0 }, inputs: (args.inputs ?? []).map(artifactHash),
      }
      const command: Extract<VafCommand, { type: 'artifact.publish' }> = reuseToolCommand(ctx, agent, {
        type: 'artifact.publish', id: toolCommandId(agent, 'artifact.publish', payload), at: ctx.vaf.now(), ...payload,
      })
      return toJson(await ctx.vaf.publishArtifact(agent, command, bytes))
    },
  })), 'vaf_publish')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'vaf_submit',
    description: 'Submit a published Artifact for the live Agent leased Contract.',
    parameters: {
      missionId: { type: 'string', required: true, description: 'Mission id.' },
      contractId: { type: 'string', required: true, description: 'Leased Contract id.' },
      artifactHash: { type: 'string', required: true, description: 'Published Artifact SHA-256 hash.' },
    },
    output: jsonOutput,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const agent = await ensureCaller(ctx, exec)
      const payload = { missionId: missionId(args.missionId), contractId: contractId(args.contractId), artifactHash: artifactHash(args.artifactHash) }
      const command: Extract<VafCommand, { type: 'contract.submit' }> = reuseToolCommand(ctx, agent, {
        type: 'contract.submit', id: toolCommandId(agent, 'contract.submit', payload), at: ctx.vaf.now(), ...payload,
      })
      return toJson(await ctx.vaf.submitArtifact(agent, command))
    },
  })), 'vaf_submit')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'vaf_status',
    description: 'Read the policy-authorized Mission, Contract, Artifact, and Budget summary.',
    parameters: {
      missionId: { type: 'string', description: 'Optional Mission scope.' },
      contractId: { type: 'string', description: 'Optional Contract scope.' },
    },
    output: jsonOutput,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const agent = await ensureCaller(ctx, exec)
      return toJson(await ctx.vaf.modelStatus(agent, args.missionId, args.contractId))
    },
  })), 'vaf_status')
}

/** Cordis plugin entry for preset or host-wide registration. */
export function apply(ctx: Context): void {
  registerVafTools(ctx)
}
