import type { Context } from '@deepseek-ai/cordis'
import type { PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { MESH_V2_TOOL_DEFINITIONS, routeTask, toolSurface, type Preference, type TaskEstimate } from './kernel/index.ts'
import { NativeMesh } from './dsh/native-wiring.ts'

export * from './kernel/index.ts'
export * from './dsh/native-wiring.ts'
export type { RunOptions, NativeRun } from './dsh/native-run.ts'

const count = z.int().nonnegative()
const estimateSchema = z.strictObject({
  subtasks: z.array(z.strictObject({
    id: z.string().min(1), ms: z.int().positive(), paths: z.array(z.string()), blockedBy: z.array(z.string()).optional(),
  })),
  slots: count.optional(), starts: count.optional(), verification: z.boolean().optional(), ceiling: count.optional(),
  remainingTokens: count.optional(), tokensPerWorker: count.optional(), remainingMicros: count.optional(),
  projectedSoloMicros: count.optional(), projectedMeshMicros: count.optional(), maxCostRatioBps: count.optional(),
  overheadMs: count.optional(), remainingMs: count.optional(),
})
const schema = z.strictObject({
  estimate: estimateSchema.optional(),
  workspaceMode: z.enum(['branch', 'share', 'inherit']).default('branch'),
  degreeCeiling: z.int().min(1).max(8).default(4),
  maxSteps: z.int().nonnegative().default(64),
  maxTokens: z.int().nonnegative().default(262144),
  tokensPerStep: z.int().positive().default(4096),
  maxCostMicros: z.int().nonnegative().default(640000),
  costPerStep: z.int().positive().default(10000),
  models: z.array(z.string().trim().min(1)).default([]),
  maxCostRatioBps: z.int().nonnegative().default(15000),
  overheadMs: z.int().nonnegative().default(0),
})
export type MeshOptions = z.input<typeof schema>
export type MeshSettings = z.output<typeof schema>
export function meshSettings(options: unknown = {}): MeshSettings { return schema.parse(options) }

export function boundedEstimate(settings: MeshSettings, estimate: TaskEstimate): TaskEstimate {
  return { ...estimate, ceiling: Math.min(settings.degreeCeiling, estimate.ceiling ?? 8),
    maxCostRatioBps: Math.min(settings.maxCostRatioBps, estimate.maxCostRatioBps ?? settings.maxCostRatioBps),
    overheadMs: Math.max(estimate.overheadMs ?? settings.overheadMs, settings.overheadMs) }
}

export function selectSurface(settings: MeshSettings, estimate: TaskEstimate, team: boolean, write: boolean,
  preference: Preference = 'auto') {
  return toolSurface(routeTask(boundedEstimate(settings, estimate), preference).mode, team, write)
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    meshV2: NativeMesh
    meshV2Surface: { readonly names: readonly string[] }
  }
}

export async function installMeshV2(ctx: Context, options: MeshOptions = {}) {
  const service = new NativeMesh(ctx, meshSettings(options))
  ctx.provide('meshV2', service)
  await service.install()
  const preset: PresetDefinition = {
    id: 'mesh-v2', name: 'ATN Mesh v2', order: 8, description: 'Experimental evidence-gated collaboration.',
    plugins: [{ id: 'atn-mesh', name: import.meta.url, isolate: { meshV2Surface: true } }],
  }
  for (const definition of [preset, { ...preset, id: 'atn-mesh', availability: 'hidden' as const }]) {
    const dispose = await ctx.agentPresets.register(definition)
    ctx.effect(() => dispose)
  }
}

// Each generation owns exactly one registry. A captured ToolStep must see stable definition identities.
meshPreset.inject = ['tools', 'systemPrompt', 'agents', 'meshV2']
export default function meshPreset(ctx: Context) {
  const definitions: ToolDefinition[] = MESH_V2_TOOL_DEFINITIONS.map(tool => ({
    ...structuredClone(tool),
    output: { schema: { type: 'string' }, render: (_, value) => [{ type: 'text', text: String(value) }] },
    async execute(input, exec) {
      if (!exec.agent) throw new Error('forbidden')
      const run = ctx.meshV2.forAgent(exec.agent)
      if (!run) throw new Error('forbidden')
      return JSON.stringify(await run.execute(exec.agent, tool.name, input, exec.signal))
    },
  }))
  ctx.provide('meshV2Surface', { names: definitions.map(d => d.name) })
  function surface(scope?: object) {
    const agent = ctx.agents.list().find(a => a === scope)
    if (!agent) return
    const service = ctx.meshV2
    try {
      const run = service.forAgent(agent)
      if (run) return run.surface(agent)
      if (service.selected(agent) && !service.find(agent.id) && service.settings.estimate) {
        return selectSurface(service.settings, service.settings.estimate, !!service.bridge.agentTeams?.isEnabled(agent), false)
      }
    } catch { return }
  }
  function getAll(scope?: object) { return definitions.slice(0, surface(scope)?.tools.length ?? 0) }
  ctx.tools.include({ getAll, get: (name, scope) => getAll(scope).find(d => d.name === name) })
  ctx.systemPrompt.section({ name: 'mesh-v2', order: 40, text: ({ scope }) => surface(scope)?.guidance ?? '' })
}
