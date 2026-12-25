/** One trusted plugin writer per journal. No transport, timers, storage or DSH imports. */
export interface Operation {
  readonly workspaceId: string
  readonly rootId: string
  readonly runId: string
  /** Stable calling Session, independent of activation and grant epoch. */
  readonly actorId: string
  readonly requestId: string
  readonly batchIndex: number
}

export type ReceiptState = 'pending' | 'accepted' | 'opened' | 'adopted' | 'unknown' | 'failed'
export interface Receipt {
  readonly key: string
  readonly fingerprint: string
  readonly state: ReceiptState
  readonly effectId?: string
}

/** Only the trusted adapter may report these facts. A live id alone belongs on 'lost'. */
export type ReceiptEvent =
  | { readonly type: 'lost', readonly effectId?: string }
  | { readonly type: 'durable', readonly effectId: string }
  | { readonly type: 'not-applied' }
  | { readonly type: 'opened' }
  | { readonly type: 'adopted' }

type Scope = Pick<Operation, 'workspaceId'> & Partial<Pick<Operation, 'runId' | 'actorId' | 'rootId'>>
type Policy = (operation: Operation) => boolean
type Entry = readonly [key: string, fingerprintOrEvent: string | ReceiptEvent]

function isId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function operationKey(op: Operation): string {
  const { workspaceId, rootId, runId, actorId, requestId, batchIndex } = op
  const ids = [workspaceId, rootId, runId, actorId, requestId]
  if (!ids.every(isId) || !Number.isSafeInteger(batchIndex) || batchIndex < 0) throw new Error('invalid-operation')
  return JSON.stringify([...ids, batchIndex])
}

function decodeKey(key: string): Operation {
  const [workspaceId, rootId, runId, actorId, requestId, batchIndex] = JSON.parse(key)
  return Object.freeze({ workspaceId, rootId, runId, actorId, requestId, batchIndex })
}

/** Capture exactly the identity that admission and recovery pass to the policy. */
export function copyReceiptOperation(operation: Operation): Operation {
  return decodeKey(operationKey(operation))
}

// Only JSON data. Never let JSON.stringify silently omit a field or turn a hole into null.
function canonical(value: unknown, ancestors = new Set<object>()): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) {
    return JSON.stringify(value)
  }
  if (typeof value !== 'object' || ancestors.has(value)) throw new Error('invalid-payload')
  // Raw JSON has a null prototype but serializes as its contents, not its own fields.
  if ('isRawJSON' in JSON && typeof JSON.isRawJSON === 'function' && JSON.isRawJSON(value)) {
    throw new Error('invalid-payload')
  }
  const array = Array.isArray(value)
  const prototype = Object.getPrototypeOf(value)
  if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) {
    throw new Error('invalid-payload')
  }
  const keys = Object.keys(value)
  if (Reflect.ownKeys(value).length !== keys.length + Number(array)) throw new Error('invalid-payload')
  if (array && (keys.length !== value.length || keys.some((key, i) => key !== String(i)))) {
    throw new Error('invalid-payload')
  }
  ancestors.add(value)
  if (!array) keys.sort()
  const parts = keys.map(key => {
    const field = Object.getOwnPropertyDescriptor(value, key)!
    if (!('value' in field)) throw new Error('invalid-payload')
    const encoded = canonical(field.value, ancestors)
    return array ? encoded : JSON.stringify(key) + ':' + encoded
  })
  ancestors.delete(value)
  return array ? '[' + parts.join(',') + ']' : '{' + parts.join(',') + '}'
}

async function sha256(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function payloadFingerprint(payload: unknown): Promise<string> {
  return sha256(canonical(payload))
}

/** Capture the same validated JSON data before a storage adapter queues a request. */
export function copyReceiptPayload(payload: unknown): unknown {
  return JSON.parse(canonical(payload))
}

export function copyReceiptEvent(event: ReceiptEvent): ReceiptEvent {
  const { type } = event
  if (type === 'durable') return { type, effectId: event.effectId }
  if (type === 'lost') {
    const { effectId } = event
    if (effectId !== undefined) return { type, effectId }
  }
  return { type }
}

function nextReceipt(receipt: Receipt, event: ReceiptEvent): Receipt {
  const { state, effectId } = receipt
  const unresolved = state === 'pending' || state === 'unknown'
  switch (event.type) {
    case 'lost':
    case 'durable': {
      const id = event.effectId
      if ((event.type === 'durable' || id !== undefined) && !isId(id)) break
      if (effectId !== undefined && id !== undefined && effectId !== id) break
      if (event.type === 'lost' && unresolved) {
        return id === undefined ? { ...receipt, state: 'unknown' } : { ...receipt, state: 'unknown', effectId: id }
      }
      if (event.type === 'durable' && (unresolved || state === 'accepted')) {
        return { ...receipt, state: 'accepted', effectId: id }
      }
      break
    }
    case 'not-applied':
      if ((unresolved || state === 'failed') && !effectId) return { ...receipt, state: 'failed' }
      break
    case 'opened':
      if (state === 'accepted' || state === 'opened') return { ...receipt, state: 'opened' }
      break
    case 'adopted':
      if (state === 'opened' || state === 'adopted') return { ...receipt, state: 'adopted' }
      break
  }
  throw new Error('invalid-transition')
}

export class ReceiptJournal {
  readonly #allow: Policy
  readonly #entries: Entry[] = []
  readonly #current = new Map<string, Receipt>()

  constructor(allow: Policy) {
    this.#allow = allow
  }

  get entryCount(): number { return this.#entries.length }

  /** Authenticate and approve the whole operation before calling. Persist the claim before dispatch. */
  async begin(operation: Operation, payload: unknown): Promise<{ dispatch: boolean, receipt: Receipt }> {
    const key = operationKey(operation)
    const fingerprint = await payloadFingerprint(payload)
    // The authority check, lookup and exclusive claim have no intervening await.
    if (this.#allow(decodeKey(key)) !== true) throw new Error('unavailable')
    const existing = this.#current.get(key)
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw new Error('operation-conflict')
      return { dispatch: false, receipt: existing }
    }
    return { dispatch: true, receipt: this.#claim(key, fingerprint) }
  }

  #claim(key: string, fingerprint: string): Receipt {
    const receipt = Object.freeze({ key, fingerprint, state: 'pending' } as const)
    this.#current.set(key, receipt)
    this.#entries.push([key, fingerprint])
    return receipt
  }

  /** Host-only compare-and-set. Reconciliation never grants dispatch, including after revocation. */
  transition(expected: Receipt, event: ReceiptEvent): Receipt {
    const { key, fingerprint, state, effectId } = expected
    const fact = copyReceiptEvent(event)
    const current = this.#current.get(key)
    if (!current || current.fingerprint !== fingerprint) throw new Error('operation-conflict')
    const next = nextReceipt(current, fact)
    if (current.state === next.state && current.effectId === next.effectId) return current
    if (current.state !== state || current.effectId !== effectId) throw new Error('stale-receipt')
    this.#entries.push([key, fact])
    this.#current.set(key, Object.freeze(next))
    return next
  }

  query(scope: Scope): readonly Receipt[] {
    if (!isId(scope.workspaceId)) throw new Error('invalid-scope')
    const results: Receipt[] = []
    for (const receipt of this.#current.values()) {
      const op = decodeKey(receipt.key)
      if (op.workspaceId === scope.workspaceId &&
          (scope.rootId === undefined || scope.rootId === op.rootId) &&
          (scope.runId === undefined || scope.runId === op.runId) &&
          (scope.actorId === undefined || scope.actorId === op.actorId) &&
          this.#allow(op) === true) results.push(receipt)
    }
    return results
  }

  /** A complete, private checkpoint. Hash the exact immutable prefix captured before yielding. */
  async snapshot(): Promise<string> {
    const entries = JSON.stringify(this.#entries)
    const checksum = await sha256(entries)
    return `{"version":1,"entries":${entries},"checksum":"${checksum}"}`
  }

  /** Never turn an incomplete checkpoint into an empty journal or a replayable prefix. */
  static async restore(snapshot: string, allow: Policy): Promise<ReceiptJournal> {
    const journal = new ReceiptJournal(allow)
    try {
      const { version, entries } = JSON.parse(snapshot)
      if (version !== 1 || !Array.isArray(entries)) throw new Error()
      for (const [key, value] of entries) {
        const prior = journal.#current.get(key)
        if (typeof value === 'string') {
          if (prior || operationKey(decodeKey(key)) !== key || !/^[0-9a-f]{64}$/.test(value)) throw new Error()
          journal.#claim(key, value)
        } else {
          if (!prior) throw new Error()
          journal.transition(prior, value)
        }
      }
      // Re-encoding also rejects extra fields, duplicate events and noncanonical frames.
      if (await journal.snapshot() !== snapshot) throw new Error()
    } catch {
      throw new Error('invalid-snapshot')
    }
    for (const receipt of journal.#current.values()) {
      if (receipt.state === 'pending') journal.transition(receipt, { type: 'lost' })
    }
    return journal
  }
}
