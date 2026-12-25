import type { CceSnapshot, CceEvent } from '../lib/cce/index.js'

/** One refusal code from the stable CCE vocabulary. */
export type CceRefusalCode = string

/** Contracts the suite checks, in order. */
export declare const CCE_CONTRACTS: readonly string[]

/** A host adapter exposing the package's public CCE primitives. */
export interface CceConformanceAdapter {
  readonly ids: {
    principalId(value: string): unknown
    missionId(value: string): unknown
    contractId(value: string): unknown
    commandId(value: string): unknown
    artifactHash(value: string): unknown
  }
  errorCode?(error: unknown): string | undefined
  open(): Promise<{
    readonly journal: unknown
    readonly runtime: unknown
    close?(): void | Promise<void>
  }>
}

/** Aggregate result of one conformance run. */
export interface CceConformanceResult {
  readonly contracts: number
  readonly passedContracts: number
  readonly failed: number
  readonly failures: readonly { contract: string; code?: string | null; message: string }[]
  readonly results: readonly { contract: string; passed: boolean }[]
}

/** Run every CCE contract against one adapter. */
export declare function runCceConformance(adapter: CceConformanceAdapter): Promise<CceConformanceResult>

export type { CceSnapshot, CceEvent }
