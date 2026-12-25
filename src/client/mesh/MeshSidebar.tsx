/** Display facts already authorized by the server. Never accept a raw session or message. */
export type MeshRow = {
  readonly at: string
  readonly actor: string
  readonly material?: { readonly alias: string; readonly version: string }
} & (
  | { readonly kind: 'received'; readonly peer: string; readonly persistence: 'confirmed' | 'unknown' }
  | { readonly kind: 'opened' }
  | { readonly kind: 'adopted'; readonly source: 'member' }
  | { readonly kind: 'unknown' }
)

export interface MeshPage {
  readonly sessionId: string
  readonly epoch: string
  readonly revision: number
  readonly sessionName: string
  readonly active: number | null
  readonly remainingRequests: number | null
  readonly stop: 'open' | 'cancel-requested' | 'cancelled' | 'requested' | 'settled' | 'unknown'
  readonly solo?: boolean
  readonly teamEnabled?: boolean
  readonly rows: readonly MeshRow[]
}

/** Replace the binding on connection, login, workspace, run or grant changes. */
export type MeshBinding = 'offline' | 'unknown' | 'denied' | { readonly epoch: string }

export interface MeshSource {
  getSnapshot(): MeshBinding
  subscribe(listener: () => void): () => void
  snapshot(target: { sessionId: string }, signal: AbortSignal): Promise<MeshPage | 'denied'>
}

interface TabProps {
  readonly scope: { readonly sessionId: string }
  readonly visible: boolean
}

export function createMeshTab(source: MeshSource) {
  return {
    id: 'dsh-atn:mesh',
    title: '协作',
    single: true,
    component: (_props: TabProps) => <section>尚未收到宿主状态</section>,
  }
}
