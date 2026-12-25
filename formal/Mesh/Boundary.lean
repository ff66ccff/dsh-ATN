import Mesh.Information

namespace Mesh.Boundary
open Admission Information

/-- Synthetic grammar only. A marker claims the id in the next cell, across any channels.
    Scan every position, including overlapping claims. A dangling marker fails closed. -/
def marker : Event := ⟨.other, 0⟩

def scan (owns : Grant) : Trace → Bool
  | [] => true
  | x :: xs =>
    (if x = marker then (xs.head?.map fun y => owns y.payload).getD false else true) &&
      scan owns xs

def custody (owns : Grant) : Guard := fun _ _ body => scan owns body

theorem missing_anywhere (owns : Grant) (before after : Trace) (ref : Event)
    (missing : owns ref.payload = false) :
    scan owns (before ++ marker :: ref :: after) = false := by
  induction before with
  | nil => simp [scan, missing]
  | cons x xs ih => simp only [List.cons_append, scan, ih, Bool.and_false]

theorem split_claim (owns : Grant) (s : Host) (p : Proposal)
    (before after : List Trace) (left right : Trace) (ref : Event)
    (parts : p.chunks = before ++ [left ++ [marker], ref :: right] ++ after)
    (missing : owns ref.payload = false) :
    allows (custody owns) s p = false ∧ step (custody owns) s p = s := by
  suffices h : allows (custody owns) s p = false from
    ⟨h, (denied_iff_unchanged ..).mpr h⟩
  cases h : allows (custody owns) s p with
  | false => rfl
  | true =>
    obtain ⟨_, canon, _, allow⟩ := (allowed_iff ..).mp h
    rw [← canon, parts] at allow
    have reject := missing_anywhere owns (before.flatten ++ left) (right ++ after.flatten) ref missing
    simp only [custody, List.flatten_append, List.flatten_cons, List.append_assoc,
      List.cons_append, List.nil_append] at allow reject
    exact Bool.noConfusion (allow.symm.trans reject)

def sample (i : Nat) : Proposal :=
  ⟨[[⟨.stream, 42⟩, marker], [⟨.tool, i⟩]],
    [⟨.stream, 42⟩, marker, ⟨.tool, i⟩], none, true, 7⟩

theorem positive_control (owns : Grant) (s : Host) (i : Nat) (read : owns i = true) :
    step (custody owns) s (sample i) = commit s (sample i) := by
  simp [step, allows, framed, custody, sample, scan, marker, read]

/-- Only a fixed public verdict and the committed state are exposed. -/
def observe (g : Guard) (s : Host) (p : Proposal) := (allows g s p, step g s p)

def canonical (p : Proposal) : Option (Nat × Trace) :=
  if framed p then some (p.nextDb, p.finalBlock) else none

theorem factor (g : Guard) (s : Host) (p : Proposal) :
    observe g s p =
      match canonical p with
      | none => (false, s)
      | some (db, body) =>
        if g s db body then (true, ⟨db, s.steps + 1, s.history ++ body⟩) else (false, s) := by
  cases framing : framed p <;> cases ok : g s p.nextDb p.finalBlock <;>
    simp [observe, canonical, step, allows, commit, framing, ok]

/-- Raw partitions, invalid final blocks and invalid replays need not themselves be public. -/
theorem framing_noninterference (g : Guard) (s : Host) (p q : Proposal)
    (low : canonical p = canonical q) : observe g s p = observe g s q := by
  rw [factor, factor, low]

/-- Failing closed does not mask a secret-dependent decision to corrupt the replay. -/
theorem refute_secret_framing (s : Host) :
    let g : Guard := fun _ _ _ => true
    let p := sample 0
    (observe g s p).1 ≠ (observe g s { p with replay := some [] }).1 := by
  change true ≠ false
  decide

end Mesh.Boundary
