import { z } from 'zod'
import { MESH_EVIDENCE_NOT_OWNED } from '../runtime.ts'

type Text = { subject: string, description: string }
type Task<I> = Text & { id: I, revision: number, status: string, ownerName?: string }
type Action = 'claim' | 'release' | 'complete' | 'reopen' | 'reassign'

// Narrow structural ports keep the isolated 0.4 host separate from the legacy preset's DSH.
interface TeamHost<A, S, I> {
  agents: { list(): readonly A[] }
  subagents: {
    rootOf(caller: A): A
    listDescendants(root: S, signal: AbortSignal): Promise<readonly {
      id: S, kind: string, mode?: string, path?: string
    }[]>
  }
  agentTeams: {
    isEnabled(caller: A): boolean
    listTasks(caller: A): Task<I>[]
    getTask(caller: A, id: I): Task<I>
    createTask(caller: A, item: Text, signal: AbortSignal): Promise<Task<I>>
    updateTask(caller: A, change: {
      taskId: I, expectedRevision: number, action: Action, owner?: S
    }, signal: AbortSignal): Promise<Task<I>>
  }
}

const key = z.string().min(1)
const version = { id: key, revision: z.int().positive() }
const mutation = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), subject: key, description: key }),
  z.strictObject({ action: z.enum(['claim', 'release', 'complete', 'reopen']), ...version }),
  z.strictObject({ action: z.literal('reassign'), ...version, to: key }),
])
const lookup = z.discriminatedUnion('view', [
  z.strictObject({ view: z.literal('peers') }),
  z.strictObject({ view: z.literal('tasks'), key: key.optional() }),
])
const string = { type: 'string' }
const output = {
  schema: { type: 'string' as const },
  render: (_: unknown, value: unknown) => [{ type: 'text' as const, text: String(value) }],
}

function view({ id, revision, status, ownerName, subject, description }: Task<string>) {
  return { id, revision, status, owner: ownerName, subject, description }
}

/**
 * Include in an isolated scope without dsh-tool-agent-team or its policy.
 * The host policy must authorize the caller and the full board audience, including log readers.
 * This registry cannot revoke previously committed host history.
 */
export function meshTeamTools<S extends string, I extends string, A extends { id: S }>(
  ctx: TeamHost<A, S, I>, canPublish: (caller: A, item: Text) => boolean,
) {
  const board = ctx.agentTeams
  const live = (scope?: object) => ctx.agents.list().find(a => a === scope)
  const enabled = (caller: A) => {
    try { return board.isEnabled(caller) } catch { return false }
  }
  const check = (caller: A, signal: AbortSignal) => {
    signal.throwIfAborted()
    if (!live(caller) || !enabled(caller)) throw new Error('unavailable')
  }
  function committed(caller: A, task: Task<I>, signal: AbortSignal) {
    signal.throwIfAborted()
    if (!live(caller)) throw new Error('unavailable')
    // A successful native flush can race a mode change. Never invite a duplicate create.
    if (!enabled(caller) || !canPublish(caller, task)) return { state: 'accepted' }
    return view(task)
  }
  async function peers(caller: A, signal: AbortSignal) {
    const root = ctx.subagents.rootOf(caller)
    const children = await ctx.subagents.listDescendants(root.id, signal)
    signal.throwIfAborted()
    if (ctx.subagents.rootOf(caller) !== root) throw new Error('unavailable')
    const names = new Map<string, S>([['lead', root.id]])
    for (const child of children) {
      if (child.kind === 'child' && child.mode === 'continuable' && child.path) names.set(child.path, child.id)
    }
    return names
  }

  async function run(caller: A, input: z.infer<typeof lookup> | z.infer<typeof mutation>, signal: AbortSignal) {
    if ('view' in input && input.view === 'peers') return [...(await peers(caller, signal)).keys()]
    check(caller, signal)
    if ('action' in input && input.action === 'create') {
      const { subject, description } = input
      if (!canPublish(caller, { subject, description })) throw new Error(MESH_EVIDENCE_NOT_OWNED)
      const task = await board.createTask(caller, { subject, description }, signal)
      return committed(caller, task, signal)
    }
    // Use only native ids from authorized rows. A model string never becomes an owner id.
    const tasks = board.listTasks(caller).filter(task => canPublish(caller, task))
    if ('view' in input && input.key === undefined) return tasks.map(view)
    const id = 'view' in input ? input.key : input.id
    const current = tasks.find(t => t.id === id)
    if (!current) throw new Error('unavailable')
    if ('view' in input) return view(current)
    // A guessed future revision could otherwise authorize an intervening, private edit.
    if (input.revision !== current.revision) return { code: 'TEAM_TASK_STALE_REVISION', revision: current.revision }
    const owner = input.action === 'reassign' ? (await peers(caller, signal)).get(input.to) : undefined
    if (input.action === 'reassign' && !owner) throw new Error('unavailable')
    check(caller, signal)
    if (!canPublish(caller, current)) throw new Error('unavailable')
    try {
      const updated = await board.updateTask(caller, {
        taskId: current.id, expectedRevision: current.revision, action: input.action,
        ...(owner === undefined ? {} : { owner }),
      }, signal)
      return committed(caller, updated, signal)
    } catch (e) {
      if (!(e instanceof Error && 'code' in e && e.code === 'TEAM_TASK_STALE_REVISION')) throw e
      check(caller, signal)
      const latest = board.getTask(caller, current.id)
      if (!canPublish(caller, latest)) throw new Error('unavailable')
      return { code: e.code, revision: latest.revision }
    }
  }

  function execute(schema: typeof lookup | typeof mutation) {
    return async (args: unknown, { agent, signal }: { agent?: A, signal: AbortSignal }) => {
      const input = schema.safeParse(args)
      if (!agent || !live(agent) || !input.success) throw new Error('unavailable')
      signal.throwIfAborted()
      try {
        return JSON.stringify(await run(agent, input.data, signal))
      } catch (e) {
        signal.throwIfAborted()
        if (e instanceof Error && e.message === MESH_EVIDENCE_NOT_OWNED) throw new Error(MESH_EVIDENCE_NOT_OWNED)
        const code = e instanceof Error && 'code' in e ? e.code : undefined
        if (code === 'TEAM_TASK_PERSISTENCE_UNCONFIRMED') return JSON.stringify({ state: 'unknown', code })
        if (code === 'TEAM_LEAD_REQUIRED' || code === 'TEAM_STATE_CORRUPT') throw new Error(code)
        throw new Error('unavailable')
      }
    }
  }
  const look = (on: boolean) => ({
    name: 'mesh_look', description: 'Look up peer names or available records.',
    parameters: {
      type: 'object',
      properties: {
        view: { type: 'string', enum: on ? ['peers', 'tasks'] : ['peers'] },
        ...(on ? { key: string } : {}),
      },
      required: ['view'], additionalProperties: false,
    },
    output, execute: execute(lookup),
  })
  const task = {
    name: 'mesh_task', description: 'Optionally create a shared task or change its current revision.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'claim', 'release', 'complete', 'reopen', 'reassign'] },
        subject: string, description: string, id: string, revision: { type: 'integer', minimum: 1 }, to: string,
      },
      required: ['action'], additionalProperties: false,
    },
    output, execute: execute(mutation),
  }
  const off = [look(false)]
  const on = [look(true), task]
  function getAll(scope?: object) {
    const caller = live(scope)
    return caller && enabled(caller) ? on : off
  }
  return { getAll, get: (name: string, scope?: object) => getAll(scope).find(t => t.name === name) }
}
