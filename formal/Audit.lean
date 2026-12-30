import Lean
import Mesh

open Lean

/- Audit by defining module, including generated declarations outside the Mesh namespace. -/
run_cmd do
  let env ← getEnv
  let allowed := #[`propext, `Classical.choice, `Quot.sound]
  let mut seen : Array Name := #[]
  let mut total : Nat := 0
  let mut theorems : Nat := 0
  let mut explicitThms : Array String := #[]
  let mut privateThms : Nat := 0
  let mut modules : Array Name := #[]
  for (name, info) in env.constants do
    let some idx := env.getModuleIdxFor? name | continue
    let mod := env.header.moduleNames[idx.toNat]!
    unless (`Mesh).isPrefixOf mod do continue
    if info.isAxiom then throwError "Unexpected assumption {name}"
    if !modules.contains mod then modules := modules.push mod
    total := total + 1
    let deps ← collectAxioms name
    for dep in deps do
      unless allowed.contains dep do throwError "{name} depends on {dep}"
      if !seen.contains dep then seen := seen.push dep
    if info.isTheorem then
      theorems := theorems + 1
      -- Generated helpers have no source range. Proof-valued field projections do.
      if !env.isProjectionFn name && (← findDeclarationRanges? name).isSome then
        if isPrivateName name then privateThms := privateThms + 1
        explicitThms := explicitThms.push s!"{name}  {deps}"
  if total == 0 then throwError "No project declarations found"
  for row in explicitThms.qsort (· < ·) do logInfo m!"{row}"
  logInfo m!"{explicitThms.size} explicit theorems ({privateThms} private), {theorems} including generated theorems."
  logInfo m!"Audited {total} declarations in {modules}. Axiom dependencies {seen}."

/- Small regression cases. A shared public bit and an addressed message have different audiences. -/
open Mesh.Comparison in
example :
    Isolated (c3 (fun _ => True) (fun _ => True) (fun i => i = 1)) (fun _ => True) (fun i => i = 1) ∧
    ¬ Isolated (swarm (fun _ => True) 0) (fun _ => True) (fun i => i = 1) := by
  constructor
  · exact c3_isolated _ _ _ _
  · intro h
    exact Nat.zero_ne_one ((isolated_iff ..).mp h 0 ⟨trivial, trivial⟩)

open Mesh.Comparison in
example : Mesh.Routing.Minimum (star 0) 1 2 2 ∧
    Mesh.Routing.Minimum (claudeTeams (fun _ => True) (fun _ => True) 0).link 1 2 1 :=
  ⟨star_minimum (by decide) (by decide) (by decide),
   Mesh.Routing.direct (by decide) ⟨trivial, trivial, by decide⟩⟩

run_cmd do
  for name in #[`Mesh.Comparison.adaptive_gap, `Mesh.Comparison.verifier_and_witness,
      `Mesh.Comparison.read_safety, `Mesh.Comparison.closed_suffix] do
    unless (← getEnv).contains name do throwError "Missing comparison theorem {name}"

/- Pin the public theorem sets from both standalone audits. The scan above also
   reports their axiom dependencies and checks all private and generated code. -/
run_cmd do
  let env ← getEnv
  let check (mod : Name) (names : Array Name) : Lean.Elab.Command.CommandElabM Unit := do
    let some idx := env.getModuleIdx? mod | throwError "Missing module {mod}"
    for suffix in names do
      let name := mod ++ suffix
      unless env.getModuleIdxFor? name == some idx && (env.find? name).any (·.isTheorem) do
        throwError "Missing theorem {name}"
  check `Mesh.HeterogeneousTokenOpt #[
    `rate_lt_iff, `rate_le_iff, `network_optimal_iff, `maximize_spec, `fleet_optimum,
    `routing_optimal_iff, `policy_loss_iff, `avoidable_waste, `tier_switch_iff,
    `heterogeneous_strict, `optimal_price_iff, `optimal_policy, `mixture_bound,
    `ratio_partition_optimal, `mixed_strict, `refute_ratio_partition, `cascade_beats_both_iff,
    `cascade_requires_uplift, `no_free_cascade, `escalation_threshold, `strong_optimal_iff,
    `excess_overhead, `precision_gain, `verifier_bound_iff, `decorrelated_gain,
    `prefix_monotone, `prefix_gain, `prefix_multiplier, `kernel_gain, `fanout_loss_iff,
    `independent_fanout_loss]
  check `Mesh.NetworkTokenTopology #[
    `output_iff, `rate_iff, `better, `no_worse, `twice_solo, `solo_closed, `mesh_lt_iff,
    `solo_lt_iff, `solo_one, `solo_small, `square_gap, `disc_identity, `sqrt_lt_iff,
    `upper_root, `crossover_iff, `mesh_rate_iff, `bill_identity, `kv_break_even, `cached_tail,
    `full_price, `flat_replay, `free_hits, `cached_crossover, `cache_reversal, `solo_append,
    `split_iff, `singleton_optimal, `single_session_free_hits, `chunk_floor, `batch_floor,
    `mixed_optimum, `argmin_spec, `best_chunks_spec, `pointer_saving, `pointer_iff,
    `saved_positive_iff, `direct_beats_pointer, `sleep_saving, `exclusive, `lease_better,
    `lease_expected_rate, `smaller_surface, `cached_surface, `byte_delta, `copy_lower_bound,
    `traffic_min, `team_loss_iff, `choose_cost, `optimal, `maximizer_iff, `hub_transit,
    `tree_path, `swarm_loss, `clique_loss, `naive_team_loss, `coordination_cap, `cap_attained,
    `clique_quadratic, `uniform_iff, `bounded_beats_clique, `ceilLogTwo_iff, `legacy_loss,
    `refute_degree_only, `slots_bound, `digit_walk, `diameter_bound, `logarithmic_diameter]

section TopologyExamples

open Mesh.NetworkTokenTopology

/- Exact tie at three steps. Strict crossover at four. -/
example : solo 10 2 3 = mesh 11 0 3 3 ∧ crossover 10 2 11 0 3 = 4 := by
  have win := (crossover_iff (s := 2) (by decide) 10 11 0 3 4).mp (by decide)
  have tie := (not_congr (crossover_iff (s := 2) (by decide) 10 11 0 3 3)).mp (by decide)
  exact ⟨by decide, by omega⟩
example : crossover 20 1 5 0 0 = 1 := by
  have win := (crossover_iff (s := 1) (by decide) 20 5 0 0 1).mp (by decide)
  have zero := (not_congr (crossover_iff (s := 1) (by decide) 20 5 0 0 0)).mp (by decide)
  omega
example : pointer 10 3 100 5 = 350 ∧ broadcast 10 100 = 1000 := by decide
example : pointer 10 10 100 5 > broadcast 10 100 := by decide

/- Synthetic workloads. Identical paid delivery lets a hub or tree tie.
   Two leaves require another ingestion. Empty background degree is free. -/
example :
    let p : Prices := ⟨4, 1⟩
    let m : Post := ⟨0, [1], 2, 3⟩
    traffic p .dag [m] = 14 ∧
    traffic p (.hub 0) [m] = 14 ∧
    traffic p (.hub 2) [m] = 28 ∧
    traffic p (.tree fun i => [i]) [m] = 28 ∧
    traffic p (.sparse (fun _ _ => []) (fun _ => [])) [m] = 14 ∧
    traffic p (.sparse (fun _ _ => [2]) (fun _ => [3])) [m] = 42 ∧
    traffic p (.clique [0, 1, 2, 3]) [m] = 42 ∧
    traffic p (.board [1, 2, 3, 4]) [m] = 56 := by decide

example :
    uniform 8 1 10 = 80 ∧ uniform 8 (ceilLogTwo 8 + 1) 10 = 320 ∧
    cliqueCost 8 10 = 560 := by decide

example :
    let j : Job := ⟨⟨1, 1⟩, 10, 8, 5, 13, 0, 3, [⟨0, [1], 2, 3⟩]⟩
    cost j (choose j) = 76 ∧ cost { j with prices := ⟨1, 0⟩ }
      (choose { j with prices := ⟨1, 0⟩ }) = 42 := by decide

example : batch ⟨1, 1⟩ 10 4 8 (bestChunks ⟨1, 1⟩ 10 4 8 4) = 64 := by
  obtain ⟨size, best⟩ := best_chunks_spec ⟨1, 1⟩ 10 4 8 4
  exact Nat.le_antisymm (best [1, 1] (by decide)) (mixed_optimum _ size).1

example :
    let a : Meter := ⟨4, 20⟩
    let b : Meter := ⟨10, 0⟩
    b.raw < a.raw ∧ a.bill ⟨10, 1⟩ < b.bill ⟨10, 1⟩ := by decide

example : (1 : Rat) / expected 100 (1 / 4) 40 < 1 / expected 100 0 40 :=
  lease_better (by decide) (by decide)
    ⟨(Rat.lt_div_iff (by decide)).mpr (by rw [Rat.zero_mul]; decide),
      Rat.le_of_lt ((Rat.div_lt_iff (by decide)).mpr (by rw [Rat.one_mul]; decide))⟩
    (by decide)

end TopologyExamples
