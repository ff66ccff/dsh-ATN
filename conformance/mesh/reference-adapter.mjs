// Deterministic test double for this protocol profile. No DSH services or disk.
// A world holds one workspace, root and run. Recovery rotates the live binding.
import { isDeepStrictEqual } from 'node:util'

const deny = code => ({ ok: false, code })
const unavailable = () => deny('unavailable')
const invalid = () => deny('invalid-arguments')

export default function referenceAdapter() {
  return { open }
}

function open(seed) {
  let generation = seed.generation
  let stopped = false
  let custody = 'ready'
  let loseReceipt = false
  const trace = []
  const state = {
    invited: [], received: [], opened: [], adopted: [], tasks: [],
    steps: 0, writes: 0, modelRequests: 0, sendDispatches: 0,
    operations: [], reservations: [], budget: { spent: 0, held: 0 },
  }

  function query(args, sessionId) {
    const allowed = args.view === 'fragment' ? ['view', 'ref', 'offset', 'bytes']
      : args.view === 'receipt' ? ['view', 'key'] : ['view']
    if (Object.keys(args).some(key => !allowed.includes(key))) return invalid()
    if (args.view === 'peers') return { ok: true, peers: seed.members.filter(p => p.id !== sessionId) }
    if (args.view === 'receipt') {
      const op = state.operations.find(o => o.reply.operationId === args.key && o.sessionId === sessionId)
      return op?.reply ?? unavailable()
    }
    const visible = seed.materials.filter(m => m.readers.includes(sessionId))
    if (args.view === 'materials') {
      return { ok: true, materials: visible.map(({ id, version }) => ({ id, version })) }
    }
    if (args.view !== 'fragment' || !args.ref) return invalid()
    const item = visible.find(m => m.id === args.ref.id && m.version === args.ref.version)
    if (!item) return unavailable()
    const data = Buffer.from(item.text)
    const start = args.offset ?? 0
    const end = start + (args.bytes ?? data.length - start)
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < 0 || start >= end || end > data.length ||
        (data[start] & 0xc0) === 0x80 || (data[end] & 0xc0) === 0x80) return unavailable()
    state.opened.push({ sessionId, id: item.id, version: item.version, start, end })
    state.writes++
    return { ok: true, text: data.toString('utf8', start, end) }
  }

  function contact(args, sessionId, number) {
    if (args.action === 'invite') {
      if ('to' in args || 'text' in args || typeof args.question !== 'string') return invalid()
      const childId = 'child-' + number
      state.invited.push({ parent: sessionId, childId, question: args.question })
      return { ok: true, childId }
    }
    if (args.action !== 'send' || !args.to || 'question' in args || typeof args.text !== 'string') return invalid()
    const target = seed.members.find(p => p.address === args.to)
    if (!target) return unavailable()
    for (const ref of args.refs ?? []) {
      const owned = state.opened.some(p => p.sessionId === sessionId && p.id === ref.id &&
        p.version === ref.version && p.start <= ref.start && p.end >= ref.end)
      if (!owned) return deny('evidence-not-owned')
      if (!seed.materials.some(m => m.id === ref.id && m.version === ref.version &&
        m.readers.includes(target.id))) return unavailable()
    }
    const messageId = 'message-' + number
    state.sendDispatches++
    state.received.push({ messageId, from: sessionId, to: target.id, text: args.text, refs: args.refs ?? [] })
    if (!loseReceipt) return { ok: true, messageId }
    loseReceipt = false
    return { ok: true, state: 'unknown' }
  }

  function record(args, sessionId, number) {
    if (!seed.team) return deny('TEAM_DISABLED')
    if (args.action === 'create') {
      const taskId = 'task-' + number
      state.tasks.push({ id: taskId, subject: args.subject, description: args.description, revision: 1, owner: null })
      return { ok: true, taskId, revision: 1 }
    }
    const task = state.tasks.find(t => t.id === args.id)
    if (!task) return unavailable()
    if (task.revision !== args.revision) return deny('TEAM_TASK_STALE_REVISION')
    if (args.action !== 'claim' && args.action !== 'release') return unavailable()
    task.owner = args.action === 'claim' ? sessionId : null
    task.revision++
    return { ok: true, taskId: task.id, revision: task.revision }
  }

  function execute(tool, args, origin) {
    const { sessionId, requestId, batchIndex } = origin
    if (origin.workspaceId !== seed.workspaceId || origin.rootId !== seed.rootId ||
        origin.runId !== seed.runId || origin.grantEpoch !== seed.grantEpoch ||
        origin.generation !== generation || !seed.members.some(m => m.id === sessionId)) return unavailable()
    if (stopped) return deny('cancelled')
    if (tool === 'query') return query(args, sessionId)
    if (custody !== 'ready') return deny('custody-unavailable')
    const prior = state.operations.find(o =>
      o.sessionId === sessionId && o.requestId === requestId && o.batchIndex === batchIndex)
    if (prior) return prior.tool === tool && isDeepStrictEqual(prior.args, args) ? prior.reply : deny('conflict')
    const number = state.operations.length + 1
    const result = tool === 'contact' ? contact(args, sessionId, number) : record(args, sessionId, number)
    if (!result.ok) return result
    const reply = { operationId: 'op-' + number, state: 'accepted', ...result }
    state.operations.push({ sessionId, requestId, batchIndex, tool, args, reply })
    state.writes++
    state.steps++
    return reply
  }

  function host(action, input) {
    const { budget, reservations } = state
    switch (action) {
      case 'recover': generation = input.generation; break
      case 'custody': custody = input.mode; break
      case 'cancelRun': stopped = true; break
      case 'loseNextReceipt': loseReceipt = true; break
      case 'reserve': {
        if (stopped) return deny('cancelled')
        if (budget.spent + budget.held + input.upper > seed.tokenLimit) return deny('limit')
        const ticket = 'ticket-' + (reservations.length + 1)
        reservations.push({ ...input, ticket })
        budget.held += input.upper
        return { ok: true, ticket }
      }
      case 'settle': {
        const held = reservations.find(r => r.ticket === input.ticket)
        if (!held) return unavailable()
        if (input.outcome === 'confirmed' && held.actual === undefined) {
          held.actual = input.actual
          budget.held -= held.upper
          budget.spent += held.actual
        }
        break
      }
      default: throw new Error('Unsupported host action ' + action)
    }
    return { ok: true }
  }

  return {
    command(tool, args, origin) {
      const reply = execute(tool, structuredClone(args), origin)
      trace.push(structuredClone({ tool, args, origin, reply }))
      return structuredClone(reply)
    },
    host,
    observe: (sessionId, workspaceId = seed.workspaceId) => structuredClone(
      trace.filter(row => row.origin.sessionId === sessionId && row.origin.workspaceId === workspaceId),
    ),
    snapshot: () => structuredClone(state),
    close() {},
  }
}
