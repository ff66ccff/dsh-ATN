import Mesh.Routing
import Mesh.Resources
import Mesh.Collaboration

namespace Mesh.Comparison

/- One fact, one authorization epoch. A link is an addressed unicast, with no confidentiality claim.
   Board membership alone says nothing about the content of a post.
   Recruiting means that this caller can add a specialist after seeing the need. -/
abbrev Audience := Nat → Prop
abbrev Link := Nat → Nat → Prop

structure Surface where
  link : Link
  board : Audience
  recruit : Audience

def peers (live : Audience) : Link := fun a b => live a ∧ live b ∧ b ≠ a

def c3 (live invite allowed : Audience) : Surface :=
  ⟨fun a b => peers live a b ∧ allowed a ∧ allowed b,
   fun r => live r ∧ allowed r, fun r => live r ∧ invite r⟩

def dshTeam (tree taskAccess spawn : Audience) : Surface :=
  ⟨peers tree, fun r => tree r ∧ taskAccess r, fun r => tree r ∧ spawn r⟩

def claudeTeams (team taskTools : Audience) (lead : Nat) : Surface :=
  ⟨peers team, fun r => team r ∧ taskTools r, fun r => team r ∧ r = lead⟩

/-- Project a chosen workflow script. No fixed routing or shared output is presumed. -/
def ultracode (handoff : Link) (reports lateSpawn : Audience) : Surface :=
  ⟨handoff, reports, lateSpawn⟩

/-- Only the documented worker board. The coordinator-only late invitation rule is a scenario assumption. -/
def swarm (members : Audience) (coordinator : Nat) : Surface :=
  ⟨fun _ _ => False, members, fun r => members r ∧ r = coordinator⟩

/- A fresh recipient sees the bit only if the post contains it in their view.
   An opaque pointer or a redacted field has carries r = False. -/
def Visible (s : Surface) (carries : Audience) (r : Nat) : Prop := s.board r ∧ carries r

noncomputable def view (s : Surface) (carries : Audience) (r : Nat) (bit : Bool) :
    Option Bool := by
  classical
  exact if Visible s carries r then some bit else none

def Isolated (s : Surface) (carries allowed : Audience) : Prop :=
  ∀ r, ¬ allowed r → view s carries r true = view s carries r false

theorem isolated_iff (s : Surface) (carries allowed : Audience) :
    Isolated s carries allowed ↔ ∀ r, Visible s carries r → allowed r := by
  classical
  constructor
  · intro h r seen
    apply Classical.byContradiction
    intro denied
    have eq := h r denied
    simp [view, seen] at eq
  · intro h r denied
    have hidden : ¬ Visible s carries r := fun v => denied (h r v)
    simp [view, hidden]

theorem c3_isolated (live invite allowed carries : Audience) :
    Isolated (c3 live invite allowed) carries allowed :=
  (isolated_iff ..).mpr fun _ seen => seen.1.2

/-- With the same board audience, recipient filtering removes exactly the unauthorized views. -/
theorem filtered_iff (s : Surface) (invite allowed carries : Audience) (r : Nat) :
    Visible (c3 s.board invite allowed) carries r ↔ Visible s carries r ∧ allowed r := by
  simp [Visible, c3, and_assoc, and_left_comm, and_comm]

/-- A shared post can serve two fresh readers at once. A leak requires the extra
    assumption that the bystander's projection also contains the restricted bit. -/
theorem verifier_and_witness (members allowed carries : Audience) (lead verifier other : Nat)
    (check : members verifier) (ok : allowed verifier) (present : carries verifier)
    (peer : members other) (denied : ¬ allowed other) (copied : carries other) :
    let s := swarm members lead
    (∀ bit, view s carries verifier bit = some bit ∧ view s carries other bit = some bit) ∧
    ¬ Isolated s carries allowed ∧
    ∀ bit, view (c3 members s.recruit allowed) carries verifier bit = some bit ∧
      view (c3 members s.recruit allowed) carries other bit = none := by
  intro s
  refine ⟨?_, fun h => denied ((isolated_iff ..).mp h other ⟨peer, copied⟩), ?_⟩
  all_goals simp [view, Visible, s, swarm, c3, check, ok, present, peer, denied, copied]

theorem redacted_tie (s : Surface) (allowed carries : Audience)
    (redact : ∀ r, carries r → allowed r) : Isolated s carries allowed :=
  (isolated_iff ..).mpr fun r seen => redact r seen.2

open Routing

def star (hub : Nat) : Link := fun a b => a = hub ∨ b = hub

theorem star_minimum {hub a b : Nat} (left : a ≠ hub) (right : b ≠ hub) (apart : b ≠ a) :
    Minimum (star hub) a b 2 := by
  constructor
  · exact ⟨[(hub, b), (a, hub)], Or.inr ⟨rfl, Or.inl rfl,
      Or.inr ⟨rfl, Or.inr rfl, rfl⟩⟩, rfl⟩
  · intro h arrived
    cases h with
    | nil => exact (apart arrived).elim
    | cons pair rest =>
      obtain ⟨x, y⟩ := pair
      cases rest with
      | nil =>
        rcases arrived with early | ⟨rfl, edge, known⟩
        · exact (apart early).elim
        · change x = a at known
          subst x
          exact (edge.elim left right).elim
      | cons => simp

/-- In the same eligible cohort the three addressed transports have identical optima. -/
theorem peer_parity (members invite allowed tasks : Audience) (lead a b : Nat)
    (pair : peers members a b) (sender : allowed a) (recipient : allowed b) :
    Minimum (c3 members invite allowed).link a b 1 ∧
    Minimum (dshTeam members tasks invite).link a b 1 ∧
    Minimum (claudeTeams members tasks lead).link a b 1 :=
  ⟨direct pair.2.2 ⟨pair, sender, recipient⟩, direct pair.2.2 pair, direct pair.2.2 pair⟩

/-- Even a relay cannot reach a recipient after all its incoming edges disappear. -/
theorem cut {edges : Link} {a b : Nat} (apart : b ≠ a) (blocked : ∀ x, ¬ edges x b)
    (h : List (Nat × Nat)) : ¬ Knows edges a h b := by
  induction h with
  | nil => exact apart
  | cons pair rest ih =>
    obtain ⟨x, y⟩ := pair
    rintro (old | ⟨rfl, edge, _⟩)
    · exact ih old
    · exact blocked x edge

theorem revoked (live invite allowed : Audience) {a b : Nat}
    (apart : b ≠ a) (no : ¬ allowed b) (h : List (Nat × Nat)) :
    ¬ Knows (c3 live invite allowed).link a h b :=
  cut apart (fun _ edge => no edge.2.2) h

/- One specialist per distinct possible need. No initial specialists and no substitution.
   One need becomes public before dispatch. A fixed roster must cover all possibilities. -/
def Feasible (s : Surface) (caller : Nat) (needs : List Nat) (slots : Nat) : Prop :=
  ∃ pick : Nat → List Nat,
    (¬ s.recruit caller → ∀ i j, pick i = pick j) ∧
    ∀ i ∈ needs, i ∈ pick i ∧ (pick i).length ≤ slots

theorem roster_iff (s : Surface) (caller : Nat) (needs : List Nat)
    (unique : needs.Nodup) (nonempty : needs ≠ []) (slots : Nat) :
    Feasible s caller needs slots ↔
      (s.recruit caller ∧ 1 ≤ slots) ∨ needs.length ≤ slots := by
  constructor
  · rintro ⟨pick, fixed, covers⟩
    obtain ⟨i, mem⟩ := List.exists_mem_of_ne_nil needs nonempty
    by_cases can : s.recruit caller
    · obtain ⟨hit, cap⟩ := covers i mem
      exact Or.inl ⟨can, Nat.le_trans (List.length_pos_of_mem hit) cap⟩
    · right
      apply Nat.le_trans _ (covers i mem).2
      apply unique.length_le_of_subset
      intro j hj
      rw [fixed can i j]
      exact (covers j hj).1
  · rintro (⟨can, cap⟩ | cap)
    · exact ⟨fun i => [i], fun no => (no can).elim, fun _ _ => ⟨by simp, cap⟩⟩
    · exact ⟨fun _ => needs, fun _ _ _ => rfl, fun _ hi => ⟨hi, cap⟩⟩

theorem adaptive_gap (s : Surface) (caller : Nat) (needs : List Nat)
    (unique : needs.Nodup) (many : 1 < needs.length) :
    Feasible s caller needs 1 ↔ s.recruit caller := by
  rw [roster_iff s caller needs unique (List.ne_nil_of_length_pos (by omega))]
  simp [Nat.not_le.mpr many]

/-- A script can make exactly the same adaptive choice if its late-spawn rule permits it. -/
theorem workflow_tie (live invite allowed reports : Audience) (edges : Link)
    (caller : Nat) (needs : List Nat) (slots : Nat) :
    Feasible (ultracode edges reports (fun r => live r ∧ invite r)) caller needs slots ↔
    Feasible (c3 live invite allowed) caller needs slots := Iff.rfl

/-- Only the lead adds teammates here. Peer messaging remains available. -/
theorem lead_only (members tasks : Audience) (lead caller : Nat) (inTeam : members caller) :
    Feasible (claudeTeams members tasks lead) caller [1, 2] 1 ↔ caller = lead := by
  rw [adaptive_gap _ _ _ (by decide) (by decide)]
  simp [claudeTeams, inTeam]

/-- A late choice of the specialist is distinct from delivery to an existing peer.
    This is the actual three-command encoding of the earlier collaboration construction. -/
theorem c3_contact (e : Collaboration.Enabled) (warm grow board : Bool)
    (read : e.read = true) (send : e.send = true) (addr : warm = true ∨ e.discover = true)
    (invite : grow = true → e.invite = true) (task : board = true → e.task = true) :
    ∃ p : List (Collaboration.State → Collaboration.Command),
      p.length = 2 + (!warm).toNat + grow.toNat + board.toNat ∧
      ∀ bit, Collaboration.Goal grow board bit
        (Collaboration.combined e bit (Collaboration.initial warm) p) := by
  let picks := Collaboration.plan warm grow board
  refine ⟨picks.map (fun pick t => Collaboration.encode (pick t)), ?_, ?_⟩
  · rw [List.length_map]
    exact Collaboration.plan_length ..
  · intro bit
    rw [Collaboration.merged_history]
    exact Collaboration.plan_solves e warm grow board read send addr invite task bit

open Resources

/- The host owns an immutable partial map indexed by material and version. Each publication
   samples the live grant for that exact tuple. One bit stands for the requested fragment.
   Only the linearization point is modeled, not the pending preview or provider transport. -/
abbrev Archive := Nat → Nat → Option Bool
abbrev Permit := Nat → Nat → Nat → Bool

structure Read where
  ticket : Ticket
  reader : Nat
  material : Nat
  version : Nat
  permit : Permit
  bit : Bool

def fetch (store : Archive) (r : Read) : Option Bool :=
  if r.permit r.reader r.material r.version then store r.material r.version else none

def Valid (store : Archive) (r : Read) : Prop :=
  r.permit r.reader r.material r.version = true ∧ store r.material r.version = some r.bit

theorem fetch_iff (store : Archive) (r : Read) :
    fetch store r = some r.bit ↔ Valid store r := by
  cases h : r.permit r.reader r.material r.version <;> simp [fetch, Valid, h]

/-- A fallback to another revision can return a correct bit for the wrong snapshot. -/
theorem refute_latest :
    ∃ store : Archive, ∃ r : Read, store r.material (r.version + 1) = some r.bit ∧
      r.permit r.reader r.material r.version = true ∧ fetch store r = some (!r.bit) := by
  exact ⟨fun _ v => some (v == 1), ⟨⟨0, fun _ => 1⟩, 0, 0, 0, fun _ _ _ => true, true⟩,
    rfl, rfl, rfl⟩

/-- Newest first. Other steps include non-read effects, refusals, stop and settlement.
    A read publishes only at a successful reservation with a fresh stable operation key. -/
inductive History (store : Archive) (limit : Usage) (start : State) : State → List Read → Prop where
  | empty : History store limit start start []
  | other {s t rows} : History store limit start s rows → Step limit s t →
      History store limit start t rows
  | publish {s rows} (prior : History store limit start s rows) (r : Read)
      (openGate : s.closed = false) (fresh : r.ticket.key ∉ s.effects)
      (fits : Fits limit s r.ticket) (got : fetch store r = some r.bit) :
      History store limit start
        { s with pending := r.ticket :: s.pending, effects := r.ticket.key :: s.effects } (r :: rows)

def keys (rows : List Read) := rows.map fun r => r.ticket.key

variable {store : Archive} {limit : Usage} {start finish : State} {rows : List Read}

/-- Keeping the initial suffix matters: a repeated key from before the trace cannot
    be disguised as a new publication, even if unrelated effects are interleaved. -/
theorem project (h : History store limit start finish rows) :
    Run limit start finish ∧ (keys rows ++ start.effects).Sublist finish.effects ∧
    ∀ r ∈ rows, Valid store r := by
  induction h with
  | empty => exact ⟨.refl, List.Sublist.refl _, by simp⟩
  | other _ step ih =>
    refine ⟨.more ih.1 step, ?_, ih.2.2⟩
    cases step with
    | start j => exact ih.2.1.cons j.key
    | finish | stop | idle => exact ih.2.1
  | publish prior r running fresh fits got ih =>
    refine ⟨.more ih.1 (.start _ r.ticket running fresh fits), ih.2.1.cons_cons r.ticket.key, ?_⟩
    exact List.forall_mem_cons.mpr ⟨(fetch_iff ..).mp got, ih.2.2⟩

theorem read_safety (h : History store limit initial finish rows) :
    (∀ d, finish.spent d + held finish.pending d ≤ limit d) ∧
    (keys rows).Nodup ∧ (∀ r ∈ rows, Valid store r) := by
  obtain ⟨run, sub, valid⟩ := project h
  obtain ⟨budget, unique⟩ := root_safety run
  simp only [initial, List.append_nil] at sub
  exact ⟨budget, unique.sublist sub, valid⟩

theorem closed_suffix (h : History store limit start finish rows) (closed : start.closed = true) :
    rows = [] ∧ finish.effects = start.effects ∧ finish.pending.Sublist start.pending := by
  obtain ⟨run, sub, _⟩ := project h
  obtain ⟨_, same, pending⟩ := stop_barrier run closed
  have bound := sub.length_le
  simp [keys, same] at bound
  exact ⟨List.length_eq_zero_iff.mp (by omega), same, pending⟩

/-- Positive control: an authorized query at the last slot can publish, then stop.
    Its key remains spent even with no receipt yet. -/
theorem last_slot (r : Read) (ok : Valid store r) :
    ∃ t, History store r.ticket.cap initial t [r] ∧ t.closed = true ∧
      t.pending = [r.ticket] ∧ t.effects = [r.ticket.key] := by
  have sent := History.publish (limit := r.ticket.cap) (start := initial) .empty r
    rfl (by simp [initial]) (by simp [Fits, initial, held]) ((fetch_iff ..).mpr ok)
  exact ⟨_, .other sent (.stop _), rfl, rfl, rfl⟩

end Mesh.Comparison
