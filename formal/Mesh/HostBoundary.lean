import Init

namespace Mesh.HostBoundary

/-- Observation points, not a count of business tools. Even a content-free occurrence counts. -/
inductive Port where
  | session | claim | step | listener | projection | jsonl | providerStream | frame
  | diagnostic | dispatch | toolEffect | receipt | spawn | settlement | retry
  | modelRequest | budget | other
  deriving DecidableEq

structure Notice where
  port : Port
  payload : Nat

abbrev Trace := List Notice

/-- The revision also invalidates old approvals on authority or lifecycle changes. -/
structure Live where
  revision : Nat
  journal : List Nat
  steps : Nat
  inbox : List Nat
  deriving DecidableEq

inductive Input where
  | direct (message : Nat)
  | queued (id : Nat)

def available (l : Live) : Input → Bool
  | .direct _ => true
  | .queued i => l.inbox.head? == some i

def remainder (l : Live) : Input → List Nat
  | .direct _ => l.inbox
  | .queued _ => l.inbox.drop 1

/-- The journal, step debit and ordered release plan are private until one decision. -/
structure Scope where
  base : Live
  input : Input
  journal : List Nat
  steps : Nat
  deferred : Trace

def begin (base : Live) (input : Input) : Scope := ⟨base, input, [], 0, []⟩

def stage (s : Scope) (events : List Nat) (steps : Nat) (later : Trace) : Scope :=
  { s with journal := s.journal ++ events, steps := s.steps + steps,
           deferred := s.deferred ++ later }

/-- Authority at the linearization point, including checks on the entire release plan. -/
abbrev Authority := Live → Scope → Bool

inductive Reply where
  | committed
  | rejected (original : Input)

structure Result where
  live : Live
  reply : Reply
  release : Trace

def discard (live : Live) (s : Scope) : Result := ⟨live, .rejected s.input, []⟩

def install (live : Live) (s : Scope) : Live :=
  ⟨live.revision + 1, live.journal ++ s.journal, live.steps + s.steps, remainder live s.input⟩

def authorized (g : Authority) (live : Live) (s : Scope) : Bool :=
  live == s.base && available live s.input && g live s

def Scope.decide (s : Scope) (g : Authority) (live : Live) : Result :=
  if authorized g live s then ⟨install live s, .committed, s.deferred⟩ else discard live s

theorem commit_iff (s : Scope) (g : Authority) (live : Live) :
    (s.decide g live).reply = .committed ↔
      live = s.base ∧ available live s.input = true ∧ g live s = true := by
  simp [Scope.decide, authorized, discard, and_assoc, apply_ite Result.reply]

theorem reject (s : Scope) (g : Authority) (live : Live)
    (no : authorized g live s = false) : s.decide g live = discard live s := by
  simp [Scope.decide, no]

/-- Keep intervening writes. Restoring the original snapshot here would lose them. -/
theorem conflict (s : Scope) (g : Authority) (live : Live) (stale : live ≠ s.base) :
    s.decide g live = discard live s := by
  apply reject
  simp [authorized, stale]

theorem install_once (s : Scope) (g : Authority) (live : Live)
    (ok : authorized g live s = true) :
    s.decide g live = ⟨install live s, .committed, s.deferred⟩ ∧
      ∀ next : Authority, s.decide next (install live s) = discard (install live s) s := by
  refine ⟨by simp [Scope.decide, ok], fun next => conflict s next _ ?_⟩
  have base : live = s.base := by
    simp [authorized] at ok
    exact ok.1.1
  intro eq
  have impossible := congrArg Live.revision (eq.trans base.symm)
  simp [install] at impossible

theorem queued_commit (live : Live) (i : Nat) (tail events : List Nat) (n : Nat)
    (later : Trace) (head : live.inbox = i :: tail) :
    (stage (begin live (.queued i)) events n later).decide (fun _ _ => true) live =
      ⟨⟨live.revision + 1, live.journal ++ events, live.steps + n, tail⟩, .committed, later⟩ := by
  simp [Scope.decide, authorized, available, install, remainder, head, stage, begin]

/-! Bypasses of the private machine. A site can hold or suppress an occurrence.
    Several paths may share a site. An empty route has no such interception point. -/

inductive Site where
  | append | inbox | stream | frames | launch | other (id : Nat)
  deriving DecidableEq

abbrev Barrier := Site → Bool
abbrev View := Port → Prop

structure Path where
  event : Notice
  via : List Site

def escaped (b : Barrier) (xs : List Path) : Trace :=
  (xs.filter fun x => !(x.via.any b)).map Path.event

noncomputable def visible (v : View) (xs : Trace) : Trace := by
  classical
  exact xs.filter fun x => decide (v x.port)

def Covered (b : Barrier) (v : View) (xs : List Path) : Prop :=
  ∀ x ∈ xs, v x.event.port → ∃ site ∈ x.via, b site = true

theorem visible_append (v : View) (a c : Trace) :
    visible v (a ++ c) = visible v a ++ visible v c := by
  simp [visible]

theorem hidden_iff (b : Barrier) (v : View) (xs : List Path) :
    visible v (escaped b xs) = [] ↔ Covered b v xs := by
  classical
  simp [List.eq_nil_iff_forall_not_mem, visible, escaped, Covered]
  grind

/-- Each schedule includes the final authoritative state and all turn-caused bypasses.
    'late' includes effects completing after discard, even if a first snapshot is clean. -/
structure Run where
  scope : Scope
  live : Live
  early : List Path
  late : List Path

structure Observation where
  live : Live
  reply : Reply
  history : Trace

/-- An arbitrary implementation result, including a potentially erroneous release on rejection. -/
noncomputable def observeResult (out : Result) (b : Barrier) (v : View) (past : Trace)
    (r : Run) (drain : Nat) : Observation :=
  ⟨out.live, out.reply,
    visible v (past ++ escaped b r.early ++ out.release.take drain ++ escaped b r.late)⟩

noncomputable def observe (g : Authority) (b : Barrier) (v : View) (past : Trace)
    (r : Run) (drain : Nat) : Observation :=
  observeResult (r.scope.decide g r.live) b v past r drain

noncomputable def baseline (v : View) (past : Trace) (r : Run) : Observation :=
  ⟨r.live, .rejected r.scope.input, visible v past⟩

/-- For full observation, even the discard contract is necessary. An implementation
    cannot hide a queued publication just because no consumer has drained it yet. -/
theorem strict_iff (out : Result) (b : Barrier) (past : Trace) (r : Run) :
    (∀ n, observeResult out b (fun _ => True) past r n = baseline (fun _ => True) past r) ↔
      out = discard r.live r.scope ∧ Covered b (fun _ => True) (r.early ++ r.late) := by
  rw [← hidden_iff]
  constructor
  · intro safe
    have eq := safe out.release.length
    cases out
    simp [observeResult, baseline, discard, visible, escaped, List.append_assoc] at eq ⊢
    obtain ⟨live, reply, pre, empty, post⟩ := eq
    exact ⟨⟨live, reply, List.eq_nil_iff_forall_not_mem.mpr empty⟩, pre, post⟩
  · rintro ⟨rfl, hidden⟩ n
    simp [observeResult, baseline, discard, visible, escaped, List.append_assoc] at hidden ⊢
    exact hidden

theorem rejection_iff (g : Authority) (b : Barrier) (v : View) (past : Trace)
    (r : Run) (drain : Nat) (no : authorized g r.live r.scope = false) :
    observe g b v past r drain = baseline v past r ↔ Covered b v (r.early ++ r.late) := by
  rw [← hidden_iff]
  simp [observe, observeResult, baseline, reject _ _ _ no, discard, escaped, visible_append,
    List.append_assoc]

/-- A consumer may lag the installed batch by any amount. Only the released prefix is added. -/
theorem publish_after (g : Authority) (b : Barrier) (v : View) (past : Trace)
    (r : Run) (drain : Nat) (ok : authorized g r.live r.scope = true)
    (pre : Covered b v r.early) (post : Covered b v r.late) :
    observe g b v past r drain =
      ⟨install r.live r.scope, .committed, visible v (past ++ r.scope.deferred.take drain)⟩ := by
  simp [observe, observeResult, (install_once _ _ _ ok).1, visible_append,
    (hidden_iff ..).mpr pre, (hidden_iff ..).mpr post]

/-- No observer can see even a transient occurrence at any private prefix. -/
theorem private_prefix (b : Barrier) (v : View) (past : Trace) (xs ys : List Path)
    (covered : Covered b v (xs ++ ys)) :
    visible v (past ++ escaped b xs) = visible v past := by
  rw [visible_append, (hidden_iff b v xs).mpr, List.append_nil]
  exact fun x mem => covered x (List.mem_append_left _ mem)

/-- One uncovered occurrence on this rejecting continuation suffices, even with cleanup. -/
theorem witness (g : Authority) (b : Barrier) (v : View) (past : Trace)
    (r : Run) (drain : Nat) (no : authorized g r.live r.scope = false)
    (x : Path) (mem : x ∈ r.early ++ r.late) (watched : v x.event.port)
    (miss : ∀ site ∈ x.via, b site = false) (cleanup : Trace) :
    (observe g b v past r drain).history ++ visible v cleanup ≠ visible v past := by
  intro eq
  have bad : ¬ Covered b v (r.early ++ r.late) := by
    intro h
    obtain ⟨site, occurs, held⟩ := h x mem watched
    simp [miss site occurs] at held
  apply bad
  rw [← rejection_iff g b v past r drain no]
  simp [observe, observeResult, baseline, reject _ _ _ no, discard, visible_append,
    List.append_assoc] at eq ⊢
  exact ⟨eq.1, eq.2.1⟩

/-- Quantify over feasible runs, not a Cartesian product of unrelated prefixes and refusals. -/
abbrev Feasible := Run → Prop

def Atomic (f : Feasible) (g : Authority) (b : Barrier) (v : View) : Prop :=
  ∀ r, f r → authorized g r.live r.scope = false → ∀ past drain,
    observe g b v past r drain = baseline v past r

theorem boundary_iff (f : Feasible) (g : Authority) (b : Barrier) (v : View) :
    Atomic f g b v ↔ ∀ r, f r → authorized g r.live r.scope = false →
      Covered b v (r.early ++ r.late) := by
  constructor
  · intro safe r possible no
    exact (rejection_iff g b v [] r 0 no).mp (safe r possible no [] 0)
  · intro covers r possible no past drain
    exact (rejection_iff g b v past r drain no).mpr (covers r possible no)

/-- If every open trace has a rejecting extension, even an eventually accepted run must
    keep its pre-decision paths private. Late bypasses need covering on refusals. -/
theorem open_frontier (f : Feasible) (g : Authority) (b : Barrier) (v : View)
    (denyable : ∀ r, f r → ∃ t rest, f t ∧ authorized g t.live t.scope = false ∧
      t.early = r.early ++ rest) :
    Atomic f g b v ↔ ∀ r, f r →
      Covered b v r.early ∧ (authorized g r.live r.scope = false → Covered b v r.late) := by
  rw [boundary_iff]
  constructor
  · intro safe r fr
    obtain ⟨t, rest, ft, no, extend⟩ := denyable r fr
    constructor
    · intro x mem
      apply safe t ft no x
      simp [extend, mem]
    · intro denied x mem
      exact safe r fr denied x (List.mem_append_right _ mem)
  · intro safe r fr no x mem
    rcases List.mem_append.mp mem with h | h
    · exact (safe r fr).1 x h
    · exact (safe r fr).2 no x h

/-- Equal public state and input, two refusals. No equality of private proposals is needed. -/
theorem rejected_pair {f : Feasible} {g : Authority} {b : Barrier} {v : View}
    (safe : Atomic f g b v) (r t : Run) (fr : f r) (ft : f t)
    (nr : authorized g r.live r.scope = false) (nt : authorized g t.live t.scope = false)
    (live : r.live = t.live) (input : r.scope.input = t.scope.input) (past : Trace) (m n : Nat) :
    observe g b v past r m = observe g b v past t n := by
  rw [safe r fr nr, safe t ft nt]
  simp [baseline, live, input]

/-- The largest set of ports protected by any selection of the available sites. -/
def Protectable (f : Feasible) (g : Authority) : View := fun p =>
  ∀ r, f r → authorized g r.live r.scope = false →
    ∀ x ∈ r.early ++ r.late, x.event.port = p → x.via ≠ []

theorem attainable_iff (f : Feasible) (g : Authority) (v : View) :
    (∃ b, Atomic f g b v) ↔ ∀ p, v p → Protectable f g p := by
  constructor
  · rintro ⟨b, safe⟩ p watch r possible no x mem eq empty
    obtain ⟨site, occurs, _⟩ :=
      (boundary_iff ..).mp safe r possible no x mem (eq.symm ▸ watch)
    simp [empty] at occurs
  · intro protect
    refine ⟨fun _ => true, (boundary_iff ..).mpr ?_⟩
    intro r possible no x mem watch
    have nonempty := protect _ watch r possible no x mem rfl
    cases h : x.via with
    | nil => exact (nonempty h).elim
    | cons site rest => exact ⟨site, by simp, rfl⟩

theorem maximum (f : Feasible) (g : Authority) :
    ∃ b, Atomic f g b (Protectable f g) := by
  exact (attainable_iff ..).mpr fun _ h => h

/-- A required external effect that cannot be deferred rules out strict all-port refusal. -/
theorem irreversible_tool {f : Feasible} {g : Authority} (r : Run) (possible : f r)
    (no : authorized g r.live r.scope = false) (id : Nat)
    (must : ⟨⟨.toolEffect, id⟩, []⟩ ∈ r.early ++ r.late) :
    ¬ ∃ b, Atomic f g b (fun _ => True) := by
  intro safe
  exact (attainable_iff ..).mp safe .toolEffect trivial r possible no _ must rfl rfl

/-! Small falsifiable instances. These routes are hypotheses, not a DSH call graph. -/

/-- Every port admits a one-occurrence counterexample, including a repeated payload. -/
theorem early_example (s : Scope) (live : Live) (g : Authority) (no : authorized g live s = false)
    (b : Barrier) (past : Trace) (p : Port) (payload : Nat) (via : List Site)
    (miss : via.any b = false) :
    ∃ r : Run, r.scope = s ∧ r.live = live ∧ r.late = [] ∧
      ∀ n, observe g b (fun _ => True) past r n =
        ⟨live, .rejected s.input, past ++ [⟨p, payload⟩]⟩ := by
  refine ⟨⟨s, live, [⟨⟨p, payload⟩, via⟩], []⟩, rfl, rfl, rfl, ?_⟩
  intro n
  simp [observe, observeResult, reject _ _ _ no, discard, visible, escaped, miss]

/-- In this fan-out, subscribers have no independent source. The launch covers the
    dispatch and the eventual receipt and effect. No independent sink gates are needed. -/
def routes : List Path :=
  [⟨⟨.session, 0⟩, [.append]⟩, ⟨⟨.step, 0⟩, [.append]⟩,
   ⟨⟨.listener, 0⟩, [.append, .other 1]⟩, ⟨⟨.projection, 0⟩, [.append, .other 2]⟩,
   ⟨⟨.jsonl, 0⟩, [.append, .other 3]⟩, ⟨⟨.claim, 0⟩, [.inbox]⟩,
   ⟨⟨.providerStream, 0⟩, [.stream]⟩, ⟨⟨.frame, 0⟩, [.frames]⟩,
   ⟨⟨.dispatch, 0⟩, [.launch]⟩, ⟨⟨.toolEffect, 0⟩, [.launch]⟩,
   ⟨⟨.receipt, 0⟩, [.launch, .other 4]⟩]

theorem minimal_example (b : Barrier) :
    Covered b (fun _ => True) routes ↔ b .append = true ∧ b .inbox = true ∧
      b .stream = true ∧ b .frames = true ∧ b .launch = true := by
  simp [Covered, routes]
  grind

/-- Checking only at discard misses an already armed, uncancellable delivery. -/
theorem late_only (s : Scope) (live : Live) (g : Authority) (no : authorized g live s = false)
    (b : Barrier) (past : Trace) (id : Nat) :
    let all : View := fun _ => True
    let r : Run := ⟨s, live, [], [⟨⟨.toolEffect, id⟩, []⟩]⟩
    observe g b all past { r with late := [] } 0 = baseline all past r ∧
      observe g b all past r 0 ≠ baseline all past r := by
  intro all r
  constructor
  · exact (rejection_iff g b all past { r with late := [] } 0 no).mpr (by simp [Covered, r])
  · rw [Ne, rejection_iff g b all past r 0 no]
    simp [Covered, all, r]

end Mesh.HostBoundary
