# Control-plane benchmark

Measurement-only baseline for the current dsh-atn runtime. The script boots the real deterministic Harness kernel, seeds one network record, and times public runtime operations without paid model calls.

## Run

```bash
node --expose-gc --import tsx/esm bench/control-plane.ts \
  --nodes 8 --tasks 64 --messages 128 --samples 100 --warmup 5
```

Default output goes to `.artifacts/bench/control-plane-<timestamp>.json`. Use `--output` to choose a path and `--operations` to select a comma-separated subset.

## Method

- Five warm-up samples, then 100 measured samples per operation.
- The network record is restored from an identical snapshot before each sample; restore and GC time are excluded.
- P50/P95/P99, mean, standard deviation, ops/s, median heap delta, CPU time, max RSS, Node/platform/CPU, Git head and source hashes are recorded.
- The fixture uses the in-memory network store. Durable JSON/SQLite fsync costs are not included.

## Limits

This is not an end-to-end model benchmark. It does not measure task quality, provider billing, long-running log growth, multi-process consistency, or soak behavior. Single-sample heap deltas are GC-sensitive and must not be treated as allocation totals.

## CCE control plane

`cce-control-plane.ts` measures the new CCE runtime with a fresh deterministic fixture per sample:

```bash
node --expose-gc --import tsx/esm bench/cce-control-plane.ts --nodes 8 --samples 100 --warmup 5
```

It reports mission creation, contract claim, artifact publication, budget reservation, snapshot, and journal replay. The operation set is not identical to the legacy benchmark, so the two reports must not be merged into a single speedup claim.
