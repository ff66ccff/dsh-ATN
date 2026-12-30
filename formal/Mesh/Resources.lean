import Init

namespace Mesh.Resources

/-- Resource coordinates share one root, including retries and dormant descendants. -/
abbrev Usage := Nat → Nat

structure Ticket where
  key : Nat
  cap : Usage

structure State where
  spent : Usage
  pending : List Ticket
  effects : List Nat
  closed : Bool

def initial : State := ⟨fun _ => 0, [], [], false⟩

def held (jobs : List Ticket) (d : Nat) : Nat := (jobs.map fun j => j.cap d).sum

def Fits (limit : Usage) (s : State) (j : Ticket) : Prop :=
  ∀ d, s.spent d + held s.pending d + j.cap d ≤ limit d

/-- Tight for adversarial usage up to simultaneous, attainable upper bounds. -/
theorem robust_iff_fits (limit : Usage) (s : State) (j : Ticket) :
    (∀ old new : Usage, (∀ d, old d ≤ held s.pending d) → (∀ d, new d ≤ j.cap d) →
      ∀ d, s.spent d + old d + new d ≤ limit d) ↔ Fits limit s j := by
  constructor
  · intro robust
    exact robust (held s.pending) j.cap (fun _ => Nat.le_refl _) (fun _ => Nat.le_refl _)
  · intro fits old new hOld hNew d
    exact Nat.le_trans (Nat.add_le_add (Nat.add_le_add_left (hOld d) _) (hNew d)) (fits d)

/-- start linearizes reservation, the durable key and the irreversible effect.
    An uncertain receipt retains its ticket. A retry with a used key may only stutter. -/
inductive Step (limit : Usage) : State → State → Prop where
  | start (s : State) (j : Ticket) (running : s.closed = false)
      (fresh : j.key ∉ s.effects) (fits : Fits limit s j) :
      Step limit s { s with pending := j :: s.pending, effects := j.key :: s.effects }
  | finish (s : State) (l r : List Ticket) (j : Ticket) (charge : Usage)
      (ticket : s.pending = l ++ j :: r) (bounded : ∀ d, charge d ≤ j.cap d) :
      Step limit s { s with spent := fun d => s.spent d + charge d, pending := l ++ r }
  | stop (s : State) : Step limit s { s with closed := true }
  | idle (s : State) : Step limit s s

inductive Run (limit : Usage) (s : State) : State → Prop where
  | refl : Run limit s s
  | more {u v : State} : Run limit s u → Step limit u v → Run limit s v

def Safe (limit : Usage) (s : State) : Prop :=
  (∀ d, s.spent d + held s.pending d ≤ limit d) ∧ s.effects.Nodup

variable {limit : Usage} {s t : State}

theorem preserve (h : Step limit s t) (safe : Safe limit s) : Safe limit t := by
  obtain ⟨cap, unique⟩ := safe
  cases h with
  | start j _ fresh fits =>
    refine ⟨?_, List.nodup_cons.mpr ⟨fresh, unique⟩⟩
    intro d
    have bound := fits d
    simp [held] at bound ⊢
    omega
  | finish l r j charge ticket bounded =>
    refine ⟨?_, unique⟩
    intro d
    have bound := cap d
    have cost := bounded d
    simp [ticket, held] at bound ⊢
    omega
  | stop | idle => exact ⟨cap, unique⟩

theorem root_safety (h : Run limit initial t) : Safe limit t := by
  induction h with
  | refl => simp [Safe, initial, held]
  | more _ step ih => exact preserve step ih

theorem at_most_once (h : Run limit initial t) (key : Nat) : t.effects.count key ≤ 1 := by
  have unique := (root_safety h).2
  generalize t.effects = keys at unique ⊢
  induction keys with
  | nil => simp
  | cons k ks ih =>
    obtain ⟨new, rest⟩ := List.nodup_cons.mp unique
    by_cases e : k = key
    · subst k
      simp [List.count_eq_zero_of_not_mem new]
    · simpa [List.count_cons, e, Ne.symm e] using ih rest

theorem one_after_stop (h : Step limit s t) (closed : s.closed = true) :
    t.closed = true ∧ t.effects = s.effects ∧ t.pending.Sublist s.pending := by
  cases h with
  | start _ openGate => simp [closed] at openGate
  | finish l r j _ ticket _ =>
    refine ⟨closed, rfl, ?_⟩
    rw [ticket]
    exact ((List.Sublist.refl r).cons j).append_left l
  | stop => exact ⟨rfl, rfl, List.Sublist.refl _⟩
  | idle => exact ⟨closed, rfl, List.Sublist.refl _⟩

theorem stop_barrier (h : Run limit s t) (closed : s.closed = true) :
    t.closed = true ∧ t.effects = s.effects ∧ t.pending.Sublist s.pending := by
  induction h with
  | refl => exact ⟨closed, rfl, List.Sublist.refl _⟩
  | more _ step ih =>
    obtain ⟨shut, eq, sub⟩ := one_after_stop step ih.1
    exact ⟨shut, eq.trans ih.2.1, sub.trans ih.2.2⟩

def Settled (s : State) : Prop := s.closed = true ∧ s.pending = []

theorem silent (h : Run limit s t) (done : Settled s) : t = s := by
  induction h with
  | refl => rfl
  | more _ step ih =>
    subst_vars
    cases step with
    | start _ running => simp [done.1] at running
    | finish _ _ _ _ ticket => simp [done.2] at ticket
    | stop => simp [← done.1]
    | idle => rfl

/-- Closing while an outcome stays unknown need never reach quiescence. -/
theorem stopped_can_stall :
    ∃ limit s, Run limit initial s ∧ s.closed = true ∧ ¬Settled s ∧ Step limit s s := by
  let j : Ticket := ⟨0, fun _ => 1⟩
  let busy : State := ⟨initial.spent, [j], [0], false⟩
  have start : Step (fun _ => 1) initial busy :=
    .start initial j rfl (by simp [initial]) (by simp [Fits, initial, held, j])
  exact ⟨_, _, .more (.more .refl start) (.stop busy), rfl, by simp [Settled, busy], .idle _⟩

/-- A sender cannot tell zero applications from one after losing the receipt.
    Without receiver deduplication, no choice of retry count guarantees exactly one. -/
theorem lost_receipt : ¬ ∃ retries : Nat, ∀ prior : Nat, prior ≤ 1 → prior + retries = 1 := by
  rintro ⟨retries, works⟩
  have zero := works 0 (by decide)
  have one := works 1 (by decide)
  omega

theorem stale_snapshot (limit used : Nat) (last : used + 1 = limit) :
    used + 1 ≤ limit ∧ used + 1 + 1 > limit := by omega

theorem billed_not_rollback (paid fee : Nat) (positive : 0 < fee) : paid + fee ≠ paid := by
  omega

end Mesh.Resources
