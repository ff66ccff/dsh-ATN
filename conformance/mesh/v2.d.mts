export type MeshV2Case = 'routing' | 'dag' | 'leases' | 'board' | 'switch' | 'barrier' | 'wal' | 'lockout' | 'capabilities'
export const meshV2Cases: readonly MeshV2Case[]
export function checkMeshV2(name: MeshV2Case, observation: unknown): void
export function runMeshV2Conformance(observe: (name: MeshV2Case) => unknown | Promise<unknown>): Promise<void>
