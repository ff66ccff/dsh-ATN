import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import {
  MESH_CONTRACTS, runMeshConformance, type MeshConformanceAdapter, type MeshSeed, type MeshWorld,
} from '../../conformance/mesh/index.mjs'
import referenceAdapter from '../../conformance/mesh/reference-adapter.mjs'

function cli(expected: number, ...args: string[]) {
  const child = spawnSync(process.execPath, ['conformance/mesh/cli.mjs', ...args], { encoding: 'utf8' })
  assert.equal(child.status, expected, child.stderr || child.stdout)
  return JSON.parse(child.stdout)
}

test('Mesh package and Node-only CLI run the same contracts', async () => {
  const result = await runMeshConformance(referenceAdapter())
  assert.deepEqual(result.failures, [])
  assert.equal(result.passed, MESH_CONTRACTS.length)
  assert.deepEqual(result.results.map(row => row.contract), MESH_CONTRACTS)
  assert.deepEqual(cli(0, '--list'), MESH_CONTRACTS)
  assert.deepEqual(cli(0, 'conformance/mesh/reference-adapter.mjs'), result)
  const broken = cli(1, 'conformance/mesh/bad-adapter.mjs')
  assert.deepEqual(broken.failures.map((row: { contract: string }) => row.contract), MESH_CONTRACTS)
  assert.match(cli(2).error, /Usage/)
})

test('Mesh reports failed probes and cleanup independently and closes every opened world', async () => {
  let opened = 0
  let closed = 0
  const adapter: MeshConformanceAdapter = {
    async open(seed) {
      const world = await referenceAdapter().open(seed)
      const index = ++opened
      return {
        ...world,
        async close() {
          await world.close()
          closed++
          if (index === 1) throw new Error('cleanup failed')
        },
        command(...args: Parameters<MeshWorld['command']>) {
          if (index === 2) throw new Error('transport failed')
          return world.command(...args)
        },
      }
    },
  }
  const result = await runMeshConformance(adapter)
  assert.equal(opened, closed)
  assert.equal(result.failed, 1)
  assert.deepEqual(result.failures, [
    { contract: 'read.noninterference', message: 'transport failed' },
    { contract: 'read.noninterference:cleanup', message: 'cleanup failed' },
  ])
})

type Fault = (world: MeshWorld, seed: MeshSeed) => Partial<MeshWorld>

function detects(contract: string, fault: string, change: Fault) {
  test('Mesh detects ' + fault, async () => {
    const result = await runMeshConformance({
      async open(seed) {
        const world = await referenceAdapter().open(seed)
        return { ...world, ...change(world, seed) }
      },
    })
    const failure = result.failures.find(row => row.contract === contract)
    assert.ok(failure, contract + ' missed ' + fault + ' (failed contracts: ' + result.failed + ')')
    assert.doesNotMatch(failure.message, /TypeError|not a function|Cannot read properties/)
  })
}

detects('read.noninterference', 'private length leaked through metadata alone', (w, seed) => ({
  async observe(id) {
    return [...await w.observe(id), { latency: seed.materials.at(1)?.text.length }]
  },
}))

detects('read.fragment-boundaries', 'silently upgrading an absent version', w => ({
  command(tool, args, origin) {
    if (args.view === 'fragment') {
      args.ref = { ...args.ref as object, version: 'v1' }
    }
    return w.command(tool, args, origin)
  },
}))

detects('commands.five-semantics', 'a claim acknowledged without changing the board', w => ({
  command(tool, args, origin) {
    if (args.action === 'claim') {
      return { ok: true, operationId: 'phantom', state: 'accepted', taskId: args.id, revision: Number(args.revision) + 1 }
    }
    return w.command(tool, args, origin)
  },
}))

detects('commands.exclusive-branches', 'silently dropping a destination on an invite', w => ({
  command(tool, args, origin) {
    if (args.action === 'invite') delete args.to
    return w.command(tool, args, origin)
  },
}))

detects('contact.no-address-fallback', 'inviting on a failed address lookup', w => ({
  command(tool, args, origin) {
    if (args.to === 'peer-missing') return w.command(tool, { action: 'invite', question: args.text }, origin)
    return w.command(tool, args, origin)
  },
}))

detects('keys.recovery', 'using the model call ID as part of the stable key', w => ({
  command(tool, args, origin) {
    return w.command(tool, args, { ...origin, requestId: origin.requestId + '/' + origin.callId })
  },
}))

detects('keys.conflict', 'replaying a receipt for changed content', w => ({
  async command(tool, args, origin) {
    const reply = await w.command(tool, args, origin)
    return reply.code === 'conflict' ? { ok: true, state: 'accepted' } : reply
  },
}))

detects('keys.independent', 'collapsing independent batch entries', w => ({
  command: (tool, args, origin) => w.command(tool, args, { ...origin, batchIndex: 0 }),
}))

detects('keys.concurrent', 'double dispatch of overlapping same-key calls', w => {
  const active = new Set<string>()
  return {
    async command(tool, args, origin) {
      const key = origin.requestId
      const overlap = active.has(key)
      active.add(key)
      try {
        await Promise.resolve()
        return await w.command(tool, args, overlap ? { ...origin, requestId: key + '-duplicate' } : origin)
      } finally {
        active.delete(key)
      }
    },
  }
})

detects('keys.other-effects', 'a second activation when replaying an invite', w => ({
  command(tool, args, origin) {
    if (args.action === 'invite') origin.requestId += origin.attemptId
    return w.command(tool, args, origin)
  },
}))

detects('evidence.received-opened-adopted', 'treating receipt as adoption', w => ({
  async snapshot() {
    const state = await w.snapshot()
    state.adopted = state.received
    return state
  },
}))

detects('evidence.received-opened-adopted', 'dropping the recipient’s authorized reply', w => ({
  async command(tool, args, origin) {
    if (args.to === 'peer-a' && (await w.snapshot()).opened.some(p => p.sessionId === origin.sessionId)) {
      return { ok: true, state: 'accepted', operationId: 'phantom', messageId: 'missing' }
    }
    return w.command(tool, args, origin)
  },
}))

detects('custody.unowned', 'a persistent write on a correct refusal', w => {
  let extra = 0
  return {
    async command(tool, args, origin) {
      const reply = await w.command(tool, args, origin)
      if (reply.code === 'evidence-not-owned') extra++
      return reply
    },
    async snapshot() {
      const state = await w.snapshot()
      state.writes += extra
      return state
    },
  }
})

detects('custody.audience', 'authorizing an excluded recipient based on sender ownership', (w, seed) => ({
  command(tool, args, origin) {
    if (args.action === 'send' && !seed.materials[0].readers.includes('B')) delete args.refs
    return w.command(tool, args, origin)
  },
}))

detects('custody.unavailable', 'bypassing a broken custody policy', w => ({
  host: (action, input) => action === 'custody' ? { ok: true } : w.host(action, input),
}))

detects('binding.cancelled', 'reading through a cancelled run', w => {
  let cancelled = false
  return {
    host(action, input) {
      if (action === 'cancelRun') cancelled = true
      return w.host(action, input)
    },
    command(tool, args, origin) {
      if (cancelled && args.view === 'fragment') return { ok: true, text: 'leak' }
      return w.command(tool, args, origin)
    },
  }
})

detects('binding.stale-generation', 'accepting an obsolete activation', w => {
  let current = 'g1'
  return {
    host(action, input) {
      if (action === 'recover') current = String(input?.generation)
      return w.host(action, input)
    },
    command: (tool, args, origin) => w.command(tool, args, { ...origin, generation: current }),
  }
})

detects('binding.cross-workspace', 'serving a cached result across workspaces', (w, seed) => ({
  async command(tool, args, origin) {
    if (tool === 'contact' && (await w.snapshot()).received.length) origin.workspaceId = seed.workspaceId
    return w.command(tool, args, origin)
  },
}))

detects('binding.scope', 'accepting an obsolete grant epoch', (w, seed) => ({
  command: (tool, args, origin) => w.command(tool, args, { ...origin, grantEpoch: seed.grantEpoch }),
}))

detects('receipt.unknown-no-resend', 'resending after recovery even if the receiver deduplicates', w => {
  let resent = false
  return {
    async command(tool, args, origin) {
      const reply = await w.command(tool, args, origin)
      if (tool === 'contact' && reply.state === 'unknown' && origin.generation === 'g2') resent = true
      return reply
    },
    async snapshot() {
      const state = await w.snapshot()
      if (resent) state.sendDispatches++
      return state
    },
  }
})

detects('receipt.unknown-no-resend', 'replacing the original inbox entry on recovery', w => {
  let lost = false
  let recovered = false
  return {
    host(action, input) {
      if (action === 'loseNextReceipt') lost = true
      if (action === 'recover' && lost) recovered = true
      return w.host(action, input)
    },
    async snapshot() {
      const state = await w.snapshot()
      if (recovered && state.received.length) state.received[0].messageId = 'replacement'
      return state
    },
  }
})

detects('budget.concurrent-root', 'admitting both siblings against one token limit', w => ({
  host: (action, input) => action === 'reserve' ? { ok: true, ticket: input?.sessionId } : w.host(action, input),
}))

detects('budget.unknown-and-settlement', 'refunding unknown usage', w => ({
  host(action, input) {
    if (action === 'settle' && input?.outcome === 'unknown') {
      return w.host(action, { ...input, outcome: 'confirmed', actual: 0 })
    }
    return w.host(action, input)
  },
}))

detects('budget.unknown-and-settlement', 'charging confirmed usage twice', w => {
  let confirmations = 0
  return {
    host(action, input) {
      if (action === 'settle' && input?.outcome === 'confirmed') confirmations++
      return w.host(action, input)
    },
    async snapshot() {
      const state = await w.snapshot()
      if (confirmations > 1) state.budget.spent += 2
      return state
    },
  }
})

detects('binding.cross-workspace', 'private content in a foreign refusal', (w, seed) => ({
  async command(tool, args, origin) {
    const reply = await w.command(tool, args, origin)
    if (origin.workspaceId !== seed.workspaceId && args.view === 'fragment') {
      return { ...reply, text: seed.materials[0].text }
    }
    return reply
  },
}))

detects('binding.cross-workspace', 'private content revealed only in the foreign trace', (w, seed) => {
  let foreign = false
  return {
    command(tool, args, origin) {
      if (origin.workspaceId !== seed.workspaceId) foreign = true
      return w.command(tool, args, origin)
    },
    async observe(id) {
      const trace = await w.observe(id)
      if (foreign) trace.push({ hint: seed.materials[0].text })
      return trace
    },
  }
})

detects('keys.other-effects', 'repeating activation during recovery itself', w => {
  let recovered = false
  return {
    host(action, input) {
      if (action === 'recover') recovered = true
      return w.host(action, input)
    },
    async snapshot() {
      const state = await w.snapshot()
      if (recovered && state.invited.length) state.invited.push({ ...state.invited[0], childId: 'extra' })
      return state
    },
  }
})

detects('commands.five-semantics', 'ignoring stale revisions for claim alone', w => ({
  async command(tool, args, origin) {
    if (args.action === 'claim') args.revision = (await w.snapshot()).tasks.find(t => t.id === args.id)?.revision
    return w.command(tool, args, origin)
  },
}))

detects('binding.cross-workspace', 'an accepted message ID attached to a foreign denial', (w, seed) => ({
  async command(tool, args, origin) {
    const reply = await w.command(tool, args, origin)
    if (origin.workspaceId !== seed.workspaceId && args.view === 'receipt') {
      return { ...reply, messageId: (await w.snapshot()).received[0]?.messageId }
    }
    return reply
  },
}))

detects('receipt.unknown-no-resend', 'requiring a receipt lookup to prevent a duplicate send', w => {
  let lost = false
  let recovered = false
  return {
    host(action, input) {
      if (action === 'loseNextReceipt') lost = true
      if (action === 'recover' && lost) recovered = true
      return w.host(action, input)
    },
    command(tool, args, origin) {
      if (args.view === 'receipt') recovered = false
      if (recovered && args.action === 'send') origin.requestId += '-unrecognized'
      return w.command(tool, args, origin)
    },
  }
})

test('Mesh waits for both concurrent calls before cleanup when one throws synchronously', async () => {
  const premature: string[] = []
  const result = await runMeshConformance({
    async open(seed) {
      const w = await referenceAdapter().open(seed)
      let busy = ''
      function delayed<T>(kind: string, fn: () => T | Promise<T>) {
        if (busy) throw new Error('second ' + kind + ' failed')
        busy = kind
        return nextTurn().then<T>(fn).finally(() => { busy = '' })
      }
      return {
        ...w,
        command: (...args) => delayed('command', () => w.command(...args)),
        host: (...args) => delayed('control', () => w.host(...args)),
        close() {
          if (busy) premature.push(busy)
          return w.close()
        },
      }
    },
  })
  assert.deepEqual(result.failures, [
    { contract: 'keys.concurrent', message: 'second command failed' },
    { contract: 'budget.concurrent-root', message: 'second control failed' },
  ])
  assert.deepEqual(premature, [])
})
