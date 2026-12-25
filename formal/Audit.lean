import Lean
import Mesh

open Lean

/- Audit by defining module, including generated declarations outside the Mesh namespace. -/
run_cmd do
  let env ← getEnv
  let allowed := #[`propext, `Classical.choice, `Quot.sound]
  let mut seen : Array Name := #[]
  let mut total : Nat := 0
  let mut modules : Array Name := #[]
  for (name, info) in env.constants do
    let some idx := env.getModuleIdxFor? name | continue
    let mod := env.header.moduleNames[idx.toNat]!
    unless (`Mesh).isPrefixOf mod do continue
    if info.isAxiom then throwError "Unexpected assumption {name}"
    if !modules.contains mod then modules := modules.push mod
    total := total + 1
    for dep in ← collectAxioms name do
      unless allowed.contains dep do throwError "{name} depends on {dep}"
      if !seen.contains dep then seen := seen.push dep
  if total == 0 then throwError "No project declarations found"
  logInfo m!"Audited {total} declarations in {modules}. Axiom dependencies {seen}."
