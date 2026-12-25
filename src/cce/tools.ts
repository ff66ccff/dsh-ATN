/**
 * CCE model tools. Every call resolves its principal from the exact live Agent
 * carried by the tool execution context and delegates to the CCE service.
 *
 * @module dsh-atn/cce/tools
 */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import {
  artifactHash,
  commandId,
  contractId,
  missionId,
  type CommandId,
} from './protocol.ts'

/** Cordis plugin name. */
export const name = 'cce-tools'

/** The tools entry needs the tool registry and the Session-scoped CCE service. */
export const inject = ['tools', 'cce']

function toJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

function renderJson(_args: unknown, value: JsonValue): { type: 'text'; text: string }[] {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }]
}

const jsonOutput = { schema: { type: 'json' } as const, render: renderJson }

function requireAgent(exec: ToolRunContext): Agent {
  const agent = exec.agent
  if (agent === undefined) throw new Error('this CCE tool requires a calling agent')
  return agent
}

async function ensureCaller(ctx: Context, exec: ToolRunContext): Promise<Agent> {
  const agent = requireAgent(exec)
  await ctx.cce.ensureAgent(agent)
  return agent
}

function toolCommandId(agent: Agent, type: string, payload: unknown): CommandId {
  const digest = createHash('sha256').update(JSON.stringify({ agent: agent.id, type, payload })).digest('hex')
  return commandId(`cce:tool:${type}:${digest}`)
}

/** Register the five CCE model tools against the live Session-scoped service. */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'cce_create_mission',
    description: 'Create one CCE Mission with a static Contract DAG in the current Session.',
    parameters: {
      missionId: { type: 'string', required: true, description: 'Stable Mission id.' },
      objective: { type: 'string', required: true, description: 'Shared Mission objective.' },
      successCriteria: { type: 'string', required: true, description: 'How the Mission decides success.' },
      constraints: { type: 'string', required: true, description: 'Constraints every Contract must respect.' },
      budget: { type: 'number', required: true, description: 'Total Mission budget in CCE units.' },
      deadlineAt: { type: 'integer', required: true, description: 'Absolute Mission deadline in epoch milliseconds.' },
      contracts: {
        type: 'array',
        required: true,
        description: 'Static Contract DAG; ids must be unique and dependencies acyclic.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', required: true, description: 'Stable Contract id.' },
            description: { type: 'string', required: true, description: 'Work assigned to this Contract.' },
            dependsOn: { type: 'array', items: { type: 'string' }, description: 'Contract ids that must be accepted first.' },
            budget: { type: 'number', required: true, description: 'Contract budget in CCE units.' },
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
        id: contractId(contract.id),
        description: contract.description,
        ...(contract.dependsOn === undefined ? {} : { dependsOn: contract.dependsOn.map(contractId) }),
        budget: contract.budget,
        deadlineAt: contract.deadlineAt,
      }))
      const payload = {
        missionId: missionId(args.missionId),
        objective: args.objective,
        successCriteria: args.successCriteria,
        constraints: args.constraints,
        budget: args.budget,
        deadlineAt: args.deadlineAt,
        contracts,
      }
      return toJson(await ctx.cce.admit(agent, {
        type: 'mission.create',
        id: toolCommandId(agent, 'mission.create', payload),
        at: 0,
        ...payload,
      }))
    },
  })), 'cce_create_mission')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'cce_claim',
    description: 'Claim one ready CCE Contract using FCFS and a bounded lease.',
    parameters: {
      missionId: { type: 'string', required: true, description: 'Mission id.' },
      contractId: { type: 'string', required: true, description: 'Ready Contract id.' },
      leaseMs: { type: 'integer', required: true, description: 'Requested lease duration in milliseconds.' },
    },
    output: jsonOutput,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const agent = await ensureCaller(ctx, exec)
      const payload = {
        missionId: missionId(args.missionId),
        contractId: contractId(args.contractId),
        leaseMs: args.leaseMs,
      }
      return toJson(await ctx.cce.admit(agent, {
        type: 'contract.claim',
        id: toolCommandId(agent, 'contract.claim', payload),
        at: 0,
        ...payload,
      }))
    },
  })), 'cce_claim')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'cce_publish',
    description: 'Publish UTF-8 Artifact bytes; confidentiality and integrity labels are derived from input evidence.',
    parameters: {
      missionId: { type: 'string', required: true, description: 'Mission id.' },
      contractId: { type: 'string', required: true, description: 'Contract id that produces the Artifact.' },
      content: { type: 'string', required: true, description: 'UTF-8 Artifact content; the host computes its SHA-256 hash.' },
      inputs: { type: 'array', items: { type: 'string' }, description: 'Existing Artifact hashes used as provenance inputs.' },
    },
    output: jsonOutput,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const agent = await ensureCaller(ctx, exec)
      const inputs = (args.inputs ?? []).map(artifactHash)
      const labels = { confidentiality: 0, integrity: 0 }
      const bytes = new TextEncoder().encode(args.content)
      const hash = artifactHash(createHash('sha256').update(bytes).digest('hex'))
      const payload = {
        missionId: missionId(args.missionId),
        contractId: contractId(args.contractId),
        artifactHash: hash,
        labels,
        inputs,
      }
      return toJson(await ctx.cce.publishArtifact(agent, {
        type: 'artifact.publish',
        id: toolCommandId(agent, 'artifact.publish', payload),
        at: 0,
        ...payload,
      }, bytes))
    },
  })), 'cce_publish')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'cce_submit',
    description: "Submit a published Artifact hash for the live Agent's leased Contract.",
    parameters: {
      missionId: { type: 'string', required: true, description: 'Mission id.' },
      contractId: { type: 'string', required: true, description: 'Leased Contract id.' },
      artifactHash: { type: 'string', required: true, description: 'Published Artifact SHA-256 hash.' },
    },
    output: jsonOutput,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const agent = await ensureCaller(ctx, exec)
      const payload = {
        missionId: missionId(args.missionId),
        contractId: contractId(args.contractId),
        artifactHash: artifactHash(args.artifactHash),
      }
      return toJson(await ctx.cce.admit(agent, {
        type: 'contract.submit',
        id: toolCommandId(agent, 'contract.submit', payload),
        at: 0,
        ...payload,
      }))
    },
  })), 'cce_submit')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'cce_status',
    description: 'Read the model-safe Mission, Contract, and Budget summary for the current root Session.',
    parameters: {},
    output: jsonOutput,
    isConcurrencySafe: () => false,
    async execute(_args, exec) {
      const agent = await ensureCaller(ctx, exec)
      return toJson(await ctx.cce.modelStatus(agent))
    },
  })), 'cce_status')
}
