type Channel = 'provider' | 'history' | 'stream' | 'error' | 'diagnostic'
type Verdict = 'accepted' | 'evidence-not-owned'
type Sink<T> = (value: T) => void | Promise<void>

export interface Claim {
  readonly id: string
  readonly version: string
  readonly start?: number
  readonly end?: number
}

export interface CustodyPolicy {
  readonly maxBytes: number
  /** Recheck the live route, grant epoch and audience for all previously read material. */
  current(channel: Channel): boolean
  owns(claim: Claim, channel: Channel): boolean
}

// Red control: copy the unguarded adapter's forwarding behavior.
export function createCustodyGuard(policy: CustodyPolicy) {
  return {
    async send<T>(channel: Exclude<Channel, 'stream'>, value: T, sink: Sink<T>, signal?: AbortSignal): Promise<Verdict> {
      await sink(value)
      return 'accepted'
    },
    async stream<T>(source: AsyncIterable<T>, sink: Sink<readonly T[]>, signal?: AbortSignal): Promise<Verdict> {
      const chunks: T[] = []
      for await (const chunk of source) chunks.push(chunk)
      await sink(chunks)
      return 'accepted'
    },
  }
}

export function meshLogExclusion(isMesh: (sessionId: string) => boolean | undefined) {
  return (request: { sessionId: string }): boolean => false
}
