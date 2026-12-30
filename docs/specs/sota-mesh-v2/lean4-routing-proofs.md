Status: draft (2026-12-30)

# Exact output per token for heterogeneous routing

For a fixed workload, choose a feasible policy that maximizes **total expected useful output divided by total expected effective tokens**. The optimal fleet rate $q^*$ is the unique price at which the best achievable surplus $Y-qT$ is zero. When tasks can be routed independently, maximize that surplus on each task. Selecting the best individual rate can lose to **both** homogeneous fleets.

The Lean module `Mesh.HeterogeneousTokenOpt` imports only `Init`. It uses exact `Rat` arithmetic. Names below are relative to that namespace. The model needs no particular agent protocol, topology or vendor behavior.

## A two-task counterexample

Each cell gives the pair $(Y,T)$. L can represent DeepSeek Flash and H a stronger reasoning model.

| Task | L | H | Highest individual rate | Optimal fleet choice |
| --- | --- | --- | --- | --- |
| A | $(1/3,1)$ | $(1,4)$ | L | H |
| B | $(0,1)$ | $(1/3,4)$ | H | L |

`refute_ratio_partition` proves that a feasible local rate maximizer with strict wins on opposite tasks can earn $2/15$ while all-L and all-H each earn $1/6$ and the optimum is $1/5$. The four possible totals explain the reversal.

| Route on A, B | Total output | Total tokens | Fleet rate |
| --- | ---: | ---: | ---: |
| L, L | $1/3$ | 2 | $1/6$ |
| L, H | $2/3$ | 5 | $2/15$ |
| H, L | $1$ | 5 | $1/5$ |
| H, H | $4/3$ | 8 | $1/6$ |

At $q^*=1/5$, spending three more tokens on A buys $2/3$ of output, above the $3/5$ opportunity cost. On B it buys only $1/3$. The same price applies to every task. This example also shows why useful output and feasibility must capture compulsory quality requirements. If zero credit on B is unacceptable, remove that action from the feasible set.

## Objective and exact global certificate

An `Outcome` has expected net value $Y$ and strictly positive effective cost $T$. Value may be negative after charging for errors. Define $R(a)=Y_a/T_a$ and $M_q(a)=Y_a-qT_a$. Use a common quality unit and a common token unit across all models. The criterion is a ratio of expectations. Averaging realized ratios represents a different objective.

| Theorem | Assumptions and exact conclusion | Harness use |
| --- | --- | --- |
| `rate_lt_iff` | $R(a)<R(b)\iff Y_aT_b<Y_bT_a$. | Compare alternatives without rounding. |
| `rate_le_iff` | $R(a)\le R(b)\iff Y_aT_b\le Y_bT_a$. | Retain ties. |
| `network_optimal_iff` | For any predicate $F$ on complete outcomes, $F(a)\land R(a)=q\land\forall b\in F,\ R(b)\le q$ iff $F(a)\land M_q(a)=0\land\forall b\in F,\ M_q(b)\le0$. | Certify a complete network, including coupled budget or scheduling constraints. |
| `maximize_spec` | For any rational score $s$ and nonempty finite list $S$, `maximize` returns $a\in S$ with $s(b)\le s(a)$ for all $b\in S$. | Give the first feasible policy as seed and the remaining policies as a list. Score with `Outcome.rate` to find an exact maximum. |

For the general certificate, $M_q(b)=T_b(R(b)-q)$ and $T_b>0$. A feasible zero with every alternative at or below zero proves attainment and optimality. This works even for an infinite feasible set **if** a maximizer exists. The executable search establishes attainment for finite nonempty menus. Neither result supplies measurements or proves that a proposed menu covers every real network.

## Independent tasks and tier allocation

A `Task` gives the two baselines and an arbitrary finite list of other alternatives. An entry can be a verifier pairing, an entire cascade or a parallel team. A `Fleet` contains at least one task. `Fleet.all` adds outputs and costs over the full Cartesian product of menus. Repeated occurrences can choose independently. `Fleet.run` evaluates a task rule $f$, and `Allowed` requires each choice to belong to its menu.

Write $S_x$ for the menu of task $x$, $A$ for the list of achievable totals, $R_f$ for the rate of `run f`, and $q^*$ for `Fleet.optimum.rate`. Write $B_q(f)$ for $\forall x,\forall a\in S_x,\ M_q(a)\le M_q(f(x))$. The rule $f_q$ implemented by `priced q` maximizes $M_q$ locally.

| Theorem | Assumptions and exact conclusion | Harness use |
| --- | --- | --- |
| `fleet_optimum` | The computed total $o^*$ belongs to $A$ and $\forall a\in A,\ R(a)\le R(o^*)=q^*$. | Exhaustive reference for small evaluation sets. Search grows as the product of menu sizes. |
| `routing_optimal_iff` | For allowed $f$, $(\forall a\in A,\ R(a)\le R_f)\iff B_{R_f}(f)$. | Verify a proposed route at its **own** measured fleet rate without enumerating all assignments. |
| `policy_loss_iff` | For allowed $f$, $R_f<q^*\iff\exists x,a\in S_x,\ M_{R_f}(f(x))<M_{R_f}(a)$. | One strict improvement in surplus certifies that a static tier, blind cascade or other rule is suboptimal. |
| `optimal_price_iff` | $M_q(\mathrm{run}(f_q))=0\iff q=q^*$. | Check whether a candidate token price is exact. |
| `optimal_policy` | $\mathrm{run}(f_{q^*})\in A$ and $R_{f_{q^*}}=q^*$. | Any ties resolved by `priced` still give an optimal assignment. |
| `mixture_bound` | For a finite list $a_i\in A$, weights $w_i\ge0$ and $\sum w_iT_i>0$, $\sum w_iY_i/\sum w_iT_i\le q^*$. | Randomizing whole assignments cannot improve this objective. Weights need no normalization. |
| `avoidable_waste` | For allowed $f$ with positive total output, a feasible replacement at one task with $Y_a\ge Y_{f(x)}$ and $T_a<T_{f(x)}$ implies $R_f<q^*$. | A safe cost reduction establishes a fleet gap even on a task whose own output is zero. |
| `tier_switch_iff` | If $T_H>T_L$, put $d=(Y_H-Y_L)/(T_H-T_L)$. Then $M_q(L)<M_q(H)\iff q<d$ and $M_q(H)<M_q(L)\iff d<q$. | Buy the stronger tier when its incremental output justifies the extra tokens. At equality either tier is equivalent in surplus. |
| `heterogeneous_strict` | If L strictly wins on margin at $q^*$ on one task and H strictly wins on another, $R_L<q^*$ and $R_H<q^*$. | Both pure baselines lose even with unequal costs. Extra tiers may win too. |
| `ratio_partition_optimal` | If every option on task $x$ has the same cost $T_x>0$, allowed pointwise rate maximizers satisfy $\forall a\in A,\ R(a)\le R_f$. | Fixed task budgets recover the simpler rate rule. Budgets may differ between tasks. |
| `mixed_strict` | Under the preceding hypotheses, strict rate wins for L and H on different tasks imply $R_L<R_f$ and $R_H<R_f$. | Require genuine strict wins before claiming a strict benefit. |

The proof uses additivity of $M_q$. A better component can replace one occurrence while holding every other choice fixed. Conversely, summing component bounds gives a bound for every assignment. Shared cache state, correlated rewards across tasks or a binding fleet budget can invalidate that replacement step. In such cases represent complete feasible plans and use `network_optimal_iff`. The finite product solver does not enforce those couplings.

## Speculation and escalation

Let L have $(u,\ell)$ and H have $(b,h)$, with $\ell,h>0$. Pay verifier cost $v\ge0$ on every attempt and write $c=\ell+v$. The probability $p\in[0,1]$ is the probability of **acceptance**. Accepted output has conditional value $a$, which can reflect false accepts. A rejection triggers exactly one H call with the same expected value and cost as direct H. Thus `Cascade.result` is

$$
Y_C=pa+(1-p)b,\qquad T_C=c+(1-p)h.
$$

- `cascade_beats_both_iff` proves $R_C>R_L$ and $R_C>R_H$ **iff both** inequalities below hold. The coefficient of $p$ in the first inequality may have any sign. Keeping the product avoids an invalid division.

$$
p((a-b)\ell+uh)>u(c+h)-b\ell,\qquad pah>bc.
$$

- `cascade_requires_uplift` proves that a double win requires $pa>u+R_Cv$. The accepted branch must cover the direct cheap value and the verifier's token opportunity cost.
- `no_free_cascade` proves that $u\ge0$ and $pa\le u$ imply $R_C\le R_L$ or $R_C\le R_H$. If verification merely filters unmodified cheap answers with nonnegative credit, paying for a fallback cannot beat both direct routes. Avoided penalties or improved accepted quality can change this conclusion.
- `escalation_threshold` assumes $a>0$ and proves all three comparisons $R_C\mathrel{\diamond}R_H\iff p\mathrel{\diamond}p^*$ for $\diamond\in\{<,=,>\}$, where $p^*=bc/(ah)$. A threshold above one is unreachable. With $a\le0$, use the original product comparison.
- `strong_optimal_iff` assumes $a>0$. Direct H strictly beats both other strategies iff $uh<b\ell$ and $p<p^*$. Low pass probability alone only settles the H versus C comparison.
- `excess_overhead` proves $R_C<R_H$ when $b>0$, $a\le b$ and $c>ph$. If verifier cost alone exceeds saved H tokens, the last condition follows from $\ell>0$. At unchanged quality this also supplies the cheaper replacement in `avoidable_waste`.

For example, take $\ell=v=1$, $h=4$, $a=b=1$. The pass threshold is $1/2$. At $p=3/4$ the cascade earns $1/3$ and H earns $1/4$. If direct L gets $u=3/4$, L still wins. If a rejected direct answer would cost $11/5$ in rework, $u=3/4-(1/4)(11/5)=1/5$ and C wins both comparisons. These are illustrative inputs. A harder rejection population with different H performance needs a new conditional outcome.

## Cross-family verification

For each `Review` use joint probabilities $g=\Pr(\text{correct and accepted})$ and $e=\Pr(\text{incorrect and accepted})$, with $g,e\ge0$ and $g+e\le1$. Index self-verification by $s$ and cross-family verification by $x$. Let $G>0$ be generator cost, $k_i\ge0$ verifier cost, $V>0$ reward and $K>0$ rework penalty. `Verification.result` uses $U_i=Vg_i-Ke_i$ and $T_i=G+k_i$. Rejections earn zero in this comparison.

| Theorem | Assumptions and exact conclusion | Harness use |
| --- | --- | --- |
| `precision_gain` | If $0<g_s\le g_x$ and $e_x<e_s$, then $g_s/(g_s+e_s)<g_x/(g_x+e_x)$. | Check joint true and false accepts before attributing a benefit to a verifier family. |
| `verifier_bound_iff` | If $U_s>0$, then $R_s<R_x\iff k_x<B$ where $B=U_x(G+k_s)/U_s-G$. | Compare the full cross-family verifier bill against this ceiling. Equality ties. |
| `decorrelated_gain` | With $U_s>0$, $0<g_s\le g_x$ and $e_x<e_s$, $k_s<B$ and $k_x<B\Rightarrow R_s<R_x$. | The better error profile permits a strictly positive premium. |

For $G=8$, $V=K=1$, $g_s=g_x=1/2$, $e_s=1/4$, $e_x=1/8$ and $k_s=2$, the ceiling is 7. At costs 6, 7 and 8 the cross-family verifier respectively wins, ties and loses. The hypothesis concerns measured joint error mass and preserved true accepts. Different model names do not imply statistical independence.

## Cache, deterministic control and fanout

For `Prompt.bill` take reusable prefix $P>0$, dynamic suffix $D\ge0$, output tokens $O\ge0$ and output weight $w>0$ in input-token units. Cost at prefix scale $s>0$ is $T(s)=sP+D+wO$. All prompt comparisons hold useful output and the rest of the bill fixed.

| Theorem | Assumptions and exact conclusion | Harness use |
| --- | --- | --- |
| `prefix_monotone` | For $Y>0$ and $a,b>0$, $Y/T(b)<Y/T(a)\iff a<b$. | Compare any two prefix prices without assuming a specific discount. |
| `prefix_gain` | For $Y>0$ and $0<\alpha<1$, $Y/T(1)<Y/T(\alpha)$. | A byte-stable prefix helps when the provider grants the modeled hit. Put changing fields after it when semantics are preserved. |
| `prefix_multiplier` | For integer $m>0$ and $\alpha>0$, $(mP)/(m\alpha P)=1/\alpha$. | Breaking every one of $m$ warm hits multiplies only the prefix bill by this factor. |
| `kernel_gain` | For productive output $Y>0$, cost $T>0$ and avoidable cost $W\ge0$, $Y/(T+W)<Y/T\iff W>0$. | Move equivalent scheduling, write-lease, custody or budget checks into a zero-LLM-token kernel. One eliminated positive-cost turn suffices. |
| `fanout_loss_iff` | For $T>0$, extra cost $C\ge0$ and net extra value $G$, $(Y+G)/(T+C)<Y/T\iff GT<YC$. | Charge all workers, arbitration and coordination. Parallelism can be worthwhile if it adds enough useful output. |
| `independent_fanout_loss` | For $0<p\le1$, $t>0$ and $k=n+2$ with $n$ natural, $(1-(1-p)^k)/(kt)<p/t$. | Independent equal-cost attempts paid in full with at most one success credited always lose to one attempt on this metric. |

For example, $P=100,D=20,O=5,w=2,\alpha=1/4$ gives total costs 130 and 55. Only the warm prefix component grows fourfold. With one common cold start and $m$ subsequent opportunities, the prefix-only ratio becomes $(1+m)/(1+m\alpha)$. The theorem excludes that first cold request.

`kernel_gain` holds only if output and enforcement semantics are preserved. Zero model tokens says nothing about CPU cost or correctness of the kernel. Under independent fanout the formula $1-(1-p)^k$ is a modeling input. Early cancellation, complementary subtasks, additional credit and latency objectives can change the comparison.

Apply single-task results to a fleet with care. For $q=R_f$ and a replacement with changes $\Delta Y,\Delta T$, `policy_loss_iff` tests $\Delta Y>q\Delta T$. In particular, dropping extra workers that contribute $G$ at cost $C$ exposes a strict fleet gap when $G<qC$. A local rate win by itself cannot justify replacing a component.

## Proof dependencies and verification

The following private lemmas support the public results. They use the same positive-cost convention.

| Private lemma | Obligation discharged |
| --- | --- |
| `margin_self` | $M_{R(a)}(a)=0$ fixes the reference price. |
| `rate_le_price`, `price_le_rate` | $R(a)\le q\iff M_q(a)\le0$ and $q\le R(a)\iff0\le M_q(a)$ convert both bounds without losing equality. |
| `pick_spec` | The selected task option belongs to $S_x$ and maximizes the supplied score there. |
| `more_mem` | Membership in the extended product is equivalent to a decomposition $o=a+b$ with $a$ in the head menu and $b$ achievable in the tail. |
| `run_mem`, `priced_mem` | Allowed $f$ gives $\mathrm{run}(f)\in A$. In particular $\mathrm{run}(f_q)\in A$ for every $q$. |
| `margin_plus` | $M_q(a+b)=M_q(a)+M_q(b)$ permits additive comparisons. |
| `separable` | For allowed $f$, $(\forall o\in A,\ M_q(o)\le M_q(\mathrm{run}(f)))\iff B_q(f)$. |
| `loses_at_optimum` | For allowed $f$, one feasible option with higher margin at $q^*$ implies $R_f<q^*$. |
| `same_cost` | Equal costs imply $R(a)<R(b)\iff M_q(a)<M_q(b)$ at any $q$. |
| `strict_union_bound` | For $0<p\le1$ and $k=n+2$, $1-(1-p)^k<kp$ gives the strict loss from duplicate successes. |

Run from `formal/` with the pinned Lean 4.36.0 toolchain. The standalone build is necessary because the shared import root is unchanged.

```powershell
lake build
lake build Mesh.HeterogeneousTokenOpt
lake env lean -DautoImplicit=false -DwarningAsError=true Mesh/HeterogeneousTokenOpt.lean
lake env lean -DautoImplicit=false -DwarningAsError=true AuditHeterogeneous.lean
```

`AuditHeterogeneous.lean` checks the module's declarations, including private dependencies, and prints the axioms of every public theorem. The allowlist is `propext`, `Classical.choice` and `Quot.sound`. Local verification passed all four commands without Lean warnings, with 31 public theorem reports.

These are proofs about supplied rational values, costs and feasible policies. No production routing change, live DeepSeek measurement, cache guarantee, benchmark or global optimum over unknown real-world options follows from them.
