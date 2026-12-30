import Lean
import Mesh.NetworkTokenTopology

open Lean

/- Inspect the entire defining module, including generated and private declarations. -/
run_cmd do
  let env ← getEnv
  let allowed := #[`propext, `Classical.choice, `Quot.sound]
  let mut count : Nat := 0
  let mut thms : Nat := 0
  for (name, info) in env.constants do
    let some idx := env.getModuleIdxFor? name | continue
    unless env.header.moduleNames[idx.toNat]! == `Mesh.NetworkTokenTopology do continue
    if info.isAxiom then throwError "Unexpected assumption {name}"
    count := count + 1
    let deps ← collectAxioms name
    for dep in deps do
      unless allowed.contains dep do throwError "{name} depends on {dep}"
    if info.isTheorem then
      thms := thms + 1
      logInfo m!"{name}  {deps}"
  if thms == 0 then throwError "Missing topology theorems"
  logInfo m!"Checked {count} declarations including {thms} theorems."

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

/- Named source theorems. The module scan above also checks generated helpers. -/
#print axioms Mesh.NetworkTokenTopology.output_iff
#print axioms Mesh.NetworkTokenTopology.rate_iff
#print axioms Mesh.NetworkTokenTopology.better
#print axioms Mesh.NetworkTokenTopology.no_worse
#print axioms Mesh.NetworkTokenTopology.twice_solo
#print axioms Mesh.NetworkTokenTopology.solo_closed
#print axioms Mesh.NetworkTokenTopology.mesh_lt_iff
#print axioms Mesh.NetworkTokenTopology.solo_lt_iff
#print axioms Mesh.NetworkTokenTopology.solo_one
#print axioms Mesh.NetworkTokenTopology.solo_small
#print axioms Mesh.NetworkTokenTopology.square_gap
#print axioms Mesh.NetworkTokenTopology.disc_identity
#print axioms Mesh.NetworkTokenTopology.sqrt_lt_iff
#print axioms Mesh.NetworkTokenTopology.upper_root
#print axioms Mesh.NetworkTokenTopology.crossover_iff
#print axioms Mesh.NetworkTokenTopology.mesh_rate_iff
#print axioms Mesh.NetworkTokenTopology.bill_identity
#print axioms Mesh.NetworkTokenTopology.kv_break_even
#print axioms Mesh.NetworkTokenTopology.cached_tail
#print axioms Mesh.NetworkTokenTopology.full_price
#print axioms Mesh.NetworkTokenTopology.flat_replay
#print axioms Mesh.NetworkTokenTopology.free_hits
#print axioms Mesh.NetworkTokenTopology.cached_crossover
#print axioms Mesh.NetworkTokenTopology.cache_reversal
#print axioms Mesh.NetworkTokenTopology.solo_append
#print axioms Mesh.NetworkTokenTopology.split_iff
#print axioms Mesh.NetworkTokenTopology.singleton_optimal
#print axioms Mesh.NetworkTokenTopology.single_session_free_hits
#print axioms Mesh.NetworkTokenTopology.chunk_floor
#print axioms Mesh.NetworkTokenTopology.batch_floor
#print axioms Mesh.NetworkTokenTopology.mixed_optimum
#print axioms Mesh.NetworkTokenTopology.argmin_spec
#print axioms Mesh.NetworkTokenTopology.best_chunks_spec
#print axioms Mesh.NetworkTokenTopology.pointer_saving
#print axioms Mesh.NetworkTokenTopology.pointer_iff
#print axioms Mesh.NetworkTokenTopology.saved_positive_iff
#print axioms Mesh.NetworkTokenTopology.direct_beats_pointer
#print axioms Mesh.NetworkTokenTopology.sleep_saving
#print axioms Mesh.NetworkTokenTopology.exclusive
#print axioms Mesh.NetworkTokenTopology.lease_better
#print axioms Mesh.NetworkTokenTopology.lease_expected_rate
#print axioms Mesh.NetworkTokenTopology.smaller_surface
#print axioms Mesh.NetworkTokenTopology.cached_surface
#print axioms Mesh.NetworkTokenTopology.byte_delta
#print axioms Mesh.NetworkTokenTopology.copy_lower_bound
#print axioms Mesh.NetworkTokenTopology.traffic_min
#print axioms Mesh.NetworkTokenTopology.team_loss_iff
#print axioms Mesh.NetworkTokenTopology.choose_cost
#print axioms Mesh.NetworkTokenTopology.optimal
#print axioms Mesh.NetworkTokenTopology.maximizer_iff
#print axioms Mesh.NetworkTokenTopology.hub_transit
#print axioms Mesh.NetworkTokenTopology.tree_path
#print axioms Mesh.NetworkTokenTopology.swarm_loss
#print axioms Mesh.NetworkTokenTopology.clique_loss
#print axioms Mesh.NetworkTokenTopology.naive_team_loss
#print axioms Mesh.NetworkTokenTopology.coordination_cap
#print axioms Mesh.NetworkTokenTopology.cap_attained
#print axioms Mesh.NetworkTokenTopology.clique_quadratic
#print axioms Mesh.NetworkTokenTopology.uniform_iff
#print axioms Mesh.NetworkTokenTopology.bounded_beats_clique
#print axioms Mesh.NetworkTokenTopology.ceilLogTwo_iff
#print axioms Mesh.NetworkTokenTopology.legacy_loss
#print axioms Mesh.NetworkTokenTopology.refute_degree_only
#print axioms Mesh.NetworkTokenTopology.slots_bound
#print axioms Mesh.NetworkTokenTopology.digit_walk
#print axioms Mesh.NetworkTokenTopology.diameter_bound
#print axioms Mesh.NetworkTokenTopology.logarithmic_diameter
