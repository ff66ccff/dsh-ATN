Status: approved (2026-12-07)

# ATN v2 Phase 0 基准冻结与 Gold Smoke 报告

## 1. 冻结项

- 数据集：SWE-bench/SWE-bench_Verified
- Dataset revision：78f471bf655a3137b2e8a75af1501690ec009ec3
- 原始 parquet SHA-256：030CFD7F2A704C4C0226E7F104C725A3B41230B1D3517F9C915AD7EA5BE3FA25
- 规范化 parquet SHA-256：15742F75F3DFFD96BED8814E84DE4DBB213BD152295B8310EF63D60717482392
- 30 题 manifest SHA-256：0bb67b5d724db0a846c3225b3593d9bea4ed526f9b9f962aa8d0ab5ee4d80947
- Harness commit：02e7a74ffd0b707aab73d203fe87bdc7c76afc8e
- Task repo commit：3d07b464b7b311a0cbfb5ed5b2d8a3b96f84a33d
- 模型：dsh-opencode-go/muse-spark-1.3-contributor
- 预算：$30 USD 硬上限，$24 预警
- 2026-12-07 实时目录核验：Muse Spark 1.3 Contributor 在线，API 为 openai-responses，上下文 1,048,576；每百万 token 参考价 input $0.1、output $0.2、cacheRead $0.002、cacheWrite $0。

## 2. Gold Smoke

官方 Gold 样本 sympy__sympy-20590 已通过：

- total_instances: 1
- resolved_instances: 1
- unresolved_instances: 0
- error_instances: 0
- ambiguous_failure_instances: 0

结果路径：.artifacts/vaf/swebench/logs/evaluation/vaf-gold-lf-writes-20261207/results.json

VAF 适配器端到端 Gold Smoke 也已通过（run-id: vaf-adapter-gold-20261207）：

- passed: true
- runtimeIdentity 绑定 Windows Python、harness/task repo、normalized dataset SHA-256 与 resource shim。
- results SHA-256：f3d8d486568af83ca24bb7fd464e8fb984eb0822ec33336f1fc52a9ee5881c50

## 3. 环境修复

1. Windows 中文系统默认 GBK：所有 Python 子进程设置 PYTHONUTF8=1 与 PYTHONIOENCODING=utf-8。
2. 官方 v5 image builder 无条件 import resource：Windows 后备路径注入仅实现 RLIMIT_NOFILE/setrlimit 的 resource shim；首选仍为 WSL2 Ubuntu。
3. Modal 拒绝 Python 3.10：WSL 用户态安装 Python 3.12.16。
4. task repo 部分上游 blob 本身含 CRLF：确定性规范化 eval.sh、patch.diff、test.patch、gold.patch 等文本。
5. Windows Path.write_text 会把 LF 转回 CRLF：pinned harness 的 patch.diff 与 eval.sh 写入显式使用 newline="\n"。该修复必须纳入基准适配器并做幂等校验。

## 4. 已知基础设施风险

- 本机 Docker Buildx 在官方 Dockerfile 的 RUN heredoc 阶段失败，错误为 /dev/pipes/EOF_* not found；Gold Smoke 回退到已发布的 sympy 镜像并成功。
- 因此当前 Gold 证据证明“规范化数据 + LF 写入 +  published image”链路可用，不证明本地镜像构建链路可用。
- 正式 30 题基准必须记录每个实例的镜像来源、digest 与 build fallback；不得把 build failure 静默视为成功。

## 5. 结论

Phase 0 的模型无关正确性门已通过，可以进入 Phase 1 集成与后续真实模型基准。1000×、99% 与相对竞品优势仍未验证。
