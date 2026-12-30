/**
 * Pure, host-independent reference semantics for the three-command Mesh surface.
 *
 * The host supplies HostCall. Commands contain only requested semantics. This
 * model intentionally has no transport, persistence, scheduler, or DSH import.
 */

export const capabilities = [
  'query.peers', 'query.materials', 'query.receipt', 'query.tasks', 'query.fragment',
  'contact.invite', 'contact.send', 'record.task',
] as const

export type Capability = typeof capabilities[number]

export const refusalCodes = [
  'invalid-input',
  'actor-mismatch',
  'workspace-mismatch',
  'stale-generation',
  'stale-grant',
  'grant-denied',
  'evidence-not-owned',
  'invalid-range',
  'operation-conflict',
  'budget-exceeded',
  'cancelled',
  'unknown-operation',
  'invalid-transition',
] as const

export type RefusalCode = typeof refusalCodes[number]

export interface MaterialRef {
  readonly id: string
  readonly version: string
}

export interface FragmentRef extends MaterialRef {
  readonly start: number
  readonly end: number
}

export interface Material {
  readonly workspaceId: string
  readonly ref: MaterialRef
  readonly text: string
}

export type MaterialGrant = MaterialRef | FragmentRef

export interface HostActor {
  readonly id: string
  readonly workspaceId: string
  readonly rootId: string
  readonly runId: string
  readonly generation: string
  readonly grantEpoch: number
}

/** A grant is a host-issued capability snapshot, never a command field. */
export interface HostGrant {
  readonly actorId: string
  readonly workspaceId: string
  readonly generation: string
  readonly grantEpoch: number
  readonly capabilities: readonly Capability[]
  readonly readable: readonly MaterialGrant[]
  readonly shareable: readonly MaterialGrant[]
}

export interface HostOperation {
  readonly requestId: string
  readonly batchIndex: number
  readonly upperBound: number
}

/** The adapter reconstructs this object from the live host on every call. */
export interface HostCall {
  readonly actor: HostActor
  readonly grant: HostGrant
  readonly operation: HostOperation
}

export type QueryCommand =
  | { readonly command: 'query'; readonly view: 'peers' | 'materials' | 'tasks'; readonly cursor?: string }
  | { readonly command: 'query'; readonly view: 'receipt'; readonly key: string }
  | { readonly command: 'query'; readonly view: 'fragment'; readonly ref: MaterialRef; readonly offset?: number; readonly bytes?: number }

export type ContactCommand =
  | { readonly command: 'contact'; readonly action: 'invite'; readonly question: string; readonly refs?: readonly FragmentRef[] }
  | { readonly command: 'contact'; readonly action: 'send'; readonly to: string; readonly text: string; readonly refs?: readonly FragmentRef[] }

export type RecordCommand =
  | { readonly command: 'record'; readonly action: 'create'; readonly subject: string; readonly description: string }
  | { readonly command: 'record'; readonly action: 'claim' | 'release' | 'complete' | 'reopen'; readonly id: string; readonly revision: number }
  | { readonly command: 'record'; readonly action: 'reassign'; readonly id: string; readonly revision: number; readonly to: string }

export type Command = QueryCommand | ContactCommand | RecordCommand

export type ReceiptState = 'pending' | 'received' | 'opened' | 'adopted' | 'unknown' | 'failed'

export interface Receipt {
  readonly key: string
  readonly fingerprint: string
  readonly state: ReceiptState
  readonly workspaceId: string
  readonly actorId: string
  readonly recipientId?: string
  readonly effectId?: string
}

export interface PeerPointer {
  readonly id: string
}

export interface MaterialPointer extends MaterialRef {}

export interface FragmentResult {
  readonly ref: FragmentRef
  readonly text: string
}

export interface Task {
  readonly id: string
  readonly subject: string
  readonly description: string
  readonly revision: number
  readonly status: 'open' | 'claimed' | 'complete'
  readonly ownerId: string
  readonly assigneeId: string | null
}

export interface InviteEffect {
  readonly kind: 'invite'
  readonly from: string
  readonly question: string
  readonly refs: readonly FragmentRef[]
}

export interface SendEffect {
  readonly kind: 'send'
  readonly from: string
  readonly to: string
  readonly text: string
  readonly refs: readonly FragmentRef[]
}

export interface TaskEffect {
  readonly kind: 'task'
  readonly task: Task
}

export type Effect = InviteEffect | SendEffect | TaskEffect

export type QueryValue = readonly PeerPointer[] | readonly MaterialPointer[] | readonly Task[] | Receipt | FragmentResult | undefined
export type ContactValue = InviteEffect | SendEffect
export type RecordValue = TaskEffect
export type CommandValue = QueryValue | ContactValue | RecordValue

export interface SuccessResult<T> {
  readonly ok: true
  readonly replay: boolean
  readonly receipt: Receipt
  readonly value: T
}

export interface RefusedResult {
  readonly ok: false
  readonly code: RefusalCode
}

export type CommandResult<T> = SuccessResult<T> | RefusedResult

export interface EvidenceRecord {
  readonly actorId: string
  readonly generation: string
  readonly grantEpoch: number
  readonly ref: MaterialRef
  readonly ranges: readonly Readonly<{ start: number; end: number }>[]
}

export interface CoreSnapshot {
  readonly stopped: boolean
  readonly budget: {
    readonly limit: number
    readonly held: number
    readonly spent: number
    readonly available: number
  }
  readonly receipts: readonly Receipt[]
  readonly effects: readonly Effect[]
  readonly tasks: readonly Task[]
  readonly evidence: readonly EvidenceRecord[]
}

interface OperationRecord {
  readonly key: string
  readonly fingerprint: string
  readonly command: Command
  readonly call: HostCall
  readonly value: CommandValue
  receipt: Receipt
  readonly cost: number
}

interface Authority {
  readonly actor: HostActor
  readonly grant: HostGrant
}

export interface CoreOptions {
  readonly workspaceId: string
  readonly rootId: string
  readonly runId: string
  readonly actors: readonly HostActor[]
  readonly grants: readonly HostGrant[]
  readonly materials: readonly Material[]
  readonly budgetLimit: number
}

function copy<T>(value: T): T {
  return structuredClone(value)
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function validInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value)
}

function stable(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']'
  if (typeof value === 'object' && value !== null) {
    return '{' + Object.keys(value as object).sort().map(key => {
      const item = (value as Record<string, unknown>)[key]
      return JSON.stringify(key) + ':' + stable(item)
    }).join(',') + '}'
  }
  throw new Error('invalid-input')
}

function refKey(ref: MaterialRef): string {
  return stable([ref.id, ref.version])
}

function sameRef(left: MaterialRef, right: MaterialRef): boolean {
  return left.id === right.id && left.version === right.version
}

function sameActor(left: HostActor, right: HostActor): boolean {
  return left.id === right.id
    && left.workspaceId === right.workspaceId
    && left.rootId === right.rootId
    && left.runId === right.runId
    && left.generation === right.generation
    && left.grantEpoch === right.grantEpoch
}

function sameGrant(left: HostGrant, right: HostGrant): boolean {
  return stable(left) === stable(right)
}

function allowsRange(grants: readonly MaterialGrant[], wanted: FragmentRef): boolean {
  return grants.some(grant => sameRef(grant, wanted)
    && (!('start' in grant) || (grant.start <= wanted.start && grant.end >= wanted.end)))
}

function capabilityFor(command: Command): Capability {
  if (command.command === 'query') return `query.${command.view}`
  if (command.command === 'contact') return `contact.${command.action}`
  return 'record.task'
}

function operationKey(call: HostCall): string {
  const { actor, operation } = call
  return stable([
    actor.workspaceId, actor.rootId, actor.runId, actor.id,
    operation.requestId, operation.batchIndex,
  ])
}

function validRange(range: FragmentRef): boolean {
  return nonEmpty(range.id) && nonEmpty(range.version)
    && validInteger(range.start) && validInteger(range.end)
    && range.start >= 0 && range.start < range.end
}

export class MeshCommandCore {
  readonly #workspaceId: string
  readonly #rootId: string
  readonly #runId: string
  readonly #materials = new Map<string, Material>()
  readonly #authority = new Map<string, Authority>()
  readonly #operations = new Map<string, OperationRecord>()
  readonly #effects: Effect[] = []
  readonly #tasks = new Map<string, Task>()
  readonly #evidence = new Map<string, Map<string, { ref: MaterialRef; ranges: { start: number; end: number }[] }>>()
  readonly #limit: number
  #held = 0
  #spent = 0
  #stopped = false

  constructor(options: CoreOptions) {
    if (!nonEmpty(options.workspaceId) || !nonEmpty(options.rootId) || !nonEmpty(options.runId)
      || !validInteger(options.budgetLimit) || options.budgetLimit < 0) throw new Error('invalid-input')
    this.#workspaceId = options.workspaceId
    this.#rootId = options.rootId
    this.#runId = options.runId
    this.#limit = options.budgetLimit
    for (const actor of options.actors) {
      if (!nonEmpty(actor.id) || !nonEmpty(actor.workspaceId) || !nonEmpty(actor.rootId)
        || !nonEmpty(actor.runId) || !nonEmpty(actor.generation) || !validInteger(actor.grantEpoch) || actor.grantEpoch < 0) {
        throw new Error('invalid-input')
      }
      const actorGrant = options.grants.find(grant => grant.actorId === actor.id)
      if (!actorGrant) throw new Error('invalid-input')
      this.#authority.set(actor.id, { actor: copy(actor), grant: copy(actorGrant) })
    }
    for (const item of options.materials) {
      if (!nonEmpty(item.workspaceId) || !nonEmpty(item.ref.id) || !nonEmpty(item.ref.version)) throw new Error('invalid-input')
      this.#materials.set(refKey(item.ref), copy(item))
    }
  }

  rotateActor(actor: HostActor, grant: HostGrant): void {
    if (!nonEmpty(actor.id) || grant.actorId !== actor.id) throw new Error('invalid-input')
    this.#authority.set(actor.id, { actor: copy(actor), grant: copy(grant) })
  }

  cancel(): void {
    this.#stopped = true
  }

  execute(call: HostCall, command: { readonly command: 'query'; readonly view: 'peers' | 'materials' | 'tasks'; readonly cursor?: string }): CommandResult<readonly PeerPointer[] | readonly MaterialPointer[] | readonly Task[]>
  execute(call: HostCall, command: { readonly command: 'query'; readonly view: 'receipt'; readonly key: string }): CommandResult<Receipt | undefined>
  execute(call: HostCall, command: { readonly command: 'query'; readonly view: 'fragment'; readonly ref: MaterialRef; readonly offset?: number; readonly bytes?: number }): CommandResult<FragmentResult>
  execute(call: HostCall, command: ContactCommand): CommandResult<ContactValue>
  execute(call: HostCall, command: RecordCommand): CommandResult<RecordValue>
  execute(call: HostCall, command: Command): CommandResult<CommandValue>
  execute(call: HostCall, command: Command): CommandResult<CommandValue> {
    const prepared = this.prepare(call, command)
    if (!prepared.ok || prepared.replay) return prepared
    return this.settle(prepared.receipt.key, 'received') as CommandResult<CommandValue>
  }

  prepare(call: HostCall, command: { readonly command: 'query'; readonly view: 'peers' | 'materials' | 'tasks'; readonly cursor?: string }): CommandResult<readonly PeerPointer[] | readonly MaterialPointer[] | readonly Task[]>
  prepare(call: HostCall, command: { readonly command: 'query'; readonly view: 'receipt'; readonly key: string }): CommandResult<Receipt | undefined>
  prepare(call: HostCall, command: { readonly command: 'query'; readonly view: 'fragment'; readonly ref: MaterialRef; readonly offset?: number; readonly bytes?: number }): CommandResult<FragmentResult>
  prepare(call: HostCall, command: ContactCommand): CommandResult<ContactValue>
  prepare(call: HostCall, command: RecordCommand): CommandResult<RecordValue>
  prepare(call: HostCall, command: Command): CommandResult<CommandValue>
  prepare(call: HostCall, command: Command): CommandResult<CommandValue> {
    if (this.#stopped) return { ok: false, code: 'cancelled' }
    const authorization = this.authorize(call, capabilityFor(command))
    if (authorization !== undefined) return authorization
    if (!validInteger(call.operation.upperBound) || call.operation.upperBound < 0 || !nonEmpty(call.operation.requestId)
      || !validInteger(call.operation.batchIndex) || call.operation.batchIndex < 0) return { ok: false, code: 'invalid-input' }
    const key = operationKey(call)
    const fingerprint = stable(command)
    const prior = this.#operations.get(key)
    if (prior) {
      if (prior.fingerprint !== fingerprint) return { ok: false, code: 'operation-conflict' }
      return { ok: true, replay: true, receipt: copy(prior.receipt), value: copy(prior.value) as CommandValue } as CommandResult<CommandValue>
    }
    if (this.#spent + this.#held + call.operation.upperBound > this.#limit) return { ok: false, code: 'budget-exceeded' }

    const value = this.preview(call, command)
    if (!value.ok) return value
    const recipientId = command.command === 'contact' && command.action === 'send'
      ? command.to
      : command.command === 'contact' && command.action === 'invite'
        ? undefined
        : call.actor.id
    const receipt: Receipt = {
      key,
      fingerprint,
      state: 'pending',
      workspaceId: call.actor.workspaceId,
      actorId: call.actor.id,
      ...(recipientId === undefined ? {} : { recipientId }),
    }
    const record: OperationRecord = {
      key,
      fingerprint,
      command: copy(command),
      call: copy(call),
      value: copy(value.value),
      receipt,
      cost: call.operation.upperBound,
    }
    this.#operations.set(key, record)
    this.#held += record.cost
    return { ok: true, replay: false, receipt: copy(receipt), value: copy(record.value) as CommandValue } as CommandResult<CommandValue>
  }

  settle(key: string, outcome: 'received' | 'failed' | 'unknown'): CommandResult<CommandValue> {
    const record = this.#operations.get(key)
    if (!record) return { ok: false, code: 'unknown-operation' }
    if (record.receipt.state !== 'pending') {
      if ((outcome === 'unknown' && record.receipt.state === 'unknown')
        || (outcome === 'failed' && record.receipt.state === 'failed')
        || (outcome === 'received' && ['received', 'opened', 'adopted'].includes(record.receipt.state))) {
        return { ok: true, replay: true, receipt: copy(record.receipt), value: copy(record.value) }
      }
      return { ok: false, code: 'invalid-transition' }
    }
    if (outcome === 'unknown') {
      record.receipt = { ...record.receipt, state: 'unknown' }
      return { ok: true, replay: false, receipt: copy(record.receipt), value: copy(record.value) }
    }
    if (outcome === 'failed') {
      this.#held -= record.cost
      record.receipt = { ...record.receipt, state: 'failed' }
      return { ok: true, replay: false, receipt: copy(record.receipt), value: copy(record.value) }
    }
    const authorization = this.authorize(record.call, capabilityFor(record.command))
    if (authorization !== undefined) return authorization
    this.applyEffect(record)
    this.#held -= record.cost
    this.#spent += record.cost
    const state: ReceiptState = record.command.command === 'query' && record.command.view === 'fragment'
      ? 'opened' : 'received'
    const hasExternalEffect = record.command.command === 'contact' || record.command.command === 'record'
    record.receipt = {
      ...record.receipt,
      state,
      ...(hasExternalEffect ? { effectId: `effect:${record.key}` } : {}),
    }
    return { ok: true, replay: false, receipt: copy(record.receipt), value: copy(record.value) }
  }

  advanceReceipt(call: HostCall, key: string, state: 'opened' | 'adopted'): CommandResult<null> {
    const authorization = this.authorize(call, 'query.receipt')
    if (authorization !== undefined) return authorization
    const record = this.#operations.get(key)
    if (!record) return { ok: false, code: 'unknown-operation' }
    if (record.receipt.recipientId !== call.actor.id) return { ok: false, code: 'grant-denied' }
    if (record.receipt.state === state) return { ok: true, replay: true, receipt: copy(record.receipt), value: null }
    const valid = (state === 'opened' && record.receipt.state === 'received')
      || (state === 'adopted' && record.receipt.state === 'opened')
    if (!valid) return { ok: false, code: 'invalid-transition' }
    record.receipt = { ...record.receipt, state }
    return { ok: true, replay: false, receipt: copy(record.receipt), value: null }
  }

  snapshot(): CoreSnapshot {
    const evidence: EvidenceRecord[] = []
    for (const [scope, refs] of this.#evidence) {
      const [actorId, generation, epochText] = scope.split('\u0000')
      for (const row of refs.values()) {
        evidence.push({
          actorId,
          generation,
          grantEpoch: Number(epochText),
          ref: copy(row.ref),
          ranges: copy(row.ranges),
        })
      }
    }
    return {
      stopped: this.#stopped,
      budget: {
        limit: this.#limit,
        held: this.#held,
        spent: this.#spent,
        available: this.#limit - this.#held - this.#spent,
      },
      receipts: [...this.#operations.values()].map(row => copy(row.receipt)),
      effects: copy(this.#effects),
      tasks: [...this.#tasks.values()].map(task => copy(task)),
      evidence,
    }
  }

  private authorize(call: HostCall, needed: Capability): RefusedResult | undefined {
    if (!call || !call.actor || !call.grant || !call.operation) return { ok: false, code: 'invalid-input' }
    const current = this.#authority.get(call.actor.id)
    if (!current) return { ok: false, code: 'actor-mismatch' }
    if (call.actor.workspaceId !== this.#workspaceId || current.actor.workspaceId !== this.#workspaceId) {
      return { ok: false, code: 'workspace-mismatch' }
    }
    if (call.actor.rootId !== this.#rootId || call.actor.runId !== this.#runId) return { ok: false, code: 'actor-mismatch' }
    if (call.actor.generation !== current.actor.generation) return { ok: false, code: 'stale-generation' }
    if (call.actor.grantEpoch !== current.actor.grantEpoch) return { ok: false, code: 'stale-grant' }
    if (!sameActor(call.actor, current.actor)) return { ok: false, code: 'actor-mismatch' }
    if (call.grant.actorId !== call.actor.id || call.grant.workspaceId !== call.actor.workspaceId
      || call.grant.generation !== call.actor.generation || call.grant.grantEpoch !== call.actor.grantEpoch) {
      return { ok: false, code: 'stale-grant' }
    }
    if (!sameGrant(call.grant, current.grant)) return { ok: false, code: 'stale-grant' }
    if (!call.grant.capabilities.includes(needed)) return { ok: false, code: 'grant-denied' }
    return undefined
  }

  private preview(call: HostCall, command: Command): CommandResult<CommandValue> {
    if (command.command === 'query') return this.previewQuery(call, command)
    if (command.command === 'contact') return this.previewContact(call, command)
    return this.previewRecord(call, command)
  }

  private previewQuery(call: HostCall, command: QueryCommand): CommandResult<QueryValue> {
    switch (command.view) {
      case 'peers':
        return { ok: true, replay: false, receipt: this.previewReceipt(call), value: [...this.#authority.values()]
          .filter(row => row.actor.id !== call.actor.id && row.actor.workspaceId === this.#workspaceId
            && row.actor.rootId === this.#rootId && row.actor.runId === this.#runId)
          .map(row => ({ id: row.actor.id })) }
      case 'materials':
        return { ok: true, replay: false, receipt: this.previewReceipt(call), value: [...this.#materials.values()]
          .filter(item => item.workspaceId === this.#workspaceId).map(item => copy(item.ref)) }
      case 'tasks':
        return { ok: true, replay: false, receipt: this.previewReceipt(call), value: [...this.#tasks.values()].map(task => copy(task)) }
      case 'receipt': {
        const record = this.#operations.get(command.key)
        const visible = record !== undefined
          && record.receipt.workspaceId === call.actor.workspaceId
          && (record.receipt.actorId === call.actor.id || record.receipt.recipientId === call.actor.id)
        return { ok: true, replay: false, receipt: this.previewReceipt(call), value: visible ? copy(record!.receipt) : undefined }
      }
      case 'fragment':
        return this.readFragment(call, command)
    }
  }

  private previewContact(call: HostCall, command: ContactCommand): CommandResult<ContactValue> {
    if (command.action === 'invite') {
      if (!nonEmpty(command.question)) return { ok: false, code: 'invalid-input' }
      if (command.refs !== undefined && command.refs.length > 0) return { ok: false, code: 'evidence-not-owned' }
      return { ok: true, replay: false, receipt: this.previewReceipt(call), value: {
        kind: 'invite', from: call.actor.id, question: command.question, refs: [],
      } }
    }
    if (!nonEmpty(command.to) || !nonEmpty(command.text)) return { ok: false, code: 'invalid-input' }
    const target = this.#authority.get(command.to)
    if (!target) return { ok: false, code: 'grant-denied' }
    if (target.actor.workspaceId !== call.actor.workspaceId || target.actor.rootId !== call.actor.rootId
      || target.actor.runId !== call.actor.runId) return { ok: false, code: 'workspace-mismatch' }
    const refs = command.refs ?? []
    if (refs.length > 4 || refs.some(row => !validRange(row))) return { ok: false, code: 'invalid-range' }
    for (const row of refs) {
      if (!allowsRange(call.grant.shareable, row) || !this.ownsRange(call.actor, row)) return { ok: false, code: 'evidence-not-owned' }
    }
    return { ok: true, replay: false, receipt: this.previewReceipt(call), value: {
      kind: 'send', from: call.actor.id, to: command.to, text: command.text, refs: copy(refs),
    } }
  }

  private previewRecord(call: HostCall, command: RecordCommand): CommandResult<RecordValue> {
    if (command.action === 'create') {
      if (!nonEmpty(command.subject) || !nonEmpty(command.description)) return { ok: false, code: 'invalid-input' }
      const task: Task = {
        id: `task:${operationKey(call)}`,
        subject: command.subject,
        description: command.description,
        revision: 0,
        status: 'open',
        ownerId: call.actor.id,
        assigneeId: null,
      }
      return { ok: true, replay: false, receipt: this.previewReceipt(call), value: { kind: 'task', task } }
    }
    const current = this.#tasks.get(command.id)
    if (!current || !validInteger(command.revision) || command.revision !== current.revision) {
      return { ok: false, code: 'invalid-transition' }
    }
    let next: Task = { ...current, revision: current.revision + 1 }
    if (command.action === 'claim') next = { ...next, status: 'claimed', assigneeId: call.actor.id }
    if (command.action === 'release') next = { ...next, status: 'open', assigneeId: null }
    if (command.action === 'complete') next = { ...next, status: 'complete' }
    if (command.action === 'reopen') next = { ...next, status: 'open' }
    if (command.action === 'reassign') {
      const target = this.#authority.get(command.to)
      if (!target) return { ok: false, code: 'grant-denied' }
      if (target.actor.workspaceId !== call.actor.workspaceId || target.actor.rootId !== call.actor.rootId
        || target.actor.runId !== call.actor.runId) return { ok: false, code: 'workspace-mismatch' }
      next = { ...next, assigneeId: command.to, status: 'claimed' }
    }
    return { ok: true, replay: false, receipt: this.previewReceipt(call), value: { kind: 'task', task: next } }
  }

  private readFragment(call: HostCall, command: Extract<QueryCommand, { view: 'fragment' }>): CommandResult<FragmentResult> {
    if (!call.grant.readable.some(row => sameRef(row, command.ref))) return { ok: false, code: 'grant-denied' }
    const item = this.#materials.get(refKey(command.ref))
    if (!item) return { ok: false, code: 'grant-denied' }
    if (item.workspaceId !== call.actor.workspaceId) return { ok: false, code: 'workspace-mismatch' }
    const bytes = new TextEncoder().encode(item.text)
    const offset = command.offset ?? 0
    const count = command.bytes ?? bytes.length - offset
    if (!validInteger(offset) || !validInteger(count) || offset < 0 || count <= 0 || offset + count > bytes.length) {
      return { ok: false, code: 'invalid-range' }
    }
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(offset, offset + count))
    } catch {
      return { ok: false, code: 'invalid-range' }
    }
    const fragment = { ...copy(command.ref), start: offset, end: offset + count }
    if (!allowsRange(call.grant.readable, fragment)) return { ok: false, code: 'grant-denied' }
    return { ok: true, replay: false, receipt: this.previewReceipt(call), value: {
      ref: fragment, text,
    } }
  }

  private previewReceipt(call: HostCall): Receipt {
    return {
      key: operationKey(call),
      fingerprint: '',
      state: 'pending',
      workspaceId: call.actor.workspaceId,
      actorId: call.actor.id,
    }
  }

  private applyEffect(record: OperationRecord): void {
    const command = record.command
    if (command.command === 'query' && command.view === 'fragment') {
      const fragment = record.value as FragmentResult
      const scope = this.evidenceKey(record.call.actor)
      let refs = this.#evidence.get(scope)
      if (!refs) {
        refs = new Map()
        this.#evidence.set(scope, refs)
      }
      const key = refKey(fragment.ref)
      const row = refs.get(key) ?? { ref: { id: fragment.ref.id, version: fragment.ref.version }, ranges: [] }
      if (!row.ranges.some(range => range.start === fragment.ref.start && range.end === fragment.ref.end)) {
        row.ranges.push({ start: fragment.ref.start, end: fragment.ref.end })
      }
      refs.set(key, row)
      return
    }
    if (command.command === 'query') return
    if (command.command === 'contact') {
      this.#effects.push(copy(record.value as ContactValue))
      return
    }
    const effect = record.value as TaskEffect
    this.#tasks.set(effect.task.id, copy(effect.task))
    this.#effects.push(copy(effect))
  }

  private evidenceKey(actor: HostActor): string {
    return [actor.id, actor.generation, actor.grantEpoch].join('\u0000')
  }

  private ownsRange(actor: HostActor, wanted: FragmentRef): boolean {
    const refs = this.#evidence.get(this.evidenceKey(actor))
    const row = refs?.get(refKey(wanted))
    return row?.ranges.some(range => range.start <= wanted.start && range.end >= wanted.end) === true
  }
}
