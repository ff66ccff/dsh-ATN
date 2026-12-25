import Init

namespace Mesh.Collaboration

/-- The observer is the sender. The original peer has an opaque address.
    A newly spawned helper is a distinct recipient and cannot replace that peer. -/
structure State where
  hasAddress : Bool
  sample : Option Bool
  inbox : Option Bool
  helpers : List Bool
  revision : Nat
  deriving DecidableEq

def initial (warm : Bool) : State := ⟨warm, none, none, [], 0⟩

structure Enabled where
  discover : Bool
  read : Bool
  invite : Bool
  send : Bool
  task : Bool

inductive Action where
  | discover
  | read
  | invite (question : Bool)
  | send (message : Bool)
  | task (expected : Nat)

/-- Disabled operations, stale versions and missing addresses leave the state unchanged. -/
def act (e : Enabled) (bit : Bool) (s : State) : Action → State
  | .discover => if e.discover then { s with hasAddress := true } else s
  | .read => if e.read then { s with sample := some bit } else s
  | .invite q => if e.invite then { s with helpers := q :: s.helpers } else s
  | .send b => if e.send && s.hasAddress then { s with inbox := some b } else s
  | .task rev =>
    if e.task && rev == s.revision then { s with revision := s.revision + 1 } else s

/-- Each choice can inspect every current public field but cannot inspect the world directly. -/
abbrev Strategy := List (State → Action)

def run (e : Enabled) (bit : Bool) (s : State) (p : Strategy) : State :=
  p.foldl (fun t pick => act e bit t (pick t)) s

def Bounds (e : Enabled) (warm : Bool) (s : State) : Prop :=
  (s.hasAddress = true → warm = true ∨ e.discover = true) ∧
  (s.inbox ≠ none → e.send = true ∧ (warm = true ∨ e.discover = true)) ∧
  (s.helpers ≠ [] → e.invite = true) ∧
  (s.revision > 0 → e.task = true)

theorem bounds_step (e : Enabled) (warm bit : Bool) (s : State) (a : Action)
    (h : Bounds e warm s) : Bounds e warm (act e bit s a) := by
  unfold Bounds at *
  cases a <;> simp only [act] <;> split <;> simp_all <;> grind

theorem reachable_bounds (e : Enabled) (warm bit : Bool) (p : Strategy) :
    Bounds e warm (run e bit (initial warm) p) := by
  suffices ∀ s, Bounds e warm s → Bounds e warm (run e bit s p) from
    this _ (by simp [Bounds, initial]; exact Or.inl)
  induction p with
  | nil => exact fun _ h => h
  | cons pick ps ih =>
    intro s h
    exact ih _ (bounds_step e warm bit s (pick s) h)

theorem no_content (e : Enabled) (off : e.read = false) (s : State) (p : Strategy) :
    run e true s p = run e false s p := by
  induction p generalizing s with
  | nil => rfl
  | cons pick ps ih =>
    have same : act e true s (pick s) = act e false s (pick s) := by
      cases pick s <;> simp [act, off]
    change run e true (act e true s (pick s)) ps = run e false (act e false s (pick s)) ps
    rw [same, ih]

/-- Goals name observable outcomes only. Growth and a durable version are optional. -/
def Goal (grow board bit : Bool) (s : State) : Prop :=
  s.inbox = some bit ∧ (grow = true → s.helpers ≠ []) ∧ (board = true → s.revision > 0)

def Solves (e : Enabled) (warm grow board : Bool) (p : Strategy) : Prop :=
  ∀ bit, Goal grow board bit (run e bit (initial warm) p)

theorem necessary (e : Enabled) (warm grow board : Bool) (p : Strategy)
    (ok : Solves e warm grow board p) :
    e.read = true ∧ e.send = true ∧ (warm = true ∨ e.discover = true) ∧
    (grow = true → e.invite = true) ∧ (board = true → e.task = true) := by
  obtain ⟨got, helpers, rev⟩ := ok true
  obtain ⟨_, mail, growth, durable⟩ := reachable_bounds e warm true p
  obtain ⟨send, route⟩ := mail (by simp [got])
  refine ⟨?_, send, route, fun h => growth (helpers h), fun h => durable (rev h)⟩
  cases h : e.read with
  | true => rfl
  | false =>
    rw [no_content e h, (ok false).1] at got
    contradiction

def plan (warm grow board : Bool) : Strategy :=
  (if warm then [] else [fun _ => .discover]) ++
  [fun _ => .read, fun s => .send (s.sample.getD false)] ++
  (if grow then [fun _ => .invite false] else []) ++
  (if board then [fun _ => .task 0] else [])

theorem plan_solves (e : Enabled) (warm grow board : Bool)
    (read : e.read = true) (send : e.send = true) (addr : warm = true ∨ e.discover = true)
    (invite : grow = true → e.invite = true) (task : board = true → e.task = true) :
    Solves e warm grow board (plan warm grow board) := by
  intro bit
  cases warm <;> cases grow <;> cases board <;>
    simp at addr invite task <;>
    simp [Goal, run, plan, act, initial, read, send, addr, invite, task]

theorem capability_frontier (e : Enabled) (warm grow board : Bool) :
    (∃ p, Solves e warm grow board p) ↔
      e.read = true ∧ e.send = true ∧ (warm = true ∨ e.discover = true) ∧
      (grow = true → e.invite = true) ∧ (board = true → e.task = true) := by
  constructor
  · rintro ⟨p, ok⟩
    exact necessary e warm grow board p ok
  · rintro ⟨read, send, addr, invite, task⟩
    exact ⟨_, plan_solves e warm grow board read send addr invite task⟩

/-- Count acquired addresses, occupied inboxes, new helpers and revisions.
    Across two worlds the first divergence costs a separate step. -/
def progress (s : State) : Nat :=
  s.hasAddress.toNat + s.inbox.isSome.toNat + s.helpers.length + s.revision

def score (s t : State) : Nat := progress s + if s = t then 0 else 1

theorem progress_step (e : Enabled) (b : Bool) (s : State) (a : Action) :
    progress (act e b s a) ≤ progress s + 1 := by
  cases a <;> simp only [act] <;> split <;> simp [progress] <;> omega

theorem score_step (e : Enabled) (s t : State) (pick : State → Action) :
    score (act e true s (pick s)) (act e false t (pick t)) ≤ score s t + 1 := by
  have bound := progress_step e true s (pick s)
  by_cases same : s = t
  · subst t
    cases h : pick s with
    | read =>
      have eq : progress (act e true s .read) = progress s := by
        simp only [act]; split <;> rfl
      simp only [score, eq, ↓reduceIte]
      split <;> omega
    | _ => rw [h] at bound; simpa only [score, act, ↓reduceIte, Nat.add_zero] using bound
  · simp only [score, same, ↓reduceIte]
    split <;> omega

theorem score_bound (e : Enabled) (s t : State) (p : Strategy) :
    score (run e true s p) (run e false t p) ≤ score s t + p.length := by
  induction p generalizing s t with
  | nil => simp [run]
  | cons pick ps ih =>
    apply Nat.le_trans (ih (act e true s (pick s)) (act e false t (pick t)))
    have step := score_step e s t pick
    rw [List.length_cons]
    omega

theorem delivered_address (e : Enabled) (bit : Bool) (s : State) (p : Strategy)
    (h : s.inbox ≠ none → s.hasAddress = true) :
    (run e bit s p).inbox ≠ none → (run e bit s p).hasAddress = true := by
  induction p generalizing s with
  | nil => exact h
  | cons pick ps ih =>
    apply ih (act e bit s (pick s))
    cases pick s <;> simp only [act] <;> split <;> simp_all

theorem plan_length (warm grow board : Bool) :
    (plan warm grow board).length = 2 + (!warm).toNat + grow.toNat + board.toNat := by
  cases warm <;> cases grow <;> cases board <;> rfl

theorem shortest (e : Enabled) (warm grow board : Bool) (p : Strategy)
    (ok : Solves e warm grow board p) :
    (plan warm grow board).length ≤ p.length := by
  let s := run e true (initial warm) p
  let t := run e false (initial warm) p
  have mail : s.inbox = some true := (ok true).1
  have other : t.inbox = some false := (ok false).1
  have distinct : s ≠ t := fun eq => by rw [eq, other] at mail; contradiction
  have addr : s.hasAddress = true :=
    delivered_address e true (initial warm) p (by simp [initial]) (by change s.inbox ≠ none; simp [mail])
  have helpers : grow.toNat ≤ s.helpers.length := by
    cases h : grow with
    | false => exact Nat.zero_le _
    | true => exact List.length_pos_iff.mpr ((ok true).2.1 h)
  have rev : board.toNat ≤ s.revision := by
    cases h : board with
    | false => exact Nat.zero_le _
    | true => exact (ok true).2.2 h
  have bound : score s t ≤ score (initial warm) (initial warm) + p.length :=
    score_bound e _ _ p
  rw [plan_length]
  simp [score, distinct, progress, addr, mail, initial] at bound
  cases warm <;> simp_all <;> omega

/-- A different goal needs no existing-peer delivery. The invitation carries the bit. -/
theorem fresh_only (bit : Bool) :
    (run ⟨false, true, true, false, false⟩ bit (initial false)
      [fun _ => .read, fun s => .invite (s.sample.getD false)]).helpers = [bit] := by
  rfl

theorem public_message (bit : Bool) :
    (run ⟨false, false, false, true, false⟩ bit (initial true)
      [fun _ => .send true]).inbox = some true := rfl

/-- Three surface commands. Query selects directory or body, contact selects old or fresh. -/
inductive Command where
  | query (body : Bool)
  | contact (fresh : Bool) (payload : Bool)
  | record (expected : Nat)

def encode : Action → Command
  | .discover => .query false
  | .read => .query true
  | .invite q => .contact true q
  | .send b => .contact false b
  | .task r => .record r

def decode : Command → Action
  | .query false => .discover
  | .query true => .read
  | .contact true q => .invite q
  | .contact false b => .send b
  | .record r => .task r

theorem roundtrip (a : Action) : decode (encode a) = a := by cases a <;> rfl

def combined (e : Enabled) (bit : Bool) (s : State) (p : List (State → Command)) : State :=
  p.foldl (fun t pick => act e bit t (decode (pick t))) s

/-- Merge the syntax, retaining the checks on each semantic case. -/
theorem merged_history (e : Enabled) (bit : Bool) (s : State) (p : Strategy) :
    combined e bit s (p.map fun pick t => encode (pick t)) = run e bit s p := by
  induction p generalizing s with
  | nil => rfl
  | cons pick ps ih =>
    simp only [combined, List.map_cons, List.foldl_cons, roundtrip]
    exact ih _

theorem unpack_history (e : Enabled) (bit : Bool) (s : State) (p : List (State → Command)) :
    run e bit s (p.map fun pick t => decode (pick t)) = combined e bit s p := by
  induction p generalizing s with
  | nil => rfl
  | cons pick ps ih => exact ih _

end Mesh.Collaboration
