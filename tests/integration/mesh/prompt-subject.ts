// Red control: project the existing public T4 registry for a synthetic caller.
// No host services run, and this registry adds no resident collaboration prompt.
import { meshTeamTools } from '../../../src/mesh/dsh/team.ts'

export function surface(arm: string) {
  const caller = { id: 'fixture' }
  const unused = (): never => { throw new Error('no execution') }
  const registry = meshTeamTools({
    agents: { list: () => [caller] },
    subagents: { rootOf: unused, listDescendants: unused },
    agentTeams: {
      isEnabled: () => arm.startsWith('C') || arm === 'M5',
      listTasks: unused, getTask: unused, createTask: unused, updateTask: unused,
    },
  }, () => false)
  const tools = registry.getAll(caller).map(({ name, description, parameters }) => ({ name, description, parameters }))
  return { tools, prompt: '' }
}
