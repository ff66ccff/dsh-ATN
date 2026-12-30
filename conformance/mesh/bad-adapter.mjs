// Broken transport stub. It acknowledges everything without checking authority,
// committing effects or reserving resources. All ports are present.
export default async function () {
  return {
    async open() {
      const trace = []
      return {
        async command(tool, args, origin) {
          trace.push({ tool, args, origin })
          return { ok: true, state: 'accepted', operationId: 'op', messageId: 'msg',
            childId: 'C', taskId: 'task', revision: 1, peers: [], materials: [], text: '' }
        },
        async host() { return { ok: true, ticket: 'ticket' } },
        async snapshot() {
          return { invited: [], received: [], opened: [], adopted: [], tasks: [],
            steps: 0, writes: 0, modelRequests: 0, sendDispatches: 0, budget: { spent: 0, held: 0 } }
        },
        async observe() { return trace },
        async close() {},
      }
    },
  }
}
