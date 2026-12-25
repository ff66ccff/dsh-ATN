/** Portable Mesh test ports. All arguments and snapshots are structured-cloneable data. */
type Awaitable<T> = T | Promise<T>
type Data = Record<string, unknown>
type Binding = { workspaceId: string, rootId: string, runId: string, generation: string, grantEpoch: number }
type Ref = { id: string, version: string }
type Fragment = Ref & { start: number, end: number }

export interface MeshSeed extends Binding {
  team: boolean
  tokenLimit: number
  randomSeed: number
  members: { id: string, address: string }[]
  materials: (Ref & { text: string, readers: string[] })[]
}

export interface MeshOrigin extends Binding {
  sessionId: string
  requestId: string
  batchIndex: number
  callId: string
  attemptId: string
}

export interface MeshSnapshot extends Data {
  invited: { parent: string, childId: string, question: string }[]
  received: { messageId: string, from: string, to: string, text: string, refs: Fragment[] }[]
  opened: (Fragment & { sessionId: string })[]
  adopted: unknown[]
  tasks: { id: string, subject: string, description: string, revision: number, owner: string | null }[]
  steps: number
  writes: number
  modelRequests: number
  sendDispatches: number
  budget: { spent: number, held: number }
}

export type MeshReply = ({ ok: true } | { ok: false, code: string }) & Data
export type MeshHostAction = 'recover' | 'custody' | 'cancelRun' | 'loseNextReceipt' | 'reserve' | 'settle'
export interface MeshWorld {
  command(tool: 'query' | 'contact' | 'record', args: Data, origin: MeshOrigin): Awaitable<MeshReply>
  host(action: MeshHostAction, input?: Data): Awaitable<MeshReply>
  snapshot(): Awaitable<MeshSnapshot>
  observe(sessionId: string, workspaceId?: string): Awaitable<unknown[]>
  close(): Awaitable<void>
}

export interface MeshConformanceAdapter {
  open(seed: MeshSeed): Awaitable<MeshWorld>
}

export interface MeshConformanceResult {
  contracts: number
  passed: number
  failed: number
  failures: { contract: string, message: string }[]
  results: { contract: string, passed: boolean }[]
}

export declare const MESH_CONTRACTS: readonly string[]
export declare function runMeshConformance(adapter: MeshConformanceAdapter): Promise<MeshConformanceResult>
