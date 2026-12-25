import { createHash, verify, type KeyObject } from 'node:crypto'
import { z } from 'zod'
import { commandSchema, fragmentSchema, pointerSchema, type Command } from './commands.ts'
import { canonicalJson, dataCopy, parseJson, reject } from './json.ts'

export { modelTools, type Command } from './commands.ts'
export { canonicalJson, protocolCodes, ProtocolError, type ProtocolCode } from './json.ts'

export const protocolVersion = 1

export function negotiateVersion(offered: unknown): typeof protocolVersion {
  const versions = z.array(z.int().positive()).safeParse(dataCopy(offered))
  if (!versions.success || new Set(versions.data).size !== versions.data.length) reject()
  if (!versions.data.includes(protocolVersion)) reject('unsupported-version')
  return protocolVersion
}

export function parseCommand(input: unknown): Command {
  const value = typeof input === 'string' ? parseJson(input) : dataCopy(input)
  const parsed = commandSchema.safeParse(value)
  if (!parsed.success) reject()
  checkProjection(parsed.data)
  return parsed.data
}

const id = z.string().regex(/^\S+$/u)
const actorSchema = z.strictObject({
  workspaceId: id, rootId: id, runId: id, sessionId: id, generation: id, grantEpoch: z.int().nonnegative(),
})
const grantSchema = z.discriminatedUnion('capability', [
  z.strictObject({ actor: actorSchema, capability: z.literal('fragment'), read: fragmentSchema }),
  z.strictObject({
    actor: actorSchema, capability: z.enum(['invite', 'send']),
    opened: z.array(fragmentSchema).optional(), share: z.array(fragmentSchema).optional(),
  }),
  z.strictObject({
    actor: actorSchema,
    capability: z.enum(['peers', 'materials', 'tasks', 'receipt', 'create', 'claim', 'release', 'complete', 'reopen', 'reassign']),
  }),
])
const requestSchema = z.strictObject({
  version: z.literal(protocolVersion), actor: actorSchema, grant: grantSchema,
  requestId: id, index: z.int().nonnegative(), command: commandSchema,
})

export type Actor = Readonly<z.infer<typeof actorSchema>>
export type Grant = z.infer<typeof grantSchema>
export type Capability = Grant['capability']
export type Pointer = z.infer<typeof pointerSchema>
export type Fragment = z.infer<typeof fragmentSchema>
export type RequestV1 = z.infer<typeof requestSchema>
export type SignedRequest = RequestV1 & { signature: string }

// The schema returns ordinary objects. An omitted optional field must stay absent.
function checkProjection(command: Command, grant?: Grant): void {
  for (const field of ['cursor', 'offset', 'bytes', 'refs']) {
    if (field in command && !Object.hasOwn(command, field)) reject()
  }
  if (grant) {
    for (const field of ['opened', 'share']) {
      if (field in grant && !Object.hasOwn(grant, field)) reject()
    }
  }
}

export interface HostContext {
  readonly actor: Actor
  readonly publicKey: KeyObject
  /** Current caller's authorized history only. Throw if history is unavailable. */
  lookup(key: string): string | undefined
}

export function requestSigningBytes(request: RequestV1): Buffer {
  return Buffer.from('mesh/request/v1\n' + canonicalJson(request))
}

function fromHost<T>(read: () => T): T {
  try {
    return read()
  } catch {
    reject('host-unavailable')
  }
}

function admit(raw: string, host: HostContext) {
  const input = parseJson(raw)
  if (!input || typeof input !== 'object' || Array.isArray(input)) reject()
  const body = input as Record<string, unknown>
  const signature = body.signature
  delete body.signature
  if (body.version !== protocolVersion) negotiateVersion([body.version])
  if (!Object.hasOwn(body, 'grant')) reject('grant-denied')
  if (typeof signature !== 'string' || !/^[\w-]{86}$/.test(signature)) reject('invalid-signature')
  const result = requestSchema.safeParse(body)
  if (!result.success) reject()
  // Verify and authorize the original fields. Never substitute the schema's output.
  const request = body as RequestV1
  const bytes = requestSigningBytes(request)
  const proof = Buffer.from(signature, 'base64url')
  let valid = false
  try {
    const { publicKey } = host
    valid = publicKey.type === 'public' && publicKey.asymmetricKeyType === 'ed25519'
      && proof.toString('base64url') === signature && verify(null, bytes, publicKey, proof)
  } catch {
    reject('invalid-signature')
  }
  if (!valid) reject('invalid-signature')
  if (canonicalJson(request.actor) !== fromHost(() => canonicalJson(host.actor))) reject('actor-mismatch')
  const range = authorize(request)
  checkProjection(result.data.command, result.data.grant)
  return { request: result.data, range }
}

function sameVersion(a: Pointer, b: Pointer): boolean {
  return a.id === b.id && a.version === b.version
}

// Only combine contiguous coverage, and only within this actor's signed grant.
function covered(ref: Fragment, ranges: Fragment[] = []): boolean {
  let cursor = ref.start
  for (const range of ranges.filter(r => sameVersion(r, ref)).sort((a, b) => a.start - b.start)) {
    if (range.start > cursor) break
    cursor = Math.max(cursor, range.end)
    if (cursor >= ref.end) return true
  }
  return false
}

// Only the host can attest UTF-8 boundaries without reopening a protected snapshot.
function attestedEndpoint(ref: Fragment, offset: number, ranges: Fragment[] = []): boolean {
  return ranges.some(r => sameVersion(r, ref) && (r.start === offset || r.end === offset))
}

function authorize({ actor, grant, command }: RequestV1): Fragment | undefined {
  const capability = command.command === 'query' ? command.view : command.action
  if (grant.capability !== capability || canonicalJson(grant.actor) !== canonicalJson(actor)) reject('grant-denied')
  if (capability === 'reassign' && actor.sessionId !== actor.rootId) reject('grant-denied')
  if (command.command === 'query' && command.view === 'fragment') {
    if (grant.capability !== 'fragment') reject('grant-denied')
    const { read } = grant
    const start = command.offset ?? 0
    const end = start + (command.bytes ?? Math.min(8192, read.end - start))
    if (!sameVersion(read, command.ref) || start < read.start || start >= end || end > read.end) reject('grant-denied')
    return { ...command.ref, start, end }
  }
  if (command.command === 'contact') {
    if (grant.capability !== 'invite' && grant.capability !== 'send') reject('grant-denied')
    const refs = command.refs ?? []
    if (!refs.every(ref => covered(ref, grant.opened))) reject('evidence-not-owned')
    if (!refs.every(ref => covered(ref, grant.share))) reject('grant-denied')
    for (const ref of refs) {
      for (const offset of [ref.start, ref.end]) {
        if (!attestedEndpoint(ref, offset, grant.opened) && !attestedEndpoint(ref, offset, grant.share)) reject('invalid-range')
      }
    }
  }
}

function digest(fields: unknown[]): string {
  return createHash('sha256').update(canonicalJson(fields)).digest('base64url')
}

function checkHistory({ request, range }: ReturnType<typeof admit>, host: HostContext) {
  const { workspaceId, rootId, runId, sessionId } = request.actor
  const key = digest([workspaceId, rootId, runId, sessionId, request.requestId, request.index])
  // An omitted page length depends on the current grant. Bind the actual byte interval.
  const payload = [request.version, request.command]
  const fingerprint = digest(range ? [...payload, range] : payload)
  const prior = fromHost(() => host.lookup(key))
  if (prior !== undefined && prior !== fingerprint) reject('operation-conflict')
  return { request, key, fingerprint, replay: prior !== undefined, range }
}

/** Pure admission check. No reservation, delivery, or writes to the host's history. */
export function verifyRequest(raw: string, host: HostContext) {
  return checkHistory(admit(raw, host), host)
}

export interface ControlledFragment {
  fragment: Fragment
  text: string
}

/** A trusted immutable snapshot, never a model-supplied path or URL. */
export function readFragment(raw: string, host: HostContext, snapshot: Pointer & { text: string }): ControlledFragment {
  const admitted = admit(raw, host)
  const { range } = admitted
  if (!range) reject('grant-denied')
  const matches = fromHost(() => snapshot && Object.hasOwn(snapshot, 'id') && Object.hasOwn(snapshot, 'version')
    && Object.hasOwn(snapshot, 'text') && sameVersion(range, snapshot))
  if (!matches) reject('grant-denied')
  checkHistory(admitted, host)
  const content = fromHost(() => snapshot.text)
  if (typeof content !== 'string' || /[\uD800-\uDFFF]/u.test(content)) reject('invalid-range')
  const bytes = Buffer.from(content)
  if (range.end > bytes.length) reject('invalid-range')
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(range.start, range.end))
    return { fragment: range, text }
  } catch {
    reject('invalid-range')
  }
}

const evidenceSchema = z.discriminatedUnion('state', [
  z.strictObject({ actor: actorSchema, state: z.literal('received'), pointer: pointerSchema }),
  z.strictObject({ actor: actorSchema, state: z.literal('opened'), fragment: fragmentSchema }),
  z.strictObject({
    actor: actorSchema, state: z.literal('adopted'), fragment: fragmentSchema, source: z.literal('self-report'),
  }),
])
export type Evidence = z.infer<typeof evidenceSchema>

/** Validates a host's observation sequence. These events never mint grants. */
export function advanceEvidence(previous: unknown, next: unknown): Evidence {
  try {
    if (previous !== undefined) previous = dataCopy(previous)
    next = dataCopy(next)
  } catch {
    reject('invalid-transition')
  }
  const from = evidenceSchema.optional().safeParse(previous)
  const to = evidenceSchema.safeParse(next)
  if (!from.success || !to.success) reject('invalid-transition')
  const before = from.data
  const after = to.data
  if (!before && after.state === 'received') return after
  if (!before || canonicalJson(before.actor) !== canonicalJson(after.actor)) reject('invalid-transition')
  if (before.state === 'received' && after.state === 'opened' && sameVersion(before.pointer, after.fragment)) return after
  if (before.state === 'opened' && after.state === 'adopted'
    && canonicalJson(before.fragment) === canonicalJson(after.fragment)) return after
  reject('invalid-transition')
}
