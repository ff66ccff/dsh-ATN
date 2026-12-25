/**
 * VAF actor tests: bounded FIFO mailboxes, narrow host port calls, lease-style
 * lifecycle transitions, cancellation, draining, and supervised retries.
 *
 * @module dsh-atn/tests/unit/vaf/actor
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  Actor,
  Supervisor,
  type Agent,
  type AgentPort,
  type AgentStartSpec,
  type ContentBlock,
  type InterruptAuthority,
  type MailboxMessage,
  type MessageId,
  type SessionId,
} from '../../../src/vaf/actor.ts'
import {
  contractId,
  missionId,
  principalId,
  VafError,
} from '../../../src/vaf/protocol.ts'

const principal = principalId('worker')
const mission = missionId('mission-1')

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

class FakePort implements AgentPort {
  readonly starts: AgentStartSpec[] = []
  readonly sends: { sender: Agent; target: SessionId; content: readonly ContentBlock[]; signal: AbortSignal }[] = []
  readonly interrupts: { target: SessionId; authority: InterruptAuthority }[] = []
  readonly drained: Agent[][] = []
  readonly waited: Agent[] = []
  readonly sendStarted = deferred()
  readonly startStarted = deferred()
  readonly secondStartStarted = deferred()
  startGate: Promise<void> | undefined
  interruptError: Error | undefined
  failStarts = 0
  readonly sendFailures = new Map<string, number>()
  sendGate: Promise<void> | undefined

  async start(spec: AgentStartSpec) {
    this.starts.push(spec)
    this.startStarted.resolve()
    if (this.starts.length === 2) this.secondStartStarted.resolve()
    if (this.startGate !== undefined) await this.startGate
    if (this.failStarts > 0) {
      this.failStarts -= 1
      throw new Error('start failed')
    }
    return { id: spec.actorId, sessionId: 'session-' + this.starts.length }
  }

  async send(sender: Agent, target: SessionId, content: ContentBlock[], signal: AbortSignal): Promise<MessageId> {
    this.sends.push({ sender, target, content, signal })
    this.sendStarted.resolve()
    const text = String(content.find((block) => block.type === 'text')?.text ?? '')
    const failures = this.sendFailures.get(text) ?? 0
    if (failures > 0) {
      this.sendFailures.set(text, failures - 1)
      throw new Error('send failed')
    }
    if (this.sendGate !== undefined) {
      await new Promise<void>((resolve, reject) => {
        const abort = (): void => reject(new Error('aborted'))
        if (signal.aborted) {
          abort()
          return
        }
        signal.addEventListener('abort', abort, { once: true })
        this.sendGate!.then(() => {
          signal.removeEventListener('abort', abort)
          resolve()
        }, reject)
      })
    }
    return 'message-' + this.sends.length
  }

  interrupt(target: SessionId, authority: InterruptAuthority): void {
    this.interrupts.push({ target, authority })
    if (this.interruptError !== undefined) throw this.interruptError
  }

  async drain(roots: readonly Agent[]): Promise<void> {
    this.drained.push([...roots])
  }

  async wait(root: Agent): Promise<boolean> {
    this.waited.push(root)
    return true
  }
}

function spec(actorId = 'actor-1'): AgentStartSpec {
  return { actorId, missionId: mission, contractId: contractId('contract-1'), principal }
}

function message(id: string, target: SessionId): MailboxMessage {
  return {
    id,
    sender: { id: 'client', sessionId: 'client-session' },
    target,
    content: [{ type: 'text', text: id }],
    createdAt: 1,
  }
}

function hasCode(code: string): (error: unknown) => boolean {
  return (error) => error instanceof VafError && error.code === code
}

test('actor mailbox is FIFO and applies backpressure without dropping messages', async () => {
  const port = new FakePort()
  const actor = new Actor(spec(), port, { mailboxCapacity: 1 })
  await actor.start()
  const first = message('first', actor.sessionId)
  const second = message('second', actor.sessionId)

  assert.equal(actor.send(first), 'first')
  assert.throws(() => actor.send(second), hasCode('invalid-transition'))
  assert.equal(actor.mailboxSize, 1)

  await actor.pump()
  assert.equal(actor.mailboxSize, 0)
  assert.equal(port.sends.length, 1)
  assert.equal(port.sends[0]?.sender.id, 'actor-1')
  assert.equal(port.sends[0]?.target, 'session-1')
  assert.deepEqual(port.sends[0]?.content, first.content)

  actor.send(second)
  await actor.pump()
  assert.deepEqual(port.sends.map((send) => send.content[0]?.text), ['first', 'second'])
  assert.equal(actor.state, 'running')
})

test('supervisor restarts a failed actor and retries the same mailbox message', async () => {
  const port = new FakePort()
  port.sendFailures.set('retry', 1)
  const supervisor = new Supervisor(port, { maxRestarts: 2, mailboxCapacity: 2 })
  const actor = await supervisor.spawn(spec())
  const retry = message('retry', actor.sessionId)

  assert.equal(await supervisor.send(actor.id, retry), true)
  assert.equal(port.starts.length, 2)
  assert.equal(port.sends.length, 2)
  assert.deepEqual(port.sends[0]?.content, retry.content)
  assert.deepEqual(port.sends[1]?.content, retry.content)
  assert.deepEqual(port.sends.map((send) => send.target), ['session-1', 'session-2'])
  assert.equal(supervisor.state(actor.id), 'running')
  assert.equal(actor.mailboxSize, 0)
})

test('concurrent supervisor sends share one recovery and preserve mailbox order', async () => {
  const port = new FakePort()
  port.sendFailures.set('retry', 1)
  const supervisor = new Supervisor(port, { maxRestarts: 2, mailboxCapacity: 3 })
  const actor = await supervisor.spawn(spec())

  const first = supervisor.send(actor.id, message('retry', actor.sessionId))
  const second = supervisor.send(actor.id, message('second', actor.sessionId))
  assert.deepEqual(await Promise.all([first, second]), [true, true])
  assert.equal(port.starts.length, 2)
  assert.deepEqual(port.sends.map((send) => send.content[0]?.text), ['retry', 'retry', 'second'])
  assert.deepEqual(port.sends.map((send) => send.target), ['session-1', 'session-2', 'session-2'])
  assert.equal(supervisor.state(actor.id), 'running')
  assert.equal(actor.mailboxSize, 0)
})

test('supervisor preserves the head message and fails closed when retries are exhausted', async () => {
  const port = new FakePort()
  port.sendFailures.set('always', 10)
  const supervisor = new Supervisor(port, { maxRestarts: 1, mailboxCapacity: 2 })
  const actor = await supervisor.spawn(spec())
  const failed = message('always', actor.sessionId)

  await assert.rejects(supervisor.send(actor.id, failed), /send failed/)
  assert.equal(port.starts.length, 2)
  assert.equal(port.sends.length, 2)
  assert.equal(supervisor.state(actor.id), 'failed')
  assert.equal(actor.mailboxSize, 1)
  await assert.rejects(supervisor.send(actor.id, message('later', actor.sessionId)), hasCode('invalid-transition'))
})

test('supervisor retries host start failures within its restart budget', async () => {
  const port = new FakePort()
  port.failStarts = 2
  const supervisor = new Supervisor(port, { maxRestarts: 2 })

  const actor = await supervisor.spawn(spec())
  assert.equal(port.starts.length, 3)
  assert.equal(actor.state, 'running')
  assert.equal(actor.sessionId, 'session-3')
})

test('cancellation aborts in-flight delivery, interrupts the host, and clears queued mail', async () => {
  const port = new FakePort()
  const gate = deferred()
  port.sendGate = gate.promise
  const actor = new Actor(spec(), port, { mailboxCapacity: 3 })
  await actor.start()
  actor.send(message('in-flight', actor.sessionId))
  actor.send(message('queued', actor.sessionId))
  const pumping = actor.pump()
  await port.sendStarted.promise

  const authority: InterruptAuthority = { principal, reason: 'mission cancelled' }
  await actor.cancel(authority)

  assert.equal(port.sends[0]?.signal.aborted, true)
  assert.deepEqual(port.interrupts, [{ target: 'session-1', authority }])
  assert.equal(actor.state, 'retired')
  assert.equal(actor.mailboxSize, 0)
  await pumping
  assert.throws(() => actor.send(message('late', actor.sessionId)), hasCode('invalid-transition'))
})

test('cancellation during a pending host start cannot resurrect the actor', async () => {
  const port = new FakePort()
  const gate = deferred()
  port.startGate = gate.promise
  const actor = new Actor(spec(), port)
  const starting = actor.start()
  await port.startStarted.promise

  const authority: InterruptAuthority = { principal, reason: 'cancel before start' }
  await actor.cancel(authority)
  gate.resolve()
  const handle = await starting

  assert.equal(actor.state, 'retired')
  assert.equal(actor.hasHostSession, false)
  assert.deepEqual(port.interrupts, [{ target: handle.sessionId, authority }])
})

test('draining during a pending host start retires and interrupts the late session', async () => {
  const port = new FakePort()
  const gate = deferred()
  port.startGate = gate.promise
  const actor = new Actor(spec(), port)
  const starting = actor.start()
  await port.startStarted.promise

  await actor.drain()
  gate.resolve()
  const handle = await starting

  assert.equal(actor.state, 'retired')
  assert.equal(actor.hasHostSession, false)
  assert.equal(port.interrupts.length, 1)
  assert.equal(port.interrupts[0]?.target, handle.sessionId)
})

test('cancel cleans up queued mail and lifecycle state even when host interrupt throws', async () => {
  const port = new FakePort()
  port.interruptError = new Error('interrupt failed')
  const actor = new Actor(spec(), port, { mailboxCapacity: 2 })
  await actor.start()
  actor.send(message('queued', actor.sessionId))

  await assert.rejects(actor.cancel({ principal, reason: 'cancel' }), /interrupt failed/)
  assert.equal(actor.state, 'retired')
  assert.equal(actor.mailboxSize, 0)
})

test('draining stops new mail, finishes queued work, and retires the actor', async () => {
  const port = new FakePort()
  const actor = new Actor(spec(), port, { mailboxCapacity: 3 })
  await actor.start()
  actor.send(message('one', actor.sessionId))
  actor.send(message('two', actor.sessionId))

  await actor.drain()
  assert.deepEqual(port.sends.map((send) => send.content[0]?.text), ['one', 'two'])
  assert.equal(actor.state, 'retired')
  assert.equal(actor.mailboxSize, 0)
  assert.throws(() => actor.send(message('late', actor.sessionId)), hasCode('invalid-transition'))
})

test('restart interrupts the failed host session before creating a replacement', async () => {
  const port = new FakePort()
  port.sendFailures.set('retry', 1)
  const supervisor = new Supervisor(port, { maxRestarts: 1 })
  const actor = await supervisor.spawn(spec())

  await supervisor.send(actor.id, message('retry', actor.sessionId))
  assert.equal(port.interrupts.length, 1)
  assert.equal(port.interrupts[0]?.target, 'session-1')
  assert.equal(port.starts.length, 2)
})

test('shutdown still drains host roots after an actor drain failure', async () => {
  const port = new FakePort()
  port.sendFailures.set('fail', 1)
  const supervisor = new Supervisor(port, { maxRestarts: 0 })
  const failing = await supervisor.spawn(spec('failing'))
  const healthy = await supervisor.spawn(spec('healthy'))
  failing.send(message('fail', failing.sessionId))

  await assert.rejects(supervisor.shutdown(), /send failed/)
  assert.deepEqual(port.drained.flat().map((item) => item.id).sort(), ['failing', 'healthy'])
})

test('supervisor exposes host wait/drain and rejects unknown actors', async () => {
  const port = new FakePort()
  const supervisor = new Supervisor(port)
  const actor = await supervisor.spawn(spec())

  assert.equal(await supervisor.wait(actor.id), true)
  assert.deepEqual(port.waited.map((item) => item.id), ['actor-1'])
  await supervisor.shutdown()
  assert.equal(supervisor.state(actor.id), 'retired')
  assert.deepEqual(port.drained.flat().map((item) => item.id), ['actor-1'])
  await assert.rejects(supervisor.send('missing', message('x', 'session-x')), hasCode('unknown-resource'))
  assert.throws(() => supervisor.state('missing'), hasCode('unknown-resource'))
})

test('shutdown cancels an in-flight launch and prevents post-shutdown startup', async () => {
  const port = new FakePort()
  const gate = deferred()
  port.startGate = gate.promise
  const supervisor = new Supervisor(port)
  const spawning = supervisor.spawn(spec())
  await port.startStarted.promise

  await supervisor.shutdown()
  gate.resolve()
  const actor = await spawning

  assert.equal(actor.state, 'retired')
  assert.equal(actor.hasHostSession, false)
  assert.equal(port.interrupts.length, 1)
  assert.deepEqual(port.drained.flat(), [])
})

test('shutdown cancels an in-flight supervised restart', async () => {
  const port = new FakePort()
  port.sendFailures.set('retry', 1)
  const supervisor = new Supervisor(port, { maxRestarts: 1 })
  const actor = await supervisor.spawn(spec())
  const gate = deferred()
  port.startGate = gate.promise

  const sending = supervisor.send(actor.id, message('retry', actor.sessionId))
  await port.secondStartStarted.promise
  await supervisor.shutdown()
  gate.resolve()
  await assert.rejects(sending)

  assert.equal(actor.state, 'retired')
  assert.equal(actor.hasHostSession, false)
  assert.equal(port.interrupts.some((item) => item.target === 'session-2'), true)
})

test('a late session is retained for drain when its cancellation interrupt fails', async () => {
  const port = new FakePort()
  const gate = deferred()
  port.startGate = gate.promise
  const supervisor = new Supervisor(port)
  const spawning = supervisor.spawn(spec())
  await port.startStarted.promise
  await supervisor.shutdown()

  port.interruptError = new Error('late interrupt failed')
  gate.resolve()
  const actor = await spawning
  assert.equal(actor.state, 'retired')
  assert.equal(actor.hasHostSession, true)

  await supervisor.shutdown()
  assert.deepEqual(port.drained.flat().map((item) => item.id), ['actor-1'])
})

test('shutdown does not pass never-started actors to the host drain port', async () => {
  const port = new FakePort()
  port.failStarts = 1
  const supervisor = new Supervisor(port, { maxRestarts: 0 })

  await assert.rejects(supervisor.spawn(spec()), /start failed/)
  await supervisor.shutdown()
  assert.deepEqual(port.drained.flat(), [])
})

test('pure market and actor modules do not import DSH packages', () => {
  for (const path of ['../../../src/vaf/market.ts', '../../../src/vaf/actor.ts']) {
    const source = readFileSync(new URL(path, import.meta.url), 'utf8')
    assert.doesNotMatch(source, /from\s+['"](?:@deepseek-ai\/|dsh(?:-|\/|['"]))/)
  }
})
