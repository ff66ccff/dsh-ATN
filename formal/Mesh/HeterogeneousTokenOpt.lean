import Init

/-! Exact expected output per effective token. No assumptions about a particular runtime. -/

namespace Mesh.HeterogeneousTokenOpt

/-- Output may be net of rework. Every complete alternative has positive expected cost. -/
structure Outcome where
  value : Rat
  tokens : Rat
  pos : 0 < tokens

def Outcome.rate (a : Outcome) : Rat := a.value / a.tokens

def Outcome.margin (a : Outcome) (q : Rat) : Rat := a.value - q * a.tokens

def Outcome.plus (a b : Outcome) : Outcome :=
  ⟨a.value + b.value, a.tokens + b.tokens, by have := a.pos; have := b.pos; grind⟩

theorem rate_lt_iff (a b : Outcome) :
    a.rate < b.rate ↔ a.value * b.tokens < b.value * a.tokens := by
  unfold Outcome.rate
  rw [Rat.div_lt_iff a.pos, ← Rat.mul_lt_mul_right b.pos, Rat.mul_assoc,
      Rat.mul_comm a.tokens, ← Rat.mul_assoc, Rat.div_mul_cancel (Rat.ne_of_gt b.pos)]

theorem rate_le_iff (a b : Outcome) :
    a.rate ≤ b.rate ↔ a.value * b.tokens ≤ b.value * a.tokens := by
  rw [← Rat.not_lt, rate_lt_iff, Rat.not_lt]

private theorem margin_self (a : Outcome) : a.margin a.rate = 0 := by
  unfold Outcome.margin Outcome.rate
  rw [Rat.div_mul_cancel (Rat.ne_of_gt a.pos)]
  grind

private theorem rate_le_price (a : Outcome) (q : Rat) :
    a.rate ≤ q ↔ a.margin q ≤ 0 := by
  unfold Outcome.rate Outcome.margin
  rw [← Rat.not_lt, Rat.lt_div_iff a.pos]
  grind

private theorem price_le_rate (a : Outcome) (q : Rat) :
    q ≤ a.rate ↔ 0 ≤ a.margin q := by
  unfold Outcome.rate Outcome.margin
  rw [← Rat.not_lt, Rat.div_lt_iff a.pos]
  grind

/-- Whole-policy certificate for any feasible set, including nonseparable constraints. -/
theorem network_optimal_iff (feasible : Outcome → Prop) (a : Outcome) (q : Rat) :
    (feasible a ∧ a.rate = q ∧ ∀ b, feasible b → b.rate ≤ q) ↔
    (feasible a ∧ a.margin q = 0 ∧ ∀ b, feasible b → b.margin q ≤ 0) := by
  have eq : a.rate = q ↔ a.margin q = 0 := by
    constructor
    · rintro rfl
      exact margin_self a
    · intro zero
      exact Rat.le_antisymm ((rate_le_price a q).mpr (by grind))
        ((price_le_rate a q).mpr (by grind))
  simp only [eq, rate_le_price]

/-- Executable selection from a nonempty finite menu, with the first maximum winning ties. -/
def maximize (score : Outcome → Rat) (first : Outcome) : List Outcome → Outcome
  | [] => first
  | x :: xs =>
    let next := maximize score x xs
    if score first < score next then next else first

theorem maximize_spec (score : Outcome → Rat) (first : Outcome) (xs : List Outcome) :
    maximize score first xs ∈ first :: xs ∧
      ∀ a ∈ first :: xs, score a ≤ score (maximize score first xs) := by
  induction xs generalizing first with
  | nil => simp [maximize]
  | cons x xs ih =>
    obtain ⟨hm, hb⟩ := ih x
    rw [maximize]
    split <;> grind

/-- L and H are distinguished baselines. Further entries can be whole networks. -/
structure Task where
  low : Outcome
  high : Outcome
  extra : List Outcome := []

def Task.menu (x : Task) := x.low :: x.high :: x.extra

def Task.pick (score : Outcome → Rat) (x : Task) :=
  maximize score x.low (x.high :: x.extra)

private theorem pick_spec (score : Outcome → Rat) (x : Task) :
    x.pick score ∈ x.menu ∧ ∀ a ∈ x.menu, score a ≤ score (x.pick score) :=
  maximize_spec score x.low (x.high :: x.extra)

/-- Nonempty workload. Each occurrence is independently routable, even for repeated tasks. -/
inductive Fleet where
  | one (x : Task)
  | more (x : Task) (xs : Fleet)

def Fleet.tasks : Fleet → List Task
  | .one x => [x]
  | .more x xs => x :: xs.tasks

def Fleet.run (f : Task → Outcome) : Fleet → Outcome
  | .one x => f x
  | .more x xs => (f x).plus (xs.run f)

/-- Exhaustive reference search over the Cartesian product, with no uniformity restriction. -/
def Fleet.all : Fleet → List Outcome
  | .one x => x.menu
  | .more x xs => x.menu.flatMap fun a => xs.all.map a.plus

def Fleet.Allowed (w : Fleet) (f : Task → Outcome) : Prop :=
  ∀ x ∈ w.tasks, f x ∈ x.menu

private theorem more_mem (x : Task) (xs : Fleet) (o : Outcome) :
    o ∈ (Fleet.more x xs).all ↔ ∃ a ∈ x.menu, ∃ b ∈ xs.all, a.plus b = o := by
  simp only [Fleet.all, List.mem_flatMap, List.mem_map]

private theorem run_mem (w : Fleet) (f : Task → Outcome) (hf : w.Allowed f) :
    w.run f ∈ w.all := by
  induction w with
  | one x => exact hf x List.mem_cons_self
  | more x xs ih =>
    exact (more_mem x xs _).mpr ⟨f x, hf x List.mem_cons_self, xs.run f,
      ih (fun y hy => hf y (List.mem_cons_of_mem x hy)), rfl⟩

def Fleet.optimum (w : Fleet) := maximize Outcome.rate (w.run Task.low) w.all

theorem fleet_optimum (w : Fleet) :
    w.optimum ∈ w.all ∧ ∀ a ∈ w.all, a.rate ≤ w.optimum.rate := by
  have hl := run_mem w Task.low (fun _ _ => List.mem_cons_self)
  obtain ⟨hm, hb⟩ := maximize_spec Outcome.rate (w.run Task.low) w.all
  unfold Fleet.optimum
  exact ⟨(List.mem_cons.mp hm).elim (fun h => h.symm ▸ hl) id,
    fun a ha => hb a (List.mem_cons_of_mem _ ha)⟩

/-- At price q each task maximizes absolute surplus, not its own rate. -/
def Fleet.BestAt (w : Fleet) (f : Task → Outcome) (q : Rat) : Prop :=
  ∀ x ∈ w.tasks, ∀ a ∈ x.menu, a.margin q ≤ (f x).margin q

private theorem margin_plus (a b : Outcome) (q : Rat) :
    (a.plus b).margin q = a.margin q + b.margin q := by
  unfold Outcome.plus Outcome.margin
  grind

private theorem separable (w : Fleet) (f : Task → Outcome) (hf : w.Allowed f) (q : Rat) :
    (∀ o ∈ w.all, o.margin q ≤ (w.run f).margin q) ↔ w.BestAt f q := by
  induction w with
  | one x => simp [Fleet.all, Fleet.run, Fleet.BestAt, Fleet.tasks]
  | more x xs ih =>
    have ht : xs.Allowed f := fun y hy => hf y (List.mem_cons_of_mem x hy)
    have hx := hf x List.mem_cons_self
    rw [Fleet.run, margin_plus]
    constructor
    · intro h
      have tail : xs.BestAt f q := by
        apply (ih ht).mp
        intro b hb
        have hh := h _ ((more_mem x xs _).mpr ⟨f x, hx, b, hb, rfl⟩)
        rw [margin_plus] at hh
        grind
      intro y hy a ha
      rcases List.mem_cons.mp hy with rfl | hy
      · have hh := h _ ((more_mem _ xs _).mpr ⟨a, ha, xs.run f, run_mem xs f ht, rfl⟩)
        rw [margin_plus] at hh
        grind
      · exact tail y hy a ha
    · intro h o ho
      obtain ⟨a, ha, b, hb, rfl⟩ := (more_mem x xs o).mp ho
      have head := h x List.mem_cons_self a ha
      have tail := (ih ht).mpr (fun y hy => h y (List.mem_cons_of_mem x hy)) b hb
      rw [margin_plus]
      grind

/-- Necessary and sufficient certificate, evaluated at the candidate's aggregate rate. -/
theorem routing_optimal_iff (w : Fleet) (f : Task → Outcome) (hf : w.Allowed f) :
    (∀ o ∈ w.all, o.rate ≤ (w.run f).rate) ↔ w.BestAt f (w.run f).rate := by
  rw [← separable w f hf, margin_self]
  simp only [rate_le_price]

/-- A strict local surplus improvement witnesses the strict global gap, in both directions. -/
theorem policy_loss_iff (w : Fleet) (f : Task → Outcome) (hf : w.Allowed f) :
    (w.run f).rate < w.optimum.rate ↔
    ∃ x ∈ w.tasks, ∃ a ∈ x.menu, (f x).margin (w.run f).rate < a.margin (w.run f).rate := by
  have opt := fleet_optimum w
  have test := routing_optimal_iff w f hf
  constructor
  · intro h
    apply Classical.byContradiction
    intro no
    have best : w.BestAt f (w.run f).rate := fun x hx a ha =>
      Rat.not_lt.mp (fun lt => no ⟨x, hx, a, ha, lt⟩)
    exact (Rat.not_lt.mpr (test.mpr best _ opt.1)) h
  · rintro ⟨x, hx, a, ha, lt⟩
    apply Classical.byContradiction
    intro no
    have best : w.BestAt f (w.run f).rate := by
      apply test.mp
      intro o ho
      have := opt.2 o ho
      grind
    exact Rat.not_lt.mpr (best x hx a ha) lt

def priced (q : Rat) := Task.pick (fun a => a.margin q)

private theorem priced_mem (w : Fleet) (q : Rat) : w.run (priced q) ∈ w.all :=
  run_mem w _ (fun x _ => (pick_spec (fun a => a.margin q) x).1)

/-- The maximum total surplus has a unique zero, the true maximum aggregate ratio. -/
theorem optimal_price_iff (w : Fleet) (q : Rat) :
    (w.run (priced q)).margin q = 0 ↔ q = w.optimum.rate := by
  obtain ⟨hm, hb⟩ := fleet_optimum w
  have top := hb _ (priced_mem w q)
  have bound := (separable w (priced q)
    (fun x _ => (pick_spec (fun a => a.margin q) x).1) q).mpr
    (fun x _ => (pick_spec (fun a => a.margin q) x).2) _ hm
  constructor
  · intro zero
    have lo := (price_le_rate (w.run (priced q)) q).mpr (by grind)
    have hi : w.optimum.rate ≤ q := (rate_le_price _ _).mpr (by grind)
    grind
  · rintro rfl
    have := margin_self w.optimum
    rw [rate_le_price] at top
    grind

theorem optimal_policy (w : Fleet) :
    w.run (priced w.optimum.rate) ∈ w.all ∧
    (w.run (priced w.optimum.rate)).rate = w.optimum.rate := by
  have zero := (optimal_price_iff w _).mpr rfl
  exact ⟨priced_mem w _, Rat.le_antisymm
    ((rate_le_price _ _).mpr (by grind)) ((price_le_rate _ _).mpr (by grind))⟩

/-- A cost-saving replacement is strictly beneficial at positive *fleet* output. -/
theorem avoidable_waste (w : Fleet) (f : Task → Outcome) (hf : w.Allowed f)
    (positive : 0 < (w.run f).value) (x : Task) (hx : x ∈ w.tasks)
    (a : Outcome) (ha : a ∈ x.menu) (quality : (f x).value ≤ a.value)
    (cost : a.tokens < (f x).tokens) : (w.run f).rate < w.optimum.rate := by
  have price : 0 < (w.run f).rate := by
    rw [Outcome.rate, Rat.lt_div_iff (w.run f).pos]
    grind
  have := Rat.mul_lt_mul_of_pos_left cost price
  exact (policy_loss_iff w f hf).mpr ⟨x, hx, a, ha, by unfold Outcome.margin; grind⟩

/-- For a more expensive H, compare incremental output per *extra* token to the fleet price. -/
theorem tier_switch_iff (x : Task) (q : Rat) (cost : x.low.tokens < x.high.tokens) :
    (x.low.margin q < x.high.margin q ↔
      q < (x.high.value - x.low.value) / (x.high.tokens - x.low.tokens)) ∧
    (x.high.margin q < x.low.margin q ↔
      (x.high.value - x.low.value) / (x.high.tokens - x.low.tokens) < q) := by
  have pos : 0 < x.high.tokens - x.low.tokens := by grind
  rw [Rat.lt_div_iff pos, Rat.div_lt_iff pos]
  unfold Outcome.margin
  grind

private theorem loses_at_optimum (w : Fleet) (f : Task → Outcome) (hf : w.Allowed f)
    (x : Task) (hx : x ∈ w.tasks) (a : Outcome) (ha : a ∈ x.menu)
    (win : (f x).margin w.optimum.rate < a.margin w.optimum.rate) :
    (w.run f).rate < w.optimum.rate := by
  have le := (fleet_optimum w).2 _ (run_mem w f hf)
  apply Classical.byContradiction
  intro no
  have tie := Rat.le_antisymm le (Rat.not_lt.mp no)
  rw [← tie] at win
  exact no ((policy_loss_iff w f hf).mpr ⟨x, hx, a, ha, win⟩)

theorem heterogeneous_strict (w : Fleet)
    (winsL : ∃ x ∈ w.tasks, x.high.margin w.optimum.rate < x.low.margin w.optimum.rate)
    (winsH : ∃ x ∈ w.tasks, x.low.margin w.optimum.rate < x.high.margin w.optimum.rate) :
    (w.run Task.low).rate < w.optimum.rate ∧ (w.run Task.high).rate < w.optimum.rate := by
  have hi : w.Allowed Task.high := fun _ _ => List.mem_cons_of_mem _ List.mem_cons_self
  have lo : w.Allowed Task.low := fun _ _ => List.mem_cons_self
  obtain ⟨x, hx, hl⟩ := winsL
  obtain ⟨y, hy, hh⟩ := winsH
  exact ⟨loses_at_optimum w _ lo y hy _ (hi y hy) hh,
    loses_at_optimum w _ hi x hx _ (lo x hx) hl⟩

/-- Randomization compares expected totals. Weights need not be normalized. -/
theorem mixture_bound (w : Fleet) (mix : List (Rat × Outcome))
    (ok : ∀ z ∈ mix, 0 ≤ z.1 ∧ z.2 ∈ w.all)
    (pos : 0 < (mix.map fun z => z.1 * z.2.tokens).sum) :
    (mix.map fun z => z.1 * z.2.value).sum /
      (mix.map fun z => z.1 * z.2.tokens).sum ≤ w.optimum.rate := by
  rw [← Rat.not_lt, Rat.lt_div_iff pos, Rat.not_lt]
  clear pos
  induction mix with
  | nil => simp
  | cons z zs ih =>
    obtain ⟨weight, hm⟩ := ok z List.mem_cons_self
    have ht := ih (fun a ha => ok a (List.mem_cons_of_mem z ha))
    have hs := (rate_le_price _ _).mp ((fleet_optimum w).2 _ hm)
    unfold Outcome.margin at hs
    have hw := Rat.mul_le_mul_of_nonneg_left hs weight
    simp only [List.map_cons, List.sum_cons]
    grind

/-- Each task has a fixed token budget, which can vary between tasks. -/
def Fleet.FixedCosts (w : Fleet) : Prop :=
  ∀ x ∈ w.tasks, ∀ a ∈ x.menu, a.tokens = x.low.tokens

def Fleet.RatioMax (w : Fleet) (f : Task → Outcome) : Prop :=
  ∀ x ∈ w.tasks, ∀ a ∈ x.menu, a.rate ≤ (f x).rate

private theorem same_cost (a b : Outcome) (he : a.tokens = b.tokens) (q : Rat) :
    a.rate < b.rate ↔ a.margin q < b.margin q := by
  rw [rate_lt_iff, he, Rat.mul_lt_mul_right b.pos]
  unfold Outcome.margin
  rw [he]
  grind

theorem ratio_partition_optimal (w : Fleet) (f : Task → Outcome) (hf : w.Allowed f)
    (fixed : w.FixedCosts) (best : w.RatioMax f) :
    ∀ o ∈ w.all, o.rate ≤ (w.run f).rate := by
  apply (routing_optimal_iff w f hf).mpr
  intro x hx a ha
  rw [← Rat.not_lt, ← same_cost _ _ ((fixed x hx _ (hf x hx)).trans (fixed x hx a ha).symm)]
  exact Rat.not_lt.mpr (best x hx a ha)

theorem mixed_strict (w : Fleet) (f : Task → Outcome) (hf : w.Allowed f)
    (fixed : w.FixedCosts) (best : w.RatioMax f)
    (winsL : ∃ x ∈ w.tasks, x.high.rate < x.low.rate)
    (winsH : ∃ x ∈ w.tasks, x.low.rate < x.high.rate) :
    (w.run Task.low).rate < (w.run f).rate ∧ (w.run Task.high).rate < (w.run f).rate := by
  have top := ratio_partition_optimal w f hf fixed best _ (fleet_optimum w).1
  obtain ⟨x, hx, hl⟩ := winsL
  obtain ⟨y, hy, hh⟩ := winsH
  have costs := fun z hz => fixed z hz z.high (List.mem_cons_of_mem _ List.mem_cons_self)
  obtain ⟨l, h⟩ := heterogeneous_strict w
    ⟨x, hx, (same_cost _ _ (costs x hx) _).mp hl⟩
    ⟨y, hy, (same_cost _ _ (costs y hy).symm _).mp hh⟩
  grind

/-- Both local wins are strict. Even with higher cost and yield for H on both tasks,
    the local ratio rule loses to both homogeneous routes and the optimum. -/
theorem refute_ratio_partition :
    ∃ (w : Fleet) (f : Task → Outcome), w.Allowed f ∧ w.RatioMax f ∧
      (∃ x ∈ w.tasks, x.high.rate < x.low.rate) ∧
      (∃ x ∈ w.tasks, x.low.rate < x.high.rate) ∧
      (w.run f).rate < (w.run Task.high).rate ∧
      (w.run f).rate = 2/15 ∧ (w.run Task.low).rate = 1/6 ∧
      (w.run Task.high).rate = 1/6 ∧ w.optimum.rate = 1/5 := by
  let x : Task := ⟨⟨1/3, 1, by decide⟩, ⟨1, 4, by decide⟩, []⟩
  let y : Task := ⟨⟨0, 1, by decide⟩, ⟨1/3, 4, by decide⟩, []⟩
  let w := Fleet.more x (.one y)
  let f := Task.pick Outcome.rate
  exact ⟨w, f, fun t _ => (pick_spec _ t).1, fun t _ => (pick_spec _ t).2,
    ⟨x, List.mem_cons_self, by decide +revert +kernel⟩,
    ⟨y, List.mem_cons_of_mem _ List.mem_cons_self, by decide +revert +kernel⟩,
    by decide +revert +kernel, by decide +revert +kernel, by decide +revert +kernel,
    by decide +revert +kernel, by decide +revert +kernel⟩

/-! One speculative attempt. The rejection branch has the direct H outcome in expectation. -/

structure Cascade where
  low : Outcome
  high : Outcome
  verifier : Rat
  overhead : 0 ≤ verifier
  pass : Rat
  probability : 0 ≤ pass ∧ pass ≤ 1
  accepted : Rat

def Cascade.upfront (c : Cascade) := c.low.tokens + c.verifier

def Cascade.result (c : Cascade) : Outcome where
  value := c.pass * c.accepted + (1 - c.pass) * c.high.value
  tokens := c.upfront + (1 - c.pass) * c.high.tokens
  pos := by
    have hp := c.probability.2
    have := Rat.mul_nonneg (show 0 ≤ 1 - c.pass by grind) (Rat.le_of_lt c.high.pos)
    have := c.low.pos
    have := c.overhead
    unfold upfront
    grind

def Cascade.threshold (c : Cascade) :=
  c.high.value * c.upfront / (c.accepted * c.high.tokens)

/-- Retain the signed coefficient of p: it may vanish or reverse the cheap comparison. -/
theorem cascade_beats_both_iff (c : Cascade) :
    (c.low.rate < c.result.rate ∧ c.high.rate < c.result.rate) ↔
    (c.low.value * (c.upfront + c.high.tokens) - c.high.value * c.low.tokens <
      c.pass * ((c.accepted - c.high.value) * c.low.tokens + c.low.value * c.high.tokens) ∧
     c.high.value * c.upfront < c.pass * c.accepted * c.high.tokens) := by
  rw [rate_lt_iff, rate_lt_iff]
  unfold Cascade.result
  grind

/-- A double win requires the accepted branch to cover even the verifier's opportunity cost. -/
theorem cascade_requires_uplift (c : Cascade) (low : c.low.rate < c.result.rate)
    (high : c.high.rate < c.result.rate) :
    c.low.value + c.result.rate * c.verifier < c.pass * c.accepted := by
  let q := c.result.rate
  have l : c.low.value < q * c.low.tokens := (Rat.div_lt_iff c.low.pos).mp low
  have h : c.high.value < q * c.high.tokens := (Rat.div_lt_iff c.high.pos).mp high
  have hp := c.probability.2
  have fallback := Rat.mul_le_mul_of_nonneg_left (Rat.le_of_lt h) (show 0 ≤ 1 - c.pass by grind)
  have zero : c.pass * c.accepted + (1 - c.pass) * c.high.value -
      q * (c.low.tokens + c.verifier + (1 - c.pass) * c.high.tokens) = 0 :=
    margin_self c.result
  change c.low.value + q * c.verifier < _
  grind

/-- Pure screening cannot beat both direct routes when rejected cheap work has nonnegative value. -/
theorem no_free_cascade (c : Cascade) (nonneg : 0 ≤ c.low.value)
    (screen : c.pass * c.accepted ≤ c.low.value) :
    c.result.rate ≤ c.low.rate ∨ c.result.rate ≤ c.high.rate := by
  by_cases low : c.low.rate < c.result.rate
  · right
    apply Rat.not_lt.mp
    intro high
    have need := cascade_requires_uplift c low high
    have pos : 0 < c.result.rate := by
      have := (Rat.div_lt_iff c.low.pos).mp low
      have h := (Rat.mul_pos_iff_of_pos_right c.low.pos (a := c.result.rate)).mp
      exact h (by grind)
    have := Rat.mul_nonneg (Rat.le_of_lt pos) c.overhead
    grind
  · exact Or.inl (Rat.not_lt.mp low)

/-- The threshold is for acceptance, not for correctness or the rejection probability. -/
theorem escalation_threshold (c : Cascade) (ha : 0 < c.accepted) :
    (c.result.rate < c.high.rate ↔ c.pass < c.threshold) ∧
    (c.result.rate = c.high.rate ↔ c.pass = c.threshold) ∧
    (c.high.rate < c.result.rate ↔ c.threshold < c.pass) := by
  have pos := Rat.mul_pos ha c.high.pos
  have below : c.result.rate < c.high.rate ↔ c.pass < c.threshold := by
    rw [rate_lt_iff, Cascade.threshold, Rat.lt_div_iff pos]
    unfold Cascade.result
    grind
  have above : c.high.rate < c.result.rate ↔ c.threshold < c.pass := by
    rw [rate_lt_iff, Cascade.threshold, Rat.div_lt_iff pos]
    unfold Cascade.result
    grind
  exact ⟨below, by grind, above⟩

theorem strong_optimal_iff (c : Cascade) (ha : 0 < c.accepted) :
    (c.low.rate < c.high.rate ∧ c.result.rate < c.high.rate) ↔
    (c.low.value * c.high.tokens < c.high.value * c.low.tokens ∧ c.pass < c.threshold) := by
  rw [rate_lt_iff, (escalation_threshold c ha).1]

theorem excess_overhead (c : Cascade) (hb : 0 < c.high.value)
    (quality : c.accepted ≤ c.high.value) (cost : c.pass * c.high.tokens < c.upfront) :
    c.result.rate < c.high.rate := by
  have saved := Rat.mul_lt_mul_of_pos_left cost hb
  have h := Rat.mul_le_mul_of_nonneg_right quality
    (Rat.mul_nonneg c.probability.1 (Rat.le_of_lt c.high.pos))
  rw [rate_lt_iff]
  unfold Cascade.result
  grind

/-! Joint acceptance frequencies. No independence assumption for the generator and verifier. -/

structure Review where
  good : Rat
  bad : Rat
  mass : 0 ≤ good ∧ 0 ≤ bad ∧ good + bad ≤ 1
  tokens : Rat
  cost : 0 ≤ tokens

def Review.precision (r : Review) := r.good / (r.good + r.bad)

def Review.Decorrelates (x s : Review) : Prop :=
  0 < s.good ∧ s.good ≤ x.good ∧ x.bad < s.bad

structure Verification where
  generator : Rat
  pos : 0 < generator
  reward : Rat
  value : 0 < reward
  penalty : Rat
  rework : 0 < penalty

def Verification.result (v : Verification) (r : Review) : Outcome :=
  ⟨v.reward * r.good - v.penalty * r.bad, v.generator + r.tokens,
   by have := v.pos; have := r.cost; grind⟩

def Verification.limit (v : Verification) (s x : Review) :=
  (v.result x).value * (v.generator + s.tokens) / (v.result s).value - v.generator

theorem precision_gain (s x : Review) (h : x.Decorrelates s) :
    s.precision < x.precision := by
  obtain ⟨pos, good, bad⟩ := h
  have hs := s.mass.2.1
  have hx := x.mass.2.1
  let a : Outcome := ⟨s.good, s.good + s.bad, by grind⟩
  let b : Outcome := ⟨x.good, x.good + x.bad, by grind⟩
  apply (rate_lt_iff a b).mpr
  have lt := Rat.mul_lt_mul_of_pos_left bad pos
  have le := Rat.mul_le_mul_of_nonneg_right good hs
  unfold a b
  grind

/-- Full verifier cost ceiling, not just the incremental premium. -/
theorem verifier_bound_iff (v : Verification) (s x : Review) (hs : 0 < (v.result s).value) :
    (v.result s).rate < (v.result x).rate ↔ x.tokens < v.limit s x := by
  rw [rate_lt_iff, Verification.limit]
  have ht : x.tokens < (v.result x).value * (v.generator + s.tokens) /
      (v.result s).value - v.generator ↔
      v.generator + x.tokens < (v.result x).value * (v.generator + s.tokens) /
      (v.result s).value := by grind
  rw [ht, Rat.lt_div_iff hs, Rat.mul_comm (v.generator + x.tokens)]
  rfl

/-- Fewer joint errors at no loss of true accepts buy a strictly positive token premium. -/
theorem decorrelated_gain (v : Verification) (s x : Review) (hs : 0 < (v.result s).value)
    (h : x.Decorrelates s) :
    s.tokens < v.limit s x ∧
    (x.tokens < v.limit s x → (v.result s).rate < (v.result x).rate) := by
  obtain ⟨_, good, bad⟩ := h
  have more : (v.result s).value < (v.result x).value := by
    have := Rat.mul_le_mul_of_nonneg_left good (Rat.le_of_lt v.value)
    have := Rat.mul_lt_mul_of_pos_left bad v.rework
    unfold Verification.result
    grind
  have premium := Rat.mul_lt_mul_of_pos_right more (v.result s).pos
  refine ⟨?_, (verifier_bound_iff v s x hs).mpr⟩
  have lt : v.generator + s.tokens <
      (v.result x).value * (v.generator + s.tokens) / (v.result s).value := by
    rw [Rat.lt_div_iff hs, Rat.mul_comm (v.generator + s.tokens)]
    exact premium
  unfold Verification.limit
  grind

/-! Input-equivalent cost. Only the reusable prefix is eligible for a discount. -/

structure Prompt where
  sharedTokens : Rat
  suffix : Rat
  output : Rat
  weight : Rat
  shared : 0 < sharedTokens
  dynamicCost : 0 ≤ suffix
  produced : 0 ≤ output
  weightPos : 0 < weight

def Prompt.bill (p : Prompt) (y scale : Rat) (hs : 0 < scale) : Outcome where
  value := y
  tokens := scale * p.sharedTokens + p.suffix + p.weight * p.output
  pos := by
    have := Rat.mul_pos hs p.shared
    have := Rat.mul_nonneg (Rat.le_of_lt p.weightPos) p.produced
    have := p.dynamicCost
    grind

theorem prefix_monotone (p : Prompt) (y a b : Rat) (hy : 0 < y) (ha : 0 < a) (hb : 0 < b) :
    (p.bill y b hb).rate < (p.bill y a ha).rate ↔ a < b := by
  rw [rate_lt_iff]
  unfold Prompt.bill
  rw [Rat.mul_lt_mul_left hy, ← Rat.mul_lt_mul_right (a := a) (b := b) p.shared]
  grind

theorem prefix_gain (p : Prompt) (y a : Rat) (hy : 0 < y) (ha : 0 < a) (hit : a < 1) :
    (p.bill y 1 (by decide)).rate < (p.bill y a ha).rate :=
  (prefix_monotone p y a 1 hy ha (by decide)).mpr hit

/-- Prefix component alone, over m warm opportunities, excluding any shared cold start. -/
theorem prefix_multiplier (p : Prompt) (a : Rat) (ha : 0 < a) (m : Nat) (hm : 0 < m) :
    ((m : Rat) * p.sharedTokens) / ((m : Rat) * (a * p.sharedTokens)) = 1 / a := by
  have pos := Rat.mul_pos (Rat.natCast_pos.mpr hm) (Rat.mul_pos ha p.shared)
  have one := Rat.div_mul_cancel (a := 1) (Rat.ne_of_gt ha)
  have eq : 1 / a * ((m : Rat) * (a * p.sharedTokens)) = (m : Rat) * p.sharedTokens := by
    calc
      _ = (1 / a * a) * ((m : Rat) * p.sharedTokens) := by grind
      _ = _ := by rw [one]; grind
  apply Rat.le_antisymm
  · rw [← Rat.not_lt, Rat.lt_div_iff pos, eq]
    exact Rat.lt_irrefl
  · rw [← Rat.not_lt, Rat.div_lt_iff pos, eq]
    exact Rat.lt_irrefl

/-! Coordination and parallel attempts. -/

def Outcome.extend (base : Outcome) (gain cost : Rat) (hc : 0 ≤ cost) : Outcome :=
  ⟨base.value + gain, base.tokens + cost, by have := base.pos; grind⟩

theorem kernel_gain (base : Outcome) (hy : 0 < base.value) (waste : Rat) (hw : 0 ≤ waste) :
    (base.extend 0 waste hw).rate < base.rate ↔ 0 < waste := by
  rw [rate_lt_iff]
  unfold Outcome.extend
  rw [Rat.add_zero, Rat.mul_lt_mul_left hy]
  grind

theorem fanout_loss_iff (base : Outcome) (gain cost : Rat) (hc : 0 ≤ cost) :
    (base.extend gain cost hc).rate < base.rate ↔ gain * base.tokens < base.value * cost := by
  rw [rate_lt_iff]
  unfold Outcome.extend
  grind

private theorem strict_union_bound (p : Rat) (hp : 0 < p) (hp1 : p ≤ 1) (n : Nat) :
    1 - (1 - p) ^ (n + 2) < ((n : Rat) + 2) * p := by
  have sq := Rat.mul_pos hp hp
  induction n with
  | zero =>
    rw [Rat.pow_succ, Rat.pow_one]
    grind
  | succ n ih =>
    rw [Nat.succ_add, Rat.pow_succ]
    have step := Rat.mul_le_mul_of_nonneg_right (Rat.le_of_lt ih) (show 0 ≤ 1 - p by grind)
    have := Rat.mul_nonneg (show 0 ≤ (n : Rat) by grind) (Rat.le_of_lt sq)
    grind

/-- Pay for all n+2 independent copies. At most one success is credited. -/
theorem independent_fanout_loss (p t : Rat) (hp : 0 < p) (hp1 : p ≤ 1) (ht : 0 < t) (n : Nat) :
    (1 - (1 - p) ^ (n + 2)) / (((n : Rat) + 2) * t) < p / t := by
  have count : 0 < (n : Rat) + 2 := by grind
  rw [Rat.div_lt_iff (Rat.mul_pos count ht), Rat.mul_comm ((n : Rat) + 2),
    ← Rat.mul_assoc, Rat.div_mul_cancel (Rat.ne_of_gt ht), Rat.mul_comm p]
  exact strict_union_bound p hp hp1 n

end Mesh.HeterogeneousTokenOpt
