import Lean
import Mesh.NetworkTokenTopology

open Lean

/- Inspect the entire defining module, including generated and private declarations. -/
run_cmd do
  let env ← getEnv
  let allowed := #[`propext, `Classical.choice, `Quot.sound]
  let mut count := 0
  let mut thms := 0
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
example : solo 10 2 3 = mesh 11 0 3 3 ∧ crossover 10 2 11 0 3 = 4 := by decide
example : crossover 20 1 5 0 0 = 1 := by decide
example : pointer 10 3 100 5 = 350 ∧ broadcast 10 100 = 1000 := by decide
example : pointer 10 10 100 5 > broadcast 10 100 := by decide
