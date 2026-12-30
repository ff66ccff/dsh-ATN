import Init

namespace Mesh.Admission

/-- Each element stands for an observable occurrence, even if payloads repeat. -/
inductive Channel where
  | session | step | inbox | stream | tool | result | error | settlement
  | log | telemetry | projection | counter | retry | other
  deriving DecidableEq

structure Event where
  channel : Channel
  payload : Nat
  deriving DecidableEq

abbrev Trace := List Event

section Frontier
variable {X Y : Type}

/-- x is the known prefix. y is any feasible continuation, including cancellation. -/
def SafeEarly (possible : X → Y → Prop) (accept : X → Y → Bool)
    (emit : X → Trace) : Prop :=
  ∀ x y, possible x y → accept x y = false → ∀ before : Trace, before ++ emit x = before

theorem publication_frontier (possible : X → Y → Prop) (accept : X → Y → Bool)
    (emit : X → Trace) :
    SafeEarly possible accept emit ↔
      ∀ x, emit x ≠ [] → ∀ y, possible x y → accept x y = true := by
  constructor
  · intro safe x nonempty y feasible
    cases h : accept x y with
    | true => rfl
    | false => exact (nonempty (by simpa using safe x y feasible h [])).elim
  · intro forced x y feasible denied before
    by_cases h : emit x = []
    · simp [h]
    · exact Bool.noConfusion ((forced x h y feasible).symm.trans denied)

theorem early_witness {possible : X → Y → Prop} {accept : X → Y → Bool}
    {emit : X → Trace} {x : X} (seen : emit x ≠ [])
    (rejectable : ∃ y, possible x y ∧ accept x y = false) (before : Trace) :
    ∃ y, possible x y ∧ accept x y = false ∧
      ∀ later : Trace, before ++ emit x ++ later ≠ before := by
  obtain ⟨y, feasible, denied⟩ := rejectable
  refine ⟨y, feasible, denied, ?_⟩
  intro later eq
  have h := congrArg List.length eq
  have pos := List.length_pos_iff.mpr seen
  simp only [List.length_append] at h
  omega

/-- A prefix that forces acceptance can coexist with a different rejecting branch. -/
theorem refute_unconditional (e : Event) :
    ∃ (accept : Bool → Bool → Bool) (emit : Bool → Trace),
      SafeEarly (fun _ _ => True) accept emit ∧ emit true ≠ [] ∧ accept false false = false := by
  refine ⟨fun x _ => x, fun x => if x then [e] else [], ?_, by simp, rfl⟩
  rw [publication_frontier]
  intro x h y _
  cases x <;> simp_all

end Frontier

/-- db encodes all mutable host state other than the explicit step and history. -/
structure Host where
  db : Nat
  steps : Nat
  history : Trace
  deriving DecidableEq

structure Proposal where
  chunks : List Trace
  finalBlock : Trace
  replay : Option Trace
  complete : Bool
  nextDb : Nat
  deriving DecidableEq

/-- The guard sees the prior host, staged writes and the entire canonical response. -/
abbrev Guard := Host → Nat → Trace → Bool

def framed (p : Proposal) : Bool :=
  p.complete && decide (p.chunks.flatten = p.finalBlock) &&
    decide (p.replay = none ∨ p.replay = some p.finalBlock)

def allows (g : Guard) (s : Host) (p : Proposal) : Bool :=
  framed p && g s p.nextDb p.finalBlock

def commit (s : Host) (p : Proposal) : Host :=
  ⟨p.nextDb, s.steps + 1, s.history ++ p.finalBlock⟩

def step (g : Guard) (s : Host) (p : Proposal) : Host :=
  if allows g s p then commit s p else s

theorem allowed_iff (g : Guard) (s : Host) (p : Proposal) :
    allows g s p = true ↔ p.complete = true ∧ p.chunks.flatten = p.finalBlock ∧
      (p.replay = none ∨ p.replay = some p.finalBlock) ∧ g s p.nextDb p.finalBlock = true := by
  simp [allows, framed, and_assoc]

theorem denied_iff_unchanged (g : Guard) (s : Host) (p : Proposal) :
    step g s p = s ↔ allows g s p = false := by
  cases h : allows g s p with
  | false => simp [step, h]
  | true =>
    simp only [step, h, ite_true, Bool.true_eq_false, iff_false]
    intro same
    have impossible : s.steps + 1 = s.steps := congrArg Host.steps same
    omega

theorem mismatch (g : Guard) (s : Host) (p : Proposal)
    (bad : p.chunks.flatten ≠ p.finalBlock ∨
      (∃ t, p.replay = some t ∧ t ≠ p.finalBlock) ∨ p.complete = false) :
    step g s p = s := by
  rw [denied_iff_unchanged]
  cases h : allows g s p with
  | false => rfl
  | true =>
    obtain ⟨hc, hf, hr, _⟩ := (allowed_iff ..).mp h
    grind

theorem unowned (g : Guard) (s : Host) (p : Proposal)
    (forbidden : g s p.nextDb p.finalBlock = false) : step g s p = s := by
  simp [step, allows, forbidden]

/-- The same canonical payload has the same effect under every partition. -/
theorem rechunk (g : Guard) (s : Host) (p : Proposal) (cs : List Trace)
    (same : cs.flatten = p.chunks.flatten) :
    step g s { p with chunks := cs } = step g s p := by
  simp [step, allows, framed, commit, same]

/-- Recompute authority against each new state. Never reuse a stale verdict. -/
def accepted (g : Guard) (s : Host) : List Proposal → List Proposal
  | [] => []
  | p :: ps =>
    if allows g s p then p :: accepted g (commit s p) ps else accepted g s ps

theorem erase_refusals (g : Guard) (s : Host) (ps : List Proposal) :
    ps.foldl (step g) s = (accepted g s ps).foldl commit s := by
  induction ps generalizing s with
  | nil => rfl
  | cons p ps ih =>
    cases h : allows g s p <;> simp [accepted, step, h, ih]

theorem approved_publishes (g : Guard) (s : Host) (p : Proposal)
    (h : allows g s p = true) :
    (step g s p).history = s.history ++ p.chunks.flatten ∧
      (step g s p).steps = s.steps + 1 := by
  simp [step, h, commit, ((allowed_iff ..).mp h).2.1]

end Mesh.Admission
