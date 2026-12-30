import type { MeshV3WireCommand } from '../../mesh/v3/contracts.ts'
export {
  operation, controlFields, frameHeader, MeshV3WireSnapshot as snapshot,
  type Operation, type Summary, type Review, type MeshV3WireSnapshot as Snapshot,
} from '../../mesh/v3/contracts.ts'

type Payload<T> = T extends MeshV3WireCommand ? Pick<T, 'type' | 'args'> : never
export type Command = Payload<MeshV3WireCommand>
export type Control = Command & {
  sessionId: string; runId: string; expectedRev: number; epoch: number; opId: string
}
