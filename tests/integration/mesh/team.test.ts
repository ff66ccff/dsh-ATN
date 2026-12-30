import assert from 'node:assert/strict'
import test from 'node:test'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { hostProbe } from './kernel.ts'
import { call, done, item, team } from './team-kernel.ts'

const string = { type: 'string' }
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
}

const peers = ['mesh_invite', 'mesh_open', 'mesh_send']
const policy = /team:policy|Shared-task workflow|must wait for required teammates|team_task_/
const create = call('mesh_task', { action: 'create', ...item })
const list = call('mesh_look', { view: 'tasks' })

function surface(request: GenerateOptions, enabled: boolean) {
  const tools = request.tools!
  assert.deepEqual(tools.map(t => t.name), [...peers, 'mesh_look', ...(enabled ? ['mesh_task'] : [])].sort())
  assert.deepEqual(tools.filter(t => !peers.includes(t.name)), enabled ? [look(true), task] : [look(false)])
  assert.equal(Buffer.byteLength(JSON.stringify(tools)), enabled ? 1548 : 1076)
  assert.doesNotMatch(JSON.stringify([request.messages, request.system, request.toolHistory]), policy)
}

test('T4 native control exposes all four original tools and team:policy only on enable', async t => {
  const k = await team(t, true)
  const [off] = await k.run()
  assert.deepEqual(off.tools?.map(t => t.name), peers)
  assert.doesNotMatch(JSON.stringify(off.messages), policy)
  await k.enable(true)
  const [on] = await k.run()
  assert.deepEqual(on.tools?.map(t => t.name), [...peers,
    'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update'])
  assert.match(JSON.stringify(on.messages), /team:policy/)
  assert.match(JSON.stringify(on.messages), /must wait for required teammates/)
})

test('T4 off permits an invitation and a directed reply without creating a task', async t => {
  const k = await team(t)
  const seen = new Set<string>()
  k.model.respond = async r => {
    if (seen.has(r.sessionId!)) return done
    seen.add(r.sessionId!)
    return r.sessionId === k.root.id
      ? call('mesh_invite', { question: 'Check.' })
      : call('mesh_send', { to: 'lead', text: 'T4-direct-reply' })
  }
  const requests = await k.run()
  assert.equal(seen.size, 2)
  assert.equal(k.usage.spent.requests, 2)
  assert.equal(k.usage.spent.derivations, 1)
  assert.equal(k.usage.total.childSlots, 0)
  assert.ok(requests.some(r => r.sessionId === k.root.id && JSON.stringify(r.messages).includes('T4-direct-reply')))
  assert.deepEqual(k.changes, [])
  assert.deepEqual(k.projection(), { enabled: false, tasks: [] })
  for (const r of requests) surface(r, false)
})

test('T4 enable adds only board lookup and mesh_task, without a workflow or native bypass', async t => {
  const k = await team(t)
  await k.enable(true)
  const [first] = await k.run()
  const requests = first.tools!.some(t => t.name === 'team_task_create')
    ? await k.run(call('team_task_create', item), call('team_task_list', {}), done)
    : await k.run(create, list, done)
  surface(first, true)
  for (const r of requests) surface(r, true)
  assert.deepEqual(k.changes, ['task-1'])
  assert.equal(k.ctx.agentTeams.listTasks(k.root)[0].description, item.description)
  assert.match(JSON.stringify(requests.at(-1)!.messages.at(-1)), /T4-BOARD-BODY/)
  assert.deepEqual(k.notices.filter(n => /agent-message|start|opened|accepted/.test(n)), [])
  assert.deepEqual(k.notices.filter(n => n !== 'user' && n !== 'claim-user'), [])
})

test('T4 saved mode governs actual requests after root resume and provider remount', async t => {
  const k = await team(t)
  const requests = []
  for (const on of [true, false]) {
    await k.enable(on)
    await k.resume()
    assert.equal(k.ctx.agentTeams.isEnabled(k.root), on)
    requests.push(...await k.run())
    await k.remount()
    requests.push(...await k.run())
  }
  assert.equal(requests.length, 4)
  requests.forEach((r, i) => surface(r, i < 2))
})

test('T4 disabling between declaration and dispatch blocks a captured write and the next schema', async t => {
  const k = await team(t)
  await k.enable(true)
  k.model.respond = async r => {
    if (k.model.requests.length > 1) return done
    await k.enable(false)
    return r.tools!.some(t => t.name === 'team_task_create') ? call('team_task_create', item) : create
  }
  const [before, after] = await k.run()
  assert.deepEqual(k.changes, [])
  assert.equal(k.projection().enabled, false)
  surface(before, true)
  surface(after, false)
})

test('T4 native journal rechecks Team when dequeuing, without losing prior tasks', async t => {
  const k = await team(t)
  await k.enable(true)
  const board = k.ctx.agentTeams
  const first = await board.createTask(k.root, item)
  // transact defers its operation to the previous promise; setEnabled appends synchronously.
  const queued = board.createTask(k.root, item)
  await Promise.all([assert.rejects(queued, { code: 'TEAM_DISABLED' }), k.enable(false)])
  assert.throws(() => board.listTasks(k.root), { code: 'TEAM_DISABLED' })
  assert.deepEqual(k.changes, [first.id])
  surface((await k.run())[0], false)
  await k.enable(true)
  surface((await k.run())[0], true)
  assert.deepEqual(board.listTasks(k.root), [first])
})

test('T4 native CAS has one winner, only the root reassigns, no task generates mail or wakes an idle owner', async t => {
  const k = await team(t)
  await k.enable(true)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  k.model.respond = async () => { await gate; return done }
  const invite = () => k.ctx.subagents.startActivation({
    parent: k.root, provider: 'spawn', label: 'Peer', maxDepth: 2, delivery: 'caller',
    prompt: [{ type: 'text', text: 'Check.' }], signal: t.signal,
  })
  const a = await invite()
  const b = await invite()
  const board = k.ctx.agentTeams
  try {
    const writers = [a, b].map(c => k.ctx.agents.get(c.childId)!)
    const first = await board.createTask(k.root, item)
    const input = { taskId: first.id, expectedRevision: first.revision, action: 'claim' } as const
    const outcomes = await Promise.allSettled(writers.map(w => board.updateTask(w, input)))
    const won = outcomes.findIndex(r => r.status === 'fulfilled')
    assert.equal(outcomes.filter(r => r.status === 'fulfilled').length, 1)
    const lost = outcomes[1 - won]
    assert.ok(lost.status === 'rejected' && lost.reason.code === 'TEAM_TASK_STALE_REVISION')
    const claimed = board.getTask(k.root, first.id)
    assert.equal(claimed.ownerId, writers[won].id)
    assert.equal(claimed.revision, 2)
    await assert.rejects(board.updateTask(k.root, input), { code: 'TEAM_TASK_STALE_REVISION' })
    await assert.rejects(board.updateTask(writers[won], {
      taskId: first.id, expectedRevision: 2, action: 'reassign', owner: writers[1 - won].id,
    }), { code: 'TEAM_LEAD_REQUIRED' })
    assert.deepEqual(k.changes, [first.id, first.id])
    assert.deepEqual(board.getTask(k.root, first.id), claimed)
  } finally {
    release()
    await Promise.all([a.result, b.result])
  }
  const [current] = board.listTasks(k.root)
  const owner = current.ownerId === a.childId ? b.childId : a.childId
  const before = [...k.notices]
  assert.equal(before.filter(n => n === 'start').length, 2)
  const moved = await board.updateTask(k.root, {
    taskId: current.id, expectedRevision: 2, action: 'reassign', owner,
  })
  assert.equal(moved.ownerId, owner)
  assert.equal(moved.revision, 3)
  assert.equal(await k.ctx.subagents.waitForTreeWork(k.root), false)
  assert.deepEqual(k.notices, before)
  assert.equal(k.model.requests.length, 2)
  assert.deepEqual(k.changes, [current.id, current.id, current.id])
  for (const r of k.model.requests) surface(r, true)
})

test('T4 bridge rejects invented authority and stale edits, returns current revision without retrying', async t => {
  const k = await team(t)
  await k.enable(true)
  const board = k.ctx.agentTeams
  const first = await board.createTask(k.root, item)
  const [r] = await k.run()
  const native = r.tools!.some(t => t.name === 'team_task_update')
  const tool = native ? 'team_task_update' : 'mesh_task'
  const claim = native ? { action: 'claim', task_id: first.id, expected_revision: first.revision }
    : { action: 'claim', id: first.id, revision: first.revision }
  await k.run(call(tool, { ...claim, owner: 'lead' }), done)
  assert.deepEqual(board.getTask(k.root, first.id), first)
  const requests = await k.run(call(tool, claim), call(tool, claim), done)
  assert.deepEqual(k.changes, [first.id, first.id])
  assert.equal(board.getTask(k.root, first.id).revision, 2)
  const result = requests.at(-1)!.messages.at(-1)!
  assert.match(JSON.stringify(result), /TEAM_TASK_STALE_REVISION/)
  assert.match(JSON.stringify(result), /revision.*2/)
  assert.deepEqual(k.notices.filter(n => n !== 'user' && n !== 'claim-user'), [])
})

test('T4 bridge refuses a private description before it enters the board or projection', async t => {
  const k = await team(t)
  await k.enable(true)
  const privateItem = { ...item, description: 'T4-PRIVATE-PROBE' }
  const [r] = await k.run()
  const write = r.tools!.some(t => t.name === 'team_task_create')
    ? call('team_task_create', privateItem) : call('mesh_task', { action: 'create', ...privateItem })
  const requests = await k.run(write, done)
  assert.deepEqual(k.changes, [])
  assert.doesNotMatch(JSON.stringify(k.projection()), /T4-PRIVATE-PROBE/)
  assert.match(JSON.stringify(requests.at(-1)!.messages.at(-1)), /evidence-not-owned/)
})

test('T4 bridge does not expose an existing restricted native row through list or get', async t => {
  const k = await team(t)
  await k.enable(true)
  const board = k.ctx.agentTeams
  const first = await board.createTask(k.root, item)
  const other = await board.createTask(k.root, { ...item, description: 'T4-PRIVATE-PROBE' })
  const [r] = await k.run()
  const native = r.tools!.some(t => t.name === 'team_task_list')
  const [, listed, fetched] = await k.run(native ? call('team_task_list', {}) : list,
    native ? call('team_task_get', { task_id: other.id }) : call('mesh_look', { view: 'tasks', key: other.id }), done)
  assert.match(JSON.stringify(listed.messages.at(-1)), /T4-BOARD-BODY/)
  assert.doesNotMatch(JSON.stringify([listed.messages, fetched.messages]), /T4-PRIVATE-PROBE/)
  assert.match(JSON.stringify(fetched.messages.at(-1)), /unavailable/)
  await k.run(call('mesh_task', { action: 'claim', id: other.id, revision: 1 }), done)
  assert.deepEqual(k.changes, [first.id, other.id])
})

test('T4 bridge filters the same native task by live caller for list, get and claim', async t => {
  const k = await team(t, false, (caller): boolean => caller === k.root)
  await k.enable(true)
  const board = k.ctx.agentTeams
  const first = await board.createTask(k.root, item)
  k.model.queue.push(list, call('mesh_look', { view: 'tasks', key: first.id }),
    call('mesh_task', { action: 'claim', id: first.id, revision: first.revision }), done)
  const child = await k.ctx.subagents.startActivation({
    parent: k.root, provider: 'spawn', label: 'Peer', maxDepth: 2, delivery: 'caller',
    prompt: [{ type: 'text', text: 'Check.' }], signal: t.signal,
  })
  await child.result
  assert.equal(k.model.requests.length, 4)
  for (const r of k.model.requests) {
    assert.equal(r.sessionId, child.childId)
    surface(r, true)
    assert.doesNotMatch(JSON.stringify(r.messages), /T4-BOARD-BODY|T4 public title/)
  }
  const [, listed, fetched, claimed] = k.model.requests
  assert.deepEqual(listed.messages.at(-1)?.content, [{ type: 'text', text: '[]' }])
  for (const r of [fetched, claimed]) assert.match(JSON.stringify(r.messages.at(-1)), /unavailable/)
  assert.deepEqual(board.getTask(k.root, first.id), first)
  assert.deepEqual(k.changes, [first.id])
  const [, visible] = await k.run(list, done)
  assert.match(JSON.stringify(visible.messages.at(-1)), /T4-BOARD-BODY/)
})

test('T4 bridge keeps a failed flush unknown and never automatically repeats the write', async t => {
  const k = await team(t)
  await k.enable(true)
  const [r] = await k.run()
  let failed = false
  const remove = k.ctx.on('session/flush', () => {
    if (!failed && k.changes.length) {
      failed = true
      throw new Error('T4-PRIVATE-FLUSH-ERROR')
    }
  })
  const [, reply] = await k.run(r.tools!.some(t => t.name === 'team_task_create')
    ? call('team_task_create', item) : create, done)
  remove()
  assert.equal(failed, true)
  assert.deepEqual(k.changes, ['task-1'])
  assert.equal(k.ctx.agentTeams.listTasks(k.root)[0].revision, 1)
  const result = JSON.stringify(reply.messages.at(-1))
  assert.doesNotMatch(result, /T4-PRIVATE-FLUSH-ERROR|accepted/)
  assert.match(result, /unknown/)
  const [, visible] = await k.run(list, done)
  assert.match(JSON.stringify(visible.messages.at(-1)), /T4-BOARD-BODY/)
  assert.doesNotMatch(JSON.stringify(visible.messages.at(-1)), /accepted|saved/)
  assert.deepEqual(k.changes, ['task-1'])
  await k.run(call('mesh_task', { action: 'claim', id: 'task-1', revision: 1 }), done)
  assert.equal(k.ctx.agentTeams.listTasks(k.root)[0].revision, 2)
  assert.deepEqual(k.changes, ['task-1', 'task-1'])
})

test('T4 bridge binds CAS to the authorized snapshot even when the model guesses the next revision', async t => {
  let edit: Promise<unknown> | undefined
  // Queue a real native edit between the policy read and the bridge's CAS.
  const k = await team(t, false, () => {
    edit ??= k.ctx.agentTeams.updateTask(k.root, {
      taskId: first.id, action: 'edit', expectedRevision: 1, description: 'T4-PRIVATE-PROBE',
    })
    return true
  })
  await k.enable(true)
  const first = await k.ctx.agentTeams.createTask(k.root, item)
  const [, reply] = await k.run(call('mesh_task', { action: 'claim', id: first.id, revision: 2 }), done)
  assert.ok(edit)
  await edit
  const latest = k.ctx.agentTeams.getTask(k.root, first.id)
  assert.equal(latest.description, 'T4-PRIVATE-PROBE')
  assert.deepEqual([latest.revision, latest.ownerId, k.changes.length], [2, undefined, 2])
  assert.doesNotMatch(JSON.stringify(reply.messages), /T4-PRIVATE-PROBE/)
})

test('T4 bridge preserves a body-free receipt if Team closes during a successful flush', async t => {
  const k = await team(t)
  await k.enable(true)
  const remove = k.ctx.on('session/flush', async () => {
    if (k.changes.length && k.ctx.agentTeams.isEnabled(k.root)) await k.enable(false)
  })
  const [, after] = await k.run(create, done)
  remove()
  assert.equal(k.ctx.agentTeams.isEnabled(k.root), false)
  assert.deepEqual(k.changes, ['task-1'])
  const result = JSON.stringify(after.messages.at(-1))
  assert.doesNotMatch(result, /T4-BOARD-BODY|T4 public title|task-1/)
  assert.match(result, /accepted/)
  surface(after, false)
})

test('T4 host rechecks mode at append after asynchronous native assignee discovery', hostProbe, async t => {
  const k = await team(t)
  await k.enable(true)
  k.model.queue.push(done)
  const child = await k.ctx.subagents.startActivation({
    parent: k.root, provider: 'spawn', label: 'Peer', maxDepth: 2, delivery: 'caller',
    prompt: [{ type: 'text', text: 'Check.' }], signal: t.signal,
  })
  await child.result
  const first = await k.ctx.agentTeams.createTask(k.root, item)
  const order: string[] = []
  k.ctx.on('session/event', (_, event) => {
    if (event.type === 'team/mode' || event.type === 'team/task') order.push(event.type)
  })
  const write = k.ctx.agentTeams.updateTask(k.root, {
    taskId: first.id, action: 'reassign', expectedRevision: 1, owner: child.childId,
  })
  // The queued operation starts in the first microtask and awaits the descendant catalog.
  await Promise.resolve()
  const [mutation, close] = await Promise.allSettled([write, k.enable(false)])
  assert.equal(close.status, 'fulfilled')
  assert.equal(k.ctx.agentTeams.isEnabled(k.root), false)
  assert.deepEqual({ order, status: mutation.status }, { order: ['team/mode'], status: 'rejected' })
})

test('T4 bridge passes the live caller to native reassignment and accepts a name, never a raw id', async t => {
  const k = await team(t)
  await k.enable(true)
  const board = k.ctx.agentTeams
  const first = await board.createTask(k.root, item)
  const [r] = await k.run()
  const move = (to: string) => r.tools!.some(t => t.name === 'team_task_update')
    ? call('team_task_update', { action: 'reassign', task_id: first.id, expected_revision: 1, owner: to })
    : call('mesh_task', { action: 'reassign', id: first.id, revision: 1, to })
  k.model.queue.push(move('lead'), done)
  const child = await k.ctx.subagents.startActivation({
    parent: k.root, provider: 'spawn', label: 'Peer', maxDepth: 2, delivery: 'caller',
    prompt: [{ type: 'text', text: 'Check.' }], signal: t.signal,
  })
  await child.result
  assert.deepEqual(k.model.queue, [])
  assert.deepEqual(board.getTask(k.root, first.id), first)
  assert.match(JSON.stringify(k.model.requests.at(-1)!.messages.at(-1)), /TEAM_LEAD_REQUIRED/)
  await k.run(move(child.childId), done)
  assert.deepEqual(board.getTask(k.root, first.id), first)
  const [, reply] = await k.run(move(child.name), done)
  assert.equal(board.getTask(k.root, first.id).ownerId, child.childId)
  assert.deepEqual(k.changes, [first.id, first.id])
  assert.equal(JSON.stringify(reply.messages.at(-1)).includes(child.childId), false)
})

test('T4 host projection and cached wire reads hide disabled tasks, including after resume', hostProbe, async t => {
  const k = await team(t)
  await k.enable(true)
  await k.ctx.agentTeams.createTask(k.root, item)
  assert.match(JSON.stringify(k.projection()), /T4-BOARD-BODY/)
  const published: string[] = []
  k.ctx.sessionProjections.onChanged((_, key, value) => {
    if (key === 'agentTeam') published.push(JSON.stringify(value))
  })
  await k.enable(false)
  const cached = [k.projection(), k.projection()]
  await k.resume()
  const views = [...cached, k.projection()]
  assert.ok(views.every(v => v.enabled === false))
  assert.ok(published.some(s => s.includes('"enabled":false')))
  assert.deepEqual({
    publications: published.some(s => s.includes(item.description)),
    rows: views.map(v => v.tasks.length),
    body: views.map(v => JSON.stringify(v).includes(item.description)),
  }, { publications: false, rows: [0, 0, 0], body: [false, false, false] })
})

test('T4 host stops replaying prior task body into disabled model requests and resumed history', hostProbe, async t => {
  const k = await team(t)
  await k.enable(true)
  await k.ctx.agentTeams.createTask(k.root, item)
  const [r] = await k.run()
  const read = r.tools!.some(t => t.name === 'team_task_list') ? call('team_task_list', {}) : list
  const [, visible] = await k.run(read, done)
  assert.match(JSON.stringify(visible.messages.at(-1)), /T4-BOARD-BODY/)
  await k.enable(false)
  const [off] = await k.run()
  await k.resume()
  const [resumed] = await k.run()
  assert.deepEqual([off, resumed].map(r => JSON.stringify(r.messages).includes(item.description)), [false, false])
})
