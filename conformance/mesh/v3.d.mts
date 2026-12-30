/** Black-box probe results. All IDs, amounts and frames are synthetic. */
type Criterion = { id: string, weight: number, depends: string[] }
type Attempt =
  | { id: string, usage: { U: number, H: number, W: number, O: number, reasoning: number },
      prices: [number, number, number, number] }
  | { id: string, usage: null, hold: number }
type Plan = { chunks: number[], cost: number }
type Edge = {
  full: number, reads: number, ref: number, refReads: number, probability: number,
  slice: number, extra: number, encoding: number, mode: string, tokens: number
}
type Probe = { paths: [string, string], logical: [string, string], granted: boolean, writes: number }

export interface MeshV3Observations {
  checklist: {
    frozen: Criterion[], final: Criterion[], intermediateY: number, deliveredY: number,
    reverted: string, retained: string[], finalY: number
  }
  accounting: {
    p0: number, tools: number, compute: number, attempts: Attempt[],
    observed: { T: number, Teq: number, C: number }, coverage: number,
    range: [number, number], held: number, total: number | null
  }
  routing: { route: string[], Y: number, T: number, rho: number, greedyRate: number }
  partition: { mixed: Plan, short: Plan & { mode: string, schemaBytes: number } }
  transport: { edges: Edge[], demand: string[][], delivered: string[][] }
  cutoffs: {
    cascadeBeatsBoth: boolean[], escalation: string[], verifier: string[], ceiling: number,
    fanoutRate: number, copies: number
  }
  waiting: { waits: number, sleepCalls: number }
  writes: {
    probes: Probe[], events: string[], run: string, ref: string, expected: string, before: string,
    approved: string, after: string, afterStale: string, staleRejected: boolean
  }
  evidence: { code: string, businessCommits: number, sends: number, published: number, dependentReady: boolean }
  quarantine: { state: string, retries: number, beforeHold: number, afterHold: number, acknowledged: boolean }
  sidebar: {
    namespace: string, snapshot: string, afterHidden: string,
    frames: { previous: string, cursor: string | null, checked: boolean, revoked: boolean, visible: boolean }[],
    replayAllowed: boolean, controlsAllowed: boolean, cleared: boolean
  }
  boundary: { tier: string, wholeTurnAtomicRollback: boolean }
}

export type MeshV3Case = keyof MeshV3Observations
export const meshV3Cases: readonly MeshV3Case[]
export function assertChecklist(o: MeshV3Observations['checklist']): void
export function assertAccounting(o: MeshV3Observations['accounting']): void
export function assertRouting(o: MeshV3Observations['routing']): void
export function assertPartition(o: MeshV3Observations['partition']): void
export function assertTransport(o: MeshV3Observations['transport']): void
export function assertCutoffs(o: MeshV3Observations['cutoffs']): void
export function assertWaiting(o: MeshV3Observations['waiting']): void
export function assertWrites(o: MeshV3Observations['writes']): void
export function assertEvidence(o: MeshV3Observations['evidence']): void
export function assertQuarantine(o: MeshV3Observations['quarantine']): void
export function assertSidebar(o: MeshV3Observations['sidebar']): void
export function assertBoundary(o: MeshV3Observations['boundary']): void
export function checkMeshV3(name: MeshV3Case, observation: unknown): void
export function runMeshV3Conformance(observations: MeshV3Observations): void
