Status: draft (2026-12-30)

# 从任务依赖和缓存价格选拓扑

**结论。** 当有效产出相同、必需信息可以直接送达、分布式方案共用相同的启动与综合成本时，先求按任务依赖直送的成本，再和 Solo 比较，取较小者。星形、树形、稀疏网、团图或共享板若实现相同的实际投递且没有额外收费，也能并列最优。只要多了一次正成本的非必需读取，或增加了正成本的轮询等开销，该方案就严格输给直送。没有一个度数公式能独立决定最优解。

证明在 [NetworkTokenTopology.lean](../../../formal/Mesh/NetworkTokenTopology.lean)，回归和公理审计在 [AuditTopology.lean](../../../formal/AuditTopology.lean)。下文的数字算例均为合成输入。宿主接口与工具面字节数沿用 [kernel-spec.md](kernel-spec.md) 和 [native-preset-report.md](native-preset-report.md) 的记录。本工作没有运行模型 benchmark，也没有改变预设或启用生产 Mesh。

## 1. 先选分母

以同一个验收器认可的有效产出 $Y>0$ 为分子。`rate` 使用有理数 $Y/(B+T)$，$B>0$ 表示所有方案共享的计费量，$T$ 表示可变部分。`better` 和 `no_worse` 分别给出严格比较与允许并列的等价式。若产出不同，`output_iff` 要求直接检查 $Y_bT_a<Y_aT_b$，这里 $T_a,T_b$ 是正的总分母。减少读取却丢失关键证据时，等产出前提需要重新验证。

- **物理输入量**取 $T=F+H$，$F$ 为未命中 token，$H$ 为命中 token。重放的命中 token 仍计入输入量。
- **价格加权输入量**取 $T=mF+hH$，$m,h$ 分别为未命中价、命中价，用同一倍率转成整数。$m=h=1$ 恢复物理输入量。$h=0$ 只消除命中的费用。对折扣 $0\le h\le m$，`bill_identity` 和 `kv_break_even` 证明，方案 A 严格胜过 B 当且仅当
  $$m(R_A-R_B)<(m-h)(H_A-H_B),\qquad R_i=F_i+H_i.$$
  Lean 把减项移到另一侧，避免自然数截断。例取 $(m,h)=(10,1)$，$(F,H)=(4,20)$ 比 $(10,0)$ 多读 14 个 token，费用却由 100 降至 60。

以下只计输入。输出生成、外部工具、延迟和失败重试若有差异，应另行计价。这里没有假定服务商的实时价格、命中率或缓存驻留期。

## 2. 七类候选的共同下界

把每个不可再分的上游结果记为 `Post`。`readers` 是去重后的必需读者，给定任务 DAG 时由实际数据依赖生成。一个读者首次摄入 $M$ 个 token，随后保留 $\ell$ 次命中，单份价格 $w=M(m+\ell h)$。不同结果可有不同的 $M,\ell$。直送只投递到这些读者。设 $r$ 为读者数。

| 候选 | 一条结果的计费份数或成本 | 达到下界的条件 |
|---|---|---|
| Solo | 同一会话的 `cached` 递推 | 总价不高于最省的分布式计划 |
| 星形 Hub-Spoke | $r$ 加两端均非中心的投递数 | 中心是端点，或转发完全由宿主完成 |
| 任务 DAG 直送 | $r$ | 无多余读者与模型中继 |
| 分层树 | 对各读者累加树上路径长 | 每次必需投递仅有一次模型摄入 |
| 稀疏网含对数度数网 | $r$ 加中继次数和主动推送的额外份数 | 所需路径无收费中继，且无多余推送 |
| 全连接团图逐条泛洪 | 成员含发布者时为 $N-1$ | 所有其他成员都需该结果 |
| 共享板全量广播 | 实际注入的受众数 $N$ | 所有受众都需要结果 |

表中并列条件针对正价结果。`Covers` 检查必需读者都在投递范围内。`copy_lower_bound` 用去重集合的包含关系证明至少需 $r$ 份。`traffic_min` 将每条结果的下界相加，并证明出现严格差距当且仅当至少一条正价结果被额外投递。`hub_transit`、`tree_path`、`swarm_loss`、`clique_loss` 给出逐项比较。树距离通过删除根路径的公共前缀计算。一次叶间转交若中心也读入完整内容，星形成本为直送的两倍。

令 $K$ 为共同的 worker、交接和综合费用，不重复计入结果投递。`choose_cost`、`optimal` 和 `maximizer_iff` 证明可行计划最大化收益率的充要条件为

$$T=\min\left(T_{\mathrm{Solo}},\ K+\sum_e r_e w_e\right).$$

`choose` 在打平时选 Solo。`team_loss_iff` 允许每个团队另有非负开销，`naive_team_loss` 证明只要有收费的空闲轮询就会严格落败。测试中固定 $M=2,\ell=3,m=4,h=1,r=1$，直送、中心作为端点、无冗余的稀疏网均为 14。经中心或两跳树为 28，一次中继再加一次旁发及四节点团图泛洪均为 42，四读者共享板为 56。

**适用范围。** `Covers` 是投递计数条件。宿主仍须保证 DAG 依赖有效、读者授权、路径可达、端点不同、信息完整以及相同的验收结果。树和稀疏网按每条需求单独转发，假定同一结果的各份副本价格相同。若中心可压缩、多个消费者可共享一次模型读取、不同节点缓存不同或强制隔离禁止直送，应重新构造可行集合并用计量值比较。只开通连接没有模型成本。能按需直送的全连接网络也可以执行 DAG 计划。

## 3. 追加历史、精确交叉点与分批

一个子任务占一个请求。第 $i$ 次请求读取 $B_0+is$，$i$ 从零开始，末次产生的块不再计为输入。无裁剪、摘要替换或重试。`twice_solo` 由递推归纳，`solo_closed` 给出精确闭式。令 $C=B_{\rm worker}+H_0$，$S_0$ 为只支付一次的综合费。

$$T_{\rm solo}=kB_0+s\,k(k-1)/2,\qquad T_{\rm mesh}=S_0+kC.$$

令 $u=2C+s,\ v=2B_0$。`mesh_lt_iff` 给出 $2S_0+uk<k(sk+v)$，`solo_lt_iff` 给出反向严格不等式。$s>0$ 时，`upper_root`、`crossover_iff` 和 `mesh_rate_iff` 证明 Mesh 严格胜出当且仅当 $k\ge k^*$，其中

$$k^*=1+\left\lfloor\frac{u-v+\sqrt{(u-v)^2+8sS_0}}{2s}\right\rfloor.$$

实现先取整数平方根再整除，全程没有浮点舍入。$k=1$ 时 Solo 严格胜出当且仅当 $B_0<S_0+C$。对 $k\ge1$，$s(k-1)+2B_0<2C$ 是 Solo 胜出的充分条件（`solo_one`、`solo_small`）。$B_0=10,s=2,C=11,S_0=3$ 时第三步同为 36，第四步首次严格胜出。$s=0$ 直接比较线性式。若投递开销随 $k$ 非线性变化，应使用上节的总价比较。

**KV 前缀复用。** 假定首个前缀冷读，上一轮新块在下一轮冷读一次，更早的精确前缀均命中。令 $k=n+1$，`cached_tail` 得到

$$T_{\rm KV}=mB_0+n(ms+hB_0)+hs\,n(n-1)/2.$$

`full_price` 连接到物理重放。`cached_crossover` 在 $hs>0$ 且 $mB_0\le S_0+C$ 时，对 $n$ 应用上述交叉点，将 $(B_0,s,S_0)$ 换成 $(ms+hB_0,hs,S_0+C-mB_0)$。其他情况可直接比较递推。`free_hits` 证明 $h=0$ 时费用为线性。`cache_reversal` 取 $B_0=10,s=8,k=5,C=13,S_0=3,m=1$，Solo 的价格从 $h=1$ 时的 130 降至 $h=0$ 时的 42，独立冷启动的团队始终为 68，胜者翻转。

**任意分批。** 对同质独立任务，每次新建上下文另付 $A$，每批都冷启动。`split_iff` 证明把长为 $a+c+2$ 的一批拆为 $a+1$ 和 $c+1$ 严格有利当且仅当
$$A+mB_0<ms+hB_0+hs(ac+a+c).$$
`singleton_optimal` 给出逐项隔离的充分条件 $A+mB_0\le ms+hB_0$。`single_session_free_hits` 证明免费命中且 $ms\le A+mB_0$ 时整段执行最优。一般情况可按首批长度 $j$ 求解

$$D(0)=0,\qquad D(k)=\min_{1\le j\le k}\left(A+T_{\rm KV}(j)+D(k-j)\right).$$

`best_chunks_spec` 证明 `bestChunks` 返回的批次覆盖恰好 $k$ 项，并在所有分批中成本最低。列表元素 $i$ 编码长度 $i+1$。`mixed_optimum` 另用每轮下界证明 $k=4,B_0=10,s=4,A=8,m=h=1$ 时，分成 $2+2$ 只需 64，整段和逐项均为 72。这里没有跨批依赖费用，含跨批交接时需将其纳入递推或逐个计划计费。

## 4. 通信、调度和宿主控制

### 指针何时值得发布

全量广播成本 $NM$。向 $N$ 人发布大小为 $P$ 的保管指针，再由 $r\le N$ 位相关读者各取一次原件，成本 $NP+rM$。`pointer_saving` 在自然数上返回 $\max(0,(N-r)M-NP)$。`saved_positive_iff` 和 `pointer_iff` 给出严格条件

$$(N-r)M>NP\quad\Longleftrightarrow\quad rM+NP<NM.$$

例如 $(N,r,M,P)=(10,3,100,5)$ 节约 650。若十人全要原件，指针反而多付 50。`direct_beats_pointer` 进一步证明，宿主若事先知道应获授权的读者，且能零额外开销精准推送，直接花 $rM$ 优于向所有人发正价指针。`SharedBoard` 和 `ReceiptDispatch` 可把指针用于发现、版本固定和授权检查。使用者仍须完成所有权验证。发现、拉取工具调用或重复读取的额外成本也要计入。

### 度数只决定收费投递的上界

设一次摄入费用为 $U>0$，实际入度为 $d_i\le d_{\max}$。`coordination_cap`、`cap_attained` 给出可达到的上界
$$U\sum_i d_i\le UNd_{\max}.$$
全连接各发一次的成本为 $UN(N-1)$。`clique_quadratic` 在 $N\ge2$ 时将其夹在 $UN^2/2$ 与 $UN^2$ 之间。`bounded_beats_clique` 在 $N>d_{\max}+1$ 时给出严格收益优势，前提是小网络仍完成所需通信。一次投递多跳时，每次模型中继都计入入度。

旧式 $d=\lceil\log_2 N\rceil+1$ 仅是一个候选。`ceilLogTwo_iff` 验证整数上取整，`legacy_loss` 证明每轮填满该额度时，均匀需求度 $r<d$ 恰好是按需投递严格胜出的条件。若每人只需一份，$N=8,U=10$ 时按需共 80，填满四个槽位为 320，团图为 560。规格中的 `feedback` 还受配置与 8 的限制，实际比较应代入实际投递数。单纯保留额度或名单不会产生上述差额。

`refute_degree_only` 给出度数至多二却无法从节点 0 到达 3 的反例。若需要通用稀疏互联，`slots` 提供一个构造，节点 $x$ 可查询 $(xd+i)\bmod N$，$0\le i<d$。`slots_bound` 证明每节点有 $d$ 个槽，允许重复或自环。`digit_walk` 与 `diameter_bound` 证明任何 $d^t\ge N$ 的步数 $t$ 都可到达所有目标。`logarithmic_diameter` 对 $d\ge2$ 给出步数上界
$$\left\lfloor\frac{\lfloor\log_2 N\rfloor}{\lfloor\log_2 d\rfloor}\right\rfloor+1.$$
因此该构造可同时实现每轮每节点 $O(d)$ 份摄入和 $O(\log N/\log d)$ 直径。取 $d=O(\log N)$ 时每节点每轮至多 $O(\log N)$ 份。若后续反复重放，还需乘上实际保留代价。此构造说明存在性，不代表宿主已采用这张图。

### 休眠、写租约与固定工具面

- **休眠。** `sleep_saving` 证明 $W,I\ge1$ 且每次轮询消耗 $P>0$ 时，等待 `@mention` 或 DAG 解阻的空闲成本为零，节省 $WIP$，收益严格增加。假定事件由宿主监听，真实唤醒后的工作相同。`Roster.runnable()`、`processWakes()` 和 `watchTask` 可实现这一分工。
- **写租约。** `exclusive` 证明同一授权时刻，同一规范化路径的唯一 owner 排除了两个不同的获准写者。假设所有写入均受原子门控，拒绝与等待没有额外模型轮次，且冲突仅来自重叠写入。对 $0<q\le1,C_{\rm rework}>0$，`lease_better` 证明 $Y/T>Y/(T+qC_{\rm rework})$，`lease_expected_rate` 还证明 $Y/T>(1-q)Y/T+qY/(T+C_{\rm rework})$。`authorizeWrite` 仍需宿主封锁旁路、排空旧写者并跨进程协调。此处没有证明文件系统竞态或语义冲突均已消除。
- **固定工具面。** `smaller_surface` 证明每轮成本从 $S_1$ 降为 $S_2<S_1$，$L\ge1$ 时节省 $L(S_1-S_2)$ 并严格提高收益。`cached_surface` 覆盖一次冷读和后续命中。`byte_delta` 对仓库记录的 legacy 7,956 B 与 Team write 2,163 B 给出每次完整序列化少 5,793 B。字节和 token 是不同单位。只有分词或计费实测也严格减少、能力满足同一任务时，才能据此断言 token 收益提高。

## 5. 选型与复验

对 `routeTask`，建议先用任务依赖、授权和验收要求过滤候选，再按实际新读量、命中量、综合费和投递次数估价。独立工作可先用分批递推确定会话边界。已知必需读者时优先按需直送，未知时再比较指针发现与广播。延迟目标、并发上限和独立验证约束需要单独检查。现有按预计时间收益路由的规则与这里的输入收益目标不同。

在 `formal/` 中执行以下命令。中间的 Lake 步骤为独立审计生成可导入的模块。

```powershell
lake env lean -DautoImplicit=false -DwarningAsError=true Mesh/NetworkTokenTopology.lean
lake build Mesh.NetworkTokenTopology
lake env lean -DautoImplicit=false -DwarningAsError=true AuditTopology.lean
```

本分支以 Lean 4.36.0、Lake 5.0.0 验证，三条命令退出码均为 0，无警告。67 条显式定理逐条执行 `#print axioms`。按定义模块扫描 401 个声明，含自动生成项共 219 条定理，传递依赖仅见 `propext`、`Classical.choice` 和 `Quot.sound`。审计独立于主入口，汇合时再由集成方接入。
