Status: approved (2026-12-06)

# CCE Mesh Phase 1 实施报告

## 1. 交付范围

完成首个可运行的垂直切片：

- 协议：Principal、Mission、Contract、Capability/Delegation、Artifact、Attestation、Evidence、Budget、Command/Event/Snapshot、稳定错误码。
- 内核：append-only journal、SHA-256 hash chain、幂等、确定性 replay、快照 projection、单写 admission queue。
- 安全：capability 子集、信息流标签、epoch/撤销、统一 broker、拒绝零副作用、输入读取预授权、存在性 oracle 防护。
- 协作：静态 Contract DAG、FCFS + lease、失败转移、Artifact/Attestation/provenance。
- 成本：预算 reserve/settle/unknown、provider usage 结算、tokenMeter 仅估算。
- 宿主：Cordis `cce` service、按 root Session 隔离的 journal/evidence/runtime/adapter、Typert `cce/snapshot` 与 `cce/events` 只读 remote、root Session `plugin:cce/event` 持久化、JSONL 重启恢复、cursor/lastHash 对账、dispose drain。
- 模型入口：`cce_create_mission`、`cce_claim`、`cce_publish`、`cce_submit`、`cce_status` 五个工具与 `agent/pre-step` 预算闸门；status 仅返回经 observe 授权的 Mission/Contract/Budget 摘要，publish labels 由宿主在授权后派生。
- 客户端：Better Sidebar `cce-mesh` Tab、共享 store、cursor 增量轮询、断档重取、空快照持续轮询、loading/empty/stale/error/permission-denied、i18n、键盘与 reduced-motion、无 Sidebar 时顶栏 Modal 回退。
- 集成：包根与 `dsh-atn/cce` 导出、CCE preset、旧 ATN preset 保留、版本升至 `1.0.0-alpha.1`。

## 2. 宿主基线

- DSH `0.2.3-alpha.4`
- Cordis `4.2.0-alpha.3`
- Better Sidebar `0.34.0-alpha.3`
- Native tool registry `@deepseek-ai/dsh-tool-registry-native@0.2.3-alpha.4`
- OpenCode provider `0.5.4`
- `undici` 固定 `7.30.1`

官方 prerelease 包的 peer 范围存在 semver 排除冲突，安装使用 `--force`；已复跑 `npm ci --ignore-scripts --force` 干净安装，`npm audit` 为 **0 vulnerabilities**。旧 ATN 代码与实验已迁移到新 API，固定上下文字节 7956/5910 未变化。

## 3. 验证证据

| 检查 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm run test:unit` | 463/463 通过 |
| `npm test` | 807 项，806 通过；唯一失败为 AGENTS 已知的历史归档分类差异 |
| `npm run test:client` | 36/36 通过 |
| CCE integration | 56/56 通过（含真实 preset 模型工具与预算闸门） |
| 干净锁文件安装 | `npm ci --ignore-scripts --force` 通过 |
| `npm run build` | 通过 |
| `npm run verify:sidebar` | 发布版声明契约与真实 registry 均通过 |
| `dsh-atn/conformance/cce` | 13 条协议契约（含恢复失败封闭/续写），12 个负例全部被检出 |
| `npm run verify:packaged` | 干净项目安装 tarball，经发布入口 `dsh-atn/cce` 跑通 13/13 |
| `npm run experiment:live-free-cce` | 真实免费模型 `subq-savant-1.4-free` 端到端完成等预算任务，2 个 seed 均 score 1.0、0 工具错误 |
| `npm run experiment:live-paired-free` | single vs cce 配对 7 seed：7/7 vs 6/7，1 个不一致对，符号检验 p=1.0 |
| `npm run smoke:profile` | 真实 DSH 0.2.3 安装、合成、启动与 ATN/CCE 流程通过；Sidebar 缺口已归类 |
| `npm audit` | 0 vulnerabilities |

### 3.1 真实 DSH Profile（2026-12-06）

用 `@deepseek-ai/dsh@0.2.3-alpha.4` 在临时 `DSH_HOME` 中完成真实安装与启动，详见 [profile-evidence.md](profile-evidence.md)：

- `dsh plugin add` 真实 pnpm 安装通过（无版本豁免）。
- 225 条既有配置行不变，只新增 ATN/CCE 行与 preset。
- Web 启动后：ATN preset 8 工具、子节点继承、substrate publish=1/reads=2；CCE preset 5 工具、Mission/Contract 创建、预算 reserved→settled(1)。
- **Better Sidebar 0.34.0-alpha.3 在 DSH 0.2.3 上无法激活**：其 `@deepseek-ai/dsh-session/surface` 子路径已被移除，且 npm 无更新版本。这是上游生态缺口；本插件保持可选 peer 并用顶栏回退。

Sidebar 契约与真实 service registry 验证仍通过，但**不等于宿主激活**。

## 4. 性能基线（含 copy-on-write 优化）

详见 [perf.md](perf.md)。N=128 P95：

- mission.create 1.2624ms
- contract.claim 0.6059ms
- artifact.publish 0.7135ms
- budget.reserve 0.6438ms
- snapshot 0.2539ms
- journal.replay 1.0655ms

copy-on-write 追加 + 复用 canonical payload + 只读 `view()` 后，N=128 P95：

- contract.claim 0.6059 → 0.1431ms（4.23×）
- artifact.publish 0.7135 → 0.1525ms（4.68×）
- budget.reserve 0.6438 → 0.1341ms（4.80×）
- mission.create 1.2624 → 0.9545ms（1.32×）
- 事件游标读取 0.4003 → 0.0043ms P95（93×，N=128/127 事件）
- 适配器快照按 `(sessionId, eventCount, lastHash)` 缓存重放：命中返回防御性副本，不再逐次全量重放
- 快照改为形状专用复制：0.2269 → 0.1034ms（2.19×），深隔离由专项测试覆盖
- 冷恢复 127 事件 1.89ms、511 事件 5.97ms（近似线性，含逐事件校验）
- 只读视图 `view()`：O(1) 零拷贝；16,384 Contract 时对 `snapshot()` 拷贝为 1,247×（只读观察路径，不是所有操作）
- 写路径上限分析：claim 的 O(N) 记录表复制约占 45%，持久化 map 上限 <2×；结论是不做结构性改造（详见 perf.md §7.7），并新增规模回归守卫
- CCE 等预算臂脚本化预跑：9 次模型调用 / 8 次工具往返 / 宿主判定 score 1.0，零付费调用；真实模型运行只需替换 adapter（见 equal-budget-arm.md）
- 确定性模型化模糊测试：5 个 seed × 80 步随机命令，每步校验重放一致、哈希链、Mission 派生、浅拷贝视图一致与拒绝原子性
- V4 序贯门禁：Bonferroni 精确误差控制 + 徒劳停止；64 配对期望 44 次（节省 31%），type-I 0.0257

CCE 与旧版操作集合不同，不能直接相除；**1000× 与 99% 成本目标尚未证明**。

## 5. 关键根因修复

- DSH 0.2.3 不接受下游必需 `cce/event`，改用官方 `appendPluginRecord('plugin:cce/event')` 可忽略插件记录。
- 增量 mirror 增加 runtime cursor/lastHash 对账，防止外部 runtime 写入后 Session 日志缺项或 hash 链断裂。
- DSH 0.2.3 将初始委派 prompt 也记为 `agent-message`；实验遥测与 fact-flow observer 现在按官方 guidance marker 排除初始委派，避免误计为 peer relay。
- Remote snapshot 改为无副作用读取 projection，不 attach/mirror；dispose 成为终态并 drain in-flight admission。
- 最终审查修复：Session 级隔离、重启恢复、依赖 DAG 强制、parent lineage 撤销、`committed-unknown`、显式 usage、模型状态 observe 授权与 publish 授权后标签派生、空快照增量轮询。

## 6. 已知限制

- 未做真实模型端到端质量/成本基准。
- 未实现竞价市场、多模型路由、语义缓存、提示压缩、技能复用。
- 未做多主机共识、CRDT、MARL 或协议自演化。
- 未证明 1000× 控制面加速或 99% 每次成功任务成本降低。
- Sidebar 真实 GUI host activation 未在本轮验证。
- 旧 ATN 仍作为默认 preset 保留；CCE 通过独立 `cce` preset 与 `dsh-atn/cce` 入口提供。

## 7. 下一阶段

1. 真实 DSH Profile + Better Sidebar GUI 联合挂载与端到端 Mission 验收。
2. 真实模型配对基准：质量非劣、每次成功任务成本、unknown usage 保守计价。
3. Profile-first 优化 snapshot clone、Zod 解析、hash canonicalization 与 replay。
4. 独立引入任务市场、模型路由、缓存和压缩，每次只保留可归因收益。
