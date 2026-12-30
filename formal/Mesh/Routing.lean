import Init

namespace Mesh.Routing

variable {Node : Type}

/-- Newest transmission first. Only the source initially knows this one fact.
    Unrelated, repeated or ineffective transmissions still count toward cost. -/
def Knows (link : Node → Node → Prop) (src : Node) :
    List (Node × Node) → Node → Prop
  | [], v => v = src
  | (a, b) :: rest, v =>
    Knows link src rest v ∨ (v = b ∧ link a b ∧ Knows link src rest a)

def Minimum (link : Node → Node → Prop) (src dst : Node) (cost : Nat) : Prop :=
  (∃ h, Knows link src h dst ∧ h.length = cost) ∧
  ∀ h, Knows link src h dst → cost ≤ h.length

/-- A potential growing by at most one per edge gives a lower bound, even with branching. -/
theorem distance_bound {link : Node → Node → Prop} {src dst : Node}
    (rank : Node → Nat) (edge : ∀ a b, link a b → rank b ≤ rank a + 1)
    (h : List (Node × Node)) (arrived : Knows link src h dst) :
    rank dst ≤ rank src + h.length := by
  induction h generalizing dst with
  | nil => change dst = src at arrived; simp [arrived]
  | cons pair rest ih =>
    obtain ⟨a, b⟩ := pair
    rw [List.length_cons]
    rcases arrived with earlier | ⟨rfl, ab, known⟩
    · have := ih earlier
      omega
    · have := ih known
      have hop := edge a _ ab
      omega

theorem direct {link : Node → Node → Prop} {src dst : Node}
    (apart : dst ≠ src) (edge : link src dst) : Minimum link src dst 1 := by
  constructor
  · exact ⟨[(src, dst)], Or.inr ⟨rfl, edge, rfl⟩, rfl⟩
  · intro h knows
    cases h with
    | nil => exact (apart knows).elim
    | cons => simp

/-- A path with d edges is itself a tree. For d = 2 the middle node can be the parent. -/
def adjacent (a b : Nat) : Prop := a + 1 = b ∨ b + 1 = a

def relay : Nat → List (Nat × Nat)
  | 0 => []
  | n + 1 => (n, n + 1) :: relay n

theorem relay_works (d : Nat) : Knows adjacent 0 (relay d) d ∧ (relay d).length = d := by
  induction d with
  | zero => exact ⟨rfl, rfl⟩
  | succ n ih => exact ⟨Or.inr ⟨rfl, Or.inl rfl, ih.1⟩, by simp [relay, ih.2]⟩

theorem path_minimum (d : Nat) : Minimum adjacent 0 d d := by
  refine ⟨⟨relay d, relay_works d⟩, ?_⟩
  intro h arrived
  have bound := distance_bound (fun n => n) (by unfold adjacent; intros; omega) h arrived
  simpa using bound

theorem shortcut (d : Nat) (far : 2 ≤ d) :
    Minimum adjacent 0 d d ∧
      Minimum (fun a b => adjacent a b ∨ (a = 0 ∧ b = d)) 0 d 1 ∧ 1 < d := by
  exact ⟨path_minimum d, direct (by omega) (Or.inr ⟨rfl, rfl⟩), by omega⟩

end Mesh.Routing
