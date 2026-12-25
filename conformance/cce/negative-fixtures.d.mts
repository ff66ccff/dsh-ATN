import type { CceConformanceAdapter, CceConformanceResult } from './index.mjs'

/** Contracts whose deliberate violation the suite must detect. */
export declare const NEGATIVE_CASES: readonly string[]

/** Wrap a correct adapter so the named contract's rule is deliberately broken. */
export declare function brokenAdapter(base: CceConformanceAdapter, contract: string): CceConformanceAdapter

/** Assert the suite rejects the broken adapter. */
export declare function assertSuiteDetects(
  runSuite: (adapter: CceConformanceAdapter) => Promise<CceConformanceResult>,
  base: CceConformanceAdapter,
  contract: string,
): Promise<CceConformanceResult>
