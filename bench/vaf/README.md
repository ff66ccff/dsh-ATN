# VAF SWE-bench Verified-30

This directory contains the Phase 0 benchmark freezer and the TypeScript adapter around the official Python `swebench` harness. It does not call a paid model. `--execute` evaluates an existing 30-row predictions JSONL only after a passing gold-smoke gate and an open budget gate.

## Commands

Run from the repository root:

```bash
node --import tsx/esm experiments/vaf/swebench.ts --freeze
```

`--freeze` loads only `instance_id` from the pinned Verified revision, verifies the canonical 500-ID SHA-256, recomputes the 30-ID selection, and writes `bench/vaf/swebench-verified-30.json` with no-replace (`wx`) semantics. The official manifest must match the pre-registered 30-ID SHA-256. If the manifest already exists, a different selection is rejected.

Gold smoke is root-authorized. WSL2 Ubuntu is preferred; Windows fallback requires the resource shim described below:

```bash
VAF_ALLOW_GOLD_SMOKE=1 node --import tsx/esm experiments/vaf/swebench.ts --gold-smoke --run-id <unique-id>
```

Evaluate predictions without model inference:

```bash
node --import tsx/esm experiments/vaf/swebench.ts --execute --tasks 30 --budget-usd 30 --predictions <predictions.jsonl> --run-id <unique-id> --workers 1
```

The predictions file must contain exactly the 30 frozen ids and only `instance_id`, `model_name_or_path`, and `model_patch`. Gold answer fields are rejected. The adapter writes the validated rows to a fresh run-specific JSONL file and gives only that file to the harness. Execute also verifies the real harness/task-repo git HEADs, rejects reused run IDs, and checks result mtime plus the exact submitted ID set.

## Runtime

The default runtime is `wsl -d Ubuntu -- bash -lc` with Python `$HOME/dsh-atn-vaf/venv312/bin/python`, harness cwd `/mnt/e/dsh-ATN/.artifacts/vaf/swebench/SWE-bench`, and task repo `/mnt/e/dsh-ATN/.artifacts/vaf/swebench/swe-bench-tasks`. Override with `SWEBENCH_WSL_PYTHON`, `SWEBENCH_HARNESS_CWD`, `SWEBENCH_TASK_REPO`, or `SWEBENCH_WSL_DISTRO`.

All Python subprocesses set `PYTHONUTF8=1` and `PYTHONIOENCODING=utf-8`. WSL2 remains the preferred runtime. Windows Python is an explicit fallback via `SWEBENCH_HARNESS_MODE=windows`; when `.artifacts/vaf/swebench/windows-shims` exists, the adapter prepends it to `PYTHONPATH`. That directory contains the pinned harness compatibility shim for the POSIX-only `resource` import (`RLIMIT_NOFILE`/`setrlimit` no-op). Override the shim directory with `SWEBENCH_WINDOWS_PYTHONPATH`.

Before freeze generation, gold smoke, and execute, the adapter verifies or creates `.artifacts/vaf/swebench/verified-normalized.parquet` with `scripts/vaf/prepare_verified_dataset.py`. Evaluation always passes this local parquet path to the official CLI instead of the `verified` alias. The report is written to `.artifacts/vaf/benchmarks/dataset-normalization.json`.

Windows mode additionally requires the resource shim and runs `scripts/vaf/patch_swebench_lf.py` idempotently against the pinned harness. The patch forces `newline="\n"` at the two `Path.write_text` sites that emit `patch.diff` and `eval.sh`; its report is written to `.artifacts/vaf/benchmarks/windows-lf-patch.json`.

The adapter also normalizes CRLF to LF in `eval.sh`, `patch.diff`, `test.patch`, `gold.patch`, `task.yaml`, `Dockerfile`, `environment.yml`, and `tests.json`, then records scanned/normalized counts and before/after SHA-256 values in `.artifacts/vaf/benchmarks/task-repo-normalization.json`. Runtime commit checks allow only EOL-only task-repo modifications and the two validated Windows LF patch lines.

Use `--timeout-ms <ms>` to bound dataset check and evaluation (default 6 hours). Gold smoke and execute reserve the run id with atomic `mkdir`, bind the gate to the full runtime identity and results SHA-256, and always run `swebench images clean --run-id <run-id>` in a `finally` block, including failure paths.

## Budget gate

The hard limit is $30 and the warning line is $24. `--execute` reads `.artifacts/vaf/benchmarks/budget.json` by default; use `--budget-state` to override. Reserved, settled, and unknown amounts all count. Only `ENOENT` is treated as an empty budget; other access errors fail closed. The pure reservation API is in `swebench-budget.ts`.
