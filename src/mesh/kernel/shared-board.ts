import { randomUUID } from 'node:crypto'
import type { Claim } from '../custody/guard.ts'
import { requireEvidence, type Owns } from './task-dag.ts'

export interface PostInput {
  topic: string
  parent?: string
  text: string
  refs?: readonly Claim[]
  kind?: 'question' | 'hypothesis' | 'claim'
  audience?: readonly string[]
}
export interface Post extends Omit<PostInput, 'audience'> {
  id: string
  author: string
  refs: readonly Claim[]
}
type Stored = { post: Post, audience: Set<string> }
interface Wake {
  actorId: string
  kind: 'mention' | 'post' | 'task'
  pointer: string
}
interface Intent extends Wake {
  allowed: () => boolean
}

/** One pending notification per pointer, one activation per eligible worker. */
export class WakeQueue {
  readonly #queue = new Map<string, Intent>()
  constructor(private readonly limit = 1024) {}
  enqueue(intents: readonly Intent[]) {
    const batch = new Map(intents.map(i => [JSON.stringify([i.actorId, i.kind, i.pointer]), i]))
    const added = [...batch.keys()].filter(key => !this.#queue.has(key))
    if (this.#queue.size + added.length > this.limit) throw new Error('queue-full')
    for (const [key, intent] of batch) this.#queue.set(key, intent)
  }
  take(eligible: (wake: Wake) => boolean = () => true): Wake[] {
    const signals = new Map<string, Wake>()
    for (const { allowed, ...wake } of this.#queue.values()) {
      if (allowed() === true && eligible(wake) === true && !signals.has(wake.actorId)) signals.set(wake.actorId, wake)
    }
    this.#queue.clear()
    return [...signals.values()]
  }
}

interface BoardOptions {
  owns: Owns
  wakes: WakeQueue
  fanout?: number
  canRead?: (actor: string, topic: string) => boolean
}

function extractRefs(text: string, refs: readonly Claim[]) {
  const result = structuredClone([...refs])
  function collect(value: unknown, depth: number) {
    if (depth > 32) throw new Error('evidence-not-owned')
    if (typeof value === 'string') {
      if (!/^[{[]/.test(value.trimStart())) return
      let decoded: unknown
      try { decoded = JSON.parse(value) } catch { return }
      collect(decoded, depth + 1)
    } else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        if (key === 'refs') {
          if (!Array.isArray(child)) throw new Error('evidence-not-owned')
          result.push(...child)
        }
        collect(child, depth + 1)
      }
    }
  }
  collect(text, 0)
  const decoded = text.replace(/\\u([\da-f]{4})/giu, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
  const tags = /\[(?:source|artifact|receipt):([^\s@[\]]+)@([^\s@[\]]+)\]/gu
  for (const [, id, version] of decoded.matchAll(tags)) {
    if (!result.some(r => r?.id === id && r.version === version && r.start === undefined)) result.push({ id, version })
  }
  if (/\[(?:source|artifact|receipt):/u.test(decoded.replace(tags, ''))) throw new Error('evidence-not-owned')
  return result
}

function mentions(text: string) {
  const plain = text.replace(/^\s*>.*$/gm, '').replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, '')
  return new Set(Array.from(plain.matchAll(/(?:^|[\s(])@([a-zA-Z0-9_-]+)/g), match => match[1]))
}

export class SharedBoard {
  readonly #topics = new Map<string, Set<string>>()
  readonly #subscriptions = new Map<string, Set<string>>()
  readonly #posts = new Map<string, Stored>()
  constructor(private readonly options: BoardOptions) {}

  define(topic: string, participants: readonly string[]) {
    if (!topic) throw new Error('invalid-topic')
    const members = new Set(participants)
    this.#topics.set(topic, members)
    const subscriptions = this.#subscriptions.get(topic) ?? new Set<string>()
    for (const actor of subscriptions) if (!members.has(actor)) subscriptions.delete(actor)
    this.#subscriptions.set(topic, subscriptions)
  }
  #member(actor: string, topic: string) {
    return this.#topics.get(topic)?.has(actor) === true &&
      (!this.options.canRead || this.options.canRead(actor, topic) === true)
  }
  subscribe(actor: string, topic: string) {
    if (!this.#member(actor, topic)) throw new Error('forbidden')
    this.#subscriptions.get(topic)!.add(actor)
  }
  unsubscribe(actor: string, topic: string) { this.#subscriptions.get(topic)?.delete(actor) }

  visible(actor: string, id: string) {
    const row = this.#posts.get(id)
    return !!row && row.audience.has(actor) && this.#member(actor, row.post.topic)
  }
  post(actor: string, input: PostInput): Post {
    const { topic, text, kind, parent, refs = [], audience } = structuredClone(input)
    if (!this.#member(actor, topic)) throw new Error('forbidden')
    if (!text.trim() || Buffer.byteLength(text) > 4096) throw new Error('invalid-body')
    const thread = parent === undefined ? undefined : this.#posts.get(parent)
    if (parent !== undefined && (thread?.post.topic !== topic || !this.visible(actor, parent))) throw new Error('forbidden')
    const readers = new Set([...this.#topics.get(topic)!].filter(id =>
      this.#member(id, topic) && (!thread || thread.audience.has(id))))
    if (audience && (!audience.includes(actor) || audience.some(id => !readers.has(id)))) throw new Error('forbidden')
    const allowed = audience ? new Set(audience) : readers
    const cited = extractRefs(text, refs)
    if (kind === 'claim' || cited.length) requireEvidence(this.options.owns, actor, cited)

    const direct = mentions(text)
    if ([...direct].some(id => !allowed.has(id))) throw new Error('forbidden')
    const recipients = new Set([...direct, ...this.#subscriptions.get(topic)!].filter(id => id !== actor && allowed.has(id)))
    if (recipients.size > Math.min(8, this.options.fanout ?? 8)) throw new Error('fanout-exceeded')
    const id = randomUUID()
    const post = { id, topic, text, author: actor, refs: cited, ...(parent && { parent }), ...(kind && { kind }) }
    this.options.wakes.enqueue([...recipients].map(actorId => ({
      actorId, pointer: id, kind: direct.has(actorId) ? 'mention' : 'post',
      allowed: () => this.visible(actorId, id) && (direct.has(actorId) || this.#subscriptions.get(topic)!.has(actorId)),
    })))
    this.#posts.set(id, { post, audience: allowed })
    return structuredClone(post)
  }
  read(actor: string, topic: string) { return this.replay(actor).filter(post => post.topic === topic) }
  replay(actor: string) {
    return [...this.#posts.values()].filter(row => this.visible(actor, row.post.id)).map(row => structuredClone(row.post))
  }
}
