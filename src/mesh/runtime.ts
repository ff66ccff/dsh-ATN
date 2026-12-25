/** Minimal Mesh adapter over the host's native subagent and message services. */

export const MESH_EVIDENCE_NOT_OWNED = 'evidence-not-owned'

export interface MeshRef {
  readonly id: string
  readonly version: string
}

export interface MeshActor {
  readonly id: string
  readonly workspaceId: string
  readonly grantEpoch: string | number
}

export interface MeshNative<C> {
  resolveName(caller: C, name: string, signal: AbortSignal): Promise<string>
  sendMessage(caller: C, targetId: string, content: readonly unknown[], signal: AbortSignal): Promise<string>
  startActivation(input: {
    readonly parent: C
    readonly label: string
    readonly prompt: readonly unknown[]
    readonly maxDepth: number
    readonly signal: AbortSignal
  }): Promise<{ readonly name: string }>
}

export interface MeshPolicy<C> {
  actorOf(caller: C): MeshActor
  actorById(id: string): MeshActor | undefined
  isCurrent(actor: MeshActor): boolean
  canRead(actor: MeshActor, ref: MeshRef): boolean
  canShare(sender: MeshActor, recipient: MeshActor, ref: MeshRef): boolean
  read(ref: MeshRef): string | undefined
}

export interface MeshReadResult {
  readonly text: string
  readonly meta: { readonly kind: 'opened'; readonly alias: string; readonly version: string }
}

/**
 * A small policy boundary that delegates collaboration transport to DSH.
 * It owns only the per-agent read facts needed to decide whether a reference
 * may leave the current agent.
 */
export class MeshRuntime<C> {
  private readonly opened = new Map<string, Set<string>>()

  constructor(
    private readonly native: MeshNative<C>,
    private readonly policy: MeshPolicy<C>,
  ) {}

  async invite(caller: C, prompt: readonly unknown[], maxDepth: number, signal: AbortSignal): Promise<string> {
    this.assertCurrent(this.policy.actorOf(caller))
    signal.throwIfAborted()
    const result = await this.native.startActivation({
      parent: caller, label: 'Peer', prompt, maxDepth, signal,
    })
    return result.name
  }

  async open(caller: C, ref: MeshRef, signal: AbortSignal): Promise<MeshReadResult> {
    signal.throwIfAborted()
    const actor = this.policy.actorOf(caller)
    this.assertCurrent(actor)
    if (!this.policy.canRead(actor, ref)) throw new Error('unavailable')
    const text = this.policy.read(ref)
    signal.throwIfAborted()
    this.assertCurrent(actor)
    if (text === undefined) throw new Error('unavailable')
    let reads = this.opened.get(actor.id)
    if (reads === undefined) {
      reads = new Set()
      this.opened.set(actor.id, reads)
    }
    reads.add(this.key(ref))
    return { text, meta: { kind: 'opened', alias: ref.id, version: ref.version } }
  }

  async send(
    caller: C,
    target: string,
    text: string,
    refs: readonly MeshRef[] | undefined,
    signal: AbortSignal,
  ): Promise<{ readonly messageId: string; readonly meta: { readonly kind: 'accepted'; readonly messageId: string } }> {
    signal.throwIfAborted()
    const sender = this.policy.actorOf(caller)
    this.assertCurrent(sender)
    const targetId = await this.native.resolveName(caller, target, signal)
    const recipient = this.policy.actorById(targetId)
    if (recipient === undefined) throw new Error('unavailable')
    if (!this.policy.isCurrent(recipient)) throw new Error('unavailable')
    for (const ref of refs ?? []) {
      if (!this.hasRead(sender, ref) || !this.policy.canShare(sender, recipient, ref)) {
        throw new Error(MESH_EVIDENCE_NOT_OWNED)
      }
    }
    signal.throwIfAborted()
    this.assertCurrent(sender)
    const messageId = await this.native.sendMessage(
      caller, targetId, [{ type: 'text', text: JSON.stringify({ text, ...(refs === undefined ? {} : { refs }) }) }], signal,
    )
    return { messageId, meta: { kind: 'accepted', messageId } }
  }

  private hasRead(actor: MeshActor, ref: MeshRef): boolean {
    return this.opened.get(actor.id)?.has(this.key(ref)) === true
  }

  private assertCurrent(actor: MeshActor): void {
    if (!this.policy.isCurrent(actor)) throw new Error('unavailable')
  }

  private key(ref: MeshRef): string {
    return `${ref.id}@${ref.version}`
  }
}
