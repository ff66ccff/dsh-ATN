import Lean
import Mesh.HeterogeneousTokenOpt

/-! Standalone audit for the routing proofs. Also inspect private dependencies and definitions. -/

open Lean

run_cmd do
  let env ← getEnv
  let some idx := env.getModuleIdx? `Mesh.HeterogeneousTokenOpt
    | throwError "routing module not loaded"
  let allowed := #[`propext, `Classical.choice, `Quot.sound]
  let mut checked : Nat := 0
  for (name, info) in env.constants do
    unless env.getModuleIdxFor? name == some idx do continue
    if info.isAxiom then throwError "unexpected axiom {name}"
    for dep in ← collectAxioms name do
      unless allowed.contains dep do throwError "{name} uses {dep}"
    checked := checked + 1
  if checked == 0 then throwError "empty routing audit"
  logInfo m!"Checked {checked} routing declarations."

open Mesh.HeterogeneousTokenOpt

#print axioms rate_lt_iff
#print axioms rate_le_iff
#print axioms network_optimal_iff
#print axioms maximize_spec
#print axioms fleet_optimum
#print axioms routing_optimal_iff
#print axioms policy_loss_iff
#print axioms avoidable_waste
#print axioms tier_switch_iff
#print axioms heterogeneous_strict
#print axioms optimal_price_iff
#print axioms optimal_policy
#print axioms mixture_bound
#print axioms ratio_partition_optimal
#print axioms mixed_strict
#print axioms refute_ratio_partition
#print axioms cascade_beats_both_iff
#print axioms cascade_requires_uplift
#print axioms no_free_cascade
#print axioms escalation_threshold
#print axioms strong_optimal_iff
#print axioms excess_overhead
#print axioms precision_gain
#print axioms verifier_bound_iff
#print axioms decorrelated_gain
#print axioms prefix_monotone
#print axioms prefix_gain
#print axioms prefix_multiplier
#print axioms kernel_gain
#print axioms fanout_loss_iff
#print axioms independent_fanout_loss
