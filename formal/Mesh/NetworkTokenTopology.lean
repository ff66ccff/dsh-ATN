import Init

namespace Mesh.NetworkTokenTopology

/- Equal verified output and a positive common cost. Counts may also be scaled
   integer prices. Division is in the rationals, including for expectations. -/
theorem output_iff {ya yb a b : Rat} (ha : 0 < a) (hb : 0 < b) :
    yb / b < ya / a ↔ yb * a < ya * b := by
  rw [Rat.lt_div_iff ha, Rat.div_def, Rat.mul_assoc, Rat.mul_comm b⁻¹, ← Rat.mul_assoc,
      ← Rat.div_def, Rat.div_lt_iff hb]

theorem rate_iff {y a b : Rat} (hy : 0 < y) (ha : 0 < a) (hb : 0 < b) :
    y / b < y / a ↔ a < b := by
  rw [output_iff ha hb, Rat.mul_lt_mul_left hy]

def rate (y base cost : Nat) : Rat := (y : Rat) / ((base + cost : Nat) : Rat)

variable {y base : Nat}

theorem better (hy : 0 < y) (hb : 0 < base) (a b : Nat) :
    rate y base b < rate y base a ↔ a < b := by
  unfold rate
  rw [rate_iff (Rat.natCast_pos.mpr hy) (Rat.natCast_pos.mpr (by omega))
    (Rat.natCast_pos.mpr (by omega)), Rat.natCast_lt_natCast]
  omega

theorem no_worse (hy : 0 < y) (hb : 0 < base) (a b : Nat) :
    rate y base b ≤ rate y base a ↔ a ≤ b := by
  rw [← Rat.not_lt, better hy hb]
  omega

/- Turn i sees the fixed prefix and i earlier blocks. Each isolated worker
   pays its own prefix and handoff once. The shared synthesis is paid once. -/
def solo (b s : Nat) : Nat → Nat
  | 0 => 0
  | k + 1 => solo b s k + (b + s * k)

def mesh (worker handoff root k : Nat) : Nat := root + k * (worker + handoff)

theorem twice_solo (b s k : Nat) :
    2 * solo b s k + s * k = k * (s * k + 2 * b) := by
  induction k with
  | zero => simp [solo]
  | succ k ih =>
    rw [solo]
    calc
      _ = (2 * solo b s k + s * k) + 2 * (b + s * k) + s := by grind
      _ = _ := by rw [ih]; grind

theorem solo_closed (b s k : Nat) :
    solo b s k = k * b + s * k * (k - 1) / 2 := by
  have h := twice_solo b s k
  cases k with
  | zero => simp [solo]
  | succ n =>
    rw [Nat.add_sub_cancel]
    have e : (n + 1) * (s * (n + 1) + 2 * b) =
        2 * ((n + 1) * b) + s * (n + 1) * n + s * (n + 1) := by grind
    omega

theorem mesh_lt_iff (b s worker handoff root k : Nat) :
    mesh worker handoff root k < solo b s k ↔
      2 * root + (2 * (worker + handoff) + s) * k < k * (s * k + 2 * b) := by
  rw [← twice_solo, show 2 * root + (2 * (worker + handoff) + s) * k =
    2 * mesh worker handoff root k + s * k by unfold mesh; grind]
  omega

theorem solo_lt_iff (b s worker handoff root k : Nat) :
    solo b s k < mesh worker handoff root k ↔
      k * (s * k + 2 * b) < 2 * root + (2 * (worker + handoff) + s) * k := by
  rw [← twice_solo, show 2 * root + (2 * (worker + handoff) + s) * k =
    2 * mesh worker handoff root k + s * k by unfold mesh; grind]
  omega

theorem solo_one (hy : 0 < y) (hb : 0 < base) (b s worker handoff root : Nat) :
    rate y base (mesh worker handoff root 1) < rate y base (solo b s 1) ↔
      b < root + (worker + handoff) := by
  simp [better hy hb, mesh, solo]

theorem solo_small (hy : 0 < y) (hb : 0 < base) (b s worker handoff root k : Nat)
    (hk : 0 < k) (below : s * (k - 1) + 2 * b < 2 * (worker + handoff)) :
    rate y base (mesh worker handoff root k) < rate y base (solo b s k) := by
  rw [better hy hb, solo_lt_iff]
  rw [Nat.mul_sub, Nat.mul_one] at below
  have le := Nat.le_mul_of_pos_right s hk
  have low : s * k + 2 * b < 2 * (worker + handoff) + s := by omega
  have cost := Nat.mul_lt_mul_of_pos_left low hk
  rw [Nat.mul_comm (2 * (worker + handoff) + s)]
  omega

/- u = twice the worker cost plus the replay step, v = twice the solo prefix.
   The two truncated differences together encode the unsigned distance. -/
def disc (s u v root : Nat) : Nat :=
  (u - v) * (u - v) + (v - u) * (v - u) + 8 * s * root

def crossover (b s worker handoff root : Nat) : Nat :=
  let u := 2 * (worker + handoff) + s
  let v := 2 * b
  (u + (disc s u v root).sqrt - v) / (2 * s) + 1

theorem square_gap {a b : Nat} (h : a ≤ b) :
    (b - a) * (b - a) + 2 * a * b = b * b + a * a := by
  obtain ⟨x, rfl⟩ := Nat.exists_eq_add_of_le h
  rw [Nat.add_sub_cancel_left]
  grind

theorem disc_identity (s u v root : Nat) :
    disc s u v root + 2 * u * v = u * u + v * v + 8 * s * root := by
  unfold disc
  rcases Nat.le_total u v with h | h
  · rw [Nat.sub_eq_zero_of_le h, Nat.zero_mul, Nat.zero_add]
    have := square_gap h
    omega
  · rw [Nat.sub_eq_zero_of_le h, Nat.zero_mul, Nat.add_zero, Nat.mul_right_comm 2 u v]
    have := square_gap h
    omega

theorem sqrt_lt_iff (n x : Nat) : n.sqrt < x ↔ n < x * x := by
  constructor
  · intro h
    exact Nat.lt_of_lt_of_le (Nat.lt_succ_sqrt n) (Nat.mul_self_le_mul_self h)
  · intro h
    exact Nat.mul_self_lt_mul_self_iff.mp (Nat.lt_of_le_of_lt (Nat.sqrt_le n) h)

theorem upper_root {s : Nat} (hs : 0 < s) (u v root k : Nat) :
    2 * root + u * k < k * (s * k + v) ↔
      u + (disc s u v root).sqrt < 2 * s * k + v := by
  let w := 2 * s * k + v
  by_cases hw : u ≤ w
  · have e : w * w + u * u + 4 * s * (2 * root + u * k) =
        disc s u v root + 2 * u * w + 4 * s * (k * (s * k + v)) := by
      unfold w
      calc
        _ = (u * u + v * v + 8 * s * root) + 2 * u * (2 * s * k) +
            4 * s * (k * (s * k + v)) := by grind
        _ = _ := by rw [← disc_identity]; grind
    have gap := square_gap hw
    have sq := sqrt_lt_iff (disc s u v root) (w - u)
    have pos : 0 < 4 * s := by omega
    rw [← Nat.mul_lt_mul_left pos]
    change _ ↔ _ < w
    omega
  · have low : s * k + v ≤ u := by unfold w at hw; rw [Nat.mul_assoc] at hw; omega
    have le := Nat.mul_le_mul_right k low
    rw [Nat.mul_comm k]
    change _ ↔ _ < w
    omega

theorem crossover_iff {s : Nat} (hs : 0 < s) (b worker handoff root k : Nat) :
    mesh worker handoff root k < solo b s k ↔ crossover b s worker handoff root ≤ k := by
  cases k with
  | zero => simp [solo, crossover]
  | succ k =>
    rw [mesh_lt_iff, upper_root hs]
    unfold crossover
    dsimp only
    have pos : 0 < 2 * s * (k + 1) := Nat.mul_pos (by omega) (by omega)
    rw [← Nat.lt_iff_add_one_le, Nat.div_lt_iff_lt_mul (by omega), Nat.mul_comm (k + 1)]
    omega

theorem mesh_rate_iff (hy : 0 < y) (hb : 0 < base) {s : Nat} (hs : 0 < s)
    (b worker handoff root k : Nat) :
    rate y base (solo b s k) < rate y base (mesh worker handoff root k) ↔
      crossover b s worker handoff root ≤ k := by
  rw [better hy hb, crossover_iff hs]

/- Price one uncached input token and one exact-prefix KV hit in common units.
   A newly appended block first becomes input on the following request. -/
structure Prices where
  miss : Nat
  hit : Nat

/- Partial cache hits can differ across layouts. Compare measured counters
   without assuming a warm prefix or inferring billing from input length. -/
structure Meter where
  fresh : Nat
  hits : Nat

def Meter.raw (m : Meter) := m.fresh + m.hits
def Meter.bill (m : Meter) (p : Prices) := p.miss * m.fresh + p.hit * m.hits

theorem bill_identity (p : Prices) (discount : p.hit ≤ p.miss) (m : Meter) :
    m.bill p + (p.miss - p.hit) * m.hits = p.miss * m.raw := by
  unfold Meter.bill Meter.raw
  rw [Nat.mul_add, Nat.sub_mul]
  have := Nat.mul_le_mul_right m.hits discount
  omega

theorem kv_break_even (hy : 0 < y) (hb : 0 < base) (p : Prices)
    (discount : p.hit ≤ p.miss) (a b : Meter) :
    rate y base (b.bill p) < rate y base (a.bill p) ↔
      p.miss * a.raw + (p.miss - p.hit) * b.hits <
      p.miss * b.raw + (p.miss - p.hit) * a.hits := by
  rw [better hy hb, ← bill_identity p discount a, ← bill_identity p discount b]
  omega

def cached (p : Prices) (b s : Nat) : Nat → Nat
  | 0 => 0
  | 1 => p.miss * b
  | k + 2 => cached p b s (k + 1) + (p.miss * s + p.hit * (b + s * k))

theorem cached_tail (p : Prices) (b s n : Nat) :
    cached p b s (n + 1) = p.miss * b + solo (p.miss * s + p.hit * b) (p.hit * s) n := by
  induction n with
  | zero => simp [cached, solo]
  | succ n ih =>
    rw [cached, ih, solo]
    grind

theorem full_price (b s k : Nat) : cached ⟨1, 1⟩ b s k = solo b s k := by
  induction k with
  | zero => rfl
  | succ k ih =>
    cases k with
    | zero => simp [solo, cached]
    | succ k => rw [cached, ih, solo.eq_2 b s (k + 1)]; simp; grind

theorem flat_replay (b n : Nat) : solo b 0 n = n * b := by simp [solo_closed]

theorem free_hits (miss b s n : Nat) :
    cached ⟨miss, 0⟩ b s (n + 1) = miss * b + n * (miss * s) := by
  simp [cached_tail, flat_replay]

theorem cached_crossover (p : Prices) (b s worker handoff root n : Nat)
    (step : 0 < p.hit * s) (initial : p.miss * b ≤ root + (worker + handoff)) :
    mesh worker handoff root (n + 1) < cached p b s (n + 1) ↔
      crossover (p.miss * s + p.hit * b) (p.hit * s) worker handoff
        (root + (worker + handoff) - p.miss * b) ≤ n := by
  rw [cached_tail, ← crossover_iff step]
  unfold mesh
  rw [Nat.succ_mul]
  omega

/-- Same workload, with each worker starting cold. Only the price of cache hits changes. -/
theorem cache_reversal :
    cached ⟨1, 0⟩ 10 8 5 < mesh 13 0 3 5 ∧ mesh 13 0 3 5 < cached ⟨1, 1⟩ 10 8 5 := by
  decide

/- Independent homogeneous work. Each list entry n represents a nonempty
   session of n+1 turns. The setup charge is per session. -/
def turns (chunks : List Nat) := (chunks.map (· + 1)).sum

def batch (p : Prices) (b s setup : Nat) (chunks : List Nat) :=
  (chunks.map fun n => setup + cached p b s (n + 1)).sum

theorem solo_append (b s a c : Nat) :
    solo b s (a + c) = solo b s a + solo b s c + s * a * c := by
  induction c with
  | zero => simp [solo]
  | succ c ih =>
    rw [← Nat.add_assoc, solo, ih, solo.eq_2 b s c]
    grind

/-- Exact price of retaining the cross-boundary history vs starting another context. -/
theorem split_iff (p : Prices) (b s setup a c : Nat) :
    batch p b s setup [a, c] < batch p b s setup [a + c + 1] ↔
      setup + p.miss * b < p.miss * s + p.hit * b + p.hit * s * (a * c + a + c) := by
  simp only [batch, List.map_cons, List.map_nil, List.sum_cons, List.sum_nil, Nat.add_zero,
    cached_tail]
  rw [solo.eq_2 _ _ (a + c), solo_append _ _ a c]
  rw [show p.hit * s * (a * c + a + c) =
      p.hit * s * a * c + p.hit * s * (a + c) by grind]
  omega

theorem singleton_optimal (p : Prices) (b s setup : Nat)
    (cheap : setup + p.miss * b ≤ p.miss * s + p.hit * b) (chunks : List Nat) :
    turns chunks * (setup + p.miss * b) ≤ batch p b s setup chunks := by
  induction chunks with
  | nil => simp [turns, batch]
  | cons n ns ih =>
    have h := Nat.mul_le_mul_left n cheap
    simp only [turns, batch, List.map_cons, List.sum_cons, cached_tail, solo_closed,
      Nat.add_mul, Nat.one_mul] at *
    omega

theorem single_session_free_hits (miss b s setup : Nat)
    (cheap : miss * s ≤ setup + miss * b) (chunks : List Nat) (hne : chunks ≠ []) :
    setup + cached ⟨miss, 0⟩ b s (turns chunks) ≤ batch ⟨miss, 0⟩ b s setup chunks := by
  induction chunks with
  | nil => contradiction
  | cons n ns ih =>
    cases ns with
    | nil => simp [turns, batch]
    | cons m ms =>
      specialize ih (by simp)
      have eq : turns (n :: m :: ms) = n + 1 + turns (m :: ms) := by simp [turns]
      have eq' : batch ⟨miss, 0⟩ b s setup (n :: m :: ms) =
          setup + cached ⟨miss, 0⟩ b s (n + 1) + batch ⟨miss, 0⟩ b s setup (m :: ms) := by
        simp [batch]
      obtain ⟨t, ht⟩ : ∃ t, turns (m :: ms) = t + 1 := by
        exact ⟨m + turns ms, by simp [turns]; omega⟩
      rw [ht, free_hits] at ih
      rw [eq, ht, ← Nat.add_assoc, free_hits, eq', free_hits, Nat.add_mul, Nat.succ_mul]
      omega

/- A price certificate also handles interior optima. The n-th marginal
   extension costs A + R*n. It suffices to check one minimum of cost - unit*turns. -/
theorem chunk_floor (p : Prices) (b s setup unit z : Nat)
    (atZ : (z + 1) * unit ≤ setup + cached p b s (z + 1))
    (left : ∀ i, i < z → p.miss * s + p.hit * b + p.hit * s * i ≤ unit)
    (right : unit ≤ p.miss * s + p.hit * b + p.hit * s * z) (n : Nat) :
    (n + 1) * unit ≤ setup + cached p b s (n + 1) := by
  rw [cached_tail] at atZ ⊢
  rcases Nat.le_total z n with h | h
  · obtain ⟨i, rfl⟩ := Nat.exists_eq_add_of_le h
    clear h
    induction i with
    | zero => exact atZ
    | succ i ih =>
      have le := Nat.mul_le_mul_left (p.hit * s) (Nat.le_add_right z i)
      rw [← Nat.add_assoc z i 1, solo.eq_2 _ _ (z + i), Nat.succ_mul (z + i + 1)]
      omega
  · obtain ⟨i, rfl⟩ := Nat.exists_eq_add_of_le h
    clear right
    clear h
    induction i with
    | zero => exact atZ
    | succ i ih =>
      apply ih
      · have le := left (n + i) (by omega)
        rw [← Nat.add_assoc n i 1, solo.eq_2 _ _ (n + i), Nat.succ_mul (n + i + 1)] at atZ
        omega
      · exact fun j hj => left j (by omega)

theorem batch_floor (p : Prices) (b s setup unit : Nat)
    (per : ∀ n, (n + 1) * unit ≤ setup + cached p b s (n + 1)) (chunks : List Nat) :
    turns chunks * unit ≤ batch p b s setup chunks := by
  induction chunks with
  | nil => simp [turns, batch]
  | cons n ns ih =>
    simp only [turns, batch, List.map_cons, List.sum_cons, Nat.add_mul] at *
    exact Nat.add_le_add (per n) ih

theorem mixed_optimum (chunks : List Nat) (four : turns chunks = 4) :
    batch ⟨1, 1⟩ 10 4 8 [1, 1] ≤ batch ⟨1, 1⟩ 10 4 8 chunks ∧
    batch ⟨1, 1⟩ 10 4 8 [1, 1] < batch ⟨1, 1⟩ 10 4 8 [3] ∧
    batch ⟨1, 1⟩ 10 4 8 [1, 1] < batch ⟨1, 1⟩ 10 4 8 [0, 0, 0, 0] := by
  have per := chunk_floor ⟨1, 1⟩ 10 4 8 16 1 (by decide)
    (by intro i h; simp; omega) (by decide)
  have h := batch_floor _ _ _ _ _ per chunks
  rw [four] at h
  exact ⟨h, by decide, by decide⟩

/- Minimize over all nonempty first chunks. This is a reference recurrence.
   A controller can memoize the optimal suffix for each remaining turn count. -/
def argmin (f : Nat → Nat) : Nat → Nat
  | 0 => 0
  | n + 1 =>
    let i := argmin f n
    if f (n + 1) < f i then n + 1 else i

theorem argmin_spec (f : Nat → Nat) (n : Nat) :
    argmin f n ≤ n ∧ ∀ i ≤ n, f (argmin f n) ≤ f i := by
  induction n with
  | zero => simp [argmin]
  | succ n ih =>
    rw [argmin]
    split
    · refine ⟨Nat.le_refl _, fun i hi => ?_⟩
      by_cases h : i ≤ n
      · have := ih.2 i h
        omega
      · rw [show i = n + 1 by omega]
        exact Nat.le_refl _
    · refine ⟨by omega, fun i hi => ?_⟩
      by_cases h : i ≤ n
      · exact ih.2 i h
      · rw [show i = n + 1 by omega]
        omega

def bestChunks (p : Prices) (b s setup : Nat) : Nat → List Nat
  | 0 => []
  | n + 1 =>
    let candidate := fun i => i :: bestChunks p b s setup (n - i)
    candidate (argmin (fun i => batch p b s setup (candidate i)) n)
termination_by k => k
decreasing_by omega

theorem best_chunks_spec (p : Prices) (b s setup k : Nat) :
    turns (bestChunks p b s setup k) = k ∧
    ∀ xs, turns xs = k → batch p b s setup (bestChunks p b s setup k) ≤ batch p b s setup xs := by
  induction k using Nat.strongRecOn with
  | ind k ih =>
    cases k with
    | zero =>
      rw [bestChunks]
      exact ⟨rfl, fun _ _ => Nat.zero_le _⟩
    | succ n =>
      let candidate := fun i => i :: bestChunks p b s setup (n - i)
      let value := fun i => batch p b s setup (candidate i)
      let i := argmin value n
      obtain ⟨bound, minimal⟩ := argmin_spec value n
      have fit := (ih (n - i) (by omega)).1
      rw [bestChunks]
      change turns (candidate i) = n + 1 ∧ ∀ xs, turns xs = n + 1 → value i ≤ batch p b s setup xs
      constructor
      · change i + 1 + turns (bestChunks p b s setup (n - i)) = n + 1
        change i ≤ n at bound
        omega
      · intro xs size
        cases xs with
        | nil => simp [turns] at size
        | cons j tail =>
          change j + 1 + turns tail = n + 1 at size
          apply Nat.le_trans (minimal j (by omega))
          exact Nat.add_le_add_left ((ih (n - j) (by omega)).2 tail (by omega)) _

/- Publication and retrieval. M and P can include the price of their later replays. -/
def broadcast (n m : Nat) := n * m
def pointer (n r m ptr : Nat) := r * m + n * ptr

theorem pointer_saving (n r m ptr : Nat) :
    broadcast n m - pointer n r m ptr = (n - r) * m - n * ptr := by
  unfold broadcast pointer
  rw [Nat.sub_mul]
  omega

theorem pointer_iff (hy : 0 < y) (hb : 0 < base) (n r m ptr : Nat) :
    rate y base (broadcast n m) < rate y base (pointer n r m ptr) ↔
      n * ptr < (n - r) * m := by
  rw [better hy hb, Nat.sub_mul]
  unfold pointer broadcast
  omega

theorem saved_positive_iff (n r m ptr : Nat) :
    0 < (n - r) * m - n * ptr ↔ r * m + n * ptr < n * m := by
  rw [Nat.sub_mul]
  omega

/-- If the host already knows the authorized readers, even pointer fanout can be waste. -/
theorem direct_beats_pointer (hy : 0 < y) (hb : 0 < base) (n r m ptr : Nat)
    (hn : 0 < n) (hp : 0 < ptr) :
    rate y base (pointer n r m ptr) < rate y base (r * m) :=
  (better hy hb ..).mpr (Nat.lt_add_of_pos_right (Nat.mul_pos hn hp))

def idle (w i poll : Nat) := w * i * poll

theorem sleep_saving (hy : 0 < y) (hb : 0 < base) (w i poll : Nat)
    (hw : 0 < w) (hi : 0 < i) (hp : 0 < poll) :
    idle w i 0 = 0 ∧ idle w i poll - idle w i 0 = w * i * poll ∧
    rate y base (idle w i poll) < rate y base (idle w i 0) := by
  simp only [idle, Nat.mul_zero, Nat.sub_zero, better hy hb, true_and]
  exact Nat.mul_pos (Nat.mul_pos hw hi) hp

/- One linearization epoch. A path has at most one authorized writer. -/
def authorized (owner : Nat → Option Nat) (path writer : Nat) := owner path = some writer

theorem exclusive (owner : Nat → Option Nat) (path a b : Nat)
    (ha : authorized owner path a) (hb : authorized owner path b) : a = b :=
  Option.some.inj (ha.symm.trans hb)

def expected (productive q rework : Rat) := productive + q * rework

theorem lease_better {output productive q rework : Rat}
    (hy : 0 < output) (hb : 0 < productive) (hq : 0 < q ∧ q ≤ 1) (hc : 0 < rework) :
    output / expected productive q rework < output / expected productive 0 rework := by
  have h : productive < productive + q * rework := by
    have h' := (Rat.add_lt_add_left (c := productive)).mpr (Rat.mul_pos hq.1 hc)
    rwa [Rat.add_zero] at h'
  have pos : 0 < productive + q * rework := by
    rw [← Rat.not_le]
    exact fun hle => (Rat.not_lt.mpr (Rat.le_trans hle (Rat.le_of_lt hb))) h
  unfold expected
  rw [Rat.zero_mul, Rat.add_zero]
  exact (rate_iff hy hb pos).mpr h

/-- The other expectation convention. A Bernoulli conflict incurs one rework charge. -/
theorem lease_expected_rate {output productive q rework : Rat}
    (hy : 0 < output) (hb : 0 < productive) (hq : 0 < q ∧ q ≤ 1) (hc : 0 < rework) :
    (1 - q) * (output / productive) + q * (output / (productive + rework)) <
      output / productive := by
  have h : productive < productive + rework := by
    have h' := (Rat.add_lt_add_left (c := productive)).mpr hc
    rwa [Rat.add_zero] at h'
  have pos : 0 < productive + rework := by
    rw [← Rat.not_le]
    exact fun hle => (Rat.not_lt.mpr (Rat.le_trans hle (Rat.le_of_lt hb))) h
  have less := Rat.mul_lt_mul_of_pos_left ((rate_iff hy hb pos).mpr h) hq.1
  have changeRate := (Rat.add_lt_add_left (c := (1 - q) * (output / productive))).mpr less
  rw [← Rat.add_mul, Rat.sub_add_cancel, Rat.one_mul] at changeRate
  exact changeRate

def surface (l size : Nat) := l * size

theorem smaller_surface (hy : 0 < y) (hb : 0 < base) (l small large : Nat)
    (hl : 0 < l) (cut : small < large) :
    rate y base (surface l large) < rate y base (surface l small) :=
  (better hy hb ..).mpr (Nat.mul_lt_mul_of_pos_left cut hl)

/-- One cold schema and n later hits. The initial read alone can make the cut strict. -/
theorem cached_surface (hy : 0 < y) (hb : 0 < base) (p : Prices) (n small large : Nat)
    (paid : 0 < p.miss) (cut : small < large) :
    rate y base (Meter.bill ⟨large, n * large⟩ p) <
      rate y base (Meter.bill ⟨small, n * small⟩ p) := by
  rw [better hy hb]
  exact Nat.add_lt_add_of_lt_of_le (Nat.mul_lt_mul_of_pos_left cut paid)
    (Nat.mul_le_mul_left _ (Nat.mul_le_mul_left _ (Nat.le_of_lt cut)))

theorem byte_delta (l : Nat) : surface l 7956 = surface l 2163 + l * 5793 := by
  unfold surface
  rw [← Nat.mul_add]

/- One immutable result, one required set of readers. A copy is first read
   cold, then retained for 'later' prefix hits. Separate postings may differ. -/
structure Post where
  src : Nat
  readers : List Nat
  size : Nat
  later : Nat

def Post.price (m : Post) (p : Prices) := m.size * (p.miss + m.later * p.hit)

/-- Addresses are root-to-node paths. Remove the common prefix to find the LCA. -/
def treeDistance : List Nat → List Nat → Nat
  | [], ys => ys.length
  | xs, [] => xs.length
  | x :: xs, y' :: ys =>
    if x = y' then treeDistance xs ys else xs.length + ys.length + 2

/- Static edges are free. A charged relay is an actual model ingestion.
   Sparse routes list intermediate readers and optional unsolicited copies.
   A clique here floods each result. Selective direct sends use the DAG case. -/
inductive Network where
  | dag
  | hub (center : Nat)
  | tree (address : Nat → List Nat)
  | sparse (via : Nat → Nat → List Nat) (push : Nat → List Nat)
  | clique (members : List Nat)
  | board (audience : List Nat)

def audience (net : Network) (m : Post) : List Nat :=
  match net with
  | .clique members => members.erase m.src
  | .board viewers => viewers
  | .sparse _ push => m.readers ++ push m.src
  | _ => m.readers

def relays (net : Network) (m : Post) : Nat :=
  match net with
  | .hub center => (m.readers.map fun dst =>
      if m.src = center ∨ dst = center then 0 else 1).sum
  | .tree address => (m.readers.map fun dst =>
      treeDistance (address m.src) (address dst) - 1).sum
  | .sparse via _ => (m.readers.map fun dst => (via m.src dst).length).sum
  | _ => 0

def copies (net : Network) (m : Post) := (audience net m).length + relays net m

def traffic (p : Prices) (net : Network) (posts : List Post) :=
  (posts.map fun m => copies net m * m.price p).sum

def WellFormed (posts : List Post) := ∀ m ∈ posts, m.readers.Nodup

def Covers (net : Network) (posts : List Post) := ∀ m ∈ posts, m.readers ⊆ audience net m

theorem copy_lower_bound (net : Network) (m : Post)
    (unique : m.readers.Nodup) (served : m.readers ⊆ audience net m) :
    copies .dag m = m.readers.length ∧ m.readers.length ≤ copies net m :=
  ⟨rfl, Nat.le_trans (unique.length_le_of_subset served) (Nat.le_add_right ..)⟩

def Waste (p : Prices) (net : Network) (posts : List Post) :=
  ∃ m ∈ posts, 0 < m.price p ∧ m.readers.length < copies net m

/-- Tight for every posting, including free copies. Positive waste cannot be
    hidden by savings on another posting under the common delivery contract. -/
theorem traffic_min (p : Prices) (net : Network) (posts : List Post)
    (ok : WellFormed posts) (sent : Covers net posts) :
    traffic p .dag posts ≤ traffic p net posts ∧
    (traffic p .dag posts < traffic p net posts ↔ Waste p net posts) := by
  induction posts with
  | nil => simp [traffic, Waste]
  | cons m ms ih =>
    obtain ⟨eq, le⟩ := copy_lower_bound net m (ok m (by simp)) (sent m (by simp))
    obtain ⟨tail, strict⟩ := ih (fun r hr => ok r (by simp [hr])) (fun r hr => sent r (by simp [hr]))
    have head := Nat.mul_le_mul_right (m.price p) le
    have pos : m.readers.length * m.price p < copies net m * m.price p ↔
        0 < m.price p ∧ m.readers.length < copies net m := by
      cases Nat.eq_zero_or_pos (m.price p) with
      | inl h => simp [h]
      | inr h => simp [Nat.mul_lt_mul_right h, h]
    have w : Waste p net (m :: ms) ↔
        (0 < m.price p ∧ m.readers.length < copies net m) ∨ Waste p net ms := by
      simp [Waste]
    rw [w, ← pos, ← strict]
    simp only [traffic, List.map_cons, List.sum_cons, eq] at *
    omega

structure Job where
  prices : Prices
  prefixSize : Nat
  step : Nat
  tasks : Nat
  worker : Nat
  handoff : Nat
  root : Nat
  posts : List Post

inductive Plan where
  | serial
  | team (net : Network) (other : Nat)

def Feasible (j : Job) : Plan → Prop
  | .serial => True
  | .team net _ => Covers net j.posts

def cost (j : Job) : Plan → Nat
  | .serial => cached j.prices j.prefixSize j.step j.tasks
  | .team net other => mesh j.worker j.handoff j.root j.tasks + traffic j.prices net j.posts + other

def direct : Plan := .team .dag 0

/-- Prefer serial on a tie. This is an input-price objective, with no latency term. -/
def choose (j : Job) := if cost j .serial ≤ cost j direct then Plan.serial else direct

theorem team_loss_iff (hy : 0 < y) (hb : 0 < base) (j : Job) (net : Network) (other : Nat)
    (ok : WellFormed j.posts) (sent : Covers net j.posts) :
    rate y base (cost j (.team net other)) < rate y base (cost j direct) ↔
      0 < other ∨ Waste j.prices net j.posts := by
  obtain ⟨le, strict⟩ := traffic_min _ _ _ ok sent
  rw [better hy hb, ← strict]
  simp only [direct, cost]
  omega

theorem choose_cost (j : Job) :
    Feasible j (choose j) ∧ cost j (choose j) = min (cost j .serial) (cost j direct) := by
  unfold choose
  split
  · exact ⟨trivial, by omega⟩
  · exact ⟨fun _ _ _ h => h, by omega⟩

/-- Global optimum over serial and all six distributed families. Direct
    authorized delivery and serial execution must both be available. -/
theorem optimal (hy : 0 < y) (hb : 0 < base) (j : Job) (ok : WellFormed j.posts)
    (plan : Plan) (valid : Feasible j plan) :
    rate y base (cost j plan) ≤ rate y base (cost j (choose j)) := by
  rw [no_worse hy hb, (choose_cost j).2]
  cases plan with
  | serial => exact Nat.min_le_left ..
  | team net other =>
    have le := (traffic_min j.prices net j.posts ok valid).1
    apply Nat.le_trans (Nat.min_le_right ..)
    simp only [direct, cost]
    omega

theorem maximizer_iff (hy : 0 < y) (hb : 0 < base) (j : Job) (ok : WellFormed j.posts)
    (plan : Plan) (valid : Feasible j plan) :
    (∀ alt, Feasible j alt → rate y base (cost j alt) ≤ rate y base (cost j plan)) ↔
      cost j plan = min (cost j .serial) (cost j direct) := by
  rw [← (choose_cost j).2]
  constructor
  · intro h
    exact Nat.le_antisymm ((no_worse hy hb ..).mp (h _ (choose_cost j).1))
      ((no_worse hy hb ..).mp (optimal hy hb j ok plan valid))
  · intro eq alt feasible
    rw [eq]
    exact optimal hy hb j ok alt feasible

/- Strict loss witnesses. A hub or hierarchical parent used only for host
   transport is free in this accounting. Here each intermediate model reads. -/
theorem hub_transit (p : Prices) (src dst center size later : Nat)
    (a : src ≠ center) (b : dst ≠ center) :
    let m : Post := ⟨src, [dst], size, later⟩
    traffic p (.hub center) [m] = 2 * traffic p .dag [m] := by
  simp [traffic, copies, audience, relays, a, b]

theorem tree_path (p : Prices) (src dst size later : Nat) (addr : Nat → List Nat)
    (apart : 0 < treeDistance (addr src) (addr dst)) :
    let m : Post := ⟨src, [dst], size, later⟩
    traffic p (.tree addr) [m] =
      treeDistance (addr src) (addr dst) * traffic p .dag [m] := by
  simp [traffic, copies, audience, relays]
  rw [show 1 + (treeDistance (addr src) (addr dst) - 1) =
    treeDistance (addr src) (addr dst) by omega]

theorem swarm_loss (hy : 0 < y) (hb : 0 < base) (p : Prices) (m : Post) (viewers : List Nat)
    (paid : 0 < m.price p) :
    rate y base (traffic p (.board viewers) [m]) < rate y base (traffic p .dag [m]) ↔
      m.readers.length < viewers.length := by
  simp [better hy hb, traffic, copies, audience, relays, Nat.mul_lt_mul_right paid]

theorem clique_loss (hy : 0 < y) (hb : 0 < base) (p : Prices) (m : Post) (members : List Nat)
    (member : m.src ∈ members) (paid : 0 < m.price p) :
    rate y base (traffic p (.clique members) [m]) < rate y base (traffic p .dag [m]) ↔
      m.readers.length < members.length - 1 := by
  simp [better hy hb, traffic, copies, audience, relays, List.length_erase_of_mem member,
    Nat.mul_lt_mul_right paid]

theorem naive_team_loss (hy : 0 < y) (hb : 0 < base) (j : Job) (ok : WellFormed j.posts)
    (net : Network) (sent : Covers net j.posts) (w i poll : Nat)
    (hw : 0 < w) (hi : 0 < i) (hp : 0 < poll) :
    rate y base (cost j (.team net (idle w i poll))) < rate y base (cost j direct) :=
  (team_loss_iff hy hb j net _ ok sent).mpr (Or.inl (Nat.mul_pos (Nat.mul_pos hw hi) hp))

/- Per-recipient ingestions, counted once per directed copy in a round. -/
def coordination (degrees : List Nat) (unit : Nat) := degrees.sum * unit
def uniform (n d unit : Nat) := n * d * unit
def cliqueCost (n unit : Nat) := uniform n (n - 1) unit

theorem coordination_cap (degrees : List Nat) (cap unit : Nat)
    (bound : ∀ d ∈ degrees, d ≤ cap) :
    coordination degrees unit ≤ uniform degrees.length cap unit := by
  apply Nat.mul_le_mul_right
  induction degrees with
  | nil => simp
  | cons d ds ih =>
    have h := bound d (by simp)
    specialize ih (fun x hx => bound x (by simp [hx]))
    rw [List.sum_cons, List.length_cons, Nat.succ_mul]
    omega

theorem cap_attained (n cap unit : Nat) :
    coordination (List.replicate n cap) unit = uniform n cap unit := by
  simp [coordination, uniform, List.sum_replicate_nat]

theorem clique_quadratic (n unit : Nat) (hn : 2 ≤ n) :
    n * n * unit ≤ 2 * cliqueCost n unit ∧ cliqueCost n unit ≤ n * n * unit := by
  have lo := Nat.mul_le_mul_right unit (Nat.mul_le_mul_left n (show n ≤ 2 * (n - 1) by omega))
  have hi := Nat.mul_le_mul_right unit (Nat.mul_le_mul_left n (Nat.sub_le n 1))
  unfold cliqueCost uniform
  rw [← Nat.mul_assoc n 2, Nat.mul_comm n 2, Nat.mul_assoc 2 n, Nat.mul_assoc 2] at lo
  exact ⟨lo, hi⟩

theorem uniform_iff (hy : 0 < y) (hb : 0 < base) (n a b unit : Nat)
    (hn : 0 < n) (hu : 0 < unit) :
    rate y base (uniform n b unit) < rate y base (uniform n a unit) ↔ a < b := by
  unfold uniform
  rw [better hy hb, Nat.mul_lt_mul_right hu, Nat.mul_lt_mul_left hn]

theorem bounded_beats_clique (hy : 0 < y) (hb : 0 < base) (degrees : List Nat)
    (cap unit : Nat) (bound : ∀ d ∈ degrees, d ≤ cap)
    (large : cap + 1 < degrees.length) (hu : 0 < unit) :
    rate y base (cliqueCost degrees.length unit) < rate y base (coordination degrees unit) := by
  rw [better hy hb]
  apply Nat.lt_of_le_of_lt (coordination_cap degrees cap unit bound)
  exact Nat.mul_lt_mul_of_pos_right (Nat.mul_lt_mul_of_pos_left (by omega) (by omega)) hu

def ceilLogTwo (n : Nat) := if n ≤ 1 then 0 else (n - 1).log2 + 1

theorem ceilLogTwo_iff (n h : Nat) : ceilLogTwo n ≤ h ↔ n ≤ 2 ^ h := by
  unfold ceilLogTwo
  split
  · have := Nat.one_le_pow h 2 (by decide)
    omega
  · have eq := Nat.log2_lt (n := n - 1) (k := h) (by omega)
    omega

/-- Instantiating every legacy slot is strictly worse exactly above demand.
    This does not charge for a cap or a directory of available peers. -/
theorem legacy_loss (hy : 0 < y) (hb : 0 < base) (n demand unit : Nat)
    (hn : 0 < n) (hu : 0 < unit) :
    rate y base (uniform n (ceilLogTwo n + 1) unit) < rate y base (uniform n demand unit) ↔
      demand < ceilLogTwo n + 1 :=
  uniform_iff hy hb _ _ _ _ hn hu

/- An explicit sparse address scheme. A node can query one of d slots.
   The graph describes potential routes, not mandatory injections. -/
abbrev Contacts := Nat → List Nat

inductive Walk (adj : Contacts) (start : Nat) : Nat → Nat → Prop where
  | here : Walk adj start start 0
  | step {x z h : Nat} : Walk adj start x h → z ∈ adj x → Walk adj start z (h + 1)

theorem refute_degree_only :
    ∃ adj : Contacts, (∀ x, (adj x).length ≤ 2) ∧ ∀ h, ¬ Walk adj 0 3 h := by
  refine ⟨fun _ => [0, 1], fun _ => by simp, ?_⟩
  intro h walk
  cases walk with
  | step _ edge => simp at edge

def slots (n d : Nat) : Contacts :=
  fun x => (List.range d).map fun digit => (x * d + digit) % n

theorem slots_bound (n d x : Nat) (hn : 0 < n) :
    (slots n d x).length = d ∧ ∀ z ∈ slots n d x, z < n := by
  constructor
  · simp [slots]
  · intro z hz
    obtain ⟨digit, _, rfl⟩ := List.mem_map.mp hz
    exact Nat.mod_lt _ hn

theorem digit_walk (n d a : Nat) (ha : a < n) (hd : 0 < d) (h t : Nat) (ht : t < d ^ h) :
    Walk (slots n d) a ((a * d ^ h + t) % n) h := by
  induction h generalizing t with
  | zero =>
    rw [Nat.pow_zero] at ht
    rw [Nat.pow_zero, Nat.mul_one, show t = 0 by omega, Nat.add_zero, Nat.mod_eq_of_lt ha]
    exact .here
  | succ h ih =>
    rw [Nat.pow_succ] at ht
    have prev := ih (t / d) ((Nat.div_lt_iff_lt_mul hd).mpr ht)
    apply Walk.step prev
    refine List.mem_map.mpr ⟨t % d, List.mem_range.mpr (Nat.mod_lt t hd), ?_⟩
    rw [← Nat.mod_add_mod, Nat.mod_mul_mod, Nat.mod_add_mod, Nat.add_mul, Nat.add_assoc,
      Nat.div_add_mod', Nat.pow_succ, Nat.mul_assoc]

/-- Any d^h ≥ n suffices, including the smallest such h. -/
theorem diameter_bound (n d h : Nat) (hd : 0 < d) (capacity : n ≤ d ^ h)
    (a b : Nat) (ha : a < n) (hb : b < n) : Walk (slots n d) a b h := by
  have hn : 0 < n := by omega
  let x := a * d ^ h
  let offset := n - x % n + b
  have walk := digit_walk n d a ha hd h (offset % n)
    (Nat.lt_of_lt_of_le (Nat.mod_lt _ hn) capacity)
  have cancel : x % n + offset = n + b := by
    have := Nat.mod_lt x hn
    unfold offset
    omega
  change Walk _ _ ((x + offset % n) % n) _ at walk
  rw [Nat.add_mod_mod, ← Nat.mod_add_mod, cancel, Nat.add_mod_left, Nat.mod_eq_of_lt hb] at walk
  exact walk

theorem logarithmic_diameter (n d : Nat) (hd : 2 ≤ d) (a b : Nat)
    (ha : a < n) (hb : b < n) :
    Walk (slots n d) a b (n.log2 / d.log2 + 1) := by
  have hd' : 0 < d.log2 := (Nat.le_log2 (by omega : d ≠ 0)).mpr hd
  apply diameter_bound _ _ _ (by omega) _ _ _ ha hb
  have h : n < 2 ^ (d.log2 * (n.log2 / d.log2 + 1)) :=
    (Nat.log2_lt (by omega : n ≠ 0)).mp (Nat.lt_mul_div_succ n.log2 hd')
  rw [Nat.pow_mul] at h
  exact Nat.le_trans (Nat.le_of_lt h) (Nat.pow_le_pow_left (Nat.log2_self_le (by omega)) _)

end Mesh.NetworkTokenTopology
