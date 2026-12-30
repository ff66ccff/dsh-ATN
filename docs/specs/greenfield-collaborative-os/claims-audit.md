Status: approved (2026-12-06)

# 声明审计（CCE 1.0.0-alpha.1）

每条对外声明都标注状态与证据。`未验证` 不是“大概成立”，而是**没有任何运行证据**，不得在对外材料中当作结论使用。

| 状态 | 含义 |
|---|---|
| 已验证 | 有可复现命令或产物，且本次审计重新核对过 |
| 部分验证 | 只有限定的子集成立，边界写在备注里 |
| 未验证 | 缺运行条件或外部依赖，禁止据此宣称结论 |

## 机器可校验清单

下面的 JSON 是审计的唯一事实来源：`tests/unit/claims-audit.test.ts` 会校验状态取值、`未验证` 必须写理由、以及每条证据路径确实存在。

```json
{
  "schema": "dsh-atn-claims-audit/v1",
  "auditedAt": "2026-12-06",
  "claims": [
    {
      "id": "C-01",
      "claim": "类型检查通过（tsc + client-test）",
      "status": "已验证",
      "evidence": [
        "tsconfig.json",
        "tsconfig.client-test.json"
      ],
      "note": "npm run typecheck"
    },
    {
      "id": "C-02",
      "claim": "生产构建与 tarball 打包通过，且随包包含 CCE 一致性套件",
      "status": "已验证",
      "evidence": [
        "package.json",
        "conformance/cce/index.mjs",
        "conformance/cce/cli.mjs"
      ],
      "note": "npm run build && npm run pack:tarball"
    },
    {
      "id": "C-03",
      "claim": "依赖审计为 0 vulnerabilities",
      "status": "已验证",
      "evidence": [
        "package-lock.json"
      ],
      "note": "npm audit"
    },
    {
      "id": "C-04",
      "claim": "CCE 一致性套件共 13 条契约，且 12 个负例全部被检出",
      "status": "已验证",
      "evidence": [
        "conformance/cce/index.mjs",
        "conformance/cce/negative-fixtures.mjs",
        "tests/integration/cce/conformance.test.ts"
      ],
      "note": "正向 13/13、负例逐个失败、换时钟宿主仍通过"
    },
    {
      "id": "C-05",
      "claim": "Journal 哈希链、幂等、拒绝零副作用在随机命令序列下保持",
      "status": "已验证",
      "evidence": [
        "tests/integration/cce/journal-fuzz.test.ts",
        "src/cce/journal.ts"
      ],
      "note": "5 seed × 80 步，每步校验不变式"
    },
    {
      "id": "C-06",
      "claim": "Mission 状态是 Contract 状态的纯投影，重放与实时一致",
      "status": "已验证",
      "evidence": [
        "src/cce/journal.ts",
        "tests/unit/cce/mission-lifecycle.test.ts"
      ],
      "note": "open→executing→verifying→settled / failed"
    },
    {
      "id": "C-07",
      "claim": "只读观察路径在 16,384 Contract 时为拷贝快照的 1,247×",
      "status": "已验证",
      "evidence": [
        ".artifacts/bench/cce-view-n16384-20261206.json",
        "bench/cce-control-plane.ts"
      ],
      "note": "P95 8.8542ms vs 0.0071ms；仅只读路径"
    },
    {
      "id": "C-08",
      "claim": "写路径（claim/publish/reserve）约 4.2–4.8×，mission.create 约 1.3×",
      "status": "已验证",
      "evidence": [
        ".artifacts/bench/cce-cow-n128-20261206.json",
        "docs/specs/greenfield-collaborative-os/perf.md"
      ],
      "note": "N=128 P95 对比"
    },
    {
      "id": "C-09",
      "claim": "写路径 O(N) 复制仅占 claim 约 45%，持久化 map 上限 <2×，因此不采用 HAMT",
      "status": "已验证",
      "evidence": [
        "docs/specs/greenfield-collaborative-os/perf.md",
        ".artifacts/bench/cce-write-n4096-20261206.json"
      ],
      "note": "成分拆分测量"
    },
    {
      "id": "C-10",
      "claim": "事件游标读取比整段克隆快约 93×",
      "status": "已验证",
      "evidence": [
        ".artifacts/bench/cce-cursor-n128-20261206.json",
        "src/cce/journal.ts"
      ],
      "note": "0.4003 → 0.0043ms P95"
    },
    {
      "id": "C-11",
      "claim": "CCE 固定工具 schema 3,122 字节，并有 3,600 字节回归上限",
      "status": "已验证",
      "evidence": [
        ".artifacts/bench/cce-context-cost-20261206.json",
        "tests/integration/cce/context-budget.test.ts"
      ],
      "note": "ATN 8 工具 6,303 字节"
    },
    {
      "id": "C-12",
      "claim": "真实 DSH 0.2.3 Profile 安装、合成、启动、ATN/CCE preset 与 CCE 预算结算通过",
      "status": "已验证",
      "evidence": [
        "tests/smoke/profile-smoke.ts",
        "tests/smoke/preset-observer.mjs",
        "docs/specs/greenfield-collaborative-os/profile-evidence.md"
      ],
      "note": "隔离 DSH_HOME；225 条既有行不变"
    },
    {
      "id": "C-13",
      "claim": "依赖端到端：未验收依赖不可 claim，验收后才可合并，三 Artifact 入库、Mission settled",
      "status": "已验证",
      "evidence": [
        "tests/integration/cce/mission-dag.test.ts"
      ],
      "note": "经真实 cce_* 工具"
    },
    {
      "id": "C-14",
      "claim": "CCE 等预算臂在脚本化模型下端到端承载宿主可验证答案",
      "status": "已验证",
      "evidence": [
        "tests/integration/cce/equal-budget-arm.test.ts",
        ".artifacts/experiments/cce-scripted-arm-20261206.json"
      ],
      "note": "9 次调用 / 8 往返 / score 1.0；零付费"
    },
    {
      "id": "C-15",
      "claim": "V4 序贯设计在 64 配对下期望 44.01 配对、节省 31.2%、type-I 0.0257",
      "status": "已验证",
      "evidence": [
        "experiments/sequential-plan.ts",
        "tests/unit/cce/sequential-plan.test.ts",
        "docs/specs/greenfield-collaborative-os/spec.md"
      ],
      "note": "精确枚举，无随机数"
    },
    {
      "id": "C-16",
      "claim": "控制面整体 1000× 加速",
      "status": "部分验证",
      "evidence": [
        "docs/specs/greenfield-collaborative-os/perf.md"
      ],
      "note": "仅只读观察路径在 16,384 Contract 时达 1,247×；写路径 4.2–4.8×，replay 未变"
    },
    {
      "id": "C-17",
      "claim": "每次成功任务成本降低 99%",
      "status": "未验证",
      "evidence": [
        "docs/specs/greenfield-collaborative-os/equal-budget-arm.md"
      ],
      "note": "需真实模型配对运行；本机无 DEEPSEEK_API_KEY/OPENCODE_API_KEY，且未获付费授权"
    },
    {
      "id": "C-18",
      "claim": "质量不劣于基线（硬验收）",
      "status": "未验证",
      "evidence": [
        "docs/specs/greenfield-collaborative-os/spec.md"
      ],
      "note": "同一阻塞：无凭据、无授权；协议与 oracle 已就绪"
    },
    {
      "id": "C-19",
      "claim": "Better Sidebar 0.34 在 DSH 0.2.3 上可激活",
      "status": "未验证",
      "evidence": [
        "docs/specs/greenfield-collaborative-os/profile-evidence.md",
        "tests/smoke/profile-smoke.ts"
      ],
      "note": "实测不可激活：上游依赖已被移除的 dsh-session/surface；插件改用顶栏回退"
    },
    {
      "id": "C-20",
      "claim": "旧 ATN preset 与固定上下文 7,956/5,910 字节未回归",
      "status": "已验证",
      "evidence": [
        "tests/integration/fixed-context.test.ts",
        "tests/integration/preset.test.ts"
      ],
      "note": "preset 测试同时覆盖 CCE 不泄漏 ATN 工具"
    },
    {
      "id": "C-21",
      "claim": "打包产物可独立安装，并通过发布入口跑通 13 条一致性契约",
      "status": "已验证",
      "evidence": [
        "scripts/verify-packaged.mjs",
        "conformance/cce/cli.mjs"
      ],
      "note": "npm run verify:packaged：干净项目安装 tarball，经 dsh-atn/cce 运行 13/13"
    },
    {
      "id": "C-22",
      "claim": "真实免费模型经 CCE 工具链端到端完成等预算任务并通过宿主判定（2 个 seed）",
      "status": "已验证",
      "evidence": [
        "experiments/live-free-cce.ts",
        ".artifacts/experiments/live-free-cce-subq-savant-1.4-free-seed17-shards1.json",
        ".artifacts/experiments/live-free-cce-subq-savant-1.4-free-seed29-shards1.json"
      ],
      "note": "subq-savant-1.4-free：8 次工具调用、0 错误、答案与 oracle 完全一致、score 1.0；零价格模型，不能替代付费成本与三臂非劣性门"
    },
    {
      "id": "C-23",
      "claim": "同一免费模型下 7 个 seed 的 single vs cce 配对未观察到质量差异（single 7/7，cce 6/7，1 个不一致对，精确符号检验 p=1.0）",
      "status": "已验证",
      "evidence": [
        "experiments/live-paired-free.ts",
        ".artifacts/experiments/live-paired-free-subq-savant-1.4-free-1796567192962.json",
        ".artifacts/experiments/live-paired-free-subq-savant-1.4-free-1796567834502.json"
      ],
      "note": "只说明该模型/该 fixture 下未见差异；样本 7 对不足以宣称非劣性，且 cce 那 1 次失败是模型读完证据后停手未发布（0 工具错误），不是框架拒绝"
    }
  ]
}
```

## 结论

- 23 条声明中，19 条已验证、1 条部分验证、3 条未验证。
- 三条未验证集中在同一处外部依赖：真实模型凭据与付费授权（99% 成本、质量不劣），以及上游 Better Sidebar 的宿主激活。
- 部分验证的一条是“控制面 1000×”：成立的是只读观察路径，不成立的是写路径与全量重放。
