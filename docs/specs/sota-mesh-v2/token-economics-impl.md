Status: draft (2026-12-30)

# Heterogeneous model economics for Mesh v2

The objective is expected correct, delivered output per effective token.
The engine maximizes this ratio over the supplied feasible execution paths
and communication options for one task class. Its answer is conditional on
the host's estimates. It does not infer prices, contact providers, or dispatch work.

Import `token-economics.ts` and `cascade-policy.ts` directly from
`src/mesh/kernel/`. Both are ESM modules. The planner has only a type
dependency on Roster. It uses no prior routing decision, worker count limit,
degree cap, or latency threshold.

## Inputs and accounting

For each model the host supplies a unique id, family (`deepseek` or
`orthogonal`), tier (`fast`, `strong`, or `verifier`), positive input and
output weights, cached-input multiplier α in (0, 1], raw context window,
success probabilities by task class, and `errorCorrelationWith(otherFamily)`.
A DeepSeek-led fleet can provide fast and strong DeepSeek producers and a
separate orthogonal reviewer. The family label alone implies no accuracy or price.

Each offer specifies the estimated token workload for one complete invocation
of its role. Include prompts, evidence, generated reasoning, and outputs
in the host estimates. A dedicated verifier uses its own workload. Supplying
`review` on a producer enables a separately costed review pass. For a strong
fallback the estimate must cover the work after rejection.

For turn t let P denote a stable prefix, hₜ its hit rate, Dₜ the new suffix,
Oₜ the generated tokens and Hₜ the earlier suffixes and outputs still in context.
A turn can override the default hit rate, including a cold first turn.

```text
Hₜ = Σ_{i<t} (Dᵢ + Oᵢ)     for append-only work
Hₜ = 0                      for isolated work
Iₜ = P (1 − hₜ (1 − α)) + Dₜ + Hₜ
T  = inputWeight Σₜ Iₜ + outputWeight Σₜ Oₜ
```

`computeEffectiveTokens` charges generated tokens once as output. Later
replay charges them at the input weight. The physical context check uses
P + Dₜ + Hₜ + Oₜ before discounting. Over-window work throws in standalone
accounting and is ineligible in the planner. Counts must be nonnegative
safe integers. Total work must cost more than zero.

`compareYieldPerToken(a, b)` returns the sign of YₐTᵦ − YᵦTₐ. Zero
yield is valid, zero cost is invalid. Big integers are exact. Finite numbers
use their JavaScript round-trip decimal representation. Use bigint for
large integer scores that would lose precision as numbers. Internal ranking,
budget and crossover comparisons use rational arithmetic. Numeric summaries
round at the output boundary. Nonfinite inputs and out-of-range summaries fail.

## Replay crossover and messages

For a repeated task, let A and B be the standalone solo and specialist costs
under their respective profiles. Let w be the solo input weight, H the
solo suffix plus output length, C the per-task coordination cost and F the
setup cost. The latter two are already expressed in effective tokens.

```text
solo(k)       = kA + wH k(k − 1)/2
specialists(k) = F + k(B + C)
```

`estimateReplayCrossover` returns the first positive k where specialists
are strictly cheaper. Dividing the difference by positive k gives a
nondecreasing function, so integer binary search preserves exact ties.
For wH = 20, A = B, C = 30 and F = 0, k = 4 ties and k = 5 wins.
`firstCheaper` is null if no crossover exists. A finite answer beyond
the safe integer range throws. `maxSoloSubtasks` separately reports
floor((window − P) / H), or null when H is zero. Capacity can force
isolation before the economic crossover. The formula assumes repeated
equal-size work with a constant hit rate. Use explicit turns for uneven work.

`measureMessageSavings` compares a raw message and a `[source:id@version]`
pointer. It multiplies each difference by the recipient count, using the
host tokenizer for token counts and UTF-8 for bytes. Savings can be negative.
Account for any retrieval and wrapper costs separately. The meter checks
pointer shape only. The host still authorizes each disclosure and retrieval.

Pass the expected prefix and the complete next prompt to detect changes
at token boundaries. `stablePrefixTokens` is their token-id common prefix
length. A shorter match emits `prefix-invalidated`. Charge only the stable
cacheable part as P and the rest as Dₜ, using the provider's actual cache
alignment and hit estimate. The warning itself does not change a workload.

## Joint planning

`planHeterogeneousExecution` accepts a task class, fleet, remaining effective
tokens and a risk policy. The policy supplies a minimum expected success,
maximum unconditional probability of delivering an incorrect result, and
a single rework cost R per incorrect delivery. The host can use different
classes for different difficulty levels. No success prior is filled in
when a class is missing.

Let p be draft success, v reviewer accuracy, s strong success on rejection,
and ρ the producer's common-mode error probability for the reviewer family.
The operational meaning of ρ is the chance that a wrong draft causes the
reviewer to share its error. Otherwise the reviewer independently detects
the error with probability v. Initially the good-draft rejection rate is
1 − v and the bad-draft rejection rate is (1 − ρ)v. The tracker can calibrate
each rate separately. With these rates denoted by g and b,

```text
A = p(1 − g)           correct acceptance
M = (1 − p)(1 − b)     incorrect acceptance
q = 1 − A − M          rejection
```

L, V and S are the expected producer, reviewer and fallback costs. A direct
strong path uses that producer's own p and L.

| Strategy | Correct output Y | Incorrect delivery E | Expected model cost |
| --- | --- | --- | --- |
| direct-fast or direct-strong | p | 1 − p | L |
| cascade-fast-verify-escalate | A + qs | M + q(1 − s) | L + V + qS |
| dual-family-verified | A | M | L + V |

A cascade exposes the strong model as `onReject` only. For a cross-family
check without fallback, rejection withholds the result and contributes zero
output. The host must supply calibrated fallback success for the rejected
population or accept the assumption that its class prior applies there.
For p = 0.7, v = 0.95, ρ = 0 and s = 0.98, q = 0.32, Y = 0.9786
and E = 0.0214. At costs 10, 4 and 100 this consumes 46 expected model
tokens and reserves 114 before rework and communication.

A graph is optional. Its tasks need unique ids and acyclic `blockedBy`
dependencies. For `precedence`, the DAG candidate uses the unique transitive
reduction. For `direct`, it retains every declared producer-to-consumer edge.
Star candidates route through a supplied task hub. Sparse candidates specify
directed links. Duplicate links are charged once. A topology must preserve
all required reachability or direct links, according to the delivery mode.
Relays require separate host authorization.

Each candidate has an overhead G = fixedTokens + tokensPerEdge × distinct
directed links, and an optional yield factor f in [0, 1] (default 1).
The host estimates the cost of a link over the whole task, including any
relaying. `workByModel` can override the workload for a particular placement,
including replay mode, cache alignment or reviewer layout. The returned
`optionIndex` identifies the selected placement.

```text
objective = fY / (expected model cost + G + ER)
```

The planner applies the success floor to fY and the error ceiling to E.
It reserves cold-cache costs for the full path including potential escalation,
plus G and one rework when E is positive. Hard admission assumes the host
bounds the supplied token counts and costs. An infeasible or zero-yield
fleet returns null. Ties prefer lower reserve, then lower expected cost,
then stable enumeration by option order and sorted model id. The search
covers all supplied feasible combinations. It cannot infer missing edges,
unlisted placements, true provider behavior, or an optimal fleet from live data.

## Calibration, recovery and failover

`AdaptiveTierTracker(weight)` uses a positive integer prior weight W.
Record the verified correctness of the original candidate, with optional
reviewer id and escalation decision. A later successful repair must not
be counted as a correct draft. The pass key is (model, task class).
Escalation keys also include reviewer and verified draft correctness.

```text
posterior = (W × prior + hits) / (W + observations)
```

A new binary label moves an estimate by at most 1 / (W + observations + 1).
The host records each outcome once. Snapshots contain counters and ids.
JSON round trips preserve estimates when the host restores the same priors.
Restore rejects duplicate keys, invalid counters and review totals that
exceed the corresponding verified labels.

`selectFailoverTier` proposes a single replacement at a committed boundary.
Include the current model in the fleet for comparison. Supply unavailable ids
and the host route predicate. Eligible replacements preserve effort and the
producer or verifier role. A budget switch must reduce expected cost including
rework. The returned reason maps 429 to capacity, quota to quota, and budget
to budget. A null route means no feasible switch. For a non-null route the
host calls `roster.switchModel(workerId, route, reason)` and retains authority
over permissions and dispatch.

## Local verification

The first test commit failed on both missing modules. Five follow-up
regressions failed before the cold-cache, placement, recovery, decimal
and rework fixes. All inputs were synthetic.

| Check | Result |
| --- | --- |
| TypeScript typecheck and production build | Passed |
| Focused unit and integration tests | 27/27 |
| Kernel unit tests including the new cases | 38/38 |
| Kernel integration plus fixed-context and information-boundary | 50/50 |

```sh
npm run typecheck
npm run build
node --import tsx/esm --test tests/unit/mesh/kernel/token-economics.test.ts tests/integration/mesh/kernel/heterogeneous-routing.test.ts
node --import tsx/esm --test "tests/unit/mesh/kernel/**/*.test.ts"
node --import tsx/esm --test "tests/integration/mesh/kernel/**/*.test.ts" tests/integration/fixed-context.test.ts tests/integration/information-boundary.test.ts
```

Additional in-memory checks against the compiled modules preserved reachability
and edge minimality for all 1,024 DAGs under one fixed order of five nodes.
Independent enumeration of discrete draft, reviewer, common-mode and strong
outcomes matched the selected ratio in 10,125 synthetic policy combinations.
These checks used no live provider or billing data. Host activation and
real-model benchmarks remain outside this module.
