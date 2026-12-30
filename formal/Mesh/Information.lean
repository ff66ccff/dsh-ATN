import Mesh.Admission

namespace Mesh.Information

abbrev World := Nat → Bool
abbrev Grant := Nat → Bool

def permit (parent actor audience : Grant) : Grant :=
  fun i => parent i && actor i && audience i

theorem least_authority (parent actor audience : Grant) (i : Nat) :
    permit parent actor audience i = true ↔
      parent i = true ∧ actor i = true ∧ audience i = true := by
  simp [permit, and_assoc]

theorem maximal_intersection (parent actor audience candidate : Grant)
    (safe : ∀ i, candidate i = true →
      parent i = true ∧ actor i = true ∧ audience i = true) :
    ∀ i, candidate i = true → permit parent actor audience i = true :=
  fun i yes => (least_authority ..).mpr (safe i yes)

/-- A finite adaptive strategy. The leaf may encode a whole trace, including its length. -/
inductive Program (α : Type) where
  | done (out : α)
  | locate (id : Nat) (next : Nat → Program α)
  | fetch (id : Nat) (next : Option Bool → Program α)

variable {α : Type}

/-- The second component is the ordered list of successful content transfers. -/
def run (g : Grant) (w : World) : Program α → α × List Nat
  | .done out => (out, [])
  | .locate i next => run g w (next i)
  | .fetch i next =>
    if g i then
      let r := run g w (next (some (w i)))
      (r.1, i :: r.2)
    else run g w (next none)

theorem owned (g : Grant) (w : World) (p : Program α) :
    ∀ i ∈ (run g w p).2, g i = true := by
  induction p with
  | done => simp [run]
  | locate i _ ih => exact ih i
  | fetch i next ih =>
    cases h : g i with
    | false => simpa [run, h] using ih none
    | true => simpa [run, h] using ih (some (w i))

/-- Agreement is needed only along the left execution, even for adaptive branching. -/
theorem stable (g : Grant) (u v : World) (p : Program α)
    (agree : ∀ i ∈ (run g u p).2, u i = v i) :
    run g u p = run g v p := by
  induction p with
  | done => rfl
  | locate i _ ih => exact ih i agree
  | fetch i next ih =>
    cases h : g i with
    | false =>
      simp only [run, h, Bool.false_eq_true, ↓reduceIte] at agree ⊢
      exact ih none agree
    | true =>
      simp only [run, h, ↓reduceIte, List.forall_mem_cons] at agree ⊢
      rw [← agree.1, ih (some (u i)) agree.2]

theorem noninterference (g : Grant) (u v : World) (p : Program α)
    (low : ∀ i, g i = true → u i = v i) : run g u p = run g v p :=
  stable g u v p fun i mem => low i (owned g u p i mem)

open Admission in
theorem same_observations (g : Grant) (u v : World) (p : Program Proposal)
    (guard : Guard) (s : Host) (low : ∀ i, g i = true → u i = v i) :
    let observe := fun w =>
      let proposal := (run g w p).1
      (allows guard s proposal, step guard s proposal)
    observe u = observe v := by
  dsimp only
  rw [noninterference g u v p low]

theorem pointer_only (g : Grant) (u v : World) (p : Program α)
    (noReads : (run g u p).2 = []) : run g u p = run g v p := by
  apply stable
  simp [noReads]

/-- If a directory count is computed before filtering, the count alone can distinguish. -/
theorem refute_unfiltered_count :
    let g : Grant := fun _ => false
    let count : World → Nat := fun w => if w 0 then 1 else 0
    ∃ u v, (∀ i, g i = true → u i = v i) ∧ count u ≠ count v := by
  exact ⟨fun _ => true, fun _ => false, by simp, by decide⟩

def Exact (g : Grant) (p : Program α) (target : World → α) : Prop :=
  ∀ w, (run g w p).1 = target w

theorem content_needed {g : Grant} {p : Program α} {target : World → α}
    (correct : Exact g p target) {u v : World} (diff : target u ≠ target v) :
    ∃ i ∈ (run g u p).2, g i = true ∧ u i ≠ v i := by
  apply Classical.byContradiction
  intro h
  have eq := stable g u v p (by
    intro i mem
    exact Decidable.byContradiction fun ne => h ⟨i, mem, owned g u p i mem, ne⟩)
  exact diff (by rw [← correct u, ← correct v, eq])

def flip (w : World) (i : Nat) : World := fun j => if j = i then !(w j) else w j

/-- A local lower bound. Global dependence on each variable would be too weak. -/
theorem sensitive_bound {g : Grant} {p : Program α} {target : World → α}
    (correct : Exact g p target) (u : World) (ids : List Nat) (distinct : ids.Nodup)
    (sensitive : ∀ i ∈ ids, target u ≠ target (flip u i)) :
    ids.length ≤ (run g u p).2.length := by
  apply distinct.length_le_of_subset
  intro i mem
  obtain ⟨j, read, _, diff⟩ := content_needed correct (sensitive i mem)
  have same : j = i := Decidable.byContradiction fun ne => diff (by simp [flip, ne])
  exact same ▸ read

def vector (k : Nat) (w : World) : List Bool := (List.range k).map w

theorem vector_bound {g : Grant} {p : Program (List Bool)} {k : Nat}
    (correct : Exact g p (vector k)) (w : World) : k ≤ (run g w p).2.length := by
  rw [← List.length_range (n := k)]
  apply sensitive_bound correct w _ List.nodup_range
  intro i mem same
  have h := List.map_inj_left.mp same i mem
  simp [flip] at h

def collect (next : List Bool → Program α) : List Nat → Program α
  | [] => next []
  | i :: ids => .fetch i fun b => collect (fun xs => next (b.getD false :: xs)) ids

theorem collect_run (g : Grant) (w : World) (next : List Bool → Program α)
    (ids : List Nat) (allowed : ∀ i ∈ ids, g i = true) :
    run g w (collect next ids) =
      let r := run g w (next (ids.map w))
      (r.1, ids ++ r.2) := by
  induction ids generalizing next with
  | nil => simp [collect]
  | cons i ids ih =>
    rw [List.forall_mem_cons] at allowed
    simp [collect, run, allowed.1, ih _ allowed.2]

theorem vector_attained (g : Grant) (k : Nat) (allowed : ∀ i < k, g i = true) :
    ∃ p, Exact g p (vector k) ∧ ∀ w, (run g w p).2.length = k := by
  refine ⟨collect .done (List.range k), ?_, ?_⟩
  all_goals
    intro w
    rw [collect_run g w _ _ (by simpa using allowed)]
    simp [run, vector]

def shortOr : Program Bool :=
  .fetch 0 fun b =>
    if b.getD false then .done true else .fetch 1 fun c => .done (c.getD false)

theorem refute_global_dependence :
    let f : World → Bool := fun w => w 0 || w 1
    let g : Grant := fun _ => true
    Exact g shortOr f ∧ (∀ i < 2, ∃ w, f w ≠ f (flip w i)) ∧
      (run g (fun _ => true) shortOr).2 = [0] := by
  refine ⟨?_, ?_, rfl⟩
  · intro w
    cases h : w 0 <;> simp [shortOr, run, h]
  · intro i hi
    refine ⟨fun _ => false, ?_⟩
    have h : i = 0 ∨ i = 1 := by omega
    rcases h with rfl | rfl <;> decide

end Mesh.Information
