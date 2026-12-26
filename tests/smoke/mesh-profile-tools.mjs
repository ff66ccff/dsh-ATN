/** Test-only bindings for one synthetic document. No model-controlled file or network access. */
import { MeshRuntime } from '../../lib/mesh/index.js'
import { createCustodyGuard } from '../../lib/mesh/custody/guard.js'

export const inject = ['tools', 'agents', 'llm', 'agentPresets']
const string = { type: 'string' }
const address = {
  type: 'object', properties: { id: string, version: string },
  required: ['id', 'version'], additionalProperties: false,
}

export function apply(ctx) {
  const selected = agent => agent && ctx.agentPresets.composedPreset(agent.ctx) === 'autonomous-mesh'
  // Single-root test sessions. Workspace, run and grant are fixture facts, not DSH attestations.
  const actor = caller => ({
    id: caller.id, rootId: caller.id, workspaceId: 'fixture',
    runId: caller.id, generation: 'smoke', grantEpoch: 1,
  })
  const opened = new WeakSet()
  const allowed = ref => ref.id === 'fixture' && ref.version === '1'
  ctx.on('llm/stream', async function* (request, next) {
    const agent = ctx.agents.get(request.sessionId)
    if (!selected(agent)) return yield* next()
    const guard = createCustodyGuard({
      maxBytes: 16384, current: () => selected(agent),
      owns: ref => opened.has(agent) && allowed(ref),
    })
    let batch
    const verdict = await guard.stream(next(), chunks => { batch = chunks }, request.signal)
    if (verdict !== 'accepted') throw new Error(verdict)
    yield* batch
  })

  ctx.tools.register({
    name: 'mesh_open', description: 'Read a fixture version.',
    parameters: { type: 'object', properties: { ref: address }, required: ['ref'], additionalProperties: false },
    output: {
      schema: { type: 'string' },
      render: (_, text) => [{ type: 'text', text }],
      presentationMeta: ({ ref }) => ({ kind: 'opened', alias: ref.id, version: ref.version }),
    },
    async execute({ ref }, { agent, signal }) {
      const runtime = new MeshRuntime({}, {
        actorOf: actor,
        currentActor: caller => actor(ctx.agents.get(caller.id)),
        isCurrent: () => selected(agent), canRead: (_, ref) => allowed(ref),
        read: ref => allowed(ref) ? 'PROFILE_READ_OK' : undefined,
      })
      const { text } = await runtime.open(agent, ref, signal)
      opened.add(agent)
      return text
    },
  })
}
