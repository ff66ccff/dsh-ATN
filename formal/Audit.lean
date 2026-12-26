import Lean
import Mesh

open Lean

/- Audit by defining module, including generated declarations outside the Mesh namespace. -/
run_cmd do
  let env ← getEnv
  let allowed := #[`propext, `Classical.choice, `Quot.sound]
  let mut seen : Array Name := #[]
  let mut declarations : Array String := #[]
  let mut modules : Array Name := #[]
  for (name, info) in env.constants do
    let some idx := env.getModuleIdxFor? name | continue
    let mod := env.header.moduleNames[idx.toNat]!
    unless (`Mesh).isPrefixOf mod do continue
    if info.isAxiom then throwError "Unexpected assumption {name}"
    if !modules.contains mod then modules := modules.push mod
    declarations := declarations.push s!"{mod}  {name}"
    for dep in ← collectAxioms name do
      unless allowed.contains dep do throwError "{name} depends on {dep}"
      if !seen.contains dep then seen := seen.push dep
  let total := declarations.size
  if total == 0 then throwError "No project declarations found"
  for row in declarations.qsort (· < ·) do logInfo m!"{row}"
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
