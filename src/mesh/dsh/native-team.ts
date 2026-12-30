import type { Agent } from '@deepseek-ai/dsh-agent'
import type { TeamService } from '@deepseek-ai/dsh-agent-team'
import { TaskDag, type TaskPolicy, type TeamSnapshot, type TeamTask, type TeamTaskBridgePort } from '../kernel/task-dag.ts'
import type { Claim } from '../custody/guard.ts'

export type TaskAction = 'claim' | 'start' | 'renew' | 'submit' | 'verify'

/**
 * TeamService owns IDs, dependency edges and revisions. Keep Mesh-only states
 * only while their exact native revision survives. Never infer proof from an
 * external 'completed' flag. The synchronous kernel cannot await a native CAS,
 * so validate in a private candidate graph and publish only after confirmation.
 */
export class NativeTeam implements TeamTaskBridgePort {
  private readonly overlays = new Map<string, TeamTask>()
  private revision = 0
  constructor(private root: Agent, private service: () => TeamService | undefined,
    private actor: (session: string) => string | undefined, private policy: TaskPolicy) {}

  read(): TeamSnapshot {
    const service = this.service()
    const tasks = service?.isEnabled(this.root) ? service.listTasks(this.root) : []
    return { revision: ++this.revision, tasks: tasks.map((row): TeamTask => {
      const prior = this.overlays.get(row.id)
      if (prior?.revision === row.revision) return prior
      const owner = row.ownerId && this.actor(row.ownerId)
      if (row.status === 'completed' || (row.status === 'in_progress' && !owner)) throw new Error('unverified-native-task')
      const active = row.status === 'in_progress'
      const task: TeamTask = { id: row.id, revision: row.revision, blockedBy: [...row.blockedBy],
        state: active ? 'in_progress' : 'pending', owner: active ? owner! : null,
        leaseUntil: active ? (this.policy.now ?? Date.now)() + 60000 : null, verifier: null, evidence: [] }
      this.overlays.set(row.id, task)
      return task
    }) }
  }

  // The public synchronous DAG is read-only. Only the private port below can stage a write.
  compareAndSwap() { return false }

  async act(caller: Agent, actor: string, action: TaskAction, id: string, revision: number, refs: Claim[],
    check: () => void, signal?: AbortSignal) {
    const service = this.service()
    if (!service?.isEnabled(this.root)) throw new Error('team-disabled')
    const native = service.listTasks(this.root).find(t => t.id === id)
    if (!native || native.revision !== revision) throw new Error('stale-revision')
    const before = this.read()
    let staged: TeamSnapshot | undefined
    const graph = new TaskDag({ ...this.policy, bridge: {
      read: () => before,
      compareAndSwap: (expected, next) => {
        if (expected !== this.revision || staged) return false
        staged = next
        return true
      },
    } })
    const row = action === 'submit' ? graph.submit(id, actor, revision, refs)
      : graph[action === 'renew' ? 'heartbeat' : action](id, actor, revision)
    if (!staged) throw new Error('stale-revision')
    const change = action === 'claim' ? { action: 'claim' as const }
      : action === 'verify' ? { action: row.state === 'done' ? 'complete' as const : 'release' as const }
      : { action: 'edit' as const, writeScopes: native.writeScopes }
    check()
    const updated = await service.updateTask(action === 'verify' ? this.root : caller, {
      taskId: native.id, expectedRevision: revision, ...change,
    }, signal)
    if (updated.revision !== row.revision || updated.id !== id) throw new Error('stale-revision')
    const { blocks, ready, ...committed } = row
    this.overlays.set(id, committed)
    check()
    return row
  }
}
