/**
 * Host-independent VAF actor fabric. Actors own bounded FIFO mailboxes and a
 * small lifecycle state machine; Supervisor supplies bounded restart/retry.
 * Every external effect goes through the narrow AgentPort below.
 *
 * @module dsh-atn/vaf/actor
 */

import {
  VafError,
  type ContractId,
  type MissionId,
  type PrincipalId,
} from './protocol.ts'

export type SessionId = string
export type MessageId = string
export type ContentBlock = Readonly<Record<string, unknown>>

export interface Agent {
  readonly id: string
  readonly sessionId: SessionId
}

export interface AgentHandleLike extends Agent {}

export interface AgentStartSpec {
  readonly actorId: string
  readonly missionId: MissionId
  readonly contractId?: ContractId
  readonly principal: PrincipalId
  readonly payload?: Readonly<Record<string, unknown>>
}

export interface InterruptAuthority {
  readonly principal: PrincipalId
  readonly reason: string
}

/** The only host execution surface available to the pure actor core. */
export interface AgentPort {
  start(spec: AgentStartSpec): Promise<AgentHandleLike>
  send(sender: Agent, target: SessionId, content: ContentBlock[], signal: AbortSignal): Promise<MessageId>
  interrupt(target: SessionId, authority: InterruptAuthority): void
  drain(roots: readonly Agent[]): Promise<void>
  wait(root: Agent): Promise<boolean>
}

export type ActorState = 'idle' | 'leased' | 'running' | 'draining' | 'retired' | 'failed'

export interface MailboxMessage {
  readonly id: MessageId
  readonly sender: Agent
  readonly target: SessionId
  readonly content: readonly ContentBlock[]
  readonly createdAt: number
}

export interface ActorOptions {
  readonly mailboxCapacity?: number
}

export interface SupervisorOptions extends ActorOptions {
  readonly maxRestarts?: number
}

function invalidRequest(message: string): never {
  throw new VafError('invalid-request', message)
}

function assertCapacity(capacity: number): void {
  if (!Number.isInteger(capacity) || capacity <= 0) invalidRequest('Mailbox capacity must be a positive integer')
}

function assertActorId(actorId: string): void {
  if (typeof actorId !== 'string' || actorId.length === 0) invalidRequest('Invalid actor id')
}

/** Bounded FIFO mailbox. A full offer is rejected without changing the queue. */
export class Mailbox {
  private readonly messages: MailboxMessage[] = []

  constructor(readonly capacity: number) {
    assertCapacity(capacity)
  }

  get size(): number {
    return this.messages.length
  }

  offer(message: MailboxMessage): boolean {
    if (this.messages.length >= this.capacity) return false
    this.messages.push(message)
    return true
  }

  peek(): MailboxMessage | undefined {
    return this.messages[0]
  }

  shift(): MailboxMessage | undefined {
    return this.messages.shift()
  }

  clear(): number {
    const count = this.messages.length
    this.messages.length = 0
    return count
  }
}

/**
 * One hosted agent. Delivery is explicit through pump() so supervisors and
 * tests can observe backpressure and failures without hidden background loops.
 */
export class Actor implements Agent {
  readonly id: string
  private readonly spec: AgentStartSpec
  private readonly port: AgentPort
  private readonly mailbox: Mailbox
  private handle: AgentHandleLike | undefined
  private currentState: ActorState = 'idle'
  private currentController: AbortController | undefined
  private pumping: Promise<void> | undefined
  private cancelRequested = false
  private cancelAuthority: InterruptAuthority | undefined

  constructor(spec: AgentStartSpec, port: AgentPort, options: ActorOptions = {}) {
    assertActorId(spec.actorId)
    this.id = spec.actorId
    this.spec = spec
    this.port = port
    this.mailbox = new Mailbox(options.mailboxCapacity ?? 64)
  }

  get state(): ActorState {
    return this.currentState
  }

  get sessionId(): SessionId {
    if (this.handle === undefined) throw new VafError('invalid-transition', 'Actor has not started')
    return this.handle.sessionId
  }

  get mailboxSize(): number {
    return this.mailbox.size
  }

  get hasHostSession(): boolean {
    return this.handle !== undefined
  }

  async start(): Promise<AgentHandleLike> {
    if (this.currentState !== 'idle') throw new VafError('invalid-transition', 'Actor has already started')
    return this.launch(false)
  }

  /** Replace a failed host session while preserving the pending mailbox. */
  async restart(): Promise<AgentHandleLike> {
    if (this.currentState !== 'failed') throw new VafError('invalid-transition', 'Only a failed actor can restart')
    return this.launch(true)
  }

  /** Enqueue one message; full mailboxes apply backpressure with no message loss. */
  send(message: MailboxMessage): MessageId {
    if (this.currentState !== 'running') throw new VafError('invalid-transition', 'Actor is not accepting mail')
    if (typeof message.id !== 'string' || message.id.length === 0 || !Array.isArray(message.content)) {
      invalidRequest('Invalid actor message')
    }
    if (message.target !== this.sessionId) invalidRequest('Actor message targets another session')
    if (!this.mailbox.offer(message)) {
      throw new VafError('invalid-transition', 'Actor mailbox backpressure: capacity exceeded')
    }
    return message.id
  }

  /** Deliver queued messages sequentially, retaining the head message on failure. */
  async pump(): Promise<void> {
    if (this.currentState !== 'running' && this.currentState !== 'draining') {
      throw new VafError('invalid-transition', 'Actor is not runnable')
    }
    if (this.pumping !== undefined) return this.pumping
    const run = this.processLoop()
    this.pumping = run
    try {
      await run
    } finally {
      if (this.pumping === run) this.pumping = undefined
    }
  }

  /** Abort current work, interrupt the host, and discard all queued mail. */
  async cancel(authority: InterruptAuthority): Promise<void> {
    if (this.currentState === 'retired') return
    this.cancelRequested = true
    this.cancelAuthority = authority
    this.currentState = 'draining'
    this.currentController?.abort()
    let interruptError: unknown
    try {
      if (this.handle !== undefined) this.port.interrupt(this.sessionId, authority)
    } catch (error) {
      interruptError = error
    } finally {
      this.mailbox.clear()
      if (this.pumping !== undefined) await this.pumping.catch(() => {})
      this.currentState = 'retired'
    }
    if (interruptError !== undefined) throw interruptError
  }

  /** Stop accepting mail, finish already queued work, and retire. */
  async drain(): Promise<void> {
    if (this.currentState === 'retired') return
    if (this.currentState === 'idle') {
      this.currentState = 'retired'
      return
    }
    if (this.currentState === 'failed') throw new VafError('invalid-transition', 'Failed actor must restart before draining')
    this.currentState = 'draining'
    try {
      await this.pump()
    } finally {
      if (this.currentState === 'draining') this.currentState = 'retired'
    }
  }

  async wait(): Promise<boolean> {
    if (this.handle === undefined) throw new VafError('invalid-transition', 'Actor has not started')
    return this.port.wait(this)
  }

  private async launch(replace: boolean): Promise<AgentHandleLike> {
    this.cancelRequested = false
    this.cancelAuthority = undefined
    try {
      if (replace && this.handle !== undefined) {
        this.port.interrupt(this.handle.sessionId, { principal: this.spec.principal, reason: 'actor restarting after failure' })
        this.handle = undefined
      }
      this.currentState = 'leased'
      const handle = await this.startHosted()
      if (this.cancelRequested || this.currentState !== 'leased') {
        // Retain the late handle even if interruption fails so a later drain can
        // still fence the host session instead of losing it permanently.
        this.handle = handle
        try {
          this.port.interrupt(handle.sessionId, this.cancelAuthority ?? {
            principal: this.spec.principal,
            reason: 'actor stopped before host start completed',
          })
          this.handle = undefined
        } catch {
          // The retained handle remains visible to Supervisor.shutdown().
        } finally {
          this.currentState = 'retired'
        }
        return handle
      }
      this.handle = handle
      this.currentState = 'running'
      return handle
    } catch (error) {
      if (!this.cancelRequested && this.currentState !== 'retired') this.currentState = 'failed'
      throw error
    }
  }

  private async startHosted(): Promise<AgentHandleLike> {
    const handle = await this.port.start(this.spec)
    if (handle === null || typeof handle !== 'object' || typeof handle.sessionId !== 'string' || handle.sessionId.length === 0) {
      throw new VafError('host-unavailable', 'AgentPort returned an invalid handle')
    }
    return handle
  }

  private async processLoop(): Promise<void> {
    while ((this.currentState === 'running' || this.currentState === 'draining') && this.mailbox.size > 0) {
      const message = this.mailbox.peek()!
      const controller = new AbortController()
      this.currentController = controller
      try {
        await this.port.send(this, this.sessionId, [...message.content], controller.signal)
      } catch (error) {
        if (this.cancelRequested) return
        this.currentState = 'failed'
        controller.abort()
        throw error
      } finally {
        this.currentController = undefined
      }
      if (this.mailbox.peek() === message) this.mailbox.shift()
    }
  }
}

interface SupervisedActor {
  readonly actor: Actor
  readonly spec: AgentStartSpec
  restarts: number
  pumping?: Promise<void>
}

/** Bounded supervisor for actor start failures and failed mailbox deliveries. */
export class Supervisor {
  private readonly port: AgentPort
  private readonly maxRestarts: number
  private readonly mailboxCapacity: number
  private readonly actors = new Map<string, SupervisedActor>()
  private shuttingDown = false

  constructor(port: AgentPort, options: SupervisorOptions = {}) {
    this.port = port
    this.maxRestarts = options.maxRestarts ?? 3
    this.mailboxCapacity = options.mailboxCapacity ?? 64
    if (!Number.isInteger(this.maxRestarts) || this.maxRestarts < 0) {
      invalidRequest('maxRestarts must be a non-negative integer')
    }
    assertCapacity(this.mailboxCapacity)
  }

  async spawn(spec: AgentStartSpec): Promise<Actor> {
    if (this.shuttingDown) throw new VafError('invalid-transition', 'Supervisor is shutting down')
    if (this.actors.has(spec.actorId)) throw new VafError('invalid-transition', 'Actor already exists')
    const actor = new Actor(spec, this.port, { mailboxCapacity: this.mailboxCapacity })
    const record: SupervisedActor = { actor, spec, restarts: 0 }
    this.actors.set(actor.id, record)
    await this.startRecord(record)
    return actor
  }

  async send(actorId: string, message: MailboxMessage): Promise<boolean> {
    const record = this.require(actorId)
    if (this.shuttingDown) throw new VafError('invalid-transition', 'Supervisor is shutting down')
    if (record.actor.state !== 'running') throw new VafError('invalid-transition', 'Actor is not accepting mail')
    record.actor.send(message)
    await this.pumpRecord(record)
    return true
  }

  async cancel(actorId: string, authority: InterruptAuthority): Promise<void> {
    await this.require(actorId).actor.cancel(authority)
  }

  async drain(actorId: string): Promise<void> {
    await this.require(actorId).actor.drain()
  }

  state(actorId: string): ActorState {
    return this.require(actorId).actor.state
  }

  async wait(actorId: string): Promise<boolean> {
    return this.require(actorId).actor.wait()
  }

  actorsList(): readonly Agent[] {
    return [...this.actors.values()].map((record) => record.actor)
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true
    let firstError: unknown
    for (const record of this.actors.values()) {
      if (record.actor.state === 'leased') {
        try {
          await record.actor.cancel({ principal: record.spec.principal, reason: 'supervisor shutdown' })
        } catch (error) {
          firstError ??= error
        }
        continue
      }
      if (record.actor.state !== 'running' && record.actor.state !== 'draining') continue
      try {
        await record.actor.drain()
      } catch (error) {
        firstError ??= error
      }
    }
    const roots = [...this.actors.values()]
      .map((record) => record.actor)
      .filter((actor) => actor.hasHostSession)
    try {
      await this.port.drain(roots)
    } catch (error) {
      firstError ??= error
    }
    if (firstError !== undefined) throw firstError
  }

  private async startRecord(record: SupervisedActor): Promise<void> {
    while (true) {
      try {
        if (record.actor.state === 'idle') await record.actor.start()
        else if (record.actor.state === 'failed') await record.actor.restart()
        return
      } catch (error) {
        if (this.shuttingDown || record.restarts >= this.maxRestarts) throw error
        record.restarts += 1
      }
    }
  }

  private async pumpRecord(record: SupervisedActor): Promise<void> {
    while (true) {
      const active = record.pumping
      if (active !== undefined) {
        await active
        if (record.actor.state === 'running' && record.actor.mailboxSize > 0) continue
        return
      }
      const run = this.pumpRecordExclusive(record)
      record.pumping = run
      try {
        await run
      } finally {
        if (record.pumping === run) record.pumping = undefined
      }
      if (record.actor.state === 'running' && record.actor.mailboxSize > 0) continue
      return
    }
  }

  private async pumpRecordExclusive(record: SupervisedActor): Promise<void> {
    let lastError: unknown
    while (true) {
      if (this.shuttingDown) throw lastError ?? new VafError('invalid-transition', 'Supervisor is shutting down')
      if (record.actor.state === 'failed') {
        if (record.restarts >= this.maxRestarts) throw lastError ?? new VafError('host-unavailable', 'Actor failed')
        record.restarts += 1
        try {
          await record.actor.restart()
        } catch (error) {
          lastError = error
          continue
        }
      }
      try {
        await record.actor.pump()
        return
      } catch (error) {
        lastError = error
        if (record.actor.state !== 'failed') throw error
      }
    }
  }

  private require(actorId: string): SupervisedActor {
    const record = this.actors.get(actorId)
    if (record === undefined) throw new VafError('unknown-resource', 'Unknown actor')
    return record
  }
}
